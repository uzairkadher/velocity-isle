// The inside of a garage, drawn in 3D behind the garage menus: the car on a turntable in a
// room themed per venue. The camera and the room stay put; dragging turns the turntable
// (and the car on it), the wheel or a pinch zooms a little. Velocity Motors is a night-time
// glass showroom looking out over Velocity City, Festival HQ the festival's own garage, a
// tuning shop a workshop with tyre stacks and a lift.
import * as THREE from 'three';
import { buildCarMesh, disposeCarMesh } from './carmodels.js';
import { glbReady, isGlbShape, factoryPaint } from './glbcars.js';
import { releaseShadowTextures } from './scenekit.js';

const THEMES = {
  dealer: {   // night showroom: glossy dark floor, cool white light, the city through the glass
    bg: 0x0a141a, fog: [26, 70], floor: 0x111827, floorRough: 0.28, floorMetal: 0.65, disc: 0x1e293b, accent: 0x00e5c7,
    hemi: [0xbfd7ff, 0x0f172a, 1.05], key: 2.9, rimColor: 0x00e5c7, rim: 2.4, exposure: 1.28, envBg: 0x0b0e14,
  },
  hq: {       // the festival garage: dark polished concrete, orange festival light
    bg: 0x0a141a, fog: [18, 46], floor: 0x14161c, floorRough: 0.35, floorMetal: 0.5, disc: 0x1f2230, accent: 0xff6b1a,
    hemi: [0x8ab4ff, 0x1a1c24, 1.1], key: 2.9, rimColor: 0xff6b1a, rim: 2.6, exposure: 1.28, envBg: 0x0d0f13,
  },
  tuning: {   // workshop: warm amber work lights, oily floor
    bg: 0x17130f, fog: [16, 42], floor: 0x231e19, floorRough: 0.55, floorMetal: 0.3, disc: 0x2c2620, accent: 0xff6b1a,
    hemi: [0xffd9b0, 0x1c1814, 1.05], key: 3.0, rimColor: 0xff6b1a, rim: 2.2, exposure: 1.28, envBg: 0x12100d,
  },
};

// The camera's fixed bearing and how far it may tilt / zoom: the rooms are built to fill this view.
const YAW = 0.32, PITCH = [0.06, 0.5], DIST = [7.5, 13];
// AUD6-LOW-02: the show() mesh cache is bounded — flicking through cars and
// paints keeps at most this many meshes (the displayed one plus recent ones),
// the rest are disposed, so a long garage visit cannot grow memory without limit.
const GARAGE_CACHE_MAX = 6;

export class GarageStage {
  /**
   * @param {THREE.WebGLRenderer} renderer the game's renderer (shared; this only draws with it)
   * @param {'dealer'|'hq'|'tuning'} type which room to build
   */
  constructor(renderer, type = 'hq') {
    this.renderer = renderer;
    this.type = Object.prototype.hasOwnProperty.call(THEMES, type) ? type : 'hq';
    const T = this.theme = THEMES[this.type];
    this.owned = [];   // geometries / materials / textures this stage made (car meshes are not: they share templates)
    const scene = this.scene = new THREE.Scene();
    scene.background = new THREE.Color(T.bg);
    scene.fog = new THREE.Fog(T.bg, T.fog[0], T.fog[1]);
    this.hemi = new THREE.HemisphereLight(...T.hemi);
    scene.add(this.hemi);
    const key = this.key = new THREE.DirectionalLight(0xffffff, T.key);
    key.position.set(4, 11, 7); key.castShadow = true;
    const shadowSize = Math.min(2048, renderer.capabilities?.maxTextureSize || 2048);
    key.shadow.mapSize.set(shadowSize, shadowSize);
    Object.assign(key.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 1, far: 40 });
    key.shadow.camera.updateProjectionMatrix();
    key.shadow.bias = -0.0004;
    scene.add(key);
    // the rim light sits low, straight behind the car from the camera, so its glare on the glossy floor lands behind the turntable
    const rim = this.rim = new THREE.DirectionalLight(T.rimColor, T.rim); rim.position.set(-Math.sin(YAW) * 12, 1.6, -Math.cos(YAW) * 12); scene.add(rim);
    const fill = this.fill = new THREE.DirectionalLight(0x9fc0ff, 0.85); fill.position.set(6, 2, 3); scene.add(fill);
    // low accent bounce from behind-below: thin complementary edge on the rear fender
    this.accent = new THREE.DirectionalLight(T.accent, 0.55);
    this.accent.position.set(-7, 0.8, -9); scene.add(this.accent);

