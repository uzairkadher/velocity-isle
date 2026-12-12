// "Surface" materials: many plain-coloured materials folded into one draw call.
//
// Meshes are merged by material to save draw calls, but a merged mesh still costs one draw
// per material, and the car models and roadside props use dozens of materials that differ
// only in colour, roughness, metalness and glow. foldKey() says which materials can be
// folded together; their values are written into each vertex and surfaceMaterial() returns
// one shared material that reads them, with the same lighting as the materials it replaces.
//
// The per-vertex values are packed into bytes (12 per vertex instead of 32-40 as floats):
//   color  4 × u8  the colour in sRGB, as the 8-bit hex it was written in (exact), decoded to
//                  linear in the vertex shader; the 4th byte is 255 (opaque)
//   aSurf  4 × u8  roughness, metalness, clearcoat, clearcoat roughness
//   aEmis  4 × u8  emissive colour in sRGB, and its intensity / EMIS_MAX
// Four components, not three, keep every attribute 4-byte aligned (3-byte formats are
// converted on the CPU by some GPU drivers).
import * as THREE from 'three';

/**
 * The fold group a material belongs to, or null when it has to stay a material of its own:
 * textures, transparency, a per-car role (paint, lamps that switch), its own shader, ...
 */
export function foldKey(m) {
  if (!m || m.userData.role || m.userData.noFold || m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile) return null;
  if (m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey) return null;
  if (!(m.type === 'MeshStandardMaterial' || m.type === 'MeshPhysicalMaterial')) return null;
  if (m.transparent || m.opacity < 1 || m.alphaTest > 0 || m.vertexColors || m.wireframe) return null;
  // an invisible or clipped material folded into a visible batch would render
  // with the batch's state; keep those as materials of their own
  if (m.visible === false || (m.clippingPlanes && m.clippingPlanes.length)) return null;
  for (const k of Object.keys(m)) if (m[k] && m[k].isTexture) return null;   // map, emissiveMap, ...
  if (m.type === 'MeshPhysicalMaterial' && (m.transmission > 0 || m.sheen > 0 || m.iridescence > 0 || m.anisotropy > 0 || m.dispersion > 0)) return null;
  // shader defines are not copied to the shared material; the built-in
  // STANDARD/PHYSICAL defaults every standard/physical material carries are fine
  if (m.defines && Object.entries(m.defines).some(([k, v]) => !((k === 'STANDARD' || k === 'PHYSICAL') && v === ''))) return null;
  // Every render-state field the shared material inherits from its first member
  // must be in the key, or a later material differing only there renders with
  // the first one's state (depth/blending/polygon offset, physical specular...).
  const phys = m.type === 'MeshPhysicalMaterial'
    ? [m.ior, m.specularIntensity, m.specularColor?.getHexString(), m.attenuationColor?.getHexString(), m.attenuationDistance, m.thickness,
       m.clearcoatNormalScale?.x, m.clearcoatNormalScale?.y, m.sheenColor?.getHexString(), m.sheenRoughness]
    : [];
  return [m.type, m.side, m.flatShading, m.fog, m.toneMapped, m.depthWrite, m.depthTest, m.blending,
    m.blendSrc, m.blendDst, m.blendEquation, m.blendSrcAlpha, m.blendDstAlpha, m.blendEquationAlpha,
    m.alphaHash, m.depthFunc, m.stencilWrite, m.stencilFunc, m.stencilRef, m.stencilFuncMask,
    m.stencilFail, m.stencilZFail, m.stencilZPass, m.stencilWriteMask,
    m.premultipliedAlpha, m.forceSinglePass, m.clipIntersection,
    m.alphaToCoverage, m.colorWrite, m.polygonOffset, m.polygonOffsetFactor, m.polygonOffsetUnits,
    m.dithering, m.shadowSide, m.clipShadows, m.envMapIntensity, m.reflectivity,
    m.blendColor?.getHexString(), m.blendAlpha, m.precision, ...phys].join('|');
}

/** Largest emissive intensity a folded material can carry (car daytime lights use 3.2). */
const EMIS_MAX = 4;

/** GLSL: sRGB (0-1) to linear, for colours stored as sRGB bytes. */
export const SRGB_TO_LINEAR_GLSL = 'vec3 srgbToLinear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }\n';

/** A linear colour channel (0-1) as an sRGB byte. */
export function srgbByte(x) {
  if (!Number.isFinite(x)) return 0;
  x = Math.min(1, Math.max(0, x));
  return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055));
}

