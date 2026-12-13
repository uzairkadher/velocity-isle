// Car-to-car crashes as rigid bodies in the ground plane.
//
// Each car is a box (its footprint) with a mass m and a yaw moment of inertia
// I = m (hl² + hw²) / 3, so *where* it is hit matters as much as how hard: a hit
// through the centre of mass mostly shoves it, a hit on a corner spins it (the PIT
// manoeuvre), and a glancing blow scrapes along the side and keeps most of its speed.
//
// Detection: separating axes of the two boxes. The axis of least overlap gives the
// contact normal n (pointing from A to B) and the penetration; the contact point P
// is the corner of one box that is deepest inside the other (the midpoint when two
// corners are level: side-to-side or nose-to-nose).
//
// Response, with r = P - centre and r⊥ = (-r.z, r.x) (the direction P moves when the
// car yaws: yawRate > 0 turns the nose right, as in car.js):
//   velocity of P            vP = v + ω r⊥
//   closing speed            vn = (vP_B - vP_A) · n           (< 0: approaching)
//   effective inverse mass   K  = 1/mA + 1/mB + (r⊥A·n)²/IA + (r⊥B·n)²/IB
//   normal impulse           jn = -(1 + e) vn / K
//   friction impulse         jt = clamp(-vt / Kt, -μ jn, μ jn)  along the sliding direction t
//   applied                  v_B += J / mB,  ω_B += (r⊥B·J) / IB  (and minus for A)
// Restitution e drops with the closing speed (panels crumple and soak up the energy):
// e = 0.08 + 0.37 exp(-|vn| / 8): a parking-speed nudge bounces, a big hit mostly
// sticks. Each car's ΔV = |J| / m is the crash severity, the number crash tests use.

/** Mass (kg) and half-footprint (m) per body shape; traffic carries a driver and passengers. */
const SPEC = {
  classic: { m: 1900, hl: 2.2, hw: 1.23 },   // Metro Van
  raiden: { m: 2400, hl: 2.6, hw: 1.11 },    // Ridge Pickup
  muscle: { m: 1350, hl: 2.15, hw: 1.07 },   // Gravel Hatch
  pony: { m: 1800, hl: 2.5, hw: 1.17 },      // Thunder Coupe
  rally: { m: 1900, hl: 2.65, hw: 1.1 },     // Patrol Interceptor
  groupb: { m: 900, hl: 1.95, hw: 1.31 },    // Sand Viper buggy
  mamba: { m: 1100, hl: 2.2, hw: 0.87 },     // Coast Roadster
  super: { m: 2600, hl: 2.8, hw: 0.8 },      // Regal Limo
  kaze: { m: 4200, hl: 2.5, hw: 1.58 },      // Titan Monster
  v12: { m: 1450, hl: 2.3, hw: 1.43 },       // Apex GT
  centro: { m: 1300, hl: 2.35, hw: 1.08 },   // Zenith Hyper
  formula: { m: 800, hl: 2.8, hw: 1.06 },    // Velocity GP
  // Traffic vehicles (Polyfork + Kenney): the bus and truck are much heavier.
  townCar: { m: 1600, hl: 2.3, hw: 0.95 },
  yellowCab: { m: 1600, hl: 2.3, hw: 0.95 },
  police: { m: 1750, hl: 2.4, hw: 0.98 },
  cityBus: { m: 9000, hl: 5.5, hw: 1.1 },
  deliveryTruck: { m: 4200, hl: 3.0, hw: 1.25 },
  suvLuxury: { m: 2100, hl: 2.35, hw: 0.95 },
  van: { m: 2200, hl: 2.5, hw: 1.0 },
};
const DEFAULT = { m: 1350, hl: 2.2, hw: 0.93 };
const MU = 0.35;            // body panel on body panel

