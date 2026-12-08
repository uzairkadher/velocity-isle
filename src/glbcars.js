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
// into a part attribute `aPart` (0 paint, 1 keep original, 2 white, 3 tyre,
// 4 glass), using the vertex's own texel colour, position and normal, plus
// the car's measured body hue and (Mint) wheel-axle positions. The shader
// then paints only part 0, forces part 2 white (lights, rims), lifts part 4
// to blue-grey glass, and leaves parts 1/3 alone (trim, stripes, tyres).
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
      // Part-separate the single mesh once (body/wheels/lights/glass are all
      // one mesh here): the attribute lives on the shared template geometry,
      // so every clone of this car inherits it.
      classifyGlbParts(node.geometry, node.material, 'mint');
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
    // Part-separate once, on the shared template geometry (see above).
    classifyGlbParts(node.geometry, node.material, name.startsWith('wheel-') ? 'wheel' : 'body');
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
  loader.setMeshoptDecoder(MeshoptDecoder);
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

// ---------------------------------------------------------------------------
// Part classification (paint v2). Runs once per template mesh at preload and
// writes a per-vertex `aPart` attribute (same pattern as the procedural cars'
// `aRole` in carmodels.js): 0 = body paint, 1 = keep original texel, 2 = white
// (lights, rims), 3 = tyre (keep original dark rubber), 4 = glass.
// A vertex is classified from its own texel colour (sRGB), its geometry-space
// position/normal, the mesh's measured body hue, and (Mint single-mesh cars)
// the wheel-axle cylinders. Measured from the GLBs on 8 Dec 2026:
//   Kenney palette: windows near-white, front indicator yellow, trim dark
//     grey, body saturated, wheels tyre dark-grey strip + light rim strip.
//   Mint atlas: windows light blue (vintage/kaze) or dark grey (muscle,
//     fiamma, mamba), headlights tiny near-white spots at the front, rims
//     sample body-colour texels (so colour alone cannot find them — the
//     axle-distance rule does), tyres near-black, stripes/trim dark.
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
  if (TEXEL_CACHE.has(mat)) return TEXEL_CACHE.get(mat);
  const img = mat.map.image;
  const w = img.width || img.videoWidth, h = img.height || img.videoHeight;
  if (!w || !h) return null;
  try {
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const cx = cv.getContext('2d', { willReadFrequently: true });
    cx.drawImage(img, 0, 0);
    const data = cx.getImageData(0, 0, w, h).data;
    const out = { data, w, h };
    TEXEL_CACHE.set(mat, out);
    return out;
  } catch (e) {
    console.warn('[glbcars] could not read texture pixels for part classification:', e);
    return null;
  }
}
function texelAt(td, u, v) {
  // glTF UVs have v=0 at the top of the image (GLTFLoader keeps flipY=false).
  const x = Math.min(td.w - 1, Math.max(0, Math.floor(u * td.w)));
  const y = Math.min(td.h - 1, Math.max(0, Math.floor(v * td.h)));
  const i = (y * td.w + x) * 4;
  return [td.data[i], td.data[i + 1], td.data[i + 2]];
}

/**
 * Measure one mesh: geometry bounds, dominant saturated body hue (area
 * weighted, from triangle-centroid texels; null when the body is achromatic,
 * e.g. the black vintage car), and — for single-mesh Mint cars — the four
 * wheel-axle cylinders (centre + tyre radius in the y/z plane, per corner).
 */
