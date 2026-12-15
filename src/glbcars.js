// GLB cars for Velocity Isle: all twelve roster cars are Mint models (CC0,
// from the Mint free catalogue), one single-mesh body per car:
//
//   classic (Metro Van)        <- van           (vintage.glb)
//   raiden  (Ridge Pickup)     <- pickup        (sedan-sports.glb)
//   muscle  (Gravel Hatch)     <- rally hatch   (muscle.glb)
//   pony    (Thunder Coupe)    <- muscle coupe  (sedan.glb)
//   rally   (Patrol Interceptor) <- patrol sedan (hatchback.glb)
//   groupb  (Sand Viper)       <- dune buggy    (rally-car.glb)
//   mamba   (Coast Roadster)   <- roadster      (supercar.glb)
//   super   (Regal Limo)       <- limousine     (race.glb)
//   kaze    (Titan Monster)    <- monster truck (sports.glb)
//   v12     (Apex GT)          <- supercar      (red-sports.glb)
//   centro  (Zenith Hyper)     <- hypercar      (race-future.glb)
//   formula (Velocity GP)      <- formula car   (formula-mint.glb)
//
// Shape keys are internal and unchanged from earlier rosters (pony/v12 are
// the hornet/fiamma slots); car ids in data.js are the save identity and
// also unchanged, so owned cars, paint and upgrades carry over as-is.
//
// The bodies arrive exact-size: metres, nose +Z, centred on x/z, ground
// plane y=0 at the tyre contact patch, identity node transform, single
// mesh/material, WebP texture + meshopt geometry. The loader therefore
// does NO rescaling and NO lift: rescaling or re-grounding these files
// would sink or float them. Their baked wheels were deleted in the asset
// pipeline, so every car gets procedural wheels (tyre + rim + spokes) on
// steer/spin pivots from the measured axle data in MINT_CARS below, which
// is what lets all twelve spin and steer like the procedural cars.
//
// Paint: each body carries a paint mask in COLOR_0 (R=1 on paintable
// panels, 0 elsewhere: glass, lights, trim, arch liners). At template
// build the attribute is renamed to aPaintMask and vertexColors is
// disabled, so three.js never multiplies the texture by the mask (that
// was the red/black trap: (1,0,0) on panels, (0,0,0) elsewhere). The
// paint shader mixes the respray colour in by the mask, scaled by the
// baked texel luminance so panel shading and two-tone liveries survive,
// and classifies the unmasked texels into glass / chrome / brushed
// aluminium / carbon / piano black / satin ABS / lens zones by colour
// and position, each with its own roughness/metalness/clearcoat (see
// paintMaterial). Colour null/undefined means "no respray chosen": the
// car shows its per-class factory colour (FACTORY_PAINT) through the
// same shader, so a new save looks showroom-finished while a saved
// respray index is never touched.
//
// Hierarchy mirrors carkit.js, so car.js works unchanged:
//   root
//    |- body (tag 'body', at PIVOT 0.36 m: roll/pitch only moves the shell)
//    |   '- shell (at -PIVOT: the body mesh, in ground space)
//    '- wheel pivots (tag 'steer' on the fronts)
//         '- spin (tag 'spin': rotation.x = wheel spin)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
const PIVOT = 0.36;   // body roll/pitch pivot height; must match carkit.js PIVOT (kept local so the menu graph stays out of carkit)
import { markShared } from './scenekit.js';  // flag template assets shared

/**
 * file: under assets/models/. dims: full-car size in metres (W x H x L,
 * including the original tyres). wheels: measured axle data per axle —
 * r radius, w width, z axle position, x track half-width (tyre centre);
 * the axle centre height is the wheel radius, so tyres touch y=0.
 */
