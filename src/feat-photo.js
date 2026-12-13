// feat-photo.js — photo mode (13 Dec systems pass).
// Pause-safe, touch-friendly: works over the garage stage and over free
// roam while paused (the caller keeps the world paused; this module owns
// the camera until closed, then restores it exactly).
//
// Controls: drag orbit 360, pinch/wheel dolly (base distance +-4 m),
// tilt/roll sliders (+-35 deg), focal 24-105 mm, tap-to-focus picker,
// presets (Clean Showroom / Golden Hour / Midnight Neon / Vintage Film /
// Noir), sliders exposure/contrast/saturation/vignette/motion-blur
// shutter, aspect 16:9 / 9:16 / 1:1 / 21:9, optional watermark badge
// (car name + class), PNG/JPEG export download.
//
// Post is approximated at export on a 2D canvas (no post-processing
// chain in the renderer): CSS-filter grade, vignette gradient, DOF as a
// blurred copy with a sharp focus ellipse, motion blur as offset copies
// scaled by shutter. Preview shows the grade live via canvas CSS filter
// + a vignette overlay; DOF/motion blur apply at export (documented).
import * as THREE from 'three';

const clamp = THREE.MathUtils.clamp;
export const PHOTO_PRESETS = {
  showroom: { label: 'Clean Showroom', exposure: 1.0, contrast: 1.0, saturation: 1.0, vignette: 0.15, tint: null },
  golden: { label: 'Golden Hour', exposure: 1.12, contrast: 1.05, saturation: 1.25, vignette: 0.35, tint: 'rgba(255,160,60,0.14)' },
  neon: { label: 'Midnight Neon', exposure: 0.92, contrast: 1.22, saturation: 1.45, vignette: 0.5, tint: 'rgba(60,120,255,0.16)' },
  vintage: { label: 'Vintage Film', exposure: 1.05, contrast: 0.88, saturation: 0.72, vignette: 0.55, tint: 'rgba(210,170,110,0.18)' },
  noir: { label: 'Noir', exposure: 0.95, contrast: 1.35, saturation: 0.0, vignette: 0.65, tint: null },
};
const ASPECTS = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '21:9': 21 / 9 };

export class PhotoMode {
  /**
   * @param {object} o { renderer, scene, camera, target: THREE.Vector3,
   *   carName, carClass, render(): draws scene with camera, onClose() }
   */
  constructor(o) {
    this.o = o;
    this.renderer = o.renderer;
    this.camera = o.camera;
    this.target = o.target.clone();
    this.state = {
      yaw: 0.7, pitch: 0.22, dist: o.dist || 9, baseDist: o.dist || 9,
      roll: 0, focal: 50, preset: 'showroom',
      exposure: 1, contrast: 1, saturation: 1, vignette: 0.15,
      shutter: 0, aspect: '16:9', watermark: true,
      focus: { x: 0.5, y: 0.5 }, dof: 0.35,
    };
    this._savedCam = {
      pos: this.camera.position.clone(), quat: this.camera.quaternion.clone(),
      fov: this.camera.fov, near: this.camera.near, aspect: this.camera.aspect,
    };
    this._savedExposure = this.renderer.toneMappingExposure;
    // Hide whatever UI is underneath (garage panels/car chips, pause
    // menu, driving buttons, cockpit cluster) so only the photo UI and
    // the car show; restored exactly on close. Visibility (not display)
    // keeps the garage layout/framing untouched underneath.
    this._hiddenEls = [];
    for (const id of ['screen', 'car-systems-btns', 'cockpit-cluster']) {
      const el = document.getElementById(id);
      if (!el) continue;
      this._hiddenEls.push([el, el.style.visibility]);
      el.style.visibility = 'hidden';
    }
    this._buildUi();
    this._applyPreset('showroom');
    this._frame();
  }