export function specOf(shape, extraMass = 0) {
  const s = Object.hasOwn(SPEC, shape) ? SPEC[shape] : DEFAULT; // '__proto__' is not a shape
  const m = Math.max(100, s.m + (Number.isFinite(extraMass) ? extraMass : 0)); // m/I <= 0 would NaN every velocity resolve touches
  return { m, I: (m * (s.hl * s.hl + s.hw * s.hw)) / 3, hl: s.hl, hw: s.hw };
}

/** Camera shake for a hit, from the car's ΔV (m/s): a nudge barely moves it, a 50 km/h ΔV shakes hard. */
export function crashShake(dv) { return Math.min(0.8, 0.05 + dv * 0.045); }

/** Restitution for a closing speed (m/s). */
export function restitution(vn) { return 0.08 + 0.37 * Math.exp(-Math.abs(vn) / 8); }

// Scratch corner buffers: contact() runs per near pair per substep, so it
// must not allocate arrays/objects per call (only the result object).
const _pts = new Float64Array(8), _ref = new Float64Array(8);
function cornersInto(b, fx, fz, rx, rz, out) {
  // four explicit corners, same order as the old [1,-1]x[1,-1] loop, but
  // no array literals per call (W1-6)
  const fxh = fx * b.hl, fzh = fz * b.hl, rxw = rx * b.hw, rzw = rz * b.hw;
  out[0] = b.x + fxh + rxw; out[1] = b.z + fzh + rzw;
  out[2] = b.x + fxh - rxw; out[3] = b.z + fzh - rzw;
  out[4] = b.x - fxh + rxw; out[5] = b.z - fzh + rzw;
  out[6] = b.x - fxh - rxw; out[7] = b.z - fzh - rzw;
}

/**
 * Contact between two bodies { x, z, h (heading), hl, hw }, or null when they do not
 * overlap. Returns { nx, nz (A→B), pen, px, pz }.
 */
export function contact(A, B) {
  const dx = B.x - A.x, dz = B.z - A.z;
  if (!Number.isFinite(dx + dz + A.h + B.h + A.hl + A.hw + B.hl + B.hw) || A.hl <= 0 || A.hw <= 0 || B.hl <= 0 || B.hw <= 0) return null; // NaN must not spread
  const reach = Math.hypot(A.hl, A.hw) + Math.hypot(B.hl, B.hw);
  if (dx * dx + dz * dz > reach * reach) return null;
  const afx = Math.sin(A.h), afz = Math.cos(A.h), arx = -afz, arz = afx;
  const bfx = Math.sin(B.h), bfz = Math.cos(B.h), brx = -bfz, brz = bfx;
  let bestPen = Infinity, nx = 0, nz = 0, owner = 0;
  for (let axis = 0; axis < 4; axis++) {
    const ux = axis === 0 ? afx : axis === 1 ? arx : axis === 2 ? bfx : brx;
    const uz = axis === 0 ? afz : axis === 1 ? arz : axis === 2 ? bfz : brz;
    const rA = A.hl * Math.abs(afx * ux + afz * uz) + A.hw * Math.abs(arx * ux + arz * uz);
    const rB = B.hl * Math.abs(bfx * ux + bfz * uz) + B.hw * Math.abs(brx * ux + brz * uz);
    const d = dx * ux + dz * uz;
    const o = rA + rB - Math.abs(d);
    if (o <= 0) return null;                       // a separating axis: no contact
    if (o < bestPen) { const sg = d < 0 ? -1 : 1; bestPen = o; nx = ux * sg; nz = uz * sg; owner = axis < 2 ? 0 : 1; }
  }
  // the deepest corner: one of B's inside A's face, or one of A's inside B's face
  if (owner === 0) cornersInto(B, bfx, bfz, brx, brz, _pts); else cornersInto(A, afx, afz, arx, arz, _pts);
  const sgn = owner === 0 ? 1 : -1;               // B's corners: least along n; A's: most along n
  let lo = Infinity;
  for (let i = 0; i < 8; i += 2) lo = Math.min(lo, sgn * (_pts[i] * nx + _pts[i + 1] * nz));
  let px = 0, pz = 0, levelN = 0, ia = Infinity, ib = -Infinity;
  const tx = -nz, tz = nx;
  for (let i = 0; i < 8; i += 2) {
    if (sgn * (_pts[i] * nx + _pts[i + 1] * nz) < lo + 0.12) {
      px += _pts[i]; pz += _pts[i + 1]; levelN++;
      const v = _pts[i] * tx + _pts[i + 1] * tz; if (v < ia) ia = v; if (v > ib) ib = v;
    }
  }
  px /= levelN; pz /= levelN;
  if (levelN === 2) {
    // face on face (a rear-end, nose to nose, side by side): the contact is the middle of
    // the stretch where the two faces overlap, so an offset hit still has its lever arm
    if (owner === 0) cornersInto(A, afx, afz, arx, arz, _ref); else cornersInto(B, bfx, bfz, brx, brz, _ref);
    let hiN = -Infinity;
    for (let i = 0; i < 8; i += 2) hiN = Math.max(hiN, -sgn * (_ref[i] * nx + _ref[i + 1] * nz));
    let ra = Infinity, rb = -Infinity, faceN = 0;
    for (let i = 0; i < 8; i += 2) {
      if (-sgn * (_ref[i] * nx + _ref[i + 1] * nz) > hiN - 0.12) {
        faceN++; const v = _ref[i] * tx + _ref[i + 1] * tz; if (v < ra) ra = v; if (v > rb) rb = v;
      }
    }
    if (faceN !== 2) { ra = ia; rb = ib; }
    const lo2 = Math.max(ia, ra), hi2 = Math.min(ib, rb);
    const mid = lo2 <= hi2 ? (lo2 + hi2) / 2 : (ia + ib) / 2;
    const cur = px * tx + pz * tz;
    px += tx * (mid - cur); pz += tz * (mid - cur);
  }
  return { nx, nz, pen: bestPen, px, pz };
}

