// Scene pieces shared by the circuit races and the open world: sun with a
// player-following shadow camera, a cheap procedural environment map, and the
// third-person chase camera.
import * as THREE from 'three';

const clamp = THREE.MathUtils.clamp;
const SUN_DIR = new THREE.Vector3(120, 180, 80);

/**
 * Portrait-safe vertical FOV: in portrait (aspect < 1) a fixed vertical FOV
 * narrows the horizontal view to a slit. Widen the vertical FOV so the
 * horizontal FOV stays the same as in landscape, capped at 100 deg to avoid
 * fisheye distortion on very tall phones. Landscape is unchanged.
 */
export function fitFov(baseDeg, aspect) {
  if (!aspect || aspect >= 1) return baseDeg;
  const v = 2 * Math.atan(Math.tan((baseDeg * Math.PI) / 360) / aspect) * 180 / Math.PI;
  return Math.min(100, v);
}

/** Hemisphere + directional sun. Returns the sun (its target is added to the scene too). */
export function buildSun(scene, th, castShadow, size = 90) {
  scene.add(new THREE.HemisphereLight(th.sky, th.ground, th.ambient * 2.4));
  const sun = new THREE.DirectionalLight(th.night ? 0x9fb0ff : 0xfff4e0, th.sun * 3.0);
  sun.position.copy(SUN_DIR);
  sun.castShadow = castShadow;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.near = 10; sun.shadow.camera.far = 600;
  sun.shadow.camera.left = -size; sun.shadow.camera.right = size;
  sun.shadow.camera.top = size; sun.shadow.camera.bottom = -size;
  sun.shadow.bias = -0.0008;
  sun.shadow.camera.updateProjectionMatrix();
  scene.add(sun);
  scene.add(sun.target);
  return sun;
}

/** Point the sun's shadow camera at `focus`, snapped to the shadow map's texel grid so edges don't shimmer. */
export function aimSun(sun, focus) {
  if (!sun.userData.basis) {
    const dir = SUN_DIR.clone().normalize();
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), dir).normalize();
    const up = new THREE.Vector3().crossVectors(dir, right).normalize();
    sun.userData.basis = { right, up, dir };
  }
  const b = sun.userData.basis;
  const cam = sun.shadow.camera;
  const texel = (cam.right - cam.left) / sun.shadow.mapSize.x;
  const r = focus.dot(b.right), u = focus.dot(b.up), d = focus.dot(b.dir);
  const rs = Math.round(r / texel) * texel, us = Math.round(u / texel) * texel;
  focus.set(0, 0, 0).addScaledVector(b.right, rs).addScaledVector(b.up, us).addScaledVector(b.dir, d);
  sun.position.set(focus.x + SUN_DIR.x, focus.y + SUN_DIR.y, focus.z + SUN_DIR.z);
  sun.target.position.copy(focus);
}

/** Cheap procedural environment map so paint and glass have reflections. Free it with disposeEnvironment(). */
export function buildEnvironment(renderer, th) {
  const env = new THREE.Scene();
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { top: { value: new THREE.Color(th.sky) }, bottom: { value: new THREE.Color(th.ground) }, horizon: { value: new THREE.Color(th.fog) } },
    vertexShader: 'varying vec3 vW; void main(){ vW = (modelMatrix * vec4(position,1.0)).xyz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'uniform vec3 top; uniform vec3 bottom; uniform vec3 horizon; varying vec3 vW; void main(){ float h = normalize(vW).y; vec3 c = h > 0.0 ? mix(horizon, top, pow(h, 0.6)) : mix(horizon, bottom, pow(-h, 0.5)); gl_FragColor = vec4(c, 1.0); }',
  });
  env.add(new THREE.Mesh(new THREE.SphereGeometry(50, 16, 8), skyMat));
  const sunDisc = new THREE.Mesh(new THREE.SphereGeometry(4, 8, 8), new THREE.MeshBasicMaterial({ color: th.night ? 0x334466 : 0xffffff }));
  sunDisc.position.set(20, 30, 14);
  env.add(sunDisc);
  // Daylight softbox strips so paint/chrome keep ribbon highlights
  // outdoors: a bright horizon band + a sun-side strip, nested for
  // falloff (same trick as the garage studio env).
  if (!th.night) {
    const strip = (w, h, d, x, y, z, bright) => {
      for (const [scale, b] of [[1.8, 0.18], [1.35, 0.45], [1.0, 1.0]]) {
        const l = new THREE.Mesh(
          new THREE.BoxGeometry(w * scale, h, d * scale),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.98, 0.94).multiplyScalar(bright * b) }),
        );
        l.position.set(x, y, z); l.lookAt(0, 0, 0); env.add(l);
      }
    };
    strip(46, 2.2, 3, 0, 7, -34, 2.6);     // horizon band
    strip(3, 1.2, 30, 24, 16, 10, 4.2);    // sun-side shoulder strip
    strip(20, 1, 3, -10, 20, 18, 1.8);     // sky bounce
  }
  let pmrem = null, rt;
  try {
    pmrem = new THREE.PMREMGenerator(renderer);
    rt = pmrem.fromScene(env, 0.04);
  } finally {   // clean up even if PMREM generation throws (G15)
    if (pmrem) pmrem.dispose();
    env.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
  }
  rt.texture.userData.renderTarget = rt;   // free it with disposeEnvironment(): the texture alone can't release a render target
  return rt.texture;
}

