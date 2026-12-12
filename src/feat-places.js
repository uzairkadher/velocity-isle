// feat-places.js — places: civic, industrial, mountain, countryside, forest,
// coast and adventure landmarks for Velocity Isle. Primitives + canvas
// textures only; no new model files. Deterministic (fixed values, one seeded
// rng for cosmetic variation only).
//
// Interface (the lead wires it in):
//   buildPlaces(scene, W, THREE) -> THREE.Group (adds everything)
//   PLACES_FOOTPRINTS: [{ x, z, r, label, y, roadCentre, tier, moved }]
//   updatePlaces(dt, t): ferris wheel, carousel, drop tower, blinking
//   tower lights, fire flicker, windsock sway.
//
// Placement: every landmark is verified at build time against the live World
// (W.nearestGlobal for road clearance, W.buildings / W.props / W.garages /
// W.plazas for collisions, W.terrainHeight for ground). Planned spots that
// are unusable (on a road, on a city building, too steep) are moved by a
// deterministic spiral search (findSpot) to the nearest usable spot; the
// final coordinates land in PLACES_FOOTPRINTS. Nothing is placed on the four
// playable garages. The city core is dense (230 buildings), so city
// landmarks sit on the three plazas or on the apron just outside the core.
import { CITY, PEAKS, RIVER, LAKES, PONDS, RAILWAY, ROADS } from './worlddef.js';
import { mulberry32, distToPolyline, coastDist, inWater } from './world.js';
import { addDistanceCulling } from './batcher.js';

let T = null; // THREE, set by buildPlaces
let Wref = null; // World, set by buildPlaces (sign grounding)
const ANIM = { wheels: [], carousels: [], drops: [], blink: [], fires: [], socks: [] };
const PLACED = []; // { x, z, r } footprints already claimed by this module
export const PLACES_FOOTPRINTS = [];

// Garage avoidance is derived from W.garages in checkSpot (actual placed
// positions), not a hard-coded list that rots when the garage search moves.
// Village streets are sparsely sampled in W.samples, so nearestGlobal alone
// under-reports them; check their polylines (from ROADS) explicitly.
const VILLAGE_LINES = ['villagemain', 'villagecross', 'farmroad', 'farm1']
  .map((id) => ROADS.find((r) => r.id === id)).filter(Boolean).map((r) => r.points);

// ------------------------------------------------------------------ caches
const MATS = new Map();
function mat(color, o = {}) {
  const key = `${color}|${o.rough ?? 0.85}|${o.metal ?? 0}|${o.emissive ?? 0}|${o.ei ?? 0}|${o.opacity ?? 1}|${o.side ?? 0}`;
  let m = MATS.get(key);
  if (!m) {
    m = new T.MeshStandardMaterial({
      color, roughness: o.rough ?? 0.85, metalness: o.metal ?? 0,
      ...(o.emissive !== undefined ? { emissive: o.emissive, emissiveIntensity: o.ei ?? 1 } : {}),
      ...(o.opacity !== undefined && o.opacity < 1 ? { transparent: true, opacity: o.opacity } : {}),
      ...(o.side !== undefined ? { side: o.side } : {}),
    });
    MATS.set(key, m);
  }
  return m;
}
const GEOS = new Map();
function boxGeo(w, h, d) {
  const k = `b${w}|${h}|${d}`;
  let g = GEOS.get(k);
  if (!g) { g = new T.BoxGeometry(w, h, d); GEOS.set(k, g); }
  return g;
}
function cylGeo(rt, rb, h, seg = 12) {
  const k = `c${rt}|${rb}|${h}|${seg}`;
  let g = GEOS.get(k);
  if (!g) { g = new T.CylinderGeometry(rt, rb, h, seg); GEOS.set(k, g); }
  return g;
}
function sphGeo(r, ws = 12, hs = 8, phiStart = 0, phiLength = Math.PI * 2, thetaStart = 0, thetaLength = Math.PI) {
  const k = `s${r}|${ws}|${hs}|${phiStart}|${phiLength}|${thetaStart}|${thetaLength}`;
  let g = GEOS.get(k);
  if (!g) { g = new T.SphereGeometry(r, ws, hs, phiStart, phiLength, thetaStart, thetaLength); GEOS.set(k, g); }
  return g;
}
// Triangular prism, flat side down, apex up, axis along X. Used for tents
// and pitched roofs. thetaStart -30 deg puts two vertices on the bottom edge.
function prismGeo(r, len) {
  const k = `p${r}|${len}`;
  let g = GEOS.get(k);
  if (!g) {
    g = new T.CylinderGeometry(r, r, len, 3, 1, false, -Math.PI / 6);
    g.rotateZ(Math.PI / 2);
    GEOS.set(k, g);
  }
  return g;
}

// ------------------------------------------------------------------ mesh helpers
function box(parent, w, h, d, color, x, y, z, ry = 0, o = {}) {
  const m = new T.Mesh(boxGeo(w, h, d), o.mat || mat(color, o));
  m.position.set(x, y, z);
  if (ry) m.rotation.y = ry;
  if (o.rz) m.rotation.z = o.rz;
  if (o.rx) m.rotation.x = o.rx;
  parent.add(m);
  return m;
}
function cyl(parent, rt, rb, h, color, x, y, z, o = {}) {
  const m = new T.Mesh(cylGeo(rt, rb, h, o.seg || 12), o.mat || mat(color, o));
  m.position.set(x, y, z);
  if (o.ry) m.rotation.y = o.ry;
  if (o.rx) m.rotation.x = o.rx;
  if (o.rz) m.rotation.z = o.rz;
  parent.add(m);
  return m;
}
function sph(parent, r, color, x, y, z, o = {}) {
  const m = new T.Mesh(sphGeo(r, o.ws || 12, o.hs || 8), o.mat || mat(color, o));
  m.position.set(x, y, z);
  parent.add(m);
  return m;
}
// Flat ground pad (concrete plinth) under a building; top of the pad is y.
function pad(parent, x, y, z, w, d, color = 0x9aa0a8) {
  return box(parent, w, 0.6, d, color, x, y - 0.3, z);
}
// Levelled terrace: a solid slab from the lowest ground under the footprint
// up to the highest, so thin ground planes never sink into a slope.
// Returns the levelled height (max terrain) to build on.
function terraceSlab(parent, x, y, z, w, d, slope, color) {
  // Sample the actual slab rectangle (corners, edge midpoints, centre), not
  // just the placement square: slabs are larger than `half`, so their corners
  // used to bury/float against real terrain (C11). Top clears the highest
  // sampled ground; the skirt reaches below the lowest.
  let mn = y, mx = y + (slope || 0);
  if (Wref) for (const dx of [-w / 2, 0, w / 2]) for (const dz of [-d / 2, 0, d / 2]) {
    const h = Wref.terrainHeight(x + dx, z + dz);
    mn = Math.min(mn, h); mx = Math.max(mx, h);
  }
  const top = mx, bottom = mn - 0.4;
  box(parent, w, top - bottom, d, color, x, (top + bottom) / 2, z);
  return top;
}
// Lowest terrain height under an axis-aligned footprint (so nothing floats).
function groundY(W, x, z, half) {
  let mn = Infinity, mx = -Infinity;
  for (const [dx, dz] of [[0, 0], [half, half], [half, -half], [-half, half], [-half, -half]]) {
    const h = W.terrainHeight(x + dx, z + dz);
    mn = Math.min(mn, h); mx = Math.max(mx, h);
  }
  return { y: mn, slope: mx - mn };
}
function roadCentreDist(W, x, z) {
  const n = W.nearestGlobal(x, z, 4);
  return n.idx >= 0 ? n.dist : Infinity;
}

