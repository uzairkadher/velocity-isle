// feat-water.js -- water features for Velocity Isle (Three.js, primitives only).
// River ribbon, lake/pond discs, swamp + reeds, two waterfalls, the Isle Dam
// (curved gravity wall + reservoir + powerhouse + spillway), bridge parapets
// and pillars for every span in W.spans, a ferry pier and two fishing piers.
// No new model files, no big assets. All heights are read from the World at
// runtime (W.baseHeight / W.spans / W.samples), so the module follows the
// terrain instead of hard-coding it. Deterministic: fixed values, plus
// mulberry32(77) for the swamp reeds.
import { RIVER, LAKES, PONDS, SWAMP, SEA_LEVEL } from './worlddef.js';
import { distToPolyline, mulberry32 } from './world.js';

export const WATER_FOOTPRINTS = [];

// Animated waterfall materials from the last buildWater call, for updateWater.
let _anims = [];
let _prevGroup = null;   // for rebuild disposal (L5)
let _buildingGroup = null;   // group under construction, so a throw can dispose it

function disposeGroup(group) {
  // dispose whether or not the caller already detached it from its parent,
  // including InstancedMesh instance buffers (parapets/pillars/reeds/posts)
  if (group.parent) group.parent.remove(group);
  const seen = new Set();
  group.traverse((o) => {
    if (o.isInstancedMesh) o.dispose();
    if (o.geometry && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
    const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of mats) if (!seen.has(m)) {
      seen.add(m);
      for (const k of Object.keys(m)) if (m[k] && m[k].isTexture && !seen.has(m[k])) { seen.add(m[k]); m[k].dispose(); }
      m.dispose();
    }
  });
}
const ALL_BODIES = [...LAKES, ...PONDS];

// ---------------------------------------------------------------- helpers
function textTexture(THREE, text, opts = {}) {
  const { w = 512, h = 128, bg = '#20242a', fg = '#ffffff', font = 'bold 64px sans-serif', border = null } = opts;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  if (border) { ctx.strokeStyle = border; ctx.lineWidth = 8; ctx.strokeRect(5, 5, w - 10, h - 10); }
  ctx.fillStyle = fg; ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function makeSign(THREE, text, w, h, opts = {}) {
  const tex = textTexture(THREE, text, opts);
  const mat = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.7 });
  const g = new THREE.Group();
  const front = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  const back = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
  back.rotation.y = Math.PI;   // readable from behind, not mirrored
  back.position.z = -0.02;
  g.add(front, back);
  return g;
}

// Walk a 2D polyline, returning points every `step` metres plus the endpoints.
function samplePolyline(pts, step) {
  if (!(step > 0)) step = 20;
  const out = [{ x: pts[0][0], z: pts[0][1], d: 0 }];
  let acc = 0, next = step;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    if (len < 1e-9) continue;
    while (acc + len >= next) {
      const f = (next - acc) / len;
      out.push({ x: ax + dx * f, z: az + dz * f, d: next });
      next += step;
    }
    acc += len;
  }
  const last = pts[pts.length - 1];
  out.push({ x: last[0], z: last[1], d: acc });
  return { samples: out, length: acc };
}

// Nearest point on a 2D polyline to (x, z), with its distance along the line.
function projectOnPolyline(x, z, pts) {
  let best = { x: pts[0][0], z: pts[0][1], dist: Infinity, d: 0, seg: 0 };
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
    let t = L2 > 0 ? ((x - ax) * dx + (z - az) * dz) / L2 : 0;
    t = Math.min(1, Math.max(0, t));
    const px = ax + dx * t, pz = az + dz * t;
    const dd = Math.hypot(x - px, z - pz);
    if (dd < best.dist) best = { x: px, z: pz, dist: dd, d: acc + Math.hypot(dx, dz) * t, seg: i };
    acc += Math.hypot(dx, dz);
  }
  return best;
}

// Point at distance `d` along a 2D polyline, plus the segment direction there.
function pointAtDistance(pts, d) {
  d = Math.max(0, d);
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz);
    if (acc + len >= d) {
      const f = len > 0 ? (d - acc) / len : 0;
      return { x: ax + dx * f, z: az + dz * f, dir: [dx / (len || 1), dz / (len || 1)] };
    }
    acc += len;
  }
  const last = pts[pts.length - 1], prev = pts[pts.length - 2];
  const dx = last[0] - prev[0], dz = last[1] - prev[1], len = Math.hypot(dx, dz) || 1;
  return { x: last[0], z: last[1], dir: [dx / len, dz / len] };
}

