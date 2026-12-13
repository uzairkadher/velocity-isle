// feat-cockpit.js — cockpit camera + digital cluster (13 Dec systems pass).
// Added to the camera cycle (chase -> cockpit -> chase, key C / CAM button;
// there was no cycle before, chase was the only view). Eye sits just
// forward of the headrest (feat-driver seat anchors), FOV 60 (55-65 band,
// widened only by the portrait fitFov rule), vibration scaled by speed,
// look-to-apex yaw toward steering up to +-8 degrees. The body shell
// (and customisation overlay) is hidden while cockpit is active — see
// CarSystems.cycleCamera — and the driver hides torso/seat/arms, so
// only wheel, hands and a low dash cowl frame the view on every car.
//
// Cluster HUD is DOM (inline styles, no stylesheet dependency): speed,
// rpm, gear, boost + fuel bars, LED rev bar green->amber->red flashing
// above 92% rpm. Analog needles skipped: digital cluster only (cheap,
// readable on phones). Gear/rpm are derived from speed vs top speed with
// per-gear bands — the physics has no gearbox, so this is a display model.
import * as THREE from 'three';
import { seatAnchor } from './feat-driver.js';
import { fitFov } from './scenekit.js';

const clamp = THREE.MathUtils.clamp;
const GEAR_TOPS = [0.16, 0.28, 0.42, 0.58, 0.76, 1.02]; // fraction of top speed

/** Display gear + rpm fraction for a forward speed. */
export function gearAndRpm(vf, maxSpeed) {
  if (vf < -0.3) return { gear: 'R', rpm: clamp(Math.abs(vf) / 14, 0.18, 1) };
  const f = clamp(Math.abs(vf) / Math.max(1, maxSpeed || 60), 0, 1.05);
  let g = GEAR_TOPS.findIndex(t => f <= t);
  if (g < 0) g = GEAR_TOPS.length - 1;
  const lo = g === 0 ? 0 : GEAR_TOPS[g - 1];
  const within = clamp((f - lo) / (GEAR_TOPS[g] - lo), 0, 1);
  const idle = Math.abs(vf) < 0.3 ? 0.16 : 0.34;
  return { gear: String(g + 1), rpm: clamp(idle + within * (1 - idle), 0, 1) };
}

export class Cockpit {
  constructor() {
    this.active = false;
    this._t = 0;
    this._yaw = 0;
    this._el = null;
    this._dash = null;
  }