// ------------------------------------------------------------------ textures / signs
const TEX_CACHE = new Map();
const SIGN_MATS = new Map();
function textTexture(text, bg, fg, w = 512, h = 128, font = '900 64px Arial') {
  const cacheKey = `t|${text}|${bg}|${fg}|${w}|${h}|${font}`;
  if (TEX_CACHE.has(cacheKey)) return TEX_CACHE.get(cacheKey);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = fg; ctx.fillRect(0, 0, w, 8); ctx.fillRect(0, h - 8, w, 8);
  ctx.font = font; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const label = text.toUpperCase();
  const m = /(\d+)px/.exec(font);
  let px = m ? +m[1] : 64;
  while (px > 18 && ctx.measureText(label).width > w - 40) { px -= 4; ctx.font = font.replace(/\d+px/, `${px}px`); }
  ctx.fillStyle = fg;
  ctx.fillText(label, w / 2, h / 2 + 2);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  TEX_CACHE.set(cacheKey, t);
  return t;
}
function crossTexture() {
  if (TEX_CACHE.has('cross')) return TEX_CACHE.get('cross');
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#f4f6f8'; ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = '#d21f2b';
  ctx.fillRect(108, 28, 40, 200); ctx.fillRect(28, 108, 200, 40);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  TEX_CACHE.set('cross', t);
  return t;
}
function windowsTexture(bg = '#c8ccd2', win = '#2b3a4a', cols = 8, rows = 12) {
  const cacheKey = `w|${bg}|${win}|${cols}|${rows}`;
  if (TEX_CACHE.has(cacheKey)) return TEX_CACHE.get(cacheKey);
  const c = document.createElement('canvas');
  c.width = 256; c.height = 256;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bg; ctx.fillRect(0, 0, 256, 256);
  ctx.fillStyle = win;
  const cw = 256 / cols, ch = 256 / rows;
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) ctx.fillRect(i * cw + cw * 0.22, j * ch + ch * 0.25, cw * 0.56, ch * 0.5);
  const t = new T.CanvasTexture(c);
  t.colorSpace = T.SRGBColorSpace;
  TEX_CACHE.set(cacheKey, t);
  return t;
}
// Freestanding sign: post(s) + board. y = ground level at the sign.
function makeSign(parent, text, x, y, z, ry = 0, o = {}) {
  const g = new T.Group();
  const w = o.w || 6, h = o.h || 1.6;
  const postMat = mat(0x8a8f99, { metal: 0.5, rough: 0.4 });
  const postH = 3.4 + h / 2;
  if (w > 4) {
    for (const s of [-1, 1]) {
      const p = new T.Mesh(cylGeo(0.09, 0.11, postH, 6), postMat);
      p.position.set(s * w * 0.32, postH / 2, 0);
      g.add(p);
    }
  } else {
    const p = new T.Mesh(cylGeo(0.09, 0.11, postH, 6), postMat);
    p.position.y = postH / 2;
    g.add(p);
  }
  const tex = textTexture(text, o.bg || '#15171d', o.fg || '#ffd23f', o.tw || 512, o.th || 128, o.font);
  let faceMat = SIGN_MATS.get(tex);
  if (!faceMat) { faceMat = new T.MeshStandardMaterial({ map: tex, roughness: 0.6 }); SIGN_MATS.set(tex, faceMat); }
  const blank = mat(0x2a2d33, { rough: 0.7 });
  // box material order: +x, -x, +y, -y, +z (front), -z (back, blank: not mirrored)
  const board = new T.Mesh(boxGeo(w, h, 0.14), [blank, blank, blank, blank, faceMat, blank]);
  board.position.y = postH - 0.2;
  g.add(board);
  // Ground at the sign's own position (callers pass the landmark anchor's
  // height, which floats/buries offset signs on slopes); o.lift keeps a
  // sign on a slab/apron above the terrain.
  g.position.set(x, Wref ? Wref.terrainHeight(x, z) + (o.lift || 0) : y, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
// Small discoverable marker: short pole + amber glowing sphere.
function marker(parent, x, y, z) {
  const g = new T.Group();
  cyl(g, 0.08, 0.1, 2.2, 0x8a8f99, 0, 1.1, 0);
  const lamp = sph(g, 0.32, 0xffb020, 0, 2.5, 0, { emissive: 0xffb020, ei: 1.6 });
  // Ground at the marker's own position like makeSign (W3-6): callers pass the
  // landmark anchor height, which floated the observatory marker 14 m.
  g.position.set(x, Wref ? Wref.terrainHeight(x, z) : y, z);
  parent.add(g);
  return lamp;
}

// ------------------------------------------------------------------ vehicles / small props
function simpleCar(parent, x, y, z, ry, color, o = {}) {
  const g = new T.Group();
  box(g, 4.2, 0.75, 1.9, color, 0, 0.55, 0);
  box(g, 2.2, 0.65, 1.7, o.glass || 0x222831, -0.2, 1.2, 0);
  const wheelGeo = cylGeo(0.36, 0.36, 0.25, 10);
  const wheelMat = mat(0x14161a, { rough: 0.9 });
  for (const [wx, wz] of [[1.35, 0.85], [1.35, -0.85], [-1.35, 0.85], [-1.35, -0.85]]) {
    const w = new T.Mesh(wheelGeo, wheelMat);
    w.rotation.x = Math.PI / 2;
    w.position.set(wx, 0.36, wz);
    g.add(w);
  }
  if (o.police) {
    box(g, 0.5, 0.16, 0.5, 0xd21f2b, -0.2, 1.62, -0.25, 0, { emissive: 0xd21f2b, ei: 0.8 });
    box(g, 0.5, 0.16, 0.5, 0x2456e6, -0.2, 1.62, 0.25, 0, { emissive: 0x2456e6, ei: 0.8 });
  }
  g.position.set(x, y, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
function boxTruck(parent, x, y, z, ry, color, o = {}) {
  const g = new T.Group();
  box(g, 2.4, 2.2, 2.2, color, 2.6, 1.5, 0);            // cab
  box(g, 2.0, 1.4, 2.0, 0x222831, 2.6, 2.9, 0);          // cab top (glass-ish)
  box(g, 6.5, 2.6, 2.4, o.cargo || 0xd8dce2, -1.6, 1.7, 0); // cargo box
  const wheelGeo = cylGeo(0.42, 0.42, 0.3, 10);
  const wheelMat = mat(0x14161a, { rough: 0.9 });
  for (const [wx, wz] of [[3.2, 1.0], [3.2, -1.0], [-1.0, 1.0], [-1.0, -1.0], [-3.4, 1.0], [-3.4, -1.0]]) {
    const w = new T.Mesh(wheelGeo, wheelMat);
    w.rotation.x = Math.PI / 2;
    w.position.set(wx, 0.42, wz);
    g.add(w);
  }
  if (o.ladder) box(g, 7.5, 0.25, 0.9, 0xc0c6ce, -0.6, 3.15, 0, 0, { metal: 0.6, rough: 0.35 });
  g.position.set(x, y, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
function bus(parent, x, y, z, ry, color) {
  const g = new T.Group();
  box(g, 11, 2.6, 2.5, color, 0, 1.7, 0);
  box(g, 9.5, 0.9, 2.56, 0x222831, 0, 2.4, 0);
  const wheelGeo = cylGeo(0.45, 0.45, 0.3, 10);
  const wheelMat = mat(0x14161a, { rough: 0.9 });
  for (const [wx, wz] of [[3.6, 1.1], [3.6, -1.1], [-3.6, 1.1], [-3.6, -1.1]]) {
    const w = new T.Mesh(wheelGeo, wheelMat);
    w.rotation.x = Math.PI / 2;
    w.position.set(wx, 0.45, wz);
    g.add(w);
  }
  g.position.set(x, y, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
function tent(parent, x, y, z, ry, color) {
  const g = new T.Group();
  const m = new T.Mesh(prismGeo(1.7, 3.4), mat(color, { rough: 0.9 }));
  m.position.y = 0.85;
  g.add(m);
  box(g, 3.8, 0.08, 3.2, 0x5a5348, 0, 0.04, 0); // ground sheet
  g.position.set(x, y, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
function palm(parent, x, y, z, lean = 0) {
  const g = new T.Group();
  const trunk = cyl(g, 0.18, 0.28, 6.5, 0x7a5c3e, 0, 3.25, 0, { seg: 8 });
  trunk.rotation.z = lean;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    const frond = box(g, 3.2, 0.08, 0.7, 0x2e7d32, Math.cos(a) * 1.5, 6.6, Math.sin(a) * 1.5, -a, { rz: 0.5 });
    frond.rotation.order = 'YXZ';
    frond.rotation.y = -a;
    frond.rotation.z = 0.45;
  }
  sph(g, 0.35, 0x6d4c2f, 0, 6.5, 0);
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
function pine(parent, x, y, z, s = 1) {
  const g = new T.Group();
  cyl(g, 0.18 * s, 0.26 * s, 2.2 * s, 0x6b4a2f, 0, 1.1 * s, 0, { seg: 7 });
  const cone = new T.Mesh(new T.ConeGeometry(1.8 * s, 4.5 * s, 8), mat(0x2c5d33, { rough: 0.9 }));
  cone.position.y = 4 * s;
  g.add(cone);
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
// Perimeter fence (posts + rails); `gap` = side with a gate gap ('n'|'s'|'e'|'w').
function fence(parent, x, y, z, w, d, h = 2.2, color = 0x6b7280, gap = null) {
  const g = new T.Group();
  const rail = (rw, rx, rz) => box(g, rw, 0.12, 0.12, color, rx, h * 0.55, rz);
  const railD = (rd, rx, rz) => box(g, 0.12, 0.12, rd, color, rx, h * 0.55, rz);
  // Gate side keeps its rail in two segments, leaving an 8 m opening (C28).
  const segW = Math.max(0, w / 2 - 4), segD = Math.max(0, d / 2 - 4);
  if (gap !== 'n') rail(w, 0, -d / 2); else for (const sd of [-1, 1]) rail(segW, sd * (4 + segW / 2), -d / 2);
  if (gap !== 's') rail(w, 0, d / 2); else for (const sd of [-1, 1]) rail(segW, sd * (4 + segW / 2), d / 2);
  if (gap !== 'e') railD(d, w / 2, 0); else for (const sd of [-1, 1]) railD(segD, w / 2, sd * (4 + segD / 2));
  if (gap !== 'w') railD(d, -w / 2, 0); else for (const sd of [-1, 1]) railD(segD, -w / 2, sd * (4 + segD / 2));
  // Posts are one InstancedMesh per fence (W3-12, bounded C8 subset): same
  // transforms and gate omissions as the old per-post meshes.
  const posts = [];
  for (let px = -w / 2; px <= w / 2; px += 8) {
    if (!(gap === 'n' && Math.abs(px) < 4)) posts.push([px, -d / 2]);
    if (!(gap === 's' && Math.abs(px) < 4)) posts.push([px, d / 2]);
  }
  for (let pz = -d / 2; pz <= d / 2; pz += 8) {
    if (!(gap === 'w' && Math.abs(pz) < 4)) posts.push([-w / 2, pz]);
    if (!(gap === 'e' && Math.abs(pz) < 4)) posts.push([w / 2, pz]);
  }
  if (posts.length) {
    const inst = new T.InstancedMesh(boxGeo(0.18, h, 0.18), mat(color), posts.length);
    const dummy = new T.Object3D();
    posts.forEach(([px, pz], i) => {
      dummy.position.set(px, h / 2, pz);
      dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();   // else frustum culling uses the unit box
    g.add(inst);
  }
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
// Campfire ring: stones + logs + a small emissive fire cone (flickers in updatePlaces).
function fireRing(parent, x, y, z, phase = 0) {
  const g = new T.Group();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    sph(g, 0.22, 0x8d8d8d, Math.cos(a) * 0.9, 0.15, Math.sin(a) * 0.9, { ws: 7, hs: 5 });
  }
  const log1 = cyl(g, 0.12, 0.12, 1.1, 0x5a3d24, 0, 0.25, 0, { seg: 6 });
  log1.rotation.z = Math.PI / 2; log1.rotation.y = 0.5;
  const log2 = cyl(g, 0.12, 0.12, 1.1, 0x5a3d24, 0, 0.25, 0, { seg: 6 });
  log2.rotation.z = Math.PI / 2; log2.rotation.y = -0.5;
  const fire = new T.Mesh(new T.ConeGeometry(0.45, 1.1, 8),
    new T.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff6a00, emissiveIntensity: 1.8 }));
  fire.position.y = 0.7;
  g.add(fire);
  ANIM.fires.push({ mesh: fire, phase });
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
function gravestone(parent, x, y, z, ry, tilt) {
  const g = new T.Group();
  box(g, 0.7, 1.0, 0.18, 0x9a9da2, 0, 0.5, 0);
  sph(g, 0.35, 0x9a9da2, 0, 1.0, 0, { ws: 8, hs: 4 });
  g.position.set(x, y, z);
  g.rotation.y = ry;
  g.rotation.z = tilt;
  parent.add(g);
  return g;
}

// ------------------------------------------------------------------ placement
function record(label, x, z, r, extra = {}) {
  const e = { x: +x.toFixed(1), z: +z.toFixed(1), r, label, ...extra };
  PLACES_FOOTPRINTS.push(e);
  // Failed/skipped landmarks build nothing, so they must not claim ground
  // later finders then avoid (W3-11). The footprint stays recorded, marked.
  if (!extra.failed && !extra.skipped) PLACED.push({ x, z, r });
  return e;
}
// Distance from a point to an axis-aligned rectangle centred (x, z).
function rectDist(x, z, hw2, hd2, px, pz) {
  return Math.hypot(Math.max(Math.abs(px - x) - hw2, 0), Math.max(Math.abs(pz - z) - hd2, 0));
}
// Distance from a rectangle to a polyline (segments sampled every ~5 m).
function rectPolylineDist(x, z, hw2, hd2, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 5));
    for (let k = 0; k <= n; k++) {
      const d = rectDist(x, z, hw2, hd2, ax + (bx - ax) * k / n, az + (bz - az) * k / n);
      if (d < best) best = d;
      if (best === 0) return 0;
    }
  }
  return best;
}
// One candidate check: road clearance, collisions, water, slope.
function checkSpot(W, x, z, half, mr, me, ms, ctx) {
  const n = W.nearestGlobal(x, z, 4);
  if (n.idx >= 0) {
    if (n.dist < mr) return null;
    // Edge clearance is to the road EDGE: subtract the road half-width too,
    // not just the footprint half (C2).
    if (n.dist - half - W.samples[n.idx].hw < me) return null;
  }
  for (const pts of ctx.extraRoads) {
    const d = distToPolyline(x, z, pts);
    if (d < mr || d - half - 6 < me) return null;   // village street hw ~6
  }
  for (const b of ctx.nearB) if (Math.hypot(b.x - x, b.z - z) - b.r < half + 4) return null;
  for (const p of ctx.nearP) if (Math.hypot(p.x - x, p.z - z) - (p.r || 0) < half + 3) return null;
  for (const g of W.garages) {
    if (Math.hypot(g.building.x - x, g.building.z - z) < half + 25) return null;
    if (Math.hypot(g.x - x, g.z - z) < half + 34) return null;   // forecourt + approach
  }
  if (ctx.avoidPlazas !== false) for (const q of (W.plazas || [])) if (Math.hypot(q.x - x, q.z - z) < q.r + half) return null;
  for (const f of PLACED) if (Math.hypot(f.x - x, f.z - z) < f.r + Math.max(half, ctx.r || half) + 4) return null;   // candidate's true radius, not just half (C2/C4)
  // Water/rail clearances are edge clearances: add the footprint half (C2).
  if (coastDist(x, z) < 40 + half) return null;
  for (const L of LAKES) if (Math.hypot(L.x - x, L.z - z) < L.r + 25 + half) return null;
  for (const L of PONDS) if (Math.hypot(L.x - x, L.z - z) < L.r + 20 + half) return null;
  if (distToPolyline(x, z, RIVER.points) < 45 + half) return null;
  if (distToPolyline(x, z, RAILWAY.points) < (ctx.railMin ?? 25) + half) return null;
  // Rect-aware clearance (W3-1): terrace slabs are far wider than `half`
  // (Auto Factory half 36, slab 126x86), so the checks above let slab
  // rectangles sit on roads/buildings. With ctx.rect [w, d], the actual
  // rectangle plus the same edge margins must clear everything.
  if (ctx.rect) {
    const hw2 = ctx.rect[0] / 2, hd2 = ctx.rect[1] / 2;
    for (const smp of ctx.nearS) {
      if (rectDist(x, z, hw2, hd2, smp.p.x, smp.p.z) < smp.hw + me) return null;
    }
    for (const pts of ctx.extraRoads) if (rectPolylineDist(x, z, hw2, hd2, pts) < 6 + me) return null;
    for (const b of ctx.nearB) if (rectDist(x, z, hw2, hd2, b.x, b.z) - b.r < 4) return null;
    for (const p of ctx.nearP) if (rectDist(x, z, hw2, hd2, p.x, p.z) - (p.r || 0) < 3) return null;
    for (const g of W.garages) {
      if (rectDist(x, z, hw2, hd2, g.building.x, g.building.z) < 25) return null;
      if (rectDist(x, z, hw2, hd2, g.x, g.z) < 34) return null;
    }
    if (ctx.avoidPlazas !== false) for (const q of (W.plazas || [])) if (rectDist(x, z, hw2, hd2, q.x, q.z) < q.r) return null;
    for (const f of PLACED) if (rectDist(x, z, hw2, hd2, f.x, f.z) < f.r + 4) return null;
    for (const dx of [-hw2, 0, hw2]) for (const dz of [-hd2, 0, hd2]) {
      if (coastDist(x + dx, z + dz) < 40) return null;
    }
    for (const L of LAKES) if (rectDist(x, z, hw2, hd2, L.x, L.z) < L.r + 25) return null;
    for (const L of PONDS) if (rectDist(x, z, hw2, hd2, L.x, L.z) < L.r + 20) return null;
    if (rectPolylineDist(x, z, hw2, hd2, RIVER.points) < 45) return null;
    if (rectPolylineDist(x, z, hw2, hd2, RAILWAY.points) < (ctx.railMin ?? 25)) return null;
  }
  let mn = Infinity, mx = -Infinity;
  for (const [dx, dz] of [[0, 0], [half, half], [half, -half], [-half, half], [-half, -half]]) {
    const h = W.terrainHeight(x + dx, z + dz);
    mn = Math.min(mn, h); mx = Math.max(mx, h);
  }
  if (mx - mn > ms) return null;
  return { x, z, y: mn, cy: W.terrainHeight(x, z), slope: +(mx - mn).toFixed(2) };
}
/**
 * Deterministic spiral search around (cx, cz) for the nearest usable spot.
 * Tiers relax (min road-centre distance, footprint edge to centreline, max
 * slope) only if the strict tier finds nothing. score 'high' picks the
 * highest passing spot (observatory: the summit), otherwise the nearest.
 * Returns { x, z, y, slope, tier, roadCentre } or null.
 */
function findSpot(W, cx, cz, o = {}) {
  const half = o.half ?? 15, searchR = o.searchR ?? 120, step = o.step ?? 5;
  const tiers = o.tiers ?? [
    [o.minRoad ?? 30, o.minEdge ?? 8, o.maxSlope ?? 3],
    [25, 5, (o.maxSlope ?? 3) * 2],
    [20, 3, (o.maxSlope ?? 3) * 3],
  ];
  const ctx = {
    extraRoads: (Math.hypot(cx + 600, cz - 900) < searchR + 300) ? VILLAGE_LINES : [],   // whenever the search disc can reach the village (C29)
    nearB: W.buildings.filter(b => Math.hypot(b.x - cx, b.z - cz) < searchR + 140),
    nearP: (W.props || []).filter(p => Math.hypot(p.x - cx, p.z - cz) < searchR + 140),
    avoidPlazas: o.avoidPlazas !== false,
    railMin: o.railMin,
    r: o.r,
    rect: o.rect || null,
    // Road samples that could reach the slab rectangle of any candidate.
    nearS: o.rect ? W.samples.filter(smp => Math.hypot(smp.p.x - cx, smp.p.z - cz) < searchR + Math.hypot(o.rect[0], o.rect[1]) / 2 + 20) : [],
  };
  for (let tier = 0; tier < tiers.length; tier++) {
    const [mr, me, ms] = tiers[tier];
    let best = null;
    for (let r = 0; r <= searchR; r += step) {
      const nA = r === 0 ? 1 : Math.min(48, Math.max(8, Math.round((2 * Math.PI * r) / step)));
      for (let k = 0; k < nA; k++) {
        const a = (k / nA) * Math.PI * 2;
        const hit = checkSpot(W, cx + Math.cos(a) * r, cz + Math.sin(a) * r, half, mr, me, ms, ctx);
        if (!hit) continue;
        hit.tier = tier;
        hit.roadCentre = roadCentreDist(W, hit.x, hit.z);
        if (o.score === 'high') {
          if (!best || hit.cy > best.cy || (hit.cy === best.cy && r < best._r)) { hit._r = r; best = hit; }   // summit = highest CENTRE, not highest min-corner (C1)
        } else {
          return hit;
        }
      }
      if (best && o.score === 'high' && r > 0) { /* keep scanning: highest may be further out */ }
    }
    if (best) { delete best._r; return best; }
  }
  return null;
}
// Fixed spot: still measures ground + road clearance so the report is honest.
function fixedSpot(W, cx, cz, half) {
  const g = groundY(W, cx, cz, half);
  return { x: cx, z: cz, y: g.y, cy: W.terrainHeight(cx, cz), slope: +g.slope.toFixed(2), tier: -1, roadCentre: roadCentreDist(W, cx, cz) };
}
// Place a spot (finder or fixed) and record its footprint.
function place(W, label, cx, cz, o = {}) {
  const spot = o.fixed ? fixedSpot(W, cx, cz, o.half ?? 15) : findSpot(W, cx, cz, o);
  if (spot && o.centreBase) {
    // Steep non-terrace landmarks build at CENTRE terrain, not the min-corner
    // height that buried them whole (C1). Builders add a foundation skirt
    // down `slope` so the downhill side does not float.
    spot.baseDelta = +(spot.cy - spot.y).toFixed(2);
    spot.y = spot.cy;
  }
  if (spot && o.fixed) {
    const r = o.r ?? (o.half ?? 15);
    // allowOverlap waives ONLY the overlap warning (W3-11); road-intrusion
    // and burial warnings below still run for the village market.
    if (!o.allowOverlap) for (const f of PLACED) {
      if (Math.hypot(f.x - spot.x, f.z - spot.z) < f.r + r) console.warn(`[feat-places] fixed spot ${label} overlaps an earlier landmark footprint at (${f.x},${f.z}) r=${f.r}`);
    }
    if (o.rect) {
      // Same rect check as the finder (W3-1), as a warning for fixed slabs.
      let inside = 0;
      for (const smp of W.samples) {
        if (Math.abs(smp.p.x - spot.x) <= o.rect[0] / 2 && Math.abs(smp.p.z - spot.z) <= o.rect[1] / 2) inside++;
      }
      if (inside) console.warn(`[feat-places] fixed spot ${label} slab rectangle ${o.rect[0]}x${o.rect[1]} contains ${inside} road samples`);
    }
    // Fixed spots get the same clearance checks as warnings (C2): a fixed
    // terrace slab once sat across a road with no warning at all.
    const n = W.nearestGlobal(spot.x, spot.z, 4);
    if (n.idx >= 0 && n.dist - (o.half ?? 15) - W.samples[n.idx].hw < 0) {
      console.warn(`[feat-places] fixed spot ${label} footprint reaches into road ${W.roads[W.samples[n.idx].road].id} (centre ${n.dist.toFixed(1)} m, half ${o.half ?? 15}, hw ${W.samples[n.idx].hw})`);
    }
    if (spot.cy - (o.centreBase ? spot.y - spot.baseDelta : spot.y) > 8 && !o.centreBase) {
      console.warn(`[feat-places] fixed spot ${label} centre terrain is ${(spot.cy - spot.y).toFixed(1)} m above its min-corner base (burial risk)`);
    }
  }
  if (!spot) {
    // Failed placement builds NOTHING (C5): builders guard on a null spot.
    // The footprint is still recorded, honestly marked failed.
    console.error(`[feat-places] no usable spot for ${label} near (${cx},${cz}); landmark skipped (failed)`);
    const fb = fixedSpot(W, cx, cz, o.half ?? 15);
    record(label, fb.x, fb.z, o.r ?? (o.half ?? 15), {
      y: +fb.y.toFixed(1), slope: fb.slope,
      roadCentre: fb.roadCentre === Infinity ? null : +fb.roadCentre.toFixed(1),
      tier: 9, moved: 0, failed: true,
    });
    return null;
  }
  const rec = record(label, spot.x, spot.z, o.r ?? (o.half ?? 15), {
    y: +spot.y.toFixed(1), slope: spot.slope,
    roadCentre: spot.roadCentre === Infinity ? null : +spot.roadCentre.toFixed(1),
    tier: spot.tier, moved: Math.hypot(spot.x - cx, spot.z - cz) > 1 ? +Math.hypot(spot.x - cx, spot.z - cz).toFixed(0) : 0,
  });
  return { ...spot, rec };
}

// ------------------------------------------------------------------ shared building shapes
// Generic flat-roof building with a slightly darker base band.
function block(parent, x, baseY, z, w, h, d, color, ry = 0, o = {}) {
  const g = new T.Group();
  if (o.pad !== false) pad(g, 0, 0.6, 0, w + 6, d + 6, o.padColor || 0x9aa0a8);
  box(g, w, h, d, color, 0, 0.6 + h / 2, 0);
  if (o.roof !== false) box(g, w + 0.6, 0.5, d + 0.6, o.roofColor || 0x3a3f47, 0, 0.6 + h + 0.25, 0);
  if (o.windows) {
    const wm = new T.MeshStandardMaterial({ map: windowsTexture(o.winBg, o.winFg, o.winCols || 8, o.winRows || 10), roughness: 0.7 });
    const face = new T.Mesh(boxGeo(w + 0.1, h * 0.92, 0.12), wm);
    face.position.set(0, 0.6 + h / 2, d / 2 + 0.02);
    g.add(face);
  }
  g.position.set(x, baseY, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
// Small house with a pyramid roof.
function house(parent, x, baseY, z, w, d, wallH, wallColor, roofColor, ry = 0) {
  const g = new T.Group();
  pad(g, 0, 0.6, 0, w + 4, d + 4, 0x8f959d);
  box(g, w, wallH, d, wallColor, 0, 0.6 + wallH / 2, 0);
  const roofGeo = new T.ConeGeometry(Math.hypot(w, d) / 2 * 1.02, wallH * 0.9 + 1.2, 4);
  roofGeo.rotateY(Math.PI / 4);   // bake the diamond alignment so x/z scale is axis-aligned
  const roof = new T.Mesh(roofGeo, mat(roofColor, { rough: 0.9 }));
  roof.position.y = 0.6 + wallH + (wallH * 0.9 + 1.2) / 2;
  // Scale the square pyramid base to the rectangular footprint (C17): it used
  // to overhang the short side and underhang the long side.
  const baseSide = Math.hypot(w, d) / 2 * 1.02 * Math.SQRT2;
  roof.scale.set((w + 1.2) / baseSide, 1, (d + 1.2) / baseSide);
  g.add(roof);
  box(g, 1.2, 2.0, 0.15, 0x4a3220, 0, 0.6 + 1.0, d / 2 + 0.06); // door
  g.position.set(x, baseY, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
// Ruined house: broken walls, no roof, darker, tilted.
function ruinedHouse(parent, x, baseY, z, w, d, rng) {
  const g = new T.Group();
  const c = 0x6e6a63;
  const h1 = 1.2 + rng() * 2.2, h2 = 0.8 + rng() * 1.6;
  box(g, w, h1, 0.5, c, 0, h1 / 2, -d / 2 + 0.25, 0, { rz: (rng() - 0.5) * 0.08 });
  box(g, w, h2, 0.5, c, 0, h2 / 2, d / 2 - 0.25, 0, { rz: (rng() - 0.5) * 0.1 });
  box(g, 0.5, h1 * 0.7, d, c, -w / 2 + 0.25, h1 * 0.35, 0, 0, { rz: (rng() - 0.5) * 0.06 });
  if (rng() < 0.5) box(g, 2.5, 0.5, 2, 0x7d7468, (rng() - 0.5) * w * 0.5, 0.25, (rng() - 0.5) * d * 0.5, rng() * 1.2); // fallen slab
  g.position.set(x, baseY, z);
  g.rotation.y = rng() * Math.PI;
  parent.add(g);
  return g;
}
// Lattice tower: 4 tapering legs, ring levels, cross braces, mast + dishes.
// Returns the group; the caller adds the blinking light.
function latticeTower(parent, x, baseY, z, height, o = {}) {
  const g = new T.Group();
  const color = o.color || 0x9aa2ac;
  const baseR = o.baseR || height * 0.09, topR = o.topR || 1.2;
  const levels = o.levels || 6;
  const legMat = mat(color, { metal: 0.6, rough: 0.45 });
  for (let s = 0; s < 4; s++) {
    const a = (s / 4) * Math.PI * 2 + Math.PI / 4;
    const bx = Math.cos(a) * baseR, bz = Math.sin(a) * baseR;
    const tx = Math.cos(a) * topR, tz = Math.sin(a) * topR;
    const dx = tx - bx, dz = tz - bz;
    const len = Math.hypot(dx, height, dz);
    const leg = new T.Mesh(cylGeo(0.28, 0.34, len, 6), legMat);
    leg.position.set((bx + tx) / 2, height / 2, (bz + tz) / 2);
    leg.rotation.x = Math.atan2(dz, height);
    leg.rotation.z = -Math.atan2(dx, height);
    leg.rotation.order = 'ZYX';
    g.add(leg);
  }
  for (let l = 1; l <= levels; l++) {
    const y = (height / levels) * l;
    const r = baseR + (topR - baseR) * (l / levels);
    const ring = new T.Mesh(new T.TorusGeometry(r, 0.14, 6, 4), legMat);
    ring.rotation.x = Math.PI / 2;
    ring.rotation.z = Math.PI / 4;
    ring.position.y = y;
    g.add(ring);
    // X braces on two faces. Face width is r*sqrt(2) (legs sit on the
    // diagonals), and the face plane is r/sqrt(2) from the centre; the old
    // diameter-length braces at radius r protruded past the legs (C28).
    const faceW = r * Math.SQRT2, apothem = r / Math.SQRT2;
    const braceLen = Math.hypot(faceW, height / levels);
    for (const s of [0, Math.PI / 2]) for (const sd of [1, -1]) {
      const br = box(g, 0.14, braceLen, 0.14, color, Math.cos(s) * apothem, y - height / levels / 2, Math.sin(s) * apothem, 0, { rx: Math.atan2(faceW, height / levels) * sd });
      br.rotation.order = 'YXZ';
      br.rotation.y = s;
    }
  }
  // mast + antenna array
  cyl(g, 0.3, 0.5, o.mast || 12, color, 0, height + (o.mast || 12) / 2, 0, { seg: 8 });
  const bars = o.bars || 3;
  for (let i = 0; i < bars; i++) box(g, 6 - i, 0.18, 0.18, color, 0, height + 3 + i * 3, 0);
  g.position.set(x, baseY, z);
  parent.add(g);
  return g;
}
// Red aircraft-warning light; blinks in updatePlaces.
function warningLight(parent, x, y, z, phase = 0) {
  const m = sph(parent, 0.55, 0xff2a1a, x, y, z, { emissive: 0xff2a1a, ei: 2.2, ws: 10, hs: 8 });
  ANIM.blink.push({ mesh: m, phase });
  return m;
}

// ------------------------------------------------------------------ city
function flagPole(parent, x, y, z, h, color) {
  cyl(parent, 0.07, 0.1, h, 0x8a8f99, x, y + h / 2, z, { seg: 6 });
  box(parent, 2.0, 1.2, 0.05, color, x + 1.05, y + h - 0.8, z);
}
function parkingArea(W, parent, x, y, z, ry, w, d, bays, rng) {
  const g = new T.Group();
  // Ground on the parking rectangle's own terrain (C11), unless the caller
  // passes a terrace level above it (stadium parking sits on the slab).
  let mn = Infinity, mx = -Infinity;
  for (const dx of [-w / 2, 0, w / 2]) for (const dz of [-d / 2, 0, d / 2]) {
    const h = W.terrainHeight(x + dx, z + dz);
    mn = Math.min(mn, h); mx = Math.max(mx, h);
  }
  const top = Math.max(y, mx);
  const skirt = top - mn + 0.6;
  box(g, w, skirt, d, 0x3c4148, 0, 0.3 - skirt / 2, 0); // asphalt slab + skirt, top at local 0.3
  const n = bays;
  for (let i = 0; i < n; i++) {
    const bx = -w / 2 + 4 + i * ((w - 8) / Math.max(1, n - 1));
    box(g, 0.18, 0.06, 5.5, 0xf2f2f2, bx, 0.35, -d / 2 + 3.5);
    if (i % 2 === 0) simpleCar(g, bx + (w - 8) / Math.max(1, n - 1) / 2, 0.3, -d / 2 + 3.5, Math.PI / 2 + (rng() - 0.5) * 0.1, [0xc8102e, 0x2456e6, 0xe8e8e8, 0x222831, 0xd4ab6e][i % 5]);
  }
  g.position.set(x, top, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
function buildCityHall(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  pad(g, 0, 0.6, 0, 46, 34, 0xb9bec6);
  box(g, 36, 14, 24, 0xe8e2d4, 0, 0.6 + 7, 0); // main hall
  box(g, 38, 1.2, 26, 0xd8d2c2, 0, 0.6 + 14.6, 0); // cornice
  const ped = new T.Mesh(prismGeo(7.5, 36), mat(0xd8d2c2, { rough: 0.8 }));
  ped.position.set(0, 0.6 + 15.2 + 3.2, 0);   // prism axis is X: length along the 36 m hall (C17)
  g.add(ped);
  for (let i = -2; i <= 2; i++) cyl(g, 0.7, 0.8, 13, 0xf4f1e8, i * 6.5, 0.6 + 6.5, 12.6, { seg: 10 }); // columns
  box(g, 36, 0.8, 3, 0xd8d2c2, 0, 1.0, 13.5); // steps
  flagPole(g, -8, 0.6, 16, 12, 0x2456e6);
  flagPole(g, 0, 0.6, 16, 12, 0xc8102e);
  flagPole(g, 8, 0.6, 16, 12, 0x2e7d32);
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'CITY HALL', spot.x, spot.y, spot.z + 20, 0);
}
function buildMuseum(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  pad(g, 0, 0.6, 0, 40, 30, 0xb9bec6);
  box(g, 30, 12, 20, 0xd9c9a8, 0, 0.6 + 6, 0);
  const dome = new T.Mesh(sphGeo(7, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat(0x4a7a8c, { metal: 0.3, rough: 0.5 }));
  // hemisphere: SphereGeometry(r, ws, hs, 0, 2pi, 0, pi/2)
  dome.position.set(0, 0.6 + 12, 0);
  g.add(dome);
  for (let i = -1; i <= 1; i++) box(g, 30, 0.4, 2.2, 0xc9bfae, 0, 0.8 + i * 0.4, 11.5); // steps
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'MUSEUM', spot.x, spot.y, spot.z + 18, 0);
}
function buildChurch(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  pad(g, 0, 0.6, 0, 30, 24, 0xb9bec6);
  box(g, 20, 9, 14, 0xf2efe8, 0, 0.6 + 4.5, 0);
  const roof = new T.Mesh(prismGeo(5.2, 20), mat(0x5a3d24, { rough: 0.9 }));
  roof.position.set(0, 0.6 + 9 + 2.2, 0);   // prism axis is X: length along the 20 m nave (C17)
  g.add(roof);
  box(g, 3.2, 13, 3.2, 0xf2efe8, 0, 0.6 + 6.5, 8.5); // steeple
  const spire = new T.Mesh(new T.ConeGeometry(2.6, 5, 4), mat(0x5a3d24, { rough: 0.9 }));
  spire.position.set(0, 0.6 + 13 + 2.5, 8.5);
  spire.rotation.y = Math.PI / 4;
  g.add(spire);
  box(g, 0.25, 2.2, 0.25, 0xd4af37, 0, 0.6 + 19.5, 8.5, 0, { metal: 0.7, rough: 0.3 }); // cross upright
  box(g, 1.4, 0.25, 0.25, 0xd4af37, 0, 0.6 + 19.8, 8.5, 0, { metal: 0.7, rough: 0.3 }); // cross bar
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'CHURCH', spot.x, spot.y, spot.z + 16, 0);
}
function buildPolice(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 24, 9, 16, 0xdfe6ee, 0, { windows: true, winBg: '#dfe6ee', winCols: 6, winRows: 3 });
  box(group, 24.2, 1.2, 16.2, 0x2456e6, spot.x, spot.y + 0.6 + 9.2, spot.z); // blue band
  makeSign(group, 'POLICE', spot.x, spot.y, spot.z + 12, 0, { bg: '#1d3f9e', fg: '#ffffff' });
  simpleCar(group, spot.x - 8, W.terrainHeight(spot.x - 8, spot.z + 13), spot.z + 13, 0.2, 0xf2f2f2, { police: true });   // off-pad: ground on terrain (C20)
  simpleCar(group, spot.x + 8, W.terrainHeight(spot.x + 8, spot.z + 13), spot.z + 13, -0.15, 0x222831, { police: true });
}
function buildFire(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 24, 9, 16, 0xc8102e, 0, { roofColor: 0x7a0d16 });
  box(group, 8, 6, 0.3, 0x2a2d33, spot.x - 6, spot.y + 0.6 + 3, spot.z + 8.1); // engine bay doors
  box(group, 8, 6, 0.3, 0x2a2d33, spot.x + 6, spot.y + 0.6 + 3, spot.z + 8.1);
  makeSign(group, 'FIRE STATION', spot.x, spot.y, spot.z + 13, 0, { bg: '#c8102e', fg: '#ffffff' });
  boxTruck(group, spot.x, W.terrainHeight(spot.x, spot.z + 14), spot.z + 14, 0.1, 0xc8102e, { ladder: true, cargo: 0xc8102e });
}
function buildHospital(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  pad(g, 0, 0.6, 0, 44, 30, 0xb9bec6);
  box(g, 34, 14, 20, 0xf4f6f8, 0, 0.6 + 7, 0);
  const cross = new T.Mesh(boxGeo(8, 8, 0.2), new T.MeshStandardMaterial({ map: crossTexture(), roughness: 0.6 }));
  cross.position.set(0, 0.6 + 10, 10.1);
  g.add(cross);
  box(g, 12, 5, 10, 0xdfe6ee, 16, 0.6 + 2.5, 6); // annex
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'HOSPITAL', spot.x, spot.y, spot.z + 18, 0, { bg: '#f4f6f8', fg: '#d21f2b' });
}
function buildSchool(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 30, 7, 14, 0xe8c84a, 0, { roofColor: 0x8c2f2f });
  // playground markings: hopscotch squares + a court patch
  const pg = new T.Group();
  const cols = [0xd21f2b, 0x2456e6, 0x2e7d32, 0xe8c84a];
  box(pg, 36, (spot.slope || 0) + 0.3, 14, 0x8f959d, 0, -((spot.slope || 0) + 0.3) / 2, 18); // playground pad, clear of the building pad (C20)
  for (let i = 0; i < 6; i++) box(pg, 1.6, 0.08, 1.6, cols[i % 4], -12 + i * 2.2, 0.06, 18);
  box(pg, 16, 0.08, 10, 0x3d9970, 8, 0.06, 18); // play court
  pg.position.set(spot.x, spot.y + 0.6 + (spot.slope || 0), spot.z);
  group.add(pg);
  flagPole(group, spot.x + 16, spot.y + 0.6, spot.z + 10, 10, 0x2456e6);
  makeSign(group, 'SCHOOL', spot.x, spot.y, spot.z + 28, 0, { bg: '#e8c84a', fg: '#222831' });   // clear of the play court (C20)
}
function buildUniversity(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  box(g, 70, 0.3, 50, 0x4a7a3d, 0, 0.75, 0); // grounds
  box(g, 3, 0.1, 50, 0xc9c2b4, 0, 0.95, 0); // paths
  box(g, 70, 0.1, 3, 0xc9c2b4, 0, 0.95, 0);
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  block(group, spot.x, spot.y + 0.6, spot.z - 12, 30, 14, 18, 0xd9c9a8, 0, { windows: true, winBg: '#d9c9a8', winCols: 6, winRows: 4 });
  block(group, spot.x - 24, spot.y + 0.6, spot.z + 12, 18, 9, 14, 0xc8ccd2, 0, { windows: true, winBg: '#c8ccd2', winCols: 4, winRows: 3 });
  block(group, spot.x + 24, spot.y + 0.6, spot.z + 12, 18, 9, 14, 0xc8ccd2, 0, { windows: true, winBg: '#c8ccd2', winCols: 4, winRows: 3 });
  makeSign(group, 'UNIVERSITY', spot.x, spot.y, spot.z + 26, 0, { bg: '#1d3f66', fg: '#ffffff' });
}
function buildMall(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 60, 10, 40, 0xd8dce2, 0, { windows: true, winBg: '#d8dce2', winCols: 12, winRows: 2, winFg: '#3a6ea5' });
  box(group, 58, 2.2, 0.3, 0x7fb3d5, spot.x, spot.y + 0.6 + 3, spot.z + 20.1); // glass front
  makeSign(group, 'SHOPPING MALL', spot.x, spot.y, spot.z + 24, 0, { w: 9 });
  parkingArea(W, group, spot.x, spot.y, spot.z + 36, 0, 56, 16, 8, rng);
}
function buildSupermarket(group, W, spot, name) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 30, 8, 20, 0xe8e4da, 0, { roofColor: 0x2e7d32 });
  box(group, 30.2, 1.6, 0.3, 0x2e7d32, spot.x, spot.y + 0.6 + 6.5, spot.z + 10.1);
  makeSign(group, name, spot.x, spot.y, spot.z + 14, 0, { bg: '#2e7d32', fg: '#ffffff', w: 8 });
}
function buildHotel(group, W, spot, h, name) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 22, h, 18, 0xcfd6dd, 0, { windows: true, winBg: '#cfd6dd', winCols: 5, winRows: Math.round(h / 3) });
  makeSign(group, name, spot.x, spot.y, spot.z + 13, 0, { bg: '#0d1b3d', fg: '#ffd23f', w: 7 });
}
function buildDealership(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 26, 7, 16, 0xe8e8e8, 0, { roofColor: 0x222831 });
  box(group, 24, 3.2, 0.3, 0x7fb3d5, spot.x, spot.y + 0.6 + 2.2, spot.z + 8.1); // glass showroom front
  makeSign(group, 'CAR SHOWROOM', spot.x, spot.y, spot.z + 12, 0, { w: 8 });
  const cols = [0xc8102e, 0x2456e6, 0xe8c84a, 0x2e7d32];
  for (let i = 0; i < 4; i++) simpleCar(group, spot.x - 12 + i * 8, W.terrainHeight(spot.x - 12 + i * 8, spot.z + 14), spot.z + 14, 0.05 * (i - 1.5), cols[i]);
}
function buildCinema(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 28, 11, 18, 0x2a2d33, 0, { roofColor: 0x111318 });
  makeSign(group, 'CINEMA', spot.x, spot.y, spot.z + 13, 0, { bg: '#c8102e', fg: '#ffffff', w: 8 });
  box(group, 4, 5, 0.2, 0xe8c84a, spot.x - 8, spot.y + 3.5, spot.z + 9.2); // poster boards
  box(group, 4, 5, 0.2, 0x2456e6, spot.x + 8, spot.y + 3.5, spot.z + 9.2);
}
function buildNightclub(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 22, 9, 16, 0x1a1030, 0, { roofColor: 0x0d0618 });
  // neon board: emissive canvas texture
  const tex = textTexture('NIGHTCLUB', '#1a1030', '#ff4fd8', 512, 128, '900 72px Arial');
  const neon = new T.Mesh(boxGeo(8, 1.8, 0.2),
    new T.MeshStandardMaterial({ map: tex, emissive: 0xffffff, emissiveMap: tex, emissiveIntensity: 0.9, roughness: 0.4 }));
  neon.position.set(spot.x, spot.y + 0.6 + 7.5, spot.z + 8.2);
  group.add(neon);
  makeSign(group, 'NIGHTCLUB', spot.x, spot.y, spot.z + 13, 0, { bg: '#1a1030', fg: '#ff4fd8', w: 7 });
}
function buildCemetery(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 50, 40, spot.slope || 0, 0x5a6b4a);
  const g = new T.Group();
  const w = 44, d = 34;
  for (const [bw, bx, bz] of [[w, 0, -d / 2], [w, 0, d / 2]]) box(g, bw, 2, 0.6, 0x8d8d8d, bx, 1, bz);
  for (const [bd, bx, bz] of [[d, -w / 2, 0], [d, w / 2, 0]]) box(g, 0.6, 2, bd, 0x8d8d8d, bx, 1, bz);
  for (let i = 0; i < 20; i++) {
    const gx = -w / 2 + 5 + (i % 5) * 8.5 + (rng() - 0.5) * 2;
    const gz = -d / 2 + 5 + Math.floor(i / 5) * 7 + (rng() - 0.5) * 2;
    gravestone(g, gx, 0.3, gz, rng() * 0.6, (rng() - 0.5) * 0.22);
  }
  // two bare trees
  for (const [tx, tz] of [[-16, -10], [16, 8]]) {
    cyl(g, 0.2, 0.3, 4.5, 0x4a3a28, tx, 2.25, tz, { seg: 6 });
    const br = cyl(g, 0.08, 0.12, 2.2, 0x4a3a28, tx + 0.8, 4.6, tz, { seg: 5 });
    br.rotation.z = 0.9;
  }
  g.position.set(spot.x, ly, spot.z);
  group.add(g);
  makeSign(group, 'CEMETERY', spot.x, ly, spot.z + d / 2 + 4, 0, { w: 6 });
}
function buildBusTerminal(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 30, 7, 14, 0xd8dce2, 0, { roofColor: 0x2456e6 });
  makeSign(group, 'BUS TERMINAL', spot.x, spot.y, spot.z + 12, 0, { bg: '#2456e6', fg: '#ffffff', w: 8 });
  for (let i = -1; i <= 1; i++) {
    const bx = spot.x + i * 14;
    box(group, 12, 0.25, 5, 0x3c4148, bx, spot.y + 0.72, spot.z + 14); // bay apron
    box(group, 12, 0.06, 0.3, 0xf2f2f2, bx, spot.y + 0.9, spot.z + 16.2);
    makeSign(group, `BAY ${i + 2}`, bx + 5, spot.y + 0.6, spot.z + 17, 0, { w: 3.4, h: 1.1, lift: 0.6, bg: '#2456e6', fg: '#ffffff', font: '900 56px Arial' });
  }
  bus(group, spot.x - 14, spot.y + 0.845, spot.z + 14, 0, 0x2456e6);   // on the bay apron top, not sunk into it (C20)
}
function buildPrison(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  const w = 70, d = 50;
  for (const [bw, bx, bz] of [[w, 0, -d / 2], [w, 0, d / 2]]) box(g, bw, 5, 1, 0x8d8d8d, bx, 2.5, bz);
  for (const [bd, bx, bz] of [[d, -w / 2, 0], [d, w / 2, 0]]) box(g, 1, 5, bd, 0x8d8d8d, bx, 2.5, bz);
  box(g, 60, 0.9, 40, 0x9aa0a8, 0, 0.45, 0); // yard
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  // guard towers on two corners
  for (const [tx, tz] of [[-w / 2, -d / 2], [w / 2, d / 2]]) {
    const t = new T.Group();
    for (const [lx, lz] of [[-1.4, -1.4], [1.4, -1.4], [-1.4, 1.4], [1.4, 1.4]]) cyl(t, 0.16, 0.2, 9, 0x6b7280, lx, 4.5, lz, { seg: 6 });
    box(t, 4.4, 3, 4.4, 0x8d8d8d, 0, 10.5, 0);
    box(t, 5, 0.4, 5, 0x3a3f47, 0, 12.2, 0);
    t.position.set(spot.x + tx, spot.y, spot.z + tz);
    group.add(t);
  }
  block(group, spot.x - 12, spot.y, spot.z - 8, 30, 8, 12, 0x7a7f87, 0, { windows: true, winBg: '#7a7f87', winCols: 6, winRows: 2, winFg: '#222831' });
  block(group, spot.x + 14, spot.y, spot.z + 10, 26, 8, 12, 0x7a7f87, 0, { windows: true, winBg: '#7a7f87', winCols: 5, winRows: 2, winFg: '#222831' });
  makeSign(group, 'PRISON', spot.x, spot.y, spot.z + d / 2 + 4, 0, { bg: '#3a3f47', fg: '#ffffff', w: 6 });
}

