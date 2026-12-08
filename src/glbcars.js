// GLB cars for Velocity Isle: all twelve roster cars are now real 3D models.
// Five are Kenney Car Kit models (CC0), seven are Mint models (CC0, AI-generated).
//
//   Kenney (separate wheels: spin + steer, like the procedural cars):
//   rally  (Gravel King)   <- sport-hatchback.glb   (hatchback.glb)
//   raiden (Raiden RZ)     <- spoiler-sport-sedan.glb (sedan-sports.glb)
//   centro (Centro GT)     <- futuristic-track-car.glb (race-future.glb)
//   super  (Vortex S9)     <- open-wheel-race-car.glb  (race.glb)
//   hornet (Hornet SS)     <- sedan.glb
//
//   Mint (single mesh: the whole car is one mesh, wheels cannot spin or steer
//   separately, so the whole car rolls/pitches with the body instead):
//   classic (Retro 62)     <- low-poly-vintage-car.glb   (vintage.glb)
//   muscle  (Thunder V8)   <- low-poly-muscle-car.glb    (muscle.glb)
//   groupb  (Group B)      <- low-poly-rally-car.glb     (rally-car.glb)
//   mamba   (Mamba GTS)    <- low-poly-supercar.glb      (supercar.glb)
//   kaze    (Kaze R1)      <- low-poly-sports-car.glb    (sports.glb)
//   fiamma  (Fiamma V12)   <- low-poly-red-sports-car.glb (red-sports.glb)
//   formula (Velocity F1)     <- low-poly-formula-race-car.glb (formula-mint.glb)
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
// nothing. Instead applyGlbPaint() below re-tints the body in the shader
// (a luminance repaint: the texture's shading stays, the hue becomes the
// chosen paint), so every swatch visibly changes the car. No liveries or
// brake lights on GLB cars, unlike the procedural cars.
//
// Hierarchy built here mirrors carkit.js, so car.js works unchanged:
//   root
//    |- body (tag 'body', at PIVOT 0.36 m: roll/pitch only moves the shell)
//    |   '- shell (at -PIVOT: body meshes, in ground space)
//    '- wheel pivots (tag 'steer' on the fronts)
//         '- spin (tag 'spin': rotation.x = wheel spin)
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { PIVOT } from './carkit.js';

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
  hornet: { file: 'sedan.glb', glb: { L: 2.54, W: 1.50, H: 1.30 }, target: { L: 4.84, W: 1.92, H: 1.38 } },
};

/**
 * Mint cars: single mesh, centred on the origin (geometry Y is symmetric
 * about 0, so the mesh must be lifted by half the target height to sit on
 * the ground). glb W/H/L are the measured POSITION bounds. Target heights
 * for classic/muscle/groupb are not in carmodels.js, so E-Type 1.22 m,
 * Mustang fastback 1.35 m and quattro 1.35 m are used.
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
  fiamma: { file: 'red-sports.glb', glb: { L: 1.89, W: 0.96, H: 0.52 }, target: { L: 4.48, W: 1.99, H: 1.12 } },
  formula: { file: 'formula-mint.glb', glb: { L: 1.87, W: 1.62, H: 0.88 }, target: { L: 5.60, W: 2.00, H: 0.95 } },
};

export const isGlbShape = (shape) => Object.prototype.hasOwnProperty.call(GLB_CARS, shape) || Object.prototype.hasOwnProperty.call(MINT_CARS, shape);
export const isMintShape = (shape) => Object.prototype.hasOwnProperty.call(MINT_CARS, shape);

const TEMPLATES = new Map();
let preloadPromise = null;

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

  if (isStatic) {
    // Mint cars: one mesh, centred on the origin, wheels baked in. The whole
    // mesh goes in the shell, lifted so its bottom sits on the ground, and
    // scaled to the target car. wheels/frontWheels stay empty: car.js then
    // spins/steers nothing, and body roll/pitch moves the whole car (a few
    // degrees, like a rigid toy car) instead of just the shell.
    for (const node of [...scene.children]) {
      if (!node.isMesh) continue;
      node.castShadow = true;
      node.receiveShadow = true;
      node.position.set(0, cfg.target.H / 2, 0);
      node.rotation.set(0, 0, 0);
      node.scale.set(sx, sy, sz);
      shell.add(node);
    }
    return root;
  }

  // The GLB nodes are the meshes themselves (body, spoiler, wheel-*), each
  // carrying its translation. Reparent them into the Velocity Isle hierarchy.
  for (const node of [...scene.children]) {
    if (!node.isMesh) continue;
    node.castShadow = true;
    node.receiveShadow = true;
    const name = (node.name || '').toLowerCase();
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
  return root;
}

/**
 * Load all twelve GLBs and build their templates. Safe to call many times: the
 * first call does the work, later calls return the same promise. A failed file
 * logs a warning and leaves that car procedural instead of breaking the game.
 */
