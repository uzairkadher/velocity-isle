// Draw everything the open world's chunks share a material for in one call per material.
//
// Every terrain chunk, every chunk's plants and every chunk's merged buildings and props was
// its own mesh, so the draw calls grew with the number of chunks in view (100+). Here each
// such mesh is copied into a THREE.BatchedMesh per material (and shadow flags and vertex
// layout), which draws all its pieces in one multi-draw call and still culls each piece
// against the camera (and the shadow camera) on its own.
//
// Chunks come and go as the player drives, and BatchedMesh only reclaims freed space by
// compacting its buffers (optimize(): a full re-upload, a visible hitch). So a removed piece
// keeps its slot, and a later piece that fits reuses it (best fit). Slots are rounded up to
// quarter-octave sizes so similar pieces fit each other's slots; terrain chunks, which are
// all the same size, reuse them exactly. Pieces of very different sizes (a forest chunk's
// plants against a desert's) still leave slots no new piece fits, so compact() drops them
// and shrinks the buffers at moments that are a pause anyway (fast travel).
import * as THREE from 'three';

const MIN_V = 1024, MIN_I = 2048, START_N = 16;   // smallest buffers; a batch starts at twice its first piece and grows by a quarter
const IDENTITY = new THREE.Matrix4();
const bucket = (n) => (n <= 0 ? 0 : Math.ceil(2 ** (Math.ceil(Math.log2(n) * 4) / 4)));

export class Batcher {
  /** @param {THREE.Object3D} parent where the batches are added */
  constructor(parent) {
    this.parent = parent;
    this.batches = new Map();
    this.disposed = false;
  }

  /** Whether a mesh can go into a batch: a plain mesh with one material and an indexed or non-indexed geometry. */
  static canBatch(o) {
    if (!o.isMesh || o.isInstancedMesh || o.isBatchedMesh || o.isSkinnedMesh || !o.material || Array.isArray(o.material)) return false;   // null material: not batchable, never throw (W10-14)
    if (o.visible === false || o.renderOrder !== 0 || (o.layers && o.layers.mask !== 1)) return false;
    // Transparent pieces sort by the batch's origin, not their own depth (G19).
    if (o.material.transparent) return false;
    const g = o.geometry;
    if (!g || !g.attributes.position || Object.keys(g.morphAttributes || {}).length) return false;
    // Groups / a partial drawRange would be drawn whole (or not at all) in a batch.
    if (g.groups && g.groups.length > 1) return false;
    if (g.groups && g.groups.length === 1) {
      const full = g.index ? g.index.count : g.attributes.position.count;
      if (g.groups[0].start !== 0 || g.groups[0].count !== full) return false;   // one partial group (G4)
    }
    const dr = g.drawRange;
    if (dr && (dr.start !== 0 || dr.count !== Infinity)) return false;
    return true;
  }