// ------------------------------------------------------------------ sport & leisure
function buildStadium(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 220, 180, spot.slope || 0, 0x8a7a5a);   // slab covers the stand tiers (east/west tiers reach x +/-108, z to 88) (C6/W3-5)
  const g = new T.Group();
  // green field (ellipse) + white markings
  const field = new T.Mesh(new T.CircleGeometry(52, 40), mat(0x3d9970, { rough: 0.95 }));
  field.rotation.x = -Math.PI / 2;
  field.scale.set(1.35, 1, 1);
  field.position.y = 0.7;
  g.add(field);
  const line = new T.Mesh(new T.RingGeometry(9.5, 10.2, 40), mat(0xf2f2f2, { rough: 0.9 }));
  line.rotation.x = -Math.PI / 2;
  line.position.y = 0.75;
  g.add(line);
  box(g, 0.5, 0.08, 74, 0xf2f2f2, 0, 0.75, 0); // halfway line
  // stepped stands: four grandstands, 3 tiers each
  for (const [sx, sz, ry, w] of [[0, -58, Math.PI, 110], [0, 58, 0, 110], [-78, 0, -Math.PI / 2, 84], [78, 0, Math.PI / 2, 84]]) {   // tiers step away from the field
    const st = new T.Group();
    for (let t = 0; t < 3; t++) box(st, w - t * 8, 4 + t * 4, 10, [0x8a8f99, 0x7a7f87, 0x6b7280][t], 0, (4 + t * 4) / 2, 5 + t * 10);   // tiers solid to the slab, not floating slabs (C6)
    st.position.set(sx, 0, sz);
    st.rotation.y = ry;
    g.add(st);
  }
  // floodlights
  for (const [fx, fz] of [[-70, -52], [70, -52], [-70, 52], [70, 52]]) {
    cyl(g, 0.3, 0.4, 26, 0x6b7280, fx, 13, fz, { seg: 8 });
    box(g, 4, 2, 0.6, 0xfff6c9, fx, 26.5, fz, 0, { emissive: 0xfff6c9, ei: 1.2 });
  }
  g.position.set(spot.x, ly, spot.z);
  group.add(g);
  // Sign south of the slab, terrain-grounded: z +78 stood inside the south
  // stand tiers (z 58-88) (W3-5).
  makeSign(group, 'STADIUM', spot.x, ly, spot.z + 96, 0, { w: 8 });
  // Parking west of the south stand, clear of stands/floodlights: the old
  // (+80,+58) rectangle contained the (+70,+52) floodlight pole (W3-5).
  // x -100..-60, z 62..78: south tiers end x -55, west tiers end z 42,
  // floodlights at (+/-70,+/-52) all outside; inside the 220x180 slab.
  parkingArea(W, group, spot.x - 80, ly, spot.z + 70, 0, 40, 16, 6, rng);
}
function ferrisWheel(parent, x, y, z, ry, o = {}) {
  const g = new T.Group();
  const R = o.r || 25, hubH = o.hubH || 30;
  for (const s of [-1, 1]) {
    const leg = box(g, 1.4, hubH + 8, 1.4, 0x8a8f99, s * 7.5, (hubH + 8) / 2, 0);
    leg.rotation.z = -s * 0.16;
  }
  box(g, 20, 1.2, 1.2, 0x8a8f99, 0, hubH + 6, 0);
  const wheel = new T.Group();
  wheel.position.set(0, hubH, 0);
  const rim = new T.Mesh(new T.TorusGeometry(R, 0.55, 8, 44), mat(0xd23c2e, { metal: 0.4, rough: 0.5 }));
  wheel.add(rim);
  for (let i = 0; i < 4; i++) {
    const sp = box(wheel, 0.4, R * 2, 0.4, 0x8a8f99, 0, 0, 0);
    sp.rotation.z = (i / 4) * Math.PI;
  }
  const hub = cyl(wheel, 1.1, 1.1, 2.4, 0x3a3f47, 0, 0, 0, { seg: 10 });
  hub.rotation.x = Math.PI / 2;
  const cabins = [];
  const cabCols = [0xd23c2e, 0x2456e6, 0xe8c84a, 0x2e7d32, 0x9b59b6];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const cab = box(wheel, 2.4, 2.4, 2.4, cabCols[i % 5], Math.cos(a) * R, Math.sin(a) * R, 0);
    cabins.push(cab);
  }
  g.add(wheel);
  const entry = { group: wheel, cabins };
  ANIM.wheels.push(entry);
  g.userData.animEntry = entry;   // caller can de-animate THIS wheel explicitly (C29)
  g.position.set(x, y, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
function carouselRide(parent, x, y, z) {
  const g = new T.Group();
  cyl(g, 6, 6.5, 1, 0x8a5a3a, 0, 0.5, 0, { seg: 16 });
  cyl(g, 0.4, 0.4, 6.5, 0xd4af37, 0, 4, 0, { seg: 8 });
  const roof = new T.Mesh(new T.ConeGeometry(7.2, 2.6, 12), mat(0xd23c2e, { rough: 0.7 }));
  roof.position.y = 8;
  g.add(roof);
  const rotor = new T.Group();
  rotor.position.y = 0;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    cyl(rotor, 0.09, 0.09, 3.4, 0xd4af37, Math.cos(a) * 4.6, 2.6, Math.sin(a) * 4.6, { seg: 6 });
    box(rotor, 1.7, 1.1, 0.5, [0xe8e8e8, 0x8a5a3a, 0x2e2a26][i % 3], Math.cos(a) * 4.6, 2.2, Math.sin(a) * 4.6, -a);
  }
  g.add(rotor);
  ANIM.carousels.push(rotor);
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
function dropTowerRide(parent, x, y, z, H = 28) {
  const g = new T.Group();
  box(g, 2.6, H, 2.6, 0x3a3f47, 0, H / 2, 0);
  box(g, 4, 1.6, 4, 0xd23c2e, 0, H + 0.8, 0);
  const car = box(g, 4.4, 2.2, 4.4, 0xe8c84a, 0, 3, 0);
  g.position.set(x, y, z);
  parent.add(g);
  ANIM.drops.push({ car, baseY: 3, top: H - 4, phase: 0.3 });
  return g;
}
function stall(parent, x, y, z, ry, color) {
  const g = new T.Group();
  for (const [px, pz] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) cyl(g, 0.07, 0.07, 2.6, 0x8a8f99, px, 1.3, pz, { seg: 6 });
  box(g, 3.8, 0.15, 3.8, color, 0, 2.7, 0, 0, { rx: 0.12 });
  box(g, 3, 1, 1.8, 0x8a5a3a, 0, 0.5, 0); // counter
  box(g, 0.9, 0.6, 0.9, 0x6b4a2f, -0.8, 1.3, 0.2); // crates
  box(g, 0.9, 0.6, 0.9, 0x6b4a2f, 0.8, 1.3, -0.3);
  g.position.set(x, y, z);
  g.rotation.y = ry;
  parent.add(g);
  return g;
}
function buildAmusementPark(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 140, 120, spot.slope || 0, 0x9c8a6a);
  fence(group, spot.x, ly, spot.z, 130, 110, 2.2, 0x6b7280, 'e');
  box(group, 6, 0.15, 100, 0xc9c2b4, spot.x, ly + 0.35, spot.z); // main path
  ferrisWheel(group, spot.x - 32, ly, spot.z - 22, 0.3, { r: 25, hubH: 30 });
  carouselRide(group, spot.x + 30, ly, spot.z - 25);
  dropTowerRide(group, spot.x + 28, ly, spot.z + 28, 28);
  const stallCols = [0xd23c2e, 0x2456e6, 0xe8c84a, 0x2e7d32];
  for (let i = 0; i < 4; i++) stall(group, spot.x - 40 + i * 10, ly + 0.3, spot.z + 32, 0.1 * i, stallCols[i]);
  for (let i = 0; i < 3; i++) pine(group, spot.x - 55 + i * 55, ly, spot.z + 45, 1.2);
  makeSign(group, 'AMUSEMENT PARK', spot.x + 62, ly, spot.z, Math.PI / 2, { w: 10, lift: Math.max(0, ly - W.terrainHeight(spot.x + 62, spot.z)) });   // on-slab sign (C11)
}
function buildFootball(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 116, 78, spot.slope || 0, 0x3d9970);
  const g = new T.Group();
  box(g, 110, 0.4, 72, 0x3d9970, 0, 0.2, 0); // pitch
  const L = 0xf2f2f2;
  box(g, 106, 0.1, 0.5, L, 0, 0.45, -34); box(g, 106, 0.1, 0.5, L, 0, 0.45, 34);
  box(g, 0.5, 0.1, 68, L, -53, 0.45, 0); box(g, 0.5, 0.1, 68, L, 53, 0.45, 0);
  box(g, 0.5, 0.1, 68, L, 0, 0.45, 0); // halfway line
  const ring = new T.Mesh(new T.RingGeometry(9.5, 10, 32), mat(L, { rough: 0.9 }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.45;
  g.add(ring);
  for (const s of [-1, 1]) { // goals
    cyl(g, 0.12, 0.12, 2.44, L, s * 53, 1.22, -3.66, { seg: 6 });
    cyl(g, 0.12, 0.12, 2.44, L, s * 53, 1.22, 3.66, { seg: 6 });
    const bar = cyl(g, 0.12, 0.12, 7.32, L, s * 53, 2.44, 0, { seg: 6 });
    bar.rotation.x = Math.PI / 2;
  }
  g.position.set(spot.x, ly, spot.z);
  group.add(g);
  makeSign(group, 'FOOTBALL GROUND', spot.x, ly, spot.z + 42, 0, { w: 9 });
}
function buildBasketball(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 36, 23, spot.slope || 0, 0xb5673a);
  const g = new T.Group();
  box(g, 30, 0.4, 17, 0xb5673a, 0, 0.2, 0); // court
  const L = 0xf2f2f2;
  box(g, 28, 0.1, 0.4, L, 0, 0.45, -7.5); box(g, 28, 0.1, 0.4, L, 0, 0.45, 7.5);
  box(g, 0.4, 0.1, 15, L, -14, 0.45, 0); box(g, 0.4, 0.1, 15, L, 14, 0.45, 0);
  box(g, 0.4, 0.1, 15, L, 0, 0.45, 0);
  const ring = new T.Mesh(new T.RingGeometry(1.7, 1.9, 24), mat(L, { rough: 0.9 }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.45;
  g.add(ring);
  for (const s of [-1, 1]) { // hoops
    cyl(g, 0.12, 0.12, 3.9, 0x3a3f47, s * 14.6, 1.95, 0, { seg: 6 });
    box(g, 0.15, 1.1, 1.8, 0xf2f2f2, s * 13.9, 3.6, 0);
    const rim = new T.Mesh(new T.TorusGeometry(0.45, 0.05, 6, 16), mat(0xd26a1a, { metal: 0.5, rough: 0.4 }));
    rim.rotation.x = Math.PI / 2;
    rim.position.set(s * 13.2, 3.3, 0);
    g.add(rim);
  }
  g.position.set(spot.x, ly, spot.z);
  group.add(g);
  makeSign(group, 'BASKETBALL COURT', spot.x, ly, spot.z + 12, 0, { w: 8 });
}
// Restaurant/cafe signs on the nearest existing shop buildings.
function buildRestaurantSigns(group, W) {
  const shops = W.buildings
    .filter(b => b.style === 'shop')
    .map(b => ({ b, dc: Math.hypot(b.x - CITY.cx, b.z - CITY.cz) }))
    .sort((a, b) => a.dc - b.dc)
    .slice(0, 4);
  const labels = ['RESTAURANT', 'CAFE', 'PIZZA', 'BURGER'];
  const cols = [{ bg: '#c8102e', fg: '#ffffff' }, { bg: '#6b4a2f', fg: '#ffd23f' }, { bg: '#d4ab6e', fg: '#3a2410' }, { bg: '#e8c84a', fg: '#222831' }];
  shops.forEach(({ b }, i) => {
    const n = W.nearestGlobal(b.x, b.z, 4);
    const s = n.idx >= 0 ? W.samples[n.idx] : null;
    // Candidate spots on the shop's flanks (along the road) and front/back,
    // just outside the building edge; take the first >=30 m from the road
    // centreline and clear of other buildings. The sign faces the road.
    const dirs = s
      ? [[s.n.x, s.n.z], [-s.n.x, -s.n.z], [s.t.x, s.t.z], [-s.t.x, -s.t.z]]
      : [[1, 0], [-1, 0], [0, 1], [0, -1]];
    let best = null;
    for (const [dx, dz] of dirs) {
      const sx = b.x + dx * (b.r + 5), sz = b.z + dz * (b.r + 5);
      const rc = roadCentreDist(W, sx, sz);
      if (rc < 30) continue;
      let ok = true;
      for (const ob of W.buildings) {
        if (ob !== b && Math.hypot(ob.x - sx, ob.z - sz) - ob.r < 6) { ok = false; break; }
      }
      if (ok && PLACED.some((f) => Math.hypot(f.x - sx, f.z - sz) < f.r + 4)) ok = false;
      if (ok && (W.garages || []).some((g) => Math.hypot(g.x - sx, g.z - sz) < 30 || Math.hypot(g.building.x - sx, g.building.z - sz) < 30)) ok = false;
      if (ok && (inWater(sx, sz, 2) || coastDist(sx, sz) < 20)) ok = false;
      if (!ok) continue;
      best = { sx, sz, rc };
      break;
    }
    if (!best) {
      // Fallback runs the SAME checks over a wider spiral (C12): the old
      // unchecked far-flank fallback put the PIZZA sign in the carriageway
      // (roadCentre 4.4 m, hw 7.475). Prefer the largest road clearance that
      // is still clear of buildings/landmarks/garages/water; if nothing
      // clears the carriageway edge + 4 m, skip the sign entirely.
      let fb = null;
      for (let k = 0; k < 16; k++) {
        const a = (k / 16) * Math.PI * 2;
        for (const d of [b.r + 5, b.r + 10, b.r + 15, b.r + 20, b.r + 30]) {
          const sx = b.x + Math.cos(a) * d, sz = b.z + Math.sin(a) * d;
          const n2 = W.nearestGlobal(sx, sz, 4);
          const rc = n2.idx >= 0 ? n2.dist : Infinity;
          const hw = n2.idx >= 0 ? W.samples[n2.idx].hw : 0;
          if (rc < hw + 4) continue;
          let ok = true;
          for (const ob of W.buildings) if (ob !== b && Math.hypot(ob.x - sx, ob.z - sz) - ob.r < 6) { ok = false; break; }
          if (ok && PLACED.some((f) => Math.hypot(f.x - sx, f.z - sz) < f.r + 4)) ok = false;
          if (ok && (W.garages || []).some((g) => Math.hypot(g.x - sx, g.z - sz) < 30 || Math.hypot(g.building.x - sx, g.building.z - sz) < 30)) ok = false;
          if (ok && (inWater(sx, sz, 2) || coastDist(sx, sz) < 20)) ok = false;
          if (!ok) continue;
          if (!fb || rc > fb.rc) fb = { sx, sz, rc, fallback: true };
        }
      }
      best = fb;
    }
    if (!best) {
      console.warn(`[feat-places] no clear spot for ${labels[i]} sign near shop (${b.x},${b.z}); sign skipped`);
      record(labels[i], b.x, b.z, 4, { y: +W.terrainHeight(b.x, b.z).toFixed(1), roadCentre: null, tier: -1, moved: 0, shopAt: `${b.x},${b.z}`, skipped: true });
      return;
    }
    const y = W.terrainHeight(best.sx, best.sz);
    const faceRy = s ? Math.atan2(s.p.x - best.sx, s.p.z - best.sz) : b.rot;
    makeSign(group, labels[i], best.sx, y, best.sz, faceRy, { w: 5, h: 1.4, ...cols[i] });
    record(labels[i], best.sx, best.sz, 4, { y: +y.toFixed(1), roadCentre: best.rc === Infinity ? null : +best.rc.toFixed(1), tier: -1, moved: 0, shopAt: `${b.x},${b.z}`, ...(best.fallback ? { fallback: true } : {}) });
  });
}

// ------------------------------------------------------------------ industrial
function coolingTower(parent, x, y, z, h = 32, rB = 15, rT = 11) {
  const g = new T.Group();
  cyl(g, rT, rB, h, 0xd8dce2, 0, h / 2, 0, { seg: 24 });
  const rim = new T.Mesh(new T.TorusGeometry(rT, 0.5, 8, 24), mat(0x9aa0a8, { rough: 0.6 }));
  rim.rotation.x = Math.PI / 2;
  rim.position.y = h;
  g.add(rim);
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
function chimney(parent, x, y, z, h) {
  const g = new T.Group();
  cyl(g, 2.2, 3, h * 0.55, 0xc8102e, 0, h * 0.275, 0, { seg: 12 });
  cyl(g, 2.2, 2.2, h * 0.45, 0xe8e8e8, 0, h * 0.55 + h * 0.225, 0, { seg: 12 });
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}
function buildPowerStation(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 116, 96, spot.slope || 0, 0x8f959d);
  fence(group, spot.x, ly, spot.z, 110, 90, 2.4, 0x6b7280, 's');
  block(group, spot.x - 15, ly, spot.z, 46, 14, 30, 0x9aa0a8, 0, { roofColor: 0x3a3f47 });
  chimney(group, spot.x + 18, ly, spot.z - 14, 42);
  chimney(group, spot.x + 28, ly, spot.z - 14, 38);
  coolingTower(group, spot.x + 28, ly, spot.z + 24, 34, 16, 12);   // clear of the main block corner (C20)
  makeSign(group, 'POWER STATION', spot.x, ly, spot.z + 48, 0, { bg: '#3a3f47', fg: '#ffd23f', w: 9 });
}
function buildResearchLab(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 86, 66, spot.slope || 0, 0x8f959d);
  fence(group, spot.x, ly, spot.z, 80, 60, 2.2, 0x6b7280, 's');
  block(group, spot.x - 10, ly, spot.z - 6, 30, 10, 20, 0xf4f6f8, 0, { windows: true, winBg: '#f4f6f8', winCols: 6, winRows: 3, winFg: '#3a6ea5' });
  block(group, spot.x + 18, ly, spot.z + 12, 16, 7, 14, 0xdfe6ee, 0, { roofColor: 0x2456e6 });
  const dish = new T.Mesh(new T.SphereGeometry(2.2, 12, 6, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xe8e8e8, { metal: 0.4, rough: 0.4 }));
  dish.position.set(spot.x + 18, ly + 0.6 + 7, spot.z + 12);
  dish.rotation.x = -0.5;
  group.add(dish);
  makeSign(group, 'RESEARCH LAB', spot.x, ly, spot.z + 34, 0, { bg: '#1d3f66', fg: '#ffffff', w: 8 });
}
function buildAutoFactory(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 126, 86, spot.slope || 0, 0x8f959d);
  fence(group, spot.x, ly, spot.z, 120, 80, 2.2, 0x6b7280, 's');
  block(group, spot.x, ly, spot.z, 70, 12, 40, 0xb9bec6, 0, { roofColor: 0x4a4f57 });
  box(group, 70.2, 1.4, 0.4, 0xd26a1a, spot.x, ly + 0.6 + 10, spot.z + 20.1); // brand band
  const cols = [0xc8102e, 0x2456e6, 0xe8e8e8, 0x222831];
  for (let i = 0; i < 4; i++) simpleCar(group, spot.x - 30 + i * 20, ly, spot.z + 42, 0.05 * (i - 1.5), cols[i]);   // on the terrace slab top (C20)
  makeSign(group, 'AUTOMOBILE FACTORY', spot.x, ly, spot.z + 52, 0, { w: 10 });
}
function buildLogistics(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 136, 96, spot.slope || 0, 0x8f959d);
  fence(group, spot.x, ly, spot.z, 130, 90, 2.2, 0x6b7280, 's');
  block(group, spot.x, ly, spot.z - 6, 80, 10, 36, 0xd8dce2, 0, { roofColor: 0x2456e6 });
  for (let i = 0; i < 5; i++) box(group, 6, 4.5, 0.3, 0x2a2d33, spot.x - 32 + i * 16, ly + 0.6 + 2.4, spot.z + 12.2); // dock doors
  box(group, 80, 0.8, 8, 0x8f959d, spot.x, ly + 0.4, spot.z + 16); // dock platform
  boxTruck(group, spot.x - 30, ly, spot.z + 34, 0.1, 0xe8e8e8, { cargo: 0x2456e6 });
  boxTruck(group, spot.x + 10, ly, spot.z + 34, -0.08, 0xe8e8e8, { cargo: 0xc8102e });
  boxTruck(group, spot.x + 44, ly, spot.z + 34, 0.05, 0xe8e8e8, { cargo: 0x2e7d32 });
  const contCols = [0xc8102e, 0x2456e6, 0xe8c84a];
  for (let i = 0; i < 3; i++) box(group, 12, 2.6, 2.6, contCols[i], spot.x + (i === 2 ? -30 : -44 + i * 14), ly + 1.3 + (i === 2 ? 2.6 : 0), spot.z + 48);   // third container stacked ON the middle one, not floating beside it (W3-8)
  makeSign(group, 'LOGISTICS CENTER', spot.x, ly, spot.z + 58, 0, { w: 9 });
}
function buildWarehouseRow(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  for (let i = 0; i < 4; i++) {
    const x = spot.x - 48 + i * 32;
    const gy = groundY(W, x, spot.z, 14).y; // each warehouse sits on its own ground
    block(group, x, gy, spot.z, 28, 9, 22, [0x9aa0a8, 0x8a8f99, 0xa8adb5, 0x7a7f87][i], 0, { roofColor: 0x4a4f57 });
    box(group, 5, 4, 0.3, 0x2a2d33, x, gy + 0.6 + 2, spot.z + 11.1); // door
  }
  makeSign(group, 'WAREHOUSES', spot.x, spot.y, spot.z + 18, 0, { w: 8 });
}
function buildWaterTreatment(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 96, 76, spot.slope || 0, 0x8f959d);
  const g = new T.Group();
  fence(g, 0, 0, 0, 90, 70, 2.2, 0x6b7280, 's');
  for (let i = 0; i < 3; i++) cyl(g, 8, 8, 6, 0xd8dce2, -24 + i * 24, 3, -12, { seg: 20 });
  for (let i = 0; i < 2; i++) cyl(g, 10, 10, 2.5, 0x7fb3d5, -12 + i * 24, 1.25, 14, { seg: 20 }); // basins (water)
  const pipe = cyl(g, 0.5, 0.5, 48, 0x8a8f99, 0, 2, -12, { seg: 8 });
  pipe.rotation.z = Math.PI / 2;
  block(g, 28, 0, 18, 10, 5, 8, 0x9aa0a8, 0); // pump house
  g.position.set(spot.x, ly, spot.z);
  group.add(g);
  makeSign(group, 'WATER TREATMENT', spot.x, ly, spot.z + 40, 0, { w: 9 });
}
function buildNuclear(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const ly = terraceSlab(group, spot.x, spot.y, spot.z, 136, 106, spot.slope || 0, 0x8f959d);
  fence(group, spot.x, ly, spot.z, 130, 100, 2.6, 0x6b7280, 's');
  coolingTower(group, spot.x - 22, ly, spot.z - 12, 40, 18, 13);
  coolingTower(group, spot.x + 22, ly, spot.z - 12, 40, 18, 13);
  const g = new T.Group();
  cyl(g, 12, 13, 10, 0xd8dce2, 0, 5, 0, { seg: 20 });
  const dome = new T.Mesh(sphGeo(12, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xd8dce2, { rough: 0.7 }));
  dome.position.y = 10;
  g.add(dome);
  g.position.set(spot.x, ly, spot.z + 22);
  group.add(g);
  block(group, spot.x, ly, spot.z + 42, 24, 6, 12, 0x9aa0a8, 0);
  makeSign(group, 'NUCLEAR PLANT (FICTIONAL)', spot.x, ly, spot.z + 56, 0, { bg: '#3a3f47', fg: '#ffd23f', w: 12 });
}