const MATS = new Map();
let _warnedShader = false;
/** The shared material for a fold key (built from the first material seen with it). */
export function surfaceMaterial(key, like) {
  if (MATS.has(key)) return MATS.get(key);
  const physical = like.type === 'MeshPhysicalMaterial';
  const opts = { vertexColors: true, roughness: 1, metalness: 1, emissive: 0xffffff, side: like.side, flatShading: like.flatShading, fog: like.fog, toneMapped: like.toneMapped,
    depthWrite: like.depthWrite, depthTest: like.depthTest, blending: like.blending, alphaToCoverage: like.alphaToCoverage,
    blendSrc: like.blendSrc, blendDst: like.blendDst, blendEquation: like.blendEquation,
    blendSrcAlpha: like.blendSrcAlpha, blendDstAlpha: like.blendDstAlpha, blendEquationAlpha: like.blendEquationAlpha,
    alphaHash: like.alphaHash, depthFunc: like.depthFunc, stencilWrite: like.stencilWrite, stencilFunc: like.stencilFunc,
    stencilRef: like.stencilRef, stencilFuncMask: like.stencilFuncMask, stencilFail: like.stencilFail,
    stencilZFail: like.stencilZFail, stencilZPass: like.stencilZPass, stencilWriteMask: like.stencilWriteMask,
    premultipliedAlpha: like.premultipliedAlpha, forceSinglePass: like.forceSinglePass, clipIntersection: like.clipIntersection,
    colorWrite: like.colorWrite, polygonOffset: like.polygonOffset, polygonOffsetFactor: like.polygonOffsetFactor,
    polygonOffsetUnits: like.polygonOffsetUnits, dithering: like.dithering, shadowSide: like.shadowSide,
    clipShadows: like.clipShadows, envMapIntensity: like.envMapIntensity,
    blendColor: like.blendColor?.clone(), blendAlpha: like.blendAlpha, precision: like.precision };
  // reflectivity is a physical-only property: passing it (undefined) to a
  // standard material logs a THREE warning per fold group
  const m = physical ? new THREE.MeshPhysicalMaterial({ ...opts, clearcoat: 1, reflectivity: like.reflectivity, ior: like.ior, specularIntensity: like.specularIntensity,
    specularColor: like.specularColor?.clone(), attenuationColor: like.attenuationColor?.clone(),
    attenuationDistance: like.attenuationDistance, thickness: like.thickness,
    clearcoatNormalScale: like.clearcoatNormalScale?.clone(), sheenColor: like.sheenColor?.clone(),
    sheenRoughness: like.sheenRoughness }) : new THREE.MeshStandardMaterial(opts);
  m.onBeforeCompile = (sh) => {
    // Every replace target must exist in the shader as handed to us: the
    // clearcoat assignments live inside the lights_physical_fragment
    // CHUNK, not in ShaderLib.physical.fragmentShader, so replacing those
    // lines matched nothing and every folded physical material silently
    // rendered clearcoat 1 / roughness 0. Replace the include line and
    // override after it instead (material is in scope there), and warn
    // once if a three.js upgrade moves any target again.
    const targets = ['#include <begin_vertex>', '#include <color_vertex>'];
    const fragTargets = ['#include <roughnessmap_fragment>', '#include <metalnessmap_fragment>', '#include <emissivemap_fragment>'];
    if (physical) fragTargets.push('#include <lights_physical_fragment>');
    const missing = [...targets.filter(t => !sh.vertexShader.includes(t)), ...fragTargets.filter(t => !sh.fragmentShader.includes(t))];
    if (missing.length && !_warnedShader) {
      _warnedShader = true;
      console.warn(`[surface] shader replace target(s) missing: ${missing.join(', ')}; per-vertex surface values may not apply`);
    }
    sh.vertexShader = 'attribute vec4 aSurf;\nattribute vec4 aEmis;\nvarying vec4 vSurf;\nvarying vec3 vEmis;\n' + SRGB_TO_LINEAR_GLSL
      + sh.vertexShader
        .replace('#include <begin_vertex>', `#include <begin_vertex>\n  vSurf = aSurf; vEmis = srgbToLinear(aEmis.rgb) * aEmis.a * ${EMIS_MAX.toFixed(1)};`)
        .replace('#include <color_vertex>', '#include <color_vertex>\n  vColor.rgb = srgbToLinear(vColor.rgb);');
    sh.fragmentShader = 'varying vec4 vSurf;\nvarying vec3 vEmis;\n'
      + sh.fragmentShader
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurf.x;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurf.y;')
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = vEmis;');
    // Clearcoat fields exist only on MeshPhysicalMaterial's shader struct:
    // appending these assignments to the MeshStandardMaterial fold variant
    // fails shader compilation ('clearcoat': no such field in structure
    // 'PhysicalMaterial') and the folded standard materials do not render.
    if (physical) {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n  material.clearcoat = vSurf.z; material.clearcoatRoughness = vSurf.w;');
    }
  };
  m.customProgramCacheKey = () => 'surface9:' + (physical ? 'physical' : 'standard');
  m.userData.shared = true;     // one per fold key for the whole game: never freed with a chunk
  m.userData.surface = true;
  MATS.set(key, m);
  return m;
}

