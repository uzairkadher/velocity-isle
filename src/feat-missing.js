// feat-missing.js — the places the four feature children did not cover, built by the
// lead: the airport, the military airbase, petrol stations, the truck stop, the
// workshop, construction sites, police + military checkpoints, and the 5 hidden
// treasure chests. Primitives + canvas textures only, no new GLBs, no imports
// from horizon.js. Deterministic (fixed coordinates, probed clear of roads and
// procedural buildings before placement). The wiring in horizon.js calls
// buildMissing after buildPlaces, so PLACES_FOOTPRINTS is populated when the
// findSpot safety net runs.
import { mulberry32 } from './world.js';
import { PLACES_FOOTPRINTS } from './feat-places.js';
import { addDistanceCulling } from './batcher.js';

export const MISSING_FOOTPRINTS = [];
export const TREASURE_SPOTS = [
  { id: 'treasure-1', name: 'Hidden Treasure', x: -2105, z: -1800 },   // Hidden Lake east shore (was in the lake)
  { id: 'treasure-2', name: 'Hidden Treasure', x: 826, z: -2474 },
  { id: 'treasure-3', name: 'Hidden Treasure', x: 2400, z: -800 },
  { id: 'treasure-4', name: 'Hidden Treasure', x: -1900, z: 2200 },
  { id: 'treasure-5', name: 'Hidden Treasure', x: -1500, z: 500 },
];

let rng = mulberry32(20261210);
const builtGroups = new WeakMap();   // scene -> its missing-places group, replaced on rebuild (G17)
// Footprints of the build in progress; findSpot checks against these, and
// they replace MISSING_FOOTPRINTS only when the build succeeds (W9-11b).
let activeFootprints = MISSING_FOOTPRINTS;
let pendingGroup = null;   // group under construction, disposed if the build throws

function disposeGroup(group) {
  // Cached geometries/materials/sign textures are shared by many meshes:
  // dispose each once, not once per mesh (W9-12). (Merging the static
  // meshes themselves still needs draw-call measurement, left as-is.)
  const seen = new Set();
  const once = (r) => { if (r && !seen.has(r)) { seen.add(r); r.dispose(); } };
  group.traverse((o) => {
    once(o.geometry);
    for (const m of [].concat(o.material || [])) { once(m.map); once(m); }
  });
}

function makeHelpers(THREE) {
  const mats = new Map();
  const mat = (color, opts = {}) => {
    const key = color + JSON.stringify(opts);
    if (!mats.has(key)) mats.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.05, ...opts }));
    return mats.get(key);
  };
  const boxGeo = new Map(), cylGeo = new Map();
  const box = (w, h, d, color, opts) => {
    const k = `${w},${h},${d}`;
    if (!boxGeo.has(k)) boxGeo.set(k, new THREE.BoxGeometry(w, h, d));
    const m = new THREE.Mesh(boxGeo.get(k), mat(color, opts));
    m.castShadow = false; m.receiveShadow = false;
    return m;
  };
  const cyl = (rt, rb, h, color, seg = 10, opts) => {
    const k = `${rt},${rb},${h},${seg}`;
    if (!cylGeo.has(k)) cylGeo.set(k, new THREE.CylinderGeometry(rt, rb, h, seg));
    const m = new THREE.Mesh(cylGeo.get(k), mat(color, opts));
    m.castShadow = false; m.receiveShadow = false;
    return m;
  };
  const signCache = new Map();
  const signTex = (text, fg = '#ffd23f', bg = '#0a141a') => {
    const key = `${text}|${fg}|${bg}`;
    if (signCache.has(key)) return signCache.get(key);
    const c = document.createElement('canvas'); c.width = 1024; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = bg; g.fillRect(0, 0, 1024, 128);
    g.strokeStyle = fg; g.lineWidth = 6; g.strokeRect(6, 6, 1012, 116);
    g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle';
    let px = 64;
    g.font = `bold ${px}px Arial, sans-serif`;
    while (px > 20 && g.measureText(text).width > 980) { px -= 4; g.font = `bold ${px}px Arial, sans-serif`; }
    g.fillText(text, 512, 66);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    signCache.set(key, t); return t;
  };
  // A sign board on two posts, facing +z (rotate the group to face the road).
  const sign = (text, w = 12, h = 1.5, y = 3, fg, bg) => {
    const g = new THREE.Group();
    const board = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: signTex(text, fg, bg), side: THREE.DoubleSide }));
    board.position.y = y; g.add(board);
    const post = mat(0x555555);
    for (const px of [-w / 2 + 0.5, w / 2 - 0.5]) {
      const p = new THREE.Mesh(new THREE.BoxGeometry(0.25, y, 0.25), post);
      p.position.set(px, y / 2, 0); g.add(p);
    }
    return g;
  };
  const put = (group, mesh, x, y, z, rotY = 0) => { mesh.position.set(x, y, z); mesh.rotation.y = rotY; group.add(mesh); return mesh; };
  return { mat, box, cyl, sign, put };
}