// ------------------------------------------------------------------ mountains
function buildObservatory(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  // On a tall rock plinth so the steep summit slope reads as a rock base.
  const g = new T.Group();
  const sink = (spot.slope || 0) + 2;   // plinth skirt reaches below the lowest corner (C1)
  cyl(g, 9, 13, 10 + sink, 0x8d8d8d, 0, 5 - sink / 2, 0, { seg: 12 }); // rock plinth, top at +10
  cyl(g, 8, 8.5, 7, 0xf4f6f8, 0, 13.5, 0, { seg: 16 }); // base
  const dome = new T.Mesh(sphGeo(6.5, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2), mat(0xf4f6f8, { rough: 0.5 }));
  dome.position.y = 17;
  g.add(dome);
  box(g, 2.2, 5, 0.3, 0x2a2d33, 0, 19, 6.4); // telescope slit
  box(g, 8, 3.5, 6, 0xdfe6ee, 10, 11.75, 4); // annex
  box(g, 6, sink + 10, 4, 0x8d8d8d, 10, 10 - (sink + 10) / 2 + 0.0, 4); // annex support down the slope
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'FROSTPEAK OBSERVATORY', spot.x + 12, spot.y, spot.z + 10, 0.6, { w: 10 });
  marker(group, spot.x - 10, spot.y, spot.z + 12);
}
function buildCommsTower(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  latticeTower(group, spot.x, spot.y, spot.z, 120, { baseR: 11, topR: 1.2, levels: 7, mast: 14, bars: 4 });
  // dish array near the top
  for (const [dx, dz, ry] of [[-2.5, 0, Math.PI / 2], [2.5, 0, -Math.PI / 2], [0, -2.5, 0]]) {
    const dish = new T.Mesh(new T.CircleGeometry(2.2, 16), mat(0xe8e8e8, { metal: 0.4, rough: 0.4, side: T.DoubleSide }));
    dish.position.set(spot.x + dx, spot.y + 96, spot.z + dz);
    dish.rotation.y = ry;
    dish.rotation.x = -0.2;
    group.add(dish);
  }
  warningLight(group, spot.x, spot.y + 136, spot.z, 0);
  warningLight(group, spot.x, spot.y + 70, spot.z, 0.5);
  makeSign(group, 'COMMUNICATIONS TOWER', spot.x + 14, spot.y, spot.z + 10, 0.4, { w: 10 });
}
function buildRadioTower(group, W, spot, h, name, phase) {
  if (!spot) return;   // failed placement builds nothing (C5)
  latticeTower(group, spot.x, spot.y, spot.z, h, { baseR: h * 0.09, topR: 1, levels: 5, mast: 8, bars: 2 });
  warningLight(group, spot.x, spot.y + h + 8, spot.z, phase);
  makeSign(group, name, spot.x + 10, spot.y, spot.z + 8, 0.4, { w: 8 });
}
function buildTvTower(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  latticeTower(group, spot.x, spot.y, spot.z, 95, { baseR: 9, topR: 1.2, levels: 6, mast: 10, bars: 3 });
  for (const [dx, dz, ry] of [[-2.2, 0, Math.PI / 2], [2.2, 0, -Math.PI / 2]]) {
    const dish = new T.Mesh(new T.CircleGeometry(3, 16), mat(0xe8e8e8, { metal: 0.4, rough: 0.4, side: T.DoubleSide }));
    dish.position.set(spot.x + dx, spot.y + 78, spot.z + dz);
    dish.rotation.y = ry;
    dish.rotation.x = -0.15;
    group.add(dish);
  }
  warningLight(group, spot.x, spot.y + 107, spot.z, 0.2);
  makeSign(group, 'TV BROADCASTING TOWER', spot.x + 12, spot.y, spot.z + 9, 0.4, { w: 10 });
}
function buildFireLookout(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  for (const [lx, lz] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) {
    const leg = cyl(g, 0.16, 0.22, 12, 0x6b4a2f, lx * 0.8, 6, lz * 0.8, { seg: 6 });
    leg.rotation.z = -lx * 0.03;
    leg.rotation.x = lz * 0.03;
  }
  box(g, 5, 0.4, 5, 0x8a5a3a, 0, 12.2, 0); // platform
  box(g, 4.4, 3, 4.4, 0xd9c9a8, 0, 14, 0); // cabin
  const roof = new T.Mesh(new T.ConeGeometry(3.6, 1.8, 4), mat(0x8c2f2f, { rough: 0.9 }));
  roof.position.y = 16.4;
  roof.rotation.y = Math.PI / 4;
  g.add(roof);
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'FIRE LOOKOUT', spot.x + 8, spot.y, spot.z + 7, 0.4, { w: 7 });
}
function buildWatchtower(group, W, spot, ruined) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  const wood = ruined ? 0x4a3a28 : 0x6b4a2f;
  for (const [lx, lz] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) {
    const leg = cyl(g, 0.15, 0.2, 10, wood, lx * 0.85, 5, lz * 0.85, { seg: 6 });
    leg.rotation.z = -lx * 0.04;
    leg.rotation.x = lz * 0.04;
  }
  box(g, 4.4, 0.35, 4.4, wood, 0, 10.2, 0);
  box(g, 3.8, 2.6, 3.8, ruined ? 0x5a4a38 : 0x8a5a3a, 0, 11.7, 0);
  if (ruined) {
    const roof = new T.Mesh(new T.ConeGeometry(3, 1.4, 4), mat(0x3a2f24, { rough: 1 }));
    roof.position.set(0.4, 13.6, 0.3);
    roof.rotation.y = Math.PI / 4;
    roof.rotation.z = 0.35; // broken, slipped roof
    g.add(roof);
    box(g, 8, 0.2, 8, 0x4a7a3d, 0, 0.1, 0); // overgrowth at the base
    g.rotation.z = 0.12; // leaning tower
  } else {
    const roof = new T.Mesh(new T.ConeGeometry(3.2, 1.6, 4), mat(0x8c2f2f, { rough: 0.9 }));
    roof.position.y = 14;
    roof.rotation.y = Math.PI / 4;
    g.add(roof);
  }
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, ruined ? 'OLD WATCHTOWER (RUIN)' : 'WATCHTOWER', spot.x + 7, spot.y, spot.z + 6, 0.4, { w: ruined ? 10 : 7 });
}
function buildCamp(group, W, spot, rng, tents) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const cols = [0xd26a1a, 0x2e7d32, 0x2456e6, 0xc8102e];
  for (let i = 0; i < tents; i++) {
    const a = (i / tents) * Math.PI * 2;
    tent(group, spot.x + Math.cos(a) * 7, spot.y, spot.z + Math.sin(a) * 7, rng() * Math.PI, cols[i % 4]);
  }
  fireRing(group, spot.x, spot.y, spot.z, rng() * 2);
  makeSign(group, 'MOUNTAIN CAMP', spot.x, spot.y, spot.z + 12, 0, { w: 7 });
}
function buildMine(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  // rock face the adits cut into
  const rock = new T.Mesh(new T.ConeGeometry(26, 22, 7), mat(0x7a7f87, { rough: 1 }));
  rock.position.set(spot.x - 18, spot.y + 8, spot.z - 8);
  group.add(rock);
  // headframe (A-frame) + sheave wheel, on its own ground
  const g = new T.Group();
  for (const s of [-1, 1]) {
    const leg = box(g, 0.8, 16, 0.8, 0x3a3f47, s * 2.2, 8, 0);
    leg.rotation.z = -s * 0.18;
  }
  box(g, 6, 0.8, 0.8, 0x3a3f47, 0, 15.5, 0);
  const sheave = new T.Mesh(new T.TorusGeometry(1.4, 0.25, 8, 16), mat(0x222831, { metal: 0.6, rough: 0.4 }));
  sheave.position.set(0, 15.5, 0);
  g.add(sheave);
  g.position.set(spot.x + 8, groundY(W, spot.x + 8, spot.z + 6, 4).y, spot.z + 6);
  group.add(g);
  // Two adits ON the rock cone surface (C7): cone centre (-18,-8), r 26,
  // apex +19, so at adit height (+2) the surface radius is ~20. The old
  // adits sat 13-15 m from the centre, inside the cone and invisible.
  for (const [dx, dz] of [[12, 6], [4, 14]]) {
    const dl = Math.hypot(dx, dz), surf = 20.3;
    const ax = spot.x - 18 + (dx / dl) * surf, az = spot.z - 8 + (dz / dl) * surf;
    const ry = Math.atan2(dx, dz);
    // Tilt the adit to the cone slope (W3-7): cone r 26, height 22, apex
    // +19, base -3, so the surface leans back atan(26/22) from vertical.
    // A vertical box was buried at the bottom and floating at the top.
    const tilt = Math.atan2(26, 22);
    const adit = box(group, 4.5, 4.6, 0.5, 0x0a0a0c, ax, spot.y + 2, az, ry);
    adit.rotation.order = 'YXZ'; adit.rotation.x = -tilt;
    const lintel = box(group, 5.5, 0.6, 1.2, 0x5a4a38,
      ax - (dx / dl) * Math.sin(tilt) * 2.3, spot.y + 2 + Math.cos(tilt) * 2.3,
      az - (dz / dl) * Math.sin(tilt) * 2.3, ry); // lintel beam at the tilted top edge
    lintel.rotation.order = 'YXZ'; lintel.rotation.x = -tilt;
  }
  // three sheds, each on its own ground
  for (let i = 0; i < 3; i++) {
    const sx = spot.x + 16 + i * 14;
    block(group, sx, groundY(W, sx, spot.z + 14, 6).y, spot.z + 14, 10, 4.5, 8, [0x8a5a3a, 0x6b7280, 0x7a7f87][i], 0.15 * i);
  }
  // rails + cart + spoil heaps
  for (const s of [-1, 1]) box(group, 30, 0.18, 0.18, 0x3a3f47, spot.x + 2, spot.y + 0.7, spot.z + 2 + s * 0.9, 0.3);
  for (let i = 0; i < 10; i++) box(group, 0.3, 0.1, 2.2, 0x5a4a38, spot.x - 12 + i * 3, spot.y + 0.6, spot.z + 2, 0.3);
  box(group, 2.2, 1.2, 1.6, 0x4a4f57, spot.x - 4, spot.y + 1.2, spot.z + 2, 0.3); // cart
  for (const [hx, hz, hr] of [[spot.x + 26, spot.z - 10, 6], [spot.x + 34, spot.z - 4, 4.5], [spot.x + 20, spot.z - 16, 5]]) {
    const heap = new T.Mesh(new T.ConeGeometry(hr, hr * 0.6, 9), mat(0x7d7468, { rough: 1 }));
    heap.position.set(hx, spot.y + hr * 0.3, hz);
    group.add(heap);
  }
  makeSign(group, 'MINE', spot.x + 10, spot.y, spot.z + 26, 0, { w: 5 });
}
function buildCave(group, W, spot, withWaterfall) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  const sink = (spot.slope || 0) + 2;
  cyl(g, 12, 15, sink, 0x7a7f87, 0, -sink / 2, -2, { seg: 10 }); // foundation skirt down the slope (C1)
  const rock = new T.Mesh(new T.ConeGeometry(14, 12, 7), mat(0x7a7f87, { rough: 1 }));
  rock.position.set(0, 4, -2);
  g.add(rock);
  // Dark arched entrance ON the cone surface (C7): at mouth height the cone
  // (r 14, centre z -2, apex +10) surface is z ~7.3; the old mouth at
  // z 4.5-4.6 was inside the rock.
  // Tilt mouth + waterfall to the cone slope (W3-7): cone r 14, height 12,
  // centre z -2, apex +10, base -2; surface z at height y is
  // -2 + 14*(10-y)/12. Vertical planes were inside the cone below ~y 1.7.
  const tilt = Math.atan2(14, 12);
  const mouth = new T.Mesh(new T.CircleGeometry(3.2, 16, 0, Math.PI), mat(0x050507, { rough: 1 }));
  mouth.position.set(0, 0.4, 9.4);
  mouth.rotation.x = -tilt;
  g.add(mouth);
  const mouthBox = box(g, 6.4, 2.6, 0.6, 0x050507, 0, 1.1, 8.6);
  mouthBox.rotation.x = -tilt;
  if (withWaterfall) {
    // waterfall spilling from the cave mouth, hugging the cone surface
    const fall = box(g, 2.6, 7.5, 0.25, 0x9fd4e8, 0, 3.5, 6.4, 0, { opacity: 0.75, rough: 0.3 });
    fall.rotation.x = -tilt;
    cyl(g, 3, 3, 0.3, 0x4a90b8, 0, 0.2, 10.5, { seg: 16 });
  }
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'CAVE', spot.x + 10, spot.y, spot.z + 10, 0.5, { w: 4 });
  marker(group, spot.x - 7, spot.y, spot.z + 9);
}
function buildBunker(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  fence(group, spot.x, spot.y, spot.z, 50, 40, 2.4, 0x6b7280, 's');
  const g = new T.Group();
  box(g, 16, 6, 10, 0x8d8d8d, 0, 3, 0); // concrete entrance block
  box(g, 4.5, 4.5, 0.5, 0x2a2d33, 0, 2.25, 5.1, 0, { metal: 0.7, rough: 0.35 }); // blast door
  box(g, 18, 1, 12, 0x7a7f87, 0, 6.5, 0); // buried roof slab
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'BUNKER — RESTRICTED', spot.x, spot.y, spot.z + 24, 0, { bg: '#3a3f47', fg: '#ffb020', w: 10 });
  marker(group, spot.x + 10, spot.y, spot.z + 20);
}
function buildSecretFacility(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  fence(group, spot.x, spot.y, spot.z, 90, 70, 2.6, 0x6b7280, 's');
  block(group, spot.x - 18, spot.y, spot.z - 10, 24, 7, 16, 0x7a7f87, 0);
  block(group, spot.x + 16, spot.y, spot.z - 8, 20, 6, 14, 0x8d8d8d, 0);
  block(group, spot.x, spot.y, spot.z + 16, 18, 6, 12, 0x6b7280, 0);
  // gate: two pillars + a closed gate bar
  box(group, 1.2, 3.4, 1.2, 0x8d8d8d, spot.x - 4, spot.y + 1.7, spot.z + 35);
  box(group, 1.2, 3.4, 1.2, 0x8d8d8d, spot.x + 4, spot.y + 1.7, spot.z + 35);
  box(group, 8, 0.5, 0.3, 0x3a3f47, spot.x, spot.y + 2.6, spot.z + 35);
  makeSign(group, 'NO ENTRY', spot.x, spot.y, spot.z + 39, 0, { bg: '#3a3f47', fg: '#ffb020', w: 5 });
}
function buildSecretVillage(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const cols = [0xd9c9a8, 0xc8ccd2, 0xe8dcc8, 0xb9a98a, 0xd8dce2];
  const roofs = [0x8c2f2f, 0x5a3d24, 0x3a4a5a, 0x8c2f2f, 0x5a3d24];
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * Math.PI * 2 + 0.4;
    const hx = spot.x + Math.cos(a) * 14, hz = spot.z + Math.sin(a) * 11;
    const gy = groundY(W, hx, hz, 7).y;
    house(group, hx, gy, hz, 8 + rng() * 2, 7 + rng() * 2, 3.4 + rng() * 0.8, cols[i], roofs[i], rng() * Math.PI, rng);
  }
  fireRing(group, spot.x, spot.y, spot.z, 1.2);
  marker(group, spot.x + 18, spot.y, spot.z + 6);
  makeSign(group, 'HIDDEN VILLAGE', spot.x, spot.y, spot.z + 20, 0, { w: 8 });
}
function buildSecretGarage(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 12, 5, 9, 0x8a8f99, 0, { roofColor: 0x3a3f47 });
  box(group, 6, 3.6, 0.25, 0x2a2d33, spot.x, spot.y + 0.6 + 1.8, spot.z + 4.6); // door
  marker(group, spot.x + 8, spot.y, spot.z + 6);
}
function buildCastle(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  const stone = 0x8d8578;
  // broken curtain walls (varied heights, one tilted)
  box(g, 34, 5, 2, stone, 0, 2.5, -12);
  box(g, 2, 3.2, 26, stone, -16, 1.6, 0, 0, { rz: 0.06 });
  box(g, 24, 2.4, 2, stone, 4, 1.2, 12);
  box(g, 2, 4, 18, stone, 16, 2, -2);
  // two towers, one broken short
  cyl(g, 4.5, 5, 16, stone, -16, 8, -12, { seg: 10 });
  cyl(g, 4.5, 5, 7, stone, 16, 3.5, 12, { seg: 10 });
  const cap = new T.Mesh(new T.ConeGeometry(5, 3, 10), mat(0x6b6257, { rough: 1 }));
  cap.position.set(-16, 17.5, -12);
  g.add(cap);
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'CASTLE RUIN', spot.x, spot.y, spot.z + 22, 0, { w: 8 });
  marker(group, spot.x + 14, spot.y, spot.z + 18);
}
function buildFort(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  const stone = 0x8d8578;
  box(g, 44, 4.5, 2.5, stone, 0, 2.25, -16);
  box(g, 2.5, 3.5, 34, stone, -21, 1.75, 0);
  box(g, 30, 2.6, 2.5, stone, -4, 1.3, 16); // broken south wall with a gate gap
  box(g, 2.5, 4.5, 20, stone, 21, 2.25, -6);
  cyl(g, 5, 5.5, 9, stone, -21, 4.5, -16, { seg: 10 }); // broken tower
  cyl(g, 5, 5.5, 5, stone, 21, 2.5, 12, { seg: 10 }); // ruined tower
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'SUNSET CAPE FORT', spot.x, spot.y, spot.z + 24, 0, { w: 9 });
  marker(group, spot.x + 16, spot.y, spot.z + 20);
}
function buildParaglide(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  const sink = (spot.slope || 0) + 1;
  box(g, 7, sink, 11, 0x7a7f87, 0, -sink / 2 + 0.2, 0); // foundation skirt (C1)
  box(g, 4, 0.5, 14, 0x8a8f99, 0, 2.6, 0, 0, { rx: 0.35 }); // launch ramp, sloping down to the south (+z low) (C28)
  for (const sx of [-1.6, 1.6]) box(g, 0.4, 4.6, 0.4, 0x6b7280, sx, 2.3, -6); // supports under the high (north) end
  box(g, 6, 0.4, 10, 0x3d9970, 0, 0.2, 0); // launch pad
  cyl(g, 0.08, 0.1, 5, 0x8a8f99, 5, 2.5, 3, { seg: 6 });
  const sock = new T.Mesh(new T.ConeGeometry(0.5, 2.4, 8), mat(0xff7a1a, { rough: 0.8 }));
  sock.position.set(5, 5, 3);
  sock.rotation.z = Math.PI / 2 - 0.35;
  g.add(sock);
  ANIM.socks.push({ mesh: sock });
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'PARAGLIDING LAUNCH', spot.x + 8, spot.y, spot.z + 8, 0.5, { w: 9 });
}
function buildClimb(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  const sink = (spot.slope || 0) + 2;
  box(g, 16, 14 + sink, 3, 0x7a7f87, 0, 7 - sink / 2, 0); // cliff face panel, skirt down the slope (C1), top at +14
  box(g, 12, 10, 0.4, 0x9aa0a8, 0, 5, 1.7); // climbing wall
  const holdCols = [0xd21f2b, 0x2456e6, 0xe8c84a, 0x2e7d32];
  const rng = mulberry32(99);
  for (let i = 0; i < 24; i++) {
    sph(g, 0.22, holdCols[i % 4], -5 + rng() * 10, 1 + rng() * 8.5, 2, { ws: 6, hs: 5 });
  }
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'ROCK CLIMBING', spot.x + 10, spot.y, spot.z + 8, 0.5, { w: 8 });
}

