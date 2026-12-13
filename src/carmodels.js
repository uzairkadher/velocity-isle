// Car models: rough procedural stand-ins for the twelve Mint GLB bodies
// (see glbcars.js), built from the primitives in carkit.js. Templates are
// built once per shape and cloned per car, with paint, brake lights and
// number plates swapped per car. Colour null = baked factory finish.
import * as THREE from 'three';
import { readSurface } from './surface.js';
import { Kit, detail, sharedMaterials, rect, quad, ellipse, roundRect, ellipsePts } from './carkit.js';
import { isGlbShape, glbReady, buildGlbCarMesh, isTrafficShape, trafficReady, buildTrafficCarMesh, attachExhausts, MINT_CARS, carAnchors } from './glbcars.js';
import { markShared } from './scenekit.js';  // AUD7-INFO-01: flag template assets shared

const MODELS = {};

/* ------------------------------------------------------------------ shared helpers */

/** Dark arch liner so you never see through an arch into the body. */
function liner(k, loft, z, r, x) {
  const a = loft.arches.find(a => Math.abs(a.z - z) < 0.01);
  if (!a) return;
  const x1 = loft.params(z).w + 0.01;
  const g = new THREE.CylinderGeometry(a.R - 0.01, a.R - 0.01, x1 - a.xIn, 20, 1, true, -0.25, Math.PI + 0.5);
  g.rotateZ(Math.PI / 2);
  const m = k.mesh(g, k.M.liner);
  m.position.set(Math.sign(x) * (a.xIn + x1) / 2, a.y, z);
  m.castShadow = false;
}

/** Four wheels plus arch liners. */
function wheelSet(k, body, o) {
  const list = [
    [o.fx, o.fz, o.fr, o.fw, true, o.rimF ?? o.rim], [-o.fx, o.fz, o.fr, o.fw, true, o.rimF ?? o.rim],
    [o.rx, o.rz, o.rr, o.rw, false, o.rimR ?? o.rim], [-o.rx, o.rz, o.rr, o.rw, false, o.rimR ?? o.rim],
  ];
  for (const [x, z, r, w, front, rim] of list) {
    k.wheel({ x, z, r, w, rim, front, style: o.style, rimMat: o.rimMat, caliper: o.caliper, band: o.band, accentMat: o.accentMat, nutMat: o.nutMat });
    if (body) liner(k, body, z, r, x);
  }
}

/** Rolled lip following each wheel-arch edge (gives the opening real thickness). */
function archLips(k, loft, mat, rad = 0.016) {
  for (const a of loft.arches) for (const s of [-1, 1]) {
    const pts = [];
    const sill = loft.params(a.z + a.R).sill, sill2 = loft.params(a.z - a.R).sill;
    pts.push([s * (loft.sideX(a.z + a.R + 0.004, sill + 0.01) - rad * 0.6), sill + 0.01, a.z + a.R + 0.004]);
    for (let i = 0; i <= 28; i++) {
      const t = Math.PI * i / 28, z = a.z + a.R * Math.cos(t), y = a.y + a.R * Math.sin(t);
      pts.push([s * (loft.sideX(z, y) - rad * 0.6), y, z]);
    }
    pts.push([s * (loft.sideX(a.z - a.R - 0.004, sill2 + 0.01) - rad * 0.6), sill2 + 0.01, a.z - a.R - 0.004]);
    k.tube(pts, rad, mat, 32, false, 6);
  }
}

/** Thin shut line on the body side. */
const shut = (k, loft, z, y0, y1, tilt = 0) => k.side(loft, quad([z - 0.003, y0], [z + 0.003, y0], [z - 0.003 + tilt, y1], [z + 0.003 + tilt, y1]), k.M.trim, { off: 0.0035, nu: 1, nv: 6 });

/** Louvred panel on a top surface: grille base plus slats. */
function louvres(k, loft, z0, z1, x0, x1, n, o = {}) {
  k.top(loft, rect(z0, z1, x0, x1), k.M.grille, { off: 0.003, mirror: o.mirror });
  const d = (z1 - z0) / n;
  for (let i = 0; i < n; i++) k.top(loft, rect(z0 + i * d, z0 + i * d + d * 0.35, x0, x1), o.mat || k.M.paint, { off: 0.007, nu: 1, nv: 4, mirror: o.mirror });
}

const sym = (f) => { f(1); f(-1); };