  /**
   * Copy `geo` (already in world space) into the batch for `material`. Returns a handle for
   * remove(). The geometry is not kept: the caller may dispose it.
   */
  add(geo, material, castShadow, receiveShadow) {
    if (this.disposed) return { dead: true };
    if (!geo?.attributes?.position || !material) throw new TypeError('Batcher.add: geometry with position and a material are required');
    const indexed = !!geo.index;
    // Attribute layout, not just names: BatchedMesh throws when same-named
    // attributes differ in itemSize/normalized (e.g. vec3 vs vec4 colour).
    const layout = Object.keys(geo.attributes).sort()
      .map((n) => { const a = geo.attributes[n]; return `${n}:${a.itemSize}:${a.normalized ? 1 : 0}:${a.array?.constructor?.name || ''}`; }).join(',');
    const key = [material.uuid, castShadow, receiveShadow, indexed, layout].join('|');
    const vc = geo.attributes.position.count, ic = indexed ? geo.index.count : 0;
    let b = this.batches.get(key);
    const fresh = !b;
    if (!b) {
      const bm = new THREE.BatchedMesh(START_N, Math.max(MIN_V, bucket(vc) * 2), Math.max(MIN_I, bucket(ic) * 2), material);
      bm.frustumCulled = false;            // the batch's own bounds go stale as chunks stream; each piece is culled instead
      bm.castShadow = castShadow; bm.receiveShadow = receiveShadow;
      this.parent.add(bm);
      b = { bm, nextV: 0, nextI: 0, created: 0, freeInst: 0, pool: [] };
      this.batches.set(key, b);
    }
    let slot = null, reserved = null;   // bucket sizes handed to addGeometry, for the catch below (W10-6)
    try {
      if (!geo.boundingSphere) geo.computeBoundingSphere();
      // reuse the smallest free slot it fits in
      let best = -1;
      for (let i = 0; i < b.pool.length; i++) {
        const s = b.pool[i];
        if (s.rv >= vc && s.ri >= ic && (best < 0 || s.rv < b.pool[best].rv)) best = i;
      }
      if (best >= 0) {
        slot = b.pool[best];
        b.pool[best] = b.pool[b.pool.length - 1]; b.pool.pop();
        b.bm.setGeometryAt(slot.id, geo);
      } else {
        const rv = bucket(vc), ri = indexed ? bucket(ic) : -1;
        const needV = b.nextV + rv, needI = b.nextI + Math.max(0, ri);
        if (rv > b.bm.unusedVertexCount || (indexed && ri > b.bm.unusedIndexCount)) {
          // grow by a quarter (setGeometrySize copies the data into bigger buffers: rare)
          const capV = b.nextV + b.bm.unusedVertexCount, capI = b.nextI + b.bm.unusedIndexCount;
          b.bm.setGeometrySize(Math.max(needV, Math.ceil(capV * 1.25)), Math.max(needI, Math.ceil(capI * 1.25)));
        }
        reserved = { rv, ri: Math.max(0, ri) };
        slot = { id: b.bm.addGeometry(geo, rv, ri), rv, ri: Math.max(0, ri) };
        b.nextV = needV; b.nextI = needI;
      }
      if (b.freeInst === 0 && b.created >= b.bm.maxInstanceCount) b.bm.setInstanceCount(b.bm.maxInstanceCount * 2);
      const inst = b.bm.addInstance(slot.id);
      if (b.freeInst > 0) b.freeInst--; else b.created++;
      return { b, slot, inst };
    } catch (e) {
      // Roll back what this call consumed (G20): a slot with no instance goes
      // back to the pool for reuse; a batch this call created and left empty
      // is freed (its pooled slot belongs to it, so freeing is safe).
      // If addGeometry itself throws inside BatchedMesh after registering a
      // geometryInfo entry, that orphan's space is NOT reflected in
      // unusedVertexCount (derived from _nextVertexStart, which only
      // advances after the copy) and the next addGeometry reuses the same
      // start; there is no API to delete the orphan id (G20 remainder).
      // Conservatively advance our own accounting by the reserved bucket so
      // it never understates reserved space (W10-6); compact() recomputes
      // nextV/nextI from unusedVertexCount after optimize().
      if (!slot && reserved) { b.nextV += reserved.rv; b.nextI += reserved.ri; }
      if (slot) b.pool.push(slot);
      if (fresh && b.created - b.freeInst === 0) {
        b.bm.removeFromParent(); b.bm.dispose(); this.batches.delete(key);
      }
      throw e;
    }
  }

  /** Take a piece out of its batch; its slot is kept for the next piece that fits. */
  remove(h) {
    if (!h || h.dead || this.disposed) return; // double remove would push the same slot twice and corrupt accounting
    h.dead = true;
    h.b.bm.deleteInstance(h.inst);
    h.b.freeInst++;
    h.b.pool.push(h.slot);
  }

  /**
   * Give back the space of removed pieces: drop their slots, pack the rest together and shrink
   * the buffers to fit (with a quarter to spare); batches left empty are freed. This re-uploads
   * the batches, so call it where a pause is expected anyway (a teleport), not every frame.
   */
  compact() {
    for (const [key, b] of this.batches) {
      if (b.created - b.freeInst === 0) { b.bm.removeFromParent(); b.bm.dispose(); this.batches.delete(key); continue; }
      if (!b.pool.length) continue;
      const capV = b.nextV + b.bm.unusedVertexCount, capI = b.nextI + b.bm.unusedIndexCount;
      for (const s of b.pool) b.bm.deleteGeometry(s.id);   // their instances were deleted already
      b.pool.length = 0;
      b.bm.optimize();
      b.nextV = capV - b.bm.unusedVertexCount; b.nextI = capI - b.bm.unusedIndexCount;
      const wantV = Math.max(MIN_V, Math.ceil(b.nextV * 1.25)), wantI = Math.max(MIN_I, Math.ceil(b.nextI * 1.25));
      if (wantV < capV * 0.8 || wantI < capI * 0.8) b.bm.setGeometrySize(Math.min(capV, wantV), Math.min(capI, wantI));
    }
  }

