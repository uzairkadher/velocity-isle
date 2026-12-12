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

// Built rail height profile (2 m samples along RAILWAY, bridge blend included),
// exported so the systems train rides the rails as built (M19).
let _railProfileY = null;
export function railHeightAtS(s) {
  if (!_railProfileY || !_railProfileY.length) return null;
  const f = Math.max(0, Math.min(_railProfileY.length - 1, s / 2));
  const i = Math.floor(f), u = f - i;
  const a = _railProfileY[i], b = _railProfileY[Math.min(_railProfileY.length - 1, i + 1)];
  return a + (b - a) * u;
}

export const TRANSPORT_FOOTPRINTS = [
  { x: 1200, z: 700, r: 45, label: 'Velocity Central Station' },
  { x: 1900, z: 900, r: 60, label: 'Isle Freight Yard' },
  { x: 700, z: -2300, r: 25, label: 'Abandoned tunnel (west)' },
  { x: -500, z: -2600, r: 25, label: 'Abandoned tunnel (north)' },
  { x: -904, z: 1785, r: 22, label: 'Roundabout: Velocity Hwy x Millbrook Lane' },
  { x: 1525, z: 760, r: 22, label: 'Roundabout: City Bypass x Sunflower Lane' },
  { x: 1, z: 500, r: 30, label: 'Toll plaza (highway x spine)' },
  { x: 1499, z: 600, r: 30, label: 'Toll plaza (north of city)' },
  { x: 2300, z: -250, r: 420, label: 'Drag strip' },
  { x: -665, z: 1694, r: 45, label: 'Sunrise Circuit venue' },
  { x: 2000, z: -400, r: 170, label: 'Isle Karting Circuit' },
  { x: 2400, z: -1000, r: 170, label: 'Dirt Bike Loop' },
  { x: 600, z: -2000, r: 25, label: 'Cable car base station' },
  { x: 950, z: -2500, r: 40, label: 'Cable car summit / summit helipad' },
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

  function textTexture(text, bg, fg, w = 1024, h = 128, font = 'bold 64px Arial') {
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
    return t;
  }

  /** Roadside sign: post + board with canvas text. */
  function makeSign(text, x, y, z, heading, opts = {}) {
    const g = new THREE.Group();
    const bw = opts.w || 4.4, bh = opts.h || 1.3, postH = opts.postH || 3.2;
    const post = cyl(0.12, 0.14, postH, mat('post', { color: 0x8a8f99, metalness: 0.5, roughness: 0.4 }), 6);
    post.position.y = postH / 2; g.add(post);
    const board = box(bw, bh, 0.16, new THREE.MeshStandardMaterial({
      map: textTexture(text, opts.bg || '#15171d', opts.fg || '#ffffff', 1024, Math.round(1024 * bh / bw),
        `bold ${Math.round(1024 * bh / bw * 0.5)}px Arial`), roughness: 0.6,
    }));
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
    const board = box(2.2, 0.55, 0.08, new THREE.MeshStandardMaterial({
      map: textTexture('RAILWAY CROSSING', '#f2f2f2', '#111111', 1024, 256, 'bold 110px Arial'), roughness: 0.6,
    }));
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
    const beam = box(span + 1, 1.4, 0.8, new THREE.MeshStandardMaterial({
      map: textTexture(text, bg, fg, 1024, 128, 'bold 64px Arial'), roughness: 0.6,
    }));
    beam.position.set(0, height - 0.2, 0); g.add(beam);
    return g;
  }

  return { mat, box, cyl, place, textTexture, makeSign, makeCrossbuck, makeGantry };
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
  function pointAt(s) {
    s = Math.max(0, Math.min(total, s));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < s) i++;
    const segLen = cum[i] - cum[i - 1] || 1;
    const t = (s - cum[i - 1]) / segLen;
    const a = pts[i - 1], b = pts[i];
    return {
      x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t,
      tx: (b.x - a.x) / segLen, ty: (b.y - a.y) / segLen, tz: (b.z - a.z) / segLen,
    };
  }
  return { total, pointAt };
}

