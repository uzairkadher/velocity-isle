// Car models. Each one is modelled on a real car's dimensions, proportions and signature
// details, built from the primitives in carkit.js. Templates are built once per shape and
// cloned per car, with paint, livery colours, brake lights and race numbers swapped per car.
import * as THREE from 'three';
import { readSurface } from './surface.js';
import { Kit, detail, sharedMaterials, rect, quad, ellipse, roundRect, ellipsePts } from './carkit.js';
import { isGlbShape, glbReady, buildGlbCarMesh, isTrafficShape, trafficReady, buildTrafficCarMesh, attachExhausts } from './glbcars.js';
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

/* ================================================================ Supercar
 * Mid-engine V10 wedge: 4.52 m long, 1.93 m wide, 1.17 m tall, 2.62 m wheelbase. */
MODELS.super = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.31, rz: -1.31, fr: 0.33, rr: 0.345, fx: 0.815, rx: 0.805, fw: 0.25, rw: 0.31 };
  const body = k.loft([
    [-2.20, 0.84, 0.34, 0.70, 0.90, 6],
    [-2.17, 0.93, 0.28, 0.67, 0.93, 6],
    [-2.00, 0.965, 0.20, 0.64, 0.95, 6, 0.03],
    [-1.31, 0.98, 0.16, 0.60, 0.97, 6, 0.08],
    [-0.60, 0.955, 0.15, 0.56, 0.93, 6, 0.05],
    [0.30, 0.95, 0.15, 0.55, 0.84, 6, 0.03],
    [0.90, 0.955, 0.15, 0.55, 0.79, 6, 0.06],
    [1.31, 0.97, 0.15, 0.55, 0.74, 6, 0.12],
    [1.90, 0.935, 0.13, 0.44, 0.58, 6, 0.07],
    [2.18, 0.85, 0.11, 0.36, 0.46, 6, 0.03],
    [2.30, 0.64, 0.12, 0.31, 0.385, 5],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw), k.arch(W.rz, W.rr, W.rx, W.rw)],
    dents: [{ z0: -1.0, z1: -0.52, y0: 0.3, y1: (z) => 0.64 - (z + 1.0) * 0.35, depth: 0.09, s: 0.025 }],
  });
  k.skin(body, M.paint);
  const cab = k.loft([
    [-1.55, 0.48, 0.80, 0.86, 0.90, 3],
    [-1.00, 0.60, 0.78, 0.87, 1.02, 3],
    [-0.35, 0.64, 0.76, 0.87, 1.155, 3.2],
    [0.10, 0.66, 0.74, 0.86, 1.16, 3.2],
    [0.50, 0.70, 0.72, 0.84, 1.05, 3],
    [0.97, 0.745, 0.70, 0.80, 0.81, 3],
    [1.04, 0.72, 0.70, 0.79, 0.79, 3],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  // glass
  k.top(cab, quad([0.13, -0.52], [1.0, -0.72], [0.13, 0.52], [1.0, 0.72]), M.glass);
  k.side(cab, quad([-0.42, 0.975], [0.9, 0.84], [-0.36, 1.075], [0.16, 1.105]), M.glass);
  k.top(cab, rect(-1.5, -0.78, -0.40, 0.40), M.grille, { off: 0.003 });
  for (let i = 0; i < 6; i++) k.top(cab, rect(-1.47 + i * 0.12, -1.44 + i * 0.12, -0.40, 0.40), M.gloss, { off: 0.009, nu: 1 });
  // doors, sills, side intake
  shut(k, body, 0.74, 0.24, 0.8, -0.05); shut(k, body, -0.52, 0.24, 0.9, 0.02);
  k.side(body, rect(-0.95, 0.92, 0.14, 0.24), M.carbon, { off: 0.006 });
  k.side(body, quad([-1.0, 0.31], [-0.52, 0.31], [-1.0, 0.63], [-0.68, 0.6]), M.grille, { off: 0.002 });
  // headlights: slim and swept with a Y-shaped daytime light
  sym(s => {
    k.top(body, quad([2.12, s * 0.3], [2.24, s * 0.56], [1.95, s * 0.4], [2.08, s * 0.84]), M.lens, { off: 0.006 });
    k.top(body, quad([2.0, s * 0.42], [2.12, s * 0.8], [1.97, s * 0.43], [2.09, s * 0.82]), M.drl, { off: 0.011 });
    k.top(body, quad([2.13, s * 0.33], [2.2, s * 0.49], [2.11, s * 0.35], [2.18, s * 0.51]), M.drl, { off: 0.011 });
  });
  // front: corner intakes with a centre blade, centre intake, splitter
  k.side(body, quad([1.96, 0.14], [2.27, 0.14], [2.0, 0.34], [2.22, 0.32]), M.grille, { off: 0.003 });
  k.side(body, quad([2.08, 0.14], [2.12, 0.14], [2.1, 0.34], [2.13, 0.33]), M.paint, { off: 0.008, nu: 1 });
  k.fascia(roundRect(-0.44, 0.15, 0.44, 0.29, 0.03), 2.30, 1, M.grille, 0.04);
  k.plate([[-0.9, 2.0], [0.9, 2.0], [0.86, 2.2], [0.55, 2.33], [-0.55, 2.33], [-0.86, 2.2]], 0.075, 0.025, M.trim);
  // rear: mesh panel, bold Y-shaped light clusters in black bezels with a glow, hex exhausts, diffuser, ducktail
  k.fascia(roundRect(-0.8, 0.37, 0.8, 0.66, 0.05), -2.20, -1, M.grille, 0.04);
  k.fascia2([[0.16, 0.69], [0.82, 0.69], [0.86, 0.865], [0.18, 0.865]], -2.20, -1, M.gloss, 0.03, [], 0.008);
  k.fascia2([[0.2, 0.715], [0.8, 0.715], [0.83, 0.84], [0.22, 0.84]], -2.20, -1, M.tail, 0.03, [], 0.016);
  k.fascia2([[0.54, 0.55], [0.66, 0.55], [0.76, 0.715], [0.64, 0.715]], -2.20, -1, M.tail, 0.03, [], 0.016);
  sym(s => k.glow(s * 0.52, 0.76, -2.20, 0.95, 0.42, -1));
  sym(s => {
    k.cyl(0.075, 0.075, 0.12, s * 0.17, 0.56, -2.21, M.chrome, 'z', 6, true).rotation.z = Math.PI / 6;
    k.cyl(0.06, 0.06, 0.02, s * 0.17, 0.56, -2.16, M.grille, 'z', 6).rotation.z = Math.PI / 6;
  });
  k.plate([[-0.82, -2.26], [0.82, -2.26], [0.85, -1.6], [-0.85, -1.6]], 0.1, 0.02, M.trim);
  for (let i = -3; i <= 3; i++) k.box(0.012, 0.22, 0.5, i * 0.22, 0.22, -1.99, M.carbon);
  k.prof([[-2.25, 0.885], [-2.03, 0.935], [-2.03, 0.965], [-2.23, 0.925]], 1.62, 0, M.paint, 0.01);
  k.mirrorPod(1.02, 0.84, 0.64, 0.2, 0.075, 0.12);
  wheelSet(k, body, { ...W, rim: 0.7, style: 'y', rimMat: M.gunmetal, caliper: M.caliperYellow });
};

/* ================================================================ V12 targa supercar
 * Mid-engine V12 targa: 4.48 m long, 1.99 m wide, 1.12 m tall, 2.58 m wheelbase,
 * 18-inch wheels. Covered headlamps on the front wings, twin bonnet vents, narrow canopy
 * with a black hardtop, twin humps over a slatted engine cover, deep side intakes, a
 * full-width wing growing out of the rear wings and four round lamps in a black mesh tail. */
MODELS.v12 = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.25, rz: -1.33, fr: 0.315, rr: 0.335, fx: 0.81, rx: 0.8, fw: 0.245, rw: 0.335 };
  const body = k.loft([
    [-2.24, 0.86, 0.32, 0.70, 0.86, 6],
    [-2.20, 0.95, 0.26, 0.70, 0.90, 6],
    [-2.00, 0.985, 0.20, 0.68, 0.935, 6, 0.05],
    [-1.33, 0.993, 0.15, 0.63, 0.95, 6, 0.11],
    [-0.70, 0.97, 0.14, 0.58, 0.90, 6, 0.10],
    [0.00, 0.95, 0.14, 0.54, 0.78, 6, 0.06],
    [0.70, 0.955, 0.14, 0.52, 0.75, 6, 0.1],
    [1.25, 0.975, 0.14, 0.54, 0.76, 6, 0.17],
    [1.80, 0.94, 0.13, 0.45, 0.62, 6, 0.11],
    [2.10, 0.84, 0.12, 0.38, 0.47, 5, 0.05],
    [2.24, 0.62, 0.14, 0.32, 0.38, 4],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw), k.arch(W.rz, W.rr, W.rx, W.rw)],
    dents: [{ z0: -1.02, z1: -0.5, y0: 0.3, y1: (z) => 0.62 - (z + 1.02) * 0.2, depth: 0.1, s: 0.025 }],
  });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.012);
  const cab = k.loft([
    [-0.95, 0.56, 0.78, 0.86, 0.93, 3],
    [-0.55, 0.60, 0.76, 0.87, 1.06, 3],
    [-0.20, 0.62, 0.74, 0.86, 1.115, 3.2],
    [0.15, 0.64, 0.72, 0.85, 1.12, 3.2],
    [0.50, 0.68, 0.70, 0.83, 1.03, 3],
    [0.95, 0.73, 0.68, 0.78, 0.80, 3],
    [1.02, 0.70, 0.68, 0.77, 0.77, 3],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  // glass and the black hardtop
  k.top(cab, quad([0.16, -0.54], [0.98, -0.7], [0.16, 0.54], [0.98, 0.7]), M.glass);
  k.side(cab, quad([-0.5, 0.95], [0.9, 0.82], [-0.42, 1.05], [0.16, 1.09]), M.glass);
  k.top(cab, rect(-0.62, 0.17, -0.5, 0.5), M.gloss, { off: 0.003 });
  // twin humps behind the seats flowing back over the engine cover
  sym(s => k.prof([[-0.52, 0.92], [-0.64, 1.01], [-0.9, 1.005], [-1.45, 0.965], [-1.96, 0.93], [-1.96, 0.84], [-0.52, 0.84]], 0.27, s * 0.27, M.paint, 0.1));
  // slatted engine cover between the humps
  k.top(body, rect(-1.95, -0.98, -0.12, 0.12), M.grille, { off: 0.004 });
  for (let i = 0; i < 7; i++) k.top(body, rect(-1.92 + i * 0.135, -1.87 + i * 0.135, -0.12, 0.12), M.gloss, { off: 0.012, nu: 1 });
  // doors, sills, deep side intakes, small intake on the rear wing
  shut(k, body, 0.86, 0.22, 0.7, -0.06); shut(k, body, -0.45, 0.22, 0.86, 0.03);
  k.side(body, rect(-0.95, 0.95, 0.13, 0.21), M.carbon, { off: 0.006 });
  k.side(body, quad([-1.02, 0.31], [-0.5, 0.31], [-1.02, 0.62], [-0.72, 0.58]), M.grille, { off: 0.002 });
  sym(s => k.top(body, quad([-1.15, s * 0.74], [-0.8, s * 0.72], [-1.15, s * 0.9], [-0.8, s * 0.86]), M.grille, { off: 0.003 }));
  // front: lamps under clear covers on the wings, twin bonnet vents, oval mouth, splitter
  sym(s => {
    k.top(body, ellipse(1.98, s * 0.64, 0.2, 0.13, s * -0.2), M.lens, { off: 0.006, nu: 8, nv: 24 });
    k.top(body, ellipse(2.05, s * 0.6, 0.065, 0.06), M.lamp, { off: 0.011, nu: 4, nv: 16 });
    k.top(body, ellipse(1.92, s * 0.69, 0.065, 0.06), M.lamp, { off: 0.011, nu: 4, nv: 16 });
    k.top(body, ellipse(1.52, s * 0.27, 0.3, 0.085, s * 0.12), M.grille, { off: 0.006, nu: 8, nv: 24 });
    for (const t of [-0.12, 0, 0.12]) k.top(body, ellipse(1.52 + t, s * (0.27 + t * 0.12), 0.012, 0.075, s * 0.12), M.paint, { off: 0.01, nu: 2, nv: 12 });
    k.top(body, ellipse(2.12, s * 0.48, 0.05, 0.03), M.amber, { off: 0.008, nu: 3, nv: 12 });
  });
  k.fascia(ellipsePts(0, 0.25, 0.44, 0.085, 28), 2.24, 1, M.grille, 0.05, [], 0.004);
  sym(s => k.fascia(ellipsePts(s * 0.62, 0.23, 0.12, 0.06, 18), 2.1, 1, M.grille, 0.05, [], 0.03));
  k.plate([[-0.88, 1.9], [0.88, 1.9], [0.82, 2.15], [0.5, 2.27], [-0.5, 2.27], [-0.82, 2.15]], 0.085, 0.02, M.trim);
  // rear: black mesh panel, four round lamps, plate, twin centre exhausts, diffuser
  const RZ = -2.24;
  k.fascia(roundRect(-0.86, 0.36, 0.86, 0.80, 0.09), RZ, -1, M.grille, 0.04);
  sym(s => {
    for (const x of [0.43, 0.67]) {
      k.fascia(ellipsePts(s * x, 0.645, 0.098, 0.098, 24), RZ, -1, M.trim, 0.03, [], 0.012);
      k.fascia(ellipsePts(s * x, 0.645, 0.082, 0.082, 24), RZ, -1, M.tail, 0.03, [], 0.02);
    }
    k.glow(s * 0.55, 0.645, RZ, 0.7, 0.42, -1);
    k.cyl(0.055, 0.055, 0.14, s * 0.1, 0.43, -2.26, M.chrome, 'z', 16, true);
  });
  k.decal(0.36, 0.11, 0, 0.54, RZ - 0.025, M.plate, 'z', -1);
  k.plate([[-0.84, -2.3], [0.84, -2.3], [0.86, -1.7], [-0.86, -1.7]], 0.11, 0.02, M.trim);
  for (let i = -2; i <= 2; i++) k.box(0.012, 0.2, 0.45, i * 0.26, 0.22, -2.05, M.carbon);
  // full-width wing rising out of the rear wings
  k.foil(0.4, 0.1, 1.86, 0, 1.0, -2.02, 0.07, M.paint);
  sym(s => k.prof([[-2.24, 0.88], [-1.82, 0.93], [-1.84, 1.02], [-2.22, 1.04]], 0.07, s * 0.9, M.paint, 0.02));
  k.mirrorPod(1.0, 0.84, 0.55, 0.18, 0.08, 0.12);
  wheelSet(k, body, { ...W, rim: 0.68, style: 'five', rimMat: M.alu, caliper: M.caliperBlack });
};

/* ================================================================ Pony car
 * Modern V8 pony car: 4.84 m long, 1.92 m wide, 1.38 m tall,
 * 2.85 m wheelbase, 20-inch wheels. A black band across the nose holding the headlamps,
 * a big lower grille, a raised SS bonnet bulge, chopped slit-like side glass, a gill on
 * the rear wing, twin square lamps each side in a black tail band, ducktail and quad pipes. */
MODELS.pony = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.42, rz: -1.43, fr: 0.364, rr: 0.364, fx: 0.815, rx: 0.825, fw: 0.25, rw: 0.28 };
  const body = k.loft([
    [-2.42, 0.82, 0.40, 0.74, 0.96, 6],
    [-2.36, 0.90, 0.34, 0.74, 1.0, 6],
    [-2.10, 0.95, 0.30, 0.76, 1.04, 6, 0.02],
    [-1.43, 0.962, 0.27, 0.76, 1.05, 6, 0.05],
    [-0.70, 0.935, 0.26, 0.74, 1.02, 6, 0.03],
    [0.30, 0.93, 0.26, 0.73, 1.0, 6, 0.03],
    [1.42, 0.95, 0.27, 0.74, 1.0, 6, -0.035],
    [2.10, 0.93, 0.30, 0.72, 0.955, 6, -0.025],
    [2.34, 0.89, 0.33, 0.70, 0.91, 6],
    [2.42, 0.83, 0.35, 0.68, 0.88, 6],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw), k.arch(W.rz, W.rr, W.rx, W.rw)],
  });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.014);
  const cab = k.loft([
    [-1.80, 0.62, 0.90, 1.0, 1.02, 3],
    [-1.45, 0.66, 0.90, 1.02, 1.17, 3.2],
    [-0.85, 0.70, 0.90, 1.03, 1.35, 3.5],
    [-0.30, 0.71, 0.90, 1.03, 1.38, 3.5],
    [0.15, 0.72, 0.90, 1.03, 1.37, 3.5],
    [0.45, 0.74, 0.90, 1.03, 1.22, 3.5],
    [0.78, 0.77, 0.90, 1.02, 1.01, 3.5],
    [0.82, 0.75, 0.90, 1.015, 1.0, 3.5],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  k.top(cab, quad([0.18, -0.6], [0.8, -0.73], [0.18, 0.6], [0.8, 0.73]), M.glass);
  k.side(cab, quad([-0.98, 1.07], [0.72, 1.05], [-0.55, 1.28], [0.12, 1.32]), M.glass);
  k.top(cab, quad([-1.76, -0.52], [-0.92, -0.6], [-1.76, 0.52], [-0.92, 0.6]), M.glass);
  // twin stripes over bonnet, roof and deck
  sym(s => {
    const [a, b] = s > 0 ? [0.07, 0.3] : [-0.3, -0.07];
    k.top(body, rect(0.83, 2.41, a, b), M.accent, { off: 0.005, nu: 30, nv: 3 });
    k.top(body, rect(-2.36, -1.82, a, b), M.accent, { off: 0.005, nu: 8, nv: 3 });
    k.top(cab, rect(-0.9, 0.18, a, b), M.accent, { off: 0.005, nu: 16, nv: 3 });
    k.top(cab, rect(-1.8, -1.76, a, b), M.accent, { off: 0.005, nu: 3, nv: 3 });
  });
  // the SS bonnet bulge is part of the body shape (raised centre at the front stations), so the stripes run over it
  // sides: shut lines, black skirt, gill on the rear wing
  shut(k, body, 0.78, 0.28, 0.98); shut(k, body, -0.62, 0.28, 1.0, 0.03);
  k.side(body, rect(-1.0, 1.0, 0.27, 0.34), M.trim, { off: 0.006 });
  for (let i = 0; i < 3; i++) k.side(body, quad([-1.0 + i * 0.07, 0.56], [-0.97 + i * 0.07, 0.56], [-0.97 + i * 0.07, 0.68], [-0.94 + i * 0.07, 0.68]), M.grille, { off: 0.004, nu: 1 });
  // front: black band with the headlamps and grille, big lower grille, fog lamps, splitter
  const FZ = 2.42;
  k.fascia(roundRect(-0.8, 0.65, 0.8, 0.81, 0.03), FZ, 1, M.gloss, 0.03, [], 0.006);
  k.fascia(roundRect(-0.36, 0.67, 0.36, 0.79, 0.02), FZ, 1, M.grille, 0.03, [], 0.01);
  sym(s => {
    const x0 = s > 0 ? 0.45 : -0.77, x1 = s > 0 ? 0.77 : -0.45;
    k.fascia(roundRect(x0, 0.675, x1, 0.785, 0.03), FZ, 1, M.lens, 0.03, [], 0.011);
    // one projector with a halo ring per side and a slim light strip under it: a narrow, angry look
    k.fascia(ellipsePts(s * 0.6, 0.735, 0.042, 0.042, 18), FZ, 1, M.drl, 0.03, [ellipsePts(s * 0.6, 0.735, 0.03, 0.03, 18)], 0.016);
    k.fascia(ellipsePts(s * 0.6, 0.735, 0.026, 0.026, 14), FZ, 1, M.lamp, 0.03, [], 0.014);
    k.fascia(roundRect(Math.min(s * 0.48, s * 0.74), 0.69, Math.max(s * 0.48, s * 0.74), 0.7, 0.004), FZ, 1, M.drl, 0.03, [], 0.016);
    k.fascia(ellipsePts(s * 0.68, 0.45, 0.045, 0.045, 14), FZ, 1, M.lamp, 0.03, [], 0.01);
  });
  k.fascia(roundRect(-0.56, 0.36, 0.56, 0.6, 0.06), FZ, 1, M.grille, 0.05, [], 0.006);
  for (let i = 0; i < 4; i++) k.fascia([[-0.54, 0.4 + i * 0.05], [0.54, 0.4 + i * 0.05], [0.54, 0.41 + i * 0.05], [-0.54, 0.41 + i * 0.05]], FZ, 1, M.gunmetal, 0.02, [], 0.009);
  k.plate([[-0.8, 2.16], [0.8, 2.16], [0.74, 2.38], [-0.74, 2.38]], 0.3, 0.02, M.trim);
  // rear: black lamp band, twin square lamps each side, plate, diffuser, quad pipes, ducktail
  const RZ = -2.42;
  k.fascia(roundRect(-0.83, 0.62, 0.83, 0.88, 0.04), RZ, -1, M.gloss, 0.03);
  sym(s => {
    for (const x of [0.38, 0.62]) {
      k.fascia(roundRect(s * x - 0.105, 0.65, s * x + 0.105, 0.85, 0.03), RZ, -1, M.trim, 0.03, [], 0.012);
      k.fascia(roundRect(s * x - 0.09, 0.665, s * x + 0.09, 0.835, 0.025), RZ, -1, M.tail, 0.03, [], 0.02);
    }
    k.glow(s * 0.5, 0.75, RZ, 0.7, 0.45, -1);
    for (const x of [0.5, 0.64]) k.cyl(0.045, 0.045, 0.14, s * x, 0.3, -2.42, M.chrome, 'z', 14, true);
  });
  k.decal(0.36, 0.11, 0, 0.5, RZ - 0.02, M.plate, 'z', -1);
  k.fascia(roundRect(-0.7, 0.24, 0.7, 0.36, 0.04), RZ, -1, M.trim, 0.04, [], 0.004);
  k.prof([[-2.42, 0.95], [-2.15, 1.04], [-2.14, 1.065], [-2.44, 0.995]], 1.6, 0, M.paint, 0.015);
  k.mirrorPod(0.93, 1.1, 0.6, 0.17, 0.09, 0.13);
  wheelSet(k, body, { ...W, rim: 0.72, style: 'twin', rimMat: M.alu, caliper: M.caliperRed });
};

/* ================================================================ V10 roadster coupe
 * Front-engine V10 coupe: 4.49 m long, 1.92 m wide, 1.19 m tall, 2.44 m
 * wheelbase, 18-inch wheels. A very long bonnet with louvred vents and gills behind the
 * front wheels, the cabin set far back under a double-bubble roof, side-exit exhausts,
 * teardrop headlamps over a wide oval mouth, round lamps in dark pods, ducktail, twin stripes. */
MODELS.mamba = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.18, rz: -1.26, fr: 0.325, rr: 0.335, fx: 0.79, rx: 0.8, fw: 0.27, rw: 0.33 };
  const body = k.loft([
    [-2.17, 0.76, 0.36, 0.66, 0.84, 4.5],
    [-2.12, 0.86, 0.30, 0.66, 0.90, 4.5, 0.02],
    [-1.90, 0.93, 0.25, 0.66, 0.955, 4.5, 0.06],
    [-1.26, 0.96, 0.22, 0.64, 0.98, 4.5, 0.12],
    [-0.65, 0.92, 0.20, 0.60, 0.93, 5, 0.08],
    [0.10, 0.905, 0.20, 0.57, 0.86, 5, 0.06],
    [0.80, 0.93, 0.21, 0.58, 0.84, 4.5, 0.09],
    [1.18, 0.955, 0.22, 0.60, 0.84, 4.5, 0.13],
    [1.80, 0.93, 0.22, 0.55, 0.73, 4.5, 0.1],
    [2.18, 0.84, 0.23, 0.47, 0.60, 4.5, 0.05],
    [2.32, 0.66, 0.25, 0.40, 0.48, 4],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw), k.arch(W.rz, W.rr, W.rx, W.rw)],
  });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.014);
  // double-bubble roof: the centre of the roof dips between two humps
  const cab = k.loft([
    [-1.55, 0.52, 0.80, 0.88, 0.93, 3],
    [-1.25, 0.58, 0.80, 0.90, 1.06, 3],
    [-0.80, 0.62, 0.78, 0.89, 1.17, 3.2, 0.025],
    [-0.40, 0.64, 0.76, 0.88, 1.19, 3.2, 0.03],
    [-0.05, 0.66, 0.74, 0.86, 1.15, 3.2, 0.025],
    [0.30, 0.70, 0.72, 0.82, 0.90, 3],
    [0.36, 0.68, 0.72, 0.81, 0.87, 3],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  k.top(cab, quad([-0.1, -0.56], [0.33, -0.67], [-0.1, 0.56], [0.33, 0.67]), M.glass);
  k.side(cab, quad([-0.98, 0.93], [0.26, 0.86], [-0.78, 1.07], [-0.16, 1.11]), M.glass);
  k.top(cab, quad([-1.5, -0.46], [-0.86, -0.54], [-1.5, 0.46], [-0.86, 0.54]), M.glass);
  // twin stripes from nose to tail
  sym(s => {
    const [a, b] = s > 0 ? [0.05, 0.22] : [-0.22, -0.05];
    k.top(body, rect(0.36, 2.31, a, b), M.accent, { off: 0.005, nu: 34, nv: 3 });
    k.top(body, rect(-2.16, -1.56, a, b), M.accent, { off: 0.005, nu: 8, nv: 3 });
    k.top(cab, rect(-1.55, 0.36, a, b), M.accent, { off: 0.005, nu: 24, nv: 3 });
  });
  // louvred bonnet vents, gills behind the front wheels, door shuts, side-exit exhausts
  louvres(k, body, 1.3, 1.72, 0.36, 0.62, 6, { mirror: true });
  for (let i = 0; i < 3; i++) k.side(body, quad([0.62 - i * 0.09, 0.36], [0.66 - i * 0.09, 0.36], [0.6 - i * 0.09, 0.56], [0.64 - i * 0.09, 0.56]), M.grille, { off: 0.004, nu: 1 });
  shut(k, body, 0.32, 0.24, 0.84, -0.06); shut(k, body, -0.95, 0.24, 0.9, 0.02);
  sym(s => {
    k.box(0.05, 0.08, 1.1, s * 0.915, 0.26, -0.35, M.trim);
    k.cyl(0.05, 0.05, 1.12, s * 0.94, 0.25, -0.35, M.chrome, 'z', 14, true);
  });
  // front: teardrop headlamps on the wings, wide oval mouth with a body-colour bar, splitter
  sym(s => {
    k.top(body, ellipse(1.98, s * 0.64, 0.22, 0.1, s * -0.35), M.lens, { off: 0.006, nu: 8, nv: 24 });
    k.top(body, ellipse(2.02, s * 0.62, 0.06, 0.05), M.lamp, { off: 0.011, nu: 4, nv: 16 });
    k.top(body, ellipse(1.9, s * 0.69, 0.05, 0.045), M.lamp, { off: 0.011, nu: 4, nv: 16 });
    k.top(body, ellipse(2.16, s * 0.5, 0.04, 0.03), M.amber, { off: 0.008, nu: 3, nv: 12 });
  });
  k.fascia(ellipsePts(0, 0.33, 0.5, 0.1, 30), 2.32, 1, M.grille, 0.05, [], 0.004);
  k.fascia([[-0.5, 0.325], [0.5, 0.325], [0.5, 0.345], [-0.5, 0.345]], 2.32, 1, M.paint, 0.03, [], 0.012);
  k.plate([[-0.8, 2.05], [0.8, 2.05], [0.6, 2.3], [-0.6, 2.3]], 0.2, 0.02, M.trim);
  // rear: round lamps in dark pods, plate, diffuser, ducktail
  const RZ = -2.17;
  sym(s => {
    k.fascia(ellipsePts(s * 0.5, 0.67, 0.25, 0.1, 30), RZ, -1, M.trim, 0.03, [], 0.01);
    for (const x of [0.34, 0.5, 0.66]) k.fascia(ellipsePts(s * x, 0.67, 0.068, 0.068, 20), RZ, -1, M.tail, 0.03, [], 0.018);
    k.glow(s * 0.5, 0.67, RZ, 0.8, 0.42, -1);
  });
  k.decal(0.36, 0.11, 0, 0.54, RZ - 0.02, M.plate, 'z', -1);
  k.fascia(roundRect(-0.62, 0.25, 0.62, 0.37, 0.04), RZ, -1, M.trim, 0.04, [], 0.004);
  k.prof([[-2.17, 0.85], [-2.0, 0.93], [-1.99, 0.95], [-2.18, 0.885]], 1.5, 0, M.paint, 0.012);
  k.mirrorPod(0.88, 0.95, 0.22, 0.15, 0.08, 0.12);
  wheelSet(k, body, { ...W, rim: 0.7, style: 'ten', rimMat: M.alu, caliper: M.caliperBlack });
};

/* ================================================================ 90s Japanese GT coupe
 * Twin-turbo 90s GT coupe: 4.52 m long, 1.81 m wide, 1.28 m tall, 2.55 m
 * wheelbase, 17-inch wheels. Soft rounded body, long nose with slim lamp clusters over a big
 * mouth, bubble cabin with a large rear glass, a tall hoop wing and big round tail lamps. */
MODELS.raiden = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.25, rz: -1.3, fr: 0.318, rr: 0.325, fx: 0.77, rx: 0.775, fw: 0.235, rw: 0.255 };
  const body = k.loft([
    [-2.25, 0.78, 0.40, 0.70, 0.86, 4.5],
    [-2.20, 0.86, 0.34, 0.70, 0.90, 4.5],
    [-1.95, 0.895, 0.30, 0.70, 0.93, 4.5, 0.02],
    [-1.30, 0.905, 0.27, 0.68, 0.94, 4.5, 0.04],
    [-0.60, 0.89, 0.26, 0.66, 0.92, 5, 0.02],
    [0.20, 0.88, 0.26, 0.64, 0.87, 5, 0.02],
    [0.90, 0.89, 0.27, 0.63, 0.82, 4.5, 0.03],
    [1.25, 0.90, 0.27, 0.62, 0.80, 4.5, 0.05],
    [1.85, 0.87, 0.28, 0.55, 0.70, 4.5, 0.04],
    [2.17, 0.78, 0.29, 0.48, 0.58, 4, 0.02],
    [2.27, 0.62, 0.30, 0.42, 0.50, 4],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw), k.arch(W.rz, W.rr, W.rx, W.rw)],
  });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.012);
  const cab = k.loft([
    [-1.75, 0.60, 0.84, 0.92, 0.94, 3],
    [-1.40, 0.65, 0.84, 0.93, 1.07, 3],
    [-0.80, 0.68, 0.82, 0.92, 1.22, 3.2],
    [-0.30, 0.69, 0.80, 0.91, 1.27, 3.2],
    [0.10, 0.70, 0.78, 0.89, 1.26, 3.2],
    [0.45, 0.72, 0.76, 0.86, 1.13, 3],
    [0.88, 0.76, 0.74, 0.82, 0.84, 3],
    [0.94, 0.74, 0.74, 0.81, 0.82, 3],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  k.top(cab, quad([0.14, -0.6], [0.9, -0.73], [0.14, 0.6], [0.9, 0.73]), M.glass);
  k.side(cab, quad([-0.88, 0.94], [0.82, 0.85], [-0.58, 1.15], [0.1, 1.21]), M.glass);
  k.top(cab, quad([-1.7, -0.54], [-0.82, -0.62], [-1.7, 0.54], [-0.82, 0.62]), M.glass);
  // sides: shut lines, black skirt
  shut(k, body, 0.86, 0.28, 0.86, -0.04); shut(k, body, -0.62, 0.28, 0.92, 0.03);
  k.side(body, rect(-0.98, 0.98, 0.27, 0.33), M.trim, { off: 0.006 });
  // front: slim lamp clusters along the nose, big mouth, fog lamps, lip
  sym(s => {
    k.top(body, ellipse(1.98, s * 0.6, 0.22, 0.085, s * -0.28), M.lens, { off: 0.006, nu: 8, nv: 24 });
    for (const t of [-0.12, 0, 0.12]) k.top(body, ellipse(1.98 + t, s * (0.6 - t * 0.28), 0.032, 0.03), M.lamp, { off: 0.011, nu: 3, nv: 12 });
    k.fascia(ellipsePts(s * 0.6, 0.38, 0.05, 0.035, 14), 2.24, 1, M.amber, 0.03, [], 0.01);
  });
  k.fascia(roundRect(-0.48, 0.32, 0.48, 0.48, 0.07), 2.27, 1, M.grille, 0.05, [], 0.004);
  k.plate([[-0.76, 2.06], [0.76, 2.06], [0.6, 2.28], [-0.6, 2.28]], 0.29, 0.02, M.trim);
  // rear: smoked clusters with big round lamps, body-colour centre, plate, single big pipe, diffuser
  const RZ = -2.25;
  sym(s => {
    k.fascia(ellipsePts(s * 0.55, 0.66, 0.29, 0.11, 32), RZ, -1, M.trim, 0.03, [], 0.01);
    k.fascia(ellipsePts(s * 0.68, 0.66, 0.09, 0.09, 24), RZ, -1, M.tail, 0.03, [], 0.018);
    k.fascia(ellipsePts(s * 0.43, 0.66, 0.08, 0.08, 24), RZ, -1, M.tail, 0.03, [], 0.018);
    k.glow(s * 0.55, 0.66, RZ, 0.85, 0.42, -1);
  });
  k.decal(0.36, 0.11, 0, 0.5, RZ - 0.02, M.plate, 'z', -1);
  k.cyl(0.06, 0.06, 0.14, 0.52, 0.3, -2.25, M.chrome, 'z', 16, true);
  k.fascia(roundRect(-0.62, 0.24, 0.62, 0.36, 0.04), RZ, -1, M.trim, 0.04, [], 0.004);
  // tall hoop wing: uprights sweep up from the deck to a full-width blade
  sym(s => k.prof([[-2.17, 0.89], [-1.86, 0.92], [-1.97, 1.17], [-2.13, 1.17]], 0.06, s * 0.7, M.paint, 0.02));
  k.foil(0.3, 0.1, 1.52, 0, 1.18, -2.05, 0.06, M.paint);
  k.mirrorPod(0.88, 0.96, 0.66, 0.15, 0.08, 0.12);
  wheelSet(k, body, { ...W, rim: 0.66, style: 'five', rimMat: M.alu, caliper: M.caliperRed });
};

/* ================================================================ Central-seat hypercar
 * Central-seat V12 hypercar: 4.29 m long, 1.82 m wide, 1.14 m tall, 2.72 m wheelbase,
 * 17-inch wheels. Compact canopy with the roof snorkel, lamp clusters on the nose corners,
 * big rounded side scoops, a louvred engine cover, rear flap and round lamps in a black tail. */
MODELS.centro = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.3, rz: -1.42, fr: 0.32, rr: 0.358, fx: 0.77, rx: 0.76, fw: 0.235, rw: 0.315 };
  const body = k.loft([
    [-2.17, 0.78, 0.32, 0.66, 0.82, 5.5],
    [-2.12, 0.87, 0.27, 0.66, 0.86, 5.5],
    [-1.90, 0.905, 0.22, 0.64, 0.90, 5.5, 0.04],
    [-1.42, 0.91, 0.17, 0.60, 0.91, 5.5, 0.08],
    [-0.70, 0.89, 0.15, 0.55, 0.86, 5.5, 0.06],
    [0.10, 0.875, 0.15, 0.51, 0.74, 5.5, 0.04],
    [0.80, 0.885, 0.15, 0.52, 0.74, 5.5, 0.1],
    [1.30, 0.90, 0.15, 0.56, 0.77, 5.5, 0.15],
    [1.80, 0.86, 0.15, 0.47, 0.64, 5, 0.08],
    [2.05, 0.76, 0.15, 0.36, 0.44, 4.5, 0.02],
    [2.12, 0.58, 0.17, 0.31, 0.38, 4],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw), k.arch(W.rz, W.rr, W.rx, W.rw)],
    dents: [{ z0: -1.15, z1: -0.75, y0: 0.34, y1: 0.62, depth: 0.09, s: 0.03 }],
  });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.012);
  const cab = k.loft([
    [-1.15, 0.50, 0.74, 0.82, 0.86, 3],
    [-0.80, 0.58, 0.72, 0.83, 1.02, 3],
    [-0.35, 0.62, 0.70, 0.82, 1.12, 3.2],
    [0.05, 0.64, 0.68, 0.80, 1.14, 3.2],
    [0.40, 0.67, 0.66, 0.77, 1.06, 3],
    [0.90, 0.72, 0.64, 0.71, 0.74, 3],
    [0.96, 0.70, 0.64, 0.70, 0.71, 3],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  k.top(cab, quad([0.38, -0.58], [0.94, -0.69], [0.38, 0.58], [0.94, 0.69]), M.glass);
  k.side(cab, quad([-0.78, 0.84], [0.86, 0.74], [-0.56, 1.0], [0.3, 1.08]), M.glass);
  // roof snorkel feeding the V12, open at its front
  k.prof([[-0.1, 1.12], [-0.22, 1.172], [-0.9, 1.1], [-1.0, 1.03], [-0.1, 1.03]], 0.2, 0, M.paint, 0.05);
  k.fascia(roundRect(-0.065, 1.128, 0.065, 1.162, 0.015), -0.22, 1, M.grille, 0.02, [], 0.004);
  // louvred engine cover, door shut, sill, big rounded side scoops
  louvres(k, body, -1.98, -1.22, -0.44, 0.44, 8, { mat: M.gloss });
  shut(k, body, 0.86, 0.2, 0.68, -0.06); shut(k, body, -0.7, 0.2, 0.84, 0.02);
  k.side(body, rect(-0.98, 0.98, 0.15, 0.22), M.carbon, { off: 0.006 });
  k.side(body, quad([-1.15, 0.36], [-0.75, 0.36], [-1.12, 0.62], [-0.8, 0.6]), M.grille, { off: 0.002 });
  // front: lamp clusters on the nose corners, low oval mouth, centre intake, splitter
  sym(s => {
    k.top(body, ellipse(1.88, s * 0.6, 0.2, 0.1, s * -0.3), M.lens, { off: 0.006, nu: 8, nv: 24 });
    for (const t of [-0.1, 0, 0.1]) k.top(body, ellipse(1.88 + t, s * (0.6 - t * 0.3), 0.035, 0.035), M.lamp, { off: 0.011, nu: 3, nv: 12 });
    k.fascia(ellipsePts(s * 0.55, 0.25, 0.14, 0.055, 18), 2.0, 1, M.grille, 0.05, [], 0.04);
  });
  k.fascia(ellipsePts(0, 0.26, 0.28, 0.06, 24), 2.12, 1, M.grille, 0.05, [], 0.004);
  k.plate([[-0.82, 1.9], [0.82, 1.9], [0.7, 2.1], [-0.7, 2.1]], 0.08, 0.02, M.trim);
  // rear: black panel, two round lamps each side, centre pipes, plate, diffuser, rear flap
  const RZ = -2.17;
  k.fascia(roundRect(-0.82, 0.34, 0.82, 0.76, 0.07), RZ, -1, M.grille, 0.04);
  sym(s => {
    for (const x of [0.5, 0.68]) {
      k.fascia(ellipsePts(s * x, 0.6, 0.088, 0.088, 24), RZ, -1, M.trim, 0.03, [], 0.012);
      k.fascia(ellipsePts(s * x, 0.6, 0.074, 0.074, 24), RZ, -1, M.tail, 0.03, [], 0.02);
    }
    k.glow(s * 0.59, 0.6, RZ, 0.6, 0.36, -1);
    k.cyl(0.05, 0.05, 0.12, s * 0.09, 0.44, -2.19, M.chrome, 'z', 14, true);
  });
  k.decal(0.34, 0.1, 0, 0.62, RZ - 0.03, M.plate, 'z', -1);
  k.plate([[-0.8, -2.22], [0.8, -2.22], [0.82, -1.7], [-0.82, -1.7]], 0.12, 0.02, M.trim);
  for (let i = -2; i <= 2; i++) k.box(0.012, 0.18, 0.4, i * 0.26, 0.22, -2.0, M.carbon);
  k.foil(0.26, 0.09, 1.36, 0, 0.885, -2.0, 0.12, M.paint);
  k.mirrorPod(0.95, 0.8, 0.62, 0.16, 0.075, 0.11);
  wheelSet(k, body, { ...W, rim: 0.7, style: 'five', rimMat: M.alu, caliper: M.caliperBlack });
};

/* ================================================================ Mid-engine coupe
 * Mid-engine V6 coupe: 4.41 m long, 1.81 m wide, 1.17 m tall, 2.53 m wheelbase,
 * 15/16-inch wheels. Low pointed nose with closed pop-up lamps, a cockpit set forward under
 * a black roof, flying-buttress sails over a louvred rear deck, a scoop ahead of the rear
 * wheel and a full-width lamp band under an integrated spoiler. */
MODELS.kaze = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.24, rz: -1.29, fr: 0.30, rr: 0.315, fx: 0.76, rx: 0.765, fw: 0.215, rw: 0.235 };
  const body = k.loft([
    [-2.19, 0.80, 0.36, 0.64, 0.80, 6],
    [-2.15, 0.87, 0.31, 0.64, 0.84, 6],
    [-1.90, 0.90, 0.27, 0.63, 0.87, 6, 0.02],
    [-1.29, 0.905, 0.23, 0.60, 0.88, 6, 0.04],
    [-0.60, 0.89, 0.21, 0.56, 0.84, 6, 0.03],
    [0.20, 0.885, 0.21, 0.54, 0.76, 6, 0.02],
    [0.80, 0.89, 0.21, 0.52, 0.72, 6, 0.05],
    [1.24, 0.90, 0.21, 0.52, 0.715, 6, 0.08],
    [1.80, 0.87, 0.21, 0.44, 0.585, 6, 0.05],
    [2.12, 0.78, 0.22, 0.38, 0.46, 5, 0.02],
    [2.22, 0.60, 0.24, 0.33, 0.40, 4],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw), k.arch(W.rz, W.rr, W.rx, W.rw)],
    dents: [{ z0: -1.0, z1: -0.6, y0: 0.4, y1: 0.58, depth: 0.06, s: 0.03 }],
  });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.012);
  const cab = k.loft([
    [-1.05, 0.54, 0.76, 0.82, 0.86, 3],
    [-0.75, 0.60, 0.74, 0.84, 1.02, 3],
    [-0.30, 0.64, 0.72, 0.84, 1.13, 3.2],
    [0.10, 0.66, 0.70, 0.83, 1.16, 3.2],
    [0.45, 0.69, 0.68, 0.80, 1.08, 3],
    [0.95, 0.74, 0.66, 0.74, 0.78, 3],
    [1.02, 0.72, 0.66, 0.73, 0.75, 3],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  // canopy look: wraparound glass under a black roof
  k.top(cab, quad([0.44, -0.6], [0.99, -0.71], [0.44, 0.6], [0.99, 0.71]), M.glass);
  k.side(cab, quad([-0.92, 0.86], [0.9, 0.76], [-0.68, 1.0], [0.36, 1.07]), M.glass);
  k.top(cab, rect(-0.85, 0.46, -0.58, 0.58), M.gloss, { off: 0.003 });
  // flying-buttress sails and a louvred deck between them, small vertical rear glass
  sym(s => k.prof([[-0.72, 1.0], [-1.05, 0.95], [-1.8, 0.875], [-1.8, 0.84], [-0.72, 0.84]], 0.1, s * 0.62, M.paint, 0.03));
  k.fascia(roundRect(-0.5, 0.86, 0.5, 0.97, 0.03), -1.06, -1, M.glass, 0.02, [], 0.004);
  louvres(k, body, -1.78, -1.15, -0.42, 0.42, 7);
  // sides: shut, black sill, scoop ahead of the rear wheel
  shut(k, body, 0.95, 0.22, 0.7, -0.05); shut(k, body, -0.62, 0.22, 0.84, 0.02);
  k.side(body, rect(-0.95, 0.95, 0.2, 0.27), M.trim, { off: 0.006 });
  k.side(body, quad([-1.0, 0.41], [-0.6, 0.41], [-1.0, 0.57], [-0.63, 0.57]), M.grille, { off: 0.002 });
  // front: closed pop-up lamp lids, slim intake, corner lamps
  sym(s => {
    // closed pop-up lamp lids: body colour, outlined by thin shut lines
    const x0 = Math.min(s * 0.4, s * 0.72), x1 = Math.max(s * 0.4, s * 0.72);
    for (const [z0, z1, a0, a1] of [[1.72, 1.732, x0, x1], [2.008, 2.02, x0, x1], [1.72, 2.02, x0, x0 + 0.012], [1.72, 2.02, x1 - 0.012, x1]]) {
      k.top(body, rect(z0, z1, a0, a1), M.trim, { off: 0.005, nu: 2, nv: 2 });
    }
    k.fascia(roundRect(Math.min(s * 0.48, s * 0.7), 0.3, Math.max(s * 0.48, s * 0.7), 0.355, 0.015), 2.2, 1, M.lens, 0.03, [], 0.012);
    k.fascia(roundRect(Math.min(s * 0.62, s * 0.7), 0.305, Math.max(s * 0.62, s * 0.7), 0.35, 0.012), 2.2, 1, M.amber, 0.03, [], 0.016);
  });
  k.fascia(roundRect(-0.42, 0.25, 0.42, 0.31, 0.02), 2.22, 1, M.grille, 0.04, [], 0.004);
  k.plate([[-0.78, 2.0], [0.78, 2.0], [0.5, 2.22], [-0.5, 2.22]], 0.17, 0.02, M.trim);
  // rear: full-width lamp band under the integrated spoiler, plate, twin pipes, diffuser
  const RZ = -2.19;
  k.fascia(roundRect(-0.84, 0.58, 0.84, 0.77, 0.04), RZ, -1, M.trim, 0.03);
  sym(s => {
    k.fascia(roundRect(Math.min(s * 0.3, s * 0.82), 0.6, Math.max(s * 0.3, s * 0.82), 0.75, 0.03), RZ, -1, M.tail, 0.03, [], 0.014);
    k.glow(s * 0.56, 0.675, RZ, 0.85, 0.36, -1);
    k.cyl(0.042, 0.042, 0.12, s * 0.42, 0.28, -2.2, M.chrome, 'z', 14, true);
  });
  k.fascia(roundRect(-0.28, 0.62, 0.28, 0.73, 0.02), RZ, -1, M.accent2, 0.03, [], 0.012);
  k.decal(0.36, 0.11, 0, 0.47, RZ - 0.02, M.plate, 'z', -1);
  k.fascia(roundRect(-0.6, 0.22, 0.6, 0.32, 0.03), RZ, -1, M.trim, 0.04, [], 0.004);
  k.prof([[-2.19, 0.79], [-1.98, 0.85], [-1.97, 0.875], [-2.21, 0.83]], 1.66, 0, M.paint, 0.015);
  k.mirrorPod(0.9, 0.82, 0.78, 0.15, 0.075, 0.11);
  wheelSet(k, body, { ...W, rim: 0.66, style: 'six', rimMat: M.alu, caliper: M.caliperBlack });
};

/* ================================================================ Muscle car
 * Late-60s style fastback (restomod stance): 4.61 m long, 1.79 m wide. */
MODELS.muscle = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.47, rz: -1.27, fr: 0.345, rr: 0.355, fx: 0.745, rx: 0.745, fw: 0.26, rw: 0.3 };
  const body = k.loft([
    [-2.16, 0.80, 0.40, 0.72, 0.93, 6],
    [-2.12, 0.87, 0.34, 0.70, 0.955, 6],
    [-1.90, 0.89, 0.28, 0.68, 0.965, 6],
    [-1.27, 0.895, 0.25, 0.67, 0.975, 6, 0.01],
    [-0.30, 0.885, 0.24, 0.67, 0.96, 6],
    [0.70, 0.885, 0.24, 0.67, 0.95, 6],
    [1.47, 0.89, 0.25, 0.68, 0.93, 6, 0.02],
    [2.25, 0.87, 0.29, 0.67, 0.91, 6, 0.02],
    [2.40, 0.85, 0.32, 0.66, 0.90, 6],
    [2.45, 0.79, 0.34, 0.64, 0.88, 6],
  ], {
    arches: [k.arch(W.fz, W.fr, W.fx, W.fw, 0.05), k.arch(W.rz, W.rr, W.rx, W.rw, 0.05)],
    dents: [{ z0: -0.72, z1: -0.34, y0: 0.5, y1: 0.66, depth: 0.05, s: 0.03 }],
  });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.014);
  const cab = k.loft([
    [-2.0, 0.60, 0.85, 0.94, 0.965, 3],
    [-1.6, 0.66, 0.85, 0.96, 1.08, 3.2],
    [-0.8, 0.70, 0.85, 0.98, 1.26, 3.5],
    [-0.3, 0.71, 0.85, 0.98, 1.31, 3.5],
    [0.15, 0.72, 0.85, 0.98, 1.31, 3.5],
    [0.45, 0.74, 0.85, 0.97, 1.17, 3.5],
    [0.72, 0.76, 0.85, 0.96, 0.955, 3.5],
    [0.76, 0.74, 0.85, 0.955, 0.95, 3.5],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  k.top(cab, quad([0.16, -0.6], [0.73, -0.71], [0.16, 0.6], [0.73, 0.71]), M.glass);
  k.side(cab, quad([-0.78, 1.0], [0.68, 0.99], [-0.36, 1.23], [0.14, 1.27]), M.glass);
  k.side(cab, quad([-1.18, 1.0], [-0.95, 1.0], [-0.95, 1.08], [-0.86, 1.14]), M.trim, { off: 0.005 });
  k.top(cab, quad([-1.9, -0.5], [-0.85, -0.56], [-1.9, 0.5], [-0.85, 0.56]), M.glass);
  // Shelby-style twin stripes over the whole car
  sym(s => {
    const [a, b] = s > 0 ? [0.09, 0.3] : [-0.3, -0.09];
    k.top(body, rect(0.74, 2.46, a, b), M.accent, { off: 0.005, nu: 30, nv: 3 });
    k.top(body, rect(-2.13, -1.92, a, b), M.accent, { off: 0.005, nu: 4, nv: 3 });
    k.top(cab, rect(-0.82, 0.17, a, b), M.accent, { off: 0.005, nu: 16, nv: 3 });
    k.top(cab, rect(-2.0, -1.9, a, b), M.accent, { off: 0.005, nu: 3, nv: 3 });
  });
  k.side(body, rect(-1.9, 2.3, 0.27, 0.34), M.accent, { off: 0.005, nu: 40, nv: 2 });
  // side scoop, shut lines, chrome
  k.side(body, quad([-0.7, 0.51], [-0.36, 0.51], [-0.7, 0.65], [-0.4, 0.65]), M.grille, { off: 0.002 });
  shut(k, body, 0.68, 0.28, 0.93); shut(k, body, -0.76, 0.28, 0.95);
  // front: recessed grille with chrome surround, round headlights, chrome bumper
  const grille = roundRect(-0.6, 0.48, 0.6, 0.82, 0.08);
  k.fascia(grille, 2.45, 1, M.chrome, 0.05, [roundRect(-0.57, 0.5, 0.57, 0.8, 0.07)], 0.01);
  k.fascia(roundRect(-0.57, 0.5, 0.57, 0.8, 0.07), 2.45, 1, M.grille, 0.06, [], 0.004);
  for (let i = 0; i < 6; i++) k.fascia([[-0.56, 0.52 + i * 0.05], [0.56, 0.52 + i * 0.05], [0.56, 0.528 + i * 0.05], [-0.56, 0.528 + i * 0.05]], 2.45, 1, M.gunmetal, 0.02, [], 0.008);
  sym(s => {
    k.fascia(ellipsePts(s * 0.7, 0.72, 0.085, 0.085, 20), 2.45, 1, M.chrome, 0.03, [ellipsePts(s * 0.7, 0.72, 0.07, 0.07, 20)], 0.012);
    k.fascia(ellipsePts(s * 0.7, 0.72, 0.072, 0.072, 20), 2.45, 1, M.lamp, 0.03, [], 0.004);
    k.fascia(ellipsePts(s * 0.44, 0.65, 0.045, 0.045, 14), 2.45, 1, M.amber, 0.03, [], 0.004);
  });
  k.tube([[-0.86, 0.38, 2.3], [-0.8, 0.38, 2.46], [0, 0.38, 2.5], [0.8, 0.38, 2.46], [0.86, 0.38, 2.3]], 0.05, M.chrome, 40, false, 10);
  // rear: black tail panel, triple lamps, gas cap, bumper, exhausts
  k.fascia(roundRect(-0.8, 0.56, 0.8, 0.84, 0.05), -2.16, -1, M.accent2, 0.03);   // tail panel in a deeper shade of the paint
  // big triple-bar lamps in a chrome bezel, with a glow halo
  sym(s => {
    const x0 = s > 0 ? 0.255 : -0.685, x1 = s > 0 ? 0.685 : -0.255;
    k.fascia(roundRect(x0, 0.575, x1, 0.835, 0.04), -2.16, -1, M.chrome, 0.03, [roundRect(x0 + 0.02, 0.595, x1 - 0.02, 0.815, 0.03)], 0.01);
    for (let i = 0; i < 3; i++) k.fascia(roundRect(s * (0.33 + i * 0.14) - 0.06, 0.6, s * (0.33 + i * 0.14) + 0.06, 0.81, 0.025), -2.16, -1, M.tail, 0.03, [], 0.014);
    k.glow(s * 0.47, 0.705, -2.16, 0.8, 0.55, -1);
  });
  k.fascia(ellipsePts(0, 0.7, 0.07, 0.07, 18), -2.16, -1, M.chrome, 0.03, [], 0.012);
  k.tube([[-0.86, 0.42, -2.0], [-0.8, 0.42, -2.18], [0, 0.42, -2.22], [0.8, 0.42, -2.18], [0.86, 0.42, -2.0]], 0.045, M.chrome, 40, false, 10);
  sym(s => k.cyl(0.045, 0.045, 0.2, s * 0.5, 0.3, -2.16, M.chrome, 'z', 14, true));
  k.prof([[-1.1, 0.9], [-1.3, 0.96], [-1.55, 0.99], [-1.56, 1.0], [-1.1, 0.97]], 0.35, 0, M.paint, 0.01);
  k.prof([[1.1, 0.93], [1.65, 0.93], [1.66, 1.0], [1.35, 0.99]], 0.42, 0, M.paint, 0.02); // hood scoop
  k.fascia(roundRect(-0.17, 0.935, 0.17, 0.985, 0.02), 1.66, 1, M.grille, 0.02, [], 0.004);
  k.mirrorPod(0.93, 1.04, 0.62, 0.12, 0.08, 0.12, M.chrome);
  wheelSet(k, body, { ...W, rim: 0.7, style: 'five', rimMat: M.brightChrome, caliper: M.caliperRed });
};

/* ================================================================ Classic roadster
 * Long-bonnet 1960s roadster: 4.45 m long, 1.66 m wide, 2.44 m wheelbase. */
MODELS.classic = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.10, rz: -1.34, fr: 0.33, rr: 0.33, fx: 0.64, rx: 0.64, fw: 0.185, rw: 0.185 };
  const body = k.loft([
    [-2.33, 0.56, 0.42, 0.60, 0.70, 2.6],
    [-2.25, 0.70, 0.34, 0.58, 0.77, 2.8],
    [-1.90, 0.79, 0.27, 0.56, 0.82, 3, 0.02],
    [-1.34, 0.83, 0.23, 0.55, 0.85, 3, 0.04],
    [-0.70, 0.81, 0.22, 0.54, 0.82, 3.2],
    [0.00, 0.81, 0.22, 0.54, 0.81, 3.2],
    [0.40, 0.81, 0.22, 0.54, 0.82, 3.2],
    [1.10, 0.80, 0.23, 0.53, 0.80, 3.2, -0.05],
    [1.70, 0.74, 0.25, 0.49, 0.74, 3, -0.04],
    [2.00, 0.60, 0.28, 0.44, 0.64, 2.7],
    [2.12, 0.42, 0.31, 0.42, 0.55, 2.5],
  ], { arches: [k.arch(W.fz, W.fr, W.fx, W.fw, 0.07), k.arch(W.rz, W.rr, W.rx, W.rw, 0.07)] });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.012);
  // open cockpit with seats, wheel and a chrome-framed screen
  k.top(body, rect(-1.0, 0.36, -0.6, 0.6), M.interior, { off: 0.003, nu: 16, nv: 12 });
  k.tube([[-0.62, 0.81, 0.36], [-0.66, 0.815, -0.4], [-0.5, 0.82, -1.02], [0, 0.82, -1.08], [0.5, 0.82, -1.02], [0.66, 0.815, -0.4], [0.62, 0.81, 0.36]], 0.022, M.leather, 50);
  sym(s => {
    k.ellipsoid(0.2, 0.2, 0.06, s * 0.3, 0.92, -0.74, M.leather, 14).rotation.x = -0.2;
    k.ellipsoid(0.2, 0.05, 0.22, s * 0.3, 0.79, -0.52, M.leather, 14);
  });
  const sw = new THREE.TorusGeometry(0.17, 0.014, 6, 24);
  const swm = k.mesh(sw, M.wood); swm.position.set(0.3, 0.98, 0.12); swm.rotation.x = -0.45;
  k.box(0.02, 0.02, 0.2, 0.3, 0.92, 0.2, M.chrome, -0.45);
  const scr = k.mesh(new THREE.PlaneGeometry(1.26, 0.3), M.glass);
  scr.position.set(0, 0.97, 0.42); scr.rotation.x = -0.55;
  k.tube([[-0.64, 0.82, 0.5], [-0.62, 1.1, 0.33], [0, 1.12, 0.32], [0.62, 1.1, 0.33], [0.64, 0.82, 0.5]], 0.012, M.chrome, 30);
  // bonnet louvres and power bulge edge
  sym(s => { for (let i = 0; i < 5; i++) k.top(body, rect(1.0 + i * 0.07, 1.03 + i * 0.07, s * 0.28, s * 0.44), M.grille, { off: 0.003, nu: 1, nv: 3 }); });
  // covered headlamps, oval mouth with chrome bar, bumperettes
  sym(s => {
    k.top(body, ellipse(1.93, s * 0.47, 0.14, 0.085, s * -0.35), M.lens, { off: 0.004, nu: 8, nv: 20 });
    k.top(body, ellipse(1.94, s * 0.47, 0.055, 0.045, 0), M.chrome, { off: 0.009, nu: 4, nv: 16 });
    k.top(body, ellipse(1.94, s * 0.47, 0.03, 0.025, 0), M.lamp, { off: 0.012, nu: 3, nv: 12 });
  });
  k.fascia(ellipsePts(0, 0.43, 0.3, 0.1, 28), 2.12, 1, M.grille, 0.04);
  k.fascia(ellipsePts(0, 0.43, 0.32, 0.115, 28), 2.12, 1, M.chrome, 0.03, [ellipsePts(0, 0.43, 0.3, 0.1, 28)], 0.004);
  k.box(0.62, 0.02, 0.02, 0, 0.43, 2.13, M.chrome);
  sym(s => {
    k.tube([[s * 0.2, 0.35, 2.1], [s * 0.35, 0.34, 2.08], [s * 0.5, 0.34, 1.98]], 0.02, M.chrome, 12);
    k.tube([[s * 0.3, 0.44, -2.3], [s * 0.5, 0.44, -2.24], [s * 0.66, 0.44, -2.08]], 0.02, M.chrome, 12);
    // round lamps on each rear wing (dome places on +x; mirror for the left side), with a glow
    for (const [z, y, r, h, mat] of [[-2.24, 0.64, 0.075, 0.04, M.tail], [-2.18, 0.53, 0.04, 0.028, M.amber]]) {
      const d = k.dome(body, 'side', z, y, r, r, h, mat);
      if (s < 0) { const n = new THREE.Vector3(0, 1, 0).applyQuaternion(d.quaternion); n.x = -n.x; d.position.x = -d.position.x; d.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), n); }
    }
    k.glow(s * (body.sideX(-2.24, 0.64) - 0.06), 0.64, -2.27, 0.42, 0.34, -1);
    k.cyl(0.028, 0.028, 0.2, s * 0.08, 0.32, -2.28, M.chrome, 'z', 12, true);
  });
  k.mirrorPod(0.0, 1.13, 0.3, 0.14, 0.05, 0.06, M.chrome, false);
  wheelSet(k, body, { ...W, rim: 0.58, style: 'wire', rimMat: M.chrome, caliper: M.caliperBlack });
};

