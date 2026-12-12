// GLB cars for Velocity Isle: all twelve roster cars are now real 3D models.
// Five are Kenney Car Kit models (CC0), seven are Mint models (CC0, from the Mint free catalogue).
//
//   Kenney (separate wheels: spin + steer, like the procedural cars):
//   rally  (Gravel King)   <- sport-hatchback.glb   (hatchback.glb)
//   raiden (Raiden RZ)     <- spoiler-sport-sedan.glb (sedan-sports.glb)
//   centro (Centro GT)     <- futuristic-track-car.glb (race-future.glb)
//   super  (Vortex S9)     <- open-wheel-race-car.glb  (race.glb)
//   pony   (Hornet SS)     <- sedan.glb
//
//   Mint (single mesh: the whole car is one mesh, wheels cannot spin or steer
//   separately, so the whole car rolls/pitches with the body instead):
//   classic (Retro 62)     <- low-poly-vintage-car.glb   (vintage.glb)
//   muscle  (Thunder V8)   <- low-poly-muscle-car.glb    (muscle.glb)
//   groupb  (Group B)      <- low-poly-rally-car.glb     (rally-car.glb)
//   mamba   (Mamba GTS)    <- low-poly-supercar.glb      (supercar.glb)
//   kaze    (Kaze R1)      <- low-poly-sports-car.glb    (sports.glb)
//   v12     (Fiamma V12)   <- low-poly-red-sports-car.glb (red-sports.glb)
//   formula (Velocity GP)     <- low-poly-formula-race-car.glb (formula-mint.glb)
//
// Why this file exists: buildCarMesh() is synchronous everywhere it is used
// (race, garage, showroom, traffic, idle menu), so GLBs are preloaded once at
// startup into templates. buildCarMesh() clones a template when it is ready
// and falls back to the procedural car when it is not, so the game never
// waits on a download and never breaks if a file is missing.
//
// Scale: the Kenney models are ~2.5-2.9 m long with 0.60 m wheels; Velocity Isle cars
// are ~4.2-4.8 m long with 0.68 m wheels. The body is scaled non-uniformly to
// its real car's target length/width/height, the wheels are scaled separately
// to 0.68 m diameter and placed flush with the body sides, so the wheels stay
// round when they spin and the car matches its real dimensions instead of
// growing cartoon wheels. The Mint models are ~1.9 m long, centred on the
// origin, and are scaled the same way, then lifted by half their target
// height so they sit on the ground. Paint is baked into each GLB's texture,
// so a plain material.color multiply cannot repaint them: several baked
// bodies are near-black (the vintage car is black), and multiplying black by
// any colour stays black — that is why tapping a paint swatch visibly did
// nothing. Instead applyGlbPaint() below re-tints the car in the shader.
//
// Part separation (paint v2): a plain luminance repaint tinted EVERYTHING —
// windows, tyres, lights and rims all turned the paint colour. The texture
// alone cannot tell the parts apart (the Mint wheels even sample body-colour
// texels), so each template mesh is classified once at preload, per vertex,
// into a part attribute `aPart` (0 paint, 1 tyre, 2 white, 3 keep original,
// 4 glass), using the vertex's own texel colour, position and normal, plus
// the car's measured body hue and (Mint) wheel-axle positions. The shader
// then paints only part 0, forces part 1 flat near-black (tyres), forces
// part 2 white (lights, rims), lifts part 4 to blue-grey glass, and leaves
// part 3 alone (trim, stripes).
//   Cycle 6: the rim disc is decided per fragment, not from the vertex part
//   (see paintMaterial): the wheel face is triangulated with 0.1-0.46R edges,
//   so a vertex-classified disc has a triangle-edge zigzag with black bites.
//   The fragment shader draws the disc as a true circle from the exact local
//   position against the measured axles, with a 1-2 px antialiased edge. The
//   vertex classification stays as the fallback and the harness metric.
//   The value ORDER matters: a smooth varying blends across every triangle
// that spans two parts, so parts that touch in the mesh must be adjacent in
// value, or the blend crosses an unrelated part. Paint (0) touches tyre (1)
// at every wheel edge and tyre (1) touches white (2) at every rim, so those
// pairs are adjacent and their boundaries split cleanly with no stripe.
// The old order (0 paint, 1 keep, 2 white, 3 tyre) put white between paint
// and tyre, so every wheel edge grew a bright white stripe (AUD7-LOW-01/
// LOW-02, cycle 5). White is matched on a narrow band (1.8-2.2) around its
// exact value 2.0, so a paint-to-trim boundary shows mostly a dark
// (tyre-value) band — a panel gap — not a white outline.
// Body hue, axles and the classification are all measured from the loaded
// GLB itself (see classifyGlbParts), so no per-car hand tuning is needed.
// No liveries or brake lights on GLB cars, unlike the procedural cars.
//
// Hierarchy built here mirrors carkit.js, so car.js works unchanged:
//   root
//    |- body (tag 'body', at PIVOT 0.36 m: roll/pitch only moves the shell)
//    |   '- shell (at -PIVOT: body meshes, in ground space)
//    '- wheel pivots (tag 'steer' on the fronts)
//         '- spin (tag 'spin': rotation.x = wheel spin)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { PIVOT } from './carkit.js';
import { markShared } from './scenekit.js';  // AUD7-INFO-01: flag template assets shared

/** Target wheel size: Velocity Isle's WHEEL_R is 0.36 m; 0.34 m keeps the GLB wheels in proportion. */
const WHEEL_R = 0.34;
/** Target wheel width (metres). */
const WHEEL_W = 0.26;

/**
 * glb: measured total body size of the GLB (metres). H is the total height
 * above ground, i.e. body node translation + geometry height (e.g. hatchback
 * 0.15 + 0.95 = 1.10): using the geometry height alone made the cars sit
 * 0.2 m too tall, because the node offset was scaled on top of it.
 * target: the real car this shape is modelled on (see carmodels.js comments).
 * file: under assets/models/.
 */
export const GLB_CARS = {
  rally: { file: 'hatchback.glb', glb: { L: 2.85, W: 1.30, H: 1.10 }, target: { L: 4.23, W: 1.88, H: 1.45 } },
  raiden: { file: 'sedan-sports.glb', glb: { L: 2.54, W: 1.30, H: 1.10 }, target: { L: 4.52, W: 1.81, H: 1.28 } },
  centro: { file: 'race-future.glb', glb: { L: 2.66, W: 1.20, H: 0.83 }, target: { L: 4.29, W: 1.82, H: 1.14 } },
  super: { file: 'race.glb', glb: { L: 2.56, W: 1.20, H: 0.73 }, target: { L: 4.52, W: 1.93, H: 1.17 } },
  pony: { file: 'sedan.glb', glb: { L: 2.54, W: 1.50, H: 1.30 }, target: { L: 4.84, W: 1.92, H: 1.38 } },
};

/**
 * Mint cars: single mesh, centred on the origin (geometry Y is symmetric
 * about 0, so the mesh must be lifted by half the target height to sit on
 * the ground). glb W/H/L are the measured POSITION bounds. Target heights
 * for classic/muscle/groupb are not in carmodels.js, so the roadster 1.22 m,
 * fastback 1.35 m and rally car 1.35 m are used.
 * Front direction: verified in Blender renders 8 Dec (camera on the +Z
 * side sees the front in all seven: headlights/grille/front wing forward),
 * so no rotation flip is needed, same as the Kenney cars.
 */