// ------------------------------------------------------------------ countryside / forest / coast
const VILLAGE_HOUSES = [
  [-700, 868], [-500, 868], [-700, 932], [-730, 935],
  [-568, 820], [-568, 780], [-632, 820], [-632, 860],
];
function buildVillage(group, W, rng) {
  const wallCols = [0xe8dcc8, 0xd9c9a8, 0xf2efe8, 0xc8ccd2, 0xe8d5b5, 0xd8dce2, 0xe8dcc8, 0xd9c9a8];
  const roofCols = [0x8c2f2f, 0x5a3d24, 0x8c2f2f, 0x3a4a5a, 0x5a3d24, 0x8c2f2f, 0x3a4a5a, 0x5a3d24];
  let minRoad = Infinity;
  VILLAGE_HOUSES.forEach(([hx, hz], i) => {
    const gy = groundY(W, hx, hz, 7).y;
    house(group, hx, gy, hz, 9 + rng() * 2, 8 + rng() * 2, 3.6 + rng() * 0.8, wallCols[i], roofCols[i], rng() * Math.PI, rng);
    // explicit distance to the village street polylines (nearestGlobal
    // under-samples these streets, so it cannot be trusted here)
    for (const pts of VILLAGE_LINES) minRoad = Math.min(minRoad, distToPolyline(hx, hz, pts));
    minRoad = Math.min(minRoad, roadCentreDist(W, hx, hz));
  });
  // Village r is the true extent: houses reach 137 m from the centre (C4)
  record('Village', -600, 900, 145, { y: +W.terrainHeight(-600, 900).toFixed(1), roadCentre: +minRoad.toFixed(1), tier: -1, moved: 0, note: '8 houses beside Village Main/Cross streets' });
}
function buildGhostTown(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  // Derelict main street: a dirt strip with ruined houses along it.
  box(group, 70, 1.4, 8, 0x9c8a6a, spot.x, spot.y + 0.7, spot.z, 0.12);
  for (let i = 0; i < 7; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const hx = spot.x - 30 + i * 10 + (rng() - 0.5) * 4;
    const hz = spot.z + side * 12 + (rng() - 0.5) * 3;
    const gy = groundY(W, hx, hz, 7).y;
    ruinedHouse(group, hx, gy, hz, 9 + rng() * 3, 8 + rng() * 2, rng);
    if (rng() < 0.7) box(group, 5, 0.15, 5, 0x4a7a3d, hx + (rng() - 0.5) * 6, gy + 0.1, hz + (rng() - 0.5) * 6, rng()); // overgrowth
  }
  makeSign(group, 'GHOST TOWN', spot.x - 34, spot.y, spot.z + 8, 0.4, { bg: '#3a3f47', fg: '#c9c2b4', w: 7 });
}
function buildMarket(group, W, spot, rng, stalls) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const cols = [0xd23c2e, 0x2456e6, 0xe8c84a, 0x2e7d32];
  for (let i = 0; i < stalls; i++) {
    stall(group, spot.x - 6 + (i % 2) * 12, spot.y, spot.z + Math.floor(i / 2) * 9 - 4, (rng() - 0.5) * 0.4, cols[i % 4]);
  }
  makeSign(group, 'ROADSIDE MARKET', spot.x, spot.y, spot.z + 12, 0, { w: 8 });
}
function buildMansion(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  box(g, 90, 0.3, 70, 0x4a7a3d, 0, 0.15, 0); // grounds
  box(g, 6, 0.2, 34, 0x8f959d, 0, 0.3, 22); // driveway
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  block(group, spot.x, spot.y, spot.z, 34, 12, 22, 0xf2efe8, 0, { windows: true, winBg: '#f2efe8', winCols: 6, winRows: 3 });
  block(group, spot.x - 24, spot.y, spot.z, 16, 8, 16, 0xe8e2d4, 0);
  block(group, spot.x + 24, spot.y, spot.z, 16, 8, 16, 0xe8e2d4, 0);
  for (let i = -1; i <= 1; i++) cyl(group, 0.5, 0.6, 11, 0xf4f1e8, spot.x + i * 8, spot.y + 0.6 + 5.5, spot.z + 11.6, { seg: 8 });
  // gates + front fence
  for (const s of [-1, 1]) {
    box(group, 1.4, 3.6, 1.4, 0x3a3f47, spot.x + s * 5, spot.y + 1.8, spot.z + 38);
    box(group, 30, 0.18, 0.18, 0x3a3f47, spot.x + s * 20, spot.y + 2.2, spot.z + 38);
  }
  for (let i = 0; i < 4; i++) pine(group, spot.x - 36 + i * 24, spot.y, spot.z - 26, 1.3);
  makeSign(group, 'MANSION', spot.x, spot.y, spot.z + 42, 0, { w: 6 });
}
function buildCampground(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const cols = [0xd26a1a, 0x2e7d32, 0x2456e6, 0xc8102e];
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + 0.3;
    tent(group, spot.x + Math.cos(a) * 12, spot.y, spot.z + Math.sin(a) * 10, rng() * Math.PI, cols[i]);
  }
  fireRing(group, spot.x - 6, spot.y, spot.z - 4, 0.4);
  fireRing(group, spot.x + 8, spot.y, spot.z + 6, 1.8);
  makeSign(group, 'CAMPING GROUND', spot.x, spot.y, spot.z + 18, 0, { bg: '#2e7d32', fg: '#ffffff', w: 8 });
}
function buildLakeShelter(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  for (const [px, pz] of [[-2.4, -1.8], [2.4, -1.8], [-2.4, 1.8], [2.4, 1.8]]) cyl(g, 0.12, 0.12, 2.6, 0x6b4a2f, px, 1.3, pz, { seg: 6 });
  box(g, 6.4, 0.18, 5, 0x8a5a3a, 0, 2.9, 0, 0, { rx: 0.18 });
  box(g, 5, 0.5, 1, 0x8a5a3a, 0, 1.1, 0); // bench
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'HIDDEN LAKE', spot.x + 6, spot.y, spot.z + 5, 0.5, { w: 7 });
}
function buildLighthouse(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const g = new T.Group();
  cyl(g, 4.5, 5, 2, 0x8d8d8d, 0, 1, 0, { seg: 14 }); // base
  const bands = [0xc8102e, 0xf4f6f8, 0xc8102e, 0xf4f6f8, 0xc8102e];
  for (let i = 0; i < 5; i++) cyl(g, 2.6 - i * 0.14, 2.75 - i * 0.14, 5, bands[i], 0, 2 + 2.5 + i * 5, 0, { seg: 14 });
  cyl(g, 2.1, 2.1, 1.2, 0x2a2d33, 0, 27.6, 0, { seg: 12 }); // gallery
  cyl(g, 1.5, 1.7, 2.6, 0x7fb3d5, 0, 29.5, 0, { seg: 10, opacity: 0.65 }); // light room glass
  sph(g, 0.7, 0xfff6c9, 0, 29.5, 0, { emissive: 0xffe9a8, ei: 2 }); // lamp (no beam: not required)
  const cap = new T.Mesh(new T.ConeGeometry(2, 1.6, 10), mat(0x2a2d33, { rough: 0.7 }));
  cap.position.y = 31.6;
  g.add(cap);
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  makeSign(group, 'LIGHTHOUSE POINT', spot.x + 10, spot.y, spot.z + 8, 0.5, { w: 9 });
}
function buildResort(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 40, 14, 20, 0xf4f6f8, 0, { windows: true, winBg: '#f4f6f8', winCols: 8, winRows: 4, winFg: '#3a6ea5' });
  cyl(group, 9.5, 9.5, 1.6, 0xd8c9a8, spot.x - 24, spot.y + 0.8, spot.z + 14, { seg: 20 }); // pool 1 deck
  cyl(group, 8, 8, 0.4, 0x2f7fc4, spot.x - 24, spot.y + 1.7, spot.z + 14, { seg: 20 }); // pool 1
  cyl(group, 7.5, 7.5, 1.6, 0xd8c9a8, spot.x + 24, spot.y + 0.8, spot.z + 16, { seg: 18 }); // pool 2 deck
  cyl(group, 6, 6, 0.4, 0x2f7fc4, spot.x + 24, spot.y + 1.7, spot.z + 16, { seg: 18 }); // pool 2
  for (let i = 0; i < 6; i++) palm(group, spot.x - 30 + i * 12, spot.y, spot.z + 24, (rng() - 0.5) * 0.2);
  makeSign(group, 'AZURE SHORE RESORT', spot.x, spot.y, spot.z + 28, 0, { bg: '#1d7fc4', fg: '#ffffff', w: 10 });
}

