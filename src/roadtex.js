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
/** The loaded textures, or nulls while loading. diff is sRGB, bump/rough are linear. */
export const roadTextures = { diff: null, bump: null, rough: null };
/** True once the asphalt set has loaded (or failed — then it stays null). */
export let roadTexturesReady = false;

/** Start loading the asphalt set. Safe to call many times. */
export function preloadRoadTextures() {
  if (promise) return promise;
  const loader = new THREE.TextureLoader();
  const load = (file) => loader.loadAsync(`./assets/textures/${file}`);
  promise = (async () => {
    try {
      const [diff, bump, rough] = await Promise.all([
        load('asphalt_03_diff_512.jpg'),
        load('asphalt_03_nor_gl_512.jpg'),
        load('asphalt_03_rough_512.jpg'),
      ]);
      diff.colorSpace = THREE.SRGBColorSpace;
      for (const t of [diff, bump, rough]) { t.wrapS = THREE.RepeatWrapping; t.wrapT = THREE.RepeatWrapping; }
      roadTextures.diff = diff;
      roadTextures.bump = bump;
      roadTextures.rough = rough;
      roadTexturesReady = true;
    } catch (e) {
      console.warn('[roadtex] asphalt textures failed to load, roads stay flat:', e);
      promise = null;   // a transient failure may be retried by a later preload call
    } finally {
      roadTexturesReady = true;   // settled either way (see the flag's contract above)
    }
    return roadTextures;
  })();
  return promise;
}
