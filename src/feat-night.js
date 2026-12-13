// feat-night.js — night mode + headlight beams (13 Dec systems pass).
// Night is a time option alongside the existing weather/seasons (day stays
// the default; key T / NIGHT button toggles, persisted in the systems
// save). It dims the sun/hemisphere/environment, darkens fog and rewrites
// the sky-dome uniforms (stars, moon) — all captured first and restored
// exactly on return to day, so weather fog density and season fog tint
// keep working underneath.
//
// Beams (key L / LIGHT button cycles low -> high -> off; night auto-low):
//   low:  -2.5 deg pitch, 55 deg cone, 45 m, 5500K #F5F8FF
//   high:  0 deg pitch,   30 deg cone, 120 m, 6000K
// Tier gate: high quality gets 2 real SpotLights (no shadows); low
// quality gets zero extra lights — volumetric fresnel cones + a ground
// light pool fake it. Streetlamp reflections are pooled additive streaks
// on the road surface that cycle past the car at night (fake, no SSR).
//
// FPS cost approach: +2 spotlights on high (one extra light loop in every
// standard-material shader — the main cost), +2 cone draws, +1 pool draw,
// +8 streak draws, all frustum-culled off when beams/night are off. Low
// tier pays only the transparent draws. No shadow maps, no post pass.
import * as THREE from 'three';
import { carAnchors } from './glbcars.js';

const clamp = THREE.MathUtils.clamp;
export const BEAMS = {
  low: { pitch: -2.5 * Math.PI / 180, cone: 55 * Math.PI / 180, range: 45, color: 0xf5f8ff, intensity: 900 },
  high: { pitch: 0, cone: 30 * Math.PI / 180, range: 120, color: 0xeaf2ff, intensity: 2400 },
};

const CONE_VERT = `varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position,1.0);
    vN = normalMatrix * normal; vV = -mv.xyz;
    gl_Position = projectionMatrix * mv; }`;
const CONE_FRAG = `uniform vec3 uColor; uniform float uAlpha;
  varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  void main(){
    float fres = pow(1.0 - abs(dot(normalize(vN), normalize(vV))), 1.6);
    float axial = pow(vUv.y, 1.8);            // bright at the lamp, fading out
    float a = uAlpha * axial * (0.35 + 0.65 * fres);
    gl_FragColor = vec4(uColor, a);
  }`;

export class NightBeams {
  /**
   * @param {object} o { scene, quality, sun?, renderer? }
   * sun: the directional light to dim at night (horizon passes its sun;
   * race mode passes none and only beams are used, theme stays fixed).
   */
  constructor(o) {
    this.scene = o.scene;
    this.quality = o.quality || 'high';
    this.sun = o.sun || null;
    this.renderer = o.renderer || null;
    this.night = false;
    this.beam = 'off'; // 'off' | 'low' | 'high'
    this._autoBeam = false;
    this._saved = null;
    this._group = null;
    this._t = 0;
  }