// ------------------------------------------------------------------ adventure zone
function buildOffroadArena(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const lift = spot.slope || 0;
  cyl(group, 57, 57, lift + 0.4, 0x9c7a4a, spot.x, spot.y + lift / 2, spot.z, { seg: 36 }); // dirt bowl slab
  const g = new T.Group();
  // ring of dirt mounds (visual bowl edge)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    const mound = new T.Mesh(new T.ConeGeometry(6 + rng() * 3, 2.2 + rng() * 1.4, 9), mat(0x8a6a3e, { rough: 1 }));
    mound.position.set(Math.cos(a) * 52, 1.2, Math.sin(a) * 52);
    g.add(mound);
  }
  // low jump wedges (<1 m tall: the car drives over terrain, not meshes, so
  // these are visual markers only — see the report)
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    box(g, 8, 0.8, 4, 0x7a5c34, Math.cos(a) * 26, 0.9, Math.sin(a) * 26, -a, { rx: 0.12 });
  }
  // tyre stacks marking the course
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + 0.2;
    for (let s = 0; s < 3; s++) {
      const tyre = new T.Mesh(new T.TorusGeometry(0.55, 0.22, 6, 12), mat(0x1a1c20, { rough: 0.95 }));
      tyre.rotation.x = Math.PI / 2;
      tyre.position.set(Math.cos(a) * 34, 0.9 + s * 0.45, Math.sin(a) * 34);
      g.add(tyre);
    }
  }
  g.position.set(spot.x, spot.y + lift, spot.z);
  group.add(g);
  makeSign(group, 'OFF-ROAD ARENA', spot.x, spot.y + lift, spot.z + 60, 0, { bg: '#8a5a3a', fg: '#ffffff', w: 9 });
}
function buildAbandonedPark(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  fence(group, spot.x, spot.y, spot.z, 110, 90, 2, 0x6b6257, 'e');
  box(group, 100, 0.25, 80, 0x7d7468, spot.x, spot.y + 0.12, spot.z); // overgrown ground
  for (let i = 0; i < 8; i++) box(group, 6, 0.15, 6, 0x4a7a3d, spot.x - 40 + rng() * 80, spot.y + 0.3, spot.z - 30 + rng() * 60, rng()); // weed patches
  // broken ferris wheel: tilted, missing most cabins, and NOT animated
  // (it is derelict; the working wheel in the amusement park rotates)
  const wheel = ferrisWheel(group, spot.x - 24, spot.y, spot.z - 14, 0.4, { r: 22, hubH: 26 });
  const wi = ANIM.wheels.indexOf(wheel.userData.animEntry);
  if (wi >= 0) ANIM.wheels.splice(wi, 1);   // remove exactly this wheel's entry (C29)
  wheel.rotation.z = 0.3;
  wheel.rotation.x = 0.08;
  // empty ride frames
  for (const [fx, fz] of [[26, -18], [30, 20]]) {
    box(group, 10, 0.6, 10, 0x6b6257, spot.x + fx, spot.y + 4, spot.z + fz);
    for (const [lx, lz] of [[-4, -4], [4, -4], [-4, 4], [4, 4]]) cyl(group, 0.2, 0.2, 4, 0x6b6257, spot.x + fx + lx, spot.y + 2, spot.z + fz + lz, { seg: 6 });
  }
  // derelict stalls: frames only, no canopy
  for (let i = 0; i < 3; i++) {
    const sx = spot.x - 30 + i * 14;
    for (const [px, pz] of [[-1.5, -1.5], [1.5, -1.5], [-1.5, 1.5], [1.5, 1.5]]) cyl(group, 0.07, 0.07, 2.2, 0x6b6257, sx + px, spot.y + 1.1, spot.z + 28 + pz, { seg: 6 });
  }
  makeSign(group, 'ABANDONED PARK', spot.x + 48, spot.y, spot.z, Math.PI / 2, { bg: '#3a3f47', fg: '#c9c2b4', w: 9 });
}
function buildAbandonedFactory(group, W, spot, derelict) {
  if (!spot) return;   // failed placement builds nothing (C5)
  const c = derelict ? 0x6e5a44 : 0x8a7a66;
  block(group, spot.x, spot.y, spot.z, 44, 11, 26, c, 0.2, { roofColor: 0x4a3a28 });
  // broken windows: dark inset planes
  for (let i = 0; i < 5; i++) box(group, 3, 2.4, 0.2, 0x1a1c20, spot.x - 16 + i * 8, spot.y + 0.6 + 6, spot.z + 13.2, 0.2);
  fence(group, spot.x, spot.y, spot.z, 70, 50, 2, 0x6b6257, 's');
  box(group, 5, 0.15, 5, 0x4a7a3d, spot.x + 18, spot.y + 0.3, spot.z + 12, 0.3); // weeds
  makeSign(group, 'ABANDONED FACTORY', spot.x, spot.y, spot.z + 30, 0, { bg: '#3a3f47', fg: '#c9c2b4', w: 9 });
}
function buildAbandonedStation(group, W, spot, rng) {
  if (!spot) return;   // failed placement builds nothing (C5)
  block(group, spot.x, spot.y, spot.z, 26, 7, 14, 0x8d8578, 0, { roofColor: 0x4a3a28 });
  const roof = box(group, 27, 0.4, 15, 0x4a3a28, spot.x, spot.y + 0.6 + 7.4, spot.z, 0, { rz: 0.08 }); // sagging roof
  for (let i = 0; i < 4; i++) box(group, 2.4, 2, 0.2, 0x1a1c20, spot.x - 9 + i * 6, spot.y + 0.6 + 3.5, spot.z + 7.2); // broken windows
  box(group, 30, 0.8, 4, 0x9aa0a8, spot.x, spot.y + 0.4, spot.z + 12); // platform
  for (let i = 0; i < 5; i++) box(group, 4, 0.15, 4, 0x4a7a3d, spot.x - 12 + i * 6, spot.y + 0.85, spot.z + 12, rng()); // overgrown platform
  makeSign(group, 'OLD RAILWAY STATION', spot.x, spot.y, spot.z + 20, 0, { bg: '#3a3f47', fg: '#c9c2b4', w: 10 });
}
function buildMilitaryOutpost(group, W, spot) {
  if (!spot) return;   // failed placement builds nothing (C5)
  fence(group, spot.x, spot.y, spot.z, 44, 34, 2.4, 0x6b6257, 's');
  const g = new T.Group();
  box(g, 10, 4, 8, 0x8d8d8d, 0, 2, 0); // bunker
  box(g, 3, 2.6, 0.4, 0x2a2d33, 0, 1.3, 4.1); // door
  box(g, 12, 0.8, 10, 0x7a7f87, 0, 4.4, 0); // buried roof
  g.position.set(spot.x, spot.y, spot.z);
  group.add(g);
  const t = new T.Group(); // watch post
  for (const [lx, lz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]]) cyl(t, 0.13, 0.17, 7, 0x4a3a28, lx, 3.5, lz, { seg: 6 });
  box(t, 3.6, 2.2, 3.6, 0x6b6257, 0, 8.1, 0);
  t.position.set(spot.x + 14, spot.y, spot.z - 8);
  group.add(t);
  makeSign(group, 'FORGOTTEN OUTPOST', spot.x, spot.y, spot.z + 20, 0, { bg: '#3a3f47', fg: '#ffb020', w: 9 });
  marker(group, spot.x + 10, spot.y, spot.z + 16);
}