  /**
   * Move every batchable mesh under `group` (matrices already final) into batches, freeing
   * their geometry. Meshes whose material fails the `materials` predicate, or that pass
   * `skip`, stay. Returns the handles. Predicates are evaluated before anything is
   * absorbed, so if one throws the group is untouched, the error is rethrown with
   * `error.handles` (empty), and a retry is safe (W10-5).
   */
  absorb(group, materials, skip = null) {
    if (this.disposed || group.visible === false) return [];   // an invisible root must not resurrect (G4)
    const handles = [], moved = [];
    group.updateMatrixWorld(true);
    // Collect candidates first, evaluating the predicates before anything is
    // absorbed: a throwing predicate/skip then leaves the group untouched
    // and a retry safe (W10-5). Counting geometry use up front also lets
    // every mesh sharing one unflagged geometry clone it, instead of the
    // first baking its matrix into vertices the second then re-transforms
    // (W10-4; cloning on second sight would clone the mutated geometry).
    const candidates = [], geoUse = new Map();
    try {
      group.traverse((o) => {
        if (!Batcher.canBatch(o) || !materials(o.material) || (skip && skip(o))) return;
        for (let a = o.parent; a && a !== group; a = a.parent) if (a.visible === false) return;
        candidates.push(o);
        geoUse.set(o.geometry, (geoUse.get(o.geometry) || 0) + 1);
      });
    } catch (e) {
      try { e.handles = handles; } catch { /* frozen error object: nothing was absorbed */ }
      throw e;
    }
    for (const o of candidates) {
      // A chunk's own geometry is transformed in place (it is freed right
      // after); a shared or multiply-used one is copied (W10-4).
      const cloned = !!o.geometry.userData.shared || geoUse.get(o.geometry) > 1;
      const geo = cloned ? o.geometry.clone() : o.geometry;
      const movedMatrix = !o.matrixWorld.equals(IDENTITY);
      if (movedMatrix) { geo.applyMatrix4(o.matrixWorld); geo.boundingSphere = null; }
      try {
        handles.push(this.add(geo, o.material, o.castShadow, o.receiveShadow));
      } catch (e) {
        // Leave this mesh unbatched and untransformed so a retry is safe (G20).
        console.warn('[batcher] absorb skipped a mesh:', e);
        if (cloned) geo.dispose();
        else if (movedMatrix) { geo.applyMatrix4(o.matrixWorld.clone().invert()); geo.boundingSphere = null; }
        continue;
      }
      geo.dispose();
      moved.push(o);
    }
    for (const o of moved) o.removeFromParent();
    return handles;
  }
  /** Free every batch (their geometry and the batch's own data textures; materials are left to their owners). */
  dispose() {
    this.disposed = true;
    for (const { bm } of this.batches.values()) { bm.removeFromParent(); bm.dispose(); }
    this.batches.clear();
  }

  /** Pieces drawn / slots / vertex capacity per batch, for profiling. */
  stats() {
    return [...this.batches.values()].map(({ bm, nextV, created, freeInst, pool }) => ({ material: bm.material.type, live: created - freeInst, slots: pool.length + created - freeInst, usedV: nextV, capV: nextV + bm.unusedVertexCount }));
  }

  /** Vertex capacity of all batches together (for profiling). */
  totalCapacity() {
    let v = 0;
    for (const { bm, nextV } of this.batches.values()) v += nextV + bm.unusedVertexCount;
    return v;
  }
}