  _buildUi() {
    const el = document.createElement('div');
    el.id = 'photo-mode';
    el.style.cssText = 'position:fixed;inset:0;z-index:60;font-family:system-ui,sans-serif;color:#eef2f6;touch-action:none';
    el.innerHTML = `
      <div data-vig style="position:absolute;inset:0;pointer-events:none"></div>
      <div data-focus style="position:absolute;width:54px;height:54px;border:2px solid #ffd34d;border-radius:50%;transform:translate(-50%,-50%);pointer-events:none;left:50%;top:50%"></div>
      <div style="position:absolute;top:10px;left:10px;background:rgba(10,14,20,.78);border-radius:12px;padding:8px 12px;font-size:13px">
        <b>Photo mode</b> · drag to orbit · pinch/scroll to dolly · tap to focus
      </div>
      <button data-close style="position:absolute;top:10px;right:10px;min-width:48px;min-height:48px;border-radius:12px;border:1px solid rgba(255,255,255,.25);background:rgba(10,14,20,.85);color:#fff;font-size:16px">✕</button>
      <div data-panel style="position:absolute;left:0;right:0;bottom:0;background:rgba(10,14,20,.88);padding:10px 12px calc(10px + env(safe-area-inset-bottom));display:flex;flex-direction:column;gap:8px;max-height:46vh;overflow:auto">
        <div data-presets style="display:flex;gap:6px;flex-wrap:wrap"></div>
        <div data-sliders style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:6px 14px;font-size:12px"></div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
          <span data-aspects style="display:flex;gap:6px"></span>
          <label style="font-size:13px;display:flex;gap:6px;align-items:center;min-height:44px">
            <input data-watermark type="checkbox" checked style="width:20px;height:20px"> Watermark badge</label>
          <span style="flex:1"></span>
          <button data-shot-png style="min-height:48px;padding:0 18px;border-radius:12px;border:0;background:#ff6a00;color:#fff;font-weight:700;font-size:15px">Save PNG</button>
          <button data-shot-jpg style="min-height:48px;padding:0 18px;border-radius:12px;border:1px solid rgba(255,255,255,.3);background:transparent;color:#fff;font-size:15px">Save JPEG</button>
        </div>
      </div>`;
    document.body.append(el);
    this._el = el;
    const btn = (label, active) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = `min-height:44px;padding:0 12px;border-radius:10px;font-size:13px;color:#fff;`
        + `border:1px solid rgba(255,255,255,.3);background:${active ? '#ff6a00' : 'rgba(255,255,255,.08)'}`;
      return b;
    };
    const presets = el.querySelector('[data-presets]');
    this._presetBtns = {};
    for (const [id, p] of Object.entries(PHOTO_PRESETS)) {
      const b = btn(p.label, id === 'showroom');
      b.onclick = () => this._applyPreset(id);
      presets.append(b);
      this._presetBtns[id] = b;
    }
    const aspects = el.querySelector('[data-aspects]');
    this._aspectBtns = {};
    for (const id of Object.keys(ASPECTS)) {
      const b = btn(id, id === '16:9');
      b.onclick = () => { this.state.aspect = id; this._syncButtons(); this._frame(); };
      aspects.append(b);
      this._aspectBtns[id] = b;
    }
    const sliders = el.querySelector('[data-sliders]');
    this._sliderEls = {};
    const slider = (key, label, min, max, step) => {
      const wrap = document.createElement('label');
      wrap.innerHTML = `${label} <span data-v></span><input type="range" min="${min}" max="${max}" step="${step}" style="width:100%;min-height:32px">`;
      const input = wrap.querySelector('input');
      input.value = this.state[key];
      input.oninput = () => { this.state[key] = parseFloat(input.value); this._syncSliderLabels(); this._frame(); };
      sliders.append(wrap);
      this._sliderEls[key] = { input, label: wrap.querySelector('[data-v]') };
    };
    slider('focal', 'Focal mm', 24, 105, 1);
    slider('roll', 'Roll °', -35, 35, 1);
    slider('exposure', 'Exposure', 0.5, 1.6, 0.01);
    slider('contrast', 'Contrast', 0.5, 1.6, 0.01);
    slider('saturation', 'Saturation', 0, 2, 0.01);
    slider('vignette', 'Vignette', 0, 1, 0.01);
    slider('shutter', 'Motion blur', 0, 1, 0.01);
    slider('dof', 'Depth of field', 0, 1, 0.01);
    el.querySelector('[data-watermark]').onchange = (e) => { this.state.watermark = e.target.checked; };
    el.querySelector('[data-close]').onclick = () => this.close();
    el.querySelector('[data-shot-png]').onclick = () => this.capture('image/png');
    el.querySelector('[data-shot-jpg]').onclick = () => this.capture('image/jpeg');
    this._syncSliderLabels();