/**
 * Exchange impulses between two bodies { x, z, h, vx, vz, w, m, I } at a contact, in
 * place, and push them apart (by inverse mass). Returns the crash numbers, or null
 * when the cars are already separating.
 */
export function resolve(A, B, c) {
  if (!c || !Number.isFinite(c.pen + c.nx + c.nz + c.px + c.pz)) return null;
  if (!(A.m > 0) || !(B.m > 0) || !(A.I > 0) || !(B.I > 0) || !Number.isFinite(A.m + B.m + A.I + B.I + A.vx + A.vz + A.w + B.vx + B.vz + B.w)) return null;
  const iA = 1 / A.m, iB = 1 / B.m, iIA = 1 / A.I, iIB = 1 / B.I;
  // Separate the overlap, the lighter car moving more. Cap one step's
  // separation: at top speed a discrete step can land deep inside the other
  // box, and depenetrating it all at once is a visible teleport; the rest
  // separates over the next frames.
  const pen = Math.min(c.pen, 1.0);
  const share = iA / (iA + iB);
  A.x -= c.nx * pen * share; A.z -= c.nz * pen * share;
  B.x += c.nx * pen * (1 - share); B.z += c.nz * pen * (1 - share);

  const rAx = c.px - A.x, rAz = c.pz - A.z, rBx = c.px - B.x, rBz = c.pz - B.z;
  const pAx = -rAz, pAz = rAx, pBx = -rBz, pBz = rBx;       // r⊥
  const vAx = A.vx + A.w * pAx, vAz = A.vz + A.w * pAz;
  const vBx = B.vx + B.w * pBx, vBz = B.vz + B.w * pBz;
  const rvx = vBx - vAx, rvz = vBz - vAz;
  const vn = rvx * c.nx + rvz * c.nz;
  if (vn >= 0) return null;

  const e = restitution(vn);
  const an = pAx * c.nx + pAz * c.nz, bn = pBx * c.nx + pBz * c.nz;
  const K = iA + iB + an * an * iIA + bn * bn * iIB;
  const jn = (-(1 + e) * vn) / K;

  // friction along the direction the contact points slide past each other
  let tx = rvx - vn * c.nx, tz = rvz - vn * c.nz;
  const vt = Math.hypot(tx, tz);
  let jt = 0;
  if (vt > 1e-3) {
    tx /= vt; tz /= vt;
    const at = pAx * tx + pAz * tz, bt = pBx * tx + pBz * tz;
    const Kt = iA + iB + at * at * iIA + bt * bt * iIB;
    jt = Math.max(-MU * jn, Math.min(MU * jn, -vt / Kt));
  } else { tx = 0; tz = 0; }

  const Jx = c.nx * jn + tx * jt, Jz = c.nz * jn + tz * jt;
  A.vx -= Jx * iA; A.vz -= Jz * iA; A.w -= (pAx * Jx + pAz * Jz) * iIA;
  B.vx += Jx * iB; B.vz += Jz * iB; B.w += (pBx * Jx + pBz * Jz) * iIB;
  const J = Math.hypot(Jx, Jz);
  return {
    closing: -vn, e, impulse: J,
    dvA: J * iA, dvB: J * iB,                                   // each car's change of speed (m/s)
    dwA: Math.abs(pAx * Jx + pAz * Jz) * iIA, dwB: Math.abs(pBx * Jx + pBz * Jz) * iIB,   // and of yaw rate (rad/s)
    // kinetic energy turned into bent metal and heat: ½ μ (1 - e²) vn², μ the reduced mass along n
    energy: 0.5 * (1 / K) * (1 - e * e) * vn * vn,
  };
}