export const MINT_CARS = {
  classic: { file: 'vintage.glb', glb: { L: 1.90, W: 0.84, H: 0.83 }, target: { L: 4.45, W: 1.66, H: 1.22 } },
  muscle: { file: 'muscle.glb', glb: { L: 1.89, W: 1.12, H: 0.87 }, target: { L: 4.61, W: 1.79, H: 1.35 } },
  groupb: { file: 'rally-car.glb', glb: { L: 1.88, W: 1.08, H: 0.86 }, target: { L: 4.16, W: 1.86, H: 1.35 } },
  mamba: { file: 'supercar.glb', glb: { L: 1.90, W: 0.98, H: 0.49 }, target: { L: 4.49, W: 1.92, H: 1.19 } },
  kaze: { file: 'sports.glb', glb: { L: 1.90, W: 1.20, H: 0.83 }, target: { L: 4.41, W: 1.81, H: 1.17 } },
  v12: { file: 'red-sports.glb', glb: { L: 1.89, W: 0.96, H: 0.52 }, target: { L: 4.48, W: 1.99, H: 1.12 } },
  formula: { file: 'formula-mint.glb', glb: { L: 1.87, W: 1.62, H: 0.88 }, target: { L: 5.60, W: 2.00, H: 0.95 } },
};

export const isGlbShape = (shape) => Object.prototype.hasOwnProperty.call(GLB_CARS, shape) || Object.prototype.hasOwnProperty.call(MINT_CARS, shape);
export const isMintShape = (shape) => Object.prototype.hasOwnProperty.call(MINT_CARS, shape);

const TEMPLATES = new Map();
let preloadPromise = null;
// In-flight single-car loads, so a car started by preloadGlbCar() is never
// fetched twice when preloadGlbCars() starts while it is still loading.
const IN_FLIGHT = new Map();
const FAILED = new Set();   // per-build calls never refetch a failed shape; an explicit preloadGlbCars() may retry once (see there)

/** Reject templates that would render wrong or crash paint later: no meshes,
 * material arrays, skinned or morph-target meshes, empty/NaN geometry,
 * out-of-range indices, or nothing visible. Throwing here makes the
 * preload fail and the car stays procedural, instead of an invisible car or
 * a throw during race/garage setup. */