const tmp = new THREE.Color();
/**
 * Per-vertex surface values for `count` vertices of material `m`, written at vertex offset
 * `o` into arrays { col, surf, emis } from surfaceArrays.
 */
// separate warn-once flags: one shared flag let the first warning of any
// kind suppress the other two forever
let _warnedWrite = false, _warnedEmissive = false, _warnedRead = false;
export function writeSurface(arrays, o, count, m) {
  const { col, surf, emis } = arrays;
  // typed-array writes out of bounds silently no-op, leaving black vertices;
  // clamp to the arrays and say so (once) instead. Floor unconditionally:
  // an in-range fractional offset used to pass the clamp and write
  // misaligned bytes across two vertices. Cap by the shortest array: a
  // short surf/emis silently dropped writes past its length.
  const cap = Math.min(Math.floor((col?.length || 0) / 4), Math.floor((surf?.length || 0) / 4), Math.floor((emis?.length || 0) / 4));
  const oIn = o, countIn = count;
  o = Math.max(0, Math.floor(o) || 0);
  count = Math.max(0, Math.floor(count) || 0);
  if (!(oIn >= 0) || !(countIn >= 0) || o + count > cap) {
    if (!_warnedWrite) { _warnedWrite = true; console.warn(`[surface] writeSurface offset ${oIn} count ${countIn} outside ${cap} vertices; clamped`); }
    o = Math.min(cap, o);
    count = Math.min(cap - o, count);
  }
  if ((m.emissiveIntensity ?? 1) > EMIS_MAX && !_warnedEmissive) {
    _warnedEmissive = true;
    console.warn(`[surface] emissiveIntensity ${m.emissiveIntensity} exceeds EMIS_MAX ${EMIS_MAX}; clamped in the byte packing`);
  }
  const byte = (x) => Math.round(255 * Math.min(1, Math.max(0, isFinite(x) ? x : 0)));
  m.color.getRGB(tmp, THREE.SRGBColorSpace);
  const c0 = byte(tmp.r), c1 = byte(tmp.g), c2 = byte(tmp.b);
  m.emissive.getRGB(tmp, THREE.SRGBColorSpace);
  const e0 = byte(tmp.r), e1 = byte(tmp.g), e2 = byte(tmp.b);
  const ei = byte((m.emissiveIntensity ?? 1) / EMIS_MAX);
  const r = byte(m.roughness), mt = byte(m.metalness);
  const cc = byte(m.clearcoat ?? 0), cr = byte(m.clearcoatRoughness ?? 0);
  for (let i = o * 4, end = (o + count) * 4; i < end; i += 4) {
    col[i] = c0; col[i + 1] = c1; col[i + 2] = c2; col[i + 3] = 255;
    surf[i] = r; surf[i + 1] = mt; surf[i + 2] = cc; surf[i + 3] = cr;
    emis[i] = e0; emis[i + 1] = e1; emis[i + 2] = e2; emis[i + 3] = ei;
  }
}

/** Arrays for writeSurface, sized for `n` vertices (`physical` is accepted for older callers; the layout is the same). */
export function surfaceArrays(n) {
  n = Number.isFinite(n) ? Math.max(0, Math.floor(n)) : 0;
  return { col: new Uint8Array(n * 4), surf: new Uint8Array(n * 4), emis: new Uint8Array(n * 4) };
}

/** Attach the arrays from surfaceArrays to a geometry (normalised bytes: the shader sees 0-1). */
export function setSurfaceAttributes(geo, a) {
  geo.setAttribute('color', new THREE.BufferAttribute(a.col, 4, true));
  geo.setAttribute('aSurf', new THREE.BufferAttribute(a.surf, 4, true));
  geo.setAttribute('aEmis', new THREE.BufferAttribute(a.emis, 4, true));
}

/** Read back one vertex's linear colour and emissive radiance (for building the one-piece car). */
export function readSurface(geo, i, colOut, emisOut) {
  const C = geo?.attributes?.color, E = geo?.attributes?.aEmis;
  i = Math.floor(i);   // a fractional index read a wrong (interpolated) colour
  if (!C || !E || !(i >= 0) || i >= C.count || i >= E.count) {
    if (!_warnedRead) { _warnedRead = true; console.warn('[surface] readSurface on geometry without surface attributes (or bad index); returning black'); }
    colOut.setRGB(0, 0, 0); emisOut.setRGB(0, 0, 0);
    return;
  }
  colOut.setRGB(C.getX(i), C.getY(i), C.getZ(i), THREE.SRGBColorSpace);
  emisOut.setRGB(E.getX(i), E.getY(i), E.getZ(i), THREE.SRGBColorSpace).multiplyScalar(E.getW(i) * EMIS_MAX);
}