/* ================================================================ Rally car
 * Rally car in gravel trim: 4.23 m long, 1.88 m wide, 2.63 m wheelbase. */
MODELS.rally = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.30, rz: -1.33, fr: 0.34, rr: 0.34, fx: 0.80, rx: 0.80, fw: 0.22, rw: 0.22 };
  const body = k.loft([
    [-2.08, 0.82, 0.42, 0.78, 1.02, 5],
    [-2.02, 0.88, 0.37, 0.76, 1.05, 5],
    [-1.85, 0.925, 0.33, 0.74, 1.06, 5, 0.03],
    [-1.33, 0.955, 0.31, 0.72, 1.06, 5, 0.07],
    [-0.75, 0.885, 0.31, 0.70, 1.05, 5],
    [0.30, 0.88, 0.31, 0.70, 1.04, 5],
    [0.85, 0.89, 0.31, 0.70, 1.02, 5, 0.02],
    [1.30, 0.955, 0.31, 0.70, 0.96, 5, 0.07],
    [1.85, 0.925, 0.31, 0.66, 0.87, 5, 0.03],
    [2.08, 0.87, 0.32, 0.63, 0.81, 5],
    [2.15, 0.77, 0.34, 0.61, 0.78, 5],
  ], { arches: [k.arch(W.fz, W.fr, W.fx, W.fw, 0.06), k.arch(W.rz, W.rr, W.rx, W.rw, 0.06)] });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.02);
  const cab = k.loft([
    [-1.90, 0.58, 0.95, 1.04, 1.08, 3.2],
    [-1.70, 0.63, 0.95, 1.05, 1.2, 3.4],
    [-1.20, 0.69, 0.95, 1.06, 1.36, 3.5],
    [-0.60, 0.72, 0.95, 1.06, 1.445, 3.5],
    [0.05, 0.73, 0.95, 1.05, 1.47, 3.5],
    [0.55, 0.75, 0.95, 1.05, 1.29, 3.5],
    [0.90, 0.78, 0.95, 1.03, 1.04, 3.5],
    [0.95, 0.76, 0.95, 1.03, 1.03, 3.5],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  k.top(cab, quad([0.22, -0.62], [0.91, -0.73], [0.22, 0.62], [0.91, 0.73]), M.glass);
  k.top(cab, quad([0.22, -0.6], [0.34, -0.62], [0.22, 0.6], [0.34, 0.62]), M.gloss, { off: 0.007, nu: 2 });
  k.side(cab, quad([-1.28, 1.08], [0.84, 1.07], [-0.9, 1.34], [0.22, 1.42]), M.glass);
  k.top(cab, quad([-1.85, -0.52], [-1.3, -0.6], [-1.85, 0.52], [-1.3, 0.6]), M.glass);
  // livery: diagonal sweeps, contrasting roof, door plates
  k.side(body, quad([-2.0, 0.35], [0.4, 0.35], [-2.0, 0.62], [-0.6, 0.98]), M.accent, { off: 0.004 });
  k.side(body, quad([-2.0, 0.35], [-0.2, 0.35], [-2.0, 0.5], [-0.9, 0.8]), M.accent2, { off: 0.006 });
  k.side(body, quad([1.2, 0.36], [2.12, 0.36], [1.5, 0.62], [2.12, 0.6]), M.accent, { off: 0.004, nu: 16, nv: 6 });
  k.top(cab, rect(-1.25, 0.25, -0.6, 0.6), M.accent, { off: 0.004 });
  k.side(body, rect(0.62, -0.1, 0.62, 0.9), M.plate, { off: 0.007, nu: 8, nv: 6, keep: true });
  // roof scoop, antennae, wing with tall endplates
  k.prof([[0.05, 1.46], [0.32, 1.465], [0.3, 1.54], [0.08, 1.545]], 0.3, 0, M.gloss, 0.02);
  k.fascia(roundRect(-0.12, 1.475, 0.12, 1.53, 0.015), 0.32, 1, M.grille, 0.02, [], 0.002);
  k.cyl(0.006, 0.006, 0.25, -0.2, 1.58, -0.6, M.gloss, 'y', 6);
  k.foil(0.4, 0.1, 1.74, 0, 1.36, -2.08, 0.1, M.gloss);
  k.foil(0.16, 0.1, 1.74, 0, 1.42, -2.3, 0.45, M.gloss);
  sym(s => k.prof([[-1.85, 1.3], [-2.4, 1.3], [-2.42, 1.48], [-1.98, 1.47]], 0.018, s * 0.87, M.gloss, 0.004));
  sym(s => k.box(0.02, 0.26, 0.2, s * 0.45, 1.2, -1.95, M.gloss));
  // front: small headlights, big grille, canards, splitter, red tow strap
  sym(s => {
    k.fascia([[0.5, 0.66], [0.8, 0.64], [0.78, 0.72], [0.54, 0.735]], 2.15, 1, M.lens, 0.04);
    k.fascia([[0.55, 0.675], [0.76, 0.66], [0.75, 0.675], [0.56, 0.69]], 2.15, 1, M.drl, 0.04, [], 0.012);
    k.side(body, quad([1.96, 0.64], [2.12, 0.63], [1.97, 0.73], [2.11, 0.73]), M.lens, { off: 0.004 });
    k.box(0.3, 0.012, 0.18, s * 0.78, 0.45, 2.1, M.gloss, 0, s * 0.2, s * 0.12);
    k.box(0.012, 0.3, 0.4, s * 0.93, 0.47, -1.85, M.trim);
  });
  k.fascia(roundRect(-0.46, 0.38, 0.46, 0.62, 0.06), 2.15, 1, M.grille, 0.05);
  k.fascia2(roundRect(0.52, 0.38, 0.7, 0.56, 0.04), 2.15, 1, M.grille, 0.05);
  k.plate([[-0.86, 1.95], [0.86, 1.95], [0.82, 2.24], [-0.82, 2.24]], 0.3, 0.025, M.gloss);
  k.plate([[-0.55, 0.8], [0.55, 0.8], [0.6, 2.0], [-0.6, 2.0]], 0.24, 0.02, M.alu);
  k.tube([[-0.12, 0.34, 2.16], [0, 0.3, 2.22], [0.12, 0.34, 2.16]], 0.012, M.caliperRed, 10);
  // mud flaps
  sym(s => { k.box(0.24, 0.26, 0.01, s * 0.80, 0.19, 0.86, M.trim); k.box(0.24, 0.26, 0.01, s * 0.80, 0.19, -1.8, M.trim); });
  // rear
  // tail lamps: one each side (fascia2 mirrors; side patches mirror themselves), wrapping onto the flanks
  k.fascia2([[0.5, 0.86], [0.8, 0.86], [0.82, 0.96], [0.52, 0.97]], -2.08, -1, M.tail, 0.04);
  k.side(body, quad([-2.07, 0.86], [-1.95, 0.86], [-2.07, 0.97], [-1.97, 0.97]), M.tail, { off: 0.004 });
  sym(s => k.glow(s * 0.66, 0.915, -2.08, 0.62, 0.34, -1));
  k.fascia(roundRect(-0.8, 0.42, 0.8, 0.6, 0.04), -2.08, -1, M.gloss, 0.03);
  k.cyl(0.06, 0.06, 0.2, 0.55, 0.42, -2.12, M.alu, 'z', 14, true);
  k.mirrorPod(0.97, 1.1, 0.8, 0.2, 0.1, 0.13, M.accent);
  wheelSet(k, body, { ...W, rim: 0.56, style: 'rally', rimMat: M.whiteRim, caliper: M.caliperRed });
};

/* ================================================================ Group B rally legend
 * 1980s Group B rally car: 4.16 m long, 1.86 m wide, 2.22 m wheelbase. */
MODELS.groupb = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.18, rz: -1.04, fr: 0.33, rr: 0.33, fx: 0.775, rx: 0.775, fw: 0.25, rw: 0.25 };
  const body = k.loft([
    [-2.00, 0.84, 0.38, 0.78, 0.97, 8, 0, 0.03],
    [-1.96, 0.905, 0.33, 0.76, 0.99, 8, 0, 0.03],
    [-1.04, 0.935, 0.30, 0.75, 1.0, 8, 0.02, 0.03],
    [-0.50, 0.87, 0.28, 0.74, 0.98, 8, 0, 0.03],
    [0.55, 0.87, 0.28, 0.74, 0.98, 8, 0, 0.03],
    [1.18, 0.935, 0.28, 0.73, 0.93, 8, 0.02, 0.03],
    [1.85, 0.925, 0.28, 0.72, 0.87, 8, 0, 0.03],
    [2.00, 0.90, 0.28, 0.70, 0.85, 8],
    [2.04, 0.84, 0.30, 0.68, 0.83, 8],
  ], { arches: [k.arch(W.fz, W.fr, W.fx, W.fw, 0.06), k.arch(W.rz, W.rr, W.rx, W.rw, 0.06)], n: 70 });
  k.skin(body, M.paint);
  archLips(k, body, M.paint, 0.022);
  const cab = k.loft([
    [-1.70, 0.66, 0.9, 0.99, 1.02, 4],
    [-1.55, 0.70, 0.9, 1.0, 1.16, 4.5],
    [-1.05, 0.72, 0.9, 1.0, 1.34, 5],
    [-0.10, 0.73, 0.9, 1.0, 1.345, 5],
    [0.25, 0.75, 0.9, 1.0, 1.18, 5],
    [0.60, 0.78, 0.9, 0.99, 0.99, 5],
    [0.64, 0.76, 0.9, 0.985, 0.985, 5],
  ], { n: 32, kb: 22, ka: 3 });
  k.skin(cab, M.paint);
  k.top(cab, quad([-0.02, -0.64], [0.61, -0.74], [-0.02, 0.64], [0.61, 0.74]), M.glass);
  k.side(cab, quad([-1.0, 1.03], [0.55, 1.02], [-1.0, 1.3], [-0.05, 1.31]), M.glass);
  k.side(cab, rect(-0.42, -0.36, 1.02, 1.32), M.gloss, { off: 0.008, nu: 1 });
  k.top(cab, quad([-1.66, -0.55], [-1.12, -0.6], [-1.66, 0.55], [-1.12, 0.6]), M.glass);
  // Rally side bands and door plates
  const stripe = (y0, y1, mat, off) => band(k, body, -1.95, 2.0, y0, y1, mat, { off });
  stripe(0.36, 0.40, M.accent2, 0.005); stripe(0.40, 0.43, M.accent, 0.005); stripe(0.43, 0.46, M.gloss, 0.005);
  k.side(body, rect(0.48, -0.2, 0.52, 0.8), M.plate, { off: 0.007, nu: 8, nv: 6, keep: true });
  shut(k, body, 0.56, 0.3, 0.97); shut(k, body, -0.62, 0.3, 0.98);
  // bonnet vents and roof vent
  sym(s => k.top(body, rect(1.2, 1.55, s * 0.12, s * 0.42), M.grille, { off: 0.003 }));
  k.prof([[-0.5, 1.34], [-0.2, 1.345], [-0.22, 1.39], [-0.45, 1.39]], 0.36, 0, M.paint, 0.015);
  // front: quad rectangular lamps, grille, big shovel splitter with fences
  sym(s => {
    k.fascia(roundRect(s > 0 ? 0.36 : -0.8, 0.62, s > 0 ? 0.8 : -0.36, 0.76, 0.015), 2.04, 1, M.chrome, 0.03);
    k.fascia(roundRect(s > 0 ? 0.38 : -0.58, 0.635, s > 0 ? 0.58 : -0.38, 0.745, 0.01), 2.04, 1, M.lamp, 0.03, [], 0.012);
    k.fascia(roundRect(s > 0 ? 0.6 : -0.78, 0.635, s > 0 ? 0.78 : -0.6, 0.745, 0.01), 2.04, 1, M.lamp, 0.03, [], 0.012);
    k.prof([[1.95, 0.14], [2.26, 0.14], [2.24, 0.34], [2.0, 0.36]], 0.02, s * 0.88, M.paint, 0.004);
  });
  k.fascia(roundRect(-0.34, 0.6, 0.34, 0.78, 0.02), 2.04, 1, M.grille, 0.03);
  k.fascia(roundRect(-0.8, 0.33, 0.8, 0.54, 0.03), 2.04, 1, M.grille, 0.04);
  k.plate([[-0.9, 1.95], [0.9, 1.95], [0.9, 2.26], [-0.9, 2.26]], 0.13, 0.025, M.gloss);
  // rear: full-width tail panel, huge rear wing
  k.fascia(roundRect(-0.84, 0.7, 0.84, 0.86, 0.02), -2.0, -1, M.tail, 0.04);
  k.fascia(roundRect(-0.3, 0.72, 0.3, 0.84, 0.02), -2.0, -1, M.gloss, 0.04, [], 0.012);
  sym(s => k.glow(s * 0.57, 0.78, -2.0, 0.72, 0.34, -1));
  k.fascia(roundRect(-0.84, 0.36, 0.84, 0.5, 0.03), -2.0, -1, M.gloss, 0.03);
  k.cyl(0.06, 0.06, 0.2, -0.5, 0.36, -2.04, M.alu, 'z', 14, true);
  k.foil(0.5, 0.1, 1.82, 0, 1.25, -2.02, 0.16, M.paint);
  sym(s => {
    k.prof([[-1.7, 0.98], [-2.32, 1.1], [-2.3, 1.36], [-1.8, 1.32]], 0.02, s * 0.91, M.paint, 0.004);
    k.box(0.02, 0.24, 0.12, s * 0.5, 1.1, -1.9, M.gloss);
    k.box(0.24, 0.28, 0.01, s * 0.775, 0.19, 0.72, M.gloss); k.box(0.24, 0.28, 0.01, s * 0.775, 0.19, -1.5, M.gloss);
  });
  k.mirrorPod(0.97, 1.08, 0.5, 0.18, 0.1, 0.12);
  wheelSet(k, body, { ...W, rim: 0.62, style: 'six', rimMat: M.alu, caliper: M.caliperRed });
};