/**
 * Distance culling for an island-wide static group (places / transport /
 * missing-places): every plain mesh in the group starts hidden and is shown
 * only while the camera is within `show` metres of its bounding sphere
 * (hidden again past `hide`, so the gap is hysteresis against flicker).
 * Fog runs 300-1900 m, so at the 1150 m show radius a landmark is already
 * ~53% fogged when it appears; nothing pops in at normal view distances.
 *
 * Why a sentinel mesh: the horizon update calls for these groups carry no
 * camera position, and this module must not change their signatures. One
 * degenerate (zero-area, colour/depth-write off) mesh per group receives
 * onBeforeRender with the real camera every frame; it costs one draw call
 * and draws no fragments. Visibility changes land on the next frame (the
 * render list is already projected), which the hysteresis absorbs.
 *
 * Per-frame budget: a rotating slice of `budget` entries is re-checked per
 * render (full sweep on the first render and after a >200 m camera jump,
 * e.g. fast travel), so the check itself never spikes a frame.
 *
 * Not culled: InstancedMesh (instances can span the island; one call each
 * anyway), BatchedMesh/SkinnedMesh, meshes that start hidden (their owner
 * toggles them), and anything under an `exclude`d object (animated parts:
 * ferris wheel, gondolas, blinking lights...). Colliders, footprints and
 * map markers are data, not meshes, and are untouched by this.
 *
 * Returns { count, show, hide, visibleCount(), update(x, z) } and also
 * stores it on group.userData.distanceCulling for profiling.
 */
export function addDistanceCulling(group, THREE_NS, { exclude = null, show = 1150, hide = 1325, budget = 512 } = {}) {
  const T = THREE_NS || THREE;
  group.updateMatrixWorld(true);
  const entries = [];
  const centre = new T.Vector3(), scale = new T.Vector3();
  const excluded = (o) => {
    for (let a = o; a && a !== group; a = a.parent) {
      if (a.visible === false) return true;               // owner-hidden: never reveal
      if (exclude && exclude.has(a)) return true;          // animated subtree
    }
    return false;
  };
  group.traverse((o) => {
    if (!o.isMesh || o.isInstancedMesh || o.isBatchedMesh || o.isSkinnedMesh || !o.geometry) return;
    if (excluded(o)) return;
    if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
    const bs = o.geometry.boundingSphere;
    centre.copy(bs.center).applyMatrix4(o.matrixWorld);
    o.getWorldScale(scale);
    const r = bs.radius * Math.max(Math.abs(scale.x), Math.abs(scale.y), Math.abs(scale.z));
    entries.push({ o, x: centre.x, z: centre.z, r: Number.isFinite(r) ? r : 0 });
    o.visible = false;   // revealed by the first sweep if near; distant geometry is never uploaded
  });

  let cursor = 0, lastX = null, lastZ = null;
  const check = (e, cx, cz) => {
    const d = Math.hypot(e.x - cx, e.z - cz) - e.r;
    if (e.o.visible) { if (d > hide) e.o.visible = false; }
    else if (d < show) e.o.visible = true;
  };
  const api = {
    count: entries.length, show, hide,
    visibleCount() { let n = 0; for (const e of entries) if (e.o.visible) n++; return n; },
    /** Full sweep from a known position (profiling / teleport settle). */
    update(x, z) { for (const e of entries) check(e, x, z); lastX = x; lastZ = z; },
  };

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(new Float32Array(9), 3));   // one degenerate triangle
  const sentinel = new T.Mesh(geo, new T.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false, fog: false }));
  sentinel.name = 'distance-cull-sentinel';
  sentinel.frustumCulled = false;
  sentinel.matrixAutoUpdate = false;
  const camPos = new T.Vector3();
  sentinel.onBeforeRender = (renderer, scene, camera) => {
    if (!camera || !camera.isPerspectiveCamera) return;   // shadow camera is orthographic: ignore it
    camera.getWorldPosition(camPos);
    const cx = camPos.x, cz = camPos.z;
    if (lastX === null || Math.hypot(cx - lastX, cz - lastZ) > 200) { api.update(cx, cz); return; }
    lastX = cx; lastZ = cz;
    const n = Math.min(budget, entries.length);
    for (let i = 0; i < n; i++) { check(entries[cursor], cx, cz); cursor = (cursor + 1) % entries.length; }
  };
  group.add(sentinel);
  group.userData.distanceCulling = api;
  return api;
}