/** Horizontal side band from z0 to z1, split so it never crosses a wheel opening. */
function band(k, loft, z0, z1, y0, y1, mat, o = {}) {
  const cuts = loft.arches.filter(a => y0 < a.y + a.R).map(a => [a.z - a.R - 0.01, a.z + a.R + 0.01]).sort((a, b) => a[0] - b[0]);
  let z = z0;
  for (const [c0, c1] of [...cuts, [z1, z1]]) {
    const e = Math.min(c0, z1);
    if (e - z > 0.02) k.side(loft, rect(z, e, y0, y1), mat, { nu: Math.max(2, Math.ceil((e - z) / 0.06)), nv: 2, ...o });
    z = Math.max(z, c1);
  }
}

/** Tube that follows the body surface along a (z, y) path; X(z, y) gives the surface x. */
function surfaceTube(k, pts, X, r, mat, side = 1, n = 80) {
  const c = new THREE.CatmullRomCurve3(pts.map(([z, y]) => new THREE.Vector3(0, y, z)), false, 'centripetal');
  const out = c.getPoints(n).map(p => [side * X(p.z, p.y), p.y, p.z]);
  k.tube(out, r, mat, n, false, 8);
}

/* ================================================================ fallback bodies
 * Rough parametric silhouettes of the twelve current classes (van, pickup,
 * rally hatch, muscle coupe, patrol sedan, dune buggy, roadster, limo,
 * monster truck, supercar, hypercar, formula car), sized from the same
 * measured dims/wheel data as the GLB bodies. These are only the stand-in
 * shown while a GLB streams in or if it fails to load, so they match the
 * class, stance and wheel positions, not the surface detail. */
const FALLBACK = {
  classic: { bodyW: 2.3, sill: 0.25, belt: 1.15, top: 2.15, boxy: 7, flatTop: true, glassBand: true },
  raiden: { bodyW: 2.05, sill: 0.45, belt: 1.05, top: 1.12, cab: [-0.1, 1.4, 0.92, 2.05], bed: true },
  muscle: { bodyW: 1.95, sill: 0.22, belt: 0.85, top: 0.95, cab: [-1.55, 0.75, 0.82, 1.68], spoiler: 1.55, lampPod: true },
  pony: { bodyW: 2.15, sill: 0.25, belt: 0.9, top: 1.0, cab: [-1.15, 0.6, 0.88, 1.48] },
  rally: { bodyW: 2.0, sill: 0.22, belt: 0.85, top: 0.95, cab: [-1.25, 0.85, 0.86, 1.68], lightBar: true, pushBar: true },
  groupb: { bodyW: 1.5, sill: 0.45, belt: 0.8, top: 0.9, open: true, cage: true, noArches: true },
  mamba: { bodyW: 1.65, sill: 0.22, belt: 0.75, top: 0.85, open: true },
  super: { bodyW: 1.55, sill: 0.2, belt: 0.75, top: 0.85, cab: [-2.05, 1.25, 0.72, 1.12] },
  kaze: { bodyW: 1.95, sill: 1.55, belt: 2.2, top: 2.35, cab: [-0.95, 0.95, 0.88, 3.15], stacks: true, noArches: true },
  v12: { bodyW: 2.5, sill: 0.18, belt: 0.75, top: 0.9, cab: [-1.05, 0.75, 0.85, 1.32], spoiler: 1.25 },
  centro: { bodyW: 2.0, sill: 0.18, belt: 0.7, top: 0.85, cab: [-0.95, 0.85, 0.78, 1.16] },
  formula: { bodyW: 0.85, sill: 0.12, belt: 0.45, top: 0.62, open: true, wings: true, noArches: true },
};

