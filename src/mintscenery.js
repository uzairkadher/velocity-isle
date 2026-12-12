// Scenery GLBs (CC0): 12 Mint models (mintdotgg/free-3d-models), 7 Polyfork
// models (lucas-martinic/polyfork-catalog, CC BY 4.0 — GLB only, credit in
// CREDITS.md) and 5 3DAssets.dev models (CC0), all optimized with
// gltf-transform (textures 2048 -> 512 JPEG, meshopt + quantization):
// Mint 13.18 MB -> 1.91 MB, Polyfork 1.42 MB -> ~0.30 MB, 3DAssets 0.15 MB
// -> ~0.13 MB, all in assets/scenery/.
//
//   Mint: palm, redwood, jungle-tree, bush, rock, boulder, lamp, cone,
//     traffic-light, fence, lighthouse, shop
//   Polyfork: guardrail, crash-barrier, checkered-flag, billboard,
//     street-sign, pine, cactus
//   3DAssets.dev: oak, entry-barrier, fern, dune-grass, umbrella
//
// Why this file exists: buildScenery() and the Horizon are synchronous, so the
// GLBs are preloaded once at startup into templates (same pattern as
// glbcars.js). The placement functions below only add props when the templates
// are ready; if a file fails to load the game simply has no props of that
// kind, never a broken race or world. All placement is deterministic (seeded
// mulberry32), clear of the drivable road surface and checkpoints: nothing
// here blocks driving or confuses the track.
//
// Most models are one mesh, so each model type is drawn as InstancedMeshes
// (one per 400 m spatial cell, so frustum culling still works). Models with
// several meshes (crash barrier, street sign, oak, dune grass, umbrella)
// keep one template per mesh part and are instanced part by part with the
// same placements. One-off landmarks (lighthouse, shop) are single
// instances. The entry barrier is not instanced at all: it is a Group
// template (its barrier arm is a separate node that lifts on race start),
// cloned at each start/finish line.
//
// Scale: the geometry is normalised once at load (bottom on y=0, centred on
// x/z, uniform scale to its real-world target height) and instance scale
// only varies it a little after that. Multi-mesh models are normalised as
// one unit: the union bbox of all parts sets the shared scale/offset, so
// the parts keep their relative positions.
//
// Orientation (measured from the geometry, 8 Dec): the traffic light's head
// faces model +Z, so it is rotated to face oncoming traffic; the fence's
// long axis is model X, so it is rotated to run along the track; the street
// lamp is radially symmetric, any rotation works. The guardrail, crash
// barrier and billboard are also long on model X, so they run along the
// road the same way; the billboard and checkered flag are flat planes, so
// their materials are DoubleSide (otherwise the face can point away from
// the road). The entry barrier's arm extends along model +X from its post.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { markShared, markSharedPart } from './scenekit.js';   // AUD8-INFO-01: flag template assets shared
import { coastDist, inWater } from './world.js';
import { SEA_LEVEL } from './worlddef.js';

/** file: under assets/scenery/. height: real-world target height in metres. doubleSide: flat faces that must read from both sides. */
export const MINT_SCENERY = {
  palm: { file: 'palm.glb', height: 6.5, shadow: true },
  redwood: { file: 'redwood.glb', height: 22, shadow: true },
  jungleTree: { file: 'jungle-tree.glb', height: 8, shadow: true },
  bush: { file: 'bush.glb', height: 1.5 },
  rock: { file: 'rock.glb', height: 2 },
  boulder: { file: 'boulder.glb', height: 2.4 },
  lamp: { file: 'lamp.glb', height: 7, shadow: true },
  cone: { file: 'cone.glb', height: 0.75 },
  trafficLight: { file: 'traffic-light.glb', height: 5.5, shadow: true },
  fence: { file: 'fence.glb', height: 1.0 },
  lighthouse: { file: 'lighthouse.glb', height: 18, shadow: true },
  shop: { file: 'shop.glb', height: 6.5, shadow: true },
  guardrail: { file: 'guardrail.glb', height: 0.9 },
  crashBarrier: { file: 'crash-barrier.glb', height: 1.24 },
  checkeredFlag: { file: 'checkered-flag.glb', height: 1.85, doubleSide: true },
  billboard: { file: 'billboard.glb', height: 6.67, doubleSide: true },
  streetSign: { file: 'street-sign.glb', height: 2.4, doubleSide: true },
  pine: { file: 'pine.glb', height: 7, shadow: true },
  cactus: { file: 'cactus.glb', height: 4, shadow: true },
  oak: { file: 'oak.glb', height: 9, shadow: true },
  fern: { file: 'fern.glb', height: 0.6 },
  duneGrass: { file: 'dune-grass.glb', height: 0.7 },
  umbrella: { file: 'umbrella.glb', height: 2.2 },
};

