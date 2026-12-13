// feat-car-systems.js — orchestrator for the 13 Dec car systems:
// driver, cockpit camera, night/beams, damage visuals, customisation
// visuals. One instance per live scene (free roam or race); horizon.js /
// race.js hold it and call update() + the camera hook. Everything here
// is lazy-loaded with those modules, so the menu wire does not grow.
//
// Keys: C camera cycle (chase/cockpit), L beam low/high/off,
// T night on/off (free roam only; race themes are fixed).
// Touch: CAM / LIGHT / NIGHT buttons bottom-right while driving.
import { buildDriver } from './feat-driver.js';
import { Cockpit } from './feat-cockpit.js';
import { NightBeams } from './feat-night.js';
import { DamageVisuals, damageSteerPull } from './feat-damage.js';
import { applyCustomVisuals, equippedCustom } from './customisation.js';
import { getCar } from './data.js';

export class CarSystems {
  /**
   * @param {object} o { scene, camera, car, quality, profile?, systems?,
   *   sun?, renderer?, toast?(text), allowNight? }
   * systems: feat-systems instance (damage/fuel/persisted time+beam) or
   * null in race mode (damage visuals stay cosmetic-zero there).
   */
  constructor(o) {
    this.scene = o.scene;
    this.camera = o.camera;
    this.quality = o.quality || 'high';
    this.profile = o.profile || null;
    this.systems = o.systems || null;
    this.toast = o.toast || (() => {});
    this.allowNight = o.allowNight !== false;
    this.camMode = 'chase'; // 'chase' | 'cockpit'
    this.cockpit = new Cockpit();
    this.night = new NightBeams({ scene: o.scene, quality: this.quality, sun: o.sun || null, renderer: o.renderer || null });
    this.damageFx = new DamageVisuals(this.quality);
    this.driver = null;
    this.car = null;
    this._misfireT = 0;
    this._buildButtons();
    if (o.car) this.attach(o.car);
    // Restore persisted time/beam (free roam save: horizon.systems).
    const saved = this.profile?.horizon?.systems;
    if (saved && this.allowNight) {
      if (saved.beam === 'low' || saved.beam === 'high') this.night.setBeam(saved.beam);
      if (saved.time === 'night') this.night.setNight(true);
    }
  }

  /** Hide/show the body shell + customisation overlay for cockpit view.
   * The overlay (tint canopy/spoiler/livery, parented to the mesh root,
   * not the body group) would otherwise still block the cockpit eye. */
  _setShellVisible(mesh, on) {
    if (!mesh) return;
    const body = mesh.userData?.body;
    if (body) body.visible = on;
    mesh.traverse(o => { if (o.name === 'custom-overlay' && o.parent === mesh) o.visible = on; });
  }

  /** Attach driver/beams/damage/custom visuals to the current player car. */
  attach(car) {
    if (this.car && this.car !== car) this._setShellVisible(this.car.mesh, true);
    this.car = car;
    if (this.camMode === 'cockpit') this._setShellVisible(car?.mesh, false);
    if (this.driver) { this.driver.dispose(); this.driver = null; }
    this.driver = buildDriver(car.shape, this.quality);
    car.mesh.add(this.driver.group);
    this.cockpit.attachDash(car.mesh, car.shape);
    this.night.attach(car.mesh, car.shape);
    this.damageFx.attach(car.mesh, car.shape);
    this.refreshCustom();
  }

  /** Re-apply equipped customisation (after garage purchases / car swap). */
  refreshCustom() {
    if (!this.car || !this.profile) return;
    applyCustomVisuals(this.car.mesh, this.car.shape, equippedCustom(this.profile, this.profile.selected));
    // A rebuilt overlay must not reappear inside the cockpit view.
    if (this.camMode === 'cockpit') this._setShellVisible(this.car.mesh, false);
  }

  _persist() {
    const s = this.profile?.horizon?.systems;
    if (!s) return;
    s.time = this.night.night ? 'night' : 'day';
    s.beam = this.night.beam;
  }