function fallbackCar(shape) {
  return (k) => {
    const M = k.M;
    const cfg = FALLBACK[shape];
    const dims = MINT_CARS[shape].dims, wh = MINT_CARS[shape].wheels;
    const L = dims.L, hw = cfg.bodyW / 2;
    k.style = 'arcade';
    const zf = [-0.5, -0.46, -0.25, 0, 0.25, 0.44, 0.5];
    const wf = [0.82, 0.97, 1, 1, 0.99, 0.94, 0.78];
    const tf = cfg.flatTop ? [1, 1, 1, 1, 1, 0.92, 0.55] : [0.75, 0.95, 1, 1, 0.95, 0.7, 0.35];
    const stations = zf.map((f, i) => [
      f * L, hw * wf[i], cfg.sill, cfg.belt,
      cfg.belt + (cfg.top - cfg.belt) * tf[i], cfg.boxy ?? 5,
    ]);
    const arches = cfg.noArches ? [] : [
      k.arch(wh.front.z, wh.front.r, wh.front.x, wh.front.w),
      k.arch(wh.rear.z, wh.rear.r, wh.rear.x, wh.rear.w),
    ];
    const body = k.loft(stations, { arches });
    k.skin(body, M.paint);
    if (!cfg.noArches) { liner(k, body, wh.front.z, wh.front.r, wh.front.x); liner(k, body, wh.rear.z, wh.rear.r, wh.rear.x); }
    wheelSet(k, cfg.noArches ? null : body, {
      fx: wh.front.x, fz: wh.front.z, fr: wh.front.r, fw: wh.front.w,
      rx: wh.rear.x, rz: wh.rear.z, rr: wh.rear.r, rw: wh.rear.w, style: 'arcade',
    });
    // glasshouse / open cockpit
    if (cfg.cab) {
      const [z0, z1, cw, ct] = cfg.cab;
      const cab = k.loft([
        [z0, cw * 0.8, cfg.belt - 0.05, cfg.belt + 0.12, cfg.belt + (ct - cfg.belt) * 0.55, 5],
        [z0 + (z1 - z0) * 0.25, cw, cfg.belt - 0.05, cfg.belt + 0.15, ct, 5],
        [z1 - (z1 - z0) * 0.25, cw, cfg.belt - 0.05, cfg.belt + 0.15, ct, 5],
        [z1, cw * 0.82, cfg.belt - 0.05, cfg.belt + 0.12, cfg.belt + (ct - cfg.belt) * 0.5, 5],
      ], { n: 24, kb: 16, ka: 3 });
      k.skin(cab, M.glass);
      k.box(cw * 1.7, 0.07, (z1 - z0) * 0.52, 0, ct + 0.01, (z0 + z1) / 2, M.paint);
      k.mirrorPod(cw + 0.08, cfg.belt + 0.32, z1 - 0.25);
    }
    if (cfg.glassBand) {   // van: windscreen + side glass high on the box
      k.box(cfg.bodyW * 0.82, 0.62, 0.05, 0, 1.72, L / 2 - 0.18, M.glass, -0.18);
      for (const s of [-1, 1]) k.box(0.04, 0.55, 1.5, s * (hw + 0.005), 1.72, L / 2 - 1.0, M.glass);
      k.mirrorPod(hw + 0.1, 1.55, L / 2 - 0.35);
    }
    if (cfg.open) {
      k.box(cfg.bodyW * 0.72, 0.1, L * 0.34, 0, cfg.belt + 0.02, -L * 0.05, M.interior);
      for (const s of [-1, 1]) k.box(0.42, 0.5, 0.14, s * cfg.bodyW * 0.2, cfg.belt + 0.28, -L * 0.14, M.leather, -0.25);
      if (!cfg.wings) k.box(cfg.bodyW * 0.78, 0.42, 0.04, 0, cfg.belt + 0.3, L * 0.16, M.glass, -0.45);
    }
    if (cfg.bed) {
      for (const s of [-1, 1]) k.box(0.08, 0.42, L * 0.36, s * (hw - 0.04), cfg.belt + 0.2, -L * 0.3, M.paint);
      k.box(cfg.bodyW * 0.94, 0.42, 0.08, 0, cfg.belt + 0.2, -L / 2 + 0.06, M.paint);
      k.box(cfg.bodyW * 0.86, 0.06, L * 0.34, 0, cfg.belt + 0.02, -L * 0.3, M.trim);
    }
    if (cfg.cage) {
      for (const s of [-1, 1]) {
        k.tube([[s * 0.62, 0.85, 0.75], [s * 0.62, 1.72, 0.15], [s * 0.62, 1.72, -0.85], [s * 0.62, 0.9, -1.55]], 0.045, M.trim, 24);
      }
      k.tube([[-0.62, 1.72, 0.15], [0, 1.78, 0.15], [0.62, 1.72, 0.15]], 0.045, M.trim, 12);
      k.box(1.05, 0.55, 0.7, 0, 0.95, -L / 2 + 0.42, M.gunmetal);   // exposed engine
    }
    if (cfg.lightBar) {
      k.box(1.25, 0.12, 0.34, 0, 1.78, -0.2, M.trim);
      k.box(0.55, 0.13, 0.3, -0.32, 1.79, -0.2, M.amber);
      k.box(0.55, 0.13, 0.3, 0.32, 1.79, -0.2, M.drl);
    }
    if (cfg.pushBar) {
      k.box(1.5, 0.14, 0.1, 0, 0.62, L / 2 + 0.1, M.trim);
      for (const s of [-1, 1]) k.box(0.1, 0.62, 0.1, s * 0.55, 0.55, L / 2 + 0.1, M.trim);
    }
    if (cfg.stacks) {
      for (const s of [-1, 1]) k.cyl(0.07, 0.07, 1.5, s * 0.92, 2.35, -1.15, M.chrome, 'y');
      k.box(0.5, 0.35, L * 0.62, 0, 1.25, 0, M.trim);   // chassis
      for (const axle of [wh.front, wh.rear]) k.cyl(0.09, 0.09, axle.x * 2, 0, axle.r, axle.z, M.gunmetal, 'x');
    }
    if (cfg.spoiler) {
      k.box(cfg.bodyW * 0.82, 0.07, 0.42, 0, cfg.spoiler, -L / 2 + 0.28, M.carbon, 0.12);
      for (const s of [-1, 1]) k.box(0.07, cfg.spoiler - cfg.belt, 0.3, s * cfg.bodyW * 0.3, (cfg.spoiler + cfg.belt) / 2, -L / 2 + 0.3, M.carbon);
    }
    if (cfg.lampPod) for (const s of [-0.45, -0.15, 0.15, 0.45]) k.cyl(0.09, 0.09, 0.08, s, 0.92, L / 2 - 0.05, M.lamp, 'z');
    if (cfg.wings) {
      k.box(1.95, 0.06, 0.55, 0, 0.16, L / 2 - 0.3, M.carbon);
      k.box(1.05, 0.06, 0.45, 0, 0.95, -L / 2 + 0.3, M.carbon, 0.25);
      for (const s of [-1, 1]) k.box(0.06, 0.62, 0.4, s * 0.5, 0.62, -L / 2 + 0.32, M.carbon);
      k.box(0.34, 0.5, 0.9, 0, 0.95, -0.55, M.paint);   // airbox / engine cover
      k.tube([[-0.34, 0.78, 0.45], [0, 1.02, 0.3], [0.34, 0.78, 0.45]], 0.04, M.trim, 16);   // halo
    }
    // lamps, grille, plate: every class reads front/rear at a glance
    const lampY = cfg.flatTop ? 0.95 : Math.min(cfg.belt + 0.05, dims.H * 0.62);
    k.box(cfg.bodyW * 0.55, 0.22, 0.06, 0, lampY - 0.28, L / 2 - 0.02, M.grille);
    for (const s of [-1, 1]) {
      k.box(cfg.bodyW * 0.24, 0.16, 0.06, s * hw * 0.68, lampY, L / 2 - 0.03, M.lamp);
      k.box(cfg.bodyW * 0.26, 0.14, 0.06, s * hw * 0.66, lampY, -L / 2 + 0.03, M.tail);
      k.glow(s * hw * 0.66, lampY, -L / 2 + 0.02, 0.5, 0.3, -1);
    }
    k.decal(0.52, 0.32, 0, Math.max(0.32, lampY - 0.42), -L / 2 - 0.01, M.plate, 'z', -1);
  };
}
for (const shape of Object.keys(FALLBACK)) MODELS[shape] = fallbackCar(shape);