/** The entry barrier is a Group template, not an instanced model (see header). */
const ENTRY_BARRIER = { file: 'entry-barrier.glb', group: null };

const TEMPLATES = new Map();
let preloadPromise = null;
let preloadAttempts = 0;
const MAX_PRELOAD_ATTEMPTS = 3;   // partial failures retry, but a permanently missing file is not hammered (G10)

// Deterministic pseudo-random, same shape as scenery.js.
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

/**
 * Dequantize every non-float attribute to Float32. The optimized GLBs store
 * positions/normals/UVs as normalized integers (KHR_mesh_quantization);
 * three.js round-trips those through [-1, 1] when writing them back, so a
 * transform that scales a model past 1 unit (a 6.5 m palm, an 18 m
 * lighthouse) wraps its vertices into garbage. Models scaled to 2 m or less
 * survived by luck, which is why the cone and fence looked right while the
 * palm, lamp and lighthouse rendered as scrambled blobs. Float32 costs a
 * little GPU memory; the download stays small. Runs BEFORE any matrix is
 * baked in: several models carry non-identity node transforms (Polyfork
 * steer matrices, a 2.5x body scale), and baking those into a still
 * quantized geometry would clamp the vertices.
 */
function dequantize(geo) {
  for (const name of Object.keys(geo.attributes)) {
    const attr = geo.attributes[name];
    if (attr.array instanceof Float32Array) continue;
    const out = new Float32Array(attr.count * attr.itemSize);
    for (let i = 0; i < attr.count; i++) {
      for (let k = 0; k < attr.itemSize; k++) out[i * attr.itemSize + k] = attr.getComponent(i, k);
    }
    geo.setAttribute(name, new THREE.BufferAttribute(out, attr.itemSize));
  }
  return geo;
}

/**
 * Normalise a model's parts as one unit: the union bbox of all (baked,
 * dequantized) part geometries sets one shared scale/offset, applied to
 * every part, so the parts keep their relative positions. Bottom on y=0,
 * centred on x/z, uniform scale to `height` metres.
 */
function normalizeGeometries(geos, height) {
  const bb = new THREE.Box3();
  for (const geo of geos) {
    geo.computeBoundingBox();
    bb.union(geo.boundingBox);
  }
  const h = bb.max.y - bb.min.y;
  if (bb.isEmpty() || !isFinite(h) || h <= 0 || !isFinite(height) || height <= 0) return null;
  const s = height / h;
  const m = new THREE.Matrix4().makeScale(s, s, s);
  m.setPosition(-(bb.min.x + bb.max.x) / 2 * s, -bb.min.y * s, -(bb.min.z + bb.max.z) / 2 * s);
  for (const geo of geos) {
    geo.applyMatrix4(m);
    geo.computeBoundingSphere();
  }
  return geos;
}

/**
 * Load all scenery GLBs and build their templates. Safe to call many times:
 * the first call does the work, later calls return the same promise. A failed
 * file logs a warning and leaves that model out instead of breaking the game.
 */
