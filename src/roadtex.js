// Road surface textures (Poly Haven, CC0): asphalt_03, downscaled 1024 -> 512 px
// JPEG (115 KB total). Loaded once at startup; tracks and world roads draw the
// asphalt as their base when it is loaded and fall back to the flat theme colour
// until then, so a slow or failed load never breaks a race. The grass_ground set
// was removed: it was loaded but unused, because the terrain uses bandMaterial,
// whose flat mode replaces diffuseColor with band colours, so a photo texture on
// the terrain would be overwritten — see bands.js. The HDRI sky
// (kloppenheim_06_puresky) is not used either: the sky is a custom shader dome
// (sky.js) and an HDRI would replace the whole sky system and clash with the
// stylised art direction.
import * as THREE from 'three';

let promise = null;
/** The loaded textures, or nulls while loading. diff is sRGB, bump/rough are
 * linear. bump is derived from the normal map's blue channel (see below);
 * normal keeps the original normal map for any caller that wants it. */
export const roadTextures = { diff: null, bump: null, rough: null, normal: null };
/** True once the asphalt set has loaded (or failed — then it stays null). */
export let roadTexturesReady = false;

const readyCallbacks = [];
/**
 * Run `cb(roadTextures)` once the load settles (diff may be null on failure).
 * Roads built before the textures land use this to redraw in place instead
 * of staying flat for the whole session (B21). One-shot: callbacks are
 * cleared on settle, so a later retry does not revive stale canvases.
 */
export function onRoadTexturesReady(cb) {
  if (roadTexturesReady) cb(roadTextures);
  else readyCallbacks.push(cb);
}
function settleReady() {
  roadTexturesReady = true;
  for (const cb of readyCallbacks.splice(0)) { try { cb(roadTextures); } catch (e) { /* a redraw must not break the load */ } }
}

/** Start loading the asphalt set. Safe to call many times. */
export function preloadRoadTextures() {
  if (promise) return promise;
  // A fresh attempt after a failed settle: registrants during the retry
  // must queue and fire on success, not fire at once with diff:null (W10-7).
  if (!roadTextures.diff) roadTexturesReady = false;
  promise = (async () => {
    try {
    const loader = new THREE.TextureLoader();
    const load = (file) => loader.loadAsync(`./assets/textures/${file}`);
    // Retry transient failures here: the only caller preloads once and
    // ignores the promise, so clearing it for a later call was dead code.
    for (let attempt = 0; attempt < 3; attempt++) {
      const settled = await Promise.allSettled([
        load('asphalt_03_diff_512.jpg'),
        load('asphalt_03_nor_gl_512.jpg'),
        load('asphalt_03_rough_512.jpg'),
      ]);
      if (settled.every(r => r.status === 'fulfilled')) {
        const [diff, normal, rough] = settled.map(r => r.value);
        diff.colorSpace = THREE.SRGBColorSpace;
        // asphalt_03_nor_gl is a normal map, but track.js consumes `bump`
        // as a bumpMap (height). Feeding RGB normals as height gives wrong
        // relief; derive a height-ish map from the blue channel (nz: flat
        // texels high, sloped texels low) and keep the original as `normal`.
        let bump = normal;
        try {
          const img = normal.image, c = document.createElement('canvas');
          c.width = img.width; c.height = img.height;
          const ctx = c.getContext('2d');
          ctx.drawImage(img, 0, 0);
          const data = ctx.getImageData(0, 0, c.width, c.height);
          for (let i = 0; i < data.data.length; i += 4) {
            const h = data.data[i + 2];
            data.data[i] = h; data.data[i + 1] = h; data.data[i + 2] = h;
          }
          ctx.putImageData(data, 0, 0);
          bump = new THREE.CanvasTexture(c);
        } catch (e) { /* canvas unavailable: fall back to the normal map as-is */ }
        for (const t of [diff, bump, rough, normal]) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
        roadTextures.diff = diff;
        roadTextures.bump = bump;
        roadTextures.rough = rough;
        roadTextures.normal = normal;
        settleReady();
        return roadTextures;
      }
      // dispose whatever did load so a retry does not leak textures
      for (const r of settled) if (r.status === 'fulfilled') r.value.dispose();
      const err = settled.find(r => r.status === 'rejected')?.reason;
      if (attempt < 2) await new Promise(res => setTimeout(res, 400 * (attempt + 1)));
      else console.warn('[roadtex] asphalt textures failed to load after 3 attempts, roads stay flat:', err);
    }
    promise = null;   // a later preload call may still retry from scratch
    settleReady();   // settled either way (see the flag's contract above)
    return roadTextures;
    } catch (e) {
    // A synchronous throw (loader construction, loadAsync) must not wedge
    // the loader with a permanently rejected promise and callbacks that
    // never fire: route it to the same settle path (W10-7).
    console.warn('[roadtex] asphalt textures failed to load, roads stay flat:', e);
    promise = null;
    settleReady();
    return roadTextures;
    }
  })();
  return promise;
}