// Spiral search around (x,z) for a spot clear of roads, procedural buildings,
// garages and the places module's landmarks. The coordinates in this file were
// probed clear before writing, so this is a safety net (it returns the spot
// unchanged when it is already clear).
function clearAt(W, cx, cz, needRoad = 12, needBldg = 12, ownR = 0) {
  const near = W.nearestGlobal(cx, cz, 3);
  if (near.idx >= 0 && near.dist - W.samples[near.idx].hw < needRoad + ownR) return false;
  for (const b of W.buildings) if (Math.hypot(b.x - cx, b.z - cz) < Math.max(b.w, b.d) / 2 + needBldg + ownR) return false;
  for (const g of W.garages) if (Math.hypot(g.x - cx, g.z - cz) < 25 + ownR) return false;
  for (const f of PLACES_FOOTPRINTS) if (Math.hypot(f.x - cx, f.z - cz) < (f.r || 15) + needBldg + ownR) return false;
  for (const f of activeFootprints) if (Math.hypot(f.x - cx, f.z - cz) < (f.r || 15) + ownR) return false;
  // Slope (W9-11a): flat pads/buildings sit at the centre height, so a spot
  // whose pad corners roll more than ~1 m would float at one edge and bury
  // at the other. Sample the pad corners (ownR ~ pad half-width, depth
  // ~0.7x that on every pad here) and reject rolling spots; the spiral
  // search then finds flatter ground nearby or the place is skipped.
  if (ownR > 0 && W.terrainHeight) {
    let lo = Infinity, hi = -Infinity;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const h = W.terrainHeight(cx + sx * ownR, cz + sz * ownR * 0.7);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
    if (hi - lo > 1) return false;
  }
  return true;
}

function findSpot(W, x, z, needRoad = 12, needBldg = 12, ownR = 0) {
  const clear = (cx, cz) => clearAt(W, cx, cz, needRoad, needBldg, ownR);
  if (clear(x, z)) return { x, z, moved: 0 };
  for (let r = 10; r <= 200; r += 10) for (let a = 0; a < 12; a++) {
    const cx = Math.round(x + Math.cos(a / 12 * Math.PI * 2) * r), cz = Math.round(z + Math.sin(a / 12 * Math.PI * 2) * r);
    if (clear(cx, cz)) return { x: cx, z: cz, moved: r };
  }
  return { x, z, moved: -1 };
}

export function buildMissing(scene, W, THREE) {
  // Build into a local footprint list and swap it in only on success
  // (W9-11b): a throw mid-build used to leave MISSING_FOOTPRINTS cleared/
  // partial while the previous group was still in the scene, so footprint
  // consumers and visuals disagreed until the next successful build.
  const footprints = [];
  activeFootprints = footprints;
  try {
    return buildMissingInner(scene, W, THREE, footprints);
  } catch (e) {
    activeFootprints = MISSING_FOOTPRINTS;
    if (pendingGroup) { disposeGroup(pendingGroup); pendingGroup = null; }
    throw e;
  }
}