export function preloadMintScenery() {
  if (preloadPromise) return preloadPromise;
  preloadAttempts++;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  preloadPromise = (async () => {
    await Promise.all(Object.entries(MINT_SCENERY).map(async ([key, cfg]) => {
      if (TEMPLATES.has(key)) return;
      try {
        const gltf = await loader.loadAsync(`./assets/scenery/${cfg.file}`);
        gltf.scene.updateMatrixWorld(true);
        const meshes = [];
        gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
        if (!meshes.length) { console.warn(`[mintscenery] ${cfg.file} has no meshes, skipped`); return; }
        const usable = meshes.filter((mesh) => !mesh.isSkinnedMesh && mesh.geometry?.attributes?.position);
        if (!usable.length) { console.warn(`[mintscenery] ${cfg.file} has no usable meshes, skipped`); return; }
        const geos = usable.map((mesh) => {
          const geo = dequantize(mesh.geometry.clone());
          geo.applyMatrix4(mesh.matrixWorld);
          return geo;
        });
        if (!normalizeGeometries(geos, cfg.height)) { console.warn(`[mintscenery] ${cfg.file} has degenerate bounds, skipped`); return; }
        const parts = [];
        usable.forEach((mesh, i) => {
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const groups = Array.isArray(mesh.material) && geos[i].groups?.length ? geos[i].groups : null;
          if (!groups) {
            const mat = mats[0];
            if (cfg.doubleSide && mat) mat.side = THREE.DoubleSide;
            if (mat) parts.push({ geometry: geos[i], material: mat });
            return;
          }
          // Material array: one part per group, geometry sliced to that group.
          for (const g of groups) {
            const mat = mats[g.materialIndex];
            if (!mat) continue;
            if (cfg.doubleSide) mat.side = THREE.DoubleSide;
            const geo = geos[i].clone();
            geo.clearGroups();
            if (geo.index) geo.setIndex(new THREE.BufferAttribute(geo.index.array.slice(g.start, g.start + g.count), 1));
            else geo.setDrawRange(g.start, g.count);
            parts.push({ geometry: geo, material: mat });
          }
        });
        if (!parts.length) return;
        // AUD8-INFO-01: the template parts are shared by reference with every
        // InstancedMesh built from them, so disposeScene must never free
        // their geometry, materials or textures on teardown.
        for (const part of parts) markSharedPart(part.geometry, part.material);
        TEMPLATES.set(key, parts);
      } catch (e) {
        console.warn(`[mintscenery] ${cfg.file} failed to load, skipped:`, e);
      }
    }));
    // Entry barrier: kept as a Group (its arm is a separate node), used
    // as-is at real size (~1.3 m tall, arm spans ~3 m from its post).
    try {
      if (!ENTRY_BARRIER.group) {
      const gltf = await loader.loadAsync(`./assets/scenery/${ENTRY_BARRIER.file}`);
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse((o) => {
        if (o.isMesh) {
          o.geometry = dequantize(o.geometry.clone());
          o.castShadow = true;
        }
      });
      ENTRY_BARRIER.group = gltf.scene;
      // AUD8-INFO-01: the barrier template is cloned at every start/finish
      // line, so its assets are shared and must survive disposeScene.
      markShared(ENTRY_BARRIER.group);
      }
    } catch (e) {
      console.warn(`[mintscenery] ${ENTRY_BARRIER.file} failed to load, skipped:`, e);
    }
    if ((TEMPLATES.size < Object.keys(MINT_SCENERY).length || !ENTRY_BARRIER.group) && preloadAttempts < MAX_PRELOAD_ATTEMPTS) preloadPromise = null;   // partial failure may be retried; loaded templates are kept (G10)
    return TEMPLATES;
  })();
  return preloadPromise;
}

/** True once a model's template is loaded and ready to instance. */
export const mintReady = (key) => TEMPLATES.has(key);

/** How many scenery model types are loaded (23 when preload finished). */
export const mintLoadedCount = () => TEMPLATES.size;

/**
 * Clone the entry barrier at a start/finish line, arm raised. Returns null
 * when the template is not loaded yet. The arm node is found by name in the
 * clone; its matrix is recomposed from TRS so the rotation takes effect
 * even when the loaded node carried a baked matrix.
 */
export function buildEntryBarrier() {
  if (!ENTRY_BARRIER.group) return null;
  const g = ENTRY_BARRIER.group.clone(true);
  let arm = null;
  g.traverse((o) => { if ((o.name || '').toLowerCase().includes('barrier-arm')) arm = o; });
  if (arm) {
    arm.matrixAutoUpdate = true;
    arm.rotation.z = 1.35;   // arm up: ~77 degrees from horizontal
    arm.updateMatrix();
  }
  return g;
}

/** One placement: { x, y, z, rot, s } — ground point, Y rotation, uniform scale. */
function addInstanced(group, key, placements, { shadow = false, cell = 400 } = {}) {
  const parts = TEMPLATES.get(key);
  if (!parts || !placements.length) return 0;
  const cells = new Map();
  for (const p of placements) {
    const k = `${Math.floor(p.x / cell)},${Math.floor(p.z / cell)}`;
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(p);
  }
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  for (const part of parts) {
    for (const list of cells.values()) {
      const im = new THREE.InstancedMesh(part.geometry, part.material, list.length);
      list.forEach((p, i) => {
        q.setFromAxisAngle(up, p.rot || 0);
        m.compose(v.set(p.x, p.y, p.z), q, sc.set(p.s || 1, p.s || 1, p.s || 1));
        im.setMatrixAt(i, m);
      });
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.castShadow = shadow;
      im.receiveShadow = false;
      im.userData.mint = key;
      group.add(im);
    }
  }
  return placements.length;
}