// ------------------------------------------------------------------ assembly
let _prevPlacesGroup = null;
export function buildPlaces(scene, W, THREE) {
  T = THREE; Wref = W;
  if (_prevPlacesGroup) {
    if (_prevPlacesGroup.parent) _prevPlacesGroup.parent.remove(_prevPlacesGroup);
    const seen = new Set();
    _prevPlacesGroup.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();   // instanceMatrix GPU buffer (W3-12)
      if (o.geometry && !seen.has(o.geometry)) { seen.add(o.geometry); o.geometry.dispose(); }
      const mats = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
      for (const m of mats) if (!seen.has(m)) { seen.add(m); if (m.map) m.map.dispose(); m.dispose(); }
    });
  }
  ANIM.wheels.length = 0; ANIM.carousels.length = 0; ANIM.drops.length = 0;
  ANIM.blink.length = 0; ANIM.fires.length = 0; ANIM.socks.length = 0;
  PLACED.length = 0; PLACES_FOOTPRINTS.length = 0;
  MATS.clear(); GEOS.clear(); TEX_CACHE.clear(); SIGN_MATS.clear();
  const rng = mulberry32(20261210);
  const group = new T.Group();
  group.name = 'places';

  // --- city: plazas first (the only open squares inside the dense core)
  const plazas = W.plazas || [];
  if (plazas[0]) { const s = { x: plazas[0].x, y: W.terrainHeight(plazas[0].x, plazas[0].z), z: plazas[0].z }; record('City Hall', s.x, s.z, 29, { y: +s.y.toFixed(1), roadCentre: +roadCentreDist(W, s.x, s.z).toFixed(1), tier: -1, moved: 0 }); buildCityHall(group, W, s); }
  if (plazas[1]) { const s = { x: plazas[1].x, y: W.terrainHeight(plazas[1].x, plazas[1].z), z: plazas[1].z }; record('Museum', s.x, s.z, 25, { y: +s.y.toFixed(1), roadCentre: +roadCentreDist(W, s.x, s.z).toFixed(1), tier: -1, moved: 0 }); buildMuseum(group, W, s); }
  if (plazas[2]) { const s = { x: plazas[2].x, y: W.terrainHeight(plazas[2].x, plazas[2].z), z: plazas[2].z }; record('Church', s.x, s.z, 20, { y: +s.y.toFixed(1), roadCentre: +roadCentreDist(W, s.x, s.z).toFixed(1), tier: -1, moved: 0 }); buildChurch(group, W, s); }

  // --- city: fixed west/south apron landmarks (verified clear by probe)
  buildStadium(group, W, place(W, 'Stadium', 1200, 1700, { fixed: true, half: 75, r: 143, rect: [220, 180] }), rng);
  buildAmusementPark(group, W, place(W, 'Amusement Park', 1290, 1450, { fixed: true, half: 60, r: 92, rect: [140, 120] }), rng);   // slab disjoint from the stadium's
  buildFootball(group, W, place(W, 'Football Ground', 1400, 2200, { fixed: true, half: 55, r: 70, rect: [116, 78] }));
  buildBasketball(group, W, place(W, 'Basketball Court', 1420, 1950, { fixed: true, half: 16, r: 22, rect: [36, 23] }));

  // --- city: finder-placed landmarks (planned spots sit on streets/buildings)
  buildUniversity(group, W, place(W, 'University', 2100, 1450, { half: 36, r: 44, searchR: 450 }));
  buildMall(group, W, place(W, 'Shopping Mall', 1950, 1550, { half: 36, r: 52, searchR: 450 }), rng);
  buildHospital(group, W, place(W, 'Hospital', 1650, 1900, { half: 22, r: 27, searchR: 450 }));
  buildPrison(group, W, place(W, 'Prison', 2400, 1500, { half: 36, r: 48, searchR: 450 }));
  buildCemetery(group, W, place(W, 'Cemetery', 2300, 2100, { half: 26, r: 32, searchR: 450, rect: [50, 40] }), rng);
  buildBusTerminal(group, W, place(W, 'Bus Terminal', 1750, 2100, { half: 26, searchR: 450 }));
  buildPolice(group, W, place(W, 'Police Station', 1700, 1500, { half: 16, searchR: 450 }), rng);
  buildFire(group, W, place(W, 'Fire Station', 2150, 1900, { half: 16, searchR: 450 }));
  buildSchool(group, W, place(W, 'School', 1800, 2000, { half: 22, r: 33, searchR: 450 }));
  buildSupermarket(group, W, place(W, 'Supermarket 1', 1750, 1700, { half: 18, searchR: 450 }), 'SUPERMARKET');
  buildSupermarket(group, W, place(W, 'Supermarket 2', 2050, 1850, { half: 18, searchR: 450 }), 'SUPERMARKET');
  buildHotel(group, W, place(W, 'Hotel 1', 1900, 1400, { half: 18, searchR: 450 }), 35, 'HOTEL');
  buildHotel(group, W, place(W, 'Hotel 2', 2200, 1700, { half: 18, searchR: 450 }), 32, 'HOTEL');
  buildDealership(group, W, place(W, 'Car Dealership 1', 1600, 1600, { half: 20, searchR: 450 }), rng);
  buildDealership(group, W, place(W, 'Car Dealership 2', 2250, 2000, { half: 20, searchR: 450 }), rng);
  buildCinema(group, W, place(W, 'Cinema', 2000, 1600, { half: 18, searchR: 450 }));
  buildNightclub(group, W, place(W, 'Nightclub', 1850, 1850, { half: 16, searchR: 450 }));
  // government offices: plain office block + sign
  {
    const s = place(W, 'Government Offices', 2000, 1750, { half: 22, searchR: 450, r: 24 });
    if (s) {
    block(group, s.x, s.y, s.z, 34, 20, 22, 0xcfd6dd, 0, { windows: true, winBg: '#cfd6dd', winCols: 7, winRows: 6 });
    makeSign(group, 'GOVERNMENT OFFICES', s.x, s.y, s.z + 15, 0, { bg: '#1d3f66', fg: '#ffffff', w: 9 });
    }
  }
  buildRestaurantSigns(group, W);

  // --- industrial
  buildPowerStation(group, W, place(W, 'Power Station', 2100, 1000, { fixed: true, half: 45, r: 75, rect: [116, 96] }));
  buildResearchLab(group, W, place(W, 'Research Lab', 1830, 970, { fixed: true, half: 35, r: 54, rect: [86, 66] }));   // moved off the quarry road / North Gate Rd (C2)
  buildAutoFactory(group, W, place(W, 'Automobile Factory', 2000, 800, { half: 36, r: 76, searchR: 320, maxSlope: 6, rect: [126, 86] }), rng);
  buildLogistics(group, W, place(W, 'Logistics Center', 1750, 750, { half: 42, r: 83, searchR: 320, maxSlope: 6, rect: [136, 96] }), rng);
  buildWarehouseRow(group, W, place(W, 'Warehouse Row', 1900, 700, { half: 34, r: 65, searchR: 320, maxSlope: 8, rect: [124, 22] }));   // row is 124x22: half is the depth half, r=65 protects the ends; half=62 square could never clear roads
  buildWaterTreatment(group, W, place(W, 'Water Treatment Plant', -700, 1300, { fixed: true, half: 40, r: 61, rect: [96, 76] }));
  buildNuclear(group, W, place(W, 'Nuclear Plant (fictional)', 2550, 1350, { fixed: true, half: 55, r: 86, rect: [136, 106] }));   // slab disjoint from the prison's

  // --- mountains
  buildObservatory(group, W, place(W, 'Frostpeak Observatory', PEAKS[0].x, PEAKS[0].z, { half: 14, r: 18, searchR: 25, maxSlope: 12, score: 'high', centreBase: true }));
  buildCommsTower(group, W, place(W, 'Communications Tower', 700, -1900, { fixed: true, half: 12, r: 22 }));
  buildRadioTower(group, W, place(W, 'Radio Tower 1', 1200, -2100, { half: 8, r: 17, searchR: 40, maxSlope: 5 }), 70, 'RADIO TOWER', 0.3);
  buildRadioTower(group, W, place(W, 'Radio Tower 2', -800, -2600, { fixed: true, half: 8, r: 17 }), 60, 'RADIO TOWER', 0.9);
  buildTvTower(group, W, place(W, 'TV Broadcasting Tower', -200, -1500, { half: 8, r: 20, searchR: 40, maxSlope: 5 }));
  buildFireLookout(group, W, place(W, 'Fire Lookout', -1200, -800, { fixed: true, half: 8, r: 12 }));
  buildWatchtower(group, W, place(W, 'Watchtower 1', 1000, -2200, { half: 8, r: 13, searchR: 70, maxSlope: 8 }), false);
  buildWatchtower(group, W, place(W, 'Old Watchtower (ruin)', -600, -1600, { fixed: true, half: 8, r: 12 }), true);
  buildCamp(group, W, place(W, 'Mountain Camp 1', 800, -2100, { fixed: true, half: 14, r: 18 }), rng, 3);
  buildCamp(group, W, place(W, 'Mountain Camp 2', -300, -2000, { fixed: true, half: 14, r: 18 }), rng, 2);
  buildMine(group, W, place(W, 'Mining Complex', -600, -2200, { fixed: true, half: 30, r: 50 }), rng);
  buildCave(group, W, place(W, 'Cave 1 (Frostpeak)', 900, -2400, { half: 12, r: 18, searchR: 170, maxSlope: 6, centreBase: true, score: 'high' }), true);
  buildCave(group, W, place(W, 'Cave 2 (North Ridge)', 650, -1850, { half: 12, r: 18, searchR: 170, maxSlope: 6, centreBase: true, score: 'high' }), false);
  buildBunker(group, W, place(W, 'Bunker Entrance', -1000, -2400, { fixed: true, half: 20, r: 32 }));
  buildSecretFacility(group, W, place(W, 'Secret Facility', -2000, 800, { fixed: true, half: 42, r: 57 }));
  buildSecretVillage(group, W, place(W, 'Secret Mountain Village', -400, -2300, { fixed: true, half: 26, r: 32 }), rng);
  buildSecretGarage(group, W, place(W, 'Secret Garage 1', 1800, -1200, { fixed: true, half: 10, r: 14 }));
  buildSecretGarage(group, W, place(W, 'Secret Garage 2', -1800, 1950, { fixed: true, half: 10, r: 14 }));
  buildCastle(group, W, place(W, 'Castle Ruin', 1800, -1600, { fixed: true, half: 26, r: 32 }), rng);
  buildFort(group, W, place(W, 'Ruined Fort (Sunset Cape)', 2700, 700, { fixed: true, half: 26, r: 32 }));
  buildParaglide(group, W, place(W, 'Paragliding Launch', 900, -2450, { half: 10, r: 12, searchR: 120, maxSlope: 4, centreBase: true, score: 'high' }));
  buildClimb(group, W, place(W, 'Rock Climbing Area', 600, -2300, { half: 12, r: 18, searchR: 220, maxSlope: 4, centreBase: true }));

  // --- countryside
  buildVillage(group, W, rng);
  buildGhostTown(group, W, place(W, 'Ghost Town', -1470, 540, { fixed: true, half: 40, r: 48 }), rng);
  buildMarket(group, W, place(W, 'Roadside Market (bypass)', 1470, 780, { fixed: true, half: 14, r: 18 }), rng, 4);
  buildMarket(group, W, place(W, 'Roadside Market (village)', -560, 860, { fixed: true, half: 14, r: 18, allowOverlap: true }), rng, 3);   // inside the village footprint by design
  buildMansion(group, W, place(W, 'Luxury Mansion', 2200, 1300, { half: 32, r: 57, searchR: 450 }), rng);

  // --- forest
  buildCampground(group, W, place(W, 'Camping Ground', -1800, -800, { half: 26, searchR: 80, maxSlope: 8 }), rng);
  buildLakeShelter(group, W, place(W, 'Hidden Lake Shelter', -2280, -1720, { fixed: true, half: 10, r: 14 }));

  // --- coast
  buildLighthouse(group, W, place(W, 'Lighthouse', -2200, 2420, { fixed: true, half: 12, r: 16 }));
  buildResort(group, W, place(W, 'Hotel Resort', 600, 2400, { fixed: true, half: 40, r: 46 }), rng);

  // --- adventure zone
  buildOffroadArena(group, W, place(W, 'Off-Road Arena', 2200, -800, { half: 56, r: 65, searchR: 150, maxSlope: 4 }), rng);
  buildAbandonedPark(group, W, place(W, 'Abandoned Amusement Park', 2400, -400, { fixed: true, half: 52, r: 71 }), rng);
  buildAbandonedFactory(group, W, place(W, 'Abandoned Factory 1', 2100, 600, { half: 26, r: 43, searchR: 120, maxSlope: 6 }), true);
  buildAbandonedFactory(group, W, place(W, 'Abandoned Factory 2', 2300, 1000, { fixed: true, half: 26, r: 43 }), true);
  buildAbandonedStation(group, W, place(W, 'Abandoned Railway Station', -1800, 1000, { fixed: true, half: 22, r: 28 }), rng);
  buildMilitaryOutpost(group, W, place(W, 'Forgotten Military Outpost', 2600, -1500, { fixed: true, half: 22, r: 28 }));

  // Distance-cull the static landmark meshes (1,638 meshes island-wide was
  // the countryside draw-call problem): animated subtrees stay live, and
  // footprints/colliders/markers are data, unaffected by mesh visibility.
  const animated = new Set();
  for (const w of ANIM.wheels) { animated.add(w.group); for (const c of w.cabins) animated.add(c); }
  for (const r of ANIM.carousels) animated.add(r);
  for (const d of ANIM.drops) animated.add(d.car);
  for (const b of ANIM.blink) animated.add(b.mesh);
  for (const f of ANIM.fires) animated.add(f.mesh);
  for (const sk of ANIM.socks) animated.add(sk.mesh);
  addDistanceCulling(group, T, { exclude: animated });

  _prevPlacesGroup = group;
  scene.add(group);
  return group;
}

