// feat-transport.js — transport features for Velocity Isle.
// Railway, station, freight yard, abandoned tunnel mouths, roundabouts, toll
// plazas, cable car, funicular, drag strip, circuit venue, karting/dirt-bike
// furniture, helipads and a skate park. Primitives + canvas textures only,
// no new model files. All positions/heights are computed from the World at
// runtime. Deterministic (fixed values; no randomness).
// Interface: buildTransport(scene, W, THREE) -> group (group.userData.transport
// carries a verification summary), TRANSPORT_FOOTPRINTS, updateTransport(dt, t).
import { RAILWAY, RAILWAY_STATION, FREIGHT_YARD } from './worlddef.js';
import { inWater } from './world.js';
import { SYSTEMS_FOOTPRINTS } from './feat-systems.js';
import { addDistanceCulling } from './batcher.js';

// Built rail height profile (2 m samples along RAILWAY, bridge blend included),
// exported so the systems train rides the rails as built (M19).
let _railProfileY = null;
let _railProfileS = null;   // cumulative arc length of each profile sample
export function railHeightAtS(s) {
  if (!Number.isFinite(s)) return null;   // NaN must trigger the caller's fallback (C22)
  if (!_railProfileY || !_railProfileY.length) return null;
  // Interpolate on true cumulative arc length, not s/2: resampling spacing is
  // only approximately 2 m, so index arithmetic drifted metres (C22).
  const S = _railProfileS, Y = _railProfileY;
  if (s <= 0) return Y[0];
  if (s >= S[S.length - 1]) return Y[Y.length - 1];
  let lo = 0, hi = S.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (S[mid] <= s) lo = mid; else hi = mid; }
  const u = (s - S[lo]) / Math.max(1e-9, S[hi] - S[lo]);
  return Y[lo] + (Y[hi] - Y[lo]) * u;
}

export const TRANSPORT_FOOTPRINTS = [
  { x: 1200, z: 700, r: 45, label: 'Velocity Central Station' },
  { x: 1900, z: 900, r: 60, label: 'Isle Freight Yard' },
  { x: 700, z: -2300, r: 25, label: 'Abandoned tunnel (west)' },
  { x: -500, z: -2600, r: 25, label: 'Abandoned tunnel (north)' },
  { x: -904, z: 1785, r: 22, label: 'Roundabout: Velocity Highway x Millbrook Lane' },
  { x: 1525, z: 760, r: 22, label: 'Roundabout: City Bypass x Sunflower Lane' },
  { x: 1, z: 500, r: 30, label: 'Toll plaza (highway x spine)' },
  { x: 1499, z: 600, r: 30, label: 'Toll plaza (north of city)' },
  { x: 2300, z: -250, r: 420, label: 'Drag strip' },
  { x: -665, z: 1694, r: 45, label: 'Sunrise Circuit venue' },
  { x: 2000, z: -400, r: 170, label: 'Isle Karting Circuit' },
  { x: 2400, z: -1000, r: 170, label: 'Dirt Bike Loop' },
  { x: 600, z: -2000, r: 25, label: 'Cable car base station' },
  { x: 950, z: -2500, r: 40, label: 'Cable car summit / summit helipad' },
  { x: 950, z: -2500, r: 18, label: 'Summit helipad' },
  { x: 0, z: -1300, r: 25, label: 'Funicular base' },
  { x: -200, z: -1500, r: 25, label: 'Funicular top (West Peak)' },
  { x: 1650, z: 1900, r: 18, label: 'Hospital helipad' },
  { x: 1900, z: 1700, r: 18, label: 'City helipad' },
  { x: 1500, z: 2200, r: 35, label: 'Skate park' },
];

// ------------------------------------------------------------------ animation state (module scope; buildTransport fills it)
const anim = { gondolas: [], funicular: null };

// ------------------------------------------------------------------ small helpers (all use the passed THREE)
function makeHelpers(THREE, W) {
  const mats = {};
  const mat = (key, opts) => (mats[key] ||= new THREE.MeshStandardMaterial(opts));
  const box = (w, h, d, material) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  const cyl = (rt, rb, h, material, seg = 10) => new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, seg), material);
  const place = (mesh, x, y, z, rotY = 0) => { mesh.position.set(x, y, z); mesh.rotation.y = rotY; return mesh; };

  const texCache = new Map();
  function textTexture(text, bg, fg, w = 1024, h = 128, font = 'bold 64px Arial') {
    const key = `${text}|${bg}|${fg}|${w}|${h}|${font}`;
    if (texCache.has(key)) return texCache.get(key);   // repeated TOLL/crossing signs share one texture (C8)
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = fg; ctx.fillRect(0, 0, w, 10); ctx.fillRect(0, h - 10, w, 10);
    ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const label = text.toUpperCase();
    const m = /(\d+)px/.exec(font);
    if (m) {
      let px = +m[1];
      while (px > 20 && ctx.measureText(label).width > w - 70) { px -= 4; ctx.font = font.replace(/\d+px/, px + 'px'); }
    }
    ctx.fillText(label, w / 2, h / 2 + 2);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    texCache.set(key, t);
    return t;
  }
  // Sign board with the texture only on the named face(s); blank elsewhere so
  // backs do not read mirrored and sides are not stretched (C21).
  // Box material order: +x, -x, +y, -y, +z, -z. `faces` lists textured indices.
  const signMats = new Map();
  function signBoard(w, h, d, tex, faces = [4]) {
    let face = signMats.get(tex);
    if (!face) { face = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.6 }); signMats.set(tex, face); }
    const blank = mat('signblank', { color: 0x2a2d33, roughness: 0.7 });
    const mats = [blank, blank, blank, blank, blank, blank];
    for (const f of faces) mats[f] = face;
    return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mats);
  }

  /** Roadside sign: post + board with canvas text. */
  function makeSign(text, x, y, z, heading, opts = {}) {
    const g = new THREE.Group();
    const bw = opts.w || 4.4, bh = opts.h || 1.3, postH = opts.postH || 3.2;
    const post = cyl(0.12, 0.14, postH, mat('post', { color: 0x8a8f99, metalness: 0.5, roughness: 0.4 }), 6);
    post.position.y = postH / 2; g.add(post);
    const board = signBoard(bw, bh, 0.16, textTexture(text, opts.bg || '#15171d', opts.fg || '#ffffff', 1024, Math.round(1024 * bh / bw),
        `bold ${Math.round(1024 * bh / bw * 0.5)}px Arial`));
    board.position.y = postH + bh / 2 + 0.1; g.add(board);
    // Ground the sign at its own position, not the anchor's height: on a
    // steep slope an offset sign otherwise floats metres in the air.
    g.position.set(x, W && !opts.keepY ? W.terrainHeight(x, z) : y, z); g.rotation.y = heading;
    return g;
  }

  /** Crossbuck (X) + "RAILWAY CROSSING" board on a post. */
  function makeCrossbuck(x, y, z, heading) {
    const g = new THREE.Group();
    const post = cyl(0.1, 0.12, 2.8, mat('post', { color: 0x8a8f99, metalness: 0.5, roughness: 0.4 }), 6);
    post.position.y = 1.4; g.add(post);
    const white = mat('crosswhite', { color: 0xf2f2f2, roughness: 0.6 });
    for (const a of [Math.PI / 4, -Math.PI / 4]) {
      const arm = box(1.7, 0.24, 0.06, white);
      arm.position.y = 3.0; arm.rotation.z = a; g.add(arm);
    }
    const board = signBoard(2.2, 0.55, 0.08,
      textTexture('RAILWAY CROSSING', '#f2f2f2', '#111111', 1024, 256, 'bold 110px Arial'), [4, 5]);   // read from both approaches
    board.position.y = 2.35; g.add(board);
    g.position.set(x, y, z); g.rotation.y = heading;
    return g;
  }

  /** Two posts + a banner beam across a road. Returns a group centred on the road. */
  function makeGantry(span, text, bg, fg, height = 6.4) {
    const g = new THREE.Group();
    const postMat = mat('gantrypost', { color: 0x8a8f99, metalness: 0.5, roughness: 0.4 });
    const postGeo = new THREE.BoxGeometry(0.45, height, 0.45);
    for (const sd of [1, -1]) {
      const post = new THREE.Mesh(postGeo, postMat);
      post.position.set(sd * (span / 2), height / 2, 0); g.add(post);
    }
    const beam = signBoard(span + 1, 1.4, 0.8, textTexture(text, bg, fg, 1024, 128, 'bold 64px Arial'), [4, 5]);   // both traffic directions
    beam.position.set(0, height - 0.2, 0); g.add(beam);
    return g;
  }

  return { mat, box, cyl, place, textTexture, signBoard, makeSign, makeCrossbuck, makeGantry };
}

// ------------------------------------------------------------------ geometry helpers (plain data, no THREE needed)
const dist2 = (ax, az, bx, bz) => (ax - bx) ** 2 + (az - bz) ** 2;
/** Resample a polyline [[x,z],...] every `step` metres; returns [{x,z,heading}]. */
function resamplePolyline(pts, step) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const heading = Math.atan2(bx - ax, bz - az);
    const n = Math.max(1, Math.round(len / step));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      out.push({ x: ax + (bx - ax) * t, z: az + (bz - az) * t, heading });
    }
  }
  const last = pts[pts.length - 1];
  out.push({ x: last[0], z: last[1], heading: out.length ? out[out.length - 1].heading : 0 });
  return out;
}
/** Path helper: points [{x,y,z}] -> cumulative lengths + pointAt(s) with tangent. */
function makePath(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y, pts[i].z - pts[i - 1].z));
  const total = cum[cum.length - 1];
  function pointAt(s, out = {}) {
    if (!Number.isFinite(s)) s = 0;
    s = Math.max(0, Math.min(total, s));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const segLen = cum[i] - cum[i - 1] || 1;
    const t = (s - cum[i - 1]) / segLen;
    const a = pts[i - 1], b = pts[i];
    out.x = a.x + (b.x - a.x) * t; out.y = a.y + (b.y - a.y) * t; out.z = a.z + (b.z - a.z) * t;
    out.tx = (b.x - a.x) / segLen; out.ty = (b.y - a.y) / segLen; out.tz = (b.z - a.z) / segLen;
    return out;
  }
  return { total, pointAt };
}