// ------------------------------------------------------------------ main build
export function buildTransport(scene, W, THREE) {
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
      'Full multi-level stack interchange: the diamond interchange at the highway x ring crossing already exists in the data (4 ramps + flyover at (1831,324), deckY 36.82); that IS the interchange, no second one built.',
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
  const railYAt = (x, z) => {
    // nearest profile sample (railPts are every 2 m; linear scan is build-time only)
    let best = 0, bd = Infinity;
    for (let i = 0; i < railPts.length; i++) {
      const d = (railPts[i].x - x) ** 2 + (railPts[i].z - z) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return railY[best];
  };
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
      const my = (railYAt(a.x, a.z) + railYAt(b.x, b.z)) / 2 + 0.15;
      const heading = Math.atan2(b.x - a.x, b.z - a.z);
      const nx = Math.cos(heading), nz = -Math.sin(heading); // lateral unit (normal)
      for (const side of [1, -1]) {
        dummy.position.set(mx + nx * side * 0.75, my, mz + nz * side * 0.75);
        dummy.rotation.order = 'YXZ';
        dummy.rotation.set(-Math.atan2(railYAt(b.x, b.z) - railYAt(a.x, a.z), len), heading, 0); // pitch on grades (L9)
        dummy.scale.set(1, 1, len);
        dummy.updateMatrix();
        rails.setMatrixAt(idx++, dummy.matrix);
      }
      if (i % 5 === 0) summary.railSamples.push({ x: +mx.toFixed(1), z: +mz.toFixed(1), y: +my.toFixed(2) });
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
        dummy.rotation.set(0, a.heading, 0);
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
        if (r.d < 3) hits.push({ idx: i, d: r.d });
      }
      const clusters = [];
      for (const h of hits) {
        const last = clusters[clusters.length - 1];
        if (last && h.idx - last[last.length - 1].idx <= 25) last.push(h);
        else clusters.push([h]);
      }
      for (const cluster of clusters) {
        const best = cluster.reduce((a, b) => (a.d <= b.d ? a : b));
        const s = W.samples[best.idx];
        const roadY = s.p.y, railY = W.terrainHeight(s.p.x, s.p.z);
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
        const x = s.p.x + tx * dir * (s.hw + 5) + nx * (s.hw + 2.5);
        const z = s.p.z + tz * dir * (s.hw + 5) + nz * (s.hw + 2.5);
        g.add(H.makeCrossbuck(x, W.terrainHeight(x, z), z, s.heading + (dir > 0 ? Math.PI : 0)));
      }
      summary.crossings.push({
        road: road.id, name: road.name, x: +s.p.x.toFixed(1), z: +s.p.z.toFixed(1),
        roadY: +roadY.toFixed(2), railY: +railY.toFixed(2), deckRailGap: +(roadY - railY).toFixed(2), signs: 2,
      });
      } // one crossing per cluster
    } // per road
  }

  // ---------------------------------------------------------- 2. railway station
  {
    const st = RAILWAY_STATION;
    // track direction at the station: railway segment containing it
    let segH = 1.446;
    for (let j = 0; j < RAILWAY.points.length - 1; j++) {
      const [ax, az] = RAILWAY.points[j], [bx, bz] = RAILWAY.points[j + 1];
      const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
      let t = ((st.x - ax) * dx + (st.z - az) * dz) / L2;
      if (t >= -0.05 && t <= 1.05) { segH = Math.atan2(dx, dz); break; }
    }
    const tx = Math.sin(segH), tz = Math.cos(segH), nx = tz, nz = -tx;
    const gy = W.terrainHeight(st.x, st.z);
    // platforms: long low boxes beside the rails, parallel to the track
    for (const side of [1, -1]) {
      const plat = box(4, 1.1, 60, concrete);
      place(plat, st.x + nx * side * 4.5, gy + 0.65, st.z + nz * side * 4.5, segH);
      g.add(plat);
      const edge = box(0.3, 0.12, 60, mat('platformedge', { color: 0xf5d90a, roughness: 0.8 }));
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
    const sign = box(0.2, 1.6, 14, new THREE.MeshStandardMaterial({
      map: H.textTexture('VELOCITY CENTRAL STATION', '#27435e', '#ffffff', 1024, 128, 'bold 56px Arial'), roughness: 0.6,
    }));
    sign.position.set(4.15, 4.4, 0); bldG.add(sign);
    bldG.position.set(bx, by, bz);
    bldG.rotation.y = segH + (bldSide > 0 ? Math.PI : 0);
    g.add(bldG);
    g.add(H.makeSign('VELOCITY CENTRAL STATION', st.x + nx * bldSide * 12, gy, st.z + nz * bldSide * 12, segH, { w: 6, h: 1.2, bg: '#27435e', fg: '#ffffff' }));
    summary.station = { x: st.x, z: st.z, trackHeading: +segH.toFixed(3), buildingX: +bx.toFixed(1), buildingZ: +bz.toFixed(1), buildingSide: bldSide > 0 ? 'north(+normal)' : 'south(-normal)', buildingOffsetM: bldOff, buildingRoadClearM: +bldClear.toFixed(1), platformLengthM: 60 };
  }

  // ---------------------------------------------------------- 3. freight yard
  {
    const yd = FREIGHT_YARD;
    let segH = 1.292;
    for (let j = 0; j < RAILWAY.points.length - 1; j++) {
      const [ax, az] = RAILWAY.points[j], [bx, bz] = RAILWAY.points[j + 1];
      const dx = bx - ax, dz = bz - az, L2 = dx * dx + dz * dz;
      let t = ((yd.x - ax) * dx + (yd.z - az) * dz) / L2;
      if (t >= -0.05 && t <= 1.05) { segH = Math.atan2(dx, dz); break; }
    }
    const tx = Math.sin(segH), tz = Math.cos(segH), nx = tz, nz = -tx;
    const at = (along, lat) => ({ x: yd.x + tx * along + nx * lat, z: yd.z + tz * along + nz * lat });
    // 2 sidings: short parallel rail spurs at +/-9 m lateral
    const sidingPts = (lat) => {
      const pts = [];
      for (let a = -75; a <= 75; a += 5) { const p = at(a, lat); pts.push({ x: p.x, z: p.z, y: W.terrainHeight(p.x, p.z) }); }
      return pts;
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
    const clearAlong = (along, lat) => {
      for (const d of [0, 20, -20, 40, -40, 60, -60, 80, -80, 100, -100]) {
        const p = at(along + d, lat);
        if (roadClearAt(p.x, p.z) >= 10) return { along: along + d, clear: +roadClearAt(p.x, p.z).toFixed(1) };
      }
      const p = at(along, lat);
      return { along, clear: +roadClearAt(p.x, p.z).toFixed(1) };
    };
    // place cars: clear of roads, and >=15 m apart on the same siding (cars are 12 m long)
    const placed = carSpots.map(c => ({ ...c, ...clearAlong(c.along, c.lat) }));
    for (const lat of [9, -9]) {
      const same = placed.filter(p => p.lat === lat).sort((a, b) => a.along - b.along);
      for (let k = 1; k < same.length; k++) {
        let guard = 0;
        while (same[k].along - same[k - 1].along < 15 && guard++ < 3) {
          const np = clearAlong(same[k].along + 20, lat);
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
      car.rotation.y = segH;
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
      place(c, p.x, y + 1.3 + level * 2.6, p.z, segH);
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
    dark.position.set(0, 2.6, -3.2); tg.add(dark);
    // old rusty rails leading in (local +z, toward the road)
    for (const side of [1, -1]) {
      const rail = box(0.14, 0.12, 14, rustSteel);
      rail.position.set(side * 0.75, 0.12, 7); tg.add(rail);
    }
    // fallen barrier across the mouth: striped box, tilted, one end on the ground
    const barrier = box(6.5, 0.35, 0.25, new THREE.MeshStandardMaterial({
      map: H.textTexture('KEEP OUT', '#c8102e', '#ffffff', 512, 64, 'bold 40px Arial'), roughness: 0.8,
    }));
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
    g.add(H.makeSign('ROUNDABOUT', x + 12, y, z + 12, Math.PI / 4, { w: 3.6, h: 1.0, bg: '#27435e', fg: '#ffffff' }));
    summary.roundabouts.push({ label, x, z, y: +y.toFixed(2), discR: 15, islandR: 5 });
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
    const beam = box(33, 1.5, 0.8, new THREE.MeshStandardMaterial({
      map: H.textTexture('TOLL', '#1d3f7a', '#ffffff', 1024, 128, 'bold 72px Arial'), roughness: 0.6,
    }));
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
      const bsign = box(2.4, 0.8, 0.1, new THREE.MeshStandardMaterial({
        map: H.textTexture('TOLL', '#1d3f7a', '#ffffff', 512, 160, 'bold 72px Arial'), roughness: 0.6,
      }));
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
    const base = { x: 600, z: -2000 }, summit = { x: 950, z: -2500 };
    const by = W.terrainHeight(base.x, base.z), sy = W.terrainHeight(summit.x, summit.z);
    const dx = summit.x - base.x, dz = summit.z - base.z;
    const len = Math.hypot(dx, dz), ux = dx / len, uz = dz / len;
    const nx = uz, nz = -ux;
    // towers at t = 0.2..0.8; tops at terrain + 16 m
    const tops = [{ x: base.x, z: base.z, y: by + 8 }];
    const towerTops = [];
    for (const t of [0.2, 0.4, 0.6, 0.8]) {
      const x = base.x + dx * t, z = base.z + dz * t;
      const ty = W.terrainHeight(x, z);
      const topY = ty + 16;
      towerTops.push({ x, z, topY, groundY: ty });
      const tower = new THREE.Group();
      for (const side of [1, -1]) {
        const leg = box(0.5, 16, 0.5, mat('tower', { color: 0x6b6f76, metalness: 0.6, roughness: 0.4 }));
        leg.position.set(side * 1.4, 8, 0); tower.add(leg);
      }
      const arm = box(4.5, 0.5, 0.5, mat('tower', { color: 0x6b6f76, metalness: 0.6, roughness: 0.4 }));
      arm.position.y = 16; tower.add(arm);
      const cross = box(0.4, 3, 0.4, mat('tower', { color: 0x6b6f76, metalness: 0.6, roughness: 0.4 }));
      cross.position.y = 14; cross.rotation.z = 0.5; tower.add(cross);
      tower.position.set(x, ty, z);
      tower.rotation.y = Math.atan2(ux, uz);
      g.add(tower);
      tops.push({ x, z, y: topY });
    }
    tops.push({ x: summit.x, z: summit.z, y: sy + 8 });
    // cable: thin cylinders between consecutive tops
    const cableMat = mat('cable', { color: 0x222226, metalness: 0.7, roughness: 0.4 });
    const cablePts = tops.map(p => ({ x: p.x, y: p.y, z: p.z }));
    for (let i = 0; i < cablePts.length - 1; i++) {
      const a = cablePts[i], b = cablePts[i + 1];
      const cl = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
      const cable = cyl(0.06, 0.06, cl, cableMat, 5);
      cable.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
      cable.lookAt(b.x, b.y, b.z);
      cable.rotateX(Math.PI / 2);
      g.add(cable);
    }
    // stations
    const stationHut = (x, z, label) => {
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
      return y;
    };
    stationHut(base.x, base.z, 'CABLE CAR BASE');
    stationHut(985, -2455, 'SUMMIT STATION');
    // gondolas: 2 cabins sliding along the cable path (animated in updateTransport)
    const path = makePath(cablePts);
    const gondolaMat = mat('gondola', { color: 0xd23f2e, metalness: 0.3, roughness: 0.5 });
    anim.gondolas = [];
    [0, 0.5].forEach((phase) => {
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
      anim.gondolas.push({ obj: cab, path, s: phase * path.total, dir: 1, speed: 2.5 });
    });
    summary.cableCar = {
      base: { x: base.x, z: base.z, y: +by.toFixed(1) }, summit: { x: summit.x, z: summit.z, y: +sy.toFixed(1) },
      towers: towerTops.map(t => ({ x: +t.x.toFixed(1), z: +t.z.toFixed(1), topY: +t.topY.toFixed(1) })),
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
    const path = makePath(prof.map(p => ({ x: p.x, y: p.y + 0.9, z: p.z })));
    const car = new THREE.Group();
    const body = box(2.4, 2.4, 4.2, mat('funicar', { color: 0x2e6bc8, metalness: 0.3, roughness: 0.5 }));
    body.position.y = 1.5; car.add(body);
    const winF = box(2.5, 0.9, 4.3, mat('funicarwin', { color: 0x9fd8ff, metalness: 0.2, roughness: 0.2 }));
    winF.position.y = 1.8; car.add(winF);
    const chassis = box(2.2, 0.5, 4.4, mat('funicarchassis', { color: 0x1c1c1c, roughness: 1 }));
    chassis.position.y = 0.3; car.add(chassis);
    car.userData.transportAnim = 'funicular';
    g.add(car);
    anim.funicular = { obj: car, path, s: 0, dir: 1, speed: 3 };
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
      const strip = box(len + 0.3, 0.14, 12, asphalt);
      strip.position.set((sgm.ax + sgm.bx) / 2, (sgm.ay + sgm.by) / 2 + 0.07, z);
      strip.rotation.z = Math.atan2(sgm.by - sgm.ay, sgm.bx - sgm.ax);
      g.add(strip);
    }
    // start line + start gantry with 3 lights at the west end; finish line east
    const startY = W.terrainHeight(x0 + 5, z), finY = W.terrainHeight(x1 - 5, z);
    const startLine = box(0.9, 0.06, 12, mat('startline', { color: 0xffffff, roughness: 0.7 }));
    startLine.position.set(x0 + 5, startY + 0.16, z); g.add(startLine);
    const finTex = (() => {
      const c = document.createElement('canvas'); c.width = 256; c.height = 64;
      const ctx = c.getContext('2d');
      for (let i = 0; i < 8; i++) for (let j = 0; j < 2; j++) { ctx.fillStyle = (i + j) % 2 ? '#111' : '#fff'; ctx.fillRect(i * 32, j * 32, 32, 32); }
      const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
    })();
    const finLine = box(0.9, 0.06, 12, new THREE.MeshStandardMaterial({ map: finTex, roughness: 0.7 }));
    finLine.position.set(x1 - 5, finY + 0.16, z); g.add(finLine);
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
      startLine: { x: x0 + 5, z }, finishLine: { x: x1 - 5, z },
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
      const wallMat = mat('pitwall', { color: 0x8a8f99, roughness: 0.85 });
      const back = box(9, 4.5, 0.3, wallMat); back.position.set(0, 2.25, -3); pit.add(back);
      for (const sd of [1, -1]) {
        const sideW = box(0.3, 4.5, 6, wallMat);
        sideW.position.set(sd * 4.5, 2.25, 0); pit.add(sideW);
      }
      const roofP = box(9.4, 0.3, 6.4, mat('pitroof', { color: 0xff6b1a, roughness: 0.7 }));
      roofP.position.y = 4.6; pit.add(roofP);
      const num = box(2, 1, 0.15, new THREE.MeshStandardMaterial({
        map: H.textTexture('PIT ' + (i + 1), '#15171d', '#ffd23f', 512, 256, 'bold 100px Arial'), roughness: 0.6,
      }));
      num.position.set(0, 3.4, -2.8); pit.add(num);
      pit.position.set(cx, cy, cz);
      pit.rotation.y = s.heading + (pitSide > 0 ? Math.PI : 0);
      g.add(pit);
    }
    // stands: 3 stepped rows on the opposite side
    const stands = new THREE.Group();
    for (let r = 0; r < 3; r++) {
      const step = box(36, 1.1, 2.4, concrete);
      step.position.set(0, 0.55 + r * 1.1, -r * 2.4);
      stands.add(step);
      const seats = box(36, 0.5, 2.0, mat('standseat' + r, { color: [0x2e6bc8, 0xff6b1a, 0x3f8a4d][r], roughness: 0.8 }));
      seats.position.set(0, 1.35 + r * 1.1, -r * 2.4);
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
      road: W.roads[s.road].id, hw: s.hw, pits: 4, standsRows: 3, gantrySpan: s.hw * 2 + 8,
    };
  }

  // ---------------------------------------------------------- 12. karting + dirt-bike furniture
  const buildLoopVenue = (roadId, gantryText, signText, tyres) => {
    const road = W.getRoad(roadId);
    const s = W.samples[road.i0];
    const gt = H.makeGantry(s.hw * 2 + 6, gantryText, '#111111', '#ffd23f', 6.0);
    gt.position.set(s.p.x, s.p.y, s.p.z); gt.rotation.y = s.heading; g.add(gt);
    g.add(H.makeSign(signText, s.p.x + s.n.x * (s.hw + 4), s.p.y, s.p.z + s.n.z * (s.hw + 4), s.heading, { w: 5, h: 1.2, bg: '#111111', fg: '#ffd23f' }));
    let tyreCount = 0;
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
        spots.push({ x: sp.p.x + ox * (sp.hw + 3), z: sp.p.z + oz * (sp.hw + 3) });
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
    return { road: roadId, x: +s.p.x.toFixed(1), z: +s.p.z.toFixed(1), y: +s.p.y.toFixed(2), tyreStacks: tyreCount };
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
    const rx = pad.x, rz = pad.z;
    const spot = findClearSpot(rx, rz);
    const y = W.terrainHeight(spot.x, spot.z);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(9, 9, 0.15, 32), asphalt);
    disc.position.set(spot.x, y + 0.05, spot.z); g.add(disc);
    const hPlane = new THREE.Mesh(new THREE.PlaneGeometry(18, 18),
      new THREE.MeshBasicMaterial({ map: helipadTexture, transparent: true, depthWrite: false }));
    hPlane.rotation.x = -Math.PI / 2; hPlane.position.set(spot.x, y + 0.16, spot.z); g.add(hPlane);
    g.add(H.makeSign('HELIPAD', spot.x + 11, y, spot.z + 11, 0.8, { w: 3.2, h: 1.0, bg: '#1d3f7a', fg: '#ffffff' }));
    summary.helipads.push({ label, requestedX: rx, requestedZ: rz, x: spot.x, z: spot.z, y: +y.toFixed(2), movedM: spot.moved, tier: spot.tier, clearances: spotClearances(spot.x, spot.z) });
  }

  // ---------------------------------------------------------- 14. skate park
  {
    // clear spot near (1500,2200): pad is 40x30 m, so require 26 m to the nearest
    // building footprint and 24 m to any road edge (true footprint distance)
    let spot = { x: 1500, z: 2200, moved: 0 };
    const okPad = (xx, zz) => {
      const c = spotClearances(xx, zz);
      return c.bldg >= 26 && c.road >= 24;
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

  scene.add(g);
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
    const p = gd.path.pointAt(gd.s);
    gd.obj.position.set(p.x, p.y, p.z);
  }
  // funicular car: slide up/down the incline, ping-pong; pitch to the grade
  const f = anim.funicular;
  if (f) {
    f.s += f.dir * f.speed * dt;
    if (f.s >= f.path.total) { f.s = f.path.total; f.dir = -1; }
    if (f.s <= 0) { f.s = 0; f.dir = 1; }
    const p = f.path.pointAt(f.s);
    f.obj.position.set(p.x, p.y, p.z);
    // long axis is local Z: lookAt aims it along the track, grade included
    f.obj.lookAt(p.x + p.tx, p.y + p.ty, p.z + p.tz);
  }
}