/** Scatter `count` placements of one model over open ground, clear of the track. */
function scatter(rand, count, cx, cz, span, margin, farFromTrack, hAt, isWater) {
  const out = [];
  let tries = 0;
  while (out.length < count && tries < count * 30) {
    tries++;
    const x = cx + (rand() - 0.5) * span;
    const z = cz + (rand() - 0.5) * span;
    if (!farFromTrack(x, z, margin)) continue;
    if (isWater && isWater(x, z)) continue;
    out.push({ x, z, rot: rand() * Math.PI * 2, s: 0.85 + rand() * 0.45, y: hAt(x, z) });
  }
  return out;
}

/**
 * Mint props for a race circuit or point-to-point stage. `track` is a Track
 * (samples with p/n/heading/wall, bounds, theme, terrainHeight,
 * nearestGlobal). Returns the number of instances added (0 when the
 * templates are not loaded yet).
 */
export function addMintSceneryForTrack(group, track, quality = 'high', exclude = null) {
  if (!TEMPLATES.size) return 0;
  const highQ = quality !== 'low';
  const k = highQ ? 1 : 0.5;
  const th = track.theme;
  const rand = mulberry32(track.def.id.length * 7919 + track.count + 101);
  const b = track.bounds;
  const cx = (b.minX + b.maxX) / 2, cz = (b.minZ + b.maxZ) / 2;
  const extent = Math.max(b.maxX - b.minX, b.maxZ - b.minZ);
  const hAt = (x, z) => track.terrainHeight(x, z);
  const farFromTrack = (x, z, margin) => track.nearestGlobal(x, z).dist > margin;
  const isWater = th.water != null ? (x, z) => z > b.maxZ + 60 : null;
  const wall = track.wallOffset;
  let n = 0;
  // exclude (e.g. the grandstand footprint, W10-2) filters placements after
  // their rand() draws, so the seeded stream is unchanged.
  const place = (key, list) => { n += addInstanced(group, key, exclude ? list.filter((p) => !exclude(p.x, p.z)) : list, { shadow: !!MINT_SCENERY[key].shadow }); };

  // Scattered trees, bushes and rocks, by biome.
  const S = (key, count, margin) => place(key, scatter(rand, Math.round(count * k), cx, cz, extent + 400, margin, farFromTrack, hAt, isWater));
  if (th.biome === 'coast') { S('palm', 16, wall + 7); S('jungleTree', 8, wall + 7); S('bush', 12, wall + 4); S('rock', 8, wall + 4); S('duneGrass', 10, wall + 4); S('umbrella', 5, wall + 4); }
  else if (th.biome === 'forest') { S('redwood', 14, wall + 7); S('jungleTree', 10, wall + 7); S('bush', 12, wall + 4); S('rock', 10, wall + 4); S('boulder', 6, wall + 4); S('pine', 12, wall + 7); S('oak', 8, wall + 7); S('fern', 10, wall + 4); }
  else if (th.biome === 'meadow') { S('jungleTree', 12, wall + 7); S('bush', 14, wall + 4); S('rock', 8, wall + 4); S('boulder', 6, wall + 4); S('oak', 12, wall + 7); S('fern', 8, wall + 4); }
  else if (th.biome === 'desert') { S('boulder', 12, wall + 4); S('rock', 12, wall + 4); S('bush', 8, wall + 4); S('cactus', 14, wall + 4); }
  else if (th.biome === 'alpine') { S('redwood', 10, wall + 7); S('rock', 12, wall + 4); S('boulder', 8, wall + 4); S('bush', 6, wall + 4); S('pine', 14, wall + 7); S('oak', 4, wall + 7); }
  if (th.buildings) { S('shop', 3, wall + 18); S('bush', 6, wall + 4); }

  // Lighthouse on the coastal tracks: on land near the sea, clear of the
  // track, and above the waterline (the ground past the track rolls down
  // below sea level, so a fixed offset seaward would sink it).
  if (th.water != null) {
    let placed = false;
    for (const zOff of [30, 60, 100, 140]) {
      if (placed) break;
      for (const dx of [0.3, -0.35, 0.45]) {
        const x = cx + extent * dx, z = b.maxZ + zOff;
        if (hAt(x, z) > track.seaLevel + 1 && farFromTrack(x, z, wall + 12)) {
          place('lighthouse', [{ x, z, rot: rand() * Math.PI * 2, s: 1, y: hAt(x, z) }]);
          placed = true;
          break;
        }
      }
    }
  }

  // Roadside: lamps, traffic lights, cones and fence, all outside the wall.
  const roadside = (idx, side, off) => {
    const s = track.samples[idx];
    return { x: s.p.x + s.n.x * side * (s.wall + off), z: s.p.z + s.n.z * side * (s.wall + off), s };
  };
  // Clear of EVERY track leg, not just the origin sample: at a hairpin the
  // other leg may be wider, so compare against the nearest sample's wall
  // (W10-1, same shape as scenery.js vegetation/boards). Also keep roadside
  // props out of the coastal water band, as scatter already does.
  const roadsideClear = (x, z, s, margin) => {
    if (isWater && isWater(x, z)) return false;
    const near = track.nearestGlobal(x, z);
    return near.dist >= (track.samples[near.idx]?.wall ?? s.wall) + margin;
  };
  if (!th.buildings) {
    const lamps = [];
    // Start 52 m down-track: sample 0 already has a traffic light on each side.
    for (let i = 26; i < track.count && lamps.length < Math.round(16 * k); i += 26) {
      const side = (Math.floor(i / 26) % 2) ? 1 : -1;
      const { x, z, s } = roadside(i, side, 1.6);
      if (!roadsideClear(x, z, s, 1)) continue;
      lamps.push({ x, z, rot: rand() * Math.PI * 2, s: 1, y: hAt(x, z) });
    }
    place('lamp', lamps);
  }
  // Traffic lights at the start line, facing the oncoming cars (head faces +Z).
  const lights = [];
  for (const side of [-1, 1]) {
    if (!track.count) break;
    const { x, z, s } = roadside(0, side, 2.0);
    lights.push({ x, z, rot: s.heading + Math.PI, s: 1, y: hAt(x, z) });
  }
  place('trafficLight', lights);
  // Cones in a row along the outside of the start straight.
  const cones = [];
  for (let i = 4; i < Math.min(36, track.count) && cones.length < Math.round(8 * k); i += 4) {
    const { x, z, s } = roadside(i, 1, 1.2);
    if (!roadsideClear(x, z, s, 0.6)) continue;
    cones.push({ x, z, rot: rand() * Math.PI * 2, s: 1, y: hAt(x, z) });
  }
  place('cone', cones);
  // Wooden fence along one side after the start (one segment per 2 m sample,
  // long axis X rotated to run along the track), rural themes only.
  if (!th.buildings) {
    const fence = [];
    const start = Math.max(0, Math.min(60, track.count - 30));
    for (let i = 0; i < 24 && track.count && fence.length < Math.round(24 * k); i++) {
      const idx = track.wrap ? track.wrap(start + i) : (start + i) % track.count;
      const { x, z, s } = roadside(idx, -1, 2.2);
      if (!roadsideClear(x, z, s, 1)) continue;
      fence.push({ x, z, rot: s.heading - Math.PI / 2, s: 1, y: hAt(x, z) });
    }
    place('fence', fence);
  }

  // Guardrails: a continuous run flanking the start straight (one 4 m
  // section per 2 m sample, long axis X rotated to run along the track).
  const rails = [];
  for (let i = 0; i < Math.min(40, track.count) && rails.length < Math.round(40 * k); i += 2) {
    for (const side of [-1, 1]) {
      const { x, z, s } = roadside(i, side, 1.5);
      if (!roadsideClear(x, z, s, 0.6)) continue;
      rails.push({ x, z, rot: s.heading - Math.PI / 2, s: 1, y: hAt(x, z) });
    }
  }
  place('guardrail', rails);
  // Crash barriers near the start line, alternating sides.
  const barriers = [];
  for (let i = 8; i < Math.min(26, track.count) && barriers.length < Math.round(4 * k); i += 4) {
    const side = (Math.floor(i / 4) % 2) ? 1 : -1;
    const { x, z, s } = roadside(i, side, 2.0);
    if (!roadsideClear(x, z, s, 0.6)) continue;
    barriers.push({ x, z, rot: s.heading - Math.PI / 2, s: 1, y: hAt(x, z) });
  }
  place('crashBarrier', barriers);
  // Checkered flags flanking the start line, facing the oncoming cars.
  const flags = [];
  for (const side of [-1, 1]) {
    if (!track.count) break;
    const { x, z, s } = roadside(Math.min(track.count - 1, Math.max(0, track.startIdx || 0)), side, 2.0);
    flags.push({ x, z, rot: s.heading + Math.PI, s: 1, y: hAt(x, z) });
  }
  place('checkeredFlag', flags);
  // Billboards along the circuit, outside the wall, faces toward the road.
  const boards = [];
  for (const frac of [0.25, 0.5, 0.75]) {
    if (!track.count) break;
    const idx = Math.min(track.count - 1, Math.floor(track.count * frac));
    const { x, z, s } = roadside(idx, 1, 6);
    if (!roadsideClear(x, z, s, 2)) continue;
    boards.push({ x, z, rot: s.heading - Math.PI / 2, s: 1, y: hAt(x, z) });
  }
  place('billboard', boards);
  // Street signs along the circuit, alternating sides.
  const signs = [];
  for (let i = 48; i < track.count && signs.length < Math.round(8 * k); i += 48) {
    const side = (Math.floor(i / 48) % 2) ? 1 : -1;
    const { x, z, s } = roadside(i, side, 1.2);
    if (!roadsideClear(x, z, s, 0.6)) continue;
    signs.push({ x, z, rot: s.heading + Math.PI, s: 1, y: hAt(x, z) });
  }
  place('streetSign', signs);
  // Entry barriers flanking the start line, arms raised; and the finish
  // line too on point-to-point stages (finishIdx is 0 on circuits).
  const entryAt = (idx) => {
    if (!Number.isFinite(idx) || idx < 0 || idx >= track.count || !track.samples[idx]) return;
    for (const side of [-1, 1]) {
      const { x, z, s } = roadside(idx, side, 2.6);
      const b = buildEntryBarrier();
      if (!b) return;
      b.position.set(x, hAt(x, z), z);
      b.rotation.y = s.heading;   // arm extends along the road, raised
      group.add(b);
      n += 1;
    }
  };
  entryAt(track.startIdx || 0);
  if (track.open && track.finishIdx) entryAt(track.finishIdx);
  return n;
}