// ------------------------------------------------------------ Car (physics) bodies
/** A crash body for a physics Car (see car.js). */
export function carBody(car, out) {
  if (!car._crash) car._crash = specOf(car.shape);
  const s = car._crash;
  const b = out || {};
  b.x = car.pos.x; b.z = car.pos.z; b.h = car.heading; b.vx = car.vel.x; b.vz = car.vel.z;
  b.w = car.yawRate; b.m = s.m; b.I = s.I; b.hl = s.hl; b.hw = s.hw;
  return b;
}

/**
 * Write a body back to its Car after a crash: the new velocity in the car's own frame,
 * the yaw rate the hit gave it, and (for a hard or off-centre hit) the rear tyres let
 * go for a moment so the spin plays out instead of the grip model straightening it.
 */
export function applyToCar(car, b, dv, dw) {
  car.pos.x = b.x; car.pos.z = b.z;
  car.vel.x = b.vx; car.vel.z = b.vz;
  const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
  car.vf = b.vx * fx + b.vz * fz;
  car.vr = b.vx * -fz + b.vz * fx;
  car.yawRate = b.w;
  car.carHit = Math.max(car.carHit, dv);
  const spin = Math.min(1, dw / 1.2 + Math.max(0, dv - 4) / 10);
  if (spin > 0.45) {          // racing-pack rubbing stays a nudge
    car.slide = Math.max(car.slide, spin);
    car.spinTime = Math.max(car.spinTime || 0, 0.25 + 0.9 * spin);
  }
}

/** Collide two physics Cars; returns the crash numbers or null. */
const _bodyA = {}, _bodyB = {}; // scratch: collideCars is not re-entrant
export function collideCars(a, b) {
  const A = carBody(a, _bodyA), B = carBody(b, _bodyB);
  const c = contact(A, B);
  if (!c) return null;
  const r = resolve(A, B, c);
  if (!r) { a.pos.x = A.x; a.pos.z = A.z; b.pos.x = B.x; b.pos.z = B.z; return null; }
  applyToCar(a, A, r.dvA, r.dwA);
  applyToCar(b, B, r.dvB, r.dwB);
  return r;
}