/* ================================================================ Open-wheel single-seater
 * Ground-effect open-wheel single-seater: 5.6 m long, 2.0 m wide, 3.6 m wheelbase, 18" wheels. */
MODELS.formula = (k) => {
  const M = k.M;
  k.style = 'arcade';
  const W = { fz: 1.8, rz: -1.8, fr: 0.36, rr: 0.36, fx: 0.80, rx: 0.79, fw: 0.305, rw: 0.405 };
  // survival cell and nose
  const tub = k.loft([
    [-0.95, 0.34, 0.06, 0.5, 0.86, 3],
    [-0.30, 0.40, 0.06, 0.5, 0.72, 3.5],
    [0.50, 0.36, 0.07, 0.5, 0.72, 3.5],
    [1.00, 0.30, 0.10, 0.45, 0.68, 3.2],
    [1.80, 0.20, 0.17, 0.38, 0.58, 3],
    [2.40, 0.13, 0.19, 0.30, 0.42, 2.8],
    [2.85, 0.075, 0.21, 0.26, 0.31, 2.6],
  ], { n: 30, kb: 18, ka: 3 });
  k.skin(tub, M.paint);
  // engine cover and airbox
  const cover = k.loft([
    [-2.35, 0.05, 0.22, 0.3, 0.36, 3],
    [-2.10, 0.10, 0.20, 0.35, 0.45, 3],
    [-1.40, 0.22, 0.20, 0.5, 0.72, 3],
    [-0.70, 0.30, 0.30, 0.62, 0.97, 3],
    [-0.30, 0.20, 0.50, 0.78, 1.0, 3],
    [-0.24, 0.17, 0.52, 0.8, 0.98, 3],
  ], { n: 26, kb: 18, ka: 3 });
  k.skin(cover, M.paint);
  k.fascia(ellipsePts(0, 0.9, 0.11, 0.075, 20), -0.24, 1, M.grille, 0.03);
  // sidepods (downwash style) with inlets
  const pod = k.loft([
    [-1.45, 0.05, 0.14, 0.18, 0.2, 3],
    [-1.20, 0.12, 0.13, 0.25, 0.3, 3],
    [-0.50, 0.23, 0.12, 0.40, 0.55, 4],
    [0.20, 0.26, 0.14, 0.46, 0.64, 4],
    [0.52, 0.23, 0.2, 0.47, 0.63, 4],
    [0.56, 0.21, 0.22, 0.47, 0.62, 4],
  ], { n: 24, kb: 16, ka: 3 });
  sym(s => {
    k.skin(pod, M.paint, s * 0.52);
    k.fascia(roundRect(s * 0.52 - 0.17, 0.3, s * 0.52 + 0.17, 0.58, 0.05), 0.56, 1, M.grille, 0.03);
    k.top(pod, rect(-1.0, 0.3, 0.02, 0.2), M.accent, { off: 0.005, x: s * 0.52, mirror: false });
  });
  // livery stripes on nose and engine cover
  k.top(tub, rect(1.0, 2.86, -0.07, 0.07), M.accent, { off: 0.004, nu: 24, nv: 4 });
  k.top(cover, rect(-2.3, -0.7, -0.06, 0.06), M.accent, { off: 0.004, nu: 20, nv: 4 });
  k.side(cover, quad([-2.2, 0.36], [-1.0, 0.5], [-2.2, 0.44], [-1.0, 0.72]), M.accent2, { off: 0.004, nu: 16, nv: 4 });
  // cockpit, driver, halo, T-cam, fin
  k.top(tub, rect(-0.55, 0.4, -0.27, 0.27), M.grille, { off: 0.003, nu: 12, nv: 10 });
  k.ellipsoid(0.13, 0.14, 0.15, 0, 0.83, -0.2, M.helmet, 20);
  k.ellipsoid(0.132, 0.045, 0.12, 0, 0.845, -0.16, M.glass, 16).rotation.x = 0.15;
  k.box(0.26, 0.03, 0.02, 0, 0.9, -0.1, M.accent);
  k.tube([[-0.4, 0.73, -0.4], [-0.42, 0.9, -0.15], [-0.32, 0.96, 0.18], [0, 0.97, 0.32], [0.32, 0.96, 0.18], [0.42, 0.9, -0.15], [0.4, 0.73, -0.4]], 0.035, M.carbon, 48, false, 10);
  k.tube([[0, 0.97, 0.32], [0, 0.88, 0.52], [0, 0.72, 0.6]], 0.03, M.carbon, 12, false, 8);
  k.box(0.1, 0.05, 0.12, 0, 1.02, -0.3, M.caliperYellow);
  k.prof([[-0.7, 0.96], [-2.2, 0.44], [-2.3, 0.62], [-1.4, 0.82], [-0.75, 0.99]], 0.012, 0, M.paint, 0.003);
  k.decal(0.3, 0.2, 0.012, 0.74, -1.55, M.num, 'x', 1); k.decal(0.3, 0.2, -0.012, 0.74, -1.55, M.num, 'x', -1);
  k.decal(0.16, 0.16, 0, 0.44, 2.4, M.num, 'y', 1, -0.2);
  // mirrors on stalks
  sym(s => { k.ellipsoid(0.08, 0.04, 0.05, s * 0.5, 0.72, 0.42, M.paint, 12); k.box(0.2, 0.015, 0.03, s * 0.38, 0.7, 0.42, M.carbon); });
  // floor with edge wings
  k.plate([[-0.62, 1.05], [0.62, 1.05], [0.82, 0.5], [0.9, -1.2], [0.62, -1.45], [0.62, -2.15], [-0.62, -2.15], [-0.62, -1.45], [-0.9, -1.2], [-0.82, 0.5]], 0.04, 0.025, M.trim);
  k.plate([[-0.5, -2.15], [0.5, -2.15], [0.5, -2.4], [-0.5, -2.4]], 0.08, 0.02, M.trim);
  for (let i = -2; i <= 2; i++) k.box(0.01, 0.22, 0.55, i * 0.22, 0.18, -2.15, M.carbon);
  // front wing: four elements sweeping up to the nose, endplates
  const fw = [[0.34, 0.07, 2.72, 0.12, 0.0], [0.2, 0.12, 2.52, 0.2, 0.25], [0.16, 0.17, 2.4, 0.26, 0.45], [0.12, 0.22, 2.3, 0.31, 0.65]];
  sym(s => {
    for (const [chord, t, z, y, a] of fw) k.foil(chord, t * 0.9, 0.78, s * 0.56, y, z, a, a > 0.5 ? M.paint : M.carbon);
    k.prof([[2.25, 0.06], [2.95, 0.06], [2.95, 0.16], [2.6, 0.3], [2.3, 0.3]], 0.015, s * 0.96, M.carbon, 0.003);
  });
  k.foil(0.34, 0.07, 0.4, 0, 0.1, 2.75, 0.0, M.carbon);
  // rear wing, beam wing, pylon, rain light
  k.foil(0.36, 0.1, 1.0, 0, 0.83, -2.4, 0.12, M.carbon);
  k.foil(0.18, 0.1, 1.0, 0, 0.93, -2.58, 0.5, M.paint);
  k.foil(0.2, 0.1, 0.9, 0, 0.4, -2.35, 0.2, M.carbon);
  sym(s => k.prof([[-2.22, 0.62], [-2.7, 0.66], [-2.74, 0.98], [-2.6, 1.02], [-2.26, 1.0], [-2.2, 0.9]], 0.015, s * 0.5, M.paint, 0.003));
  k.prof([[-2.2, 0.3], [-2.45, 0.3], [-2.5, 0.8], [-2.35, 0.82]], 0.02, 0, M.carbon, 0.004);
  // rain light: a bright bar on the crash structure, with a glow
  k.box(0.18, 0.08, 0.02, 0, 0.3, -2.43, M.tail);
  k.glow(0, 0.3, -2.43, 0.5, 0.36, -1);
  // suspension: wishbones and push/pull rods
  sym(s => {
    for (const [z0, zw] of [[1.9, 1.8], [-1.6, -1.8]]) {
      const x0 = s * 0.2, x1 = s * 0.62;
      k.tube([[x0, 0.25, z0 + 0.2], [x1, 0.28, zw]], 0.018, M.carbon, 2, false, 6);
      k.tube([[x0, 0.25, z0 - 0.2], [x1, 0.28, zw]], 0.018, M.carbon, 2, false, 6);
      k.tube([[x0, 0.5, z0 + 0.15], [x1, 0.5, zw]], 0.016, M.carbon, 2, false, 6);
      k.tube([[x0, 0.5, z0 - 0.15], [x1, 0.5, zw]], 0.016, M.carbon, 2, false, 6);
      k.tube([[x0, 0.55, z0], [x1, 0.3, zw]], 0.014, M.carbon, 2, false, 6);
    }
    // wheel-wake deflectors over the front tyres
    const d = new THREE.TorusGeometry(0.42, 0.012, 4, 20, Math.PI * 0.55);
    d.rotateY(Math.PI / 2);
    const dm = k.mesh(d, M.carbon); dm.position.set(s * 0.8, 0.36, 1.8); dm.rotation.x = -Math.PI * 0.05;
  });
  wheelSet(k, null, { ...W, rim: 0.635, style: 'f1', rimMat: M.blackRim, caliper: M.caliperBlack, band: M.pirelliRed, accentMat: M.accent });
};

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
  const c = new THREE.Color(color);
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
  // when it is ready, and fall through to the procedural car when it is not
  // (preload still running, or the file failed to load). The GLB body is
  // re-tinted to `color` in the shader (see applyGlbPaint in glbcars.js);
  // their meshes already cast shadows, so no shadow proxy is needed.
  if (isGlbShape(shape)) {
    const glb = buildGlbCarMesh(shape, color);
    if (glb) return glb;
  }
  const g = template(shape, quality).clone(true);
  const roles = new Set();
  g.traverse((o) => { if (o.isMesh) for (const mm of [].concat(o.material)) if (mm?.userData?.role) roles.add(mm.userData.role); });
  const mats = instanceMaterials(color, g.userData.style, roles);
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
  g.userData = { wheels, frontWheels, body, brakeLights, roleMaterials: allRoleMats };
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