    // Orbit / dolly / focus gestures on the backdrop (not the panel).
    const pts = new Map();
    let pinch = 0, moved = 0;
    el.addEventListener('pointerdown', (e) => {
      if (e.target.closest('[data-panel]') || e.target.closest('[data-close]')) return;
      el.setPointerCapture(e.pointerId);
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      moved = 0;
    });
    el.addEventListener('pointermove', (e) => {
      if (!pts.has(e.pointerId)) return;
      const [px, py] = pts.get(e.pointerId);
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      if (pts.size === 2) {
        const [a, b] = [...pts.values()];
        const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (pinch) this.state.dist = clamp(this.state.dist * pinch / d, this.state.baseDist - 4, this.state.baseDist + 4);
        pinch = d; moved += 10;
      } else {
        const dx = e.clientX - px, dy = e.clientY - py;
        moved += Math.abs(dx) + Math.abs(dy);
        this.state.yaw -= dx * 0.008;
        this.state.pitch = clamp(this.state.pitch + dy * 0.005, -0.15, 1.2); // tilt
      }
      this._frame();
    });
    const up = (e) => {
      const wasTap = pts.has(e.pointerId) && moved < 6 && pts.size === 1;
      pts.delete(e.pointerId);
      if (pts.size < 2) pinch = 0;
      if (wasTap && !e.target.closest('[data-panel]')) {
        this.state.focus = { x: e.clientX / innerWidth, y: e.clientY / innerHeight };
        const f = el.querySelector('[data-focus]');
        f.style.left = `${e.clientX}px`; f.style.top = `${e.clientY}px`;
      }
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    el.addEventListener('wheel', (e) => {
      if (e.target.closest('[data-panel]')) return;
      e.preventDefault();
      this.state.dist = clamp(this.state.dist + Math.sign(e.deltaY) * 0.5, this.state.baseDist - 4, this.state.baseDist + 4);
      this._frame();
    }, { passive: false });
    this._key = (e) => { if (e.code === 'Escape') this.close(); };
    addEventListener('keydown', this._key);
  }

  _syncButtons() {
    for (const [id, b] of Object.entries(this._presetBtns)) b.style.background = id === this.state.preset ? '#ff6a00' : 'rgba(255,255,255,.08)';
    for (const [id, b] of Object.entries(this._aspectBtns)) b.style.background = id === this.state.aspect ? '#ff6a00' : 'rgba(255,255,255,.08)';
  }
  _syncSliderLabels() {
    for (const [key, { input, label }] of Object.entries(this._sliderEls)) {
      input.value = this.state[key];
      label.textContent = key === 'focal' || key === 'roll' ? String(Math.round(this.state[key])) : this.state[key].toFixed(2);
    }
  }
  _applyPreset(id) {
    const p = PHOTO_PRESETS[id];
    if (!p) return;
    Object.assign(this.state, { preset: id, exposure: p.exposure, contrast: p.contrast, saturation: p.saturation, vignette: p.vignette });
    this._syncButtons(); this._syncSliderLabels(); this._frame();
  }

  /** Position the camera + live grade preview, then render one frame. */
  _frame() {
    const s = this.state;
    const cam = this.camera;
    const cp = Math.cos(s.pitch), sp = Math.sin(s.pitch);
    cam.position.set(
      this.target.x + Math.sin(s.yaw) * cp * s.dist,
      this.target.y + sp * s.dist,
      this.target.z + Math.cos(s.yaw) * cp * s.dist,
    );
    cam.lookAt(this.target);
    cam.rotation.z += s.roll * Math.PI / 180;
    // Focal length -> vertical FOV (24mm full-frame reference).
    cam.clearViewOffset?.(); // garage framing inset must not shift the shot
    cam.fov = 2 * Math.atan(12 / s.focal) * 180 / Math.PI;
    cam.aspect = ASPECTS[s.aspect];
    cam.near = 0.1;
    cam.updateProjectionMatrix();
    // Live preview grade on the canvas itself.
    const canvas = this.renderer.domElement;
    canvas.style.filter = `brightness(${s.exposure}) contrast(${s.contrast}) saturate(${s.saturation})`;
    const vig = this._el?.querySelector('[data-vig]');
    if (vig) {
      const tint = PHOTO_PRESETS[s.preset]?.tint;
      vig.style.background = `radial-gradient(ellipse at center, transparent ${100 - s.vignette * 55}%, rgba(0,0,0,${s.vignette * 0.75}) 100%)`
        + (tint ? `, linear-gradient(${tint}, ${tint})` : '');
    }
    this.o.render();
  }