function measureMesh(geometry, td, isMint) {
  const pos = geometry.attributes.position;
  const uv = geometry.attributes.TEXCOORD_0 || geometry.attributes.uv;
  const idx = geometry.index;
  const n = idx ? idx.count : pos.count;
  let hx = 0, hy = 0, hz = 0;
  for (let i = 0; i < pos.count; i++) {
    hx = Math.max(hx, Math.abs(pos.getX(i)));
    hy = Math.max(hy, Math.abs(pos.getY(i)));
    hz = Math.max(hz, Math.abs(pos.getZ(i)));
  }
  const hueBins = new Float32Array(24);   // 15-degree bins
  let satArea = 0, totalArea = 0;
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
    totalArea += area;
    if (td && uv) {
      const mu = (uv.getX(a) + uv.getX(b) + uv.getX(c)) / 3;
      const mv = (uv.getY(a) + uv.getY(b) + uv.getY(c)) / 3;
      const [r, g, bl] = texelAt(td, mu, mv);
      const sat = srgbSat(r, g, bl);
      if (sat > 0.3 && srgbLum(r, g, bl) > 20) {
        const h = srgbHue(r, g, bl);
        if (h >= 0) { hueBins[Math.floor(h / 15) % 24] += area; satArea += area; }
      }
    }
    if (isMint) {
      const cy = (pos.getY(a) + pos.getY(b) + pos.getY(c)) / 3;
      const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
      if (cy < 0.1 * hy && Math.abs(cx) > 0.5 * hx && Math.abs(cz) > 0.45 * hz) {
        quad[`${Math.sign(cx)},${Math.sign(cz)}`].push([cy, cz]);
      }
    }
  }
  let bodyHue = null;
  if (satArea > 0.05 * totalArea) {
    let best = 0;
    for (let i = 1; i < 24; i++) if (hueBins[i] > hueBins[best]) best = i;
    bodyHue = best * 15 + 7.5;
  }
  const axles = [];
  if (isMint) {
    // Robust axle fit: the corner cluster mixes wheel vertices with fender
    // arch vertices (the arch wraps the tyre at ~1.05-1.2x the tyre radius),
    // so a mean centre + max radius overestimates the tyre and the wheel
    // cylinder swallows the fenders (they then keep their baked colour
    // instead of the paint). Median centre + percentile radius, refiltered
    // twice, converges on the tyre itself: the tread ring is the densest
    // distance in the cluster, the fender is a thin outlier shell.
    const med = (arr) => { const s = [...arr].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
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
  return { hx, hy, hz, bodyHue, bodyIsDark: bodyHue === null, axles };
}

/** Classify one vertex of a body mesh (Kenney body/spoiler, or a Mint single mesh). */
function classifyBodyVertex(r, g, b, x, y, z, nx, ny, nz, m) {
  const lum = srgbLum(r, g, b);
  const sat = srgbSat(r, g, b);
  const hue = srgbHue(r, g, b);
  // 1. Mint wheel cylinders: rim disc near the axle, tyre outside it. The
  //    rim face samples body-colour texels, so distance — not colour — splits
  //    them. In the tyre band a vertex is tyre only if it is near-black
  //    achromatic AND shaped like a wheel: the sidewall faces sideways
  //    (|nx| large) in the lower half, or the tread sits on the outer ring
  //    (d > 0.85R). The fender arch wraps the top of the wheel (y above the
  //    axle, d < 0.85R) and the bumper sits in front of it, both with the
  //    same dark texels as the tyre — without the shape test they stay baked
  //    black instead of taking the paint. In the upper arc the arch covers
  //    the sidewall from outside, so even side-facing surfaces there are the
  //    arch, not the visible tyre; they fall through to the paint rules.
  if (m.axles.length) {
    for (const a of m.axles) {
      const d = Math.hypot(y - a.ay, z - a.az);
      // Cylinder fits the tyre tightly (0.98R): the fender arch clears the
      // tyre at ~1.05R+, so it falls through to the body rules and is painted.
      if (d < 0.98 * a.R && Math.abs(x) > 0.45 * m.hx) {
        if (d < 0.6 * a.R) return 2;   // rim disc -> white
        const upperArch = y > a.ay + 0.3 * a.R && d < 0.85 * a.R;
        // Alloy rim face (spokes): medium-grey, flat, faces sideways. The
        // low-profile supercar wheels' spokes reach past 0.6R, and their
        // grey texels would otherwise read as tyre and stay dark — the
        // fiamma's rims rendered dark until this rule. White, like the disc.
        if (lum >= 60 && lum <= 170 && sat < 0.25 && Math.abs(nx) > 0.7) return 2;
        if (lum < 90 && sat < 0.25 && !upperArch && (Math.abs(nx) > 0.6 || d > 0.85 * a.R)) return 3;
        break;                          // arch/bumper texels -> paint rules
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
  if (lum > 190 && sat < 0.2 && (z > 0.7 * m.hz || lum > 245)) return 2;
  // 3. Bright warm-yellow front indicators -> white. Restricted to the front
  //    face and to hues away from the body colour: on the yellow kaze the
  //    light-yellow body texels matched this rule and turned half the car
  //    white (49%). Its indicators share the body hue, so they are painted
  //    with the body instead — a tiny area, not half the car.
  if (lum > 170 && hue >= 38 && hue <= 58 && sat > 0.5
      && z > 0.75 * m.hz && hueDiff(hue, m.bodyHue) > 25) return 2;
  // 4. Red/orange lamp texels at the extreme front/rear faces, on cars whose
  //    body is not red — taillights on red cars stay red (same texel as body).
  if (hue >= 0 && hue <= 38 && sat > 0.45 && lum >= 60 && lum <= 200
      && Math.abs(z) > 0.8 * m.hz && hueDiff(hue, m.bodyHue) > 40) return 2;
  // 5. Light-blue glass (vintage/kaze windows). Excluded when the texel is
  //    the body hue itself (blue cars: groupb, race-future).
  if (b - r > 35 && lum > 100 && (m.bodyIsDark || hueDiff(hue, m.bodyHue) > 40)) return 4;
  // 6. Dark glass in the cabin (Mint cars with dark-tinted windows). Skipped
  //    for dark-bodied cars, whose dark cabin texels are body panels, and
  //    for Kenney cars, whose windows are near-white (rule 2). The roof
  //    (up-facing) is never glass.
  if (m.isMint && !m.bodyIsDark && lum < 95 && sat < 0.18
      && y > 0.15 * m.hy && Math.abs(x) < 0.85 * m.hx && Math.abs(z) < 0.75 * m.hz && ny < 0.75) return 4;
  // 7. Body paint: texels in the body-hue family; or, for achromatic bodies
  //    (black vintage), any dark texel outside the wheel cylinders. No
  //    saturation test here: the black paint's shading in the AI texture is
  //    dark blue-teal (sat up to 1.0), and requiring achromatic left 17% of
  //    the car — fenders, rocker, grille — unpainted black. Real glass is
  //    already excluded above (rule 5, light blue) and the wheels (rule 1).
  //    Mint cars only: near-white texels away from the front face are white
  //    body panels (groupb flares/rear panel), not lights — paint them.
  //    Kenney cars are excluded: their near-white side texels are windows.
  if (!m.bodyIsDark) {
    if (sat > 0.2 && hueDiff(hue, m.bodyHue) < 40) return 0;
    if (m.isMint && lum > 190 && sat < 0.2 && z <= 0.7 * m.hz) return 0;
  } else if (lum < 115) {
    return 0;
  }
  // 8. Everything else (trim, stripes, grey lower panels, plates) stays as baked.
  return 1;
}

/** Classify one vertex of a Kenney wheel mesh: light strip = rim, dark = tyre. */
function classifyWheelVertex(r, g, b) {
  return srgbLum(r, g, b) > 120 ? 2 : 3;
}

/**
 * Write the `aPart` attribute on one template-mesh geometry. `kind` is
 * 'wheel' (Kenney wheel mesh), 'body' (Kenney body/spoiler) or 'mint'
 * (Mint single mesh). A missing map/UVs leaves the geometry unclassified
 * (the shader then treats every vertex as paint, the old behaviour).
 */
function classifyGlbParts(geometry, mat, kind) {
  const td = getTexelData(mat);
  const pos = geometry.attributes.position;
  const nor = geometry.attributes.normal;
  const uv = geometry.attributes.TEXCOORD_0 || geometry.attributes.uv;
  if (!td || !pos || !uv) return;
  const isMint = kind === 'mint';
  const m = measureMesh(geometry, td, isMint);
  m.isMint = isMint;
  const parts = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const [r, g, b] = texelAt(td, uv.getX(i), uv.getY(i));
    if (kind === 'wheel') {
      parts[i] = classifyWheelVertex(r, g, b);
    } else {
      parts[i] = classifyBodyVertex(r, g, b,
        pos.getX(i), pos.getY(i), pos.getZ(i),
        nor ? nor.getX(i) : 0, nor ? nor.getY(i) : 0, nor ? nor.getZ(i) : 0, m);
    }
  }
  geometry.setAttribute('aPart', new THREE.BufferAttribute(parts, 1));
}

/**
 * Re-tint one GLB material to a paint colour, in the shader — but only the
 * body panels (part 0). The per-vertex `aPart` attribute (see
 * classifyGlbParts) keeps the rest honest: lights and rims (part 2) go
 * white, glass (part 4) is lifted to blue-grey, trim/stripes/tyres (parts
 * 1/3) keep their baked texel. The material is cloned per car, so one car's
 * paint never leaks into another car sharing the template; the clone is
 * tagged `glb-paint` so disposeCarMesh() frees it (the template's own
 * material is never touched). Wheels get the same material: their parts are
 * only 2/3, so the paint uniform never touches them.
 */
function paintMaterial(mat, color) {
  const m = mat.clone();
  m.userData.role = 'glb-paint';
  const paint = new THREE.Color(color);   // sRGB hex -> linear working space, matching the decoded map texel
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uPaint = { value: paint };
    sh.vertexShader = 'attribute float aPart;\nvarying float vPart;\n' + sh.vertexShader
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vPart = aPart;');
    // NOTE: uPaint/vPart are declared exactly once, after <common> — declaring
    // them twice (e.g. also as a prefix) fails shader compilation and the car
    // renders invisible (only its shadow shows).
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform vec3 uPaint;\nvarying float vPart;')
      .replace('#include <map_fragment>', `#include <map_fragment>
      {
        vec3 tex = diffuseColor.rgb;
        if (vPart < 0.5) {
          // Body panels: paint colour scaled by the texel's luminance, with a
          // floor so near-black texels still read as the paint.
          float lum = dot(tex, vec3(0.299, 0.587, 0.114));
          diffuseColor.rgb = uPaint * (0.45 + 0.55 * smoothstep(0.0, 0.55, lum));
        } else if (vPart > 1.5 && vPart < 2.5) {
          // Lights and rims: white in every paint colour.
          diffuseColor.rgb = vec3(0.96);
        } else if (vPart > 3.5) {
          // Glass: lift the texel towards blue-grey so windows read as glass
          // instead of solid black, in every paint colour.
          diffuseColor.rgb = tex * 0.35 + vec3(0.30, 0.42, 0.52) * 0.65;
        }
        // Parts 1 (trim/stripes/plates) and 3 (tyres) keep the baked texel.
      }`);
  };
  m.customProgramCacheKey = () => 'glb-paint-v2';
  return m;
}

/** Paint every mesh of a cloned GLB car (body + wheels) to `color`. */
function applyGlbPaint(root, color) {
  if (!root || color === undefined || color === null) return;
  const painted = new Map();   // template material -> painted clone (shared parts stay shared)
  root.traverse((o) => {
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
  applyGlbPaint(g, color);
  g.userData = { wheels, frontWheels, body, brakeLights: [] };
  return g;
}

// ---------------------------------------------------------------------------
// Traffic vehicles (Polyfork + Kenney, CC0). Separate wheels + steer nodes,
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

  // Body size in true metres, from the world-space bounds of the body meshes.
  const bodyBox = new THREE.Box3();
  for (const m of bodies) bodyBox.expandByObject(m);
  if (bodyBox.isEmpty()) return null;
  const bodySize = new THREE.Vector3();
  bodyBox.getSize(bodySize);
  const sx = cfg.target.W / bodySize.x;
  const sy = cfg.target.H / bodyBox.max.y;   // height above ground, not bbox height (bus floor sits at 0.34 m)
  const sz = cfg.target.L / bodySize.z;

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
    const axle = new THREE.Vector3();
    m.getWorldPosition(axle);
    const wbox = new THREE.Box3().setFromObject(m);
    const wsize = new THREE.Vector3();
    wbox.getSize(wsize);
    const rTrue = Math.max(wsize.y, wsize.z) / 2;
    const wTrue = wsize.x;
    const ls = new THREE.Vector3();
    m.matrix.decompose(new THREE.Vector3(), new THREE.Quaternion(), ls);
    const rLocal = rTrue / Math.max(Math.abs(ls.y), Math.abs(ls.z), 1e-6);
    const wLocal = wTrue / Math.max(Math.abs(ls.x), 1e-6);
    m.geometry.computeBoundingBox();
    const gb = m.geometry.boundingBox;
    const c = new THREE.Vector3();
    gb.getCenter(c);
    const wsx = WHEEL_W / Math.max(wLocal, 1e-6);
    const wsy = cfg.wheelR / Math.max(rLocal, 1e-6);
    const wsz = cfg.wheelR / Math.max(rLocal, 1e-6);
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
  return root;
}

/**
 * Load all seven traffic GLBs and build their templates. Same idempotent
 * pattern as preloadGlbCars. A failed file logs a warning and leaves that
 * shape out of the traffic pool instead of breaking the game.
 */
export function preloadTrafficCars() {
  if (trafficPreloadPromise) return trafficPreloadPromise;
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  trafficPreloadPromise = (async () => {
    await Promise.all(Object.entries(TRAFFIC_CARS).map(async ([shape, cfg]) => {
      if (TRAFFIC_TEMPLATES.has(shape)) return;
      try {
        const gltf = await loader.loadAsync(`./assets/traffic/${cfg.file}`);
        const t = buildTrafficTemplate(gltf.scene, cfg);
        if (t) TRAFFIC_TEMPLATES.set(shape, t);
        else console.warn(`[glbcars] ${cfg.file}: no body meshes, ${shape} stays out of traffic`);
      } catch (e) {
        console.warn(`[glbcars] ${cfg.file} failed to load, ${shape} stays out of traffic:`, e);
      }
    }));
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