export function preloadGlbCars() {
  if (preloadPromise) return preloadPromise;
  const loader = new GLTFLoader();
  const all = [
    ...Object.entries(GLB_CARS).map(([shape, cfg]) => [shape, cfg, false]),
    ...Object.entries(MINT_CARS).map(([shape, cfg]) => [shape, cfg, true]),
  ];
  preloadPromise = (async () => {
    await Promise.all(all.map(async ([shape, cfg, isStatic]) => {
      if (TEMPLATES.has(shape)) return;
      try {
        const gltf = await loader.loadAsync(`./assets/models/${cfg.file}`);
        TEMPLATES.set(shape, buildTemplate(gltf.scene, cfg, isStatic));
      } catch (e) {
        console.warn(`[glbcars] ${cfg.file} failed to load, ${shape} stays procedural:`, e);
      }
    }));
    return TEMPLATES;
  })();
  return preloadPromise;
}

/** True once a shape's GLB template is loaded and ready to clone. */
export const glbReady = (shape) => TEMPLATES.has(shape);

/**
 * Re-tint one body material to a paint colour, in the shader. The baked
 * texture is kept (so panel gaps, shading and details survive) but its hue
 * becomes the paint: each texel is repainted as the paint colour scaled by
 * the texel's luminance, with a floor so near-black texels still read as the
 * paint instead of staying black. Near-white, low-saturation texels
 * (headlights, plates) are left alone. The material is cloned per car, so
 * one car's paint never leaks into another car sharing the template; the
 * clone is tagged `glb-paint` so disposeCarMesh() frees it (the template's
 * own material is never touched). Only body meshes get this: Kenney wheels
 * are separate meshes and are left alone.
 */
function paintMaterial(mat, color) {
  const m = mat.clone();
  m.userData.role = 'glb-paint';
  const paint = new THREE.Color(color);   // sRGB hex -> linear working space, matching the decoded map texel
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPaint = { value: paint };
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uPaint;')
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec3 tex = diffuseColor.rgb;
        float lum = dot(tex, vec3(0.299, 0.587, 0.114));
        vec3 repainted = uPaint * (0.45 + 0.55 * smoothstep(0.0, 0.55, lum));
        float sat = max(tex.r, max(tex.g, tex.b)) - min(tex.r, min(tex.g, tex.b));
        float keepWhite = smoothstep(0.75, 0.95, lum) * (1.0 - smoothstep(0.0, 0.25, sat));
        diffuseColor.rgb = mix(repainted, tex, keepWhite);
      }`);
  };
  m.customProgramCacheKey = () => 'glb-paint';
  return m;
}

/** Paint every body mesh of a cloned GLB car (the meshes under the 'body' group). */
function applyGlbPaint(root, body, color) {
  if (!body || color === undefined || color === null) return;
  const painted = new Map();   // template material -> painted clone (shared parts stay shared)
  body.traverse((o) => {
    if (!o.isMesh) return;
    const src = o.material;
    if (!src) return;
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
  applyGlbPaint(g, body, color);
  g.userData = { wheels, frontWheels, body, brakeLights: [] };
  return g;
}
