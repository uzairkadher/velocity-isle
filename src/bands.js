// Banded ground: alternating light and dark bands of grass running across the road,
// the classic arcade sense-of-speed cue. Each ground vertex stores the sine of its phase
// along the nearest road (so the pattern wraps cleanly round a closed loop and never
// aliases where two roads meet) and its distance from that road; the fragment shader
// picks light or dark from the sign and fades the bands out away from the road.
import * as THREE from 'three';

/**
 * Add the band attributes to a ground geometry.
 * near(x, z) -> { s: metres along the nearest road, dist: metres from its centreline, cycle?: metres per light+dark pair }
 * (ox, oz) is added to the geometry's x/z to get world coordinates.
 */
export function addBandAttributes(geo, near, ox = 0, oz = 0, cycle = 48) {
  const P = geo?.attributes?.position;
  if (!P) { console.warn('[bands] addBandAttributes: geometry has no position attribute'); return; }
  const n = P.count;
  const phase = new Float32Array(n), dist = new Float32Array(n);
  const fallbackCycle = cycle > 0 && isFinite(cycle) ? cycle : 48;
  for (let i = 0; i < n; i++) {
    const r = near(P.getX(i) + ox, P.getZ(i) + oz) || { s: 0, dist: 1e9 };
    const cyc = r.cycle > 0 && isFinite(r.cycle) ? r.cycle : fallbackCycle;
    phase[i] = Math.sin((2 * Math.PI * (r.s || 0)) / cyc);
    dist[i] = isFinite(r.dist) ? r.dist : 1e9;
  }
  geo.setAttribute('aBand', new THREE.BufferAttribute(phase, 1));
  geo.setAttribute('aBandDist', new THREE.BufferAttribute(dist, 1));
}

/** A whole number of band pairs round a loop of length L, each close to `cycle` metres. */
export function loopCycle(L, cycle = 48) {
  if (!(L > 0) || !Number.isFinite(L)) return Number.isFinite(cycle) && cycle > 0 ? cycle : 48;
  if (!(cycle > 0) || !Number.isFinite(cycle)) cycle = 48;
  return L / Math.max(1, Math.round(L / cycle));
}

/**
 * Patch a MeshStandardMaterial to draw the bands.
 * o.colors [light, dark] replaces the surface colour with flat bands (race tracks);
 * otherwise the existing colour (e.g. vertex colours) is lifted by o.lift (linear) on light bands, or darkened if pale.
 * Bands fade out between o.near and o.far metres from the road.
 */
export function bandMaterial(mat, o = {}) {
  // Applying twice would prepend the attribute declarations twice and the
  // program would fail to compile; the first application wins (W10-11).
  if (mat.userData?.banded) return mat;
  const near = isFinite(o.near) ? o.near : 70;
  // far at least 0.1 past near, so the formatted GLSL edges can never
  // collapse to equal values (smoothstep with equal edges is undefined).
  const far = isFinite(o.far) && o.far > near ? Math.max(o.far, near + 0.1) : near + 40;
  // a NaN/Infinity lift used to be baked straight into the fragment shader
  const lift = Number.isFinite(o.lift) ? Math.min(5, Math.max(-0.9, o.lift)) : 0.7;
  const flat = Array.isArray(o.colors) && o.colors.length >= 2;
  // chain any existing shader patch instead of silently replacing it
  const prevCompile = mat.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile ? mat.onBeforeCompile : null;
  const prevKey = mat.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? mat.customProgramCacheKey : null;
  mat.onBeforeCompile = (sh) => {
    if (prevCompile) prevCompile.call(mat, sh);   // method invocation, as three.js calls it (W10-11)
    sh.uniforms.uBandA = { value: new THREE.Color(flat ? o.colors[0] : 0xffffff) };
    sh.uniforms.uBandB = { value: new THREE.Color(flat ? o.colors[1] : 0xffffff) };
    sh.vertexShader = 'attribute float aBand;\nattribute float aBandDist;\nvarying float vBand;\nvarying float vBandDist;\n' +
      sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n  vBand = aBand; vBandDist = aBandDist;');
    sh.fragmentShader = 'uniform vec3 uBandA;\nuniform vec3 uBandB;\nvarying float vBand;\nvarying float vBandDist;\n' +
      sh.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
  float bandOn = step(0.0, vBand) * (1.0 - smoothstep(${near.toFixed(3)}, ${far.toFixed(3)}, vBandDist));
  ${flat ? 'diffuseColor.rgb = mix(uBandB, uBandA, bandOn);' : `
  // the same step as the flat bands, in linear colour: darker ground gets lighter bands,
  // pale ground (snow, sand, concrete) darker ones
  float bandLum = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  vec3 bandCol = bandLum > 0.42 ? diffuseColor.rgb * mix(0.68, 0.86, smoothstep(0.5, 0.85, bandLum)) : min(diffuseColor.rgb * ${(1 + lift).toFixed(3)} + 0.01, vec3(1.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, bandCol, bandOn);`}`);
  };
  // baked near/far/lift are part of the program, so they belong in the cache key too:
  // two band materials with different fade distances must not share one compiled program
  mat.customProgramCacheKey = () => `${prevKey ? prevKey.call(mat) + '+' : ''}bands-${flat ? 'flat' : 'lift'}-${near.toFixed(3)}-${far.toFixed(3)}-${lift.toFixed(3)}`;
  mat.userData.banded = true;
  mat.needsUpdate = true;
  return mat;
}

/** Light and dark band colours for a theme's ground (snow and sand get darker bands instead of lighter). */
export function bandColors(ground) {
  const base = new THREE.Color(ground);
  const hsl = {}; base.getHSL(hsl);
  // [band, plain]: the plain colour is the theme's ground, so the bands fade into the far ground
  if (hsl.l > 0.62) return [base.clone().offsetHSL(0, 0.02, -0.07), base.clone()];
  return [base.clone().offsetHSL(0.015, 0.08, 0.12), base.clone()];
}