export const MINT_CARS = {
  classic: { file: 'vintage.glb', dims: { W: 2.461, H: 2.202, L: 4.4 },
    wheels: { front: { r: 0.422, w: 0.31, z: 1.363, x: 0.84 }, rear: { r: 0.403, w: 0.31, z: -1.475, x: 0.839 } } },
  raiden: { file: 'sedan-sports.glb', dims: { W: 2.218, H: 2.108, L: 5.2 },
    wheels: { front: { r: 0.473, w: 0.4, z: 1.73, x: 0.834 }, rear: { r: 0.462, w: 0.4, z: -1.447, x: 0.834 } } },
  muscle: { file: 'muscle.glb', dims: { W: 2.131, H: 1.75, L: 4.3 },
    wheels: { front: { r: 0.408, w: 0.28, z: 1.258, x: 0.869 }, rear: { r: 0.425, w: 0.28, z: -1.421, x: 0.877 } } },
  pony: { file: 'sedan.glb', dims: { W: 2.341, H: 1.522, L: 5.0 },
    wheels: { front: { r: 0.416, w: 0.38, z: 1.484, x: 0.902 }, rear: { r: 0.395, w: 0.38, z: -1.442, x: 0.89 } } },
  rally: { file: 'hatchback.glb', dims: { W: 2.202, H: 1.75, L: 5.3 },
    wheels: { front: { r: 0.387, w: 0.27, z: 1.558, x: 0.822 }, rear: { r: 0.414, w: 0.27, z: -1.401, x: 0.833 } } },
  groupb: { file: 'rally-car.glb', dims: { W: 2.614, H: 1.786, L: 3.9 },
    wheels: { front: { r: 0.499, w: 0.44, z: 1.461, x: 0.93 }, rear: { r: 0.557, w: 0.46, z: -1.428, x: 1.076 } } },
  mamba: { file: 'supercar.glb', dims: { W: 1.749, H: 1.379, L: 4.4 },
    wheels: { front: { r: 0.419, w: 0.24, z: 1.427, x: 0.702 }, rear: { r: 0.4, w: 0.24, z: -1.095, x: 0.702 } } },
  super: { file: 'race.glb', dims: { W: 1.592, H: 1.145, L: 5.6 },
    wheels: { front: { r: 0.32, w: 0.21, z: 2.045, x: 0.6 }, rear: { r: 0.301, w: 0.21, z: -1.927, x: 0.592 } } },
  kaze: { file: 'sports.glb', dims: { W: 3.151, H: 3.209, L: 5.0 },
    wheels: { front: { r: 0.788, w: 0.73, z: 1.724, x: 1.209 }, rear: { r: 0.777, w: 0.73, z: -1.724, x: 1.209 } } },
  v12: { file: 'red-sports.glb', dims: { W: 2.86, H: 1.365, L: 4.6 },
    // front track corrected v16 audit round 2: x 1.189 poked the tyre
    // 168 mm past the fender (outer 1.399 vs fender 1.231); x 0.99 puts
    // the outer face at 1.200, tucked 28-31 mm, near-square with rear.
    wheels: { front: { r: 0.401, w: 0.42, z: 1.265, x: 0.99 }, rear: { r: 0.401, w: 0.43, z: -1.323, x: 1.007 } } },
  centro: { file: 'race-future.glb', dims: { W: 2.156, H: 1.184, L: 4.7 },
    wheels: { front: { r: 0.38, w: 0.4, z: 1.333, x: 0.877 }, rear: { r: 0.39, w: 0.4, z: -1.531, x: 0.878 } } },
  formula: { file: 'formula-mint.glb', dims: { W: 2.113, H: 1.305, L: 5.6 },
    wheels: { front: { r: 0.373, w: 0.44, z: 1.575, x: 0.835 }, rear: { r: 0.385, w: 0.55, z: -2.049, x: 0.778 } } },
};

/** Legacy export: the roster used to split Kenney/Mint maps. All twelve
 * cars are Mint now, so this stays empty; main.js sums both maps. */
export const GLB_CARS = {};

export const isGlbShape = (shape) => Object.prototype.hasOwnProperty.call(MINT_CARS, shape);
export const isMintShape = isGlbShape;