// Flat ribbon following 2D samples; yFn(i, sample) gives each vertex height.
function ribbonGeometry(THREE, samples, halfWidth, yFn) {
  const n = samples.length;
  const pos = new Float32Array(n * 2 * 3);
  const idx = [];
  for (let i = 0; i < n; i++) {
    const p = samples[i];
    const a = samples[Math.max(0, i - 1)], b = samples[Math.min(n - 1, i + 1)];
    let dx = b.x - a.x, dz = b.z - a.z;
    const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    const nx = -dz, nz = dx;
    const y = yFn(i, p);
    pos.set([p.x + nx * halfWidth, y, p.z + nz * halfWidth], i * 6);
    pos.set([p.x - nx * halfWidth, y, p.z - nz * halfWidth], i * 6 + 3);
    if (i > 0) {
      const a0 = (i - 1) * 2, b0 = i * 2;
      idx.push(a0, a0 + 1, b0, a0 + 1, b0 + 1, b0);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

function flatDisc(THREE, radius, mat) {
  const geo = new THREE.CircleGeometry(radius, 48);
  geo.rotateX(-Math.PI / 2);
  return new THREE.Mesh(geo, mat);
}

// Water disc trimmed to the shoreline: a flat circle of fixed radius floats
// over the downhill side of a tilted bowl (Mirror Lake's rim hung 1.27 m
// over the slope). Each ring vertex sits where the ground first rises to
// the water level along its angle (capped at maxR), so the edge meets the
// bank all round; ground poking through inside the disc is fine (islands).
function shorelineDisc(THREE, W, cx, cz, waterY, maxR, mat) {
  const SEG = 72, pos = [0, 0, 0], idx = [];
  let minR = maxR, maxUsed = 0;
  for (let i = 0; i < SEG; i++) {
    const th = (i / SEG) * Math.PI * 2, c = Math.cos(th), sn = Math.sin(th);
    let r = maxR;
    for (let d = 4; d <= maxR; d += 2) {
      if (W.baseHeight(cx + c * d, cz + sn * d) >= waterY) { r = d; break; }
    }
    minR = Math.min(minR, r); maxUsed = Math.max(maxUsed, r);
    pos.push(c * r, 0, sn * r);
  }
  for (let i = 0; i < SEG; i++) idx.push(0, 1 + (i + 1) % SEG, 1 + i);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(cx, waterY, cz);
  mesh.userData.shoreMinR = minR; mesh.userData.shoreMaxR = maxUsed;
  return mesh;
}

function box(THREE, w, h, d, mat, x, y, z, ry = 0) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  if (ry) m.rotation.y = ry;
  return m;
}

function tubeBetween(THREE, a, b, r, mat, group, name) {
  const dir = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = dir.length();
  if (len < 1e-9) return null;
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, len, 10), mat);
  mesh.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  if (name) mesh.name = name;
  group.add(mesh);
  return mesh;
}

function instancedFrom(THREE, geo, mat, items, name) {
  if (!items.length) { const g = new THREE.Group(); g.name = name; return g; }
  const m = new THREE.InstancedMesh(geo, mat, items.length);
  const d = new THREE.Object3D();
  items.forEach((it, i) => {
    d.position.set(it.p[0], it.p[1], it.p[2]);
    d.rotation.set(it.rx || 0, it.ry || 0, it.rz || 0);
    const s = it.s || [1, 1, 1];
    d.scale.set(s[0], s[1], s[2]);
    d.updateMatrix();
    m.setMatrixAt(i, d.matrix);
  });
  m.instanceMatrix.needsUpdate = true;
  m.frustumCulled = false;
  m.name = name;
  return m;
}

// Nearest sample on a DIFFERENT road than roadIdx (via the World's grid).
function nearestOtherRoad(W, x, z, roadIdx) {
  const cell = W.cell || 40;
  let best = -1, bd = Infinity;
  const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
  for (let ring = 0; ring <= 3; ring++) {
    for (let dx = -ring; dx <= ring; dx++) for (let dz = -ring; dz <= ring; dz++) {
      if (Math.max(Math.abs(dx), Math.abs(dz)) !== ring) continue;
      const list = W.grid.get(W._cellKey ? W._cellKey(cx + dx, cz + dz) : `${cx + dx},${cz + dz}`);
      if (!list) continue;
      for (const i of list) {
        const s = W.samples[i];
        if (s.road === roadIdx) continue;
        const d2 = (s.p.x - x) * (s.p.x - x) + (s.p.z - z) * (s.p.z - z);
        if (d2 < bd) { bd = d2; best = i; }
      }
    }
    if (best >= 0 && Math.sqrt(bd) < ring * cell) break;
  }
  return best >= 0 ? { idx: best, dist: Math.sqrt(bd), sample: W.samples[best] } : null;
}

// ---------------------------------------------------------------- main build
export function buildWater(scene, W, THREE) {
  try {
    return buildWaterInner(scene, W, THREE);
  } catch (e) {
    // A throw part-way (canvas context failure, missing lake in worlddef)
    // used to leak the partially built group: never added, never reachable
    // for disposal. Dispose it, clear the state it half-wrote, rethrow.
    if (_buildingGroup) { disposeGroup(_buildingGroup); _buildingGroup = null; }
    _anims = [];
    WATER_FOOTPRINTS.length = 0;
    throw e;
  }
}