// ------------------------------------------------------------------ main build
let _prevTransportGroup = null;
export function buildTransport(scene, W, THREE) {
  if (_prevTransportGroup) {
    // Rebuild replaces, never duplicates (C13; places got this in pass 1).
    if (_prevTransportGroup.parent) _prevTransportGroup.parent.remove(_prevTransportGroup);
    const seen = new Set();
    _prevTransportGroup.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();   // instanceMatrix GPU buffer (W3-12)
      if (o.geometry && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) if (!seen.has(m)) { seen.add(m); if (m.map && !seen.has(m.map)) { seen.add(m.map); m.map.dispose(); } m.dispose(); }
    });
    _prevTransportGroup = null;
  }
  anim.gondolas = []; anim.funicular = null;
  const H = makeHelpers(THREE, W);
  const { mat, box, cyl, place } = H;
  const g = new THREE.Group();
  g.name = 'transport';
  const summary = {
    crossings: [], station: null, yard: null, roundabouts: [], tolls: [],
    dragStrip: null, undergroundHighway: 'SKIPPED: no Velocity Highway stretch has terrain >=15m above the road on BOTH sides for >=150m (best run 0m; max both-sides rise ~13m near the flyover, ~0m near (2100,-900)), so a tunnel there would be a tube on flat ground, not a bored tunnel.',
    cableCar: null, funicular: null, venue: null, karting: null, dirtbike: null,
    helipads: [], skatePark: null, railSamples: [], skipped: [
      'Multi-storey parking garage / underground parking: the car follows a heightfield, a drivable multi-level structure is not cleanly feasible.',
      'Full multi-level stack interchange: the diamond interchange at the highway x ring crossing already exists in the data (4 ramps + flyover); that IS the interchange, no second one built.',
    ],
  };
  const steel = mat('steel', { color: 0x9aa0a8, metalness: 0.85, roughness: 0.35 });
  const rustSteel = mat('ruststeel', { color: 0x7a4a28, metalness: 0.6, roughness: 0.6 });
  const sleeperMat = mat('sleeper', { color: 0x2e2620, roughness: 1 });
  const asphalt = mat('asphalt', { color: 0x333338, roughness: 0.95 });
  const concrete = mat('concrete', { color: 0x9a9ca2, roughness: 0.9 });
  const grass = mat('grass', { color: 0x4d8a3f, roughness: 1 });

  // ---------------------------------------------------------- 1. railway + crossings
  const railPts = resamplePolyline(RAILWAY.points, 2);   // every 2 m, with heading
  const railGround = railPts.map(p => ({ ...p, y: W.terrainHeight(p.x, p.z) }));
  // River bridge: where the line crosses water the track no longer dips
  // through the river bed. Each in-water run gets a deck at bank height
  // (+0.5 m) and the profile blends up to it over ~30 m of approach, so
  // rails, sleepers and the train stay continuous over the span.
  const railY = railGround.map(p => p.y);
  const railBridges = [];
  for (let i = 0; i < railPts.length;) {
    if (!inWater(railPts[i].x, railPts[i].z)) { i++; continue; }
    let j = i;
    while (j + 1 < railPts.length && inWater(railPts[j + 1].x, railPts[j + 1].z)) j++;
    const bankA = railGround[Math.max(0, i - 8)].y, bankB = railGround[Math.min(railPts.length - 1, j + 8)].y;
    const deckY = Math.max(bankA, bankB) + 0.5;
    const APPROACH = 15;   // samples (2 m each) of blend on either side
    for (let k = Math.max(0, i - APPROACH); k <= Math.min(railPts.length - 1, j + APPROACH); k++) {
      const edge = k < i ? (k - (i - APPROACH)) / APPROACH : k > j ? ((j + APPROACH) - k) / APPROACH : 1;
      const t = edge * edge * (3 - 2 * edge);
      railY[k] = Math.max(railY[k], railGround[k].y * (1 - t) + deckY * t);
    }
    railBridges.push({ i0: i, i1: j, deckY });
    i = j + 1;
  }
  railGround.forEach((p, i) => { p.y = railY[i]; });
  _railProfileY = railY.slice(); // for railHeightAtS (M19)
  _railProfileS = [0];
  for (let i = 1; i < railPts.length; i++) _railProfileS.push(_railProfileS[i - 1] + Math.hypot(railPts[i].x - railPts[i - 1].x, railPts[i].z - railPts[i - 1].z));
  // Height at each 5 m run point via a monotonic pointer over the 2 m profile
  // (both walk the same polyline in order): O(n+m), not a full scan per call (C8).
  const railRunY = [];
  {
    const runs0 = resamplePolyline(RAILWAY.points, 5);
    let ptr = 0;
    for (const rp of runs0) {
      while (ptr < railPts.length - 1 &&
        dist2(rp.x, rp.z, railPts[ptr + 1].x, railPts[ptr + 1].z) < dist2(rp.x, rp.z, railPts[ptr].x, railPts[ptr].z)) ptr++;
      railRunY.push(railY[ptr]);
    }
  }
  // rails: instanced boxes along 5 m resampled runs (short runs hug the terrain)
  const railRuns = resamplePolyline(RAILWAY.points, 5);
  {
    const railGeo = new THREE.BoxGeometry(0.14, 0.15, 1);
    const n = railRuns.length - 1;
    const rails = new THREE.InstancedMesh(railGeo, steel, n * 2);
    const dummy = new THREE.Object3D();
    let idx = 0;
    for (let i = 0; i < n; i++) {
      const a = railRuns[i], b = railRuns[i + 1];
      const len = Math.hypot(b.x - a.x, b.z - a.z) || 0.001;
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2;
      const my = (railRunY[i] + railRunY[i + 1]) / 2 + 0.15;
      const heading = Math.atan2(b.x - a.x, b.z - a.z);
      const nx = Math.cos(heading), nz = -Math.sin(heading); // lateral unit (normal)
      for (const side of [1, -1]) {
        dummy.position.set(mx + nx * side * 0.75, my, mz + nz * side * 0.75);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(-Math.atan2(railRunY[i + 1] - railRunY[i], len), heading, 0); // pitch on grades (L9)
        dummy.scale.set(1, 1, len);
        dummy.updateMatrix();
        rails.setMatrixAt(idx++, dummy.matrix);
      }
      if (i % 25 === 0) summary.railSamples.push   // capped summary (C13)({ x: +mx.toFixed(1), z: +mz.toFixed(1), y: +my.toFixed(2) });
    }
    rails.count = idx;
    rails.instanceMatrix.needsUpdate = true;
    g.add(rails);
    // sleepers: one instanced box every 1 m (railPts are every 2 m -> two per step)
    const slGeo = new THREE.BoxGeometry(2.4, 0.08, 0.24);
    const sleepers = new THREE.InstancedMesh(slGeo, sleeperMat, railPts.length * 2);
    let si = 0;
    for (let i = 0; i < railPts.length - 1; i++) {
      const a = railPts[i], b = railPts[i + 1];
      for (let k = 0; k < 2; k++) {
        const t = k / 2, x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t;
        dummy.position.set(x, railY[i] * (1 - t) + railY[i + 1] * t + 0.06, z);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(-Math.atan2(railY[i + 1] - railY[i], Math.hypot(b.x - a.x, b.z - a.z) || 1), a.heading, 0);   // pitch on grades (C19)
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        sleepers.setMatrixAt(si++, dummy.matrix);
      }
    }
    sleepers.count = si;
    sleepers.instanceMatrix.needsUpdate = true;
    g.add(sleepers);
    // bridge decks + pillars under each water span
    for (const br of railBridges) {
      const a = railPts[br.i0], b = railPts[br.i1];
      const len = Math.hypot(b.x - a.x, b.z - a.z) + 12;
      const heading = Math.atan2(b.x - a.x, b.z - a.z);
      const deck = box(3.6, 0.4, len, concrete);
      deck.position.set((a.x + b.x) / 2, br.deckY - 0.22, (a.z + b.z) / 2);
      deck.rotation.y = heading;
      deck.name = 'railway-bridge-deck';
      g.add(deck);
      const nP = Math.max(2, Math.round(len / 12));
      for (let k = 0; k <= nP; k++) {
        const t = k / nP, px = a.x + (b.x - a.x) * t, pz = a.z + (b.z - a.z) * t;
        const bed = W.terrainHeight(px, pz);
        const h = Math.max(0.5, br.deckY - 0.4 - bed);
        const pillar = cyl(0.55, 0.7, h, concrete, 8);
        pillar.position.set(px, bed + h / 2, pz);
        pillar.name = 'railway-bridge-pillar';
        g.add(pillar);
      }
      summary.railBridges = summary.railBridges || [];
      summary.railBridges.push({ x: +((a.x + b.x) / 2).toFixed(1), z: +((a.z + b.z) / 2).toFixed(1), deckY: +br.deckY.toFixed(2), spanM: +len.toFixed(1) });
    }
  }
  // crossings: a road crosses the railway when a road sample comes within 3 m
  // of a rail point (2 m sampling on both sides, so a true crossing always lands
  // within ~2 m; parallel roads stay >=10 m away). Spatial hash over rail points.
  {
    const cell = 40, hash = new Map();
    railGround.forEach((p, i) => {
      const key = `${Math.floor(p.x / cell)},${Math.floor(p.z / cell)}`;
      (hash.get(key) || hash.set(key, []).get(key)).push(i);
    });
    const nearRail = (x, z) => {
      const cx = Math.floor(x / cell), cz = Math.floor(z / cell);
      let best = Infinity, bi = -1;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        const list = hash.get(`${cx + dx},${cz + dz}`);
        if (!list) continue;
        for (const i of list) {
          const d = dist2(x, z, railGround[i].x, railGround[i].z);
          if (d < best) { best = d; bi = i; }
        }
      }
      return { d: Math.sqrt(best), i: bi };
    };
    for (const road of W.roads) {
      // all samples within 3 m of the rail, grouped into contiguous clusters
      // (a road can cross the line twice, e.g. the ring: one crossing per cluster)
      const hits = [];
      for (let i = road.i0; i <= road.i1; i++) {
        const s = W.samples[i];
        const r = nearRail(s.p.x, s.p.z);
        if (r.d < 3) hits.push({ idx: i, d: r.d, railIdx: r.i });
      }
      const clusters = [];
      for (const h of hits) {
        const last = clusters[clusters.length - 1];
        if (last && h.idx - last[last.length - 1].idx <= 25 && Math.abs(h.railIdx - last[last.length - 1].railIdx) <= 25) last.push(h);   // two crossings near each other stay separate (C24)
        else clusters.push([h]);
      }
      for (const cluster of clusters) {
        const best = cluster.reduce((a, b) => (a.d <= b.d ? a : b));
        const s = W.samples[best.idx];
        const roadY = s.p.y;
        const railProfileY = railY[best.railIdx];   // built profile, not terrain (C24)
      // deck: flat box over the rails at the road's height, aligned to the road
      const deckG = new THREE.Group();
      const deck = box(s.hw * 2 + 6, 0.18, 6, mat('deck', { color: 0xb8b0a0, roughness: 0.9 })); // wide across road, 6 m along it (M15)
      deck.position.y = 0.09; deckG.add(deck);
      deckG.position.set(s.p.x, roadY, s.p.z);
      deckG.rotation.y = s.heading;
      g.add(deckG);
      // 2 crossbucks, one on each approach, on the right shoulder
      const tx = Math.sin(s.heading), tz = Math.cos(s.heading);
      const nx = tz, nz = -tx;
      for (const dir of [1, -1]) {
        let x = s.p.x + tx * dir * (s.hw + 5) + nx * (s.hw + 2.5);
        let z = s.p.z + tz * dir * (s.hw + 5) + nz * (s.hw + 2.5);
        // Nudge outward if another road part passes through the sign spot (C24).
        for (let k = 0; k < 3; k++) {
          const nn = W.nearestGlobal(x, z, 2);
          if (nn.idx < 0 || nn.dist > W.samples[nn.idx].hw + 1) break;
          x += nx * 3; z += nz * 3;
        }
        g.add(H.makeCrossbuck(x, W.terrainHeight(x, z), z, s.heading + (dir > 0 ? Math.PI : 0)));
      }
      summary.crossings.push({
        road: road.id, name: road.name, x: +s.p.x.toFixed(1), z: +s.p.z.toFixed(1),
        roadY: +roadY.toFixed(2), railProfileY: +railProfileY.toFixed(2),
        deckTopMinusRailTop: +((roadY + 0.18) - (railProfileY + 0.225)).toFixed(2), signs: 2,
        // Sunflower Lane crosses at the station centre, quarryroad at the yard
        // centre: record that explicitly instead of hiding it (C24).
        inFacility: Math.hypot(s.p.x - RAILWAY_STATION.x, s.p.z - RAILWAY_STATION.z) < 45 ? 'station'
          : Math.hypot(s.p.x - FREIGHT_YARD.x, s.p.z - FREIGHT_YARD.z) < 60 ? 'freight yard' : null,
      });
      } // one crossing per cluster
    } // per road
  }

  // ---------------------------------------------------------- 2. railway station
  {
    const st = RAILWAY_STATION;
    // The station sits exactly on a railway vertex. Align to the BISECTOR of
    // the incoming/outgoing segments, not the incoming one alone, so the
    // outgoing rail does not drift through the platform (C10).
    let segH = 1.446;
    for (let j = 1; j < RAILWAY.points.length - 1; j++) {
      if (Math.hypot(RAILWAY.points[j][0] - st.x, RAILWAY.points[j][1] - st.z) > 1) continue;
      const [px, pz] = RAILWAY.points[j - 1], [cx2, cz2] = RAILWAY.points[j], [qx, qz] = RAILWAY.points[j + 1];
      const u1 = [cx2 - px, cz2 - pz], u2 = [qx - cx2, qz - cz2];
      const l1 = Math.hypot(...u1), l2 = Math.hypot(...u2);
      segH = Math.atan2(u1[0] / l1 + u2[0] / l2, u1[1] / l1 + u2[1] / l2);
      break;
    }
    const tx = Math.sin(segH), tz = Math.cos(segH), nx = tz, nz = -tx;
    const gy = W.terrainHeight(st.x, st.z);
    // platforms: long low boxes beside the rails, parallel to the track
    for (const side of [1, -1]) {
      const plat = box(4, 1.1, 44, concrete);   // 44 m: rail drift at the ends stays clear of the platform face (C10)
      place(plat, st.x + nx * side * 4.5, gy + 0.65, st.z + nz * side * 4.5, segH);
      g.add(plat);
      const edge = box(0.3, 0.12, 44, mat('platformedge', { color: 0xf5d90a, roughness: 0.8 }));
      place(edge, st.x + nx * side * 2.6, gy + 1.24, st.z + nz * side * 2.6, segH);
      g.add(edge);
    }
    // canopy over the north (+normal) platform: 4 posts + flat roof
    const canG = new THREE.Group();
    for (const a of [-1.5, 1.5]) for (const b of [-14, 14]) { // long axis along track (local z, M17)
      const post = cyl(0.12, 0.12, 3.6, mat('post', { color: 0x8a8f99, metalness: 0.5, roughness: 0.4 }), 6);
      post.position.set(a, 1.8, b); canG.add(post);
    }
    const roof = box(6.5, 0.25, 32, mat('canopy', { color: 0x27435e, roughness: 0.7 }));
    roof.position.y = 3.7; canG.add(roof);
    canG.position.set(st.x + nx * 4.5, gy + 1.2, st.z + nz * 4.5);
    canG.rotation.y = segH;
    g.add(canG);
    // building: pick the side with more clearance from any road (>=15 m from the track centreline)
    let bldSide = 1, bldOff = 22, bldClear = -1;
    for (const side of [1, -1]) for (const off of [22, 26, 30]) {
      const x = st.x + nx * side * off, z = st.z + nz * side * off;
      const near = W.nearestGlobal(x, z, 2);
      const clear = near.idx >= 0 ? near.dist - W.samples[near.idx].hw : 999;
      if (clear > bldClear) { bldClear = clear; bldSide = side; bldOff = off; }
    }
    const bx = st.x + nx * bldSide * bldOff, bz = st.z + nz * bldSide * bldOff;
    const by = W.terrainHeight(bx, bz);
    const bldG = new THREE.Group();
    const walls = box(8, 5.5, 18, mat('stationwall', { color: 0xc8b89a, roughness: 0.85 })); // long axis along track (M17)
    walls.position.y = 2.75; bldG.add(walls);
    const roofB = box(9, 0.5, 19, mat('stationroof', { color: 0x37474f, roughness: 0.8 }));
    roofB.position.y = 5.7; bldG.add(roofB);
    const door = box(0.2, 3.4, 3, mat('stationdoor', { color: 0x2b3a4a, roughness: 0.6 }));
    door.position.set(4.05, 1.7, 0); bldG.add(door); // +x local faces the track on either side
    const sign = H.signBoard(0.2, 1.6, 14,
      H.textTexture('VELOCITY CENTRAL STATION', '#27435e', '#ffffff', 1024, 128, 'bold 56px Arial'), [0, 1]);   // textured +/-x faces only (C21)
    sign.position.set(4.15, 4.4, 0); bldG.add(sign);
    bldG.position.set(bx, by, bz);
    bldG.rotation.y = segH + (bldSide > 0 ? Math.PI : 0);
    g.add(bldG);
    g.add(H.makeSign('VELOCITY CENTRAL STATION', st.x + nx * bldSide * 12, gy, st.z + nz * bldSide * 12, segH, { w: 6, h: 1.2, bg: '#27435e', fg: '#ffffff' }));
    summary.station = { x: st.x, z: st.z, trackHeading: +segH.toFixed(3), buildingX: +bx.toFixed(1), buildingZ: +bz.toFixed(1), buildingSide: bldSide > 0 ? 'north(+normal)' : 'south(-normal)', buildingOffsetM: bldOff, buildingRoadClearM: +bldClear.toFixed(1), platformLengthM: 44 };
  }

  // ---------------------------------------------------------- 3. freight yard
  {
    const yd = FREIGHT_YARD;
    // The yard sits on a 37.7-degree railway vertex: a straight siding crosses
    // the outgoing main line ~12 m out (C10). Sidings/cars/containers instead
    // follow the BENT main line: `at(along, lat)` walks the railway polyline
    // from the yard vertex by arc length and offsets laterally per segment.
    let vIdx = 0, vBest = Infinity;
    RAILWAY.points.forEach(([px, pz], j) => { const d = Math.hypot(px - yd.x, pz - yd.z); if (d < vBest) { vBest = d; vIdx = j; } });
    const at = (along, lat) => {
      let rem = Math.abs(along), j = vIdx;
      const dir = along >= 0 ? 1 : -1;
      while (true) {
        const [ax, az] = RAILWAY.points[j];
        const nb = RAILWAY.points[j + dir];
        if (!nb) { // past the line end: continue on the end segment's heading
          const other = RAILWAY.points[j - dir];
          const dx = (ax - other[0]) * dir, dz = (az - other[1]) * dir, L = Math.hypot(dx, dz) || 1;
          const ux = dx / L, uz = dz / L;   // forward direction of travel along the line
          const fx = dir > 0 ? ux : -ux, fz = dir > 0 ? uz : -uz;
          return { x: ax + ux * rem + fz * lat, z: az + uz * rem - fx * lat, heading: Math.atan2(fx, fz) };
        }
        const dx = nb[0] - ax, dz = nb[1] - az, L = Math.hypot(dx, dz);
        if (rem <= L) {
          // Forward line direction of this segment (lateral/heading never
          // flip sign on the backward side of the vertex).
          const fx = (dx / L) * dir, fz = (dz / L) * dir;
          const bx = ax + (dx / L) * rem, bz = az + (dz / L) * rem;
          return { x: bx + fz * lat, z: bz - fx * lat, heading: Math.atan2(fx, fz) };
        }
        rem -= L; j += dir;
      }
    };
    const segH = at(1, 0).heading;
    // 2 sidings: short parallel rail spurs at +/-9 m lateral
    const sidingPts = (lat) => {
      const pts = [];
      for (let a = -75; a <= 75; a += 5) { const p = at(a, lat); pts.push({ x: p.x, z: p.z, y: W.terrainHeight(p.x, p.z) }); }
      return pts;   // bent with the main line (C10)
    };
    const addSiding = (lat) => {
      const pts = sidingPts(lat);
      const geo = new THREE.BoxGeometry(0.14, 0.15, 1);
      const inst = new THREE.InstancedMesh(geo, rustSteel, (pts.length - 1) * 2);
      const dummy = new THREE.Object3D();
      let k = 0;
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const len = Math.hypot(b.x - a.x, b.z - a.z) || 0.001;
        const h = Math.atan2(b.x - a.x, b.z - a.z);
        const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, my = (a.y + b.y) / 2 + 0.15;
        const nnx = Math.cos(h), nnz = -Math.sin(h);
        for (const side of [1, -1]) {
          dummy.position.set(mx + nnx * side * 0.75, my, mz + nnz * side * 0.75);
          dummy.rotation.order = 'YXZ';
          dummy.rotation.set(-Math.atan2(b.y - a.y, len), h, 0); dummy.scale.set(1, 1, len); dummy.updateMatrix(); // pitch (L9)
          inst.setMatrixAt(k++, dummy.matrix);
        }
      }
      inst.count = k; inst.instanceMatrix.needsUpdate = true;
      g.add(inst);
    };
    addSiding(9); addSiding(-9);
    // 4 freight cars (static box cars on the sidings). The quarry road was
    // extended by the world's endpoint snap to run through the yard centre, so
    // each car is shifted along its siding until it is >=10 m clear of any road.
    const carCols = [0x8a3b2e, 0x5a6b7a, 0x6b5a2e, 0x4a5a4a];
    const carSpots = [{ along: 32, lat: 9 }, { along: 55, lat: 9 }, { along: -32, lat: -9 }, { along: -55, lat: -9 }];
    const roadClearAt = (x, z) => {
      const near = W.nearestGlobal(x, z, 2);
      return near.idx >= 0 ? near.dist - W.samples[near.idx].hw : 999;
    };
    const clearAlong = (along, lat, minAlong = -69) => {
      // Shifts stay on the siding: cars are 12 m, siding ends at +/-75 (C23).
      let best = null;
      for (const d of [0, 20, -20, 40, -40, 60, -60, 80, -80, 100, -100]) {
        const a2 = along + d;
        if (a2 < Math.max(-69, minAlong) || a2 > 69) continue;
        const p = at(a2, lat);
        const clear = roadClearAt(p.x, p.z);
        if (clear >= 10) return { along: a2, clear: +clear.toFixed(1) };
        if (!best || clear > best.clear) best = { along: a2, clear: +clear.toFixed(1), foul: true };
      }
      if (best) console.warn(`[feat-transport] freight car at along ${best.along} lat ${lat} only ${best.clear} m clear of roads`);
      return best || { along, clear: 0, foul: true };
    };
    // place cars: clear of roads, and >=15 m apart on the same siding (cars are 12 m long)
    const placed = carSpots.map(c => ({ ...c, ...clearAlong(c.along, c.lat) }));
    for (const lat of [9, -9]) {
      const same = placed.filter(p => p.lat === lat).sort((a, b) => a.along - b.along);
      for (let k = 1; k < same.length; k++) {
        if (same[k].along - same[k - 1].along < 15) {
          // Force the separation: search only at/after prev+15 (the old loop
          // could shift back onto the previous car).
          const np = clearAlong(same[k - 1].along + 15, lat, same[k - 1].along + 15);
          same[k].along = np.along; same[k].clear = np.clear;
        }
      }
    }
    const carClear = [];
    placed.forEach((c, i) => {
      const p = at(c.along, c.lat);
      const y = W.terrainHeight(p.x, p.z);
      carClear.push({ along: c.along, roadClearM: c.clear });
      const car = new THREE.Group();
      const body = box(3, 3, 12, mat('car' + i, { color: carCols[i], roughness: 0.8, metalness: 0.3 })); // length along track (local z, M16)
      body.position.y = 2.1; car.add(body);
      const roofC = box(3.1, 0.25, 12.2, mat('carroof', { color: 0x333333, roughness: 0.9 }));
      roofC.position.y = 3.7; car.add(roofC);
      const under = box(2.6, 0.8, 11, mat('carunder', { color: 0x1c1c1c, roughness: 1 }));
      under.position.y = 0.5; car.add(under);
      car.position.set(p.x, y + 0.15, p.z);
      car.rotation.order = 'YXZ';
      const pA = at(c.along - 6, c.lat), pB = at(c.along + 6, c.lat);
      car.rotation.set(-Math.atan2(W.terrainHeight(pB.x, pB.z) - W.terrainHeight(pA.x, pA.z), 12), p.heading, 0);   // pitch to siding grade (C23)
      g.add(car);
    });
    // container stacks beside siding A: one shared along-track shift for the
    // whole group (stacks are 6 m long, 9 m apart), so a nudge never piles two
    // stacks onto each other. Shift only if every stack then clears all roads.
    const contCols = [0xc8552e, 0x2e6bc8, 0x3f8a4d, 0xb8862e, 0x8a3b5e, 0x4a7a8a];
    const contSpots = [[22, 16, 0], [31, 16, 0], [40, 16, 0], [22, 16, 1], [31, 16, 1], [40, 16, 1], [31, 16, 2]]; // base under the 31 stack (M16)
    const contStackAlongs = [22, 31, 40];
    let contShift = 0;
    for (const d of [0, 20, -20, 40, -40, 60, -60]) {
      if (contStackAlongs.every(a => { const p = at(a + d, 16); return roadClearAt(p.x, p.z) >= 10; })) { contShift = d; break; }
    }
    const contAlong = {};
    for (const along of contStackAlongs) contAlong[along + ':16'] = along + contShift;
    const contClear = [];
    contSpots.forEach(([along, lat, level], i) => {
      const adj = contAlong[along + ':' + lat];
      const p = at(adj, lat);
      if (level === 0) contClear.push({ along: adj, roadClearM: +roadClearAt(p.x, p.z).toFixed(1) });
      const y = W.terrainHeight(p.x, p.z);
      const c = box(2.6, 2.6, 6, mat('cont' + i, { color: contCols[i % contCols.length], roughness: 0.8, metalness: 0.4 })); // length along track (M16)
      place(c, p.x, y + 1.3 + level * 2.6, p.z, p.heading);
      c.rotation.order = 'YXZ';
      const cA = at(adj - 3, lat), cB = at(adj + 3, lat);
      c.rotation.x = -Math.atan2(W.terrainHeight(cB.x, cB.z) - W.terrainHeight(cA.x, cA.z), 6);   // pitch to grade (C23)
      g.add(c);
    });
    const signP = at(0, -16);
    g.add(H.makeSign('ISLE FREIGHT YARD', signP.x, W.terrainHeight(signP.x, signP.z), signP.z, segH, { w: 5, h: 1.2, bg: '#5a3a1a', fg: '#ffd23f' }));
    summary.yard = { x: yd.x, z: yd.z, sidings: 2, freightCars: 4, containers: contSpots.length, carRoadClearM: carClear, containerRoadClearM: contClear };
  }

  // ---------------------------------------------------------- 4. abandoned tunnel mouths
  const buildAbandonedTunnel = (x, z, faceHeading, label) => {
    const y = W.terrainHeight(x, z);
    const tg = new THREE.Group();
    tg.position.set(x, y, z);
    tg.rotation.y = faceHeading;
    // rock face behind the mouth (north of it in local -z): dark boxes/cones
    const rock = mat('rockface', { color: 0x4a4a48, roughness: 1 });
    const mound = box(16, 9, 6, rock); mound.position.set(0, 3.5, -4); tg.add(mound);
    const mound2 = box(10, 6, 5, rock); mound2.position.set(-6, 2.2, -3); mound2.rotation.y = 0.5; tg.add(mound2);
    const mound3 = box(9, 7, 5, rock); mound3.position.set(6, 2.6, -3.5); mound3.rotation.y = -0.4; tg.add(mound3);
    const peak = new THREE.Mesh(new THREE.ConeGeometry(5, 7, 6), rock);
    peak.position.set(0, 10.5, -4); tg.add(peak);
    // dark arched mouth: black half-cylinder recessed into the face
    const mouth = new THREE.Mesh(
      new THREE.CylinderGeometry(3, 3, 4.5, 12, 1, true, 0, Math.PI),
      new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 1, side: THREE.DoubleSide }));
    mouth.rotation.z = Math.PI / 2; mouth.rotation.y = Math.PI / 2;
    mouth.position.set(0, 0.4, -1.2); tg.add(mouth);
    const dark = box(5.6, 5.4, 0.3, new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 1 }));
    dark.position.set(0, 2.6, -0.7); tg.add(dark);   // at the mound front face (z -1), not inside it (C7)
    // old rusty rails leading in (local +z, toward the road)
    for (const side of [1, -1]) {
      const rail = box(0.14, 0.12, 14, rustSteel);
      rail.position.set(side * 0.75, 0.12, 7); tg.add(rail);
    }
    // fallen barrier across the mouth: striped box, tilted, one end on the ground
    const barrier = H.signBoard(6.5, 0.35, 0.25,
      H.textTexture('KEEP OUT', '#c8102e', '#ffffff', 512, 64, 'bold 40px Arial'), [4, 5]);
    barrier.position.set(0.6, 0.9, 1.2); barrier.rotation.z = 0.55; barrier.rotation.y = 0.15; tg.add(barrier);
    g.add(tg);
    g.add(H.makeSign('DANGER - KEEP OUT', x + Math.sin(faceHeading) * 8, W.terrainHeight(x + Math.sin(faceHeading) * 8, z + Math.cos(faceHeading) * 8), z + Math.cos(faceHeading) * 8, faceHeading + Math.PI, { w: 4.4, h: 1.3, bg: '#c8102e', fg: '#ffffff' }));
    return { label, x, z, terrainY: +y.toFixed(1), faceHeading: +faceHeading.toFixed(2) };
  };
  // face toward the nearest road (south, toward the pass/observatory roads)
  summary.abandonedTunnels = [
    buildAbandonedTunnel(700, -2300, 0.1, 'west alpine'),
    buildAbandonedTunnel(-500, -2600, -0.15, 'north alpine'),
  ];

  // ---------------------------------------------------------- 5. roundabouts
  const buildRoundabout = (x, z, label) => {
    const roadIdx = W.nearestGlobal(x, z, 2).idx;
    const y = roadIdx >= 0 ? W.samples[roadIdx].p.y : W.terrainHeight(x, z);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(15, 15, 0.18, 40), asphalt);
    disc.position.set(x, y + 0.02, z); g.add(disc);
    const ring = new THREE.Mesh(new THREE.RingGeometry(13.4, 15, 40),
      new THREE.MeshBasicMaterial({ color: 0xf2f2f2, side: THREE.DoubleSide }));
    ring.rotation.x = -Math.PI / 2; ring.position.set(x, y + 0.13, z); g.add(ring);
    const island = cyl(5, 5.4, 0.6, grass, 24);
    island.position.set(x, y + 0.3, z); g.add(island);
    const trunk = cyl(0.18, 0.24, 2.2, mat('trunk', { color: 0x5a3a22, roughness: 1 }), 6);
    trunk.position.set(x, y + 1.6, z); g.add(trunk);
    const crown = new THREE.Mesh(new THREE.ConeGeometry(2.2, 4.5, 8), mat('tree', { color: 0x2e6b34, roughness: 1 }));
    crown.position.set(x, y + 4.6, z); g.add(crown);
    // Sign on a diagonal that clears every road edge, else no sign (C14).
    let signAt = null;
    for (const [ox, oz] of [[12, 12], [-12, 12], [12, -12], [-12, -12], [17, 17], [-17, -17]]) {
      const nn = W.nearestGlobal(x + ox, z + oz, 2);
      if (nn.idx < 0 || nn.dist > W.samples[nn.idx].hw + 3) { signAt = [x + ox, z + oz]; break; }
    }
    if (signAt) g.add(H.makeSign('ROUNDABOUT', signAt[0], y, signAt[1], Math.PI / 4, { w: 3.6, h: 1.0, bg: '#27435e', fg: '#ffffff' }));
    summary.roundabouts.push({ label, x, z, y: +y.toFixed(2), discR: 15, islandR: 5, signAt });
  };
  buildRoundabout(-904, 1785, 'Velocity Highway x Millbrook Lane');
  buildRoundabout(1525, 760, 'City Bypass x Sunflower Lane');

  // ---------------------------------------------------------- 6. toll plazas (drive-through; no payment mechanic)
  const buildToll = (hx, hz, label) => {
    const idx = W.indexNear('velocityhwy', hx, hz);
    const s = W.samples[idx];
    const tx = Math.sin(s.heading), tz = Math.cos(s.heading), nx = tz, nz = -tx;
    const tg = new THREE.Group();
    tg.position.set(s.p.x, s.p.y, s.p.z);
    tg.rotation.y = s.heading;
    // gantry spanning the road: posts at +/-16 m (outside the 12 m half-width)
    for (const side of [1, -1]) {
      const post = box(0.5, 6.8, 0.5, mat('gantrypost', { color: 0x8a8f99, metalness: 0.5, roughness: 0.4 }));
      post.position.set(side * 16, 3.4, 0); tg.add(post);
    }
    const beam = H.signBoard(33, 1.5, 0.8, H.textTexture('TOLL', '#1d3f7a', '#ffffff', 1024, 128, 'bold 72px Arial'), [4, 5]);
    beam.position.set(0, 6.2, 0); tg.add(beam);
    // booths on the shoulders at +/-14.5 m from the centreline (half-width 12 m):
    // clear of the asphalt edge, never on the driving line
    for (const side of [1, -1]) {
      const booth = new THREE.Group();
      const bodyB = box(2.6, 3, 4.5, mat('booth', { color: 0xd8d5cc, roughness: 0.8 }));
      bodyB.position.y = 1.5; booth.add(bodyB);
      const roofB = box(3.2, 0.25, 5, mat('boothroof', { color: 0x1d3f7a, roughness: 0.7 }));
      roofB.position.y = 3.1; booth.add(roofB);
      const win = box(2.0, 1.0, 0.1, mat('boothwin', { color: 0x2b3a4a, metalness: 0.4, roughness: 0.3 }));
      win.position.set(0, 1.9, 2.28); booth.add(win);
      const bsign = H.signBoard(2.4, 0.8, 0.1, H.textTexture('TOLL', '#1d3f7a', '#ffffff', 512, 160, 'bold 72px Arial'));
      bsign.position.set(0, 2.7, 2.28); booth.add(bsign);
      booth.position.set(side * 14.5, 0, 0);
      tg.add(booth);
    }
    g.add(tg);
    summary.tolls.push({
      label, x: +s.p.x.toFixed(1), z: +s.p.z.toFixed(1), y: +s.p.y.toFixed(2),
      highwayHalfWidth: s.hw, boothDistFromCentreline: 14.5, gantryPostDist: 16,
      driveThrough: true, paymentMechanic: 'none - barriers open/absent, car drives under the gantry between the booths',
    });
  };
  buildToll(0, 500, 'highway x spine');
  buildToll(1500, 600, 'north of city');

  // ---------------------------------------------------------- 7. underground highway: SKIPPED (see summary)
  // Verified by probe: no Velocity Highway stretch has terrain >=15 m above the
  // road on both sides for >=150 m (best run 0 m), so a tube there would sit on
  // flat ground. Nothing built; the two real TUNNELS stay the horizon module's.

  // ---------------------------------------------------------- 8. cable car
  {
    // Base at (600,-2000); summit endpoint offset 16 m laterally from the
    // summit helipad centre (950,-2500) so gondolas no longer dock over the
    // parked heli, and the summit hut sits beside the endpoint, not 49 m
    // away (C3). Endpoints are terrain+4.8 so the cabin bottom (endpoint
    // -3.8) docks ~1 m over the ground beside the hut (C19).
    const base = { x: 600, z: -2000 };
    const summitCentre = { x: 950, z: -2500 };
    const dx0 = summitCentre.x - base.x, dz0 = summitCentre.z - base.z;
    const len0 = Math.hypot(dx0, dz0), ux0 = dx0 / len0, uz0 = dz0 / len0;
    const nx = -uz0, nz = ux0;   // lateral unit (toward +x/+z side)
    const summit = { x: summitCentre.x + nx * 16, z: summitCentre.z + nz * 16 };
    const by = W.terrainHeight(base.x, base.z), sy = W.terrainHeight(summit.x, summit.z);
    const dx = summit.x - base.x, dz = summit.z - base.z;
    const len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len;
    // Tower tops start at terrain+16, then are RAISED until every span clears
    // sampled terrain by >= 7 m (cabin bottom >= 3.2 m). The old straight
    // spans clipped 14 m into the peak on the last span (C3).
    const tops = [{ x: base.x, z: base.z, y: by + 4.8, fixed: true }];
    for (const t of [0.2, 0.4, 0.6, 0.8, 0.9]) {
      const x = base.x + dx * t, z = base.z + dz * t;
      tops.push({ x, z, y: W.terrainHeight(x, z) + 16, groundY: W.terrainHeight(x, z) });
    }
    tops.push({ x: summit.x, z: summit.z, y: sy + 4.8, fixed: true });
    const spanClearance = () => {
      // Required clearance is 7 m mid-span, tapering to the 4.8 m docking
      // height within 40 m of a fixed endpoint.
      let mn = Infinity, mnMid = Infinity, margin = Infinity, at = null;
      for (let i = 0; i < tops.length - 1; i++) {
        const spanLen = Math.hypot(tops[i + 1].x - tops[i].x, tops[i + 1].z - tops[i].z);
        for (let k = 0; k <= 100; k++) {
          const u = k / 100;
          const x = tops[i].x + (tops[i + 1].x - tops[i].x) * u;
          const z = tops[i].z + (tops[i + 1].z - tops[i].z) * u;
          const y = tops[i].y + (tops[i + 1].y - tops[i].y) * u;
          const c = y - W.terrainHeight(x, z);
          let req = 7;
          if (tops[i].fixed) req = Math.min(req, 4.8 + 2.2 * Math.min(1, (u * spanLen) / 40));
          if (tops[i + 1].fixed) req = Math.min(req, 4.8 + 2.2 * Math.min(1, ((1 - u) * spanLen) / 40));
          if (c < mn) mn = c;
          if (req >= 7 && c < mnMid) mnMid = c;
          if (c - req < margin) { margin = c - req; at = { x, z, span: i, u }; }
        }
      }
      return { mn, mnMid, margin, at };
    };
    for (let iter = 0; iter < 80; iter++) {
      const { margin, at } = spanClearance();
      if (margin >= 0) break;
      const deficit = -margin + 0.5;
      const a = tops[at.span], b = tops[at.span + 1];
      // Raise the tower end(s) of the offending span, weighted toward the
      // end nearest the low point; endpoints stay at docking height.
      if (!a.fixed && !b.fixed) { a.y += deficit * (1 - at.u) * 1.6; b.y += deficit * at.u * 1.6; }
      else if (!a.fixed) a.y += deficit / Math.max(0.15, 1 - at.u);
      else if (!b.fixed) b.y += deficit / Math.max(0.15, at.u);
      else break;
    }
    const clearance = spanClearance();
    if (clearance.margin < 0) console.warn(`[feat-transport] cable car clearance only ${clearance.mn.toFixed(1)} m at (${clearance.at.x.toFixed(0)},${clearance.at.z.toFixed(0)})`);
    const towerTops = [];
    for (let i = 1; i < tops.length - 1; i++) {
      const tp = tops[i];
      const height = tp.y - tp.groundY;
      towerTops.push({ x: tp.x, z: tp.z, topY: tp.y, groundY: tp.groundY, height });
      const tower = new THREE.Group();
      // Legs along the track (local z), not across it (W3-2/W3-3): cabins
      // run on twin cables offset +/-1.6 m laterally, so cross-track legs
      // at +/-1.4 both clipped the cabin roof and blocked the offset path.
      // Legs at x 0 clear both cabin inner edges (+/-0.4) by 0.15 m.
      for (const side of [1, -1]) {
        const leg = box(0.5, height, 0.5, mat('tower', { color: 0x6b6f76, metalness: 0.6, roughness: 0.4 }));
        leg.position.set(0, height / 2, side * 1.4); tower.add(leg);
      }
      const arm = box(4.5, 0.5, 0.5, mat('tower', { color: 0x6b6f76, metalness: 0.6, roughness: 0.4 }));
      arm.position.y = height; tower.add(arm);
      const cross = box(0.4, 3, 0.4, mat('tower', { color: 0x6b6f76, metalness: 0.6, roughness: 0.4 }));
      cross.position.y = Math.max(2, height - 2); cross.rotation.x = 0.5; tower.add(cross);
      tower.position.set(tp.x, tp.groundY, tp.z);
      tower.rotation.y = Math.atan2(ux, uz);
      g.add(tower);
    }
    // Twin cables offset +/-1.6 m laterally (W3-2): the two cabins used to
    // share one centreline and pass through each other twice per period.
    // Centre separation 3.2 m clears the 2.4 m cabin roofs by 0.8 m.
    const cableMat = mat('cable', { color: 0x222226, metalness: 0.7, roughness: 0.4 });
    const cablePts = tops.map(p => ({ x: p.x, y: p.y, z: p.z }));
    const latN = { x: -uz, z: ux };   // lateral unit to the cable direction
    const offsetPts = (lat) => cablePts.map(p => ({ x: p.x + latN.x * lat, y: p.y, z: p.z + latN.z * lat }));
    for (const lat of [-1.6, 1.6]) {
      const pts = offsetPts(lat);
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i], b = pts[i + 1];
        const cl = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
        const cable = cyl(0.06, 0.06, cl, cableMat, 5);
        cable.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
        cable.lookAt(b.x, b.y, b.z);
        cable.rotateX(Math.PI / 2);
        g.add(cable);
      }
    }
    // stations: hut beside the endpoint (8 m lateral), sign beside the hut
    const stationHut = (ex, ez, label) => {
      const x = ex + nx * 8, z = ez + nz * 8;
      const y = W.terrainHeight(x, z);
      const hut = new THREE.Group();
      const walls = box(6, 3.6, 4.5, mat('cablehut', { color: 0x8a5a2e, roughness: 0.85 }));
      walls.position.y = 1.8; hut.add(walls);
      const roof = box(6.6, 0.3, 5.1, mat('cablehutroof', { color: 0x37474f, roughness: 0.8 }));
      roof.position.y = 3.75; hut.add(roof);
      hut.position.set(x, y, z);
      hut.rotation.y = Math.atan2(ux, uz);
      g.add(hut);
      g.add(H.makeSign(label, x + nx * 6, y, z + nz * 6, Math.atan2(ux, uz), { w: 4.4, h: 1.1, bg: '#8a5a2e', fg: '#ffffff' }));
      return { x: +x.toFixed(1), z: +z.toFixed(1), y: +y.toFixed(1) };
    };
    const baseHut = stationHut(base.x, base.z, 'CABLE CAR BASE');
    const summitHut = stationHut(summit.x, summit.z, 'SUMMIT STATION');
    // gondolas: 2 cabins, one per offset cable (animated in updateTransport)
    const path = makePath(cablePts);
    const gondolaMat = mat('gondola', { color: 0xd23f2e, metalness: 0.3, roughness: 0.5 });
    anim.gondolas = [];
    [0, 0.5].forEach((phase, gi) => {
      const cabPath = makePath(offsetPts(gi === 0 ? -1.6 : 1.6));
      const cab = new THREE.Group();
      const hanger = box(0.18, 1.6, 0.18, mat('gondolahanger', { color: 0x333333, metalness: 0.6, roughness: 0.4 }));
      hanger.position.y = -0.8; cab.add(hanger);
      const cabin = box(2.2, 2.2, 2.2, gondolaMat);
      cabin.position.y = -2.7; cab.add(cabin);
      const win = box(2.3, 0.9, 2.3, mat('gondolawin', { color: 0x9fd8ff, metalness: 0.2, roughness: 0.2 }));
      win.position.y = -2.5; cab.add(win);
      const roofG = box(2.4, 0.2, 2.4, mat('gondolaroof', { color: 0x333333, roughness: 0.7 }));
      roofG.position.y = -1.55; cab.add(roofG);
      cab.userData.transportAnim = 'gondola';
      g.add(cab);
      anim.gondolas.push({ obj: cab, path: cabPath, s: phase * cabPath.total, dir: 1, speed: 2.5, _p: {} });
    });
    summary.cableCar = {
      base: { x: base.x, z: base.z, y: +by.toFixed(1) },
      summit: { x: +summit.x.toFixed(1), z: +summit.z.toFixed(1), y: +sy.toFixed(1) },
      summitHelipadCentre: summitCentre,
      baseHut, summitHut,
      towers: towerTops.map(t => ({ x: +t.x.toFixed(1), z: +t.z.toFixed(1), topY: +t.topY.toFixed(1), heightM: +t.height.toFixed(1) })),
      minClearanceM: +clearance.mn.toFixed(2), minMidSpanClearanceM: +clearance.mnMid.toFixed(2), clearanceMarginM: +clearance.margin.toFixed(2),
      clearanceAt: { x: +clearance.at.x.toFixed(0), z: +clearance.at.z.toFixed(0) },
      gondolas: 2, moving: true, pathLengthM: +path.total.toFixed(1),
    };
  }

  // ---------------------------------------------------------- 9. mountain funicular
  {
    const p0 = { x: 0, z: -1300 }, p1 = { x: -200, z: -1500 };
    const prof = [];
    for (let k = 0; k <= 12; k++) {
      const x = p0.x + (p1.x - p0.x) * k / 12, z = p0.z + (p1.z - p0.z) * k / 12;
      prof.push({ x, z, y: W.terrainHeight(x, z) });
    }
    // rails following the profile (rust steel, gauge 1.5 m)
    const geo = new THREE.BoxGeometry(0.14, 0.15, 1);
    const inst = new THREE.InstancedMesh(geo, rustSteel, (prof.length - 1) * 2);
    const dummy = new THREE.Object3D();
    let k = 0;
    for (let i = 0; i < prof.length - 1; i++) {
      const a = prof[i], b = prof[i + 1];
      const len = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) || 0.001;
      const h = Math.atan2(b.x - a.x, b.z - a.z);
      const mx = (a.x + b.x) / 2, mz = (a.z + b.z) / 2, my = (a.y + b.y) / 2 + 0.3;
      const nnx = Math.cos(h), nnz = -Math.sin(h);
      for (const side of [1, -1]) {
        dummy.position.set(mx + nnx * side * 0.75, my, mz + nnz * side * 0.75);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(-Math.atan2(b.y - a.y, Math.hypot(b.x - a.x, b.z - a.z) || 1), h, 0); dummy.scale.set(1, 1, len); dummy.updateMatrix(); // pitch (L9)
        inst.setMatrixAt(k++, dummy.matrix);
      }
    }
    inst.count = k; inst.instanceMatrix.needsUpdate = true;
    g.add(inst);
    // stations: offset perpendicular to the track (8 m clear of the rails)
    const hutAt = (p, label) => {
      const y = W.terrainHeight(p.x, p.z);
      const px = 0.707, pz = -0.707; // perpendicular to the (-0.707,-0.707) track direction
      const hut = box(5, 3.2, 4, mat('funichut', { color: 0x6b4a2e, roughness: 0.85 }));
      place(hut, p.x + px * 8, W.terrainHeight(p.x + px * 8, p.z + pz * 8) + 1.6, p.z + pz * 8, 0.6);
      g.add(hut);
      g.add(H.makeSign(label, p.x + px * 8, y, p.z + pz * 8, 0.6, { w: 4, h: 1.0, bg: '#6b4a2e', fg: '#ffffff' }));
    };
    hutAt(p0, 'FUNICULAR BASE');
    hutAt(p1, 'WEST PEAK');
    // car: cabin on the rails, slides along the profile (animated).
    // Long axis along local Z so lookAt() aims it along the track with the grade.
    const path = makePath(prof.map(p => ({ x: p.x, y: p.y + 0.33, z: p.z })));   // chassis bottom (local +0.05) meets rail top (profile+0.375) (C19)
    const car = new THREE.Group();
    const body = box(2.4, 2.4, 4.2, mat('funicar', { color: 0x2e6bc8, metalness: 0.3, roughness: 0.5 }));
    body.position.y = 1.5; car.add(body);
    const winF = box(2.5, 0.9, 4.3, mat('funicarwin', { color: 0x9fd8ff, metalness: 0.2, roughness: 0.2 }));
    winF.position.y = 1.8; car.add(winF);
    const chassis = box(2.2, 0.5, 4.4, mat('funicarchassis', { color: 0x1c1c1c, roughness: 1 }));
    chassis.position.y = 0.3; car.add(chassis);
    car.userData.transportAnim = 'funicular';
    g.add(car);
    anim.funicular = { obj: car, path, s: 0, dir: 1, speed: 3, _p: {} };
    summary.funicular = {
      base: { x: p0.x, z: p0.z, y: +prof[0].y.toFixed(1) },
      top: { x: p1.x, z: p1.z, y: +prof[prof.length - 1].y.toFixed(1) },
      riseM: +(prof[prof.length - 1].y - prof[0].y).toFixed(1), pathLengthM: +path.total.toFixed(1), moving: true,
    };
  }

  // ---------------------------------------------------------- 10. drag racing strip
  {
    const x0 = 1900, x1 = 2700, z = -250;
    // terrain sampled every 10 m along the strip; max step between neighbours
    const heights = [];
    for (let x = x0; x <= x1; x += 10) heights.push(W.terrainHeight(x, z));
    let maxStep = 0, minY = Infinity, maxY = -Infinity;
    for (let k = 0; k < heights.length; k++) {
      if (k > 0) maxStep = Math.max(maxStep, Math.abs(heights[k] - heights[k - 1]));
      minY = Math.min(minY, heights[k]); maxY = Math.max(maxY, heights[k]);
    }
    const segs = [];
    for (let k = 0; k < 80; k++) {
      const ax = x0 + k * 10, bx = ax + 10;
      segs.push({ ax, bx, ay: heights[k], by: heights[k + 1] });
    }
    for (const sgm of segs) {
      const len = Math.hypot(sgm.bx - sgm.ax, sgm.by - sgm.ay);
      // Sample the strip EDGES too (C14): the skirt reaches below the lowest
      // edge terrain so the slab never floats/buries across its 12 m width.
      let mn = Infinity, mx = -Infinity;
      for (const ex of [sgm.ax, sgm.bx]) for (const ez of [z - 6, z, z + 6]) {
        const h = W.terrainHeight(ex, ez);
        mn = Math.min(mn, h); mx = Math.max(mx, h);
      }
      // Top face plane passes ay+0.14 -> by+0.14 (W3-9): the old centre
      // (max+0.14) raised the surface |dy|/2 and buried the finish checker.
      // Skirt bottom extends |dy|/2 extra so the pitched underside still
      // reaches below the lowest sampled edge terrain.
      const topMid = (sgm.ay + sgm.by) / 2 + 0.14;
      const bottom = mn - 0.1 - Math.abs(sgm.by - sgm.ay) / 2;
      const strip = box(len + 0.3, topMid - bottom, 12, asphalt);
      strip.position.set((sgm.ax + sgm.bx) / 2, (topMid + bottom) / 2, z);
      strip.rotation.z = Math.atan2(sgm.by - sgm.ay, sgm.bx - sgm.ax);
      g.add(strip);
    }
    // A live road crosses the strip (C14): detect it, paint a marked crossing
    // over the strip at the road's heading, sign both approaches, record it.
    const dragCrossings = [];
    {
      const byRoad = new Map();
      for (const smp of W.samples) {
        if (smp.p.x < x0 || smp.p.x > x1 || Math.abs(smp.p.z - z) > 6) continue;
        const id = W.roads[smp.road].id;
        if (!byRoad.has(id) || Math.abs(smp.p.z - z) < Math.abs(byRoad.get(id).p.z - z)) byRoad.set(id, smp);
      }
      for (const [id, smp] of byRoad) {
        // Paint depth covers the strip intersection along the road:
        // 12 m strip / sin(angle to strip axis), capped for shallow angles.
        const sinA = Math.max(0.2, Math.abs(Math.cos(smp.heading)));
        const paint = box(smp.hw * 2 + 4, 0.08, Math.min(64, 12 / sinA + 4), mat('dragcross', { color: 0xf2f2f2, roughness: 0.8 }));
        paint.position.set(smp.p.x, Math.max(smp.p.y, W.terrainHeight(smp.p.x, z)) + 0.22, z);
        paint.rotation.y = smp.heading;
        g.add(paint);
        const tx2 = Math.sin(smp.heading), tz2 = Math.cos(smp.heading);
        const nx2 = tz2, nz2 = -tx2;
        for (const dir of [1, -1]) {
          // Beyond the strip edge along the road AND on the shoulder
          // (lateral hw+3), offset from the sample point (W3-9); the old
          // signs stood on the road centreline.
          const along = 6 / sinA + 8;
          const sx2 = smp.p.x + tx2 * dir * along + nx2 * (smp.hw + 3);
          const sz2 = smp.p.z + tz2 * dir * along + nz2 * (smp.hw + 3);
          g.add(H.makeSign('DRAG STRIP XING', sx2, W.terrainHeight(sx2, sz2), sz2, smp.heading + (dir > 0 ? Math.PI : 0), { w: 4.4, h: 1.1, bg: '#111111', fg: '#ffd23f' }));
        }
        dragCrossings.push({ road: id, x: +smp.p.x.toFixed(1), z, hw: smp.hw, marked: true });
        console.warn(`[feat-transport] drag strip crosses road ${id} at x ${smp.p.x.toFixed(0)}; marked crossing built`);
      }
    }
    // start line + start gantry with 3 lights at the west end; finish line east
    const startY = W.terrainHeight(x0 + 5, z), finY = W.terrainHeight(x1 - 5, z);
    const startLine = box(0.9, 0.06, 12, mat('startline', { color: 0xffffff, roughness: 0.7 }));
    startLine.position.set(x0 + 5, startY + 0.16, z);
    startLine.rotation.z = Math.atan2(heights[1] - heights[0], 10);   // pitched to its segment (C14)
    g.add(startLine);
    const finTex = (() => {
      const c = document.createElement('canvas'); c.width = 256; c.height = 64;
      const ctx = c.getContext('2d');
      for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) { ctx.fillStyle = (i + j) % 2 ? '#111' : '#fff'; ctx.fillRect(i * 32, j * 32, 32, 32); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    const finLine = H.signBoard(0.9, 0.06, 12, finTex, [2]);   // checker on the top face only (C21)
    finLine.position.set(x1 - 5, finY + 0.16, z);
    finLine.rotation.z = Math.atan2(heights[heights.length - 1] - heights[heights.length - 2], 10);
    g.add(finLine);
    const sg = H.makeGantry(12 + 6, 'DRAG STRIP', '#111111', '#ffd23f', 6.4);
    sg.position.set(x0 + 2, startY, z); sg.rotation.y = Math.PI / 2; g.add(sg);
    const lightCols = [0xff2a1a, 0xffb020, 0x2aff5a];
    lightCols.forEach((col, i) => {
      const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.35, 10, 10),
        new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 2 }));
      lamp.position.set(x0 + 2, startY + 5.4, z - 3 + i * 3);
      g.add(lamp);
    });
    g.add(H.makeSign('DRAG STRIP', x0 + 10, startY, z + 10, Math.PI / 2, { w: 4.4, h: 1.2, bg: '#111111', fg: '#ffd23f' }));
    g.add(H.makeSign('FINISH', x1 - 10, finY, z + 10, Math.PI / 2, { w: 3.2, h: 1.0, bg: '#111111', fg: '#ffffff' }));
    // side posts every 100 m
    for (let k = 1; k < 8; k++) {
      for (const side of [1, -1]) {
        const x = x0 + k * 100, zz = z + side * 7.5;
        const post = cyl(0.09, 0.09, 1.2, mat('dragpost', { color: 0xffd23f, roughness: 0.7 }), 6);
        post.position.set(x, W.terrainHeight(x, zz) + 0.6, zz);
        g.add(post);
      }
    }
    summary.dragStrip = {
      from: { x: x0, z }, to: { x: x1, z }, lengthM: 800, widthM: 12,
      maxStepPer10m: +maxStep.toFixed(2), terrainRangeM: +(maxY - minY).toFixed(1),
      startLine: { x: x0 + 5, z }, finishLine: { x: x1 - 5, z }, crossings: dragCrossings,
    };
  }

  // ---------------------------------------------------------- 11. Sunrise Circuit venue
  {
    const ev = W.events.find(e => e.id === 'sunrise');
    const s = W.samples[ev.idx];
    const tx = Math.sin(s.heading), tz = Math.cos(s.heading), nx = tz, nz = -tx;
    // outward from the island centre decides the pit side
    const outward = Math.hypot(s.p.x, s.p.z) > 0 ? { x: s.p.x / Math.hypot(s.p.x, s.p.z), z: s.p.z / Math.hypot(s.p.x, s.p.z) } : { x: 0, z: 1 };
    const pitSide = (nx * outward.x + nz * outward.z) >= 0 ? 1 : -1;
    const gy = s.p.y;
    // pits: row of 4 open-front garages beside the road
    for (let i = 0; i < 4; i++) {
      const along = (i - 1.5) * 11;
      const cx = s.p.x + tx * along + nx * pitSide * (s.hw + 10);
      const cz = s.p.z + tz * along + nz * pitSide * (s.hw + 10);
      const cy = W.terrainHeight(cx, cz);
      const pit = new THREE.Group();
      // Local +x faces the road on either pit side (see rotation below), so
      // the 9 m width runs ALONG the road (local z) and the 6 m depth across
      // it, opening toward the track (C9; was axis-swapped).
      const wallMat = mat('pitwall', { color: 0x8a8f99, roughness: 0.85 });
      const back = box(0.3, 4.5, 9, wallMat); back.position.set(-3, 2.25, 0); pit.add(back);
      for (const sd of [1, -1]) {
        const sideW = box(6, 4.5, 0.3, wallMat);
        sideW.position.set(0, 2.25, sd * 4.5); pit.add(sideW);
      }
      const roofP = box(6.4, 0.3, 9.4, mat('pitroof', { color: 0xff6b1a, roughness: 0.7 }));
      roofP.position.y = 4.6; pit.add(roofP);
      const num = H.signBoard(0.15, 1, 2,
        H.textTexture('PIT ' + (i + 1), '#15171d', '#ffd23f', 512, 256, 'bold 100px Arial'), [0]);
      num.position.set(-2.8, 3.4, 0); pit.add(num);
      pit.position.set(cx, cy, cz);
      pit.rotation.y = s.heading + (pitSide > 0 ? Math.PI : 0);
      g.add(pit);
    }
    // stands: 3 stepped rows on the opposite side
    const stands = new THREE.Group();
    // Length along the road (local z), rows stepping away from it (local -x
    // on either side). Was axis-swapped: inner edge reached hw-2, inside the
    // carriageway (C9). Now inner edge is hw+14.8.
    for (let r = 0; r < 3; r++) {
      const step = box(2.4, 1.1, 36, concrete);
      step.position.set(-r * 2.4, 0.55 + r * 1.1, 0);
      stands.add(step);
      const seats = box(2.0, 0.5, 36, mat('standseat' + r, { color: [0x2e6bc8, 0xff6b1a, 0x3f8a4d][r], roughness: 0.8 }));
      seats.position.set(-r * 2.4, 1.35 + r * 1.1, 0);
      stands.add(seats);
    }
    const sx = s.p.x + nx * -pitSide * (s.hw + 16), sz = s.p.z + nz * -pitSide * (s.hw + 16);
    stands.position.set(sx, W.terrainHeight(sx, sz), sz);
    stands.rotation.y = s.heading + (pitSide > 0 ? 0 : Math.PI);
    g.add(stands);
    // start gantry over the road + start line
    const gt = H.makeGantry(s.hw * 2 + 8, 'START', '#ff6b1a', '#ffffff', 6.8);
    gt.position.set(s.p.x, s.p.y, s.p.z); gt.rotation.y = s.heading; g.add(gt);
    const line = box(0.9, 0.06, s.hw * 2, mat('venueline', { color: 0xffffff, roughness: 0.7 }));
    line.position.set(s.p.x, s.p.y + 0.14, s.p.z); line.rotation.y = s.heading; g.add(line);
    g.add(H.makeSign('SUNRISE CIRCUIT', s.p.x + nx * pitSide * (s.hw + 4), s.p.y, s.p.z + nz * pitSide * (s.hw + 4), s.heading, { w: 5, h: 1.2, bg: '#ff6b1a', fg: '#ffffff' }));
    summary.venue = {
      event: 'sunrise', x: +s.p.x.toFixed(1), z: +s.p.z.toFixed(1), y: +s.p.y.toFixed(2),
      road: W.roads[s.road].id, hw: s.hw, pits: 4, standsRows: 3, gantrySpan: s.hw * 2 + 8, pitInnerEdgeFromCentreline: s.hw + 7, standInnerEdgeFromCentreline: s.hw + 14.8,
    };
  }

  // ---------------------------------------------------------- 12. karting + dirt-bike furniture
  const buildLoopVenue = (roadId, gantryText, signText, tyres) => {
    const road = W.getRoad(roadId);
    const s = W.samples[road.i0];
    const gt = H.makeGantry(s.hw * 2 + 6, gantryText, '#111111', '#ffd23f', 6.0);
    gt.position.set(s.p.x, s.p.y, s.p.z); gt.rotation.y = s.heading; g.add(gt);
    g.add(H.makeSign(signText, s.p.x + s.n.x * (s.hw + 4), s.p.y, s.p.z + s.n.z * (s.hw + 4), s.heading, { w: 5, h: 1.2, bg: '#111111', fg: '#ffd23f' }));
    let tyreCount = 0, tyreSkipped = 0;
    if (tyres) {
      // tyre stacks around the loop's outside, every ~12 m
      let cx = 0, cz = 0;
      for (let i = road.i0; i <= road.i1; i++) { cx += W.samples[i].p.x; cz += W.samples[i].p.z; }
      cx /= road.n; cz /= road.n;
      const spots = [];
      for (let i = road.i0; i <= road.i1; i += 6) {
        const sp = W.samples[i];
        let ox = sp.p.x - cx, oz = sp.p.z - cz;
        const l = Math.hypot(ox, oz) || 1; ox /= l; oz /= l;
        const sx3 = sp.p.x + ox * (sp.hw + 3), sz3 = sp.p.z + oz * (sp.hw + 3);
        // Reject stacks that land on another leg of the loop (C30).
        const nn = W.nearestGlobal(sx3, sz3, 2);
        if (nn.idx >= 0 && nn.dist < W.samples[nn.idx].hw + 2) { tyreSkipped++; continue; }
        spots.push({ x: sx3, z: sz3 });
      }
      const tyreGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.26, 10);
      const tyreMat = mat('tyre', { color: 0x181818, roughness: 1 });
      const inst = new THREE.InstancedMesh(tyreGeo, tyreMat, spots.length * 3);
      const dummy = new THREE.Object3D();
      let k = 0;
      for (const sp of spots) {
        const y = W.terrainHeight(sp.x, sp.z);
        for (let lvl = 0; lvl < 3; lvl++) {
          dummy.position.set(sp.x, y + 0.13 + lvl * 0.26, sp.z);
          dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
          inst.setMatrixAt(k++, dummy.matrix);
        }
      }
      inst.count = k; inst.instanceMatrix.needsUpdate = true;
      g.add(inst);
      tyreCount = spots.length;
    }
    return { road: roadId, x: +s.p.x.toFixed(1), z: +s.p.z.toFixed(1), y: +s.p.y.toFixed(2), tyreStacks: tyreCount, tyreSkipped: tyres ? tyreSkipped : 0 };
  };
  summary.karting = buildLoopVenue('karting', 'ISLE KARTING', 'ISLE KARTING', true);
  summary.dirtbike = buildLoopVenue('dirtbike', 'DIRT BIKE LOOP', 'DIRT BIKE LOOP', false);

  // ---------------------------------------------------------- 13. helipads
  const helipadTexture = (() => {
    const c = document.createElement('canvas'); c.width = 512; c.height = 512;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 512, 512);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 18;
    ctx.beginPath(); ctx.arc(256, 256, 215, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#ffffff'; ctx.font = 'bold 300px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('H', 256, 272);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  // nearest clear spot: distance to the nearest building's actual oriented
  // rectangular footprint (>=16 m) and to any road edge (>=14 m). The bounding
  // circle (b.r) is far too conservative in the city (it blocked every spot);
  // the footprint distance is the true clearance. Finer spiral (5 m, 24 angles).
  const spotClearances = (x, z) => {
    let bldg = 999;
    for (const b of W.buildings || []) {
      let d;
      if (b.hw !== undefined) {
        const c = Math.cos(-b.rot), s = Math.sin(-b.rot);
        const dx = x - b.x, dz = z - b.z;
        const lx = dx * c - dz * s, lz = dx * s + dz * c;
        d = Math.hypot(Math.max(Math.abs(lx) - b.hw, 0), Math.max(Math.abs(lz) - b.hd, 0));
      } else d = Math.hypot(b.x - x, b.z - z) - b.r;
      if (d < bldg) bldg = d;
    }
    const near = W.nearestGlobal(x, z, 2);
    const road = near.idx >= 0 ? near.dist - W.samples[near.idx].hw : 999;
    return { bldg: +bldg.toFixed(1), road: +road.toFixed(1) };
  };
  const findClearSpot = (x, z, maxR = 90) => {
    const okAt = (xx, zz, bMin, rMin) => {
      const c = spotClearances(xx, zz);
      return c.bldg >= bMin && c.road >= rMin;
    };
    if (okAt(x, z, 16, 14)) return { x, z, moved: 0, tier: 'strict' };
    for (const [bMin, rMin, mR] of [[16, 14, Math.min(120, maxR)], [11, 12, maxR]]) { // maxR honoured (L10)
      for (let r = 5; r <= mR; r += 5) {
        for (let a = 0; a < 24; a++) {
          const xx = x + Math.cos(a / 24 * Math.PI * 2) * r, zz = z + Math.sin(a / 24 * Math.PI * 2) * r;
          if (okAt(xx, zz, bMin, rMin)) return { x: +xx.toFixed(1), z: +zz.toFixed(1), moved: r, tier: bMin === 16 ? 'strict' : 'relaxed' };
        }
      }
    }
    return { x, z, moved: -1, tier: 'none' };
  };
  // shared footprint list with feat-systems (M18): pads requested where the
  // parked helicopters already sit, instead of a second diverging coord set
  const heliReq = [['Hospital', SYSTEMS_FOOTPRINTS.helipads[0]], ['City', SYSTEMS_FOOTPRINTS.helipads[1]], ['Summit', SYSTEMS_FOOTPRINTS.helipads[2]]];
  for (const [label, pad] of heliReq) {
    // Remember the original request across rebuilds, then write the actual
    // built spot back into the shared footprint: feat-systems builds its
    // parked helicopters after transport, so the heli follows a moved pad
    // instead of staying at the requested coords (C18).
    if (pad.reqX === undefined) { pad.reqX = pad.x; pad.reqZ = pad.z; }
    const rx = pad.reqX, rz = pad.reqZ;
    const spot = findClearSpot(rx, rz);
    pad.x = spot.x; pad.z = spot.z;
    const y = W.terrainHeight(spot.x, spot.z);
    // Support skirt on sloped pads (W3-4): the summit disc edge floated
    // ~35 m over terrain on the downhill side. Tapered skirt from the disc
    // down below the lowest sampled edge terrain; centre/coords unchanged
    // so the parked heli and cable-summit offset stay consistent. Flat
    // pads (hospital/city) get no skirt.
    let edgeMin = Infinity;
    for (let k = 0; k < 16; k++) {
      const a = k / 16 * Math.PI * 2;
      edgeMin = Math.min(edgeMin, W.terrainHeight(spot.x + Math.cos(a) * 9, spot.z + Math.sin(a) * 9));
    }
    if (y - edgeMin > 1) {
      const skirtTop = y + 0.05, skirtBottom = edgeMin - 0.5;
      const skirt = new THREE.Mesh(new THREE.CylinderGeometry(9, 10.5, skirtTop - skirtBottom, 32), concrete);
      skirt.position.set(spot.x, (skirtTop + skirtBottom) / 2, spot.z);
      skirt.name = 'helipad-skirt';
      g.add(skirt);
    }
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 0.15, 32), asphalt);
    disc.position.set(spot.x, y + 0.05, spot.z); g.add(disc);
    const hPlane = new THREE.Mesh(new THREE.PlaneGeometry(18, 18),
      new THREE.MeshBasicMaterial({ map: helipadTexture, transparent: true, depthWrite: false }));
    hPlane.rotation.x = -Math.PI / 2; hPlane.position.set(spot.x, y + 0.16, spot.z); g.add(hPlane);
    if (spot.moved !== 0) console.warn(`[feat-transport] ${label} helipad moved ${spot.moved} m from the parked heli at (${rx},${rz}) tier ${spot.tier} (C18)`);
    let heliSignAt = null;
    for (const [ox, oz] of [[11, 11], [-11, 11], [11, -11], [-11, -11]]) {
      const c = spotClearances(spot.x + ox, spot.z + oz);
      if (c.road >= 4 && c.bldg >= 4) { heliSignAt = [spot.x + ox, spot.z + oz]; break; }
    }
    if (heliSignAt) g.add(H.makeSign('HELIPAD', heliSignAt[0], y, heliSignAt[1], 0.8, { w: 3.2, h: 1.0, bg: '#1d3f7a', fg: '#ffffff' }));
    summary.helipads.push({ label, requestedX: rx, requestedZ: rz, x: spot.x, z: spot.z, y: +y.toFixed(2), movedM: spot.moved, tier: spot.tier, clearances: spotClearances(spot.x, spot.z) });
  }

  // ---------------------------------------------------------- 14. skate park
  {
    // clear spot near (1500,2200): pad is 40x30 m, so require 26 m to the nearest
    // building footprint and 24 m to any road edge (true footprint distance)
    let spot = { x: 1500, z: 2200, moved: 0 };
    const okPad = (xx, zz) => {
      const c = spotClearances(xx, zz);
      return c.bldg >= 26 && c.road >= 26;   // pad half-diagonal is 25 (C18)
    };
    if (!okPad(spot.x, spot.z)) {
      outer: for (let r = 5; r <= 150; r += 5) for (let a = 0; a < 24; a++) {
        const xx = 1500 + Math.cos(a / 24 * Math.PI * 2) * r, zz = 2200 + Math.sin(a / 24 * Math.PI * 2) * r;
        if (okPad(xx, zz)) { spot = { x: +xx.toFixed(1), z: +zz.toFixed(1), moved: r }; break outer; }
      }
    }
    const y = W.terrainHeight(spot.x, spot.z);
    const pad = box(40, 0.2, 30, concrete);
    pad.position.set(spot.x, y + 0.1, spot.z); g.add(pad);
    // bowl: ring wall + dark inner disc (visual depression only)
    const bowlWall = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 0.5, 24, 1, true), concrete);
    bowlWall.position.set(spot.x - 10, y + 0.35, spot.z); g.add(bowlWall);
    const bowlIn = new THREE.Mesh(new THREE.CircleGeometry(5.8, 24),
      new THREE.MeshStandardMaterial({ color: 0x6a6a70, roughness: 1 }));
    bowlIn.rotation.x = -Math.PI / 2; bowlIn.position.set(spot.x - 10, y + 0.22, spot.z); g.add(bowlIn);
    // ramps: LOW smooth wedges (<0.8 m) so the car never clips through a tall mesh.
    // Honest limit: the car follows terrainHeight, not these meshes, so the wedges
    // are visual only; the car drives over the pad at terrain height.
    for (const [dx, dz, rotY] of [[10, -8, 0], [12, 6, Math.PI / 2], [-2, 10, Math.PI], [14, 0, -Math.PI / 2]]) {
      const ramp = box(6, 0.3, 3, mat('ramp', { color: 0x7a7a80, roughness: 0.9 }));
      ramp.position.set(spot.x + dx, y + 0.45, spot.z + dz);
      ramp.rotation.order = 'YXZ';   // yaw first, then tilt about the ramp's own axis (C30)
      ramp.rotation.y = rotY; ramp.rotation.z = 0.11; // ~6 deg tilt, high edge ~0.65 m
      g.add(ramp);
    }
    // 2 low grind rails
    for (const [dx, dz] of [[-12, -6], [0, -10]]) {
      const rail = box(4, 0.09, 0.09, mat('grindrail', { color: 0x888888, metalness: 0.7, roughness: 0.4 }));
      rail.position.set(spot.x + dx, y + 0.65, spot.z + dz); g.add(rail);
      for (const e of [-1.8, 1.8]) {
        const leg = cyl(0.05, 0.05, 0.45, mat('grindrail', { color: 0x888888, metalness: 0.7, roughness: 0.4 }), 5);
        leg.position.set(spot.x + dx + e, y + 0.4, spot.z + dz); g.add(leg);
      }
    }
    g.add(H.makeSign('SKATE PARK', spot.x, y, spot.z + 18, 0, { w: 4.4, h: 1.2, bg: '#27435e', fg: '#ffffff' }));
    summary.skatePark = {
      requested: { x: 1500, z: 2200 }, x: spot.x, z: spot.z, y: +y.toFixed(2), movedM: spot.moved,
      note: 'Ramps are LOW visual wedges (<0.8 m); the car follows terrainHeight, not the meshes, so ramps are visual only.',
    };
  }

  // TRANSPORT_FOOTPRINTS regenerated from ACTUAL built positions (C13): the
  // hard-coded requested coords diverged (skate park, helipads, tolls...).
  const setFP = (label, x, z, r) => {
    const e = TRANSPORT_FOOTPRINTS.find(f => f.label === label);
    if (e) { e.x = +x.toFixed(1); e.z = +z.toFixed(1); if (r) e.r = r; }
    else TRANSPORT_FOOTPRINTS.push({ x: +x.toFixed(1), z: +z.toFixed(1), r: r || 25, label });
  };
  setFP('Velocity Central Station', summary.station.x, summary.station.z, 45);
  if (summary.abandonedTunnels[0]) setFP('Abandoned tunnel (west)', summary.abandonedTunnels[0].x, summary.abandonedTunnels[0].z, 25);
  if (summary.abandonedTunnels[1]) setFP('Abandoned tunnel (north)', summary.abandonedTunnels[1].x, summary.abandonedTunnels[1].z, 25);
  setFP('Isle Freight Yard', summary.yard.x, summary.yard.z, 60);
  for (const rb of summary.roundabouts) setFP(`Roundabout: ${rb.label}`, rb.x, rb.z, 22);
  if (summary.tolls[0]) setFP('Toll plaza (highway x spine)', summary.tolls[0].x, summary.tolls[0].z, 30);
  if (summary.tolls[1]) setFP('Toll plaza (north of city)', summary.tolls[1].x, summary.tolls[1].z, 30);
  setFP('Drag strip', (summary.dragStrip.from.x + summary.dragStrip.to.x) / 2, summary.dragStrip.from.z, 420);
  setFP('Sunrise Circuit venue', summary.venue.x, summary.venue.z, 45);
  setFP('Isle Karting Circuit', summary.karting.x, summary.karting.z, 170);
  setFP('Dirt Bike Loop', summary.dirtbike.x, summary.dirtbike.z, 170);
  setFP('Cable car base station', summary.cableCar.baseHut.x, summary.cableCar.baseHut.z, 25);
  setFP('Cable car summit / summit helipad', summary.cableCar.summit.x, summary.cableCar.summit.z, 40);
  setFP('Funicular base', summary.funicular.base.x, summary.funicular.base.z, 25);
  setFP('Funicular top (West Peak)', summary.funicular.top.x, summary.funicular.top.z, 25);
  for (const hp of summary.helipads) setFP(`${hp.label} helipad`, hp.x, hp.z, 18);
  setFP('Skate park', summary.skatePark.x, summary.skatePark.z, 35);
  // Distance-cull static transport meshes island-wide (railway furniture,
  // venues, tolls); the moving gondolas/funicular stay live. Instanced
  // sleepers etc. are one call each and are left alone by the culler.
  const animated = new Set(anim.gondolas.map((gd) => gd.obj));
  if (anim.funicular) animated.add(anim.funicular.obj);
  addDistanceCulling(g, THREE, { exclude: animated });
  scene.add(g);
  _prevTransportGroup = g;
  g.userData.transport = summary;
  return g;
}