/** Mean wheel radius for a roster shape (traffic spin rate), or null. */
export const carWheelRadius = (shape) => {
  const c = MINT_CARS[shape];
  return c ? (c.wheels.front.r + c.wheels.rear.r) / 2 : null;
};

/** Headlight/spoiler anchor points for a roster shape, from its real dims. */
export function carAnchors(shape) {
  const c = MINT_CARS[shape];
  if (!c) return null;
  const { W, H, L } = c.dims;
  return {
    headlightX: Math.min(0.62, W * 0.28),
    headlightY: Math.max(0.45, Math.min(1.0, H * 0.38)),
    headlightZ: L / 2 - 0.05,
    spoilerSpan: Math.min(1.7, W * 0.8),
    spoilerY: Math.max(0.85, H * 0.78),
    spoilerZ: -L / 2 + 0.3,
  };
}

const TEMPLATES = new Map();
let preloadPromise = null;
// In-flight single-car loads, so a car started by preloadGlbCar() is never
// fetched twice when preloadGlbCars() starts while it is still loading.
const IN_FLIGHT = new Map();
const FAILED = new Set();   // per-build calls never refetch a failed shape; an explicit preloadGlbCars() may retry once (see there)

/** Reject templates that would render wrong: no meshes, material arrays,
 * skinned/morph meshes, empty/NaN geometry, out-of-range indices, nothing
 * visible, or a body without the texture/UV/paint-mask the paint shader
 * needs. Throwing here makes the preload fail and the car stays
 * procedural, instead of an invisible or red/black car. */
function validateGlbMeshes(allMeshes, { traffic = false } = {}) {
  if (!allMeshes.length) throw new Error('GLB has no meshes');
  let anyVisible = false;
  for (const node of allMeshes) {
    if (!node.material || Array.isArray(node.material)) throw new Error(`GLB mesh ${node.name || ''} has no single material`);
    if (node.isSkinnedMesh) throw new Error(`GLB mesh ${node.name || ''} is skinned`);
    if (node.geometry?.morphAttributes && Object.keys(node.geometry.morphAttributes).length) throw new Error(`GLB mesh ${node.name || ''} has morph targets`);
    const pos = node.geometry?.attributes?.position;
    if (!pos || !(pos.count > 0)) throw new Error(`GLB mesh ${node.name || ''} has no positions`);
    // Traffic GLBs are vertex-coloured with no UVs/base map (baked livery);
    // requiring roster texture attributes rejected all seven (v16 audit).
    if (!traffic && !node.geometry.attributes.uv) throw new Error(`GLB mesh ${node.name || ''} has no UVs`);
    if (!traffic && !node.geometry.attributes.color) throw new Error(`GLB mesh ${node.name || ''} has no COLOR_0 paint mask`);
    if (!traffic && !node.material.map) throw new Error(`GLB mesh ${node.name || ''} has no base-colour map`);
    for (let i = 0; i < pos.count; i++) {
      if (!Number.isFinite(pos.getX(i)) || !Number.isFinite(pos.getY(i)) || !Number.isFinite(pos.getZ(i))) {
        throw new Error(`GLB mesh ${node.name || ''} has non-finite positions`);
      }
    }
    const idx = node.geometry.index;
    if (idx) {
      for (let i = 0; i < idx.count; i++) {
        const v = idx.getX(i);
        if (!Number.isInteger(v) || v < 0 || v >= pos.count) throw new Error(`GLB mesh ${node.name || ''} has out-of-range indices`);
      }
    }
    let visible = true;
    for (let n = node; n; n = n.parent) if (n.visible === false) { visible = false; break; }
    if (visible) anyVisible = true;
  }
  if (!anyVisible) throw new Error('GLB has no visible meshes');
}

/** The bodies are authored in final ground space with an identity node;
 * a translated/rotated/scaled node would silently misplace the car (the
 * builder places meshes at the origin), so reject it at preload. */