  /** Attach the dash cowl to a car mesh (removed on detach/swap). */
  attachDash(carMesh, shape) {
    this.detachDash();
    const seat = seatAnchor(shape);
    const g = new THREE.Group();
    g.name = 'cockpit-dash';
    const mat = new THREE.MeshStandardMaterial({ color: 0x171a20, roughness: 0.85, metalness: 0.05, envMapIntensity: 0.35 });
    const cowl = new THREE.Mesh(new THREE.BoxGeometry(0.92, 0.07, 0.34), mat);
    cowl.position.set(0, seat.hipY + 0.16, seat.hipZ + 1.02);
    cowl.rotation.x = 0.18;
    g.add(cowl);
    const screen = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.17, 0.02),
      new THREE.MeshStandardMaterial({ color: 0x0a141c, emissive: 0x1a5a6a, emissiveIntensity: 0.9, roughness: 0.3 }));
    screen.position.set(seat.x * 0.4, seat.hipY + 0.22, seat.hipZ + 0.96);
    screen.rotation.x = -0.25;
    g.add(screen);
    g.visible = this.active;
    carMesh.add(g);
    this._dash = g;
    this._dashMats = [mat, screen.material];
  }
  detachDash() {
    if (!this._dash) return;
    this._dash.parent?.remove(this._dash);
    this._dash.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    for (const m of this._dashMats || []) m.dispose();
    this._dash = null;
  }

  _buildHud() {
    const el = document.createElement('div');
    el.id = 'cockpit-cluster';
    el.style.cssText = 'position:fixed;left:50%;bottom:14px;transform:translateX(-50%);z-index:40;'
      + 'background:rgba(10,14,20,.82);border:1px solid rgba(255,255,255,.18);border-radius:14px;'
      + 'padding:8px 16px 10px;color:#eef2f6;font-family:system-ui,sans-serif;text-align:center;'
      + 'pointer-events:none;min-width:280px;max-width:92vw;backdrop-filter:blur(4px)';
    el.innerHTML = `
      <div data-leds style="display:flex;gap:3px;justify-content:center;margin-bottom:6px"></div>
      <div style="display:flex;align-items:baseline;gap:14px;justify-content:center">
        <span data-gear style="font-size:34px;font-weight:800;line-height:1">1</span>
        <span><span data-speed style="font-size:34px;font-weight:800;line-height:1">0</span>
        <span style="font-size:12px;opacity:.75"> km/h</span></span>
        <span data-rpm style="font-size:15px;opacity:.9">0 rpm</span>
      </div>
      <div style="display:flex;gap:10px;margin-top:7px;font-size:11px;opacity:.9">
        <span style="flex:1;text-align:left">BOOST <span data-boostbar style="display:block;height:6px;background:#26303c;border-radius:3px;margin-top:2px"><i data-boost style="display:block;height:100%;width:100%;background:#00c2a8;border-radius:3px"></i></span></span>
        <span style="flex:1;text-align:left">FUEL <span style="display:block;height:6px;background:#26303c;border-radius:3px;margin-top:2px"><i data-fuel style="display:block;height:100%;width:100%;background:#f5b800;border-radius:3px"></i></span></span>
      </div>`;
    const leds = el.querySelector('[data-leds]');
    this._ledEls = [];
    for (let i = 0; i < 15; i++) {
      const d = document.createElement('i');
      const color = i < 8 ? '#22c55e' : i < 12 ? '#f5b800' : '#e01a12';
      d.style.cssText = `width:14px;height:8px;border-radius:2px;background:${color};opacity:.15;display:block`;
      d.dataset.color = color;
      leds.append(d);
      this._ledEls.push(d);
    }
    document.body.append(el);
    this._el = el;
    this._q = {
      gear: el.querySelector('[data-gear]'), speed: el.querySelector('[data-speed]'),
      rpm: el.querySelector('[data-rpm]'), boost: el.querySelector('[data-boost]'),
      fuel: el.querySelector('[data-fuel]'),
    };
  }

  setActive(on) {
    this.active = !!on;
    if (this.active && !this._el) this._buildHud();
    if (this._el) this._el.style.display = this.active ? '' : 'none';
    if (this._dash) this._dash.visible = this.active;
    return this.active;
  }

  /**
   * Drive the camera from the driver's eye. Call after the chase camera
   * update each frame while active; restores nothing (the caller re-runs
   * chase + resize FOV when leaving cockpit).
   * fuel: 0..100 or null (race mode has no fuel system: bar shows full).
   */
  update(camera, car, shape, dt, fuel = null) {
    if (!this.active || !car) return;
    this._t += dt;
    const seat = seatAnchor(shape);
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const rx = fz, rz = -fx; // car-local +x in world (rotation.y = heading maps +x to (cos h, 0, -sin h))
    const eye = new THREE.Vector3(
      car.pos.x + rx * seat.x + fx * seat.eyeZ,
      car.pos.y + seat.eyeY,
      car.pos.z + rz * seat.x + fz * seat.eyeZ,
    );
    // Vibration scaled by speed (plus a small idle tremor).
    const vib = 0.0015 + clamp(car.speed / 60, 0, 1) * 0.012;
    eye.y += Math.sin(this._t * 47) * vib + Math.sin(this._t * 31) * vib * 0.6;
    eye.x += Math.sin(this._t * 39) * vib * 0.5;
    camera.position.copy(eye);
    // Look-to-apex: yaw toward steering, damped, +-8 degrees.
    const yawT = clamp(-(car.steer || 0), -1, 1) * 0.14;
    this._yaw += (yawT - this._yaw) * Math.min(1, dt * 4);
    const lookHeading = car.heading + this._yaw;
    const look = new THREE.Vector3(
      eye.x + Math.sin(lookHeading) * 30,
      eye.y - 0.75 + (car.pitch || 0) * -8,
      eye.z + Math.cos(lookHeading) * 30,
    );
    camera.lookAt(look);
    camera.rotation.z += clamp((car.latAccel || 0) * 0.0012, -0.02, 0.02); // slight roll into corners
    const fov = fitFov(60 + clamp(car.speed / 70, 0, 1) * 5, camera.aspect);
    if (Math.abs(camera.fov - fov) > 0.05) { camera.fov = fov; camera.updateProjectionMatrix(); }
    if (camera.near !== 0.05) { camera.near = 0.05; camera.updateProjectionMatrix(); }

    // Cluster.
    if (this._q) {
      const { gear, rpm } = gearAndRpm(car.vf, car.stats?.maxSpeed);
      this._q.gear.textContent = gear;
      this._q.speed.textContent = String(Math.round(car.speed * 3.6));
      this._q.rpm.textContent = `${Math.round(rpm * 8200 / 100) * 100} rpm`;
      this._q.boost.style.width = `${Math.round(clamp(car.nitro ?? 1, 0, 1) * 100)}%`;
      this._q.fuel.style.width = `${Math.round(clamp(fuel ?? 100, 0, 100))}%`;
      const lit = Math.round(rpm * this._ledEls.length);
      const flash = rpm > 0.92 && Math.floor(this._t * 9) % 2 === 0;
      this._ledEls.forEach((d, i) => { d.style.opacity = flash ? '1' : i < lit ? '1' : '.15'; });
      this._lastGear = gear; this._lastRpm = rpm;
    }
  }

  dispose() {
    this.detachDash();
    this._el?.remove();
    this._el = null;
  }
}