  /** (Re)build beams on a car mesh. Call on spawn and car swap. */
  attach(carMesh, shape) {
    this.detach();
    const a = carMesh.userData.anchors || carAnchors(shape) || { headlightX: 0.6, headlightY: 0.7, headlightZ: 2 };
    const g = new THREE.Group();
    g.name = 'headlight-beams';
    this._spots = [];
    this._cones = [];
    for (const sx of [-1, 1]) {
      const x = sx * a.headlightX, y = a.headlightY, z = a.headlightZ;
      if (this.quality !== 'low') {
        const spot = new THREE.SpotLight(0xf5f8ff, 0, BEAMS.low.range, BEAMS.low.cone / 2, 0.55, 1.6);
        spot.position.set(x, y, z);
        spot.target.position.set(x, y - 2, z + BEAMS.low.range);
        g.add(spot, spot.target);
        this._spots.push(spot);
      }
      // Volumetric cone: unit cone scaled per beam mode. Apex at the lamp,
      // opening forward (+Z local after rotation).
      const coneMat = new THREE.ShaderMaterial({
        vertexShader: CONE_VERT, fragmentShader: CONE_FRAG,
        uniforms: { uColor: { value: new THREE.Color(0xf5f8ff) }, uAlpha: { value: 0.05 } },
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide, fog: false,
      });
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1, 1, 20, 1, true), coneMat);
      cone.position.set(x, y, z);
      cone.renderOrder = 6;
      cone.frustumCulled = false;
      g.add(cone);
      this._cones.push({ cone, x, y, z });
      // Lamp glow sprite disc.
      const glow = new THREE.Mesh(new THREE.CircleGeometry(0.16, 16),
        new THREE.MeshBasicMaterial({ color: 0xf5f8ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      glow.position.set(x, y, z + 0.03);
      glow.renderOrder = 6;
      g.add(glow);
      (this._glows = this._glows || []).push(glow);
    }
    // Ground light pool (the low-tier fake, also softens high tier).
    const poolTex = (() => {
      const c = document.createElement('canvas'); c.width = c.height = 128;
      const ctx = c.getContext('2d');
      const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 64);
      grad.addColorStop(0, 'rgba(245,248,255,0.55)');
      grad.addColorStop(1, 'rgba(245,248,255,0)');
      ctx.fillStyle = grad; ctx.fillRect(0, 0, 128, 128);
      const t = new THREE.CanvasTexture(c); return t;
    })();
    this._pool = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: poolTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }));
    this._pool.rotation.x = -Math.PI / 2;
    this._pool.renderOrder = 5;
    g.add(this._pool);
    this._anchors = a;
    g.visible = this.beam !== 'off';
    carMesh.add(g);
    this._group = g;
    this._applyBeam();
  }

  detach() {
    if (!this._group) return;
    this._group.parent?.remove(this._group);
    this._group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) { o.material.map?.dispose(); o.material.dispose(); }
      if (o.isLight) o.dispose?.();
    });
    this._group = null; this._spots = []; this._cones = []; this._glows = [];
  }

  setBeam(mode) {
    this.beam = ['off', 'low', 'high'].includes(mode) ? mode : 'off';
    this._applyBeam();
    return this.beam;
  }
  cycleBeam() {
    this._autoBeam = false;
    return this.setBeam(this.beam === 'off' ? 'low' : this.beam === 'low' ? 'high' : 'off');
  }

  _applyBeam() {
    const spec = BEAMS[this.beam];
    if (this._group) this._group.visible = !!spec;
    if (!spec) return;
    const a = this._anchors;
    for (const spot of this._spots || []) {
      spot.color.setHex(spec.color);
      spot.intensity = spec.intensity;
      spot.distance = spec.range;
      spot.angle = spec.cone / 2;
      spot.target.position.set(spot.position.x, spot.position.y + Math.tan(spec.pitch) * spec.range, a.headlightZ + spec.range);
    }
    for (const { cone, x, y, z } of this._cones || []) {
      const len = Math.min(spec.range, this.quality === 'low' ? 34 : 60); // cone mesh shorter than light range
      const radius = Math.tan(spec.cone / 2) * len * 0.82;
      cone.scale.set(radius, len, radius);
      // Cone axis is +Y with apex up: rotate so apex sits at the lamp and
      // the base opens forward, pitched by the beam angle.
      cone.rotation.set(Math.PI / 2 + spec.pitch, 0, 0);
      cone.position.set(x, y + Math.sin(spec.pitch) * len / 2, z + Math.cos(spec.pitch) * len / 2);
      cone.material.uniforms.uColor.value.setHex(spec.color);
      cone.material.uniforms.uAlpha.value = this.beam === 'high' ? 0.045 : 0.055;
    }
    for (const glow of this._glows || []) glow.material.color.setHex(spec.color);
    if (this._pool) {
      const len = this.beam === 'high' ? 46 : 26;
      this._pool.scale.set(this.beam === 'high' ? 9 : 13, len, 1);
      this._pool.position.set(0, 0.06, a.headlightZ + len / 2 - 2);
      this._pool.material.opacity = this.quality === 'low' ? 0.9 : 0.55;
    }
  }

  /** Toggle night lighting on the scene. Returns the new state. */
  setNight(on) {
    on = !!on;
    if (on === this.night) return this.night;
    this.night = on;
    const scene = this.scene;
    if (on) {
      const hemi = scene.children.find(c => c.isHemisphereLight);
      const sky = scene.children.find(c => c.name === 'sky');
      this._saved = {
        sunIntensity: this.sun?.intensity, sunColor: this.sun?.color.getHex(),
        hemiIntensity: hemi?.intensity,
        fogColor: scene.fog?.color.getHex(),
        envIntensity: scene.environmentIntensity,
        exposure: this.renderer?.toneMappingExposure,
        sky: sky ? Object.fromEntries(['uTop', 'uHorizon', 'uGlow', 'uSunColor', 'uSunSize', 'uStars', 'uCloudN', 'uGlowAmt']
          .map(k => [k, sky.material.uniforms[k]?.value?.isColor ? sky.material.uniforms[k].value.getHex() : sky.material.uniforms[k]?.value])) : null,
      };
      if (this.sun) { this.sun.intensity = 0.35; this.sun.color.setHex(0x9fb0ff); } // moonlight
      if (hemi) hemi.intensity *= 0.22;
      if (scene.fog) scene.fog.color.setHex(0x0d1526);
      scene.environmentIntensity = 0.18;
      if (this.renderer) this.renderer.toneMappingExposure = 1.05;
      if (sky) {
        const u = sky.material.uniforms;
        u.uTop.value.setHex(0x050a1e); u.uHorizon.value.setHex(0x16223e);
        u.uGlow.value.setHex(0x2a3a5e); u.uGlowAmt.value = 0.35;
        u.uSunColor.value.setHex(0xd6deff); u.uSunSize.value = Math.cos(1.7 * Math.PI / 180);
        u.uStars.value = 0.9; u.uCloudN.value = 0;
      }
      if (this.beam === 'off') { this._autoBeam = true; this.setBeam('low'); }
      this._buildStreaks();
    } else {
      const s = this._saved || {};
      if (this.sun && s.sunIntensity !== undefined) { this.sun.intensity = s.sunIntensity; this.sun.color.setHex(s.sunColor); }
      const hemi = scene.children.find(c => c.isHemisphereLight);
      if (hemi && s.hemiIntensity !== undefined) hemi.intensity = s.hemiIntensity;
      if (scene.fog && s.fogColor !== undefined) scene.fog.color.setHex(s.fogColor);
      if (s.envIntensity !== undefined) scene.environmentIntensity = s.envIntensity;
      if (this.renderer && s.exposure !== undefined) this.renderer.toneMappingExposure = s.exposure;
      const sky = scene.children.find(c => c.name === 'sky');
      if (sky && s.sky) {
        const u = sky.material.uniforms;
        for (const [k, v] of Object.entries(s.sky)) {
          if (v === undefined || !u[k]) continue;
          if (u[k].value?.isColor) u[k].value.setHex(v); else u[k].value = v;
        }
      }
      this._saved = null;
      if (this._autoBeam) { this._autoBeam = false; this.setBeam('off'); }
      this._removeStreaks();
    }
    return this.night;
  }

  // Streetlamp reflection streaks: pooled additive planes that cycle past
  // the car along its heading (fake wet-road lamp reflections).
  _buildStreaks() {
    if (this._streaks) return;
    const g = new THREE.Group();
    g.name = 'lamp-streaks';
    this._streakList = [];
    for (let i = 0; i < 8; i++) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 7),
        new THREE.MeshBasicMaterial({ color: i % 3 ? 0xffc98a : 0xbfe0ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 5;
      g.add(m);
      this._streakList.push({ mesh: m, along: i * 18, side: i % 2 ? 1 : -1 });
    }
    this.scene.add(g);
    this._streaks = g;
  }
  _removeStreaks() {
    if (!this._streaks) return;
    this.scene.remove(this._streaks);
    this._streaks.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    this._streaks = null; this._streakList = [];
  }

  /** Per-frame: cycle lamp streaks around the car at night. */
  update(car, dt) {
    if (!this.night || !this._streakList?.length || !car) return;
    this._t += dt;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const rx = -fz, rz = fx;
    for (const s of this._streakList) {
      s.along -= Math.max(0, car.vf) * dt;         // lamps pass as you drive
      if (s.along < -12) { s.along += 8 * 18; s.side = -s.side; }
      const lat = s.side * 5.2;
      s.mesh.position.set(
        car.pos.x + fx * s.along + rx * lat,
        car.pos.y + 0.07,
        car.pos.z + fz * s.along + rz * lat,
      );
      s.mesh.rotation.z = -car.heading;
      const fade = clamp(1 - Math.abs(s.along - 30) / 80, 0, 1);
      s.mesh.material.opacity = 0.16 * fade * (0.75 + 0.25 * Math.sin(this._t * 2 + s.along));
    }
  }

  dispose() {
    if (this.night) this.setNight(false);
    this.detach();
    this._removeStreaks();
  }
}