export function updatePlaces(dt, t) {
  if (!Number.isFinite(dt) || !Number.isFinite(t)) return;
  dt = Math.max(-0.1, Math.min(0.1, dt));   // cap like transport (C29)
  const wrap = (a) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
  for (const w of ANIM.wheels) {
    w.group.rotation.z = wrap(w.group.rotation.z + dt * 0.07);
    for (const c of w.cabins) c.rotation.z = -w.group.rotation.z;
  }
  for (const r of ANIM.carousels) r.rotation.y = wrap(r.rotation.y + dt * 0.6);
  for (const d of ANIM.drops) {
    const p = ((t * 0.12 + d.phase) % 1 + 1) % 1;
    d.car.position.y = p < 0.75 ? d.baseY + (p / 0.75) * (d.top - d.baseY) : d.top - ((p - 0.75) / 0.25) * (d.top - d.baseY);
  }
  for (const b of ANIM.blink) b.mesh.visible = (((t + b.phase) % 1.6) + 1.6) % 1.6 < 0.9;
  for (const f of ANIM.fires) f.mesh.material.emissiveIntensity = 1.6 + Math.sin(t * 7 + f.phase * 9) * 0.5;
  for (const s of ANIM.socks) s.mesh.rotation.y = Math.sin(t * 0.5) * 0.4;
}

// ------------------------------------------------------------------ NOT BUILT (honest skips)
// - Hunting area / shooting range: no weapons in a racing game.
// - Walkable building interiors: no on-foot mode; interiors would be unseen.
// - Underground parking / metro station / underground passages / underground
//   city passage: the car follows a heightfield; a drivable underground space
//   cannot be built cleanly on it (the terrain mesh has no holes).
// - Multi-storey parking garages: same reason — a drivable stacked structure
//   needs real 3D collision/floors the heightfield car cannot use.