function assertIdentity(node) {
  const p = new THREE.Vector3(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
  node.matrixWorld.decompose(p, q, sc);
  if (p.length() > 1e-4 || Math.abs(q.w) < 0.9999 || [sc.x, sc.y, sc.z].some(v => Math.abs(v - 1) > 1e-3)) {
    throw new Error(`GLB mesh ${node.name || ''} has a non-identity node transform`);
  }
}

// ---------------------------------------------------------------------------
// Factory paint + paint type per shape. Colour null (no respray chosen)
// resolves to the factory colour through the same shader as a respray,
// so new saves / dealer cars look finished and saved paint is untouched.
// type: metallic (flake + flop), solid (gloss, no flake), pearl
// (iridescence + soft flop). shade: [floor, gain] for the baked-luminance
// scaling — the patrol car's low floor keeps its black panels black
// under a white factory/respray colour (two-tone preserved), dark-baked
// cars (limo, formula) get a higher floor so a respray still reads.
// carbon: dark aero zones (spoiler/splitter/mirror caps) get the twill
// weave treatment in the shader.
export const FACTORY_PAINT = {
  classic: { color: 0xf7f7f5, type: 'solid', shade: [0.42, 0.74] },     // Metro Van, clean white
  raiden: { color: 0x1f7ae0, type: 'metallic', shade: [0.42, 0.74] },   // Ridge Pickup, vivid blue
  muscle: { color: 0xf5b800, type: 'metallic', shade: [0.42, 0.74], carbon: true }, // Gravel Hatch, rally yellow (factory roundel removed v16 audit; purchasable livery remains)
  pony: { color: 0xe01a12, type: 'metallic', shade: [0.42, 0.74], stripes: 0xf7f7f5 }, // Thunder Coupe, racing red, twin stripes
  rally: { color: null, type: 'solid', shade: [0.05, 1.10, 1.9] },          // Patrol Interceptor: baked white-over-black two-tone kept exactly (gloss zones still apply)
  groupb: { color: 0xff6a00, type: 'metallic', shade: [0.42, 0.74], roundel: 0x17181c }, // Sand Viper, orange
  mamba: { color: 0x18a058, type: 'pearl', shade: [0.42, 0.74] },       // Coast Roadster, emerald pearl
  super: { color: 0x14161a, type: 'solid', shade: [0.48, 0.68] },       // Regal Limo, deep black (never pure)
  kaze: { color: 0x2456c8, type: 'metallic', shade: [0.42, 0.74] },     // Titan Monster, deep blue
  v12: { color: 0xa6d81c, type: 'metallic', shade: [0.42, 0.74], carbon: true }, // Apex GT, acid lime
  centro: { color: 0xf2f3f5, type: 'pearl', shade: [0.42, 0.74], carbon: true }, // Zenith Hyper, pearl white
  formula: { color: 0xc8102e, type: 'metallic', shade: [0.48, 0.68], carbon: true }, // Velocity GP, deep red
};
export const factoryPaint = (shape) => FACTORY_PAINT[shape]?.color ?? null;

/** Build one template group from a loaded GLTF scene. See the header. */
function buildTemplate(scene, cfg) {
  const root = new THREE.Group();
  const body = new THREE.Group();
  body.userData.tag = 'body';
  body.position.y = PIVOT;
  root.add(body);
  const shell = new THREE.Group();
  shell.position.y = -PIVOT;
  body.add(shell);

  scene.updateMatrixWorld(true);
  const allMeshes = [];
  scene.traverse((o) => { if (o.isMesh) allMeshes.push(o); });
  validateGlbMeshes(allMeshes);
  for (const node of allMeshes) {
    assertIdentity(node);
    node.castShadow = true;
    node.receiveShadow = true;
    node.position.set(0, 0, 0);
    node.rotation.set(0, 0, 0);
    node.scale.set(1, 1, 1);
    // COLOR_0 is the paint mask, not vertex colour: rename it so three.js
    // never multiplies the texture by it, and switch vertexColors off.
    node.geometry.setAttribute('aPaintMask', node.geometry.attributes.color);
    node.geometry.deleteAttribute('color');
    node.material.vertexColors = false;
    node.userData.paintable = true;
    shell.add(node);
  }
  // Wheels are added per build (buildGlbCarMesh), not baked into the
  // template, so the quality tier can pick geometry/detail per car.
  return markShared(root);
}

/**
 * Load one roster car's GLB and build its template. Only the selected car
 * is needed for the menu demo, so boot loads just that one and the rest
 * load lazily on first gameplay. Safe to call many times: a finished or
 * in-flight shape is never fetched twice, and a failed shape is only
 * refetched by an explicit preloadGlbCars() retry (which clears FAILED).
 */
export function preloadGlbCar(shape) {
  const cfg = MINT_CARS[shape];
  if (!cfg || TEMPLATES.has(shape) || FAILED.has(shape)) return Promise.resolve(TEMPLATES);
  if (IN_FLIGHT.has(shape)) return IN_FLIGHT.get(shape);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const p = (async () => {
    try {
      const gltf = await loader.loadAsync(`./assets/models/${cfg.file}`);
      TEMPLATES.set(shape, buildTemplate(gltf.scene, cfg));
    } catch (e) {
      FAILED.add(shape);
      console.warn(`[glbcars] ${cfg.file} failed to load, ${shape} stays procedural:`, e);
    } finally {
      IN_FLIGHT.delete(shape);
    }
    return TEMPLATES;
  })();
  IN_FLIGHT.set(shape, p);
  return p;
}

/**
 * Load all twelve GLBs and build their templates. Safe to call many times:
 * the first call does the work, later calls return the same promise. A
 * failed file logs a warning and leaves that car procedural instead of
 * breaking the game.
 */
let preloadSettled = false;
export function preloadGlbCars() {
  const all = Object.keys(MINT_CARS);
  if (preloadPromise && (!preloadSettled || all.every((shape) => TEMPLATES.has(shape)))) return preloadPromise;
  for (const shape of all) if (!TEMPLATES.has(shape)) FAILED.delete(shape);
  preloadSettled = false;
  preloadPromise = Promise.all(all.map((shape) => preloadGlbCar(shape))).then(() => { preloadSettled = true; return TEMPLATES; });
  return preloadPromise;
}

/** True once a shape's GLB template is loaded and ready to clone. */
export const glbReady = (shape) => TEMPLATES.has(shape);

/** The loaded template group for a shape (carquality.js clones it), or null. */
export const glbTemplate = (shape) => TEMPLATES.get(shape) || null;

/**
 * Free what one built car owns: its per-car paint/livery/lamp materials and
 * number-plate textures (tagged with a userData.role). Shared template
 * geometry/materials are left alone. Lives here (not carmodels.js) so the
 * menu can dispose its demo cars without pulling the model builders into
 * the menu graph; carmodels.js re-exports it for existing callers.
 */
export function disposeCarMesh(mesh) {
  if (!mesh) return;
  const seen = new Set();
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
      if (m.userData.role === 'plate' || m.userData.role === 'num') m.map?.dispose();
      m.dispose();
    }
  });
}