  cycleCamera() {
    this.camMode = this.camMode === 'chase' ? 'cockpit' : 'chase';
    this.cockpit.setActive(this.camMode === 'cockpit');
    // Opaque single-mesh body would fill the cockpit view with dark
    // interior faces; hide the shell, keep wheels/driver/dash.
    this._setShellVisible(this.car?.mesh, this.camMode !== 'cockpit');
    if (this.camMode === 'chase') {
      // Hand the camera back to the chase rig with its normal near plane.
      this.camera.near = 0.5;
      this.camera.updateProjectionMatrix();
    }
    this.toast(this.camMode === 'cockpit' ? 'Cockpit camera' : 'Chase camera');
    return this.camMode;
  }
  cycleBeam() {
    const beam = this.night.cycleBeam();
    this._persist();
    this.toast(beam === 'off' ? 'Headlights off' : beam === 'low' ? 'Low beam' : 'High beam');
    return beam;
  }
  toggleNight() {
    if (!this.allowNight) return false;
    const on = this.night.setNight(!this.night.night);
    this._persist();
    this.toast(on ? 'Night — low beam on' : 'Daytime');
    this._syncButtons();
    return on;
  }
  handleKey(code) {
    if (code === 'KeyC') return this.cycleCamera();
    if (code === 'KeyL') return this.cycleBeam();
    if (code === 'KeyT') return this.toggleNight();
    return false;
  }

  /**
   * Damage handling that must run BEFORE car physics: steering pull and
   * misfire throttle cuts. Call with the frame's input already read.
   */
  prePhysics(car, dt) {
    const damage = this.systems?.damage || 0;
    if (damage < 40 || !car?.input) return;
    car.input.steer = Math.max(-1, Math.min(1, car.input.steer + damageSteerPull(damage, this.damageFx._side)));
    if (damage >= 75) {
      // Misfire: short throttle cuts in bursts (-30% torque is in the
      // accel factor feat-systems applies; this is the audible stumble).
      this._misfireT += dt;
      const phase = this._misfireT % 0.9;
      if (phase < 0.16) car.input.throttle *= 0.25;
    }
  }

  /**
   * Per-frame update. Call after systems.update (damage value fresh) and
   * after the chase camera update (cockpit overrides it when active).
   */
  update(dt) {
    const car = this.car;
    if (!car) return;
    if (this.driver) this.driver.update(car, this.camera, dt, this.camMode);
    this.damageFx.update(this.systems?.damage || 0, car, dt);
    this.night.update(car, dt);
    if (this.camMode === 'cockpit') {
      this.cockpit.update(this.camera, car, car.shape, dt, this.systems ? this.systems.fuel : null);
    }
  }

  _buildButtons() {
    if (typeof document === 'undefined') return;
    const wrap = document.createElement('div');
    wrap.id = 'car-systems-btns';
    wrap.style.cssText = 'position:fixed;right:10px;bottom:176px;z-index:35;display:flex;flex-direction:column;gap:8px';
    const mk = (label, fn) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.style.cssText = 'min-width:56px;min-height:48px;border-radius:12px;border:1px solid rgba(255,255,255,.3);'
        + 'background:rgba(10,14,20,.72);color:#fff;font:700 12px system-ui,sans-serif';
      b.onclick = fn;
      wrap.append(b);
      return b;
    };
    this._btnCam = mk('CAM', () => this.cycleCamera());
    this._btnLight = mk('LIGHT', () => this.cycleBeam());
    if (this.allowNight) this._btnNight = mk('NIGHT', () => this.toggleNight());
    document.body.append(wrap);
    this._btnWrap = wrap;
  }
  _syncButtons() {
    if (this._btnNight) this._btnNight.textContent = this.night.night ? 'DAY' : 'NIGHT';
  }
  /** Suspend/resume the touch buttons (+ cockpit cluster). Counted, so
   * nested suspends compose: garage open -> photo open -> photo close
   * stays hidden until the garage closes too. Callers must pair calls. */
  setButtonsVisible(on) {
    this._btnSuspend = Math.max(0, (this._btnSuspend || 0) + (on ? -1 : 1));
    const show = this._btnSuspend === 0;
    if (this._btnWrap) this._btnWrap.style.display = show ? '' : 'none';
    if (this.camMode === 'cockpit') this.cockpit.setActive(show);
  }

  /** Snapshot for HUD/tests. */
  getState() {
    return {
      camMode: this.camMode,
      night: this.night.night,
      beam: this.night.beam,
      damage: this.systems?.damage ?? 0,
      gear: this.cockpit._lastGear || null,
      rpm: this.cockpit._lastRpm ?? null,
      driverVisible: !!this.driver?.group.visible,
      carName: this.profile ? getCar(this.profile.selected).name : null,
    };
  }

  dispose() {
    this._persist();
    this._setShellVisible(this.car?.mesh, true);
    if (this.night.night) this.night.setNight(false);
    this.driver?.dispose();
    this.cockpit.dispose();
    this.night.dispose();
    this.damageFx.dispose();
    this._btnWrap?.remove();
  }
}