/** Baked factory colours, for the procedural stand-in when no respray is chosen. */
export const FACTORY_COLORS = {
  classic: 0xf2f2f2, raiden: 0x2456c8, muscle: 0x7fb2e5, pony: 0x8a8f98,
  rally: 0xf4f4f4, groupb: 0xe8761a, mamba: 0x2e7d4f, super: 0x141416,
  kaze: 0x2456c8, v12: 0xa8d81a, centro: 0xf0f0f2, formula: 0x1a1a1e,
};
const paintOrFactory = (shape, color) => color ?? FACTORY_COLORS[shape] ?? 0xff6b1a;

/* ================================================================ instances */

const TEMPLATES = new Map();
const WARNED_SHAPES = new Set();
function template(shape, quality) {
  // Normalise before keying: unknown shapes share the classic template and
  // any quality other than 'low' is 'high', so bad data cannot mint (and
  // retain) a duplicate template per distinct bad string.
  const known = Object.prototype.hasOwnProperty.call(MODELS, shape);
  // String() so a Symbol shape warns instead of throwing in the fallback;
  // the cap bounds warnings as well as memory (past 32, stay silent).
  if (!known && WARNED_SHAPES.size < 32 && !WARNED_SHAPES.has(shape)) {
    WARNED_SHAPES.add(shape);
    console.warn(`[carmodels] unknown shape ${String(shape)}, using classic`);
  }
  shape = known ? shape : 'classic';
  quality = quality === 'low' ? 'low' : 'high';
  const key = shape + ':' + quality;
  if (!TEMPLATES.has(key)) {
    detail.f = quality === 'low' ? 0.6 : 1;
    try {
      const k = new Kit();
      MODELS[shape](k);
      // AUD7-INFO-01: the template's geometry/textures are shared by every
      // clone; flag them so disposeScene never frees them on teardown.
      TEMPLATES.set(key, markShared(k.finish()));
    } finally {
      // AUD4-LOW-05: a throwing model build must not leave the global detail
      // factor at 0.6 for every later model.
      detail.f = 1;
    }
  }
  return TEMPLATES.get(key);
}