// ---------------------------------------------------------------------------
// Traffic vehicles (Polyfork, CC BY 4.0 + Kenney, CC0). Separate wheels + steer nodes,
// so they drive like the roster cars: wheels spin and steer.
// Files: assets/traffic/*.glb, shrunk with the same meshopt + quantize
// pipeline as the Mint scenery (Polyfork 5 vehicles 1.16 MB -> 0.41 MB,
// Kenney 2 -> 0.12 MB). Unlike the roster cars these keep their baked
// liveries (cab yellow, police black-and-white): no paint classification,
// no repaint — traffic.js passes a colour but it is ignored here.
//
// Why the builder is generic (not buildTemplate): Polyfork nodes carry a
// `matrix` (not translation) on the steer/wheel groups, the left/right
// wheels are mirrored vs Kenney (Polyfork fl is at -x), the shrunk files
// dedup the 4 wheels into 1 shared mesh, and the shrunk geometries are
// KHR-quantized (positions read back in normalized [-1, 1] space, not
// metres). So every measurement is taken in world space, where three.js
// has already composed the node transforms:
//   axle  = the wheel mesh's world position (node transforms included),
//   wheel size = Box3.setFromObject(wheel mesh) (true metres),
//   body size   = union of Box3.setFromObject(body mesh) (true metres).
// The body geometry is baked (matrixWorld applied to a dequantized clone,
// same dequantize as mintscenery.js) so the template is in model space;
// the wheel meshes keep their own geometry and are only re-centred and
// re-scaled, so the shared deduped wheel geometry stays shared.
// Front direction: front axle at +Z on every traffic model (measured 8 Dec),
// same as the roster cars, so no rotation flip is needed.
// ---------------------------------------------------------------------------

