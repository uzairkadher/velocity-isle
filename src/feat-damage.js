// feat-damage.js — damage visuals + tier model (13 Dec systems pass).
// The damage VALUE and repair charging live in feat-systems.js (existing
// system); this module owns how damage looks and the shared tier maths:
//
//   0-40%   cosmetic: crush approximation only (body scale/offset toward
//           the impact side, <= 0.15 m, plus a crumpled corner panel)
//   40-75%  steam from the bonnet, -10% top speed (on top of the linear
//           wear curve, capped), steering pull toward the impact side
//   75-100% dark smoke, misfire (throttle cuts in bursts, -30% torque),
//           limp cap: top speed limited to 45% of base, a loose panel
//           hangs/detaches at the rear corner
//
// Repair cost (charged in feat-systems as damage actually comes off, so
// it can never double-charge): full repair = 4% of the car's list price
// (min base 5,000 coins so the free Metro Van still costs something),
// i.e. cost = max(price, 5000) * 0.04 * (damage% / 100).
import * as THREE from 'three';
import { MINT_CARS } from './glbcars.js';

const clamp = THREE.MathUtils.clamp;

export function damageTier(damage) {
  return damage >= 75 ? 3 : damage >= 40 ? 2 : damage > 0 ? 1 : 0;
}
/** Top-speed multiplier from damage (replaces the old linear-only curve). */
export function damageTopSpeedFactor(damage) {
  const d = clamp(damage, 0, 100);
  if (d >= 75) return 0.45;                                  // limp cap
  if (d >= 40) return 1 - d * 0.003 - 0.10;                  // steam tier: extra -10%
  return 1 - d * 0.003;
}
/** Torque/accel multiplier: misfire tier loses 30%. */
export function damageTorqueFactor(damage) {
  return damage >= 75 ? 0.70 : damage >= 40 ? 0.92 : 1;
}
/** Steering pull (added to steer input) toward the impact side. */
export function damageSteerPull(damage, side) {
  return damage >= 40 ? clamp((damage - 40) / 60, 0, 1) * 0.14 * (side || 1) : 0;
}
/** Coins to repair `points` of damage on a car with this list price. */
export function repairCost(price, points) {
  return Math.max(5000, price || 0) * 0.04 * clamp(points, 0, 100) / 100;
}

export class DamageVisuals {
  constructor(quality = 'high') {
    this.quality = quality;
    this._group = null;
    this._side = 1;
    this._lastDamage = 0;
    this._t = 0;
  }

  attach(carMesh, shape) {
    this.detach();
    const dims = MINT_CARS[shape]?.dims || { W: 2, H: 1.5, L: 4.6 };
    this._dims = dims;
    const g = new THREE.Group();
    g.name = 'damage-visuals';
    // Crumpled corner panel (front corner, impact side set in update).
    const crumpleMat = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.85, metalness: 0.3, flatShading: true });
    this._crumple = new THREE.Mesh(new THREE.IcosahedronGeometry(0.30, 0), crumpleMat);
    this._crumple.scale.set(1.1, 0.55, 1.4);
    this._crumple.visible = false;
    g.add(this._crumple);
    // Loose rear panel that hangs at 75%+ (detach approximation: it drops
    // and twists on one corner rather than simulating a free body).
    this._loose = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.34, 0.05), crumpleMat);
    this._loose.visible = false;
    g.add(this._loose);
    // Steam/smoke: pooled Points rising from the bonnet.
    const N = this.quality === 'low' ? 40 : 90;
    this._pN = N;
    const pos = new Float32Array(N * 3);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this._pGeo = geo;
    this._pMat = new THREE.PointsMaterial({
      color: 0xdfe6ec, size: 0.55, transparent: true, opacity: 0,
      depthWrite: false, sizeAttenuation: true,
    });
    this._points = new THREE.Points(geo, this._pMat);
    this._points.frustumCulled = false;
    this._points.renderOrder = 7;
    g.add(this._points);
    this._pSeed = Array.from({ length: N }, (_, i) => (i * 0.61803) % 1);
    carMesh.add(g);
    this._group = g;
    this._body = carMesh.userData.body || null;
  }

  detach() {
    if (this._body) { this._body.scale.set(1, 1, 1); this._body.position.x = 0; }
    if (!this._group) return;
    this._group.parent?.remove(this._group);
    this._group.traverse(o => {
      if (o.geometry) o.geometry.dispose();
      if (o.material) o.material.dispose();
    });
    this._group = null;
  }

  /**
   * damage: 0..100 (feat-systems value). car: for impact-side inference.
   * dt seconds. Crush is a body scale/offset toward the impact side,
   * capped at 0.15 m of offset.
   */
  update(damage, car, dt) {
    if (!this._group) return;
    this._t += dt;
    const d = clamp(damage || 0, 0, 100);
    if (d > this._lastDamage + 0.5 && car) {
      // New hit: impact side from lateral velocity / body roll direction.
      this._side = (car.vr || 0) > 0.5 ? -1 : (car.vr || 0) < -0.5 ? 1 : this._side;
    }
    this._lastDamage = d;
    const dims = this._dims;
    const crush = clamp(d / 100, 0, 1) * 0.15; // metres, capped
    if (this._body) {
      this._body.scale.x = 1 - crush / Math.max(1, dims.W) * 0.6;
      this._body.scale.z = 1 - crush / Math.max(2, dims.L) * 0.5;
      this._body.position.x = -this._side * crush * 0.5;
    }
    const showCrumple = d >= 12;
    this._crumple.visible = showCrumple;
    if (showCrumple) {
      const s = 0.5 + clamp(d / 100, 0, 1) * 0.9;
      this._crumple.scale.set(1.1 * s, 0.55 * s, 1.4 * s);
      this._crumple.position.set(this._side * dims.W * 0.40, dims.H * 0.42, dims.L * 0.44);
      this._crumple.rotation.set(0.4, this._side * 0.7, 0.3);
    }
    const loose = d >= 75;
    this._loose.visible = loose;
    if (loose) {
      const hang = clamp((d - 75) / 25, 0, 1);
      this._loose.position.set(-this._side * dims.W * 0.42, dims.H * (0.42 - hang * 0.22), -dims.L * 0.48);
      this._loose.rotation.set(hang * 0.9, this._side * 0.4, hang * 0.7);
    }
    // Steam (40-75, pale) -> smoke (75+, dark, denser).
    const tier = damageTier(d);
    const emitting = tier >= 2;
    this._pMat.opacity = emitting ? (tier === 3 ? 0.55 : 0.34) : 0;
    this._points.visible = emitting;
    if (emitting) {
      this._pMat.color.setHex(tier === 3 ? 0x2b2e33 : 0xdfe6ec);
      this._pMat.size = tier === 3 ? 0.8 : 0.55;
      const arr = this._pGeo.attributes.position.array;
      const ox = 0, oy = dims.H * 0.62, oz = dims.L * 0.36; // bonnet
      for (let i = 0; i < this._pN; i++) {
        const life = (this._t * (tier === 3 ? 0.55 : 0.4) + this._pSeed[i]) % 1;
        arr[i * 3] = ox + Math.sin(i * 12.9 + this._t * 2) * 0.16 * life - life * 0.3;
        arr[i * 3 + 1] = oy + life * (tier === 3 ? 2.4 : 1.7);
        arr[i * 3 + 2] = oz - life * 1.1; // trails back over the car
      }
      this._pGeo.attributes.position.needsUpdate = true;
    }
  }

  dispose() { this.detach(); }
}