function numberTexture(n, plate) {
  const c = document.createElement('canvas');
  c.width = 256; c.height = plate ? 160 : 256;
  const x = c.getContext('2d');
  x.textAlign = 'center'; x.textBaseline = 'middle';
  if (plate) {
    x.fillStyle = '#ffffff';
    x.fillRect(6, 6, 244, 148);
    x.lineWidth = 8; x.strokeStyle = '#111'; x.strokeRect(6, 6, 244, 148);
    x.fillStyle = '#111'; x.font = 'bold 112px Arial, sans-serif';
    x.fillText(String(n), 128, 86);
  } else {
    x.font = 'italic bold 180px Arial, sans-serif';
    x.lineWidth = 16; x.strokeStyle = '#111'; x.strokeText(String(n), 128, 136);
    x.fillStyle = '#fff'; x.fillText(String(n), 128, 136);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function instanceMaterials(color, style, roles = null) {
  const want = (r) => !roles || roles.has(r);
  const S = sharedMaterials();
  const c = new THREE.Color(color);
  const hsl = {}; c.getHSL(hsl, THREE.SRGBColorSpace);   // judge lightness as the eye sees it, not in linear space
  const light = hsl.l > 0.62 || (hsl.h > 0.1 && hsl.h < 0.2 && hsl.l > 0.45);
  const arcade = style === 'arcade';
  // Only clone (and, for plate/num, paint a canvas for) roles this template
  // actually uses; several shapes use neither plate nor num.
  const paint = want('paint') ? S.paint.clone() : null;
  if (paint) {
    paint.color.copy(c);
    // arcade: candy-gloss paint that keeps its colour (low metalness), lamps that glow
    if (arcade) { paint.metalness = 0.1; paint.roughness = 0.42; paint.clearcoat = 0.6; paint.clearcoatRoughness = 0.12; paint.envMapIntensity = 0.55; }
    else { paint.metalness = 0.45; paint.roughness = 0.3; paint.clearcoatRoughness = 0.06; }
  }
  const accent = want('accent') ? S.accent.clone() : null;
  if (accent) { accent.color.set(light ? 0x15171c : 0xf3f3f1); accent.metalness = arcade ? 0.05 : 0.2; }
  const accent2 = want('accent2') ? S.accent2.clone() : null;
  if (accent2) { accent2.color.copy(c).offsetHSL(0, 0, light ? -0.3 : -0.18); accent2.metalness = arcade ? 0.1 : 0.4; }
  const tail = want('tail') ? S.tail.clone() : null;
  if (tail) {
    tail.userData.idle = 0.8; tail.userData.brake = 3.5;
    // arcade lamps skip tone mapping so they stay a deep, saturated red instead of washing out to orange
    if (arcade) { tail.color.set(0x5a0000); tail.emissive.set(0xff1808); tail.toneMapped = false; tail.userData.idle = 0.85; tail.userData.brake = 1.6; tail.emissiveIntensity = 0.85; }
  }
  const glow = want('glow') ? S.glow.clone() : null;
  if (glow) { glow.userData.idle = 0.55; glow.userData.brake = 1.0; glow.opacity = 0.55; }
  const n = (Math.imul(c.getHex() >>> 0, 2654435761) >>> 0) % 98 + 2;   // parsed colour: string colours get distinct numbers too
  const plate = want('plate') ? S.plate.clone() : null; if (plate) plate.map = numberTexture(n, true);
  const num = want('num') ? S.num.clone() : null; if (num) num.map = numberTexture(n, false);
  // AUD8-INFO-01: these are per-car clones of the shared template materials,
  // and Material.clone() copies userData — but they are scene-owned, so they
  // must NOT inherit the template's shared flag (disposeScene skips shared
  // materials, and race.js never calls disposeCarMesh for race cars).
  const out = {};
  for (const [r, mm] of Object.entries({ paint, accent, accent2, tail, glow, plate, num })) if (mm) { mm.userData.shared = false; out[r] = mm; }
  return out;
}

/* ------------------------------------------------------------------ distant cars */

const LITE = new Map();
/**
 * One merged geometry per shape for cars seen from a distance: every part of the low-detail
 * model (wheels included, standing still) in a single mesh, each vertex carrying its part's
 * colour, and a role (1 paint, 2 accent, 3 darker paint) so the paint stays per car.
 */
function liteGeometry(shape) {
  if (!Object.prototype.hasOwnProperty.call(MODELS, shape)) shape = 'classic';   // template() warns
  if (LITE.has(shape)) return LITE.get(shape);
  const root = template(shape, 'low');
  root.updateMatrixWorld(true);
  const inv = root.matrixWorld.clone().invert();
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    // An invisible part must stay invisible in the far car / shadow proxy.
    for (let n = o; n && n !== root.parent; n = n.parent) if (n.visible === false) return;
    const g = o.geometry, P = g.attributes.position;
    if (!P) return;
    const cnt = g.index ? g.index.count : P.count;
    const dr = g.drawRange || { start: 0, count: Infinity };
    const drStart = Math.max(0, dr.start || 0);
    const drEnd = Math.min(cnt, drStart + (Number.isFinite(dr.count) ? dr.count : cnt));
    // Material arrays draw per group; a single material draws the whole
    // drawRange. Honour both so a sub-range part is not merged whole.
    const spans = Array.isArray(o.material)
      ? (g.groups || []).map((gr) => ({ mat: o.material[gr.materialIndex], start: gr.start, end: gr.start + gr.count }))
      : [{ mat: o.material, start: 0, end: cnt }];
    for (const span of spans) {
      const mat = span.mat;
      if (!mat) continue;
      const role = mat.userData?.role;
      if (role === 'glow' || role === 'num' || mat.transparent && mat.opacity < 0.5) continue;
      const start = Math.max(drStart, span.start || 0);
      const end = start + Math.floor((Math.min(drEnd, span.end) - start) / 3) * 3;   // whole triangles only
      if (end <= start) continue;
      const col = new THREE.Color(mat.color || 0xffffff);
      if (mat.emissive && mat.emissiveIntensity > 0.5) col.copy(mat.emissive).multiplyScalar(Math.min(1.4, mat.emissiveIntensity * 0.6));   // lamps read bright
      if (role === 'plate') col.set(0xeeeeee);
      // folded parts (surface.js) carry their colour and glow per vertex
      const surf = !!mat.userData.surface;
      parts.push({ g, m: new THREE.Matrix4().multiplyMatrices(inv, o.matrixWorld), col, surf, roleId: { paint: 1, accent: 2, accent2: 3 }[role] || 0, start, end });
    }
  });
  let nv = 0, ni = 0;
  for (const part of parts) { nv += part.g.attributes.position.count; ni += part.end - part.start; }
  const pos = new Float32Array(nv * 3), nor = new Float32Array(nv * 3), colA = new Float32Array(nv * 3), roleA = new Float32Array(nv), idx = new Uint32Array(ni);
  const v = new THREE.Vector3(), nm = new THREE.Matrix3();
  let vo = 0, io = 0;
  const vc = new THREE.Color(), ve = new THREE.Color();
  for (const { g, m, col, surf, roleId, start, end } of parts) {
    // Never mutate the shared template geometry to get normals.
    let N = g.attributes.normal;
    if (!N) { const gg = g.clone(); gg.computeVertexNormals(); N = gg.attributes.normal; }
    nm.getNormalMatrix(m);
    const P = g.attributes.position, flip = m.determinant() < 0;
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(m); pos.set([v.x, v.y, v.z], (vo + i) * 3);
      v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); nor.set([v.x, v.y, v.z], (vo + i) * 3);
      if (surf) {
        // the same rule as for a whole material: a lamp (bright glow) reads as its glow colour
        readSurface(g, i, vc, ve);
        const ei = Math.max(ve.r, ve.g, ve.b);
        if (ei > 0.5) vc.copy(ve).multiplyScalar(Math.min(1.4, ei * 0.6) / ei);
        colA.set([vc.r, vc.g, vc.b], (vo + i) * 3);
      } else colA.set([col.r, col.g, col.b], (vo + i) * 3);
      roleA[vo + i] = roleId;
    }
    const I = g.index;
    for (let t = start; t + 2 < end; t += 3) {
      const a = I ? I.getX(t) : t, b = I ? I.getX(t + 1) : t + 1, c = I ? I.getX(t + 2) : t + 2;
      if (![a, b, c].every((v) => Number.isInteger(v) && v >= 0 && v < P.count)) continue;
      idx[io++] = a + vo; idx[io++] = (flip ? c : b) + vo; idx[io++] = (flip ? b : c) + vo;
    }
    vo += P.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colA, 3));
  geo.setAttribute('aRole', new THREE.BufferAttribute(roleA, 1));
  geo.setIndex(new THREE.BufferAttribute(io === ni ? idx : idx.subarray(0, io), 1));
  geo.computeBoundingSphere();
  geo.userData.shared = true;
  LITE.set(shape, geo);
  return geo;
}