/** file: under assets/traffic/. target: real-world size (metres). wheelR: target wheel radius. speed: cruise factor vs a normal car. */
export const TRAFFIC_CARS = {
  townCar: { file: 'town-car.glb', target: { L: 4.6, W: 1.85, H: 1.5 }, wheelR: 0.34, speed: 1.0 },
  yellowCab: { file: 'yellow-cab.glb', target: { L: 4.6, W: 1.85, H: 1.5 }, wheelR: 0.34, speed: 1.0 },
  police: { file: 'police-cruiser.glb', target: { L: 4.8, W: 1.95, H: 1.55 }, wheelR: 0.34, speed: 1.05 },
  cityBus: { file: 'city-bus.glb', target: { L: 11.0, W: 2.5, H: 3.2 }, wheelR: 0.5, speed: 0.7 },
  deliveryTruck: { file: 'delivery-truck.glb', target: { L: 6.0, W: 2.5, H: 3.0 }, wheelR: 0.45, speed: 0.8 },
  suvLuxury: { file: 'suv-luxury.glb', target: { L: 4.7, W: 1.9, H: 1.75 }, wheelR: 0.34, speed: 1.0 },
  van: { file: 'van.glb', target: { L: 5.0, W: 2.0, H: 2.1 }, wheelR: 0.34, speed: 0.9 },
};

export const isTrafficShape = (shape) => Object.prototype.hasOwnProperty.call(TRAFFIC_CARS, shape);
export const trafficSpeedFactor = (shape) => TRAFFIC_CARS[shape]?.speed ?? 1;

const WHEEL_W = 0.26;   // traffic wheel width (m); was referenced but never defined, so traffic templates threw and stayed out of the pool
const TRAFFIC_TEMPLATES = new Map();
let trafficPreloadPromise = null;