let FLUSH = null;
/**
 * three.js (r170) shares one depth material between all shadow casters and keeps the last
 * textured caster's texture in its uniforms: drawing a caster without a texture does not
 * clear it. So a texture freed when a scene is torn down is uploaded again by the next
 * scene's shadow pass and is never freed. Drawing one tiny caster with a permanent 1×1
 * texture into a 1×1 target replaces that reference. Call after disposing a scene.
 */
export function releaseShadowTextures(renderer) {
  if (!FLUSH) {
    const tex = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    tex.needsUpdate = true;
    const scene = new THREE.Scene();
    const light = new THREE.DirectionalLight(0xffffff, 1);
    light.castShadow = true; light.shadow.mapSize.set(1, 1); light.position.set(0, 1, 0);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: tex }));
    mesh.castShadow = true; mesh.frustumCulled = false;
    scene.add(light, light.target, mesh);
    const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
    cam.position.set(0, 0, 5);
    FLUSH = { scene, cam, rt: new THREE.WebGLRenderTarget(1, 1) };
  }
  const prev = renderer.getRenderTarget();
  renderer.setRenderTarget(FLUSH.rt);
  try { renderer.render(FLUSH.scene, FLUSH.cam); } finally { renderer.setRenderTarget(prev); }
}

/**
 * Flag one template geometry + material pair as shared (template assets not
 * held in a scene graph, e.g. Mint scenery parts in mintscenery.js).
 * Geometry, materials and their textures are shared by reference with every
 * clone/instance, so disposeScene must never free them.
 */
export function markSharedPart(geometry, material) {
  if (geometry) geometry.userData.shared = true;
  if (!material) return;
  for (const m of [].concat(material)) {
    m.userData.shared = true;
    for (const k of Object.keys(m)) if (m[k] && m[k].isTexture) m[k].userData.shared = true;
    // Mirror disposeScene's walkUniform: textures inside uniform arrays are shared too (G15).
    const markUniform = (v) => { if (Array.isArray(v)) v.forEach(markUniform); else if (v && v.isTexture) v.userData.shared = true; };
    if (m.uniforms) for (const u of Object.values(m.uniforms)) markUniform(u?.value);
  }
}

/**
 * Mark a template root's assets as shared: geometry, materials and textures
 * are shared by reference with every clone of the template, so disposeScene
 * must never free them. Materials ARE flagged (AUD8-INFO-01, cycle 6):
 * template materials are reused by every clone (traffic shares them
 * directly), so freeing them on teardown only buys a recompile on the next
 * entry. Per-car material clones must NOT inherit the flag — paintMaterial
 * (glbcars.js) and instanceMaterials (carmodels.js) clear it on the clone,
 * because those clones are scene-owned and race.js never calls
 * disposeCarMesh. Same convention as horizon.js disposeGroup and the LITE
 * geometry (userData.shared). AUD7-INFO-01 (cycle 5) flagged geometry +
 * textures; AUD8-INFO-01 extends it to materials and Mint scenery.
 */
export function markShared(root) {
  if (!root) return root;
  root.traverse((o) => { markSharedPart(o.geometry, o.material); });
  return root;
}