/** Where the two fixed Mint shops ended up after the road-clearance search
 * (see shopSpot inside addMintSceneryForWorld). Reset and refilled by every
 * call; read by the verification harness. */
export const MINT_SHOP_PLACEMENTS = [];

/**
 * Mint props for the open world (Horizon). `world` is a World (samples with
 * p/n/hw/heading, terrainHeight, nearestGlobal). Same rules as the track
 * version: deterministic, clear of roads, out of the sea and the city.
 * CITY bounds come from worlddef.js, passed in by the caller.
 */
export function addMintSceneryForWorld(group, world, city, quality = 'high') {
  MINT_SHOP_PLACEMENTS.length = 0;   // never leave a previous world's placements behind
  if (!TEMPLATES.size) return 0;
  const highQ = quality !== 'low';
  const k = highQ ? 1 : 0.5;
  const rand = mulberry32(31337);
  const hAt = (x, z) => world.terrainHeight(x, z);
  const inCity = (x, z) => x > city.x0 - 90 && x < city.x1 + 90 && z > city.z0 - 90 && z < city.z1 + 90;
  const nearRoad = (x, z, gap) => {
    const near = world.nearestGlobal(x, z, 2);
    return near.idx >= 0 && near.dist - world.samples[near.idx].hw < gap;
  };
  let n = 0;
  const place = (key, list) => { n += addInstanced(group, key, list, { shadow: !!MINT_SCENERY[key].shadow }); };

  const scatterWorld = (key, count, gap, extra) => {
    const list = [];
    let tries = 0;
    while (list.length < count && tries < count * 40) {
      tries++;
      const x = (rand() - 0.5) * 5600, z = (rand() - 0.5) * 5600;
      if (coastDist(x, z) < 40) continue;   // in the sea or on the beach edge
      if (inWater(x, z, 2)) continue;       // in a lake, pond or the river
      if (inCity(x, z)) continue;
      if (nearRoad(x, z, gap)) continue;
      if (extra && !extra(x, z)) continue;
      list.push({ x, z, rot: rand() * Math.PI * 2, s: 0.85 + rand() * 0.45, y: hAt(x, z) });
    }
    place(key, list);
  };
  // Palms only near the shore; redwoods in the north half.
  scatterWorld('palm', Math.round(14 * k), 8, (x, z) => coastDist(x, z) < 130);
  scatterWorld('jungleTree', Math.round(12 * k), 10);
  scatterWorld('redwood', Math.round(8 * k), 10, (x, z) => z < 1200);
  scatterWorld('bush', Math.round(14 * k), 6);
  scatterWorld('rock', Math.round(10 * k), 6);
  scatterWorld('boulder', Math.round(6 * k), 6);
  // Pines in the forest and alpine regions, oaks on meadows, cacti on the
  // desert flats, ferns in the forest, dune grass and umbrellas near the
  // shore. Region centres/radii are from worlddef.js (REGIONS).
  const inRegion = (cx, cz, r) => (x, z) => Math.hypot(x - cx, z - cz) < r;
  scatterWorld('pine', Math.round(10 * k), 10, (x, z) => inRegion(-1900, -1200, 1100)(x, z) || z < -1800);
  scatterWorld('oak', Math.round(10 * k), 10);
  scatterWorld('cactus', Math.round(12 * k), 8, inRegion(2250, -600, 1100));
  scatterWorld('fern', Math.round(10 * k), 6, inRegion(-1900, -1200, 1100));
  scatterWorld('duneGrass', Math.round(12 * k), 6, (x, z) => coastDist(x, z) < 80);
  scatterWorld('umbrella', Math.round(6 * k), 8, (x, z) => coastDist(x, z) < 50);

  // Lighthouse on the shore, on land: try a few angles round the island.
  for (const th of [Math.PI / 2, Math.PI / 2 + 0.4, Math.PI / 2 - 0.4, Math.PI]) {
    const r = 2500;
    const x = Math.cos(th) * r, z = Math.sin(th) * r;
    if (coastDist(x, z) > 35 && hAt(x, z) > SEA_LEVEL + 1 && !nearRoad(x, z, 15) && !inCity(x, z)) {
      place('lighthouse', [{ x, z, rot: 0, s: 1, y: hAt(x, z) }]);
      break;
    }
  }
  // Two shops just outside the city. The fixed spots were never checked
  // against the roads: the south one landed dead on North Gate Rd (its centre
  // 6 m inside the road edge), blocking the road. Each spot is nudged until
  // its centre is 12 m clear of every road edge — the shop is ~10 m across,
  // so that leaves ~5 m of pavement — and skipped if no nudge clears it.
  const shopSpot = (x, z, rot) => {
    for (const [dx, dz] of [[0, 0], [-25, 0], [25, 0], [0, -25], [0, 25], [-50, 0], [50, 0], [-25, -25], [25, 25], [-50, -50], [50, 50]]) {
      const cx = x + dx, cz = z + dz;
      if (!nearRoad(cx, cz, 12) && !inCity(cx, cz) && !inWater(cx, cz, 6)) return { x: cx, z: cz, rot, s: 1, y: hAt(cx, cz) };
    }
    return null;
  };
  const shopSpots = [
    shopSpot(city.x0 - 130, (city.z0 + city.z1) / 2, Math.PI / 2),
    shopSpot((city.x0 + city.x1) / 2, city.z1 + 130, 0),
  ].filter(Boolean);
  MINT_SHOP_PLACEMENTS.length = 0;
  for (const s of shopSpots) MINT_SHOP_PLACEMENTS.push({ x: s.x, z: s.z, rot: s.rot });
  place('shop', shopSpots);

  // Roadside lamps along the roads, alternating sides. One slot per lamp
  // spread over the whole sample range (W10-13: a fixed stride spent the
  // whole cap on the first roads); within a slot, scan forward for the
  // first clear spot. nearRoad keeps a lamp off a crossing road (W10-1).
  const lamps = [];
  const lampCap = Math.round(18 * k);
  for (let slot = 0; slot < lampCap && world.count; slot++) {
    const from = Math.floor(slot * world.count / lampCap), to = Math.floor((slot + 1) * world.count / lampCap);
    const side = (slot % 2) ? 1 : -1;
    for (let i = from; i < to; i += 40) {
      const s = world.samples[i];
      const x = s.p.x + s.n.x * side * (s.hw + 1.6), z = s.p.z + s.n.z * side * (s.hw + 1.6);
      if (inCity(x, z) || inWater(x, z, 2) || nearRoad(x, z, 0.5)) continue;   // never plant roadside props in a lake/river (bridge decks) or on another road
      lamps.push({ x, z, rot: rand() * Math.PI * 2, s: 1, y: hAt(x, z) });
      break;
    }
  }
  place('lamp', lamps);
  // Cones and a fence run near the Festival hub (world.garages[0] is the HQ).
  const hub = world.garages && world.garages[0];
  if (hub) {
    const hubClear = (x, z) => !nearRoad(x, z, 2) && !inWater(x, z, 2);
    const cones = [];
    for (let i = 0; i < 6; i++) { const x = hub.x + 14 + i * 2.2, z = hub.z + 10; if (hubClear(x, z)) cones.push({ x, z, rot: 0, s: 1, y: hAt(x, z) }); }
    place('cone', cones);
    const fence = [];
    for (let i = 0; i < 12; i++) { const x = hub.x - 20 + i * 2.1, z = hub.z + 16; if (hubClear(x, z)) fence.push({ x, z, rot: Math.PI / 2, s: 1, y: hAt(x, z) }); }
    place('fence', fence);
    place('trafficLight', [
      { x: hub.x + 8, z: hub.z - 8, rot: Math.PI, s: 1, y: hAt(hub.x + 8, hub.z - 8) },
      { x: hub.x - 8, z: hub.z - 8, rot: 0, s: 1, y: hAt(hub.x - 8, hub.z - 8) },
    ].filter((p) => hubClear(p.x, p.z)));
    // Crash barriers around the hub forecourt.
    const cb = [];
    for (let i = 0; i < 4; i++) { const x = hub.x - 10 + i * 4.2, z = hub.z + 22; if (hubClear(x, z)) cb.push({ x, z, rot: 0, s: 1, y: hAt(x, z) }); }
    place('crashBarrier', cb);
  }

  // Guardrails along the highways, alternating sides (one 4 m section per
  // ~80 m of road — a full run would be thousands of instances).
  const rails = [];
  for (let i = 0; i < world.count && rails.length < Math.round(300 * k); i += 8) {
    const s = world.samples[i];
    const road = world.roadOf(i);
    if (!road || road.kind !== 'highway') continue;
    const side = (Math.floor(i / 8) % 2) ? 1 : -1;
    const x = s.p.x + s.n.x * side * (s.hw + 1.8), z = s.p.z + s.n.z * side * (s.hw + 1.8);
    if (inCity(x, z) || inWater(x, z, 2) || nearRoad(x, z, 0.5)) continue;
    rails.push({ x, z, rot: s.heading - Math.PI / 2, s: 1, y: hAt(x, z) });
  }
  place('guardrail', rails);
  // Billboards along the highways, faces toward the road.
  const boards = [];
  const boardCap = Math.round(6 * k);
  for (let slot = 0; slot < boardCap && world.count; slot++) {
    const from = Math.floor(slot * world.count / boardCap), to = Math.floor((slot + 1) * world.count / boardCap);
    for (let i = from; i < to; i += 40) {
      const s = world.samples[i];
      const road = world.roadOf(i);
      if (!road || road.kind !== 'highway') continue;
      const x = s.p.x + s.n.x * (s.hw + 8), z = s.p.z + s.n.z * (s.hw + 8);
      if (inCity(x, z) || inWater(x, z, 2) || nearRoad(x, z, 0.5)) continue;
      boards.push({ x, z, rot: s.heading - Math.PI / 2, s: 1, y: hAt(x, z) });
      break;
    }
  }
  place('billboard', boards);
  // Street signs along the roads, alternating sides.
  const signs = [];
  const signCap = Math.round(24 * k);
  for (let slot = 0; slot < signCap && world.count; slot++) {
    const from = Math.floor(slot * world.count / signCap), to = Math.floor((slot + 1) * world.count / signCap);
    const side = (slot % 2) ? 1 : -1;
    for (let i = from; i < to; i += 50) {
      const s = world.samples[i];
      const x = s.p.x + s.n.x * side * (s.hw + 1.2), z = s.p.z + s.n.z * side * (s.hw + 1.2);
      if (inCity(x, z) || inWater(x, z, 2) || nearRoad(x, z, 0.5)) continue;
      signs.push({ x, z, rot: s.heading + Math.PI, s: 1, y: hAt(x, z) });
      break;
    }
  }
  place('streetSign', signs);
  return n;
}