/** Dequantize a geometry's attributes to float (same as mintscenery.js): the shrunk GLBs are KHR-quantized, and their bounds/matrix math is only meaningful after decoding. Mutates the geometry in place. */
function dequantizeTrafficGeometry(geo) {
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

/** True if the mesh is a wheel (itself or any ancestor is named wheel- or steer-). */
function isWheelMesh(mesh) {
  let n = mesh;
  while (n) {
    const nm = (n.name || '').toLowerCase();
    if (nm.includes('wheel') || nm.includes('steer')) return true;
    n = n.parent;
  }
  return false;
}

/** True if the mesh is a FRONT wheel (name says front, or fl/fr). */
function isFrontWheelMesh(mesh) {
  let n = mesh;
  while (n) {
    const nm = (n.name || '').toLowerCase();
    if (nm.includes('front') || nm.includes('steer-f') || /[-_]f[lr]$/.test(nm)) return true;
    n = n.parent;
  }
  return false;
}

/** Build one traffic template from a loaded GLTF scene. Same hierarchy as buildTemplate. */
function buildTrafficTemplate(scene, cfg) {
  scene.updateMatrixWorld(true);
  const meshes = [];
  scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const wheels = meshes.filter(isWheelMesh);
  const bodies = meshes.filter((m) => !isWheelMesh(m));
  // Same armour as the roster path: material arrays, skinned/morph meshes,
  // empty/NaN geometry and out-of-range indices stay out of the pool
  // instead of building a NaN/flipped template.
  try { validateGlbMeshes(meshes, { traffic: true }); } catch { return null; }
  if (!bodies.length) return null;

  // Body size in true metres, from the world-space bounds of the body meshes.
  const bodyBox = new THREE.Box3();
  for (const m of bodies) bodyBox.expandByObject(m);
  if (bodyBox.isEmpty()) return null;
  const bodySize = new THREE.Vector3();
  bodyBox.getSize(bodySize);
  // Zero/flat body or a model at/below ground would divide to Infinity or
  // a negative scale below.
  if (![bodySize.x, bodySize.z, bodyBox.max.y].every((v) => Number.isFinite(v) && v > 1e-6)) return null;
  const sx = cfg.target.W / bodySize.x;
  const sy = cfg.target.H / bodyBox.max.y;   // height above ground, not bbox height (bus floor sits at 0.34 m)
  const sz = cfg.target.L / bodySize.z;
  if (![sx, sy, sz].every((v) => Number.isFinite(v) && v > 0)) return null;

  // Measure and validate every wheel before mutating anything. The builder
  // resets wheel rotation to identity, so a wheel whose orientation lives
  // in its node transform would render sideways: reject it. Identity and
  // 180-degree axis flips are allowed (the shipped left wheels carry a
  // 180-degree Y flip, which the reset already handles as shipped).
  const wheelData = new Map();
  for (const m of wheels) {
    const axle = new THREE.Vector3();
    m.getWorldPosition(axle);
    const wq = new THREE.Quaternion();
    m.getWorldQuaternion(wq);
    const flip = Math.abs(wq.w) < 1e-3
      && [wq.x, wq.y, wq.z].filter((v) => Math.abs(v) > 0.9999).length === 1;
    if (Math.abs(wq.w) < 0.9999 && !flip) return null;
    const wbox = new THREE.Box3().setFromObject(m);
    const wsize = new THREE.Vector3();
    wbox.getSize(wsize);
    const rTrue = Math.max(wsize.y, wsize.z) / 2;
    const wTrue = wsize.x;
    if (![axle.x, axle.z, rTrue, wTrue].every((v) => Number.isFinite(v)) || rTrue <= 1e-6 || wTrue <= 1e-6) return null;
    const ls = new THREE.Vector3();
    m.matrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), ls);
    if (![ls.x, ls.y, ls.z].every((v) => Number.isFinite(v) && Math.abs(v) > 1e-9)) return null;
    const rLocal = rTrue / Math.max(Math.abs(ls.y), Math.abs(ls.z));
    const wLocal = wTrue / Math.abs(ls.x);
    m.geometry.computeBoundingBox();
    const c = new THREE.Vector3();
    m.geometry.boundingBox.getCenter(c);
    if (![rLocal, wLocal, c.x, c.y, c.z].every((v) => Number.isFinite(v)) || rLocal <= 1e-9 || wLocal <= 1e-9) return null;
    const wsx = WHEEL_W / wLocal, wsy = cfg.wheelR / rLocal, wsz = cfg.wheelR / rLocal;
    if (![wsx, wsy, wsz].every((v) => Number.isFinite(v) && v > 0)) return null;
    wheelData.set(m, { axle, c, wsx, wsy, wsz });
  }

  const root = new THREE.Group();
  const body = new THREE.Group();
  body.userData.tag = 'body';
  body.position.y = PIVOT;
  root.add(body);
  const shell = new THREE.Group();
  shell.position.y = -PIVOT;
  body.add(shell);

  // Body meshes: bake the world transform into a dequantized clone, then
  // scale to the target car. The baked geometry is in model space (ground
  // at y=0), so position 0 + scale is all the mesh needs.
  for (const m of bodies) {
    const geo = dequantizeTrafficGeometry(m.geometry.clone());
    geo.applyMatrix4(m.matrixWorld);
    geo.computeBoundingSphere();
    m.geometry = geo;
    m.castShadow = true;
    m.receiveShadow = true;
    m.position.set(0, 0, 0);
    m.rotation.set(0, 0, 0);
    m.scale.set(sx, sy, sz);
    m.matrixAutoUpdate = true;
    shell.add(m);
  }

  // Wheels: axle = world position; size = world-space box; the geometry's
  // own bounds are in its (possibly normalized) local space, so the node
  // scale from the mesh's local matrix converts between the two.
  for (const m of wheels) {
    const { axle, c, wsx, wsy, wsz } = wheelData.get(m);
    const sign = axle.x >= 0 ? 1 : -1;   // side from the measured axle, not the name (Polyfork mirrors Kenney)
    const pivot = new THREE.Group();
    pivot.position.set(sign * (cfg.target.W / 2 - WHEEL_W / 2 + 0.02), cfg.wheelR, axle.z * sz);
    if (isFrontWheelMesh(m)) pivot.userData.tag = 'steer';
    const spin = new THREE.Group();
    spin.userData.tag = 'spin';
    pivot.add(spin);
    m.castShadow = true;
    m.receiveShadow = true;
    m.position.set(-c.x * wsx, -c.y * wsy, -c.z * wsz);
    m.rotation.set(0, 0, 0);
    m.scale.set(wsx, wsy, wsz);
    m.matrixAutoUpdate = true;
    spin.add(m);
    root.add(pivot);
  }
  return markShared(root);
}