/**
 * Free everything a scene holds on the GPU when a race or the open world closes: geometry,
 * every texture a material uses (map, emissiveMap, ...), the materials, and the lights'
 * shadow maps. Geometry, textures and materials marked shared (markShared: the GLB/procedural
 * car templates, whose clones share them by reference, and the Mint scenery templates) are
 * NOT freed here — freeing them broke the next scene that cloned the template (AUD7-INFO-01)
 * and forced a re-upload/recompile on every entry (AUD8-INFO-01). Per-car paint clones are
 * scene-owned (shared flag cleared at clone time) and are freed.
 */
export function disposeScene(root) {
  const disposeTex = (t) => { if (t && t.isTexture && !t.userData.shared) t.dispose(); };
  const walkUniform = (v) => { if (Array.isArray(v)) v.forEach(walkUniform); else disposeTex(v); };
  root.traverse((o) => {
    if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
    // InstancedMesh only: BatchedMesh.dispose() is not idempotent (it nulls its
    // data textures, a second call throws) and batches are owned by Batcher,
    // whose dispose() Horizon.dispose runs right after this (W4-1). The batch's
    // geometry/material are still freed by the traversal around this line.
    if (o.isInstancedMesh && o.dispose) o.dispose();   // instance buffers of their own
    if (o.isLight && o.dispose) o.dispose();
    if (!o.material) return;
    for (const m of [].concat(o.material)) {
      for (const k of Object.keys(m)) disposeTex(m[k]);
      if (m.uniforms) for (const u of Object.values(m.uniforms)) walkUniform(u?.value);
      if (!m.userData.shared) m.dispose();
    }
  });
  // Scene background/environment are outside the traversal.
  if (root.isScene) { disposeTex(root.background); disposeTex(root.environment); }
}

/** Free an environment map from buildEnvironment (its render target, not just the texture). */
export function disposeEnvironment(tex) {
  if (!tex) return;
  if (tex.userData.renderTarget) tex.userData.renderTarget.dispose(); else tex.dispose();
}

/**
 * Third-person chase camera. Position is rigidly attached to the car; only the
 * heading eases toward the car's heading, and vertical tracking is low-passed so
 * crests and dips don't shake the view. `tmp` is a scratch Vector3.
 */
export function updateChaseCamera(cam, car, dt, tmp) {
  dt = isFinite(dt) ? clamp(dt, 0, 1) : 0;
  if (!isFinite(cam.userData.heading)) cam.userData.heading = car.heading;
  let d = car.heading - cam.userData.heading;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  cam.userData.heading += d * Math.min(1, dt * 6);
  const h = cam.userData.heading;
  const speedF = clamp(car.speed / 60, 0, 1);
  const dist = 7.5 + speedF * 2.5;
  const height = 3.0 + speedF * 0.7;
  const fx = Math.sin(h), fz = Math.cos(h);
  const ky = 1 - Math.exp(-dt * 7);
  if (!isFinite(cam.userData.y) || !isFinite(cam.userData.lookY) || dt >= 1) { cam.userData.y = car.pos.y; cam.userData.lookY = car.pos.y; }
  cam.userData.y += (car.pos.y - cam.userData.y) * ky;
  cam.userData.lookY += (car.pos.y - cam.userData.lookY) * ky;
  cam.position.set(car.pos.x - fx * dist, cam.userData.y + height, car.pos.z - fz * dist);
  if (isFinite(cam.userData.shake) && cam.userData.shake > 0.01) {
    cam.position.x += (Math.random() - 0.5) * cam.userData.shake;
    cam.position.y += (Math.random() - 0.5) * cam.userData.shake * 0.6;
    cam.userData.shake *= Math.exp(-dt * 7);
  }
  const f = car.forward;
  const look = tmp.copy(car.pos).addScaledVector(f, 6);
  look.y = cam.userData.lookY + 0.9;
  cam.lookAt(look);
  const fov = fitFov(66 + speedF * 14, cam.aspect);
  if (Math.abs(cam.fov - fov) > 0.1) { cam.fov += (fov - cam.fov) * Math.min(1, dt * 4); cam.updateProjectionMatrix(); }
}

/** Snap a camera to the car (no easing), e.g. after a teleport. */
export function snapChaseCamera(cam, car, tmp) {
  cam.userData.heading = car.heading;
  cam.userData.y = undefined;
  cam.userData.shake = 0;   // a snap right after a crash must not bake in a shake offset (W4-6)
  updateChaseCamera(cam, car, 1, tmp);
}
