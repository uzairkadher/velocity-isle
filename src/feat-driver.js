// feat-driver.js — procedural low-poly driver (13 Dec systems pass).
// No model source: torso/arms/head/helmet from primitives, ~18 meshes,
// shared geometry, per-instance materials (the silhouette depth trick
// toggles material state, so materials must not be shared between cars).
//
// Closed cars: the body is one opaque mesh with painted-on glass, so a
// real interior driver would be fully occluded. The driver therefore
// renders as a silhouette: depthFunc GreaterDepth + depthWrite off +
// renderOrder after the body draws it ONLY where bodywork is already in
// front of it. GreaterDepth alone cannot tell glass from door/rear
// panels (the silhouette painted over the cab flank and through the
// rear), so the silhouette is also clipped in the shader to the glass
// band (above the window sill, inside the cabin z-range) and gated by
// view angle: from behind the car it switches off entirely (normal
// depth, occluded by the body, as a chase camera should see). Open
// cars (roadster, buggy, formula) and the cockpit camera use normal
// depth; in cockpit the torso/seat/arms hide so only wheel + hands
// show. Hidden beyond 35 m from camera.
//
// Hands sit at 9-and-3 as children of the steering-wheel group, so they
// track steering exactly; forearms are re-aimed shoulder->hand each
// frame. Head roll/pitch is damped against lateral/longitudinal G,
// clamped to +-4 degrees. Feet: two shoe boxes on the pedals, cheap and
// visible in open cars / cockpit; skipped on low quality.
import * as THREE from 'three';
import { MINT_CARS } from './glbcars.js';

const clamp = THREE.MathUtils.clamp;
const OPEN = new Set(['mamba', 'groupb', 'formula']);       // open cockpit: normal depth
const HELMET = new Set(['formula', 'groupb', 'muscle']);    // full helmet classes
// Seat/eye anchors per shape (car local: nose +Z, ground y=0). x is the
// driver's seat centre (screen-left from the chase camera), eye is the
// cockpit camera point just forward of the headrest.
const SEAT = {
  classic: { x: 0.38, hipY: 0.95, hipZ: 0.32, eyeY: 1.62, eyeZ: 0.19 },
  raiden: { x: 0.40, hipY: 0.92, hipZ: 0.30, eyeY: 1.58, eyeZ: 0.18 },
  muscle: { x: 0.38, hipY: 0.62, hipZ: -0.05, eyeY: 1.22, eyeZ: -0.18 },
  pony: { x: 0.38, hipY: 0.58, hipZ: -0.10, eyeY: 1.16, eyeZ: -0.24 },
  rally: { x: 0.38, hipY: 0.66, hipZ: 0.05, eyeY: 1.28, eyeZ: -0.08 },
  groupb: { x: 0.34, hipY: 0.62, hipZ: -0.25, eyeY: 1.24, eyeZ: -0.38 },
  mamba: { x: 0.34, hipY: 0.52, hipZ: -0.30, eyeY: 1.08, eyeZ: -0.44 },
  super: { x: 0.30, hipY: 0.48, hipZ: -0.55, eyeY: 0.98, eyeZ: -0.68 },
  kaze: { x: 0.40, hipY: 1.55, hipZ: 0.08, eyeY: 2.35, eyeZ: -0.05 },
  v12: { x: 0.36, hipY: 0.48, hipZ: -0.35, eyeY: 1.02, eyeZ: -0.48 },
  centro: { x: 0.34, hipY: 0.46, hipZ: -0.40, eyeY: 0.96, eyeZ: -0.54 },
  formula: { x: 0, hipY: 0.42, hipZ: -0.55, eyeY: 0.92, eyeZ: -0.72 },
};
export const seatAnchor = (shape) => SEAT[shape] || SEAT.pony;
export const isOpenCockpit = (shape) => OPEN.has(shape);

const GEO = {};
function geo(key, make) {
  if (!GEO[key]) { GEO[key] = make(); GEO[key].userData.shared = true; }
  return GEO[key];
}

/**
 * Build the driver group for a car shape. Parent it to the car mesh root.
 * Returns { group, update(car, camera, dt, mode), dispose() } where mode
 * is 'chase' | 'cockpit'.
 */