/**
 * Load all seven traffic GLBs and build their templates. Same idempotent
 * pattern as preloadGlbCars. A failed file logs a warning and leaves that
 * shape out of the traffic pool instead of breaking the game.
 */
let trafficPreloadSettled = false;
export function preloadTrafficCars() {
  const shapes = Object.keys(TRAFFIC_CARS);
  if (trafficPreloadPromise && (!trafficPreloadSettled || shapes.every((shape) => TRAFFIC_TEMPLATES.has(shape)))) return trafficPreloadPromise;
  // Settled with failures: this explicit call retries the missing shapes
  // only (loaded templates are skipped below), so one transient failure at
  // boot does not remove a traffic shape for the whole session.
  trafficPreloadSettled = false;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  trafficPreloadPromise = (async () => {
    await Promise.all(Object.entries(TRAFFIC_CARS).map(async ([shape, cfg]) => {
      if (TRAFFIC_TEMPLATES.has(shape)) return;
      try {
        const gltf = await loader.loadAsync(`./assets/traffic/${cfg.file}`);
        const t = buildTrafficTemplate(gltf.scene, cfg);
        if (t) TRAFFIC_TEMPLATES.set(shape, t);
        else console.warn(`[glbcars] ${cfg.file}: invalid or no body meshes, ${shape} stays out of traffic`);
      } catch (e) {
        console.warn(`[glbcars] ${cfg.file} failed to load, ${shape} stays out of traffic:`, e);
      }
    }));
    trafficPreloadSettled = true;
    return TRAFFIC_TEMPLATES;
  })();
  return trafficPreloadPromise;
}

/** True once a traffic shape's template is loaded and ready to clone. */
export const trafficReady = (shape) => TRAFFIC_TEMPLATES.has(shape);

/**
 * Clone a loaded traffic vehicle, same userData contract as buildGlbCarMesh().
 * `color` is ignored: traffic keeps its baked livery. Returns null if not
 * loaded (the caller picks a procedural shape instead).
 */
export function buildTrafficCarMesh(shape) {
  const template = TRAFFIC_TEMPLATES.get(shape);
  if (!template) return null;
  const g = template.clone(true);
  const wheels = [], frontWheels = [];
  let body = null;
  g.traverse((o) => {
    const tag = o.userData.tag;
    if (tag === 'body') body = o;
    else if (tag === 'spin') wheels.push(o);
    if (tag === 'steer') frontWheels.push(o);
  });
  g.userData = { wheels, frontWheels, body, brakeLights: [] };
  return g;
}