function buildMissingInner(scene, W, THREE, footprints) {
  rng = mulberry32(20261210);      // deterministic rotations on every build
  const { mat, box, cyl, sign, put } = makeHelpers(THREE);
  const group = new THREE.Group();
  group.name = 'missing-places';
  pendingGroup = group;
  const gy = (x, z) => W.terrainHeight(x, z);
  const fp = (label, x, z, r) => footprints.push({ label, x, z, r });

  // ------------------------------------------------------------ Airport (-700, 2500)
  // International-style: terminal + control tower + a flat 600 m runway on
  // the south-coast strip (the ground under it is levelled by a rectangular
  // pad in world.js) + apron. The systems module's parked plane sits on the
  // apron at (-750, 2470). Airport Road joins it to the coast road.
  {
    const cx = -700, cz = 2500, ry = gy(cx, cz);
    const runway = box(600, 0.06, 30, 0x2a2d33, { roughness: 0.9 });
    put(group, runway, cx, ry + 0.02, cz);
    // white centreline dashes + threshold stripes at both ends
    for (let d = -280; d <= 280; d += 20) put(group, box(6, 0.02, 0.7, 0xffffff), cx + d, ry + 0.06, cz);
    for (const ex of [-292, 292]) for (const off of [-10, -3.5, 3.5, 10]) put(group, box(2, 0.02, 3, 0xffffff), cx + ex, ry + 0.06, cz + off);
    // apron (north side, between runway and terminal)
    put(group, box(120, 0.05, 26, 0x3a3d44), cx, ry + 0.02, cz - 28);
    // terminal: long low building with a glass front, north of the runway
    const ty = gy(cx, cz - 48);
    put(group, box(70, 9, 14, 0xd8d3c8), cx, ty + 4.5, cz - 48);
    put(group, box(70, 2.5, 0.5, 0x7fb3d5, { roughness: 0.2, metalness: 0.4 }), cx, ty + 5.5, cz - 41);
    put(group, box(74, 0.8, 16, 0x8a8578), cx, ty + 9.4, cz - 48);
    // control tower (~35 m): shaft + cab with a glass band
    const tx = -620, tz = 2452, tyy = gy(tx, tz);
    put(group, cyl(2.2, 3.2, 28, 0xe8e4da, 10), tx, tyy + 14, tz);
    put(group, cyl(5.5, 4.5, 5, 0x3a4a5a, 10), tx, tyy + 30.5, tz);
    put(group, cyl(5.6, 5.6, 0.6, 0x2a343e, 10), tx, tyy + 33.4, tz);
    put(group, cyl(0.3, 0.3, 3, 0x888888, 6), tx, tyy + 35, tz);
    const s = sign('VELOCITY ISLE INTERNATIONAL AIRPORT', 34, 2, 4);
    s.position.set(cx, gy(cx, 2425), 2425); s.rotation.y = 0; group.add(s);
    fp('airport', cx, cz, 320);
  }

  // ------------------------------------------------------------ Military airbase (2800, -1200)
  // N-S runway + 2 hangars + control tower + 3 parked jets + fence, on the
  // far east edge. Separate from the civilian airport. The runway runs
  // north-south (the east desert's E-W strips are all crossed by roads);
  // its ground is levelled by a pad in world.js.
  {
    const cx = 2800, cz = -1200, ry = gy(cx, cz);
    put(group, box(30, 0.06, 500, 0x2e2f33, { roughness: 0.9 }), cx, ry + 0.02, cz);
    for (let d = -230; d <= 230; d += 20) put(group, box(0.7, 0.02, 6, 0xffffff), cx, ry + 0.06, cz + d);
    for (const ez of [-242, 242]) for (const off of [-10, -3.5, 3.5, 10]) put(group, box(3, 0.02, 2, 0xffffff), cx + off, ry + 0.06, cz + ez);
    // apron + hangars (west side)
    put(group, box(24, 0.05, 110, 0x3a3d44), cx - 28, ry + 0.02, cz);
    for (const hz of [-1300, -1100]) {
      const hy = gy(2745, hz);
      put(group, box(18, 10, 26, 0x5a6b52), 2745, hy + 5, hz);
      put(group, box(18.5, 2, 26.5, 0x4a5b44), 2745, hy + 11, hz);
      put(group, box(0.6, 7, 20, 0x3a4a3a), 2754, hy + 3.5, hz);
    }
    // control tower (~28 m)
    const tx = 2745, tz = -1200, tyy = gy(tx, tz);
    put(group, cyl(2, 2.8, 22, 0x6b7a68, 10), tx, tyy + 11, tz);
    put(group, cyl(4.5, 3.8, 4, 0x2e3a2e, 10), tx, tyy + 24, tz);
    // 3 parked jets (static): fuselage + swept wings + tail, olive drab,
    // on the apron west of the runway, noses pointing south (+z, the nose
    // cone's local direction at rotation.y = 0; east would put the tails
    // into the hangars/tower behind them)
    for (const jz of [-1300, -1200, -1100]) {
      const jy = gy(2755, jz) + 0.9;
      const jet = new THREE.Group();
      const fus = cyl(0.9, 0.9, 9, 0x5a6b52, 8); fus.rotation.x = Math.PI / 2; jet.add(fus);
      const nose = cyl(0.1, 0.9, 2.5, 0x5a6b52, 8); nose.rotation.x = Math.PI / 2; nose.position.z = 5.5; jet.add(nose);
      put(jet, box(7, 0.25, 1.8, 0x4a5b44), 0, 0, 0.5);
      put(jet, box(2.2, 1.6, 0.2, 0x4a5b44), 0, 0.8, -4);
      jet.position.set(2755, jy, jz); jet.rotation.y = 0; group.add(jet);
    }
    // fence: posts + top rail around the apron (west + north + south edges)
    const fenceMat = mat(0x777777);
    const fenceRun = (x0, z0, x1, z1) => {
      const len = Math.hypot(x1 - x0, z1 - z0), n = Math.floor(len / 12);
      for (let i = 0; i <= n; i++) {
        const fx = x0 + (x1 - x0) * i / n, fz = z0 + (z1 - z0) * i / n;
        const p = new THREE.Mesh(new THREE.BoxGeometry(0.18, 2.2, 0.18), fenceMat);
        p.position.set(fx, gy(fx, fz) + 1.1, fz); group.add(p);
      }
      // segmented top rail following the post heights (one straight rail
      // floated/buried where the ground rolls under the fence line)
      for (let i = 0; i < n; i++) {
        const ax = x0 + (x1 - x0) * i / n, az = z0 + (z1 - z0) * i / n;
        const bx = x0 + (x1 - x0) * (i + 1) / n, bz = z0 + (z1 - z0) * (i + 1) / n;
        const ay = gy(ax, az) + 2.1, by = gy(bx, bz) + 2.1;
        const segLen = Math.hypot(bx - ax, bz - az, by - ay);
        const rail = box(segLen, 0.12, 0.12, 0x777777);
        rail.position.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2);
        rail.rotation.y = Math.atan2(-(bz - az), bx - ax);
        rail.rotation.z = Math.atan2(by - ay, Math.hypot(bx - ax, bz - az));
        group.add(rail);
      }
    };
    fenceRun(2720, -1370, 2720, -1030); fenceRun(2720, -1370, 2785, -1370); fenceRun(2720, -1030, 2785, -1030);
    const s = sign('ISLE AIRBASE', 14, 1.6, 3.2);
    s.position.set(2745, gy(2745, -950), -950); group.add(s);
    fp('airbase', cx, cz, 280);
  }

  // ------------------------------------------------------------ Petrol stations
  const petrol = (x, z, label) => {
    const s = findSpot(W, x, z, 10, 10, 15);
    if (s.moved < 0) return s;   // no clear spot: skip rather than land on a road
    const y = gy(s.x, s.z);
    put(group, box(30, 0.06, 20, 0x3a3d44), s.x, y + 0.03, s.z); // forecourt
    for (const px of [-5, 5]) for (const pz of [-4, 4]) put(group, box(0.5, 5, 0.5, 0x888888), s.x + px, y + 2.5, s.z + pz);
    put(group, box(14, 0.6, 10, 0xff6b1a), s.x, y + 5.3, s.z); // canopy
    for (const px of [-3, 3]) { put(group, box(1, 1.6, 0.8, 0xd8d3c8), s.x + px, y + 0.8, s.z); put(group, box(1.1, 0.5, 0.9, 0xff6b1a), s.x + px, y + 1.85, s.z); }
    const sg = sign('PETROL', 8, 1.4, 3.4);
    // Offset signs get their own clearance check (W9-11a): the pad spot
    // being clear does not make the sign spot clear.
    if (clearAt(W, s.x, s.z + 12, 2, 2, 4)) { sg.position.set(s.x, gy(s.x, s.z + 12), s.z + 12); group.add(sg); }
    fp(label, s.x, s.z, 18);
    return s;
  };
  petrol(1150, 480, 'petrol-hwy');   // Highway Petrol, beside Velocity Highway
  petrol(1715, 1435, 'petrol-city'); // City Petrol

  // ------------------------------------------------------------ Truck stop (1730, 580)
  {
    const s = findSpot(W, 1730, 580, 12, 12, 25);
    if (s.moved >= 0) {
    const y = gy(s.x, s.z);
    put(group, box(50, 0.06, 34, 0x3a3d44), s.x, y + 0.03, s.z); // rest area pad
    for (let i = 0; i < 3; i++) {
      const bx = s.x - 16 + i * 16;
      put(group, box(12, 0.05, 4, 0xffffff), bx, y + 0.07, s.z - 10); // bay line
    }
    // 2 parked trucks: cab + trailer
    for (const tx of [s.x - 16, s.x]) {
      put(group, box(2.4, 2.6, 2.2, 0x2a4a6b), tx, y + 1.3, s.z - 10);
      put(group, box(2.4, 2.8, 8, 0xd8d3c8), tx, y + 1.4, s.z - 5.5);
    }
    put(group, box(10, 4, 6, 0xc8b89a), s.x + 16, y + 2, s.z + 8); // rest building
    const sg = sign('TRUCK STOP', 10, 1.5, 3.4);
    if (clearAt(W, s.x, s.z + 19, 2, 2, 5)) { sg.position.set(s.x, gy(s.x, s.z + 19), s.z + 19); group.add(sg); }
    fp('truck-stop', s.x, s.z, 28);
    }
  }

  // ------------------------------------------------------------ Workshop (1975, 800)
  {
    const s = findSpot(W, 1975, 800, 12, 12, 13);
    if (s.moved >= 0) {
    const y = gy(s.x, s.z);
    put(group, box(26, 0.06, 20, 0x3a3d44), s.x, y + 0.03, s.z); // forecourt
    put(group, box(16, 6, 10, 0x8a9a8a), s.x, y + 3, s.z - 4);
    put(group, box(16.5, 0.7, 10.5, 0x6a7a6a), s.x, y + 6.3, s.z - 4);
    put(group, box(8, 4.5, 0.5, 0x3a4a5a), s.x, y + 2.25, s.z + 1.2); // roller door
    const sg = sign('WORKSHOP', 9, 1.5, 3.4);
    if (clearAt(W, s.x, s.z + 12, 2, 2, 4.5)) { sg.position.set(s.x, gy(s.x, s.z + 12), s.z + 12); group.add(sg); }
    fp('workshop', s.x, s.z, 16);
    }
  }

  // ------------------------------------------------------------ Construction sites
  const construction = (x, z, label) => {
    const s = findSpot(W, x, z, 12, 12, 12);
    if (s.moved < 0) return;
    const y = gy(s.x, s.z);
    // unfinished concrete frame: 4 columns + 2 floor slabs, no roof, no walls
    for (const cx of [-6, 6]) for (const cz of [-4, 4]) put(group, box(0.8, 12, 0.8, 0x9a9a92), s.x + cx, y + 6, s.z + cz);
    put(group, box(14, 0.5, 10, 0x9a9a92), s.x, y + 6, s.z);
    put(group, box(14, 0.5, 10, 0x9a9a92), s.x, y + 12, s.z);
    // scaffolding poles + platform on one side
    for (let i = 0; i < 5; i++) put(group, cyl(0.08, 0.08, 10, 0xc8a03a, 6), s.x - 8 + i * 4, y + 5, s.z + 6);
    put(group, box(16, 0.3, 1.2, 0xc8a03a), s.x, y + 8, s.z + 6);
    // crane: mast + jib + counter-jib + hook line. The mast offset gets
    // its own clearance check (W9-11a); no clear mast spot, no crane.
    const kx = s.x + 12, kz = s.z - 8, ky = gy(kx, kz);
    if (clearAt(W, kx, kz, 4, 4, 3)) {
      put(group, box(1.2, 26, 1.2, 0xffc94d), kx, ky + 13, kz);
      put(group, box(16, 0.8, 0.8, 0xffc94d), kx - 4, ky + 26, kz);
      put(group, box(6, 0.8, 0.8, 0xffc94d), kx + 6, ky + 26, kz);
      put(group, box(0.1, 8, 0.1, 0x333333), kx - 10, ky + 22, kz);
      put(group, box(1, 1, 1, 0x333333), kx - 10, ky + 17.5, kz);
    }
    const sg = sign('CONSTRUCTION', 10, 1.5, 3.2);
    if (clearAt(W, s.x, s.z + 14, 2, 2, 5)) { sg.position.set(s.x, gy(s.x, s.z + 14), s.z + 14); group.add(sg); }
    fp(label, s.x, s.z, 20);
  };
  construction(1577, 1890, 'construction-1');
  construction(2167, 1438, 'construction-2');

  // ------------------------------------------------------------ Checkpoints
  // A checkpoint sits ON its road: the barrier is a striped bar RAISED at 45
  // degrees (the car always passes under it — it never blocks the road), the
  // booth and the parked car sit on the shoulder, offset by the road normal.
  const checkpoint = (x, z, label, military) => {
    const near = W.nearestGlobal(x, z, 3);
    const s = near.idx >= 0 ? W.samples[near.idx] : null;
    const px = s ? s.p.x : x, pz = s ? s.p.z : z;
    const tx = s ? s.t.x : 1, tz = s ? s.t.z : 0;      // road direction
    const nx = s ? s.n.x : 0, nz = s ? s.n.z : 1;      // road normal (shoulder)
    const y = gy(px, pz);
    const rotY = Math.atan2(tx, tz); // barrier runs across the road
    // raised striped barrier: alternating red/white segments, tilted up 45 deg
    const bar = new THREE.Group();
    for (let i = 0; i < 6; i++) put(bar, box(1.4, 0.35, 0.35, i % 2 ? 0xffffff : 0xd83a2a), -3.5 + i * 1.4, 0, 0);
    bar.position.set(px, y + 3.2, pz); bar.rotation.y = rotY; bar.rotation.z = Math.PI / 4; group.add(bar);
    // booth + parked car + sign on the shoulder (one side only)
    const bx = px + nx * (s ? s.hw + 6 : 10), bz = pz + nz * (s ? s.hw + 6 : 10);
    const by = gy(bx, bz);
    put(group, box(3, 2.6, 2.4, military ? 0x5a6b52 : 0xe8e4da), bx, by + 1.3, bz, rotY);
    put(group, box(3.2, 0.4, 2.6, military ? 0x4a5b44 : 0x2a4a6b), bx, by + 2.8, bz, rotY);
    // parked car beside the booth (police: black/white; military: olive)
    const cxp = bx + nx * 6, czp = bz + nz * 6, cy = gy(cxp, czp);
    put(group, box(4.2, 0.7, 1.9, military ? 0x5a6b52 : 0x1a1a1a), cxp, cy + 0.7, czp, rotY);
    put(group, box(2.2, 0.6, 1.7, military ? 0x5a6b52 : 0xe8e4da), cxp, cy + 1.3, czp, rotY);
    if (!military) put(group, box(1.6, 0.25, 0.5, 0xd83a2a), cxp, cy + 1.75, czp, rotY); // light bar
    // sandbags for the military posts
    if (military) for (let i = 0; i < 6; i++) put(group, box(1.2, 0.5, 0.7, 0x8a7a5a), bx + nx * (i - 2.5) * 1.4, by + 0.25, bz + nz * (i - 2.5) * 1.4, rotY);
    const sg = sign(military ? 'MILITARY CHECKPOINT' : 'POLICE CHECKPOINT', 14, 1.6, 3.2);
    sg.position.set(px + nx * (s ? s.hw + 4 : 8), gy(px + nx * (s ? s.hw + 4 : 8), pz + nz * (s ? s.hw + 4 : 8)), pz + nz * (s ? s.hw + 4 : 8)); sg.rotation.y = rotY; group.add(sg);
    fp(label, px, pz, 14);
  };
  checkpoint(1900, 2125, 'police-city', false);   // Cannery Row, city south road
  checkpoint(800, 300, 'police-hwy', false);     // Velocity Highway
  checkpoint(-568, -2059, 'military-pass', true); // Frostpeak Pass
  checkpoint(87, -1440, 'military-spine', true); // Meridian Road

  // ------------------------------------------------------------ Hidden treasure (5 chests)
  for (const t of TREASURE_SPOTS) {
    const y = gy(t.x, t.z);
    const chest = new THREE.Group();
    put(chest, box(1.3, 0.7, 0.9, 0x8a5a2a), 0, 0.35, 0);
    put(chest, box(1.3, 0.35, 0.9, 0x6b4420), 0, 0.85, 0);
    put(chest, box(1.34, 0.12, 0.2, 0xffd23f, { metalness: 0.6, roughness: 0.3 }), 0, 0.7, 0); // gold trim band
    chest.position.set(t.x, y, t.z); chest.rotation.y = rng() * Math.PI * 2;
    group.add(chest);
    // a faint gold ring on the ground so the spot reads as special up close
    const ring = new THREE.Mesh(new THREE.RingGeometry(1.6, 2, 24), new THREE.MeshBasicMaterial({ color: 0xffd23f, transparent: true, opacity: 0.5, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(t.x, y + 0.1, t.z); group.add(ring);
    fp(t.id, t.x, t.z, 3);
  }

  // Distance-cull the static airport/airbase/station meshes island-wide.
  addDistanceCulling(group, THREE);

  const prev = builtGroups.get(scene);
  if (prev && prev !== group) { scene.remove(prev); disposeGroup(prev); }   // rebuild replaces, never duplicates (G17)
  builtGroups.set(scene, group);
  scene.add(group);
  // Success: swap the new footprints in atomically (W9-11b).
  MISSING_FOOTPRINTS.length = 0;
  MISSING_FOOTPRINTS.push(...footprints);
  activeFootprints = MISSING_FOOTPRINTS;
  pendingGroup = null;
  return group;
}