export function buildDriver(shape, quality = 'high') {
  const seat = seatAnchor(shape);
  const dims = MINT_CARS[shape]?.dims || { W: 2, H: 1.5, L: 4.6 };
  const helmet = HELMET.has(shape);
  const suit = shape === 'formula' ? 0xc8102e : 0x1d2733;
  const mats = [];
  // Silhouette glass-band clip (see header). Band in car-local metres:
  // x = window sill, y = roof, z/w = cabin z-range. uCarInv maps world
  // -> car local and is refreshed in update() while the silhouette is on.
  const silUniforms = {
    uSil: { value: 0 },
    uSilBand: { value: new THREE.Vector4(seat.hipY + 0.42, dims.H * 0.98, seat.hipZ - 0.55, seat.hipZ + 0.45) },
    uCarInv: { value: new THREE.Matrix4() },
  };
  const mat = (color, rough = 0.75, metal = 0.05, extra = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, envMapIntensity: 0.5, ...extra });
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, silUniforms);
      sh.vertexShader = 'varying vec3 vDriverWorld;\n' + sh.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\n  vDriverWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = ('varying vec3 vDriverWorld;\nuniform float uSil;\nuniform vec4 uSilBand;\nuniform mat4 uCarInv;\n'
        + sh.fragmentShader).replace('#include <map_fragment>', `
        if (uSil > 0.5) {
          vec3 cl = (uCarInv * vec4(vDriverWorld, 1.0)).xyz;
          if (cl.y < uSilBand.x || cl.y > uSilBand.y || cl.z < uSilBand.z || cl.z > uSilBand.w) discard;
        }
        #include <map_fragment>`);
    };
    m.customProgramCacheKey = () => 'driver-sil-clip-v1';
    mats.push(m); return m;
  };
  const suitMat = mat(suit, 0.85), skinMat = mat(0xc98d64, 0.7), darkMat = mat(0x14161a, 0.6);
  const helmetMat = mat(shape === 'formula' ? 0xf2f3f5 : 0x2456c8, 0.22, 0.35);
  // Iridium visor for the formula car, smoked visor for other helmets.
  const visorMat = mat(shape === 'formula' ? 0x7a3b8c : 0x10151c, 0.08, 0.9,
    shape === 'formula' ? { emissive: 0x2a1050, emissiveIntensity: 0.7 } : {});

  const group = new THREE.Group();
  group.name = 'driver';
  // Scale the driver to the cabin (a fixed-size torso pokes through the
  // roof of low cars), but pivot the scale at the hip: the parts below
  // are placed at absolute seat-anchor coordinates, so scaling the group
  // about the origin also scaled the seat position itself (x1.2 on the
  // monster/van pushed the driver out through the cab flank and the
  // torso in front of the cockpit eye). Offset by seat*(1-s) keeps the
  // hip exactly on the anchor at any scale. Cap at 1.0: the driver is
  // human-sized even in the tall monster cab.
  const driverScale = clamp(dims.H / 1.8, 0.7, 1.0);
  group.scale.setScalar(driverScale);
  group.position.set(seat.x * (1 - driverScale), seat.hipY * (1 - driverScale), seat.hipZ * (1 - driverScale));
  const cockpitHide = []; // torso/seat/arms: hidden from the cockpit eye
  const add = (parent, g, m, x, y, z) => {
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = false; mesh.receiveShadow = false;
    parent.add(mesh); return mesh;
  };

  // Seat + headrest (reads as interior through the glass).
  const seatBack = add(group, geo('seatBack', () => new THREE.BoxGeometry(0.52, 0.78, 0.14)), darkMat, seat.x, seat.hipY + 0.34, seat.hipZ - 0.30);
  seatBack.rotation.x = -0.16;
  cockpitHide.push(seatBack,
    add(group, geo('seatBase', () => new THREE.BoxGeometry(0.52, 0.12, 0.52)), darkMat, seat.x, seat.hipY - 0.04, seat.hipZ - 0.02),
    add(group, geo('headrest', () => new THREE.BoxGeometry(0.30, 0.20, 0.12)), darkMat, seat.x, seat.hipY + 0.82, seat.hipZ - 0.36));

  // Torso (tapered cylinder) + shoulders, leaning slightly back.
  const torso = new THREE.Group();
  torso.position.set(seat.x, seat.hipY, seat.hipZ);
  torso.rotation.x = -0.14;
  group.add(torso);
  cockpitHide.push(torso); // incl. head/straps/upper arms
  add(torso, geo('torso', () => new THREE.CylinderGeometry(0.20, 0.16, 0.58, 10)), suitMat, 0, 0.30, 0).scale.z = 0.72;
  add(torso, geo('shoulders', () => new THREE.SphereGeometry(0.21, 10, 8)), suitMat, 0, 0.56, 0).scale.set(1.25, 0.62, 0.8);
  // Harness straps.
  for (const sx of [-1, 1]) {
    const strap = add(torso, geo('strap', () => new THREE.BoxGeometry(0.07, 0.52, 0.02)), mat(0xe01a12, 0.8), sx * 0.09, 0.34, 0.145);
    strap.rotation.z = sx * 0.18;
  }

  // Head group (roll/pitch damped in update).
  const head = new THREE.Group();
  head.position.set(0, 0.72, 0.02);
  torso.add(head);
  if (helmet) {
    add(head, geo('helmet', () => new THREE.SphereGeometry(0.145, 14, 11)), helmetMat, 0, 0.06, 0).scale.set(0.92, 1.05, 1.08);
    const visor = add(head, geo('visor', () => new THREE.SphereGeometry(0.148, 14, 8, -0.85, 1.7, 1.05, 0.75)), visorMat, 0, 0.06, 0.012);
    visor.rotation.y = Math.PI / 2; visor.scale.set(0.92, 1.05, 1.08);
    add(head, geo('helmetStripe', () => new THREE.BoxGeometry(0.07, 0.02, 0.30)), mat(0xc8102e, 0.3), 0, 0.205, -0.01);
  } else {
    add(head, geo('head', () => new THREE.SphereGeometry(0.125, 12, 10)), skinMat, 0, 0.05, 0).scale.set(0.9, 1.08, 0.98);
    add(head, geo('cap', () => new THREE.SphereGeometry(0.132, 12, 7, 0, Math.PI * 2, 0, 1.25)), mat(0xff6a00, 0.8), 0, 0.075, -0.008);
    add(head, geo('capPeak', () => new THREE.BoxGeometry(0.16, 0.015, 0.11)), mat(0xff6a00, 0.8), 0, 0.115, 0.15);
  }

  // Steering wheel: rim + spokes + hub, tilted like a road car (near
  // vertical in the formula car). Hands are children at 9-and-3.
  const wheelR = shape === 'formula' ? 0.16 : 0.19;
  const wheel = new THREE.Group();
  wheel.position.set(seat.x, seat.hipY + 0.42, seat.hipZ + 0.48);
  wheel.rotation.x = shape === 'formula' ? -0.25 : -0.42;
  group.add(wheel);
  const wheelSpin = new THREE.Group();
  wheel.add(wheelSpin);
  add(wheelSpin, geo(`rim${wheelR}`, () => new THREE.TorusGeometry(wheelR, 0.022, 8, 24)), darkMat, 0, 0, 0);
  for (const a of [Math.PI, 0, -Math.PI / 2]) {
    const spoke = add(wheelSpin, geo(`spoke${wheelR}`, () => new THREE.BoxGeometry(wheelR, 0.035, 0.03)), darkMat,
      Math.cos(a) * wheelR / 2, Math.sin(a) * wheelR / 2, 0);
    spoke.rotation.z = a;
  }
  add(wheelSpin, geo('hub', () => new THREE.CylinderGeometry(0.055, 0.055, 0.05, 12)), darkMat, 0, 0, 0).rotation.x = Math.PI / 2;
  const hands = [];
  for (const sx of [-1, 1]) {
    const hand = add(wheelSpin, geo('hand', () => new THREE.SphereGeometry(0.05, 9, 7)),
      helmet ? mat(0xe01a12, 0.8) : skinMat, sx * wheelR, 0, 0);
    hand.scale.set(0.8, 1.15, 1.25);
    hands.push(hand);
  }
  // Column down to the dash.
  const column = add(group, geo('column', () => new THREE.CylinderGeometry(0.03, 0.03, 0.42, 8)), darkMat,
    seat.x, seat.hipY + 0.36, seat.hipZ + 0.66);
  column.rotation.x = 1.15;

  // Arms: upper arm fixed to torso, forearm re-aimed at the hand.
  const arms = [];
  for (const sx of [-1, 1]) {
    const upper = add(torso, geo('upperArm', () => new THREE.CylinderGeometry(0.055, 0.048, 0.34, 8)), suitMat, sx * 0.27, 0.40, 0.06);
    upper.rotation.z = sx * 0.5; upper.rotation.x = -0.55;
    const fore = new THREE.Mesh(geo('foreArm', () => new THREE.CylinderGeometry(0.045, 0.04, 1, 8)), suitMat);
    fore.castShadow = false;
    group.add(fore);
    cockpitHide.push(fore); // passes centimetres from the cockpit eye
    arms.push({ fore, sx });
  }
  // Legs + feet on pedals (high tier / open cars; hidden inside closed
  // bodies anyway, so skip the meshes on low).
  if (quality !== 'low' || OPEN.has(shape)) {
    for (const sx of [-1, 1]) {
      const thigh = add(group, geo('thigh', () => new THREE.CylinderGeometry(0.075, 0.065, 0.46, 8)), suitMat,
        seat.x + sx * 0.13, seat.hipY - 0.02, seat.hipZ + 0.28);
      thigh.rotation.x = Math.PI / 2 - 0.18;
      const shoe = add(group, geo('shoe', () => new THREE.BoxGeometry(0.09, 0.06, 0.24)), darkMat,
        seat.x + sx * 0.13, Math.max(0.16, seat.hipY - 0.34), seat.hipZ + 0.62);
      shoe.rotation.x = -0.5;
      cockpitHide.push(thigh, shoe);
    }
  }

  const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion();
  const UP = new THREE.Vector3(0, 1, 0);
  let headRoll = 0, headPitch = 0, silhouette = null;

  function setSilhouette(on) {
    silUniforms.uSil.value = on ? 1 : 0;
    if (silhouette === on) return;
    silhouette = on;
    for (const m of mats) {
      m.depthFunc = on ? THREE.GreaterDepth : THREE.LessEqualDepth;
      m.depthWrite = !on;
      m.transparent = on;
      m.opacity = on ? 0.94 : 1;
      m.needsUpdate = true;
    }
    group.traverse(o => { if (o.isMesh) o.renderOrder = on ? 4 : 0; });
  }

  return {
    group, seat, wheelSpin, head,
    /** car: { steer, latAccel, longAccel, pos } — camera for the 35 m cull. */
    update(car, camera, dt, mode = 'chase') {
      if (!car) return;
      const dist = camera ? camera.position.distanceTo(car.pos) : 0;
      group.visible = dist <= 35;
      if (!group.visible) return;
      // Steering: wheel + hands rotate together (9-and-3 tracking).
      wheelSpin.rotation.z = -(car.steer || 0) * 2.1;
      // Head: damped roll/pitch against G, clamped +-4 degrees.
      const k = 1 - Math.exp(-Math.max(0, dt || 0.016) * 5);
      const rollT = clamp((car.latAccel || 0) * 0.006, -0.07, 0.07);
      const pitchT = clamp((car.longAccel || 0) * 0.004, -0.07, 0.07);
      headRoll += (rollT - headRoll) * k;
      headPitch += (pitchT - headPitch) * k;
      head.rotation.z = headRoll;
      head.rotation.x = headPitch;
      head.visible = mode !== 'cockpit'; // eye is at the head: no clipping
      // Cockpit: only wheel + hands + column (torso/straps/shoulders sat
      // in front of the eye on tall-cab cars and filled the view).
      for (const o of cockpitHide) o.visible = mode !== 'cockpit';
      // Silhouette only from the front/side hemisphere: from behind
      // (chase camera) GreaterDepth painted the driver through the rear
      // panel, so there it falls back to normal depth and the body
      // occludes the driver. Camera position in car-local space via the
      // parent mesh (works for roam, race and the garage stage alike).
      let sil = false; // windows are solid black (13 Dec): no silhouette through glass; driver still shows in open cars + cockpit
      if (sil && camera && group.parent) {
        group.parent.updateMatrixWorld(true);
        _v1.copy(camera.position);
        group.parent.worldToLocal(_v1);
        const dz = _v1.z - seat.hipZ, dx = _v1.x - seat.x;
        const len = Math.hypot(dx, dz) || 1;
        if (dz / len < -0.35) sil = false; // behind the cabin: no silhouette
        else silUniforms.uCarInv.value.copy(group.parent.matrixWorld).invert();
      }
      setSilhouette(sil); // garage/cockpit/open: normal depth
      // Forearms: shoulder (torso space) -> hand (wheel space), in group space.
      group.updateMatrixWorld(true);
      for (const { fore, sx } of arms) {
        _v1.set(sx * 0.30, 0.30, 0.16);
        torso.localToWorld(_v1); group.worldToLocal(_v1);
        const hand = hands[sx < 0 ? 0 : 1];
        hand.getWorldPosition(_v2); group.worldToLocal(_v2);
        const len = _v1.distanceTo(_v2) || 0.001;
        fore.position.copy(_v1).add(_v2).multiplyScalar(0.5);
        fore.scale.set(1, len, 1);
        _v2.sub(_v1).normalize();
        fore.quaternion.setFromUnitVectors(UP, _v2);
      }
    },
    dispose() {
      group.parent?.remove(group);
      for (const m of mats) m.dispose(); // geometry is shared (GEO cache)
    },
  };
}