function buildWaterInner(scene, W, THREE) {
  if (_prevGroup) {
    disposeGroup(_prevGroup);
    _prevGroup = null;
  }
  // clear animation/footprint state up front: if this build throws part-way,
  // updateWater must not animate the disposed group and the footprints must
  // not describe water that no longer exists
  _anims = [];
  WATER_FOOTPRINTS.length = 0;
  const group = new THREE.Group();
  group.name = 'water';
  _buildingGroup = group;
  const stats = { river: null, lakes: [], swamp: null, dam: null, spans: [], ferry: null, fishing: [] };
  const fallAnims = [];

  // Shared materials (sea style from horizon.js).
  const waterMat = new THREE.MeshStandardMaterial({ color: 0x2277cc, roughness: 0.2, metalness: 0.35, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
  const swampMat = new THREE.MeshStandardMaterial({ color: 0x2a7a5e, roughness: 0.35, metalness: 0.2, transparent: true, opacity: 0.7, side: THREE.DoubleSide });
  const fallMat = () => new THREE.MeshStandardMaterial({ color: 0xdff2ff, roughness: 0.15, metalness: 0.1, transparent: true, opacity: 0.72, side: THREE.DoubleSide });
  const foamMat = new THREE.MeshStandardMaterial({ color: 0xf4fbff, roughness: 0.4, metalness: 0, transparent: true, opacity: 0.85, side: THREE.DoubleSide });
  const concreteMat = new THREE.MeshStandardMaterial({ color: 0x9a9a92, roughness: 0.9, metalness: 0 });
  const concreteDarkMat = new THREE.MeshStandardMaterial({ color: 0x6f6f68, roughness: 0.95, metalness: 0 });
  const woodMat = new THREE.MeshStandardMaterial({ color: 0x8a6b46, roughness: 0.9, metalness: 0 });
  const woodDarkMat = new THREE.MeshStandardMaterial({ color: 0x6b4f33, roughness: 0.9, metalness: 0 });
  const reedMat = new THREE.MeshStandardMaterial({ color: 0x4a7d2e, roughness: 1, metalness: 0 });
  const metalMat = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.4, metalness: 0.6 });

  // ------------------------------------------------ 1. River ribbon
  // Water 1 m above the carved channel floor, so the ribbon descends with the
  // river from the mountains (floor ~173 m) to the sea (floor ~0 m).
  const river = samplePolyline(RIVER.points, 20);
  const riverY = river.samples.map((p) => W.baseHeight(p.x, p.z) + 1);
  const riverMesh = new THREE.Mesh(
    ribbonGeometry(THREE, river.samples, 7, (i) => riverY[i]),
    waterMat,
  );
  riverMesh.name = 'river-water';
  group.add(riverMesh);
  stats.river = { samples: river.samples.length, length: +river.length.toFixed(0), yNorth: +riverY[0].toFixed(2), ySouth: +riverY[riverY.length - 1].toFixed(2) };

  // ------------------------------------------------ 2. Lakes and ponds
  // Water 2 m above the carved floor, but never above the spill level: on a
  // tilted bowl the lowest rim point caps the level (Forest Pond and North
  // Pond only hold ~0.4 m / ~0.15 m before spilling over their low rim).
  const lakeWater = new Map();
  for (const L of ALL_BODIES) {
    const floorY = W.baseHeight(L.x, L.z);
    let rimMin = Infinity;
    for (let a = 0; a < 8; a++) {
      const th = a * Math.PI / 4;
      rimMin = Math.min(rimMin, W.baseHeight(L.x + Math.cos(th) * L.r, L.z + Math.sin(th) * L.r));
    }
    const waterY = Math.min(floorY + 2, rimMin - 0.3);
    lakeWater.set(L.name, waterY);
    const disc = shorelineDisc(THREE, W, L.x, L.z, waterY, L.r * 0.9, waterMat);
    disc.name = `lake-${L.name}`;
    group.add(disc);
    const rimY = Math.min(
      W.baseHeight(L.x + L.r, L.z), W.baseHeight(L.x - L.r, L.z),
      W.baseHeight(L.x, L.z + L.r), W.baseHeight(L.x, L.z - L.r),
    );
    stats.lakes.push({ name: L.name, x: L.x, z: L.z, r: L.r, waterY: +waterY.toFixed(2), floorY: +floorY.toFixed(2), rimY: +rimY.toFixed(2), spillY: +rimMin.toFixed(2), capped: waterY < floorY + 2, shoreMinR: +disc.userData.shoreMinR.toFixed(1), shoreMaxR: +disc.userData.shoreMaxR.toFixed(1) });
  }

  // ------------------------------------------------ 3. Swamp + reeds
  const swampFloor = W.baseHeight(SWAMP.x, SWAMP.z);
  const swampY = swampFloor + 0.5;
  const swampDisc = shorelineDisc(THREE, W, SWAMP.x, SWAMP.z, swampY, 300, swampMat);
  swampDisc.name = 'swamp-water';
  group.add(swampDisc);
  stats.swamp = { x: SWAMP.x, z: SWAMP.z, waterY: +swampY.toFixed(2), floorY: +swampFloor.toFixed(2), shoreMinR: +swampDisc.userData.shoreMinR.toFixed(1), shoreMaxR: +swampDisc.userData.shoreMaxR.toFixed(1) };
  {
    const rnd = mulberry32(77);
    const reedItems = [];
    for (let t = 0; t < 40; t++) {
      const a = rnd() * Math.PI * 2, rr = 30 + rnd() * 230;
      const x = SWAMP.x + Math.cos(a) * rr, z = SWAMP.z + Math.sin(a) * rr;
      const gy = W.baseHeight(x, z);
      for (let k = 0; k < 3; k++) {
        const h = 1.6 + rnd() * 1.0;
        reedItems.push({
          p: [x + (rnd() - 0.5) * 0.8, gy + h / 2, z + (rnd() - 0.5) * 0.8],
          rx: (rnd() - 0.5) * 0.25, rz: (rnd() - 0.5) * 0.25,
          s: [1, h, 1],
        });
      }
    }
    group.add(instancedFrom(THREE, new THREE.ConeGeometry(0.09, 1, 5), reedMat, reedItems, 'swamp-reeds'));
    stats.swamp.reeds = reedItems.length;
  }

  // ------------------------------------------------ 4a. Upper-reach waterfall
  // Steepest 60 m window of the first river segment, near (300, -1800):
  // the channel drops from ~173 m to ~146 m over that reach.
  {
    const upper = samplePolyline([RIVER.points[0], RIVER.points[1]], 10);
    const ys = upper.samples.map((p) => W.baseHeight(p.x, p.z) + 1);
    let bestI = 0, bestDrop = -Infinity;
    for (let i = 0; i + 6 < ys.length; i++) {
      const drop = ys[i] - ys[i + 6];
      if (drop > bestDrop) { bestDrop = drop; bestI = i; }
    }
    const top = upper.samples[bestI], bot = upper.samples[bestI + 6];
    const dirX = bot.x - top.x, dirZ = bot.z - top.z;
    const dl = Math.hypot(dirX, dirZ) || 1;
    const ux = dirX / dl, uz = dirZ / dl;
    // Rock face: the side of the channel where the ground is higher.
    const sideA = W.baseHeight(top.x - uz * 6, top.z + ux * 6);
    const sideB = W.baseHeight(top.x + uz * 6, top.z - ux * 6);
    const sgn = sideA > sideB ? 1 : -1;   // offset toward the higher bank (side A is -uz,+ux)
    const cx = (top.x + bot.x) / 2 - uz * sgn * 5;
    const cz = (top.z + bot.z) / 2 + ux * sgn * 5;
    const topY = ys[bestI] + 1.5, botY = ys[bestI + 6] - 0.5;
    const fall = new THREE.Mesh(new THREE.PlaneGeometry(8, Math.max(1, topY - botY)), fallMat());
    fall.position.set(cx, (topY + botY) / 2, cz);
    fall.rotation.y = Math.atan2(ux, uz);
    fall.name = 'waterfall-upper';
    group.add(fall);
    fallAnims.push({ mat: fall.material, phase: 0 });
    const foam = flatDisc(THREE, 5, foamMat);
    foam.position.set(bot.x, ys[bestI + 6] + 0.25, bot.z);
    foam.name = 'waterfall-upper-foam';
    group.add(foam);
    stats.upperFall = { x: +cx.toFixed(1), z: +cz.toFixed(1), topY: +topY.toFixed(2), botY: +botY.toFixed(2), drop: +bestDrop.toFixed(2) };
  }

  // ------------------------------------------------ 5. THE ISLE DAM
  // Across the river at (-450, 700). The wall centre sits on the river
  // centreline nearest that point, so the wall is centred on the channel.
  const damNominal = { x: -450, z: 700 };
  const damProj = projectOnPolyline(damNominal.x, damNominal.z, RIVER.points);
  const M = { x: damProj.x, z: damProj.z };
  const segDir = pointAtDistance(RIVER.points, damProj.d).dir;
  const dDown = { x: segDir[0], z: segDir[1] };          // downstream (south)
  const dUp = { x: -segDir[0], z: -segDir[1] };          // upstream (north)
  const wAxis = { x: -dDown.z, z: dDown.x };             // along the wall
  const floorC = W.baseHeight(M.x, M.z);
  const foundY = floorC - 2;                            // foundation, below the channel floor
  const crestY = foundY + 35;                           // 35 m gravity wall
  const downPt = { x: M.x + dDown.x * 120, z: M.z + dDown.z * 120 };
  const downWaterY = W.baseHeight(downPt.x, downPt.z) + 1;
  const reservoirY = downWaterY + 8;                    // reservoir 8 m above the tailwater
  {
    // Curved wall: 9 jointed segments on an arc (R 150 m, chord 120 m,
    // sagitta ~12.5 m bulging upstream), each a concrete box + crest walkway.
    const R = 150, halfChord = 60;
    const halfAng = Math.asin(halfChord / R);
    const centreDist = Math.sqrt(R * R - halfChord * halfChord);
    const O = { x: M.x + dDown.x * centreDist, z: M.z + dDown.z * centreDist };
    const segLen = 2 * R * Math.sin((2 * halfAng / 9) / 2) + 0.8;
    const wallGeo = new THREE.BoxGeometry(segLen, 35, 7);
    const crestGeo = new THREE.BoxGeometry(segLen, 0.6, 8.4);
    for (let i = 0; i < 9; i++) {
      const phi = -halfAng + (i + 0.5) * (2 * halfAng / 9);
      const px = O.x + R * (Math.cos(phi) * dUp.x + Math.sin(phi) * wAxis.x);
      const pz = O.z + R * (Math.cos(phi) * dUp.z + Math.sin(phi) * wAxis.z);
      const tx = -Math.sin(phi) * dUp.x + Math.cos(phi) * wAxis.x;
      const tz = -Math.sin(phi) * dUp.z + Math.cos(phi) * wAxis.z;
      const ry = Math.atan2(-tz, tx);
      const seg = new THREE.Mesh(wallGeo, concreteMat);
      seg.position.set(px, foundY + 17.5, pz);
      seg.rotation.y = ry;
      seg.name = 'dam-wall';
      group.add(seg);
      const crest = new THREE.Mesh(crestGeo, concreteDarkMat);
      crest.position.set(px, crestY + 0.3, pz);
      crest.rotation.y = ry;
      crest.name = 'dam-crest';
      group.add(crest);
    }
    // Abutments: concrete blocks tying each wall end down to the valley sides.
    for (const sgn of [-1, 1]) {
      const ex = M.x + wAxis.x * sgn * 66, ez = M.z + wAxis.z * sgn * 66;
      const gy = W.baseHeight(ex, ez);
      const ab = box(THREE, 12, Math.max(8, crestY - gy), 10, concreteDarkMat,
        ex, (crestY + gy) / 2, ez, Math.atan2(-wAxis.z, wAxis.x));
      ab.name = 'dam-abutment';
      group.add(ab);
    }
    // Downstream-face offset (along dDown from M) at wall-axis position
    // `off`: the arc bulges ~12.5 m upstream of M at the centre, so
    // attachments placed relative to M floated ~13 m off the face.
    // centreline(off) = centreDist - sqrt(R^2 - off^2); face is +3.5 (half
    // the 7 m wall thickness) downstream of the centreline.
    const faceDown = (off) => centreDist - Math.sqrt(Math.max(0, R * R - off * off)) + 3.5;
    // Sign on the downstream face. Offset by the face at the sign's ENDS
    // (offset 9), not its centre: the flat 18 m plane at faceDown(0)+0.2
    // clipped ~0.07 m into the curved face at both ends.
    const sign = makeSign(THREE, 'ISLE DAM', 18, 4.5, { bg: '#20242a', fg: '#ffd23f', font: 'bold 72px sans-serif', border: '#ffd23f' });
    sign.position.set(M.x + dDown.x * (faceDown(9) + 0.2), crestY - 6, M.z + dDown.z * (faceDown(9) + 0.2));
    sign.rotation.y = Math.atan2(dDown.x, dDown.z);
    sign.name = 'dam-sign';
    group.add(sign);

    // Reservoir: flat ribbon up the river valley ~400 m upstream of the dam,
    // ending at the wall's upstream face, not at M -- ending at M put
    // ~9 m of reservoir surface through the wall and out the downstream face.
    // The upstream face is 16.0 m upstream of M at the centre (12.5 m
    // sagitta + 3.5 m half-thickness) but only ~15.4 m at the ribbon's
    // edges (half-width 14 on the arc), so a flat end at 16 left a ~0.6 m
    // dry strip at both edges; end at 15.4 and the centre meets the wall
    // (0.6 m of plane inside the wall thickness, never visible).
    const resSamples = [];
    const startD = Math.max(0, damProj.d - 400);
    const endD = Math.max(startD, damProj.d - 15.4);
    for (let d = startD; d <= endD; d += 20) {
      const p = pointAtDistance(RIVER.points, d);
      resSamples.push({ x: p.x, z: p.z });
    }
    { const p = pointAtDistance(RIVER.points, endD); resSamples.push({ x: p.x, z: p.z }); }
    const resMesh = new THREE.Mesh(ribbonGeometry(THREE, resSamples, 14, () => reservoirY), waterMat);
    resMesh.name = 'dam-reservoir';
    group.add(resMesh);

    // Powerhouse at the toe of the dam, astride the channel, long axis along the wall.
    const P = { x: M.x + dDown.x * 26, z: M.z + dDown.z * 26 };
    const pFloor = W.baseHeight(P.x, P.z);
    const phRy = Math.atan2(-wAxis.z, wAxis.x);
    const ph = box(THREE, 46, 9, 13, concreteDarkMat, P.x, pFloor + 4.5, P.z, phRy);
    ph.name = 'dam-powerhouse';
    group.add(ph);
    const phRoof = box(THREE, 47, 0.5, 14, concreteMat, P.x, pFloor + 9.25, P.z, phRy);
    phRoof.name = 'dam-powerhouse-roof';
    group.add(phRoof);
    const turbGeo = new THREE.CylinderGeometry(2.2, 2.2, 3, 12);
    for (const off of [-15, -5, 5, 15]) {
      const t = new THREE.Mesh(turbGeo, metalMat);
      t.position.set(P.x + wAxis.x * off, pFloor + 11, P.z + wAxis.z * off);
      t.name = 'dam-turbine';
      group.add(t);
    }
    // Penstocks: 3 pipes down the downstream face into the powerhouse roof.
    for (const off of [-12, 0, 12]) {
      const fd = faceDown(off) + 0.3;
      tubeBetween(THREE,
        { x: M.x + wAxis.x * off + dDown.x * fd, y: crestY - 1, z: M.z + wAxis.z * off + dDown.z * fd },
        { x: P.x + wAxis.x * off, y: pFloor + 9.5, z: P.z + wAxis.z * off },
        1.2, metalMat, group, 'dam-penstock');
    }

    // Spillway waterfall (b): over the dam face at the east end, into the tailwater.
    // Rotate the plane to the arc tangent at offset 38 and offset it along
    // the face normal there: a flat plane square to dDown floated 1.74 m in
    // front of the curved face at one edge and buried 1.41 m inside the
    // wall at the other. Face point is on the R-3.5 arc from O; the
    // downstream normal points back toward O.
    const spillPhi = Math.asin(38 / R);
    const spillDir = { x: Math.cos(spillPhi) * dUp.x + Math.sin(spillPhi) * wAxis.x, z: Math.cos(spillPhi) * dUp.z + Math.sin(spillPhi) * wAxis.z };
    const spillX = O.x + (R - 3.5 - 0.3) * spillDir.x;
    const spillZ = O.z + (R - 3.5 - 0.3) * spillDir.z;
    const spillTan = { x: -Math.sin(spillPhi) * dUp.x + Math.cos(spillPhi) * wAxis.x, z: -Math.sin(spillPhi) * dUp.z + Math.cos(spillPhi) * wAxis.z };
    const spillTop = Math.min(crestY - 0.5, reservoirY + 0.5), spillBot = downWaterY + 0.5;   // spills from reservoir level, not the crest
    const spill = new THREE.Mesh(new THREE.PlaneGeometry(12, Math.max(1, spillTop - spillBot)), fallMat());
    spill.position.set(spillX, (spillTop + spillBot) / 2, spillZ);
    spill.rotation.y = Math.atan2(-spillTan.z, spillTan.x);
    spill.name = 'waterfall-dam';
    group.add(spill);
    fallAnims.push({ mat: spill.material, phase: 1.7 });
    const spillFoam = flatDisc(THREE, 6.5, foamMat);
    spillFoam.position.set(spillX - spillDir.x * 6, downWaterY + 0.3, spillZ - spillDir.z * 6);
    spillFoam.name = 'waterfall-dam-foam';
    group.add(spillFoam);

    stats.dam = {
      nominal: damNominal, centre: { x: +M.x.toFixed(1), z: +M.z.toFixed(1) },
      foundationY: +foundY.toFixed(2), crestY: +crestY.toFixed(2), height: 35,
      reservoirY: +reservoirY.toFixed(2), downstreamY: +downWaterY.toFixed(2),
      drop: +(reservoirY - downWaterY).toFixed(2),
      powerhouse: { x: +P.x.toFixed(1), z: +P.z.toFixed(1), floorY: +pFloor.toFixed(2) },
      spillway: { x: +spillX.toFixed(1), z: +spillZ.toFixed(1), topY: +spillTop.toFixed(2), botY: +spillBot.toFixed(2) },
    };
  }

  // ------------------------------------------------ 6. Bridge parapets + pillars
  {
    const parapetItems = [];
    const pillarItems = [];
    const spanStats = [];
    for (const span of W.spans || []) {
      const road = W.getRoad(span.road);
      if (!road) continue;
      const roadIdx = W.roads.indexOf(road);
      let parapets = 0, pillars = 0, maxPillarH = 0;
      for (let k = span.k0; k <= span.k1; k++) {
        const s = W.samples[road.i0 + k];
        if (!s || s.road !== roadIdx) continue;
        const ry = Math.atan2(-s.t.z, s.t.x);
        for (const side of [1, -1]) {
          parapetItems.push({
            p: [s.p.x + s.n.x * side * (s.hw - 0.3), s.p.y + (road.yOff || 0) + 0.45, s.p.z + s.n.z * side * (s.hw - 0.3)],
            ry,
          });
          parapets++;
        }
      }
      // One pier every ~24 m, clear of the river channel and of any road below.
      for (let k = span.k0 + 4; k <= span.k1 - 4; k += 12) {
        const s = W.samples[road.i0 + k];
        if (!s || s.road !== roadIdx) continue;
        let px = s.p.x, pz = s.p.z;
        let topY = s.p.y + (road.yOff || 0);   // underside of the rendered deck
        const groundAt = (x, z) => W.terrainHeight ? W.terrainHeight(x, z) : W.baseHeight(x, z);
        const riverD = distToPolyline(px, pz, RIVER.points);
        // shift clear of the channel: half-width 9 m + the actual foot
        // radius + 0.5 (a flat 11 m left a 2.4 m foot reaching 8.6 m from
        // the centreline, inside the channel); if the shift would take the
        // pier off the deck laterally (narrow decks), skip this pier instead
        const footRest = 2.4 * Math.min(3, Math.max(0.45, (topY - groundAt(px, pz) - 0.3) / 45));
        const riverClear = Math.max(11, 9 + footRest + 0.5);
        if (riverD < riverClear) {
          const near = projectOnPolyline(px, pz, RIVER.points);
          let ox = px - near.x, oz = pz - near.z;
          const ol = Math.hypot(ox, oz);
          if (ol < 0.01) { ox = s.n.x; oz = s.n.z; } else { ox /= ol; oz /= ol; }
          const qx = near.x + ox * riverClear, qz = near.z + oz * riverClear;
          if (Math.abs((qx - s.p.x) * s.n.x + (qz - s.p.z) * s.n.z) > s.hw) continue;
          px = qx; pz = qz;
        }
        // sit on the rendered terrain, not the natural ground: where terrain
        // hugs another road or a pad the two differ and bases floated/buried
        let groundY = groundAt(px, pz);
        let h = topY - groundY - 0.3;
        let cutting = false;
        if (h < 1.5) {
          cutting = true;
          // Ground at or above the deck: the deck crosses a cutting or a
          // hillside (the flyover over the ring: natural ground 41-46 m,
          // deck 32-37 m). Stand the pier beside the road below instead,
          // shifted along the deck so it clears that road, still under it.
          const cross = nearestOtherRoad(W, px, pz, roadIdx);
          if (!cross || cross.dist >= 25 || cross.sample.p.y >= topY - 1.5) continue;
          const o = cross.sample;
          const relX = px - o.p.x, relZ = pz - o.p.z;
          const along = relX * s.t.x + relZ * s.t.z;
          const lat = relX * s.n.x + relZ * s.n.z;
          const side = along >= 0 ? 1 : -1;
          px = o.p.x + s.t.x * side * (o.hw + 5) + s.n.x * lat;
          pz = o.p.z + s.t.z * side * (o.hw + 5) + s.n.z * lat;
          // Deck height at the shifted position (the deck may be ramping).
          let bestK = k, bd = Infinity;
          for (let kk = Math.max(span.k0, k - 15); kk <= Math.min(span.k1, k + 15); kk++) {
            const q = W.samples[road.i0 + kk];
            const dd = (q.p.x - px) * (q.p.x - px) + (q.p.z - pz) * (q.p.z - pz);
            if (dd < bd) { bd = dd; bestK = kk; }
          }
          topY = W.samples[road.i0 + bestK].p.y + (road.yOff || 0);
          groundY = o.p.y - 0.12;
          h = topY - groundY - 0.3;
          if (h < 1.5) continue;
        }
        // Foot width scales with height (a 138 m viaduct pier on a 2.4 m
        // foot radius was a toothpick), continuously: the old h>15 branch
        // jumped the foot radius 1.08 -> 2.4 m as h crossed 15.
        const footScale = Math.min(3, Math.max(0.45, h / 45));
        const footR = 2.4 * footScale;
        if (!cutting) {
          // Ground was sampled at the pier centre only: on a slope the
          // downhill edge of a wide foot floated (5.54 m on the mesa
          // viaduct). Sink the base to the lowest terrain under the foot.
          // Not in the cutting branch, where the base sits on the road
          // below's shoulder by construction.
          let minEdge = groundY;
          for (let a = 0; a < 8; a++) {
            const th = a * Math.PI / 4;
            minEdge = Math.min(minEdge, groundAt(px + Math.cos(th) * footR, pz + Math.sin(th) * footR));
          }
          h += groundY - minEdge;
          groundY = minEdge;
        }
        const other = nearestOtherRoad(W, px, pz, roadIdx);
        // the clearance margin is the actual foot radius, not a blanket 3 m
        // (a pier on the verge is fine)
        if (other && other.dist < other.sample.hw + footR && other.sample.p.y > groundY + 1 && other.sample.p.y < topY - 1) continue;
        pillarItems.push({ p: [px, groundY + h / 2, pz], s: [footScale, h, footScale] });
        pillars++;
        maxPillarH = Math.max(maxPillarH, h);
      }
      spanStats.push({ road: span.road, kind: span.kind, deckY: span.deckY, parapets, pillars, maxPillarH: +maxPillarH.toFixed(1) });
    }
    if (parapetItems.length) {
      group.add(instancedFrom(THREE, new THREE.BoxGeometry(2.4, 0.9, 0.4), concreteMat, parapetItems, 'span-parapets'));
    }
    if (pillarItems.length) {
      // Tapered concrete pier: wide foot, narrower top; scaled per instance.
      group.add(instancedFrom(THREE, new THREE.CylinderGeometry(1.0, 2.4, 1, 8), concreteMat, pillarItems, 'span-pillars'));
    }
    stats.spans = spanStats;
    stats.pillarTotal = pillarItems.length;
    stats.parapetTotal = parapetItems.length;
  }

  // ------------------------------------------------ 7 + 8. Piers (shared wooden posts)
  const woodPosts = []; // {p:[x,y,z], s:[sx,sy,sz]} unit cylinder r 0.18 h 1
  function addPost(x, topY, bottomY) {
    const h = Math.max(0.5, topY - bottomY);
    woodPosts.push({ p: [x[0], bottomY + h / 2, x[1]], s: [1, h, 1] });
  }
  function addPostPair(x, z, topY, alongX) {
    // Two posts across the deck width (3 m), from the deck down to the ground.
    for (const off of [-1.3, 1.3]) {
      const gx = alongX ? x : x + off;
      const gz = alongX ? z + off : z;
      addPost([gx, gz], topY, W.baseHeight(gx, gz));
    }
  }

  // 7. Ferry pier at (1200, 2300): find the real waterline south of there,
  // deck on the beach, 40 m out to sea (+z), terminal hut + sign ashore.
  {
    let waterlineZ = null, landZ = 2560;
    for (let z = 2300; z <= 2800; z += 5) {
      if (W.baseHeight(1200, z) < SEA_LEVEL) { waterlineZ = z; landZ = z - 5; break; }
    }
    if (waterlineZ === null) { console.warn('[feat-water] ferry pier: no waterline found south of (1200,2300); using z=2600'); waterlineZ = 2600; }
    const deckY = W.baseHeight(1200, landZ) + 0.7;
    const deck = box(THREE, 4, 0.35, 42, woodMat, 1200, deckY, landZ + 20);
    deck.name = 'ferry-pier-deck';
    group.add(deck);
    for (let z = landZ + 2; z <= landZ + 40; z += 5) {
      for (const off of [-1.7, 1.7]) addPost([1200 + off, z], deckY - 0.2, Math.max(W.baseHeight(1200 + off, z), SEA_LEVEL - 7));
    }
    // Terminal hut beside the land end, clear of the pier deck.
    const hutX = 1209, hutZ = landZ - 10;
    const hutGround = W.baseHeight(hutX, hutZ);
    const hut = box(THREE, 5, 3, 4, woodDarkMat, hutX, hutGround + 1.5, hutZ);
    hut.name = 'ferry-terminal-hut';
    group.add(hut);
    const hutRoof = box(THREE, 5.8, 0.25, 4.8, concreteDarkMat, hutX, hutGround + 3.15, hutZ);
    hutRoof.rotation.x = 0.12;
    hutRoof.name = 'ferry-terminal-roof';
    group.add(hutRoof);
    const fsign = makeSign(THREE, 'FERRY TERMINAL', 6, 1.5, { w: 512, h: 128, bg: '#1d4e6b', fg: '#ffffff', font: 'bold 44px sans-serif' });
    fsign.position.set(1200, hutGround + 2.4, landZ - 5);
    fsign.rotation.y = Math.PI;
    fsign.name = 'ferry-terminal-sign';
    group.add(fsign);
    addPost([1197.4, landZ - 5], hutGround + 1.7, hutGround);
    addPost([1202.6, landZ - 5], hutGround + 1.7, hutGround);
    stats.ferry = { x: 1200, waterlineZ, landZ, deckY: +deckY.toFixed(2), hut: { x: hutX, z: hutZ } };
  }

  // 8a. Fishing pier, Mirror Lake east shore: start at the water's edge.
  {
    const L = LAKES.find((l) => l.name === 'Mirror Lake');
    const waterY = lakeWater.get(L.name);
    let shoreX = L.x + L.r * 0.9, shoreFound = false;
    for (let x = L.x + 80; x <= L.x + L.r; x += 2) {
      if (W.baseHeight(x, L.z) > waterY) { shoreX = x; shoreFound = true; break; }
    }
    if (!shoreFound) console.warn('[feat-water] Mirror Lake fishing pier: no shore crossing found; using default shoreX');
    const deckY = waterY + 0.6;
    const deck = box(THREE, 15, 0.3, 3, woodMat, shoreX - 7.5, deckY, L.z);
    deck.name = 'fishing-mirror-deck';
    group.add(deck);
    for (const dx of [-2, -8, -14]) {
      addPostPair(shoreX + dx, L.z, deckY - 0.15, true);
    }
    const step = box(THREE, 1.5, 0.6, 3, woodDarkMat, shoreX + 0.8, waterY + 0.3, L.z);
    step.name = 'fishing-mirror-step';
    group.add(step);
    stats.fishing.push({ name: 'Mirror Lake', x: +(shoreX - 7.5).toFixed(1), z: L.z, deckY: +deckY.toFixed(2), waterY: +waterY.toFixed(2), shoreX: +shoreX.toFixed(1) });
  }

  // 8b. Fishing pier, river bank at (-600, 1200): deck from the water's edge
  // back over the channel, + a FISHING sign on the bank.
  {
    const rp = { x: -600, z: 1200 };
    const waterY = W.baseHeight(rp.x, rp.z) + 1;
    const proj = projectOnPolyline(rp.x, rp.z, RIVER.points);
    const dir = pointAtDistance(RIVER.points, proj.d).dir;
    const n = { x: dir[1], z: -dir[0] }; // east bank side
    if (n.x < 0) { n.x = -n.x; n.z = -n.z; }
    let edgeOff = 10, edgeFound = false;
    for (let off = 4; off <= 20; off += 1) {
      if (W.baseHeight(rp.x + n.x * off, rp.z + n.z * off) > waterY) { edgeOff = off; edgeFound = true; break; }
    }
    if (!edgeFound) console.warn('[feat-water] river fishing pier: no bank crossing found; using default edgeOff');
    const deckY = waterY + 0.7;
    const cx = rp.x + n.x * (edgeOff - 4.5), cz = rp.z + n.z * (edgeOff - 4.5);
    const deck = box(THREE, 9, 0.3, 3, woodMat, cx, deckY, cz, Math.atan2(-n.z, n.x));
    deck.name = 'fishing-river-deck';
    group.add(deck);
    for (const off of [edgeOff - 1, edgeOff - 5, edgeOff - 8]) {
      const px = rp.x + n.x * off, pz = rp.z + n.z * off;
      for (const along of [-1.2, 1.2]) {
        const gx = px + dir[0] * along, gz = pz + dir[1] * along;
        addPost([gx, gz], deckY - 0.15, W.baseHeight(gx, gz));
      }
    }
    const bankX = rp.x + n.x * (edgeOff + 2), bankZ = rp.z + n.z * (edgeOff + 2);
    const bankY = W.baseHeight(bankX, bankZ);
    const fsign = makeSign(THREE, 'FISHING', 3, 1.2, { w: 256, h: 96, bg: '#2a4a22', fg: '#ffffff', font: 'bold 52px sans-serif' });
    fsign.position.set(bankX, bankY + 2.1, bankZ);
    fsign.rotation.y = Math.atan2(-n.x, -n.z);
    fsign.name = 'fishing-river-sign';
    group.add(fsign);
    addPost([bankX - 1.2, bankZ], bankY + 1.5, bankY);
    addPost([bankX + 1.2, bankZ], bankY + 1.5, bankY);
    stats.fishing.push({ name: 'Isle River', x: +cx.toFixed(1), z: +cz.toFixed(1), deckY: +deckY.toFixed(2), waterY: +waterY.toFixed(2), edgeOff });
  }

  // Shared wooden posts for all three piers (one instanced mesh).
  if (woodPosts.length) {
    group.add(instancedFrom(THREE, new THREE.CylinderGeometry(0.18, 0.18, 1, 6), woodDarkMat, woodPosts, 'pier-posts'));
    stats.woodPosts = woodPosts.length;
  }

  // Footprints for the sweep check (actual placed positions).
  WATER_FOOTPRINTS.length = 0;
  WATER_FOOTPRINTS.push(
    // centred on the placed wall centre M, not the nominal point: the east
    // abutment is 81.8 m from nominal (-450, 700), outside the old r70
    { x: stats.dam.centre.x, z: stats.dam.centre.z, r: 85, label: 'Isle Dam' },
    { x: stats.dam.powerhouse.x, z: stats.dam.powerhouse.z, r: 28, label: 'Dam Powerhouse' },
    { x: stats.ferry.hut.x, z: stats.ferry.hut.z, r: 9, label: 'Ferry Terminal' },
    { x: stats.fishing[0].x, z: stats.fishing[0].z, r: 10, label: 'Fishing Pier (Mirror Lake)' },
    { x: stats.fishing[1].x, z: stats.fishing[1].z, r: 9, label: 'Fishing Pier (Isle River)' },
  );

  group.userData.waterStats = stats;
  group.userData._waterAnims = fallAnims;
  _anims = fallAnims;
  let meshCount = 0;
  group.traverse((o) => { if (o.isMesh) meshCount++; });
  stats.meshCount = meshCount;
  _prevGroup = group;
  _buildingGroup = null;
  scene.add(group);
  return group;
}

// Cheap shimmer for the two waterfalls. Pass the group buildWater returned;
// without it, animates the most recently built group.
export function updateWater(dt, t, group) {
  if (!Number.isFinite(t)) return;
  if (group && group !== _prevGroup) return;   // stale group from an earlier build: its materials are disposed
  const anims = group ? (group.userData && group.userData._waterAnims) || [] : _anims;
  for (const a of anims) a.mat.opacity = 0.62 + 0.13 * Math.sin(t * 2.0 + a.phase);
}