function validateGlbMeshes(allMeshes) {
  if (!allMeshes.length) throw new Error('GLB has no meshes');
  let anyVisible = false;
  for (const node of allMeshes) {
    if (!node.material || Array.isArray(node.material)) throw new Error(`GLB mesh ${node.name || ''} has no single material`);
    if (node.isSkinnedMesh) throw new Error(`GLB mesh ${node.name || ''} is skinned`);
    if (node.geometry?.morphAttributes && Object.keys(node.geometry.morphAttributes).length) throw new Error(`GLB mesh ${node.name || ''} has morph targets`);
    const pos = node.geometry?.attributes?.position;
    if (!pos || !(pos.count > 0)) throw new Error(`GLB mesh ${node.name || ''} has no positions`);
    // NaN/Infinity vertices poison measured bounds/hues silently (every
    // comparison just falls through), so scan once at preload.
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

/** Single-mesh Mint and Kenney placement keeps only world position, so a
 * rotated/scaled node would silently lose its orientation. Reject it at
 * preload (procedural fallback) rather than ship a misplaced part. The
 * multi-mesh Mint branch preserves the full world transform instead. */
function assertNoRotationScale(node) {
  const q = new THREE.Quaternion(), sc = new THREE.Vector3();
  node.matrixWorld.decompose(new THREE.Vector3(), q, sc);
  if (Math.abs(q.w) < 0.9999 || [sc.x, sc.y, sc.z].some(v => Math.abs(v - 1) > 1e-3)) {
    throw new Error(`GLB mesh ${node.name || ''} has a rotated/scaled node transform`);
  }
}

/** Build one template group from a loaded GLTF scene. See the header for the hierarchy. */
function buildTemplate(scene, cfg, isStatic = false) {
  const sx = cfg.target.W / cfg.glb.W, sy = cfg.target.H / cfg.glb.H, sz = cfg.target.L / cfg.glb.L;
  const root = new THREE.Group();
  const body = new THREE.Group();
  body.userData.tag = 'body';
  body.position.y = PIVOT;
  root.add(body);
  const shell = new THREE.Group();
  shell.position.y = -PIVOT;
  body.add(shell);

  // Collect every mesh, nested under groups included, with its world transform.
  scene.updateMatrixWorld(true);
  const allMeshes = [];
  scene.traverse((o) => { if (o.isMesh) allMeshes.push(o); });
  validateGlbMeshes(allMeshes);
  const worldPos = new Map(allMeshes.map((o) => [o, new THREE.Vector3().setFromMatrixPosition(o.matrixWorld)]));
  if (isStatic) {
    // Mint cars: one mesh, centred on the origin, wheels baked in. The whole
    // mesh goes in the shell, lifted so its bottom sits on the ground, and
    // scaled to the target car. wheels/frontWheels stay empty: car.js then
    // spins/steers nothing, and body roll/pitch moves the whole car (a few
    // degrees, like a rigid toy car) instead of just the shell.
    if (allMeshes.length <= 1) {
      for (const node of allMeshes) {
        assertNoRotationScale(node);
        node.castShadow = true;
        node.receiveShadow = true;
        node.position.set(0, cfg.target.H / 2, 0);
        node.rotation.set(0, 0, 0);
        node.scale.set(sx, sy, sz);
        if (!classifyGlbParts(node.geometry, node.material, 'mint')) throw new Error('GLB part classification failed (unreadable texture or missing UVs)');
        shell.add(node);
      }
    } else {
      // Multi-mesh: one shared transform for every part (relative placement
      // kept), centred on x/z with the union bounds' bottom on the ground.
      const holder = new THREE.Group();
      const bb = new THREE.Box3().setFromObject(scene);
      // Classify against the UNION of all parts (bounds, body hue, wheel
      // axles measured once over the whole car), not part by part: a lone
      // wheel/trim part measured alone gets nonsense rules. Vertex coords
      // are transformed into union space for classification. The fragment
      // rim-disc override reads geometry-local positions, so its axle data
      // is only stored on a shared material when every part transform is
      // identity (local == union space) and only once per material — never
      // overwritten by a later part; otherwise the vertex classification
      // is the fallback, as designed.
      const measure = measureUnionMint(allMeshes);
      const identityAll = allMeshes.every((node) => {
        const e = node.matrixWorld.elements;
        return Math.abs(e[12]) < 1e-6 && Math.abs(e[13]) < 1e-6 && Math.abs(e[14]) < 1e-6
          && Math.abs(e[0] - 1) < 1e-6 && Math.abs(e[5] - 1) < 1e-6 && Math.abs(e[10] - 1) < 1e-6
          && [1, 2, 4, 6, 8, 9].every(i => Math.abs(e[i]) < 1e-6);
      });
      const axleMats = new Set();
      for (const node of allMeshes) {
        node.castShadow = true;
        node.receiveShadow = true;
        const wp = new THREE.Vector3(), wq = new THREE.Quaternion(), ws = new THREE.Vector3();
        node.matrixWorld.decompose(wp, wq, ws);
        const matrix = node.matrixWorld.clone();
        node.position.copy(wp); node.quaternion.copy(wq); node.scale.copy(ws);
        const storeAxles = identityAll && !axleMats.has(node.material);
        axleMats.add(node.material);
        if (!classifyGlbParts(node.geometry, node.material, 'mint', { measure, matrix, storeAxles })) throw new Error('GLB part classification failed (unreadable texture or missing UVs)');
        holder.add(node);
      }
      holder.scale.set(sx, sy, sz);
      if (isFinite(bb.min.y)) holder.position.set(-(bb.min.x + bb.max.x) / 2 * sx, -bb.min.y * sy, -(bb.min.z + bb.max.z) / 2 * sz);
      shell.add(holder);
    }
    return markShared(root);
  }

  // The GLB nodes are the meshes themselves (body, spoiler, wheel-*), each
  // carrying its translation. Reparent them into the Velocity Isle hierarchy.
  for (const node of allMeshes) {
    assertNoRotationScale(node);
    node.castShadow = true;
    node.receiveShadow = true;
    node.position.copy(worldPos.get(node));   // nested nodes: world, not parent-local, placement
    const name = (node.name || '').toLowerCase();
    // Part-separate once, on the shared template geometry (see above).
    if (!classifyGlbParts(node.geometry, node.material, name.startsWith('wheel-') ? 'wheel' : 'body')) throw new Error('GLB part classification failed (unreadable texture or missing UVs)');
    if (name.startsWith('wheel-')) {
      const front = name.includes('front');
      const sign = name.includes('left') ? 1 : -1; // left wheels sit at +x in these files
      const pivot = new THREE.Group();
      // Flush with the body side, at the target wheel radius, at the scaled axle position.
      pivot.position.set(sign * (cfg.target.W / 2 - WHEEL_W / 2 + 0.02), WHEEL_R, node.position.z * sz);
      if (front) pivot.userData.tag = 'steer';
      const spin = new THREE.Group();
      spin.userData.tag = 'spin';
      pivot.add(spin);
      // The wheel geometry is offset along x (0..0.30 for a left wheel, -0.30..0
      // for a right one): centre it on the pivot, then scale it to target size.
      // y/z share one scale so the wheel stays round as it spins.
      node.position.set(-sign * 0.15 * (WHEEL_W / 0.30), 0, 0);
      node.rotation.set(0, 0, 0);
      node.scale.set(WHEEL_W / 0.30, WHEEL_R / 0.30, WHEEL_R / 0.30);
      spin.add(node);
      root.add(pivot);
    } else {
      // Body part (body, spoiler): scale to the target car, position scaled too.
      node.position.set(node.position.x * sx, node.position.y * sy, node.position.z * sz);
      node.rotation.set(0, 0, 0);
      node.scale.set(sx, sy, sz);
      shell.add(node);
    }
  }
  return markShared(root);
}

/**
 * Load one roster car's GLB and build its template. AUD4-MED-03: the menu
 * demo needs only the selected car, so boot loads just that one and the rest
 * load lazily on first gameplay. Safe to call many times: a finished or
 * in-flight shape is never fetched twice, and a failed shape is only
 * refetched by an explicit preloadGlbCars() retry (which clears FAILED).
 */
export function preloadGlbCar(shape) {
  const cfg = Object.prototype.hasOwnProperty.call(GLB_CARS, shape) ? GLB_CARS[shape]
    : Object.prototype.hasOwnProperty.call(MINT_CARS, shape) ? MINT_CARS[shape] : null;
  if (!cfg || TEMPLATES.has(shape) || FAILED.has(shape)) return Promise.resolve(TEMPLATES);
  if (IN_FLIGHT.has(shape)) return IN_FLIGHT.get(shape);
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const p = (async () => {
    const texelMats = new Set();
    try {
      const gltf = await loader.loadAsync(`./assets/models/${cfg.file}`);
      gltf.scene.traverse((o) => { if (o.isMesh && o.material && !Array.isArray(o.material)) texelMats.add(o.material); });
      TEMPLATES.set(shape, buildTemplate(gltf.scene, cfg, Object.prototype.hasOwnProperty.call(MINT_CARS, shape)));
    } catch (e) {
      FAILED.add(shape);
      console.warn(`[glbcars] ${cfg.file} failed to load, ${shape} stays procedural:`, e);
    } finally {
      // Classification is done: release the cached texel pixels (~33 MB
      // across the roster) instead of pinning them via the template
      // materials for the whole session.
      for (const mat of texelMats) TEXEL_CACHE.delete(mat);
      IN_FLIGHT.delete(shape);
    }
    return TEMPLATES;
  })();
  IN_FLIGHT.set(shape, p);
  return p;
}

/**
 * Load all twelve GLBs and build their templates. Safe to call many times: the
 * first call does the work, later calls return the same promise. A failed file
 * logs a warning and leaves that car procedural instead of breaking the game.
 */
let preloadSettled = false;
export function preloadGlbCars() {
  const all = [...Object.keys(GLB_CARS), ...Object.keys(MINT_CARS)];
  if (preloadPromise && (!preloadSettled || all.every((shape) => TEMPLATES.has(shape)))) return preloadPromise;
  // A settled preload with failures may be retried by this explicit call
  // (e.g. entering gameplay after a transient network failure at boot):
  // clear the failure marks for the missing shapes only. Per-build calls
  // (preloadGlbCar / buildCarMesh) still never refetch on their own.
  for (const shape of all) if (!TEMPLATES.has(shape)) FAILED.delete(shape);
  preloadSettled = false;
  preloadPromise = Promise.all(all.map((shape) => preloadGlbCar(shape))).then(() => { preloadSettled = true; return TEMPLATES; });
  return preloadPromise;
}

/** True once a shape's GLB template is loaded and ready to clone. */
export const glbReady = (shape) => TEMPLATES.has(shape);

// ---------------------------------------------------------------------------
// Part classification (paint v2). Runs once per template mesh at preload and
// writes a per-vertex `aPart` attribute (same pattern as the procedural cars'
// `aRole` in carmodels.js): 0 = body paint, 1 = tyre, 2 = white (lights,
// rims), 3 = keep original texel, 4 = glass.
// A vertex is classified from its own texel colour (sRGB), its geometry-space
// position/normal, the mesh's measured body hue, and (Mint single-mesh cars)
// the wheel-axle cylinders. Measured from the GLBs on 8 Dec 2026:
//   Kenney palette: windows near-white, front indicator yellow, trim dark
//     grey, body saturated, wheels tyre dark-grey strip + light rim strip.
//   Mint atlas: windows light blue (vintage/kaze) or dark grey (muscle,
//     fiamma, mamba), headlights tiny near-white spots at the front, rims
//     sample body-colour texels (so colour alone cannot find them — the
//     wheel rules are geometry-only: rim disc by axle distance, sidewall and
//     tread as tyre, fender arch above the lip as paint; see rule 1).
// ---------------------------------------------------------------------------

/** sRGB texel helpers (0-255 inputs). */
function srgbLum(r, g, b) { return 0.299 * r + 0.587 * g + 0.114 * b; }
function srgbSat(r, g, b) { const mx = Math.max(r, g, b); return mx > 0 ? (mx - Math.min(r, g, b)) / mx : 0; }
function srgbHue(r, g, b) {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  if (mx === mn) return -1;   // achromatic: no hue
  const d = mx - mn;
  let h;
  if (mx === r) h = ((g - b) / d) % 6;
  else if (mx === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return h < 0 ? h + 360 : h;
}
function hueDiff(a, b) {
  if (a < 0 || b < 0) return 180;
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

/** Texel pixels of a material's base-colour map, read once and cached. */
const TEXEL_CACHE = new WeakMap();
function getTexelData(mat) {
  if (!mat || !mat.map || !mat.map.image) return null;
  if (TEXEL_CACHE.has(mat)) return TEXEL_CACHE.get(mat);   // null = negative cache: warn/retry once, not per mesh
  const img = mat.map.image;
  const w = img.width || img.videoWidth, h = img.height || img.videoHeight;
  if (!w || !h) { TEXEL_CACHE.set(mat, null); return null; }
  try {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0);
    const data = cx.getImageData(0, 0, w, h).data;
    // Snapshot how the shader samples this map (KHR_texture_transform via
    // offset/repeat/rotation, UV channel, flipY) so classification reads the
    // texels the fragment actually shows, not raw TEXCOORD_0.
    mat.map.updateMatrix();
    const out = {
      data, w, h, wrapS: mat.map.wrapS, wrapT: mat.map.wrapT,
      matrix: mat.map.matrix.elements.slice(), channel: mat.map.channel || 0,
      flipY: !!mat.map.flipY,
    };
    TEXEL_CACHE.set(mat, out);
    return out;
  } catch (e) {
    console.warn('[glbcars] could not read texture pixels for part classification:', e);
    TEXEL_CACHE.set(mat, null);
    return null;
  }
}
function texelAt(td, u, v) {
  // Apply the map's UV transform first (identity for shipped assets), then
  // honour the wrap mode instead of always clamping to edge texels.
  // glTF UVs have v=0 at the top of the image (GLTFLoader keeps flipY=false);
  // a flipY map shows the image's top row at v=1.
  const e = td.matrix;
  if (e) { const uu = e[0] * u + e[3] * v + e[6], vv = e[1] * u + e[4] * v + e[7]; u = uu; v = vv; }
  if (td.flipY) v = 1 - v;
  const wrap = (t, mode) => mode === THREE.RepeatWrapping ? t - Math.floor(t)
    : mode === THREE.MirroredRepeatWrapping ? 1 - Math.abs(1 - ((t % 2) + 2) % 2)
    : Math.min(1, Math.max(0, t));
  const x = Math.min(td.w - 1, Math.floor(wrap(u, td.wrapS) * td.w));
  const y = Math.min(td.h - 1, Math.floor(wrap(v, td.wrapT) * td.h));
  const i = (y * td.w + x) * 4;
  return [td.data[i], td.data[i + 1], td.data[i + 2], td.data[i + 3]];
}

/** The UV attribute the material's map actually samples (map.channel).
 * GLTFLoader renames TEXCOORD_0/1 to uv/uv1; accept both spellings. */
function uvAttribute(geometry, td) {
  const channel = td?.channel || 0;
  return geometry.attributes[channel === 0 ? 'uv' : `uv${channel}`]
    || geometry.attributes[`TEXCOORD_${channel}`] || null;
}

/** Area-weighted body-colour stats from triangle-centroid texels. */
function newColourStats() {
  return { hueBins: new Float32Array(24), satArea: 0, totalArea: 0, lightArea: 0 };
}
function addColourSample(st, area, r, g, b, a = 255) {
  st.totalArea += area;
  if (a < 128) return;   // transparent texel: its RGB is never shown
  const lum = srgbLum(r, g, b), sat = srgbSat(r, g, b);
  if (sat > 0.3 && lum > 20) {
    const h = srgbHue(r, g, b);
    if (h >= 0) { st.hueBins[Math.floor(h / 15) % 24] += area; st.satArea += area; }
  } else if (sat < 0.2) {
    if (lum >= 115) st.lightArea += area;
  }
}
/**
 * Decide the body colour family. Saturated body: dominant hue. Achromatic
 * bodies split dark (black vintage: dark texels paint) from light
 * (white/silver: light texels paint) — conflating them left white cars
 * unpainted. A light body with saturated stripes/livery over the 5% hue
 * threshold is still a light body when the light area dominates the
 * saturated area, so the stripes keep their colour instead of repainting.
 */
function finishColourStats(st) {
  let bodyHue = null;
  if (st.satArea > 0.05 * st.totalArea) {
    let best = 0;
    for (let i = 1; i < 24; i++) if (st.hueBins[i] > st.hueBins[best]) best = i;
    bodyHue = best * 15 + 7.5;
  }
  const bodyIsLight = st.lightArea > 0.2 * st.totalArea
    && st.lightArea > 2 * st.satArea;
  if (bodyIsLight) bodyHue = null;
  return { bodyHue, bodyIsDark: bodyHue === null && !bodyIsLight, bodyIsLight };
}

/**
 * Measure one mesh: geometry bounds, dominant saturated body hue (area
 * weighted, from triangle-centroid texels; null when the body is achromatic,
 * e.g. the black vintage car), and — for single-mesh Mint cars — the four
 * wheel-axle cylinders (centre + tyre radius in the y/z plane, per corner).
 */
function measureMesh(geometry, td, isMint) {
  const pos = geometry.attributes.position;
  const uv = uvAttribute(geometry, td);
  const idx = geometry.index;
  const n = idx ? idx.count : pos.count;
  let hx = 0, hy = 0, hz = 0;
  for (let i = 0; i < pos.count; i++) {
    hx = Math.max(hx, Math.abs(pos.getX(i)));
    hy = Math.max(hy, Math.abs(pos.getY(i)));
    hz = Math.max(hz, Math.abs(pos.getZ(i)));
  }
  const colour = newColourStats();
  const quad = { '1,1': [], '1,-1': [], '-1,1': [], '-1,-1': [] };
  const tri = (a, b, c) => {
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const crx = uy * vz - uz * vy, cry = uz * vx - ux * vz, crz = ux * vy - uy * vx;
    return 0.5 * Math.hypot(crx, cry, crz);
  };
  for (let t = 0; t + 2 < n; t += 3) {
    const a = idx ? idx.getX(t) : t, b = idx ? idx.getX(t + 1) : t + 1, c = idx ? idx.getX(t + 2) : t + 2;
    const area = tri(a, b, c);
    if (area <= 0) continue;
    if (td && uv) {
      const mu = (uv.getX(a) + uv.getX(b) + uv.getX(c)) / 3;
      const mv = (uv.getY(a) + uv.getY(b) + uv.getY(c)) / 3;
      const [r, g, bl, al] = texelAt(td, mu, mv);
      addColourSample(colour, area, r, g, bl, al);
    } else colour.totalArea += area;
    if (isMint) {
      const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
      const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
      if (cy < 0.1 * hy && Math.abs(cx) > 0.5 * hx && Math.abs(cz) > 0.45 * hz) {
        quad[`${Math.sign(cx)},${Math.sign(cz)}`].push([cy, cz]);
      }
    }
  }
  const axles = [];
  const med = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  if (isMint) {
    // Robust axle fit: the corner cluster mixes wheel vertices with fender
    // arch vertices (the arch wraps the tyre at ~1.05-1.2x the tyre radius),
    // so a mean centre + max radius overestimates the tyre and the wheel
    // cylinder swallows the fenders (they then keep their baked colour
    // instead of the paint). Median centre + percentile radius, refiltered
    // twice, converges on the tyre itself: the tread ring is the densest
    // distance in the cluster, the fender is a thin outlier shell.
    for (const key of Object.keys(quad)) {
      let pts = quad[key];
      if (pts.length < 3) continue;
      let ay = med(pts.map((p) => p[0])), az = med(pts.map((p) => p[1]));
      let R = 0;
      for (let iter = 0; iter < 2; iter++) {
        const ds = pts.map(([y, z]) => Math.hypot(y - ay, z - az)).sort((a, b) => a - b);
        R = ds[Math.floor(0.85 * (ds.length - 1))];
        if (R <= 0.02) break;
        const kept = pts.filter(([y, z]) => Math.hypot(y - ay, z - az) < 1.1 * R);
        if (kept.length < 3) break;
        pts = kept;
        ay = med(pts.map((p) => p[0])); az = med(pts.map((p) => p[1]));
      }
      const ds = pts.map(([y, z]) => Math.hypot(y - ay, z - az)).sort((a, b) => a - b);
      R = ds[Math.floor(0.9 * (ds.length - 1))];
      if (R > 0.02) axles.push({ ay, az, R });
    }
  }
  // AUD7-LOW-02 (cycle 5): per-axle rim/face planes, so the classifier can
  // tell a recessed rim from the outboard tyre sidewall. rimX is the median
  // |x| of the rim-disc face verts (|nx| > 0.7, d < 0.6R); faceX is the max
  // |x| of any side-facing vert in the cylinder (the outermost face: the
  // tyre's outer face, or the fender arch on fendered cars). A deeply
  // recessed rim (faceX - rimX > 0.20*hx) means an open wheel with no
  // fender: measured 0.30-0.40 hx on the formula, <= 0.14 hx on the six
  // fendered cars, so the 0.20 threshold separates them with margin.
  // faceX is a MAX, not a median: the ring-face verts' |x| spreads through
  // the wheel depth and a median lands on the rim plane.
  if (isMint && axles.length) {
    const nor = geometry.attributes.normal;
    if (nor) {
      for (const a of axles) {
        const rimXs = [];
        let faceX = 0;
        for (let i = 0; i < pos.count; i++) {
          const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
          const d = Math.hypot(y - a.ay, z - a.az);
          if (d < 0.98 * a.R && Math.abs(x) > 0.45 * hx && Math.abs(nor.getX(i)) > 0.7) {
            if (d < 0.6 * a.R) rimXs.push(Math.abs(x));
            faceX = Math.max(faceX, Math.abs(x));
          }
        }
        a.rimX = rimXs.length ? med(rimXs) : 0;
        a.faceX = faceX;
        a.openWheel = rimXs.length > 0 && (faceX - a.rimX) > 0.20 * hx;
      }
    }
  }
  return { hx, hy, hz, ...finishColourStats(colour), axles };
}

/** Union measurement for a multi-mesh Mint car: one proxy geometry holding
 * every part's vertices in union (world) space, measured as a single mesh
 * for bounds/axles. Body colour is measured per part against that part's
 * own material/UVs (parts may not share one atlas, and the first part in
 * traverse order may be a wheel), area-weighted in union space. */
function measureUnionMint(allMeshes) {
  const pos = [], idx = [];
  const v = new THREE.Vector3();
  const colour = newColourStats();
  for (const node of allMeshes) {
    const P = node.geometry.attributes.position;
    const td = getTexelData(node.material);
    const U = td ? uvAttribute(node.geometry, td) : null;
    const base = pos.length / 3;
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(node.matrixWorld);
      pos.push(v.x, v.y, v.z);
    }
    const I = node.geometry.index;
    const n = I ? I.count : P.count;
    for (let t = 0; t + 2 < n; t += 3) {
      const a = I ? I.getX(t) : t, b = I ? I.getX(t + 1) : t + 1, c = I ? I.getX(t + 2) : t + 2;
      idx.push(base + a, base + b, base + c);
      // Triangle area in union space, texel from this part's own material.
      const ax = pos[(base + a) * 3], ay = pos[(base + a) * 3 + 1], az = pos[(base + a) * 3 + 2];
      const ux = pos[(base + b) * 3] - ax, uy = pos[(base + b) * 3 + 1] - ay, uz = pos[(base + b) * 3 + 2] - az;
      const wx = pos[(base + c) * 3] - ax, wy = pos[(base + c) * 3 + 1] - ay, wz = pos[(base + c) * 3 + 2] - az;
      const area = 0.5 * Math.hypot(uy * wz - uz * wy, uz * wx - ux * wz, ux * wy - uy * wx);
      if (area <= 0) continue;
      if (td && U) {
        const [r, g, bl, al] = texelAt(td,
          (U.getX(a) + U.getX(b) + U.getX(c)) / 3, (U.getY(a) + U.getY(b) + U.getY(c)) / 3);
        addColourSample(colour, area, r, g, bl, al);
      } else colour.totalArea += area;
    }
  }
  const proxy = new THREE.BufferGeometry();
  proxy.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  proxy.setIndex(idx);
  const m = measureMesh(proxy, null, true);
  Object.assign(m, finishColourStats(colour));
  // Half-extents from the union range, not max |coordinate|: a multi-mesh
  // car need not be centred on the origin (the holder recentres it later).
  // classifyBodyVertex measures x/z thresholds from cx/cz; axle centres stay
  // in union space for the fragment rim disc.
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < pos.length; i += 3) {
    minX = Math.min(minX, pos[i]); maxX = Math.max(maxX, pos[i]);
    minZ = Math.min(minZ, pos[i + 2]); maxZ = Math.max(maxZ, pos[i + 2]);
  }
  m.cx = (minX + maxX) / 2; m.cz = (minZ + maxZ) / 2;
  m.hx = (maxX - minX) / 2; m.hz = (maxZ - minZ) / 2;
  m.isMint = true;
  return m;
}

/** Classify one vertex of a body mesh (Kenney body/spoiler, or a Mint single mesh). */
function classifyBodyVertex(r, g, b, x, y, z, nx, ny, nz, m, alpha = 255) {
  if (alpha < 128) return 3;   // transparent texel: keep, its RGB is not shown
  const xc = x - (m.cx || 0), zc = z - (m.cz || 0);   // union centre (0 for single meshes)
  const lum = srgbLum(r, g, b);
  const sat = srgbSat(r, g, b);
  const hue = srgbHue(r, g, b);
  // 1. Mint wheel cylinders: geometry decides, never the texel. The Mint
  //    texture atlas maps wheel faces onto body-colour texels, so colour
  //    cannot tell rim from tyre from arch — distance from the axle and the
  //    arch lip can. The rim is the inner disc (d < 0.6R), white; the
  //    sidewall ring and tread (d >= 0.6R) are tyre, black; the fender arch
  //    above the lip is bodywork, painted. AUD7-LOW-01/LOW-02 (cycle 5):
  //    the old rules fired on texel colour inside the cylinder (rim disc
  //    colour-blind, alloy spokes on grey texels, body-hue texels falling
  //    through to the paint rule), which painted 27-61% of every wheel and
  //    forced 26-52% white — the torn wheels on the OG image and the
  //    formula's tyres. The spoke rule is gone: its grey texels are
  //    sidewall, and the rim disc stays white without it.
  //    Open wheels (formula, measured per axle in measureMesh: rim recessed
  //    0.30+ hx inboard of the outer face, vs <= 0.14 hx on the fendered
  //    cars) have no fender, so the whole wheel — including the top — is
  //    rim/tyre: the rim test then also requires the vertex to sit at the
  //    recessed rim plane, not on the outboard sidewall face. The visible
  //    tyre top stays black, as the cycle-4 guard was scoped to allow.
  if (m.axles.length) {
    for (const a of m.axles) {
      const d = Math.hypot(y - a.ay, z - a.az);
      if (d < 0.98 * a.R && Math.abs(xc) > 0.45 * m.hx) {
        // Above the arch lip: fender on fendered cars, tyre/rim top on open
        // wheels. The fender hides the top of the wheel, so anything above
        // the lip on a fendered car is fender, not wheel: skip the wheel
        // rules and let the paint rules colour it. (AUD6-LOW-05, now for
        // every body colour, not just dark bodies: the old dark-only guard
        // left the other six cars' arches torn.)
        if (y > a.ay + 0.3 * a.R && !a.openWheel) break;
        // Rim disc -> white. On an open wheel the rim sits deep inside the
        // tyre, so only vertices near the recessed rim plane are rim; the
        // outboard sidewall face at the same radius is tyre.
        if (d < 0.6 * a.R) {
          if (!a.openWheel || Math.abs(x) < a.rimX + 0.5 * (a.faceX - a.rimX)) return 2;
          return 1;
        }
        return 1;   // sidewall ring / tread / tyre top -> tyre
      }
    }
  }
  // 2. Near-white: headlights (front face) and plates -> white. Restricted
  //    to the front face: white BODY panels (the groupb's white fender
  //    flares and white rear panel) are near-white too, and making them
  //    white left a big white blob around the front wheel. They fall through
  //    to rule 7, which paints them. Kenney windows are near-white on the
  //    sides: they fall through to rule 8 and keep their white texel, so
  //    they still render white.
  // On an achromatic-light body the front panels are near-white too: only
  // the brightest texels (lamps/plates) stay white there, the rest paint.
  if (lum > 190 && sat < 0.2 && ((zc > 0.7 * m.hz && !m.bodyIsLight) || lum > 245)) return 2;
  // 3. Bright warm-yellow front indicators -> white. Restricted to the front
  //    face and to hues away from the body colour: on the yellow kaze the
  //    light-yellow body texels matched this rule and turned half the car
  //    white (49%). Its indicators share the body hue, so they are painted
  //    with the body instead — a tiny area, not half the car.
  if (lum > 170 && hue >= 38 && hue <= 58 && sat > 0.5
      && zc > 0.75 * m.hz && hueDiff(hue, m.bodyHue) > 25) return 2;
  // 4. Red/orange lamp texels at the extreme front/rear faces, on cars whose
  //    body is not red — taillights on red cars stay red (same texel as body).
  if (hue >= 0 && hue <= 38 && sat > 0.45 && lum >= 60 && lum <= 200
      && Math.abs(zc) > 0.8 * m.hz && hueDiff(hue, m.bodyHue) > 40) return 2;
  // 5. Light-blue glass (vintage/kaze windows). Excluded when the texel is
  //    the body hue itself (blue cars: groupb, race-future).
  if (b - r > 35 && lum > 100 && (m.bodyIsDark || hueDiff(hue, m.bodyHue) > 40)) return 4;
  // 6. Dark glass in the cabin (Mint cars with dark-tinted windows). Skipped
  //    for dark-bodied cars, whose dark cabin texels are body panels, and
  //    for Kenney cars, whose windows are near-white (rule 2). The roof
  //    (up-facing) is never glass.
  if (m.isMint && !m.bodyIsDark && lum < 95 && sat < 0.18
      && y > 0.15 * m.hy && Math.abs(xc) < 0.85 * m.hx && Math.abs(zc) < 0.75 * m.hz && ny < 0.75) return 4;
  // 7. Body paint: texels in the body-hue family; or, for achromatic bodies
  //    (black vintage), any dark texel outside the wheel cylinders. No
  //    saturation test here: the black paint's shading in the AI texture is
  //    dark blue-teal (sat up to 1.0), and requiring achromatic left 17% of
  //    the car — fenders, rocker, grille — unpainted black. Real glass is
  //    already excluded above (rule 5, light blue) and the wheels (rule 1).
  //    Mint cars only: near-white texels away from the front face are white
  //    body panels (groupb flares/rear panel), not lights — paint them.
  //    Kenney cars are excluded: their near-white side texels are windows.
  // Achromatic-light body: near-white cabin texels are windows (Kenney
  // windows are near-white; Mint glass is caught by rules 5/6), not panels.
  if (m.bodyIsLight && lum > 170 && sat < 0.2
      && y > 0.15 * m.hy && Math.abs(xc) < 0.85 * m.hx && Math.abs(zc) < 0.75 * m.hz && ny < 0.75) return 3;
  if (!m.bodyIsDark) {
    if (sat > 0.2 && hueDiff(hue, m.bodyHue) < 40) return 0;
    if (m.isMint && lum > 190 && sat < 0.2 && zc <= 0.7 * m.hz) return 0;
    // White/silver body panels paint like dark-body panels do (mirror of
    // the lum < 115 rule below); saturated stripes keep their colour
    // because they fail the saturation test.
    if (m.bodyIsLight && sat < 0.2 && lum >= 100) return 0;
  } else if (lum < 115) {
    return 0;
  }
  // 8. Everything else (trim, stripes, grey lower panels, plates) stays as baked.
  return 3;
}

/** Classify one vertex of a Kenney wheel mesh: light strip = rim, dark = tyre. */
function classifyWheelVertex(r, g, b, alpha = 255) {
  if (alpha < 128) return 3;
  return srgbLum(r, g, b) > 120 ? 2 : 1;
}

/**
 * Write the `aPart` attribute on one template-mesh geometry. `kind` is
 * 'wheel' (Kenney wheel mesh), 'body' (Kenney body/spoiler) or 'mint'
 * (Mint single mesh). Returns false when classification is impossible
 * (missing/unreadable map or UVs): the caller fails the load so the car
 * stays procedural instead of shipping all-paint (tyres/windows repainted).
 */
function classifyGlbParts(geometry, mat, kind, opts = {}) {
  const td = getTexelData(mat);
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const uv = td ? uvAttribute(geometry, td) : null;
  if (!td || !pos || !uv) return false;
  const isMint = kind === 'mint';
  const m = opts.measure || measureMesh(geometry, td, isMint);
  m.isMint = isMint;
  // Cycle 6 (AUD8-LOW-01/02): the rim-disc boundary is decided per fragment
  // from the exact local position (see paintMaterial), so the classifier
  // records the measured wheel axles on the material for the shader: axle
  // centre (ay, az), tyre radius R, recessed rim plane rimX, outer face
  // faceX, open-wheel flag, and the mesh half-width hx. Plain numbers only:
  // Material.clone() deep-copies userData, so the painted per-car clone
  // keeps them. Multi-mesh parts sharing one material must not overwrite
  // each other's material copy (opts.storeAxles); there is deliberately no
  // per-geometry copy: paintMaterial reads the material's, and for
  // non-identity parts the union-space axles would not match the geometry's
  // local positions the shader tests, so those parts use the vertex
  // classification fallback instead.
  if (isMint && m.axles.length) {
    const wax = {
      hx: m.hx,
      axles: m.axles.map((a) => ({ ay: a.ay, az: a.az, R: a.R, rimX: a.rimX || 0, faceX: a.faceX || 0, openWheel: !!a.openWheel })),
    };
    if (opts.storeAxles !== false) mat.userData.wheelAxles = wax;
  }
  const parts = new Float32Array(pos.count);
  const v = new THREE.Vector3(), nv = new THREE.Vector3();
  const nm = opts.matrix ? new THREE.Matrix3().getNormalMatrix(opts.matrix) : null;
  for (let i = 0; i < pos.count; i++) {
    const [r, g, b, al] = texelAt(td, uv.getX(i), uv.getY(i));
    if (kind === 'wheel') {
      parts[i] = classifyWheelVertex(r, g, b, al);
    } else {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
      nv.set(nor ? nor.getX(i) : 0, nor ? nor.getY(i) : 0, nor ? nor.getZ(i) : 0);
      if (opts.matrix) { v.applyMatrix4(opts.matrix); nv.applyMatrix3(nm).normalize(); }
      parts[i] = classifyBodyVertex(r, g, b, v.x, v.y, v.z, nv.x, nv.y, nv.z, m, al);
    }
  }
  geometry.setAttribute('aPart', new THREE.BufferAttribute(parts, 1));
  return true;
}
/**
 * Re-tint one GLB material to a paint colour, in the shader — but only the
 * body panels (part 0). The per-vertex `aPart` attribute (see
 * classifyGlbParts) keeps the rest honest: tyres (part 1) go flat
 * near-black, lights and rims (part 2) go white, glass (part 4) is lifted
 * to blue-grey, trim/stripes (part 3) keep their baked texel. The material
 * is cloned per car, so one car's paint never leaks into another car
 * sharing the template; the clone is tagged `glb-paint` so disposeCarMesh()
 * frees it (the template's own material is never touched). Wheels get the
 * same material: their parts are only 2/1, so the paint uniform never
 * touches them.
 */
function paintMaterial(mat, color) {
  if (!mat || typeof mat.clone !== 'function') return mat;
  const m = mat.clone();
  m.userData.role = 'glb-paint';
  // AUD8-INFO-01: the template material is flagged shared by markShared, and
  // Material.clone() copies userData — but this clone is per car and
  // scene-owned, so it must NOT inherit the shared flag (disposeScene skips
  // shared materials, and race.js never calls disposeCarMesh).
  m.userData.shared = false;
  const paint = new THREE.Color(color);   // sRGB hex -> linear working space, matching the decoded map texel
  // Cycle 6 (AUD8-LOW-01/02): wheel-axle data for the fragment-level rim
  // disc (measured by classifyGlbParts, stored on the template material).
  // Zeroed on cars without axles (Kenney), where the override is inert.
  const wax = mat.userData.wheelAxles || null;
  const axleVecs = [], axleXVecs = [];
  for (let i = 0; i < 4; i++) {
    const a = wax && wax.axles[i];
    axleVecs.push(new THREE.Vector4(a ? a.ay : 0, a ? a.az : 0, a ? a.R : 0, a && a.openWheel ? 1 : 0));
    axleXVecs.push(new THREE.Vector4(a ? a.rimX : 0, a ? a.faceX : 0, 0, 0));
  }
  const wheelHx = wax ? wax.hx : 0;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPaint = { value: paint };
    sh.uniforms.uAxles = { value: axleVecs };
    sh.uniforms.uAxleX = { value: axleXVecs };
    sh.uniforms.uWheelHx = { value: wheelHx };
    // AUD7-LOW-01/LOW-02 (cycle 5): vPart is a SMOOTH varying, and the part
    // values are ordered so parts that touch in the mesh are adjacent in
    // value (0 paint, 1 tyre, 2 white, 3 keep, 4 glass — see the file
    // header). A triangle spanning two parts then blends only between those
    // two, and the boundary splits cleanly at the midpoint. The previous
    // order put white (2) between paint (0) and tyre (3), so every wheel
    // edge grew a bright white stripe; a flat varying was tried instead and
    // made things worse — each boundary triangle rendered as one part, so
    // the rims got jagged black bites and the formula's disc went mostly
    // black. White is matched on a narrow band (1.8-2.2) around its exact
    // value 2.0, so a paint-to-trim boundary shows mostly a dark band (a
    // panel gap), not a white outline.
    // Cycle 6 (AUD8-LOW-01/02): the smooth varying still leaves the rim
    // disc ragged — the wheel face is triangulated with 0.1-0.46R edges
    // (probe-cycle6), so the white/tyre boundary follows triangle edges
    // and single tyre vertices carve black bites into the disc. The disc
    // is therefore decided per fragment below, from the exact local
    // position (vLocalPos) against the measured axles: a true circle with
    // a 1-2 px antialiased edge, independent of the triangulation. The
    // vertex classification stays as the fallback and the harness metric.
    sh.vertexShader = 'attribute float aPart;\nvarying float vPart;\nvarying vec3 vLocalPos;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vPart = aPart;\n  vLocalPos = position;');
    // NOTE: uPaint/vPart are declared exactly once, after <common> — declaring
    // them twice (e.g. also as a prefix) fails shader compilation and the car
    // renders invisible (only its shadow shows).
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uPaint;\nvarying float vPart;\nuniform vec4 uAxles[4];\nuniform vec4 uAxleX[4];\nuniform float uWheelHx;\nvarying vec3 vLocalPos;')
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec3 tex = diffuseColor.rgb;
        // Rim disc, per fragment (cycle 6): the nearest measured axle in the
        // y/z plane; the wheel region is the tyre radius (extended to 1.03R
        // so the tread's outer edge — the orange ring on the formula — is
        // tyre, not paint; the fender arch wraps the tyre at ~1.05R+, so
        // 1.03R stays clear of it), outboard of the body centre, and below
        // the arch lip on fendered cars. The tread's true outer radius runs
        // to ~1.08R, so the bottom of the tyre (dy < -0.5R, where no
        // bodywork sits — the floor edge is above that and is occluded by
        // the tyre where it overlaps) uses 1.08R, which removes the thin
        // orange line along the tyre's bottom edge without touching the
        // arch sides. Inside it the rim is a clean disc (d < 0.6R) with a
        // 1-2 px antialiased edge from fwidth; on an open wheel the rim is
        // recessed, so the outboard sidewall face stays tyre even inside
        // the disc radius and the white ends halfway across the depth
        // skirt to the rim plane. The |x| gate is 0.40hx (not 0.45hx): the
        // tyre's inner sidewall sits at ~0.45hx, and at 0.45hx its paint-
        // classified fragments showed as a thin orange band below the disc;
        // the floor/nose inside 0.40hx are far from every axle (d > wheelR)
        // or occluded by the tyre, so they stay paint.
        bool wheelDone = false;
        {
          vec4 bestA = vec4(0.0); vec4 bestX = vec4(0.0);
          float bestD = 1e9;
          for (int i = 0; i < 4; i++) {
            vec4 a = uAxles[i];
            if (a.z <= 0.0) continue;
            float d = distance(vLocalPos.yz, a.xy);
            if (d < bestD) { bestD = d; bestA = a; bestX = uAxleX[i]; }
          }
          float dy = vLocalPos.y - bestA.x;
          float wheelR = bestA.z * (dy < -0.5 * bestA.z ? 1.08 : 1.03);
          if (bestA.z > 0.0 && abs(vLocalPos.x) > 0.40 * uWheelHx && bestD < wheelR
              && (vLocalPos.y <= bestA.x + 0.3 * bestA.z || bestA.w > 0.5)) {
            float r = bestD / bestA.z;
            float aa = fwidth(r) + 0.003;
            float rimW = 1.0 - smoothstep(0.6 - aa, 0.6 + aa, r);
            if (bestA.w > 0.5) {
              float mid = bestX.x + 0.5 * (bestX.y - bestX.x);
              rimW *= 1.0 - smoothstep(mid, mid + 0.02 * uWheelHx, abs(vLocalPos.x));
            }
            diffuseColor.rgb = mix(vec3(0.06), vec3(0.96), rimW);
            wheelDone = true;
          }
        }
        if (!wheelDone) {
          if (vPart < 0.5) {
            // Body panels: paint colour scaled by the texel's luminance, with a
            // floor so near-black texels still read as the paint.
            float lum = dot(tex, vec3(0.299, 0.587, 0.114));
            diffuseColor.rgb = uPaint * (0.45 + 0.55 * smoothstep(0.0, 0.55, lum));
          } else if (vPart < 1.5) {
            // Tyres: flat near-black, NOT the baked texel — the Mint atlas
            // maps tyre faces onto body-colour texels, so keeping the texel
            // left orange torn patches on the tyres (AUD7-LOW-02, cycle 5).
            diffuseColor.rgb = vec3(0.06);
          } else if (vPart >= 1.8 && vPart < 2.2) {
            // Lights and rims: white in every paint colour (forces part 2 white (lights, rims)).
            // Narrow band around the exact value 2.0 (see the note above).
            diffuseColor.rgb = vec3(0.96);
          } else if (vPart > 3.5) {
            // Glass: lift the texel towards blue-grey so windows read as glass
            // instead of solid black, in every paint colour.
            diffuseColor.rgb = tex * 0.35 + vec3(0.30, 0.42, 0.52) * 0.65;
          }
          // Part 3 (trim/stripes/plates) and the narrow bands either side of
          // part 2 keep the baked texel.
        }
      }`);
  };
  m.customProgramCacheKey = () => 'glb-paint-v6';
  return m;
}

/** Paint every mesh of a cloned GLB car (body + wheels) to `color`. */
function applyGlbPaint(root, color) {
  if (!root || color === undefined || color === null) return;
  const painted = new Map();   // template material -> painted clone (shared parts stay shared)
  root.traverse((o) => {
    if (!o.isMesh) return;
    const src = o.material;
    if (!src || Array.isArray(src)) return;
    if (!painted.has(src)) painted.set(src, paintMaterial(src, color));
    o.material = painted.get(src);
  });
}

/**
 * Clone a loaded GLB car, with the same userData contract as buildCarMesh():
 * { wheels, frontWheels, body, brakeLights: [] }. Returns null if not loaded
 * (the caller falls back to the procedural car). `color` is the paint
 * (0xRRGGBB): the body is re-tinted to it, see paintMaterial(). Clones share
 * geometry with the template; body materials are cloned per car for paint.
 * Do not clone() a built car: userData holds object references (wheels,
 * body) and three JSON-copies userData on clone, which throws on the
 * circular graph. Build a fresh car instead.
 */
export function buildGlbCarMesh(shape, color) {
  const template = TEMPLATES.get(shape);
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
  applyGlbPaint(g, color);
  g.userData = { wheels, frontWheels, body, brakeLights: [] };
  attachExhausts(g, shape, 'glb');
  return g;
}

/** Exhaust pipes per shape: 1 for the roadster, the two rally cars and the
 * single-seater (central), 2 for the V6/V8/V10/turbo GTs, 4 for the V12s.
 * Grounded in the car data (see data.js): the V12s are the only 4-pipe cars;
 * the rally cars and the roadster are single-pipe; the formula car is a
 * single central pipe. */
const EXHAUST_COUNT = {
  classic: 1, rally: 1, groupb: 1, formula: 1,
  raiden: 2, muscle: 2, pony: 2, mamba: 2, super: 2, kaze: 2,
  v12: 4, centro: 4,
};

/** Shared exhaust assets: dark metal pipe with a wider tip. The materials
 * carry no `userData.role`, so disposeCarMesh leaves them alone. */
let EXHAUST_PIPE = null, EXHAUST_TIP = null, EXHAUST_MAT = null, EXHAUST_TIP_MAT = null;
function exhaustAssets() {
  if (!EXHAUST_PIPE) {
    EXHAUST_PIPE = new THREE.CylinderGeometry(0.05, 0.05, 0.35, 12);
    EXHAUST_TIP = new THREE.CylinderGeometry(0.068, 0.068, 0.12, 12);
    EXHAUST_MAT = new THREE.MeshStandardMaterial({ color: 0x2a2d30, metalness: 0.85, roughness: 0.35 });
    EXHAUST_TIP_MAT = new THREE.MeshStandardMaterial({ color: 0x17181a, metalness: 0.9, roughness: 0.25 });
    for (const o of [EXHAUST_PIPE, EXHAUST_TIP, EXHAUST_MAT, EXHAUST_TIP_MAT]) o.userData.shared = true;
  }
  return { pipe: EXHAUST_PIPE, tip: EXHAUST_TIP, mat: EXHAUST_MAT, tipMat: EXHAUST_TIP_MAT };
}

/**
 * Bolt exhaust pipes onto a built car group, measured from the car's own
 * bounds so they sit right on every model. The rear plane is measured at
 * pipe height near the pipe positions, so a rear wing/endplates behind the
 * bumper do not leave the pipes floating; the shadow proxy and glow halos
 * are excluded from every bound, so placement does not depend on whether
 * the car was built with a shadow proxy. The pipes
 * are cylinders along Z with a wider tip, their rear ends just past the
 * rearmost point, and the tip positions are stored on userData.exhaustTips
 * for the flame fx. Call after the group's userData is set: it extends it,
 * never replaces it. `variant` ('glb', 'proc:high', 'proc:low') keys the
 * placement cache: placement is deterministic per shape+variant and
 * colour-independent, so the vertex scan runs once, not per spawn. Callers
 * that cannot name their variant get the uncached scan.
 */
const EXHAUST_CACHE = new Map();
export function attachExhausts(group, shape, variant = '') {
  if (group.userData.exhaustTips) return group.userData.exhaustTips;   // never duplicate pipes
  const count = Object.prototype.hasOwnProperty.call(EXHAUST_COUNT, shape) ? EXHAUST_COUNT[shape] : 2;
  const { pipe, tip, mat, tipMat } = exhaustAssets();
  const cacheKey = variant ? `${String(shape)}|${variant}` : null;   // String(): Symbol shapes must not throw
  const cached = cacheKey ? EXHAUST_CACHE.get(cacheKey) : null;
  if (cached) return placeExhausts(group, pipe, tip, mat, tipMat, cached.xs, cached.y, cached.minZ);
  const body = group.userData.body || null;
  group.updateMatrixWorld(true);
  const skip = (o) => o.userData.shadowProxy || o.userData.exhaust || o.material?.userData?.role === 'glow';
  const invGroup = group.matrixWorld.clone().invert();
  const meshBox = (root) => {
    const out = new THREE.Box3();
    root.traverse((o) => {
      if (!o.isMesh || skip(o) || !o.geometry?.attributes?.position) return;
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      out.union(o.geometry.boundingBox.clone().applyMatrix4(new THREE.Matrix4().multiplyMatrices(invGroup, o.matrixWorld)));
    });
    return out;
  };
  const bodyBox = meshBox(body || group);
  const groupBox = body ? meshBox(group) : bodyBox;
  if (bodyBox.isEmpty() || !isFinite(bodyBox.min.x) || !isFinite(groupBox.min.z)) { group.userData.exhaustTips = []; return []; }
  const halfW = (bodyBox.max.x - bodyBox.min.x) / 2, cx = (bodyBox.max.x + bodyBox.min.x) / 2;
  const y = Math.max(0.22, Math.min(0.45, bodyBox.min.y + 0.12));   // just under the rear bumper
  // lateral positions as fractions of half-width: 1 pipe centre, 2 at ±0.45,
  // 4 at ±0.25 and ±0.55
  const fracs = count === 1 ? [0] : count === 2 ? [-0.45, 0.45] : [-0.55, -0.25, 0.25, 0.55];
  const xs = fracs.map((f) => cx + f * halfW);
  // Rear plane at pipe height, near a pipe: the rearmost low vertex there is
  // the bumper/diffuser, not the wing above it or the endplates outboard.
  let rearZ = Infinity;
  const v = new THREE.Vector3();
  group.traverse((o) => {
    if (!o.isMesh || skip(o)) return;
    const P = o.geometry?.attributes?.position;
    if (!P) return;
    const mtx = new THREE.Matrix4().multiplyMatrices(invGroup, o.matrixWorld);
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).applyMatrix4(mtx);
      if (v.y < 0.02 || v.y > 0.55) continue;
      if (!xs.some((x) => Math.abs(v.x - x) < 0.32)) continue;
      if (v.z < rearZ) rearZ = v.z;
    }
  });
  const minZ = isFinite(rearZ) ? rearZ : groupBox.min.z;   // bumper plane (fallback: rearmost point)
  if (cacheKey) EXHAUST_CACHE.set(cacheKey, { xs: [...xs], y, minZ });
  return placeExhausts(group, pipe, tip, mat, tipMat, xs, y, minZ);
}

function placeExhausts(group, pipe, tip, mat, tipMat, xs, y, minZ) {
  const tips = [];
  for (const x of xs) {
    const p = new THREE.Mesh(pipe, mat);
    p.rotation.x = Math.PI / 2;                 // cylinder axis along Z
    p.position.set(x, y, minZ + 0.10);          // rear end pokes 0.075 m past the bumper plane
    p.castShadow = false;
    p.userData.exhaust = true;
    const t = new THREE.Mesh(tip, tipMat);
    t.rotation.x = Math.PI / 2;
    t.position.set(x, y, minZ - 0.02);          // wider tip, rear end at minZ - 0.08
    t.castShadow = false;
    t.userData.exhaust = true;
    group.add(p, t);
    tips.push(new THREE.Vector3(x, y, minZ - 0.08));
  }
  group.userData.exhaustTips = tips;
  return tips;
}

// ---------------------------------------------------------------------------
// Traffic vehicles (Polyfork, CC BY 4.0 + Kenney, CC0). Separate wheels + steer nodes,
// so they drive like the roster Kenney cars: wheels spin and steer.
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
  try { validateGlbMeshes(meshes); } catch { return null; }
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