/**
 * A car as one draw call, for traffic further away (a full car is one call per material,
 * dozens per car). Same paint and livery colours as buildCarMesh; no moving wheels or brake lights.
 * Always the procedural silhouette, even for GLB shapes: it is the far/shadow
 * stand-in, never the near model (buildCarLOD avoids it once a GLB is ready).
 */
export function buildCarLite(shape, color) {
  const c = new THREE.Color(paintOrFactory(shape, color));
  const hsl = {}; c.getHSL(hsl, THREE.SRGBColorSpace);
  const light = hsl.l > 0.62 || (hsl.h > 0.1 && hsl.h < 0.2 && hsl.l > 0.45);
  const u = { uPaint: { value: c }, uAccent: { value: new THREE.Color(light ? 0x15171c : 0xf3f3f1) }, uAccent2: { value: c.clone().offsetHSL(0, 0, light ? -0.3 : -0.18) } };
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0.15 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = 'attribute float aRole;\nvarying float vRole;\n' + sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vRole = aRole;');
    sh.fragmentShader = 'uniform vec3 uPaint;\nuniform vec3 uAccent;\nuniform vec3 uAccent2;\nvarying float vRole;\n' + sh.fragmentShader.replace('#include <color_fragment>',
      '#include <color_fragment>\n  if (vRole > 0.5) diffuseColor.rgb = vRole < 1.5 ? uPaint : vRole < 2.5 ? uAccent : uAccent2;');
  };
  mat.customProgramCacheKey = () => 'car-lite';
  const mesh = new THREE.Mesh(liteGeometry(shape), mat);
  mesh.userData = { wheels: [], frontWheels: [], brakeLights: [], body: null, lite: true };
  return mesh;
}