  /**
   * Export the current frame. Renders first (drawing buffer is not
   * preserved), then composites grade/DOF/motion-blur/vignette/watermark
   * on a 2D canvas at the chosen aspect and downloads it.
   * Returns a Promise<{ ok, type, width, height, blob }> (also used by tests).
   */
  capture(type = 'image/png') {
    const s = this.state;
    this._frame();
    const src = this.renderer.domElement;
    const aspect = ASPECTS[s.aspect];
    // Crop the source to the aspect (centre crop), cap at 1920 wide.
    let sw = src.width, sh = src.height;
    if (sw / sh > aspect) sw = Math.round(sh * aspect); else sh = Math.round(sw / aspect);
    const sx = Math.round((src.width - sw) / 2), sy = Math.round((src.height - sh) / 2);
    const scale = Math.min(1, 1920 / sw);
    const w = Math.round(sw * scale), h = Math.round(sh * scale);
    const out = document.createElement('canvas');
    out.width = w; out.height = h;
    const ctx = out.getContext('2d');
    const grade = `brightness(${s.exposure}) contrast(${s.contrast}) saturate(${s.saturation})`;
    // Motion blur: offset copies along x, alpha-weighted by shutter.
    const copies = s.shutter > 0.02 ? 5 : 1;
    for (let i = 0; i < copies; i++) {
      const off = copies === 1 ? 0 : (i / (copies - 1) - 0.5) * s.shutter * w * 0.03;
      ctx.globalAlpha = copies === 1 ? 1 : 0.32;
      ctx.filter = grade;
      ctx.drawImage(src, sx, sy, sw, sh, off, 0, w, h);
    }
    ctx.globalAlpha = 1;
    // DOF approximation: blurred copy everywhere, sharp focus ellipse on top.
    if (s.dof > 0.02) {
      const sharp = document.createElement('canvas');
      sharp.width = w; sharp.height = h;
      sharp.getContext('2d').drawImage(out, 0, 0);
      ctx.filter = `${grade} blur(${Math.round(s.dof * 9)}px)`;
      ctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
      ctx.filter = 'none';
      ctx.save();
      ctx.beginPath();
      ctx.ellipse(s.focus.x * w, s.focus.y * h, w * (0.42 - s.dof * 0.14), h * (0.42 - s.dof * 0.14), 0, 0, Math.PI * 2);
      ctx.clip();
      ctx.drawImage(sharp, 0, 0);
      ctx.restore();
    }
    // Preset tint + vignette.
    ctx.filter = 'none';
    const tint = PHOTO_PRESETS[s.preset]?.tint;
    if (tint) { ctx.fillStyle = tint; ctx.fillRect(0, 0, w, h); }
    if (s.vignette > 0.01) {
      const grad = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * (0.75 - s.vignette * 0.35), w / 2, h / 2, Math.max(w, h) * 0.72);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(1, `rgba(0,0,0,${s.vignette * 0.8})`);
      ctx.fillStyle = grad; ctx.fillRect(0, 0, w, h);
    }
    // Watermark badge: car name + class.
    if (s.watermark && this.o.carName) {
      const label = `${this.o.carName}${this.o.carClass ? ' · ' + this.o.carClass : ''}`;
      const fs = Math.max(15, Math.round(w * 0.022));
      ctx.font = `700 ${fs}px system-ui, sans-serif`;
      const tw = ctx.measureText(label).width;
      const bx = w - tw - fs * 1.6, by = h - fs * 2.1;
      ctx.fillStyle = 'rgba(10,14,20,0.72)';
      ctx.beginPath(); ctx.roundRect(bx, by, tw + fs * 1.1, fs * 1.6, fs * 0.4); ctx.fill();
      ctx.fillStyle = '#ff6a00';
      ctx.fillRect(bx, by, fs * 0.22, fs * 1.6);
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, bx + fs * 0.55, by + fs * 0.82);
    }
    return new Promise((resolve) => {
      out.toBlob((blob) => {
        if (blob) {
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `velocity-isle-${(this.o.carName || 'photo').toLowerCase().replace(/[^a-z0-9]+/g, '-')}.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        }
        resolve({ ok: !!blob, type, width: w, height: h, blob });
      }, type, 0.92);
    });
  }

  close() {
    removeEventListener('keydown', this._key);
    this._el?.remove();
    for (const [el, vis] of this._hiddenEls || []) el.style.visibility = vis;
    this._hiddenEls = [];
    const cam = this.camera;
    cam.position.copy(this._savedCam.pos);
    cam.quaternion.copy(this._savedCam.quat);
    cam.fov = this._savedCam.fov; cam.near = this._savedCam.near; cam.aspect = this._savedCam.aspect;
    cam.updateProjectionMatrix();
    this.renderer.domElement.style.filter = '';
    this.renderer.toneMappingExposure = this._savedExposure;
    this.o.onClose?.();
  }
}