// ------------------------------------------------------------------ animation
export function updateTransport(dt, t) {
  if (!Number.isFinite(dt) || dt <= 0) return; // NaN dt would NaN positions forever (L13)
  dt = Math.min(dt, 0.1);
  // gondolas: slide along the cable path, ping-pong
  for (const gd of anim.gondolas) {
    gd.s += gd.dir * gd.speed * dt;
    if (gd.s >= gd.path.total) { gd.s = gd.path.total; gd.dir = -1; }
    if (gd.s <= 0) { gd.s = 0; gd.dir = 1; }
    const p = gd.path.pointAt(gd.s, gd._p);
    gd.obj.position.set(p.x, p.y, p.z);
  }
  // funicular car: slide up/down the incline, ping-pong; pitch to the grade
  const f = anim.funicular;
  if (f) {
    f.s += f.dir * f.speed * dt;
    if (f.s >= f.path.total) { f.s = f.path.total; f.dir = -1; }
    if (f.s <= 0) { f.s = 0; f.dir = 1; }
    const p = f.path.pointAt(f.s, f._p);
    f.obj.position.set(p.x, p.y, p.z);
    // long axis is local Z: lookAt aims it along the track, grade included
    f.obj.lookAt(p.x + p.tx, p.y + p.ty, p.z + p.tz);
  }
}