/**
 * Free what one car from buildCarMesh owns: its paint, livery, lamp and glow materials and
 * its number-plate textures. The geometry and the other materials belong to the shared model
 * template, which every later car of that shape reuses, so they are left alone.
 */
export function disposeCarMesh(mesh) {
  if (!mesh) return;
  const seen = new Set();
  // Per-car role clones for roles the template never used are not reachable
  // by traversing; dispose the full tracked set first.
  for (const m of mesh.userData?.roleMaterials || []) {
    if (!m || seen.has(m)) continue;
    seen.add(m);
    if (m.userData.role === 'plate' || m.userData.role === 'num') m.map?.dispose();
    m.dispose();
  }
  mesh.traverse((o) => {
    if (!o.isMesh) return;
    if (o.userData.lite) {
      for (const m of [].concat(o.material)) if (m && !seen.has(m)) { seen.add(m); m.dispose(); }
      return;
    }
    for (const m of [].concat(o.material)) {
      if (!m || seen.has(m) || !m.userData?.role) continue;
      seen.add(m);
      if (m.userData.role === 'plate' || m.userData.role === 'num') m.map?.dispose();   // per-car canvas textures (the glow sprite is shared)
      m.dispose();
    }
  });
}

/** Switch a car's brake lights (lamps and their glow halos) on or off. */
export function setBrakeLights(list, on) {
  for (const l of list || []) {
    for (const m of [].concat(l.material)) {
      if (!m?.userData || (m.userData.brake === undefined && m.userData.idle === undefined)) continue;
      const v = on ? m.userData.brake : m.userData.idle;
      if (m.isMeshBasicMaterial) m.opacity = v; else m.emissiveIntensity = v;
    }
  }
}

let SHADOW_ONLY = null;
/** Draws nothing on screen: the material of a car's shadow stand-in (see buildCarMesh). */
function shadowOnlyMaterial() {
  if (!SHADOW_ONLY) { SHADOW_ONLY = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }); SHADOW_ONLY.userData.shared = true; }
  return SHADOW_ONLY;
}

/**
 * Build a car mesh. quality: 'high' | 'low'. userData: { wheels, frontWheels, body, brakeLights }.
 * With `shadowProxy` the car's ~35 parts stop casting shadows and one stand-in made from the
 * one-piece car (liteGeometry) casts them instead: one shadow draw call instead of ~35. The
 * stand-in rides on the body, so its shadow rolls and pitches with it; it draws nothing on screen.
 * Do not clone() a built car: userData holds object references (wheels,
 * body) and three JSON-copies userData on clone, which throws on the
 * circular graph. Build a fresh car instead.
 */