    // the floor takes only a little of the reflection map: at full strength its light panels show as glare blobs
    const floor = this._mesh(new THREE.CircleGeometry(60, 72), this.floorMat = this._mat({ color: T.floor, roughness: Math.max(T.floorRough, 0.5), metalness: Math.min(T.floorMetal, 0.15), envMapIntensity: 0.15 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    // the turntable: a low disc with a glowing ring in the venue's colour; the car rides on it
    this.table = new THREE.Group();
    const disc = this._mesh(new THREE.CylinderGeometry(3.7, 3.9, 0.14, 64), this.discMat = this._mat({ color: T.disc, roughness: 0.45, metalness: 0.35, envMapIntensity: 0.22 }));
    disc.position.y = 0.07; disc.receiveShadow = true;
    this.table.add(disc);
    // a few marks on the disc so you can see it turn
    const mark = this._mat({ color: T.accent, emissive: T.accent, emissiveIntensity: 0.9 });
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2, m = this._mesh(new THREE.BoxGeometry(0.06, 0.02, 0.36), mark);
      m.position.set(Math.cos(a) * 3.45, 0.145, Math.sin(a) * 3.45); m.rotation.y = -a + Math.PI / 2;
      this.table.add(m);
    }
    const ring = this._mesh(new THREE.TorusGeometry(3.8, 0.045, 8, 96), this._mat({ color: T.accent, emissive: T.accent, emissiveIntensity: 2.2 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.15; scene.add(ring);
    this.pivot = new THREE.Group(); this.pivot.position.y = 0.14;
    this.table.add(this.pivot);
    scene.add(this.table);
    this['_room_' + this.type](scene, T);

    // Studio environment for paint reflections: dark negative fill with
    // three softbox strips (overhead roof strip, 45-degree shoulder key
    // strip, rear-quarter rim strip). Each strip is nested boxes of
    // falling brightness, so the ribbon highlight fades at the edges
    // instead of ending in a hard rectangle. Env-only (no RectAreaLight:
    // it needs the uniforms lib and a per-light cost the strips already
    // cover through PMREM).
    const pm = new THREE.PMREMGenerator(renderer);
    const env = new THREE.Scene();
    env.add(new THREE.Mesh(new THREE.SphereGeometry(30, 16, 8), new THREE.MeshBasicMaterial({ color: T.envBg, side: THREE.BackSide })));
    const strip = (w, h, d, x, y, z, bright) => {
      for (const [scale, b] of [[1.9, 0.16], [1.45, 0.42], [1.0, 1.0]]) {
        const l = new THREE.Mesh(
          new THREE.BoxGeometry(w * scale, h, d * scale),
          new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1, 1).multiplyScalar(bright * b) }),
        );
        l.position.set(x, y, z); l.lookAt(0, 0, 0); env.add(l);
      }
    };
    strip(3.2, 0.6, 22, 0, 15, 0, 7.5);        // overhead roof strip: hood/roof ribbon
    strip(2.4, 0.6, 20, 13, 8, 7, 5.5);        // three-quarter key strip along the shoulder
    strip(2.0, 0.6, 18, -12, 6, -10, 4.5);     // rear-quarter rim strip
    strip(10, 0.5, 2.2, -4, 3.5, 15, 1.6);     // low front fill, dim
    const g = new THREE.Mesh(new THREE.CircleGeometry(30, 16), new THREE.MeshBasicMaterial({ color: 0x101114 })); g.rotation.x = -Math.PI / 2; g.position.y = -1; env.add(g);
    this.envRT = pm.fromScene(env, 0.03);   // a render target: free it with dispose() on the target, not its texture
    this.envTex = this.envRT.texture;
    scene.environment = this.envTex;
    env.traverse(o => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    pm.dispose();

    this.camera = new THREE.PerspectiveCamera(35, 1, 0.1, 200);
    this.pitch = 0.2; this.dist = 11.5; this.ty = 0.6; this._fitShape = null;
    this.spin = 0.9;           // the turntable's angle
    this.vel = 0;              // its spin speed after you let go (rad/s)
    this.idle = 0;             // seconds since you last touched it: it starts turning by itself again
    this.inset = { left: 0, bottom: 0 };
    this.fit = 1;              // until the first successful resize()
    this.meshes = new Map();   // `${shape}:${color}:${glb}` -> car mesh, reused when you flick back
    this.current = null; this.pop = 1;
    // Adaptive studio tint (paint family): targets lerped in update().
    this._tint = null;
    this._tintTarget = null;
    this._bind();
    this.resize();
  }

  _mat(o) { const m = new THREE.MeshStandardMaterial(o); this.owned.push(m); return m; }
  _mesh(geo, mat) { this.owned.push(geo); return new THREE.Mesh(geo, mat); }
  _box(w, h, d, mat, x, y, z, parent = this.scene) { const m = this._mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); parent.add(m); return m; }
  _tex(canvas) { const t = new THREE.CanvasTexture(canvas); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; this.owned.push(t); return t; }

  /** A box room: back wall and two side walls, so the fixed camera never looks out into nothing. */
  _walls(mat, { back = -14, side = 21, front = 8, h = 12 } = {}) {
    this._box(side * 2, h, 0.4, mat, 0, h / 2, back);
    for (const sx of [-side, side]) this._box(0.4, h, front - back, mat, sx, h / 2, (back + front) / 2);
    this._box(side * 2, 0.4, front - back, mat, 0, h, (back + front) / 2);   // ceiling
  }

  /** Velocity Motors: a dark showroom with a wall of glass onto Velocity City at night and the brand sign above. */
  _room_dealer(scene, T) {
    // the city through the glass: a painted skyline, unaffected by the room's fog
    const c = document.createElement('canvas'); c.width = 2048; c.height = 512;
    const x = c.getContext('2d');
    const sky = x.createLinearGradient(0, 0, 0, 512); sky.addColorStop(0, '#050914'); sky.addColorStop(0.7, '#13234a'); sky.addColorStop(1, '#2a3f73');
    x.fillStyle = sky; x.fillRect(0, 0, 2048, 512);
    let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (const [layer, base, alpha] of [[0, 200, 0.55], [1, 120, 1]]) {
      for (let bx = -20; bx < 2048;) {
        const w = 40 + rnd() * 110, h = base + rnd() * (layer ? 240 : 180);
        x.fillStyle = layer ? '#0b1224' : '#16213d'; x.globalAlpha = 1; x.fillRect(bx, 512 - h, w, h);
        x.globalAlpha = alpha;
        for (let wy = 512 - h + 10; wy < 500; wy += 14) for (let wx = bx + 6; wx < bx + w - 8; wx += 11) {
          if (rnd() < 0.42) { x.fillStyle = rnd() < 0.8 ? '#ffd58a' : '#00e5c7'; x.fillRect(wx, wy, 5, 7); }
        }
        x.globalAlpha = 1;
        bx += w + 4 + rnd() * 18;
      }
    }
    const city = new THREE.Mesh(new THREE.PlaneGeometry(110, 27.5), new THREE.MeshBasicMaterial({ map: this._tex(c), fog: false }));
    this.owned.push(city.geometry, city.material);
    city.position.set(-4, 11, -34); scene.add(city);
    // the glass wall: tinted panes between slim dark mullions, then the room around it
    // AUD6-INFO-01: pale teal glass, not sky blue (palette: teal/orange/dark only).
    const glass = this._mat({ color: 0x9fe8dc, roughness: 0.05, metalness: 0.2, transparent: true, opacity: 0.12, depthWrite: false });
    const frame = this._mat({ color: 0x0f172a, roughness: 0.35, metalness: 0.8 });
    const wall = this._mat({ color: 0x141c2c, roughness: 0.7, metalness: 0.2 });
    for (let i = -6; i <= 6; i++) {
      this._box(0.22, 10, 0.22, frame, i * 3.6, 5, -14);
      if (i < 6) this._box(3.4, 10, 0.05, glass, i * 3.6 + 1.8, 5, -14);
    }
    this._box(48, 0.5, 0.5, frame, 0, 10.2, -14);
    this._box(48, 0.3, 0.5, frame, 0, 0.15, -14);
    for (const sx of [-22, 22]) this._box(0.4, 12, 24, wall, sx, 6, -2);
    this._box(44, 1.4, 0.4, wall, 0, 11.3, -14);
    this._box(44, 0.4, 24, wall, 0, 12, -2);
    // the sign over the glass
    const s = document.createElement('canvas'); s.width = 1024; s.height = 128;
    const sx2 = s.getContext('2d');
    sx2.fillStyle = '#0b1224'; sx2.fillRect(0, 0, 1024, 128);
    sx2.font = 'italic 900 84px Segoe UI, Roboto, Helvetica, Arial, sans-serif'; sx2.textAlign = 'center'; sx2.textBaseline = 'middle';
    sx2.shadowColor = '#00e5c7'; sx2.shadowBlur = 24; sx2.fillStyle = '#e6fff9'; sx2.fillText('VELOCITY MOTORS', 512, 68);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.25), new THREE.MeshBasicMaterial({ map: this._tex(s) }));
    this.owned.push(sign.geometry, sign.material);
    sign.position.set(-2, 11.3, -13.75); scene.add(sign);
    // light strips in the ceiling and a cyan line along the foot of the glass
    const light = this._mat({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1.8 });
    for (let i = -3; i <= 3; i++) this._box(0.35, 0.06, 14, light, i * 3, 11.75, -2);
    const strip = this._mat({ color: T.accent, emissive: T.accent, emissiveIntensity: 2 });
    this._box(44, 0.06, 0.12, strip, 0, 0.32, -13.6);
  }

  /** Festival HQ: a big shed with roller doors, light bars overhead and the festival colours. */
  _room_hq(scene, T) {
    const wall = this._mat({ color: 0x1b1f29, roughness: 0.8, metalness: 0.2 });
    const door = this._mat({ color: 0x2a303d, roughness: 0.6, metalness: 0.5 });
    const light = this._mat({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 2.2 });
    const orange = this._mat({ color: T.accent, emissive: T.accent, emissiveIntensity: 1.4 });
    this._walls(wall);
    for (let i = -2; i <= 2; i++) {
      this._box(6.4, 5.2, 0.2, door, i * 8, 2.6, -13.7);
      for (let k = 0; k < 9; k++) this._box(6.4, 0.04, 0.24, wall, i * 8, 0.4 + k * 0.55, -13.6);   // the door's slats
    }
    this._box(30, 0.18, 0.1, orange, 0, 6.2, -13.6);
    for (let i = -3; i <= 3; i++) this._box(0.5, 0.08, 10, light, i * 2.6, 9.5, -2);
    // tool chests along the back wall, well clear of the turntable
    const chest = this._mat({ color: 0xc2410c, roughness: 0.45, metalness: 0.4 });
    for (const x of [-15, -12.6, 12.6, 15]) this._box(2.2, 1.1, 0.9, chest, x, 0.55, -12.8);
  }

  /** Tuning shop: a workshop with a pegboard wall, tyre stacks and a two-post lift in the back bay. */
  _room_tuning(scene, T) {
    const wall = this._mat({ color: 0x2a231c, roughness: 0.9 });
    const steel = this._mat({ color: 0x8b9099, roughness: 0.4, metalness: 0.8 });
    const yellow = this._mat({ color: 0xfacc15, roughness: 0.5, metalness: 0.3 });
    const rubber = this._mat({ color: 0x15161a, roughness: 0.9 });
    const light = this._mat({ color: 0xfff1d6, emissive: 0xfff1d6, emissiveIntensity: 2 });
    this._walls(wall, { back: -13, h: 11 });
    const peg = this._mat({ color: 0x5b4a3a, roughness: 0.9 });
    this._box(9, 3, 0.1, peg, -9, 3.2, -12.7);
    for (let i = 0; i < 9; i++) this._box(0.12, 0.7 + (i % 3) * 0.25, 0.08, steel, -12.6 + i * 0.9, 3 + (i % 2) * 0.4, -12.6);
    // the lift stands in the back bay, behind the turntable
    for (const x of [5, 10]) { this._box(0.45, 4.2, 0.45, yellow, x, 2.1, -10); this._box(0.9, 0.12, 0.9, steel, x, 0.06, -10); }
    this._box(5.45, 0.3, 0.4, yellow, 7.5, 4.2, -10);
    // tyre stacks against the walls
    const tyre = new THREE.TorusGeometry(0.42, 0.2, 10, 24); this.owned.push(tyre);
    for (const [x, z, n] of [[-12, -10, 4], [-13.2, -8.6, 3], [14, -11, 5], [15.2, -9.6, 2]]) {
      for (let k = 0; k < n; k++) { const t = new THREE.Mesh(tyre, rubber); t.rotation.x = Math.PI / 2; t.position.set(x, 0.2 + k * 0.4, z); t.castShadow = true; scene.add(t); }
    }
    for (let i = -2; i <= 2; i++) this._box(0.4, 0.08, 8, light, i * 3, 8.5, -2);
  }

  /** Kelvin to an RGB light colour (Tanner Helland approximation). */
  _kelvin(k) {
    const t = k / 100;
    const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
    const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
    const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
    const c = (v) => Math.max(0, Math.min(255, v)) / 255;
    return new THREE.Color(c(r), c(g), c(b));
  }

  /**
   * Adapt key/rim colour temperature + backdrop to the paint family so
   * the body colour stays authentic and the silhouette separates:
   * warm paint gets a warm key on deep cool slate, cool paint a cool
   * key on charcoal, black a mid-grey backdrop, pearl white near-black,
   * green a warm stone backdrop. Targets only; update() lerps to them.
   */
  _adaptToPaint(color) {
    const c = new THREE.Color(color ?? 0xf7f7f5);
    const hsl = {}; c.getHSL(hsl, THREE.SRGBColorSpace);
    const { h, s, l } = hsl;
    let keyK = 5800, rimK = 6500, bg = 0x181a1e, accent = this.theme.accent;
    if (l < 0.09) { bg = 0x42454a; rimK = 6500; }                                   // black/carbon: mid grey
    else if (l > 0.86 && s < 0.25) { bg = 0x16181d; rimK = 6500; }                  // pearl white
    else if (s < 0.16) { bg = 0x181a1e; rimK = 4500; }                              // grey/silver
    else if (h < 0.055 || h > 0.93 || (h >= 0.055 && h < 0.16)) {                   // red/orange/yellow/gold
      keyK = 5000; rimK = 6500; bg = 0x141922; accent = 0x3d7bd9;
    } else if (h >= 0.16 && h < 0.46) {                                             // green/emerald/lime
      keyK = 5600; rimK = 4600; bg = 0x2b2a27; accent = 0xd9a03d;
    } else if (h >= 0.46 && h < 0.78) {                                             // cyan/blue
      keyK = 6400; rimK = 4400; bg = 0x222428; accent = 0xff8a3d;
    } else {                                                                        // purple/pink saturated mid
      keyK = 5800; rimK = 6500; bg = 0x241e28; accent = 0x3dd9c2;
    }
    this._tintTarget = {
      key: this._kelvin(keyK), rim: this._kelvin(rimK),
      bg: new THREE.Color(bg), accent: new THREE.Color(accent),
    };
    if (!this._tint) {
      this._tint = {
        key: this.key.color.clone(), rim: this.rim.color.clone(),
        bg: this.scene.background.clone(), accent: this.accent.color.clone(),
      };
    }
  }

  /** Put this car (shape id, 0xRRGGBB paint) on the turntable. */
  show(shape, color) {
    this._adaptToPaint(color ?? factoryPaint(shape));
    // Readiness is part of the key: a procedural stand-in cached before the
    // GLB landed must not shadow the real model once it loads.
    const key = `${shape}:${color}:${isGlbShape(shape) && glbReady(shape) ? 1 : 0}`;
    if (this.current && this.current.userData.key === key) return;
    let m = this.meshes.get(key);
    if (!m) {
      m = buildCarMesh(shape, color, 'high');
      m.userData.key = key;
      m.traverse(o => {
        if (!o.isMesh) return;
        const mats = Array.isArray(o.material) ? o.material : [o.material];
        // Glow halos and transparent decals must not cast a solid rectangle,
        // nor receive the car's shadow (a darkened decal); check every slot
        // of a material array, not just a single material.
        const shadowless = mats.some(m => m?.transparent || m?.userData?.role === 'glow' || m?.userData?.role === 'plate' || m?.userData?.role === 'num');
        o.castShadow = !shadowless;
        o.receiveShadow = !shadowless;
      });
      this.meshes.set(key, m);
    } else {
      // Cache hit: most recently used — move it to the end so eviction below
      // drops the least recently used meshes first.
      this.meshes.delete(key);
      this.meshes.set(key, m);
    }
    const sameShape = this.current && this.current.userData.key.split(':')[0] === shape;
    if (this.current) this.pivot.remove(this.current);
    this.pivot.add(m);
    this.current = m;
    // AUD6-LOW-02: the cache is bounded — evict the least recently used
    // meshes past the cap, freeing their cloned paint and number-plate
    // materials. The mesh on display is never evicted.
    while (this.meshes.size > GARAGE_CACHE_MAX) {
      const oldest = this.meshes.keys().next().value;
      if (oldest === key) break; // only the displayed mesh is left
      disposeCarMesh(this.meshes.get(oldest));
      this.meshes.delete(oldest);
    }
    if (!sameShape) this.pop = 0;   // a new car drops in; a repaint just swaps
    // Frame the whole car: the monster truck is 3.2 m tall and the limo /
    // formula car 5.6 m long, so the fixed distance cropped them. Fit on
    // shape change only, so a player's zoom survives a repaint.
    if (this._fitShape !== shape) {
      this._fitShape = shape;
      const bb = new THREE.Box3().setFromObject(m);
      const size = new THREE.Vector3(); bb.getSize(size);
      this.dist = Math.max(9.5, Math.min(13, Math.max(size.z, size.x) * 1.9 + size.y * 0.75));
      this.ty = Math.max(0.6, Math.min(1.55, (bb.min.y + bb.max.y) / 2));
    }
  }

  /** Screen space the menus cover, in CSS px: the car is framed in the rest. */
  setInset(left = 0, bottom = 0) { this.inset = { left: Number.isFinite(left) ? Math.max(0, left) : 0, bottom: Number.isFinite(bottom) ? Math.max(0, bottom) : 0 }; this.resize(); }

  resize() {
    const el = this.renderer.domElement;
    const w = el?.clientWidth || innerWidth, h = el?.clientHeight || innerHeight;
    if (!w || !h) return;
    this.camera.aspect = w / h;
    // shift the picture so the car sits in the middle of the uncovered part of the screen
    this.camera.setViewOffset(w, h, -this.inset.left / 2, this.inset.bottom / 2, w, h);
    this.camera.updateProjectionMatrix();
    // keep the whole car in view on tall screens: the field of view is vertical, so a narrow screen needs the camera further back
    this.fit = Math.max(1, 1.45 / (w / h));
  }

  update(dt) {
    dt = Number.isFinite(dt) ? Math.max(0, Math.min(0.1, dt)) : 0;
    // Smooth studio tint transition on car/colour change.
    if (this._tint && this._tintTarget) {
      const k = 1 - Math.exp(-dt * 3.2);
      this._tint.key.lerp(this._tintTarget.key, k);
      this._tint.rim.lerp(this._tintTarget.rim, k);
      this._tint.bg.lerp(this._tintTarget.bg, k);
      this._tint.accent.lerp(this._tintTarget.accent, k);
      this.key.color.copy(this._tint.key);
      // Rim keeps a hint of the venue colour under the temperature tint.
      this.rim.color.copy(this._tint.rim).lerp(new THREE.Color(this.theme.rimColor), 0.35);
      this.accent.color.copy(this._tint.accent);
      this.scene.background.copy(this._tint.bg);
      this.scene.fog.color.copy(this._tint.bg);
    }
    if (!this.drag) {
      this.idle += dt;
      // a flick keeps it turning and slows down; after a few quiet seconds it turns slowly by itself
      const auto = this.idle > 3 ? 0.25 * Math.min(1, (this.idle - 3) / 1.5) : 0;
      this.vel += (auto - this.vel) * Math.min(1, dt * (Math.abs(this.vel) > 0.3 ? 1.2 : 2));
      this.spin += this.vel * dt;
    }
    this.table.rotation.y = this.spin;
    this.pop = Math.min(1, this.pop + dt * 3.2);
    const e = 1 - Math.pow(1 - this.pop, 3);
    this.pivot.position.y = 0.14 + (1 - e) * 0.6;
    this.pivot.scale.setScalar(0.94 + 0.06 * e);
    const d = this.dist * this.fit, ty = this.ty;
    this.camera.position.set(Math.sin(YAW) * Math.cos(this.pitch) * d, ty + Math.sin(this.pitch) * d, Math.cos(YAW) * Math.cos(this.pitch) * d);
    this.camera.lookAt(0, ty, 0);
  }

  render() {
    const r = this.renderer, exp = r.toneMappingExposure;
    r.toneMappingExposure = this.theme.exposure;
    try { r.render(this.scene, this.camera); } finally { r.toneMappingExposure = exp; }
  }

  _bind() {
    const canvas = this.renderer.domElement;
    const pts = new Map();
    let pinch = 0, lastT = 0;
    const down = (e) => {
      if (e.target !== canvas || (pts.size >= 2 && !pts.has(e.pointerId))) return;
      // Capture so releasing outside the window still delivers pointerup;
      // without it the drag stuck and hover re-entry kept turning the table.
      try { canvas.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      this.drag = true; this.vel = 0; this.idle = 0; lastT = performance.now();
    };
    const move = (e) => {
      const p = pts.get(e.pointerId);
      if (!p) return;
      if (e.pointerType === 'mouse' && e.buttons === 0) { up(e); return; } // released outside: end the drag, don't hover-drag
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        pts.set(e.pointerId, [e.clientX, e.clientY]);
        const [a2, b2] = [...pts.values()];
        const d0 = Math.hypot(a[0] - b[0], a[1] - b[1]), d1 = Math.hypot(a2[0] - b2[0], a2[1] - b2[1]);
        if (pinch && d1 > 0) this.dist = Math.max(DIST[0], Math.min(DIST[1], this.dist * d0 / d1));
        pinch = 1;
        return;
      }
      // sideways turns the turntable; up and down tilts the view a little
      const dx = e.clientX - p[0], now = performance.now(), dts = Math.max(0.008, (now - lastT) / 1000);
      const dSpin = dx * 0.009;
      this.spin += dSpin;
      this.vel = this.vel * 0.6 + (dSpin / dts) * 0.4;   // for the flick when you let go
      lastT = now;
      this.pitch = Math.max(PITCH[0], Math.min(PITCH[1], this.pitch + (e.clientY - p[1]) * 0.004));
      pts.set(e.pointerId, [e.clientX, e.clientY]);
    };
    const up = (e) => {
      if (!pts.delete(e.pointerId)) return;
      const heldMs = performance.now() - lastT;   // measure before resyncing lastT below
      pinch = 0; lastT = performance.now();   // remaining pointer resyncs from its stored position, no jump/flick
      if (!pts.size) {
        this.drag = false; pinch = 0; this.idle = 0;
        if (heldMs > 80) this.vel = 0;   // held still before letting go: no flick
        this.vel = Math.max(-6, Math.min(6, this.vel));
      }
    };
    // deltaMode: 0 = pixels (Chrome ~100/notch), 1 = lines (Firefox ~3/notch),
    // 2 = pages. Scale to pixels or Firefox zoom is a near no-op.
    const wheel = (e) => { if (e.target !== canvas) return; const dy = e.deltaY * (e.deltaMode === 1 ? 33 : e.deltaMode === 2 ? 400 : 1); this.dist = Math.max(DIST[0], Math.min(DIST[1], this.dist * (1 + dy * 0.001))); };
    const resize = () => this.resize();
    // Camera presets: 1 front 3/4 low, 2 rear 3/4, 3 wheel close-up, 4 top.
    // (Turntable auto-spin is 0.25 rad/s = 14.3 deg/s; 35-degree fov is
    // roughly a 50 mm lens vertically.)
    const preset = (e) => {
      const views = { 1: [0.9, 0.14, 10.5], 2: [0.9 + Math.PI, 0.24, 10.5], 3: [1.45, 0.10, 7.5], 4: [0.9, 0.5, 12.5] };
      const v = views[e.key];
      if (!v) return;
      [this.spin, this.pitch, this.dist] = v;
      this.vel = 0; this.idle = 0;
    };
    this.listeners = [['pointerdown', down], ['pointermove', move], ['pointerup', up], ['pointercancel', up], ['wheel', wheel], ['resize', resize], ['keydown', preset]];
    for (const [ev, fn] of this.listeners) addEventListener(ev, fn, ev === 'wheel' ? { passive: true } : undefined);
  }

  dispose() {
    for (const [ev, fn] of this.listeners) removeEventListener(ev, fn);
    // the key light's 2048x2048 shadow map is a render target of its own: free it with the light
    this.scene.traverse(o => { if (o.isLight) o.dispose(); });
    for (const o of this.owned) o.dispose();
    // every car shown on the turntable has its own paint and number-plate textures
    for (const m of this.meshes.values()) disposeCarMesh(m);
    this.envRT.dispose();
    this.meshes.clear();
    this.scene.clear();
    releaseShadowTextures(this.renderer);
  }
}