export function buildCarMesh(shape, color, quality = 'high', { shadowProxy = false } = {}) {
  // Twelve shapes are real GLB models (see glbcars.js): use the loaded template
  // when it is ready, and fall through to the procedural stand-in when it is
  // not (preload still running, or the file failed to load). `color` is the
  // respray, or null for the baked factory finish; their meshes already
  // cast shadows, so no shadow proxy is needed.
  if (isGlbShape(shape)) {
    const glb = buildGlbCarMesh(shape, color);
    if (glb) return glb;
  }
  const g = template(shape, quality).clone(true);
  const roles = new Set();
  g.traverse((o) => { if (o.isMesh) for (const mm of [].concat(o.material)) if (mm?.userData?.role) roles.add(mm.userData.role); });
  const mats = instanceMaterials(paintOrFactory(shape, color), g.userData.style, roles);
  const allRoleMats = Object.values(mats);
  const wheels = [], frontWheels = [], brakeLights = [];
  let body = null;
  g.traverse((o) => {
    const tag = o.userData.tag;
    if (tag === 'body') body = o;
    else if (tag === 'spin') wheels.push(o);
    if (tag === 'steer') frontWheels.push(o);
    if (o.isMesh) {
      // Single-material parts are the contract; material arrays are swapped
      // per entry instead of crashing on array.userData.
      const swap = (mm) => { const r = mm?.userData?.role; return r && mats[r] ? mats[r] : mm; };
      const rolesOf = [].concat(o.material).map((mm) => mm?.userData?.role);
      o.material = Array.isArray(o.material) ? o.material.map(swap) : swap(o.material);
      if (rolesOf.includes('tail') || rolesOf.includes('glow')) brakeLights.push(o);
    }
  });
  if (shadowProxy && body) {
    let casts = false;
    g.traverse((o) => { if (o.isMesh && o.castShadow) { casts = true; o.castShadow = false; } });
    if (casts) {
      const proxy = new THREE.Mesh(liteGeometry(shape), shadowOnlyMaterial());
      proxy.position.y = -body.position.y;   // the one-piece geometry is in the car's root space
      proxy.castShadow = true;
      proxy.userData.shadowProxy = true;   // exhaust bounds must not measure the stand-in
      body.add(proxy);
    }
  }
  g.userData = { wheels, frontWheels, body, brakeLights, roleMaterials: allRoleMats, anchors: carAnchors(shape) };
  attachExhausts(g, shape, `proc:${quality === 'low' ? 'low' : 'high'}`);   // procedural fallback: same pipes as the GLB cars
  return g;
}

/** Beyond this distance (metres) a car from buildCarLOD is drawn as its one-piece version. */
export const CAR_LITE_FROM = 45;

/**
 * A car that switches (THREE.LOD, chosen per camera each frame) between full detail up close,
 * with a one-draw shadow stand-in, and the one-draw buildCarLite beyond CAR_LITE_FROM metres.
 * `liteShadow`: whether the far version casts a shadow too. userData is the full car's.
 * GLB/traffic cars have no far version, so they always cast (exhausts aside);
 * `liteShadow` must not mean "no shadow at any distance" for them.
 * Freeze contract: the model is whatever was ready at build time. An LOD built
 * before its GLB lands stays procedural for its whole life (no mid-race model
 * pop); callers that need the GLB must build after preload resolves.
 */
export function buildCarLOD(shape, color, quality = 'high', { liteShadow = false } = {}) {
  // A GLB car is only 5 meshes, so no LOD switching: the procedural lite
  // version would visibly pop in at 45 m. Return the GLB mesh directly.
  if (isGlbShape(shape) && glbReady(shape)) {
    const glb = buildGlbCarMesh(shape, color);
    if (glb) { glb.traverse((o) => { if (o.isMesh && !o.userData.exhaust) o.castShadow = true; }); return glb; }
  }
  // Traffic vehicles are the same: real GLB models, no LOD switching.
  // Their baked livery is kept (buildTrafficCarMesh ignores `color`).
  if (isTrafficShape(shape) && trafficReady(shape)) {
    const t = buildTrafficCarMesh(shape);
    if (t) { t.traverse((o) => { if (o.isMesh && !o.userData.exhaust) o.castShadow = true; }); return t; }
  }
  const full = buildCarMesh(shape, color, quality, { shadowProxy: true });
  const lite = buildCarLite(shape, color);
  lite.castShadow = liteShadow;
  const lod = new THREE.LOD();
  lod.addLevel(full, 0);
  lod.addLevel(lite, CAR_LITE_FROM);
  lod.userData = full.userData;
  return lod;
}

export const MODEL_IDS = Object.keys(MODELS);
