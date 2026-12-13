// feat-systems.js — Velocity Isle feature systems module.
//
// One self-contained module for: fuel, damage, police/wanted, procedural
// missions, weather (rain / mountain fog / floods), NPCs, trains, ambient
// helicopters + planes, buses + trucks (traffic + drivable), vehicle
// customization (spoiler), seasons, wildlife, dynamic roadworks, dynamic
// property prices, NPC memory, crash effects, traffic congestion, dynamic
// emergency services, ownable businesses, random road events.
//
// The module NEVER imports horizon.js / car.js / traffic.js. It receives the
// live game objects through the constructor and reads only their public
// fields. It MAY import ./world.js (mulberry32) and ./worlddef.js (RAILWAY,
// RIVER) and ./data.js (CARS, for the price drift). All gameplay-affecting
// randomness uses a seeded mulberry32, never Math.random.
//
// Wiring: the lead creates `new Systems(game)` once (game = { car, world,
// hud, input, traffic, scene, THREE, profile?, camera? }) and calls
// `systems.update(dt)` once per frame from Horizon.update, AFTER
// `this.traffic.update(dt)` and BEFORE `car.carHit = 0` (so the crash signal
// is still visible). See feat-systems-HOOKS.md for every hook.
//
// Forgiving by design: no system ever permanently traps or disables the
// player. Fuel empty -> coast, R reset refuels to 25%. Damage never disables
// the car. Busted -> respawn + fine, free to drive again.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { markShared } from './scenekit.js';
import { mulberry32, inWater } from './world.js';
import { RAILWAY, RIVER } from './worlddef.js';
import { CARS, getCar } from './data.js';
import { damageTopSpeedFactor, damageTorqueFactor, repairCost } from './feat-damage.js';
import { railHeightAtS } from './feat-transport.js';
import { bumpRecord, checkMilestones, markSeen, saveProfile } from './career.js';

const clamp = THREE.MathUtils.clamp;
const dist2 = (ax, az, bx, bz) => Math.hypot(ax - bx, az - bz);

// ---------------------------------------------------------------- footprints
// Shared coordinates other modules must agree on. The places module builds
// the buildings at these spots; this module only detects proximity to them.
export const SYSTEMS_FOOTPRINTS = {
  petrolStations: [
    { id: 'petrol-hwy', name: 'Highway Petrol', x: 1150, z: 480 },
    { id: 'petrol-city', name: 'City Petrol', x: 1715, z: 1435 },
  ],
  workshop: { id: 'workshop', name: 'Isle Workshop', x: 1975, z: 800 },
  policeCheckpoints: [
    { id: 'checkpoint-city', name: 'City Checkpoint', x: 1900, z: 2125 },
    { id: 'checkpoint-hwy', name: 'Highway Checkpoint', x: 800, z: 300 },
  ],
  prison: { id: 'prison', name: 'Isle Prison', x: 2400, z: 1500 },
  busTerminal: { id: 'bus-terminal', name: 'Bus Terminal', x: 1767, z: 2229 },
  airportPlane: { id: 'airport-plane', name: 'Parked plane', x: -750, z: 2470 },
  helipads: [
    { id: 'heli-1', x: 1666, z: 1958 },
    { id: 'heli-2', x: 1866, z: 1709 },
    { id: 'heli-3', x: 950, z: -2500 },
  ],
  constructionSites: [
    { id: 'site-1', x: 1577, z: 1890 },
    { id: 'site-2', x: 2167, z: 1438 },
  ],
};

// Tunables (all in one place so the lead can retune without reading the file).
export const SYSTEMS_TUNING = {
  fuelDrainPer20Min: 100, fuelNitroMult: 2, fuelRefuelSecs: 3, fuelEmptyRefuel: 25,
  damagePerCrashCap: 25, damageTopSpeedPerPoint: 0.003, damageGripPerPoint: 0.002,
  cameraSpeedLimit: 33, cameraFine: 50, checkpointFine: 100, bustedFine: 200,
  bustedDist: 8, bustedSecs: 3,
  // Phase B advanced pursuit (see qa-vi/police-chase/PHASEB.md)
  policeUnitsByHeat: [2, 2, 3, 4, 5, 6], // active chase units per heat 0..5 (0 = patrol pair)
  policeSpeedBonus: [0, 0, 0, 3, 5, 7],  // added to 32+4*heat chase cap from heat 3
  evadeSecsPerHeat: 6, evadeMinSecs: 12, spotDist: 120,
  roadblockMinHeat: 4, roadblockEveryMin: 35, roadblockEveryMax: 50, roadblockFirstSecs: 18,
  heliMinHeat: 4, heliAltitude: 62, heliCoverSecs: 3,
  escapeCoinPerHeat: 100, escapeCoinPerSec: 5, escapeCoinCap: 1500,
  escapeMinPeak: 2, escapeMinSecs: 30, escapeRewardCooldownSecs: 300,
  rainCycleSecs: 600, rainDurationSecs: 60, rainDrops: 800,
  businessEarnPerMin: 10, businessDailyCap: 500, businessUpgradeCost: 500,
  priceDrift: 0.05, rushEverySecs: 900, rushDurationSecs: 180, rushExtraCars: 3, repairSecs: 3,
};

const DIALOGUE = {
  shopkeeper: ['Fresh parts in today, friend. Drive safe out there.', 'Best coffee on the island is two streets over. You did not hear it from me.', 'Business is good when the roads are busy. Keep driving!'],
  vendor: ['Mangoes, cold drinks, everything fresh!', 'You look fast. My stall has been here longer than the highway.', 'A coin for luck? The road ahead is smooth today.'],
  worker: ['Mind the cones, driver. We open this lane again soon.', 'This stretch gets a new surface by next week.', 'Hard hats on, engines off near the crew, please.'],
  delivery: ['Three more drops and my shift is done.', 'The van is loaded. The island never sleeps, neither do we.', 'Careful at the junction ahead, the traffic is thick today.'],
  emergency: ['Stay calm, keep the road clear for us.', 'We are on standby. Drive steady and we will not need to meet.', 'If you see smoke, pull over and call it in.'],
  pedestrian: ['Lovely day for a walk!', 'The sea breeze is best on the coast road.', 'Watch the crossings, the cars here are quick.'],
};

// Small helper: a labelled beam marker (same visual language as horizon.js
// makeBeam: solid core + additive glow + base ring).
function makeBeamMesh(THREE_, color, h) {
  const g = new THREE_.Group();
  const core = new THREE_.Mesh(new THREE_.CylinderGeometry(0.26, 0.3, h, 8, 1, true),
    new THREE_.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, side: THREE_.DoubleSide, fog: false }));
  core.position.y = h / 2; g.add(core);
  const glow = new THREE_.Mesh(new THREE_.CylinderGeometry(0.55, 1.0, h, 10, 1, true),
    new THREE_.MeshBasicMaterial({ color, transparent: true, opacity: 0.3, blending: THREE_.AdditiveBlending, depthWrite: false, side: THREE_.DoubleSide, fog: false }));
  glow.position.y = h / 2; g.add(glow);
  const ring = new THREE_.Mesh(new THREE_.RingGeometry(1.5, 2.4, 48),
    new THREE_.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, side: THREE_.DoubleSide, depthWrite: false }));
  ring.rotation.x = -Math.PI / 2; ring.position.y = 0.1; g.add(ring);
  return g;
}

function boxMesh(THREE_, w, h, d, color, opts = {}) {
  const m = new THREE_.Mesh(new THREE_.BoxGeometry(w, h, d),
    new THREE_.MeshStandardMaterial({ color, roughness: opts.rough ?? 0.6, metalness: opts.metal ?? 0.2, emissive: opts.emissive ?? 0x000000, emissiveIntensity: opts.emissiveIntensity ?? 1 }));
  m.castShadow = !!opts.shadow;
  return m;
}

export class Systems {
  /**
   * @param {object} game { car, world, hud?, input?, traffic?, scene, THREE?,
   *   profile?, camera?, onNotice?(text) }
   * car: the player Car (pos, vf, speed, stats, input, carHit, wallHit, place()).
   * world: World (samples, roads, roadOf, nearestIndex, terrainHeight, zoneAt, traps).
   * profile: { money } — coins are read/written here when present.
   */
  constructor(game) {
    this.g = game;
    this.THREE = game.THREE || THREE;
    this.car = game.car;
    this.W = game.world;
    this.scene = game.scene;
    this.rng = mulberry32(20261210);
    this.t = 0;                 // elapsed driving time (s)
    this._slowT = 0;            // 0.25 s cadence accumulator
    this.notices = [];          // { text, t } — HUD hook drains these
    this._coinsInternal = 0;
    // created first: _initPolice/_initWeather build meshes into it
    this._group = new THREE.Group();
    if (this.scene) this.scene.add(this._group);
    // base stats captured on first update (damage scales from these, so it
    // never compounds frame over frame).
    this._baseMax = 0; this._baseGrip = 0; this._baseAccel = 0; this._repairDebt = 0;

    this._initFuel();
    this._initDamage();
    this._initPolice();
    this._initMissions();
    this._initWeather();
    this._initNPCs();
    this._initTrain();
    this._initAircraft();
    this._initBuses();
    this._initCustom();
    this._initSeasons();
    this._initWildlife();
    this._initRoadworks();
    this._initPrices();
    this._initMemory();
    this._initAccidents();
    this._initCongestion();
    this._initEmergency();
    this._initBusinesses();
    this._initEvents();
    this._buildStatics();
    this._restorePersisted();
  }

  // ------------------------------------------------------------ utilities
  toast(text) {
    this.notices.push({ text, t: this.t });
    if (this.notices.length > 8) this.notices.shift();
    const hud = this.g.hud;
    if (hud && typeof hud.toast === 'function') { try { hud.toast(text); } catch (e) { /* HUD not ready */ } }
    if (typeof this.g.onNotice === 'function') { try { this.g.onNotice(text); } catch (e) { /* ignore */ } }
  }
  popup(main, sub = '') {
    const hud = this.g.hud;
    if (hud && typeof hud.popup === 'function') { try { hud.popup(main, sub); } catch (e) { /* ignore */ } }
    // record in notices only: toast() here duplicated the popup on screen (L1)
    this.notices.push({ text: sub ? `${main} · ${sub}` : main, t: this.t });
    if (this.notices.length > 8) this.notices.shift();
  }
  /** Gate 2: present any milestones a counter change just claimed. */
  _presentMilestones() {
    const p = this.g.profile;
    if (!p) return;
    for (const m of checkMilestones(p)) this.popup('MILESTONE', `${m.label} · +${m.coins.toLocaleString()} coins`);
  }
  getCoins() { return this.g.profile && typeof this.g.profile.money === 'number' ? this.g.profile.money : this._coinsInternal; }
  /** Add/remove coins (wallet clamps at 0); returns the ACTUAL delta applied. */
  addCoins(n) {
    const before = this.getCoins();
    if (this.g.profile && typeof this.g.profile.money === 'number') this.g.profile.money = Math.max(0, Math.round(this.g.profile.money + n));
    else this._coinsInternal = Math.max(0, Math.round(this._coinsInternal + n));
    return this.getCoins() - before;
  }
  // ---- persistence (H7): mirror paid/earned systems state into
  // profile.horizon.systems, which horizon's saveState already persists.
  _persistStore() {
    const p = this.g.profile;
    const plain = (o) => !!o && typeof o === 'object' && !Array.isArray(o);
    if (!p || !plain(p.horizon)) return null;
    if (!plain(p.horizon.systems)) p.horizon.systems = {};
    return p.horizon.systems;
  }
  _restorePersisted() {
    const s = this._persistStore();
    if (!s) return;
    if (s.businesses && typeof s.businesses === 'object' && !Array.isArray(s.businesses)) for (const b of this.businesses) {
      const saved = s.businesses[b.id];
      if (saved && typeof saved === 'object') {
        b.owned = !!saved.owned; b.upgraded = !!saved.upgraded;
        const cap = SYSTEMS_TUNING.businessDailyCap * (b.upgraded ? 2 : 1);
        b.earnedToday = Number.isFinite(+saved.earnedToday) ? clamp(+saved.earnedToday, 0, cap) : 0;
      }
    }
    if (Number.isFinite(s.bizAcc)) this._bizAcc = clamp(s.bizAcc, 0, 9.999);
    // escape-reward cooldown survives recreate (A11): wall-clock stamp -> session t
    if (Number.isFinite(s.lastEscapeRewardAt)) {
      const ago = (Date.now() - s.lastEscapeRewardAt) / 1000;
      if (ago >= 0 && ago < SYSTEMS_TUNING.escapeRewardCooldownSecs) this._lastRewardT = this.t - ago;
    }
    if (Number.isFinite(s.fuel)) { this.fuel = clamp(s.fuel, 0, 100); this._fuelEmpty = this.fuel <= 0; }
    if (Number.isFinite(s.damage)) this.damage = clamp(s.damage, 0, 100);
    if (Number.isFinite(s.wanted)) this.wanted = clamp(Math.round(s.wanted), 0, 5);
    if (Number.isFinite(s.reputation)) this.reputation = clamp(s.reputation, 0, 100);
    const snow = { spring: 150, summer: 250, autumn: 180, winter: 100 };
    if (Object.hasOwn(snow, s.season)) { this.season = s.season; this.snowline = snow[s.season]; } // '__proto__' is not a season (W1-9)
  }
  _syncPersisted() {
    const s = this._persistStore();
    if (!s) return;
    s.businesses = {};
    for (const b of this.businesses) s.businesses[b.id] = { owned: b.owned, upgraded: b.upgraded, earnedToday: Math.round(b.earnedToday) };
    s.fuel = Math.round(this.fuel * 10) / 10;
    s.damage = Math.round(this.damage * 10) / 10;
    s.wanted = this.wanted; s.reputation = Math.round(this.reputation);
    s.season = this.season;
    s.bizAcc = Math.round((this._bizAcc || 0) * 1000) / 1000;
    if (this._lastRewardWall) s.lastEscapeRewardAt = this._lastRewardWall;
  }
  /** Teleport/respawn guard (H4/A1): vf drop is not a crash, and pursuit
   *  tracking does not survive a jump across the map. Wanted/peak are kept;
   *  heli tracking, roadblock, spotted/evading and busted progress reset so
   *  evading can start at the destination. Units keep chasing from afar. */
  onTeleport(far = true) {
    this._prevVf = 0; this._lastImpact = 0; this._lastImpactCar = 0; this._pendingImpact = 0;
    if (!far) return; // local reset/car-swap: pursuit tracking stands
    this._spotted = false; this._evadeT = 0; this._bustedT = 0; this._inCover = false;
    // the jump also ends the witness window, the hit-and-run investigation
    // of the old scene and the roadblock clock, or each re-spots/re-arms
    // at the destination on the next frame (W1-1)
    this._witnessT = -Infinity; this._hitRunT = 0; this._hitRunPos = null;
    this._rbTimer = SYSTEMS_TUNING.roadblockFirstSecs;
    if (this.wanted > 0) this._pursuitState = 'evading';
    if (this._roadblock) this._despawnRoadblock();
    const h = this._policeHeli;
    if (h) {
      h.tracking = false; h.coverT = 0;
      if (this.car && this.car.pos) { h.lastKnown.x = this.car.pos.x; h.lastKnown.z = this.car.pos.z; }
      // reposition near the destination if the jump left it far behind, so
      // it can reacquire instead of orbiting the old spot (A7) — but OUTSIDE
      // the 260 m reacquire radius (220,220 = 311 m), or _updatePoliceHeli
      // re-tracks on the very next frame and evading never starts (W1-1)
      if (this.car && dist2(h.x, h.z, this.car.pos.x, this.car.pos.z) > 400) {
        h.x = this.car.pos.x + 220; h.z = this.car.pos.z + 220;
        h.y = this._groundY(h.x, h.z) + SYSTEMS_TUNING.heliAltitude;
        h.group.position.set(h.x, h.y, h.z);
      }
    }
  }
  /** Dispose a removed mesh/group's GPU resources (M8/H6), respecting shared. */
  _disposeObject(obj) {
    if (!obj) return;
    if (obj.parent) obj.parent.remove(obj);
    obj.traverse((o) => {
      if (o.geometry && !o.geometry.userData.shared) o.geometry.dispose();
      if (!o.material) return;
      for (const m of [].concat(o.material)) {
        if (m.userData.shared) continue;
        for (const k of Object.keys(m)) if (m[k] && m[k].isTexture && !m[k].userData.shared) m[k].dispose();
        m.dispose();
      }
    });
  }
  _groundY(x, z) {
    try { return this.W.terrainHeight(x, z); } catch (e) { return 0; }
  }
  _roadSampleNear(x, z) {
    try { const n = this.W.nearestIndex({ x, z }, this.car ? this.car.trackIdx || 0 : 0); return this.W.samples[n]; } catch (e) { return null; }
  }
  /** Random road sample at least `minDist` from (x,z); seeded. */
  _randomRoadSample(x, z, minDist) {
    const S = this.W.samples;
    for (let tries = 0; tries < 40; tries++) {
      const s = S[Math.floor(this.rng() * S.length)];
      if (dist2(s.p.x, s.p.z, x, z) >= minDist) return s;
    }
    return S[Math.floor(this.rng() * S.length)];
  }
  /** Steer a kinematic vehicle (pos {x,z}, heading) toward a target point. */
  _steerToward(v, tx, tz, speed, dt, maxTurn = 2.2) {
    const want = Math.atan2(tx - v.x, tz - v.z);
    let d = want - v.heading;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    v.heading += clamp(d, -maxTurn * dt, maxTurn * dt);
    v.x += Math.sin(v.heading) * speed * dt;
    v.z += Math.cos(v.heading) * speed * dt;
    v.speed = speed;
  }

  // ------------------------------------------------------------ 1. FUEL
  _initFuel() {
    this.fuel = 100;
    this._refuelT = 0; this._refuelAt = null;
    this._fuelEmpty = false;
  }
  getFuel() { return Math.round(this.fuel * 10) / 10; }
  _updateFuel(dt) {
    const car = this.car;
    const speedFrac = car.stats && car.stats.maxSpeed ? clamp(Math.abs(car.vf) / car.stats.maxSpeed, 0, 1) : 0;
    const driving = Math.abs(car.vf) > 0.5 || (car.input && car.input.throttle > 0);
    if (driving && this.fuel > 0) {
      // ~100 units per 20 min (1200 s) of driving at full speed; slower
      // driving drains proportionally less; nitro doubles the drain.
      let rate = (SYSTEMS_TUNING.fuelDrainPer20Min / 1200) * (0.4 + 0.6 * speedFrac);
      if (car.nitroBoosting) rate *= SYSTEMS_TUNING.fuelNitroMult;
      this.fuel = Math.max(0, this.fuel - rate * dt);
      if (this.fuel <= 25 && this.fuel > 0 && this.g.profile && markSeen(this.g.profile, 'low-fuel')) {
        this.toast('Fuel low — stop at a petrol station to refuel');
      }
      if (this.fuel <= 0 && !this._fuelEmpty) { this._fuelEmpty = true; this.toast('OUT OF FUEL — press R to refuel to 25%'); }
    }
    if (this.fuel <= 0) {
      // coast to a stop: horizon gates throttle before Car.update (H5);
      // this zero + drag is the belt-and-braces for other callers.
      if (car.input) { car.input.throttle = 0; if (car.vf <= 0.3) car.input.brake = 0; } // no reverse-driving on empty (A3); brake still slows a forward roll
      car.vf *= Math.max(0, 1 - 0.9 * dt);
      if (Math.abs(car.vf) < 0.2) car.vf = 0;
    }
    // refuel: within 25 m of a station AND speed < 2 m/s for 2 s -> 100 over 3 s
    const speed = Math.abs(car.vf);
    let near = null;
    for (const st of SYSTEMS_FOOTPRINTS.petrolStations) {
      if (dist2(car.pos.x, car.pos.z, st.x, st.z) < 25) { near = st; break; }
    }
    if (near && speed < 2 && this.fuel < 100) {
      if (this._refuelAt !== near.id) { this._refuelAt = near.id; this._refuelT = 0; }
      this._refuelT += dt;
      if (this._refuelT >= 2 && this._refuelT - dt < 2) this.toast('REFUELLING...');
      if (this._refuelT >= 2) {
        this.fuel = Math.min(100, this.fuel + (100 / SYSTEMS_TUNING.fuelRefuelSecs) * dt);
        if (this.fuel > 0) this._fuelEmpty = false; // partial refuel re-arms the empty warning (L2)
        if (this.fuel >= 100) { this._refuelAt = null; this.toast('Tank full · 100% fuel'); }
      }
    } else { this._refuelAt = null; this._refuelT = 0; }
  }
  /** Called by the lead from Horizon.resetCar: R refuels an empty tank to 25%. */
  onReset() {
    if (this.fuel <= 0) { this.fuel = SYSTEMS_TUNING.fuelEmptyRefuel; this._fuelEmpty = false; this.toast('Refuelled to 25% — find a petrol station'); }
  }

  // ------------------------------------------------------------ 2. DAMAGE
  _initDamage() {
    this.damage = 0;
    this._prevVf = 0; this._crashCd = 0; this._lastImpact = 0; this._lastImpactCar = 0; this._pendingImpact = 0;
  }
  getDamage() { return Math.round(this.damage * 10) / 10; }
  getLastImpact() { return this._lastImpact; }
  _updateDamage(dt) {
    const car = this.car;
    this._crashCd -= dt;
    // crash trigger: (a) car.carHit from crash.js (set by traffic collisions,
    // still visible if systems.update runs before horizon zeroes it), (b) a
    // sudden vf drop > 8 m/s in one frame (wall / world hit), (c) wallHit.
    const drop = this._prevVf - car.vf;
    const wall = Math.max(car.wallHit || 0, car.wallHitPeak || 0); // peak spans both substeps (A13)
    let impact = 0;
    if (this._pendingImpact > 0) { impact = this._pendingImpact; this._pendingImpact = 0; } // roadblock hit (A8)
    else if (car.carHit > 0.5) impact = car.carHit;
    else if (drop > 8) impact = drop;
    else if (wall > 6) impact = wall;
    this._prevVf = car.vf;
    if (impact > 0 && this._crashCd <= 0) {
      this._crashCd = 0.5;
      this._lastImpact = impact;
      // source matters: only a carHit impact is a hit-and-run; a roadblock
      // ram or wall hit beside traffic must not charge one (W1-4). Keep the
      // carHit magnitude itself so a big wall hit + small car touch cannot
      // borrow the wall's severity for the wanted gate.
      this._lastImpactCar = car.carHit > 0.5 ? car.carHit : 0;
      const add = Math.min(SYSTEMS_TUNING.damagePerCrashCap, impact / 2);
      this.damage = Math.min(100, this.damage + add);
      this._onCrash(impact);
      if (this.damage >= 100) this.toast('Damage 100% — visit the workshop (1975, 800)');
    }
    // apply the penalty from the captured base stats (never compounds).
    // Tier model (feat-damage.js): 0-40 cosmetic linear wear, 40-75 steam
    // (-10% top speed, steering pull in feat-car-systems), 75-100 smoke /
    // misfire (-30% torque via accel, limp cap 45% top speed).
    if (this._baseMax > 0 && car.stats) {
      car.stats.maxSpeed = this._baseMax * damageTopSpeedFactor(this.damage);
      car.stats.grip = this._baseGrip * (1 - this.damage * SYSTEMS_TUNING.damageGripPerPoint);
      if (this._baseAccel > 0) car.stats.accel = this._baseAccel * damageTorqueFactor(this.damage);
    }
    // repair: within 25 m of the workshop AND speed < 2 m/s for 2 s -> 0 over 3 s
    const ws = SYSTEMS_FOOTPRINTS.workshop;
    if (dist2(car.pos.x, car.pos.z, ws.x, ws.z) < 25 && Math.abs(car.vf) < 2 && this.damage > 0) {
      this._repairT = (this._repairT || 0) + dt;
      if (this._repairT >= 2 && this._repairT - dt < 2) this.toast('REPAIRING...');
      if (this._repairT >= 2) {
        // Paid repair: cost = max(list price, 5000) * 0.04 * damage
        // fraction (feat-damage repairCost), charged incrementally for
        // the damage points actually repaired — never double-charged,
        // and repair pauses (with a toast) when the wallet is empty.
        const want = Math.min(this.damage, (100 / SYSTEMS_TUNING.repairSecs) * dt);
        const price = this.g.profile ? getCar(this.g.profile.selected).price : 0;
        const perPoint = repairCost(price, 1);
        const wallet = this.g.profile ? this.g.profile.money : Infinity;
        const affordable = perPoint > 0 ? Math.max(0, (wallet - this._repairDebt) / perPoint) : want;
        const repaired = Math.min(want, affordable);
        if (repaired <= 0) {
          if (!this._repairBrokeToast) { this._repairBrokeToast = true; this.toast('Repair paused — not enough coins'); }
        } else {
          this._repairBrokeToast = false;
          this.damage = Math.max(0, this.damage - repaired);
          if (this.g.profile) {
            this._repairDebt += repaired * perPoint;
            const charge = Math.floor(this._repairDebt);
            if (charge > 0) { this.g.profile.money -= charge; this._repairDebt -= charge; }
          }
          if (this.damage <= 0) {
            this.damage = 0; this._repairT = 0;
            if (this.g.profile && this._repairDebt > 0) { this.g.profile.money -= Math.ceil(this._repairDebt - 1e-6); this._repairDebt = 0; }
            if (this.g.profile) saveProfile(this.g.profile);
            this.toast('REPAIRED · damage 0%');
          }
        }
      }
    } else this._repairT = 0;
  }

  // ------------------------------------------------------------ 3. POLICE
  _initPolice() {
    this.wanted = 0;
    this.reputation = 0;
    this._bustedT = 0; this._witnessT = -Infinity; this._missionHoldT = 0;
    this._camCd = new Map(); this._cpCd = new Map();
    this._police = [];
    for (let i = 0; i < 2; i++) {
      const mesh = this._makePoliceMesh();
      mesh.position.set(1900 + i * 120, this._groundY(1900 + i * 120, 1700 + i * 80) + 0.12, 1700 + i * 80); // not at origin pre-update (L11)
      this._group.add(mesh);
      this._police.push({ mesh, x: 1900 + i * 120, z: 1700 + i * 80, heading: 0, speed: 0, target: null, flash: 0, lightA: null, lightB: null });
      // light bar refs are stored on the mesh
      this._police[i].lightA = mesh.userData.lightA; this._police[i].lightB = mesh.userData.lightB;
    }
    this._hitRunT = 0; // investigation: extra police presence near the area
    this._hitRunPos = null;
    for (const p of this._police) p.active = true;
    // Phase B pursuit state. Session-only by design (not persisted): only
    // `wanted` itself persists via profile.horizon.systems (Phase A H7).
    // peak/duration/evading/reward-cooldown reset with a new Systems.
    this._peakHeat = 0; this._pursuitStartT = null; this._lastRewardT = -Infinity;
    this._pursuitState = 'none'; // none | pursuit | evading
    this._evadeT = 0; this._spotted = false; this._spotT = 1; this._inCover = false;
    this._rbTimer = SYSTEMS_TUNING.roadblockFirstSecs; this._roadblock = null; this._rbHitCd = 0;
    this._policeHeli = null; // {group, rotor, cone, disc, blink, x,z,y, tracking, coverT, lastKnown}
    // Police asset kit (helicopter/barrier/cone GLBs in assets/police/):
    // loaded lazily on first need (wanted >= 3 pre-warm, or first heat-4
    // spawn), never on the menu path. Per-asset: a failed file leaves that
    // piece procedural for the session, never invisible.
    this._policeKit = { heli: null, barrier: null, cone: null };
    this._policeKitState = 'idle'; // idle | loading | done
  }
  getWanted() { return this.wanted; }
  getReputation() { return Math.round(this.reputation); }
  _makePoliceMesh() {
    const T = this.THREE;
    const g = new T.Group();
    const body = boxMesh(T, 1.9, 0.62, 4.4, 0x111318); body.position.y = 0.55; g.add(body);
    const cab = boxMesh(T, 1.7, 0.55, 2.2, 0xf2f2f2); cab.position.set(0, 1.1, -0.2); g.add(cab);
    const bar = boxMesh(T, 1.2, 0.16, 0.3, 0x222222); bar.position.set(0, 1.45, -0.2); g.add(bar);
    const la = new T.Mesh(new T.BoxGeometry(0.45, 0.18, 0.3), new T.MeshStandardMaterial({ color: 0xff2222, emissive: 0xff2222, emissiveIntensity: 2 }));
    la.position.set(-0.32, 1.45, -0.2); g.add(la);
    const lb = new T.Mesh(new T.BoxGeometry(0.45, 0.18, 0.3), new T.MeshStandardMaterial({ color: 0x2244ff, emissive: 0x2244ff, emissiveIntensity: 2 }));
    lb.position.set(0.32, 1.45, -0.2); g.add(lb);
    g.userData.lightA = la; g.userData.lightB = lb;
    return g;
  }
  _raiseWanted(n, why) {
    const atMax = this.wanted >= 5;
    if (!atMax) {
      this.wanted = Math.min(5, this.wanted + n);
      this.reputation = Math.min(100, this.reputation + 3 * n);
    }
    // a fresh offence is seen even at heat 5 (A4): pursuit (re)starts,
    // evading resets; only the increment/fine are skipped at max.
    if (this._pursuitStartT === null) this._pursuitStartT = this.t;
    this._peakHeat = Math.max(this._peakHeat, this.wanted);
    this._evadeT = 0; this._spotted = true; this._pursuitState = 'pursuit';
    this._witnessT = this.t; // witnessed: LOS tick must not undo it same frame (A5)
    this._recordMemory(why);
    if (this.wanted >= 3) this._ensurePoliceKit(); // pre-warm before heat 4
    // re-offence at heli heat with a heli lost far away: bring it back (A7)
    const h = this._policeHeli;
    if (h && this.wanted >= SYSTEMS_TUNING.heliMinHeat && dist2(h.x, h.z, this.car.pos.x, this.car.pos.z) > 400) {
      h.x = this.car.pos.x + 160; h.z = this.car.pos.z + 160;
      h.y = this._groundY(h.x, h.z) + SYSTEMS_TUNING.heliAltitude;
      h.group.position.set(h.x, h.y, h.z);
      h.lastKnown.x = this.car.pos.x; h.lastKnown.z = this.car.pos.z;
    }
    if (!atMax && this.wanted >= 1) this.toast(`WANTED ${'★'.repeat(this.wanted)}`); // match HUD filled-only (A31)
    if (this.wanted >= 1 && this.g.profile && markSeen(this.g.profile, 'first-heat')) {
      this.toast('Police heat: stay out of sight and the wanted level falls');
    }
  }
  _fine(amount, label) {
    const charged = -this.addCoins(-amount);
    this.toast(charged > 0 ? `${label} -${charged} coins` : `${label} · no coins to fine`);
    this._syncPersisted();
  }
  _nearestPoliceDist() {
    let best = Infinity;
    for (const p of this._police) {
      if (!p.active) continue;
      const py = p.y !== undefined ? p.y : (p.mesh ? p.mesh.position.y : this.car.pos.y);
      if (Math.abs(py - this.car.pos.y) >= 6) continue; // different level (A9/A16)
      best = Math.min(best, dist2(p.x, p.z, this.car.pos.x, this.car.pos.z));
    }
    return best;
  }
  /** Police mesh Y: road sample height when on/near a road (deck level),
   *  else terrain. Terrain alone sinks units under flyovers (A9). */
  _policeY(p) {
    try {
      const near = this.W.nearestGlobal ? this.W.nearestGlobal(p.x, p.z, 2) : { idx: -1 };
      if (near.idx >= 0) {
        const s = this.W.samples[near.idx];
        if (s && near.dist < s.hw + 3) return s.p.y;
      }
    } catch (e) { /* fall through */ }
    return this._groundY(p.x, p.z);
  }
  _activePoliceCount() { let n = 0; for (const p of this._police) if (p.active) n++; return n; }
  /** Road spawn point 250-400 m from the player, out of the view centre,
   *  not in water / a building / a tunnel / on a span. Seeded tries, then
   *  a deterministic ring fallback so escalation never silently fails. */
  _policeSpawnSpot() {
    const car = this.car, S = this.W.samples;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    const ok = (s, strict) => {
      const d = dist2(s.p.x, s.p.z, car.pos.x, car.pos.z);
      if (d < 250 || d > 400) return false;
      if (strict && ((s.p.x - car.pos.x) * fx + (s.p.z - car.pos.z) * fz) / d > 0.5) return false; // view centre
      const idx = s.road !== undefined ? this.W.roads[s.road].i0 + s.li : -1;
      if (this.W.tunnelSamples && this.W.tunnelSamples.has(idx)) return false;
      if (this.W.spanSamples && this.W.spanSamples.has(idx)) return false;
      if (inWater(s.p.x, s.p.z)) return false;
      if (this.W.buildings) for (const b of this.W.buildings) { const br = (b.r || 10) + 6; if (Math.abs(b.x - s.p.x) < br && Math.abs(b.z - s.p.z) < br && dist2(b.x, b.z, s.p.x, s.p.z) < br) return false; }
      return true;
    };
    for (let tries = 0; tries < 90; tries++) {
      const s = S[Math.floor(this.rng() * S.length)];
      if (ok(s, true)) return s;
    }
    for (let tries = 0; tries < 90; tries++) {
      const s = S[Math.floor(this.rng() * S.length)];
      if (ok(s, false)) return s;
    }
    // fallback (A9): ring points around the player, each validated by ok();
    // never the unchecked nearest sample (could be on/under the player).
    let best = null, bestD = -1;
    for (let k = 0; k < 16; k++) {
      const a = Math.atan2(-fx, -fz) + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 8);
      const bx = car.pos.x + Math.sin(a) * 320, bz = car.pos.z + Math.cos(a) * 320;
      const near = this.W.nearestGlobal ? this.W.nearestGlobal(bx, bz, 6) : { idx: -1 };
      if (near.idx < 0) continue;
      const s = S[near.idx];
      if (ok(s, false)) return s;
      const d = dist2(s.p.x, s.p.z, car.pos.x, car.pos.z);
      const idx = s.road !== undefined ? this.W.roads[s.road].i0 + s.li : -1;
      // the fallback candidate gets the same building test as ok() (W1-5):
      // skipping it could spawn the unit inside a building footprint
      let bad = (this.W.tunnelSamples && this.W.tunnelSamples.has(idx))
        || (this.W.spanSamples && this.W.spanSamples.has(idx)) || inWater(s.p.x, s.p.z);
      if (!bad && this.W.buildings) for (const b of this.W.buildings) { const br = (b.r || 10) + 6; if (Math.abs(b.x - s.p.x) < br && Math.abs(b.z - s.p.z) < br && dist2(b.x, b.z, s.p.x, s.p.z) < br) { bad = true; break; } }
      if (!bad && d >= 150 && d <= 520 && d > bestD) { best = s; bestD = d; }
    }
    // no valid spot: null, and the caller leaves the unit inactive and
    // retries — never spawn on the player's own sample (W1-5)
    return best;
  }
  /** Escalation: grow/shrink the active unit pool to the heat tier.
   *  Pool is capped at 6 meshes total (phone perf); extras despawn
   *  (hidden) the moment heat drops below their tier. */
  _syncPoliceUnits() {
    const want = SYSTEMS_TUNING.policeUnitsByHeat[clamp(this.wanted, 0, 5)];
    let active = this._activePoliceCount();
    // a failed spawn search retries at 1 Hz, not 180 seeded tries per frame
    while (active < want && this.t >= (this._policeSpawnRetryAt || 0)) {
      let p = this._police.find(q => !q.active);
      if (!p) {
        if (this._police.length >= 6) break;
        const mesh = this._makePoliceMesh();
        this._group.add(mesh);
        p = { mesh, x: 0, z: 0, heading: 0, speed: 0, target: null, flash: this.rng() * 2, lightA: mesh.userData.lightA, lightB: mesh.userData.lightB, active: false };
        this._police.push(p);
      }
      const s = this._policeSpawnSpot();
      if (!s) { this._policeSpawnRetryAt = this.t + 1; break; } // retry next second (W1-5)
      p.x = s.p.x; p.z = s.p.z; p.y = s.p.y; p.heading = s.heading; p.target = null; p.active = true;
      p.mesh.visible = true;
      p.mesh.position.set(p.x, s.p.y + 0.12, p.z);
      p.mesh.rotation.set(0, p.heading, 0);
      active++;
    }
    // despawn extras (highest index first, keep the patrol pair)
    for (let i = this._police.length - 1; i >= 2 && active > want; i--) {
      const p = this._police[i];
      if (p.active) { p.active = false; p.mesh.visible = false; active--; }
    }
  }
  /** Cover = inside a tunnel tube, or under a bridge/flyover deck
   *  (nearest road sample is a span sample well above the car). This is
   *  the helicopter line-of-sight test; buildings do not block the heli. */
  _playerInCover() {
    const car = this.car, W = this.W;
    const s = W.samples[car.trackIdx];
    if (s && W.tunnelSamples && W.tunnelSamples.has(car.trackIdx)
      && Math.abs(W.lateral ? W.lateral(car.pos, car.trackIdx) : 0) < s.hw + 3) return true;
    if (W.spanSamples && W.nearestGlobal) {
      const near = W.nearestGlobal(car.pos.x, car.pos.z, 2);
      if (near.idx >= 0 && W.spanSamples.has(near.idx)) {
        const ds = W.samples[near.idx];
        if (near.dist < ds.hw + 2 && car.pos.y < ds.p.y - 4) return true;
      }
    }
    return false;
  }
  /** Spotted = any active unit within spotDist with line of sight (not in
   *  cover, no building blocking the segment), or the heli tracking.
   *  Recomputed on a 0.2 s cadence, never per frame. */
  _computeSpotted() {
    if (this.t - this._witnessT < 3) return true; // fresh offence witnessed (A5)
    if (this._policeHeli && this._policeHeli.tracking
      && dist2(this._policeHeli.x, this._policeHeli.z, this.car.pos.x, this.car.pos.z) < 400) return true;
    const car = this.car, buildings = this.W.buildings || [];
    for (const p of this._police) {
      if (!p.active) continue;
      const py = p.y !== undefined ? p.y : car.pos.y;
      if (Math.abs(py - car.pos.y) >= 6) continue; // different level (A16)
      const d = dist2(p.x, p.z, car.pos.x, car.pos.z);
      if (d < 25) return true; // point-blank: cover does not hide you (A6)
      if (this._inCover) continue; // cover blocks far ground LOS + heli
      if (d >= SYSTEMS_TUNING.spotDist) continue;
      let blocked = false;
      if (d > 25) {
        // cheap segment-vs-building-circle test at 3 interior points
        for (let k = 1; k <= 3 && !blocked; k++) {
          const mx = p.x + (car.pos.x - p.x) * (k / 4), mz = p.z + (car.pos.z - p.z) * (k / 4);
          for (const b of buildings) {
            if (Math.abs(b.x - mx) > 26 || Math.abs(b.z - mz) > 26) continue;
            if (dist2(b.x, b.z, mx, mz) < (b.r || 8)) { blocked = true; break; }
          }
        }
      }
      if (!blocked) return true;
    }
    return false;
  }
  _clearPursuit() {
    this._peakHeat = 0; this._pursuitStartT = null; this._evadeT = 0;
    this._spotted = false; this._pursuitState = 'none';
    this._hitRunT = 0; this._hitRunPos = null; this._inCover = false;
    this._rbHitCd = 0; this._bustedT = 0; this._witnessT = -Infinity;
    this._rbTimer = SYSTEMS_TUNING.roadblockFirstSecs;
    if (this._roadblock) this._despawnRoadblock();
    if (this._policeHeli) this._despawnPoliceHeli();
    this._syncPoliceUnits();
  }
  /** Heat reached 0 by evading: pay the escape reward (anti-farm gated). */
  _onEscaped() {
    const peak = this._peakHeat;
    const secs = this._pursuitStartT === null ? 0 : Math.max(0, this.t - this._pursuitStartT);
    let paid = 0;
    if (peak >= SYSTEMS_TUNING.escapeMinPeak && secs >= SYSTEMS_TUNING.escapeMinSecs) {
      // duration component capped at 120 s: lingering spotted does not farm (A11)
      paid = Math.min(SYSTEMS_TUNING.escapeCoinCap,
        SYSTEMS_TUNING.escapeCoinPerHeat * peak + SYSTEMS_TUNING.escapeCoinPerSec * Math.floor(Math.min(secs, 120)));
      if (this.t - this._lastRewardT < SYSTEMS_TUNING.escapeRewardCooldownSecs) paid = Math.round(paid * 0.25);
      paid = this.addCoins(paid);
      this._lastRewardT = this.t; this._lastRewardWall = Date.now();
    }
    this.toast(paid > 0 ? `Escaped! +${paid} coins` : 'Escaped!');
    // Lifetime escapes count genuine pursuits (peak heat 2+, the reward gate).
    if (peak >= SYSTEMS_TUNING.escapeMinPeak && this.g.profile) {
      bumpRecord(this.g.profile, 'escapes');
      saveProfile(this.g.profile);
      this._presentMilestones();
    }
    this._clearPursuit();
    this._syncPersisted();
  }
  // ---- police asset kit (GLB helicopter / barrier / cone) ----
  // Original low-poly models for Punjabi Studio (assets/police/, meshopt
  // GLB like the rest of the pipeline). Streamed on first need only, so
  // they never enter the menu wire budget; the service worker runtime-
  // caches assets/ after first fetch. Any load failure keeps the
  // procedural mesh for that piece.
  _ensurePoliceKit() {
    if (this._policeKitState !== 'idle') return;
    this._policeKitState = 'loading';
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
    const files = { heli: 'police_helicopter.glb', barrier: 'roadblock_barrier.glb', cone: 'traffic_cone.glb' };
    let pending = 3;
    for (const key of Object.keys(files)) {
      loader.loadAsync(`./assets/police/${files[key]}`)
        .then((gltf) => {
          if (this._disposed) return;
          markShared(gltf.scene); // clones share geo/mat; dispose skips them
          this._policeKit[key] = gltf.scene;
          if (key === 'heli') this._swapHeliModel();
        })
        .catch((e) => { console.warn(`[police-kit] ${files[key]} failed to load, procedural fallback stays:`, e); })
        .finally(() => { if (--pending === 0) this._policeKitState = 'done'; });
    }
  }
  _kitClone(key) {
    const tpl = this._policeKit[key];
    return tpl ? tpl.clone(true) : null;
  }
  // ---- roadblocks (heat >= 4, max 1 active) ----
  _despawnRoadblock() {
    if (!this._roadblock) return;
    this._disposeObject(this._roadblock.group);
    this._roadblock = null;
  }
  /** Try to place a roadblock 220-320 m ahead on the player's road.
   *  Rejects spans/tunnels, junctions within 40 m, steep grades and
   *  spots near the active mission target. Returns true if placed. */
  _trySpawnRoadblock() {
    const car = this.car, W = this.W;
    const s0 = W.samples[car.trackIdx];
    if (!s0) return false;
    const road = W.roads[s0.road];
    // travel direction along the road (heading vs tangent; vf sign breaks ties)
    const dot = Math.sin(car.heading) * s0.t.x + Math.cos(car.heading) * s0.t.z;
    const dir = (dot >= 0 ? 1 : -1) * (car.vf < -1 ? -1 : 1);
    const mission = this.activeMission;
    const mTarget = mission ? (mission.type === 'taxi' && !mission.pickedUp ? mission.start : mission.end) : null;
    for (let ahead = 320; ahead >= 220; ahead -= 20) {
      const idx = W.roadWrap(road, car.trackIdx + dir * Math.round(ahead / W.spacing));
      if (idx < 0) continue;
      const s = W.samples[idx];
      if (W.tunnelSamples && W.tunnelSamples.has(idx)) continue;
      if (W.spanSamples && W.spanSamples.has(idx)) continue;
      if (Math.abs(s.slope || 0) > 0.12) continue; // steep grade
      if (inWater(s.p.x, s.p.z)) continue;
      let junctionNear = false;
      const js = (W.roadJunctions && W.roadJunctions[s.road]) || [];
      for (const j of js) {
        let dl = Math.abs(j.li - s.li);
        if (road.closed) dl = Math.min(dl, road.n - dl); // seam-aware (A18)
        if (dl * W.spacing < 40) { junctionNear = true; break; }
      }
      if (junctionNear) continue;
      if (mTarget && dist2(mTarget.x, mTarget.z, s.p.x, s.p.z) < 80) continue;
      if (dist2(car.pos.x, car.pos.z, s.p.x, s.p.z) < 180) continue; // curve folded back
      this._buildRoadblock(s, dir);
      return true;
    }
    return false;
  }
  _buildRoadblock(s, dir) {
    this._ensurePoliceKit();
    const T = this.THREE;
    const group = new T.Group();
    const gapSide = this.rng() < 0.5 ? -1 : 1; // ram-able gap left at this side
    const hw = s.hw;
    const gapW = 4.6; // metres of open road at the gap side
    const coverFrom = gapSide < 0 ? -hw + gapW : -hw;
    const coverTo = gapSide < 0 ? hw : hw - gapW;
    const nCars = hw >= 7 ? 3 : 2;
    const colliders = [];
    const flashers = [];
    for (let i = 0; i < nCars; i++) {
      const lat = coverFrom + ((coverTo - coverFrom) * (i + 0.5)) / nCars;
      const mesh = this._makePoliceMesh();
      const x = s.p.x + s.n.x * lat, z = s.p.z + s.n.z * lat;
      mesh.position.set(x, s.p.y + 0.12, z);
      mesh.rotation.y = s.heading + (i % 2 ? 1.15 : -1.15); // angled across the lanes
      group.add(mesh);
      colliders.push({ x, z, r: 2.3 });
      flashers.push(mesh.userData.lightA, mesh.userData.lightB);
    }
    // barrier blocks + cones along the covered stretch
    const nBar = 4;
    for (let i = 0; i < nBar; i++) {
      const lat = coverFrom + ((coverTo - coverFrom) * i) / (nBar - 1);
      const x = s.p.x + s.n.x * lat + s.t.x * dir * 3.4;
      const z = s.p.z + s.n.z * lat + s.t.z * dir * 3.4;
      const kitBar = this._kitClone('barrier');
      let bar, lampY;
      if (kitBar) {
        // GLB: 2.44 m wide, 1.045 m tall, ground-centre pivot, width on X.
        bar = kitBar;
        bar.position.set(x, s.p.y + 0.02, z);
        lampY = s.p.y + 1.16;
      } else {
        bar = boxMesh(T, 2.2, 0.85, 0.5, i % 2 ? 0xf2f2f2 : 0xd94f4f);
        bar.position.set(x, s.p.y + 0.45, z);
        lampY = s.p.y + 1.0;
      }
      bar.rotation.y = s.heading + Math.PI / 2;
      group.add(bar);
      colliders.push({ x, z, r: 1.5 });
      const lamp = new T.Mesh(new T.BoxGeometry(0.34, 0.2, 0.34),
        new T.MeshStandardMaterial({ color: 0xffaa22, emissive: 0xffaa22, emissiveIntensity: 2 }));
      lamp.position.set(x, lampY, z);
      group.add(lamp);
      flashers.push(lamp);
    }
    for (let i = 0; i < 6; i++) {
      const lat = -hw + ((hw * 2) * i) / 5;
      const x = s.p.x + s.n.x * lat - s.t.x * dir * 6;
      const z = s.p.z + s.n.z * lat - s.t.z * dir * 6;
      const kitCone = this._kitClone('cone');
      let cone;
      if (kitCone) {
        // GLB: 0.72 m tall, ground-centre pivot; 1.18x matches the old
        // procedural cone's 0.85 m height/footprint.
        cone = kitCone;
        cone.scale.setScalar(1.18);
        cone.position.set(x, s.p.y, z);
      } else {
        cone = new T.Mesh(new T.ConeGeometry(0.32, 0.85, 10),
          new T.MeshStandardMaterial({ color: 0xff7722, roughness: 0.7 }));
        cone.position.set(x, s.p.y + 0.43, z);
      }
      group.add(cone); // cones are visual only: drive straight through them
    }
    this._group.add(group);
    this._roadblock = {
      group, x: s.p.x, z: s.p.z, y: s.p.y, dir, tx: s.t.x, tz: s.t.z,
      gapSide, gapLat: gapSide * (hw - gapW / 2), colliders, flashers, flash: 0, age: 0,
    };
    this.toast('Roadblock ahead!');
  }
  _updateRoadblock(dt, onRoadHere) {
    const car = this.car;
    if (this._rbHitCd > 0) this._rbHitCd -= dt;
    if (this.wanted < SYSTEMS_TUNING.roadblockMinHeat) {
      if (this._roadblock) this._despawnRoadblock();
      this._rbTimer = SYSTEMS_TUNING.roadblockFirstSecs;
      return;
    }
    if (this._roadblock) {
      const rb = this._roadblock;
      rb.age = (rb.age || 0) + dt;
      rb.flash += dt;
      const on = Math.floor(rb.flash * 4) % 2 === 0;
      for (let i = 0; i < rb.flashers.length; i++) {
        const f = rb.flashers[i];
        if (f) f.material.emissiveIntensity = (i % 2 === 0) === on ? 3 : 0.3;
      }
      // physical-ish collision: push the player out, scrub speed once per
      // hit (the vf drop feeds the existing damage path, like a wall hit)
      // push-out stays active during the hit cooldown (no ghosting, A8);
      // only the speed scrub / damage trigger is once per hit. Damage goes
      // through _pendingImpact: wallHit set here would be wiped by the next
      // car substep before _updateDamage reads it.
      if (Math.abs(car.pos.y - rb.y) < 6) for (const c of rb.colliders) {
        const dx = car.pos.x - c.x, dz = car.pos.z - c.z;
        const d = Math.hypot(dx, dz), minD = c.r + 1.1;
        if (d < minD && d > 0.01) {
          car.pos.x = c.x + (dx / d) * minD;
          car.pos.z = c.z + (dz / d) * minD;
          if (this._rbHitCd <= 0 && Math.abs(car.vf) > 4) {
            this._pendingImpact = Math.max(this._pendingImpact, Math.abs(car.vf) * 0.5);
            car.wallHit = Math.max(car.wallHit || 0, Math.abs(car.vf) * 0.5);
            car.wallHitPeak = Math.max(car.wallHitPeak || 0, car.wallHit);
            car.vf *= 0.45;
            this._rbHitCd = 0.8;
          }
          break;
        }
      }
      const beyond = (car.pos.x - rb.x) * rb.tx * rb.dir + (car.pos.z - rb.z) * rb.tz * rb.dir;
      const mission = this.activeMission;
      const mT = mission ? (mission.type === 'taxi' && !mission.pickedUp ? mission.start : mission.end) : null;
      if (beyond > 120 || dist2(car.pos.x, car.pos.z, rb.x, rb.z) > 520 || rb.age > 90
        || (mT && dist2(mT.x, mT.z, rb.x, rb.z) < 80)) { // stale/mission recheck (A18)
        this._despawnRoadblock();
        this._rbTimer = SYSTEMS_TUNING.roadblockEveryMin
          + this.rng() * (SYSTEMS_TUNING.roadblockEveryMax - SYSTEMS_TUNING.roadblockEveryMin);
      }
      return;
    }
    // spawn cadence: only while pursued and on a road
    if (this._pursuitState === 'pursuit' && onRoadHere) {
      this._rbTimer -= dt;
      if (this._rbTimer <= 0) {
        if (this._trySpawnRoadblock()) {
          this._rbTimer = SYSTEMS_TUNING.roadblockEveryMin
            + this.rng() * (SYSTEMS_TUNING.roadblockEveryMax - SYSTEMS_TUNING.roadblockEveryMin);
        } else this._rbTimer = 5; // no valid spot: retry soon
      }
    }
  }
  // ---- police helicopter (heat >= 4) ----
  _despawnPoliceHeli() {
    if (!this._policeHeli) return;
    this._disposeObject(this._policeHeli.group);
    this._disposeObject(this._policeHeli.cone);
    this._disposeObject(this._policeHeli.disc);
    this._policeHeli = null;
  }
  // Kit helicopter model, or null while loading / after a load failure.
  // GLB: body-centre pivot, nose +Z (same facing as the procedural build),
  // 12.65 m long, 9.94 m rotor. 0.75x matches the procedural footprint
  // (7 m rotor, ~7 m body+tail) at gameplay distance: 9.5 m long,
  // 7.5 m rotor, 3.1 m tall. The spotlight cone/disc stay world-space as
  // before; the model's emissive spotlight_lens sits under the nose.
  _makeKitHeli() {
    const model = this._kitClone('heli');
    if (!model) return null;
    model.scale.setScalar(0.75);
    return model;
  }
  // GLB arrived after the heli already spawned procedural: swap in place.
  _swapHeliModel() {
    const h = this._policeHeli;
    if (!h || h.isKit) return;
    const model = this._makeKitHeli();
    if (!model) return;
    this._disposeObject(h.model);
    h.group.add(model);
    h.model = model; h.isKit = true;
    h.rotorMain = model.getObjectByName('rotor_main');
    h.rotorTail = model.getObjectByName('rotor_tail');
  }
  _ensurePoliceHeli() {
    if (this._policeHeli) return;
    this._ensurePoliceKit();
    const T = this.THREE, car = this.car;
    const group = new T.Group();
    let model = this._makeKitHeli();
    const isKit = !!model;
    if (!model) {
      model = this._makeHeli(); // procedural fallback while kit loads / on failure
      model.traverse((o) => { if (o.material && o.material.color && o.material.color.getHex() === 0xd94f4f) o.material.color.setHex(0x1c2a4a); });
    }
    group.add(model);
    const blink = new T.Mesh(new T.SphereGeometry(0.22, 8, 8),
      new T.MeshStandardMaterial({ color: 0xff2222, emissive: 0xff2222, emissiveIntensity: 3 }));
    blink.position.set(0, 0.35, -5.1);
    group.add(blink);
    const coneH = SYSTEMS_TUNING.heliAltitude + 8;
    const cone = new T.Mesh(new T.ConeGeometry(15, coneH, 20, 1, true),
      new T.MeshBasicMaterial({ color: 0xfff2b0, transparent: true, opacity: 0.22, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, fog: false }));
    const disc = new T.Mesh(new T.CircleGeometry(13, 24),
      new T.MeshBasicMaterial({ color: 0xfff2b0, transparent: true, opacity: 0.30, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide, fog: false }));
    disc.rotation.x = -Math.PI / 2;
    const gy = this._groundY(car.pos.x, car.pos.z);
    group.position.set(car.pos.x + 160, gy + SYSTEMS_TUNING.heliAltitude, car.pos.z + 160);
    this._group.add(group); this._group.add(cone); this._group.add(disc);
    this._policeHeli = {
      group, model, isKit, cone, disc, blink,
      rotorMain: model.getObjectByName(isKit ? 'rotor_main' : 'rotor'),
      rotorTail: isKit ? model.getObjectByName('rotor_tail') : null,
      x: group.position.x, z: group.position.z, y: group.position.y,
      tracking: false, coverT: 0, _v1: new T.Vector3(), _v2: new T.Vector3(0, -1, 0), lastKnown: { x: car.pos.x, z: car.pos.z }, angle: this.rng() * 6.28,
    };
    this.toast('Police helicopter overhead!');
  }
  _updatePoliceHeli(dt) {
    if (this.wanted < SYSTEMS_TUNING.heliMinHeat) {
      if (this._policeHeli) this._despawnPoliceHeli();
      return;
    }
    this._ensurePoliceHeli();
    const h = this._policeHeli, car = this.car;
    // tracking: cover for > heliCoverSecs loses the player
    if (this._inCover) {
      if (h.tracking && h.coverT === 0) { h.lastKnown.x = car.pos.x; h.lastKnown.z = car.pos.z; } // frozen at entry (A7)
      h.coverT += dt;
      if (h.coverT > SYSTEMS_TUNING.heliCoverSecs && h.tracking) {
        h.tracking = false;
        this.toast('Helicopter lost you — stay hidden!');
      }
    } else {
      h.coverT = 0;
      if (!h.tracking && dist2(h.x, h.z, car.pos.x, car.pos.z) < 260) h.tracking = true;
    }
    if (h.tracking && !this._inCover) { h.lastKnown.x = car.pos.x; h.lastKnown.z = car.pos.z; }
    // flight: offset orbit around the player (tracking) or last known point
    h.angle += dt * 0.25;
    const cx = h.tracking ? car.pos.x : h.lastKnown.x;
    const cz = h.tracking ? car.pos.z : h.lastKnown.z;
    const orbitR = h.tracking ? 30 : 48;
    const tx = cx + Math.cos(h.angle) * orbitR;
    const tz = cz + Math.sin(h.angle) * orbitR;
    const ty = this._groundY(cx, cz) + SYSTEMS_TUNING.heliAltitude;
    const dx = tx - h.x, dz = tz - h.z, dy = ty - h.y;
    const d = Math.hypot(dx, dz);
    const maxStep = 58 * dt; // faster than any chase unit: it keeps up
    if (d > 0.01) { const k = Math.min(1, maxStep / d); h.x += dx * k; h.z += dz * k; }
    h.y += clamp(dy, -18 * dt, 18 * dt);
    h.group.position.set(h.x, h.y, h.z);
    h.group.rotation.y = Math.atan2(cx - h.x, cz - h.z);
    if (h.rotorMain) h.rotorMain.rotation.y += dt * 26;
    if (h.rotorTail) h.rotorTail.rotation.x += dt * 52;
    h.blink.material.emissiveIntensity = Math.floor(this.t * 2) % 2 === 0 ? 3.5 : 0.2;
    // spotlight: cone from heli to the tracked point + ground disc
    const showSpot = h.tracking;
    h.cone.visible = showSpot; h.disc.visible = showSpot;
    if (showSpot) {
      const gy = this._groundY(car.pos.x, car.pos.z);
      const mx = (h.x + car.pos.x) / 2, mz = (h.z + car.pos.z) / 2, my = (h.y + gy) / 2;
      h.cone.position.set(mx, my, mz);
      const dirV = h._v1.set(car.pos.x - h.x, gy - h.y, car.pos.z - h.z).normalize();
      h.cone.quaternion.setFromUnitVectors(h._v2, dirV);
      h.disc.position.set(car.pos.x, gy + 0.25, car.pos.z);
    }
  }
  _updatePolice(dt) {
    const car = this.car;
    const speedLimit = SYSTEMS_TUNING.cameraSpeedLimit;
    // speed cameras: W.traps from world.js (the gantry cameras in horizon.js)
    const traps = this.W.traps || [];
    // on-road check (M3): the car's road sample must be the trap's own stretch,
    // so a parallel street / offroad pass within the radius is not fined.
    const carSample = this.W.samples[car.trackIdx];
    const onRoadHere = carSample && Math.abs(this.W.lateral ? this.W.lateral(car.pos, car.trackIdx) : 0) < carSample.hw + 3;
    for (const tr of traps) {
      let dIdx = Math.abs(car.trackIdx - tr.idx);
      const trapRoad = carSample && this.W.roads[carSample.road];
      if (trapRoad && trapRoad.closed && this.W.samples[tr.idx] && this.W.samples[tr.idx].road === carSample.road) {
        dIdx = Math.min(dIdx, trapRoad.n - dIdx); // seam-aware (A19)
      }
      const sameStretch = carSample && this.W.samples[tr.idx] && this.W.samples[tr.idx].road === carSample.road
        && dIdx <= 8; // 8 samples = 16 m along the trap road
      if (onRoadHere && sameStretch && dist2(car.pos.x, car.pos.z, tr.x, tr.z) < 15 && car.vf > speedLimit) { // forward only (A19)
        const last = this._camCd.get(tr.idx) || -99;
        if (this.t - last > 5) {
          this._camCd.set(tr.idx, this.t);
          const wasMax = this.wanted >= 5;
          this._raiseWanted(1, 'camera');
          if (!wasMax) this._fine(SYSTEMS_TUNING.cameraFine, 'SPEEDING FINE'); // no repeat fines at max wanted (M3)
        }
      }
    }
    // police checkpoints: running through at > 10 m/s without slowing
    for (const cp of SYSTEMS_FOOTPRINTS.policeCheckpoints) {
      const sampleNearCp = carSample && dist2(carSample.p.x, carSample.p.z, cp.x, cp.z) < 20;
      if (onRoadHere && sampleNearCp && dist2(car.pos.x, car.pos.z, cp.x, cp.z) < 12 && car.vf > 10) {
        const last = this._cpCd.get(cp.id) || -99;
        if (this.t - last > 8) {
          this._cpCd.set(cp.id, this.t);
          const wasMax = this.wanted >= 5;
          this._raiseWanted(1, 'checkpoint');
          if (!wasMax) this._fine(SYSTEMS_TUNING.checkpointFine, 'CHECKPOINT FINE');
        }
      }
    }
    // hitting a traffic car: only a carHit-sourced impact counts (W1-4 —
    // a roadblock/wall impact beside traffic is not a hit-and-run), and
    // the centre-distance gate scales with the traffic car's footprint:
    // nose-to-tail with a bus (hl 5.5) centres sit ~8 m apart, outside a
    // fixed 6 m gate (W1-3). Same level only, like the collision itself.
    // Consume the impact here so one crash raises wanted at most once.
    const li = this._lastImpactCar; this._lastImpact = 0; this._lastImpactCar = 0;
    if (li > 1.5 && this._crashCd > 0.4) {
      const tr = this.g.traffic;
      if (tr && tr.cars) {
        for (const tc of tr.cars) {
          if (Math.abs(tc.pos.y - car.pos.y) < 3
            && dist2(tc.pos.x, tc.pos.z, car.pos.x, car.pos.z) < 3.5 + (tc.crash ? tc.crash.hl : 2.3)) {
            this._raiseWanted(1, 'hit-traffic');
            this._hitRunT = 60; this._hitRunPos = { x: car.pos.x, z: car.pos.z };
            this.toast('HIT AND RUN — police converging on the area');
            break;
          }
        }
      }
    }
    // ---- Phase B pursuit state machine (replaces the Phase A clean/LOS
    // decay: heat now only falls by EVADING — unseen for heat*6 s per tier).
    if (this.wanted > 0) {
      if (this._pursuitStartT === null) this._pursuitStartT = this.t; // restored heat
      this._peakHeat = Math.max(this._peakHeat, this.wanted);
    }
    this._syncPoliceUnits();
    this._spotT += dt;
    if (this._spotT >= 0.2) { // LOS/cover checks on a cadence, not per frame
      this._spotT = 0;
      this._inCover = this._playerInCover();
    }
    this._updatePoliceHeli(dt);
    if (this._spotT === 0) this._spotted = this.wanted > 0 && this._computeSpotted();
    if (this.wanted > 0) {
      if (this._spotted) {
        this._pursuitState = 'pursuit';
        this._evadeT = 0;
      } else {
        this._pursuitState = 'evading';
        this._evadeT += dt;
        const need = Math.max(SYSTEMS_TUNING.evadeMinSecs, this.wanted * SYSTEMS_TUNING.evadeSecsPerHeat);
        if (this._evadeT >= need) {
          this._evadeT = 0;
          this.wanted = Math.max(0, this.wanted - 1);
          this.reputation = Math.max(0, this.reputation - 1);
          this._syncPoliceUnits();
          if (this.wanted <= 0) this._onEscaped();
          else {
            if (this.wanted < SYSTEMS_TUNING.heliMinHeat && this._policeHeli) this._despawnPoliceHeli(); // same frame (A31)
            if (this.wanted < SYSTEMS_TUNING.roadblockMinHeat && this._roadblock) this._despawnRoadblock();
            this.toast(`Heat down to ${this.wanted} — stay hidden`); this._syncPersisted();
          }
        }
      }
    } else if (this._pursuitState !== 'none') this._clearPursuit();
    this._updateRoadblock(dt, !!onRoadHere);
    if (this._hitRunT > 0) this._hitRunT -= dt;
    // police cars: patrol when wanted 0, chase when wanted >= 1
    const topSpeed = car.stats ? car.stats.maxSpeed : 60;
    const heliTracking = !!(this._policeHeli && this._policeHeli.tracking);
    for (let i = 0; i < this._police.length; i++) {
      const p = this._police[i];
      if (!p.active) continue;
      p.flash += dt;
      const on = Math.floor(p.flash * 4) % 2 === 0;
      if (p.lightA) p.lightA.material.emissiveIntensity = this.wanted > 0 && on ? 3 : 0.4;
      if (p.lightB) p.lightB.material.emissiveIntensity = this.wanted > 0 && !on ? 3 : 0.4;
      if (this._hitRunT > 0 && i === 1 && this._hitRunPos && this.wanted <= 1) {
        // hit-and-run investigation: car 1 converges on the scene while the
        // other unit chases (A10); cleared on escape/busted, never stale
        this._steerToward(p, this._hitRunPos.x, this._hitRunPos.z, 26, dt);
      } else if (this.wanted >= 1) {
        const pd = dist2(p.x, p.z, car.pos.x, car.pos.z);
        let cap = 32 + this.wanted * 4 + SYSTEMS_TUNING.policeSpeedBonus[this.wanted];
        if (heliTracking) cap += pd > 350 ? 12 : 3; // heli feeds position: units converge, never lose you
        const chaseSpeed = Math.min(topSpeed, cap, Math.max(6, pd * 1.2));
        // heat >= 4: interception — aim at the predicted player position
        // (lead varies per unit so they do not all stack on one point);
        // heat 5 adds a flank offset for the outer units.
        let tx = car.pos.x, tz = car.pos.z;
        if (this.wanted >= 4 && car.vel) {
          const lead = Math.min(2.5, (pd / Math.max(10, chaseSpeed)) * (0.45 + 0.12 * i));
          tx += car.vel.x * lead; tz += car.vel.z * lead;
          if (this.wanted >= 5 && i >= 4) {
            const side = i % 2 ? 1 : -1;
            tx += Math.cos(car.heading) * side * 9;
            tz += -Math.sin(car.heading) * side * 9;
          }
        }
        const maxTurn = this.wanted >= 5 ? 2.9 : this.wanted >= 4 ? 2.6 : 2.2;
        this._steerToward(p, tx, tz, chaseSpeed, dt, maxTurn);
        // light separation so units do not overlap each other
        for (let j = 0; j < this._police.length; j++) {
          if (j === i) continue;
          const q = this._police[j];
          if (!q.active) continue;
          const dx = p.x - q.x, dz = p.z - q.z, d = Math.hypot(dx, dz);
          if (d > 0.01 && d < 5) { p.x += (dx / d) * (5 - d) * 0.5; p.z += (dz / d) * (5 - d) * 0.5; }
        }
      } else {
        // patrol: pick a road sample far from the player, drive to it, repeat
        if (!p.target || dist2(p.x, p.z, p.target.x, p.target.z) < 20) {
          const s = this._randomRoadSample(car.pos.x, car.pos.z, 200);
          p.target = { x: s.p.x, z: s.p.z };
        }
        this._steerToward(p, p.target.x, p.target.z, 20, dt);
      }
      p.y = this._policeY(p);
      p.mesh.position.set(p.x, p.y + 0.12, p.z);
      p.mesh.rotation.set(0, p.heading, 0);
    }
    // BUSTED: wanted 5 AND a police car within 8 m for 3 s
    if (this.wanted >= 5) {
      if (this._nearestPoliceDist() < SYSTEMS_TUNING.bustedDist) {
        this._bustedT += dt;
        if (this._bustedT >= SYSTEMS_TUNING.bustedSecs) this._busted();
      } else this._bustedT = 0;
    } else this._bustedT = 0;
  }
  _busted() {
    this._bustedT = 0;
    this.wanted = 0;
    this._hitRunT = 0; this._hitRunPos = null;
    if (this.activeMission) this._missionHoldT = 30; // mission timer held after busted (A20)
    const charged = -this.addCoins(-SYSTEMS_TUNING.bustedFine);
    const pr = SYSTEMS_FOOTPRINTS.prison;
    // place ON the nearest road sample (not the prison centre) and re-point
    // trackIdx at it (H3); flag the teleport so horizon excludes the jump
    // from distance/zones and damage does not read it as a crash (H4).
    const near = this.W.nearestGlobal ? this.W.nearestGlobal(pr.x, pr.z, 4) : { idx: -1 };
    const s = near.idx >= 0 ? this.W.samples[near.idx] : this._roadSampleNear(pr.x, pr.z);
    if (s && this.car.place) {
      if (near.idx >= 0) this.car.trackIdx = near.idx;
      this.car.place(s.p.x, s.p.z, s.heading, s.p.y);
    } else if (this.car.place) this.car.place(pr.x, pr.z, 0, this._groundY(pr.x, pr.z));
    else { this.car.pos.set(pr.x, 0.12, pr.z); this.car.vf = 0; }
    this.onTeleport();
    this._teleported = true;
    this._clearPursuit(); // busted: no escape reward, extras/heli/roadblock go
    this._syncPersisted();
    this.toast(charged > 0 ? `BUSTED — ${charged} coin fine · released at the prison` : 'BUSTED — released at the prison');
  }

  // ------------------------------------------------------------ 4. MISSIONS
  _initMissions() {
    this.missions = [];       // offers
    this.activeMission = null;
    this._missionSeq = 0;
    this._missionBeam = null;
    for (let i = 0; i < 3; i++) this.missions.push(this._genMission());
  }
  _genMission() {
    const car = this.car;
    const types = ['delivery', 'taxi', 'time-trial'];
    const type = types[Math.floor(this.rng() * types.length)];
    const id = `m${++this._missionSeq}`;
    let start, end;
    if (type === 'delivery') {
      start = { x: car.pos.x, z: car.pos.z };
      const s = this._randomRoadSample(car.pos.x, car.pos.z, 500);
      end = { x: s.p.x, z: s.p.z };
    } else {
      const a = this._randomRoadSample(car.pos.x, car.pos.z, 300);
      const b = this._randomRoadSample(a.p.x, a.p.z, 500);
      start = { x: a.p.x, z: a.p.z };
      end = { x: b.p.x, z: b.p.z };
    }
    const d = dist2(start.x, start.z, end.x, end.z);
    const reward = Math.round(clamp(100 + d * 0.25, 100, 500) / 10) * 10;
    const timeLimit = Math.max(60, Math.round(d / 14) + 30); // ~14 m/s average + slack
    return { id, type, start, end, dist: Math.round(d), reward, timeLimit, state: 'offered' };
  }
  getMissions() { return this.missions.map(m => ({ ...m, start: { ...m.start }, end: { ...m.end } })); }
  getActiveMission() { const m = this.activeMission; return m ? { ...m, start: { ...m.start }, end: { ...m.end } } : null; }
  acceptMission(id) {
    const m = this.missions.find(x => x.id === id);
    if (!m || this.activeMission) return false;
    m.state = 'active'; m.timeLeft = m.timeLimit;
    this._missionHoldT = 0; // a previous mission's busted hold is not inherited (W1-10)
    this.activeMission = m;
    this.missions = this.missions.filter(x => x.id !== id);
    if (this._missionBeam) { this._disposeObject(this._missionBeam); this._missionBeam = null; }
    this._missionBeam = makeBeamMesh(this.THREE, 0xffd23f, 70);
    // the beam marks the next target: the pickup for a taxi (the drop-off
    // only after the passenger is aboard — _updateMissions moves it there),
    // the destination for delivery / time-trial.
    const beamAt = m.type === 'taxi' ? m.start : m.end;
    this._missionBeam.position.set(beamAt.x, this._groundY(beamAt.x, beamAt.z), beamAt.z);
    this._group.add(this._missionBeam);
    this.toast(`Mission accepted: ${m.type} · ${m.dist} m · ${m.reward} coins · ${m.timeLimit}s`);
    if (this.g.profile && markSeen(this.g.profile, 'first-mission')) {
      this.toast('Follow the beam to the target before the timer runs out');
    }
    return true;
  }
  completeMission() { // manual complete (debug / hook); normal path is arrival
    if (!this.activeMission) return false;
    return this._finishMission(true);
  }
  _finishMission(success) {
    const m = this.activeMission;
    if (!m) return false;
    if (this._missionBeam) { this._disposeObject(this._missionBeam); this._missionBeam = null; }
    this.activeMission = null;
    this._missionHoldT = 0; // leftover busted hold dies with its mission (W1-10)
    if (success) {
      this.addCoins(m.reward);
      this.popup('MISSION COMPLETE', `+${m.reward} coins`);
      if (this.g.profile) {
        bumpRecord(this.g.profile, 'missions');
        saveProfile(this.g.profile);
        this._presentMilestones();
      }
      this.missions.push(this._genMission());
      return true;
    }
    this.toast('Mission failed — time ran out');
    this.missions.push(this._genMission());
    return false;
  }
  _updateMissions(dt) {
    const m = this.activeMission;
    if (!m) return;
    if (this._missionHoldT > 0) this._missionHoldT -= dt; // busted hold (A20)
    else m.timeLeft -= dt;
    const target = m.type === 'taxi' && !m.pickedUp ? m.start : m.end;
    const d = dist2(this.car.pos.x, this.car.pos.z, target.x, target.z);
    m.distToTarget = Math.round(d);
    if (m.type === 'taxi' && !m.pickedUp && d < 20) {
      m.pickedUp = true;
      if (this._missionBeam) this._missionBeam.position.set(m.end.x, this._groundY(m.end.x, m.end.z), m.end.z);
      this.toast('Passenger picked up — drive to the drop-off');
    } else if (d < 20 && (m.type !== 'taxi' || m.pickedUp)) {
      this._finishMission(true);
    } else if (m.timeLeft <= 0) {
      this._finishMission(false);
    }
  }
  /** HUD arrow: distance + compass bearing to the active mission target. */
  getMissionHud() {
    const m = this.activeMission;
    if (!m) return null;
    const target = m.type === 'taxi' && !m.pickedUp ? m.start : m.end;
    const dx = target.x - this.car.pos.x, dz = target.z - this.car.pos.z;
    return { type: m.type, dist: Math.round(Math.hypot(dx, dz)), bearing: Math.round((Math.atan2(dx, dz) * 180 / Math.PI + 360) % 360), timeLeft: Math.max(0, Math.ceil(m.timeLeft || 0)), reward: m.reward };
  }

  // ------------------------------------------------------------ 5. WEATHER
  _initWeather() {
    this.raining = false;
    this._rainT = 0; this._nextRainAt = 240 + this.rng() * 240; // first rain ~4-8 min in
    this.flooded = false; this._floodUntil = 0;
    this._rainPts = null; this._rainVel = null;
    this._baseFog = null;
    this._floodSpots = [];
    this._floodMeshes = [];
  }
  _buildRain() {
    const T = this.THREE;
    const n = SYSTEMS_TUNING.rainDrops;
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (this.rng() - 0.5) * 70;
      pos[i * 3 + 1] = this.rng() * 30;
      pos[i * 3 + 2] = (this.rng() - 0.5) * 70;
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.BufferAttribute(pos, 3));
    const mat = new T.PointsMaterial({ color: 0x9db8cc, size: 0.35, transparent: true, opacity: 0.7 });
    this._rainPts = new T.Points(geo, mat);
    this._rainPts.visible = false;
    this._rainPts.frustumCulled = false;
    this._group.add(this._rainPts);
    // flood spots: the 3 lowest road samples within 300 m of the river line
    const spots = [];
    for (const s of this.W.samples) {
      let nearRiver = false;
      for (const rp of RIVER.points) if (dist2(s.p.x, s.p.z, rp[0], rp[1]) < 300) { nearRiver = true; break; }
      if (nearRiver) spots.push(s);
    }
    spots.sort((a, b) => a.p.y - b.p.y);
    const picked = [];
    for (const s of spots) {
      if (picked.every(p => dist2(p.p.x, p.p.z, s.p.x, s.p.z) > 400)) picked.push(s);
      if (picked.length >= 3) break;
    }
    for (const s of picked) {
      const mesh = new T.Mesh(new T.CircleGeometry(14, 24),
        new T.MeshStandardMaterial({ color: 0x2a6f8f, transparent: true, opacity: 0.55, roughness: 0.1, metalness: 0.4 }));
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(s.p.x, s.p.y + 0.25, s.p.z);
      mesh.visible = false;
      this._group.add(mesh);
      this._floodMeshes.push(mesh);
      this._floodSpots.push({ x: s.p.x, z: s.p.z, y: s.p.y });
    }
  }
  setRain(on) { this.raining = !!on; if (on) this._rainT = 0; }
  isRaining() { return this.raining; }
  _updateWeather(dt) {
    if (!this._rainPts) this._buildRain();
    // seeded schedule: rain 60 s every ~10 min of driving
    if (!this.raining && this.t >= this._nextRainAt) { this.raining = true; this._rainT = 0; this.toast('Heavy rain moving in'); }
    if (this.raining) {
      this._rainT += dt;
      if (this._rainT >= SYSTEMS_TUNING.rainDurationSecs) {
        this.raining = false;
        this._nextRainAt = this.t + SYSTEMS_TUNING.rainCycleSecs;
        this.toast('Rain clearing');
      }
    }
    // rain particles fall around the car
    if (this._rainPts) {
      this._rainPts.visible = this.raining;
      if (this.raining) {
        const car = this.car;
        this._rainPts.position.set(car.pos.x, car.pos.y, car.pos.z);
        const arr = this._rainPts.geometry.attributes.position.array;
        for (let i = 0; i < SYSTEMS_TUNING.rainDrops; i++) {
          arr[i * 3 + 1] -= 28 * dt;
          if (arr[i * 3 + 1] < 0) arr[i * 3 + 1] = 30;
        }
        this._rainPts.geometry.attributes.position.needsUpdate = true;
      }
    }
    // floods: appear 10 s after rain starts, drain 30 s after it stops
    if (this.raining && this._rainT > 10) { this.flooded = true; this._floodUntil = this.t + 30; }
    if (!this.raining) this.flooded = this.t < (this._floodUntil || 0);
    for (const m of this._floodMeshes) m.visible = this.flooded;
    if (this.flooded) {
      for (const f of this._floodSpots) {
        if (dist2(this.car.pos.x, this.car.pos.z, f.x, f.z) < 14) {
          this.car.vf *= Math.max(0, 1 - 0.6 * dt); // wading drag
        }
      }
    }
    // fog: rain densifies it; mountains densify it more (height > 120 m or
    // the mountain zone). Wet-road look: NOT done — the road materials live
    // inside horizon.js's merged Batcher meshes and are not cleanly reachable
    // from this module, so no metalness/roughness change is attempted.
    const scene = this.scene;
    if (scene && scene.fog) {
      if (!this._baseFog) this._baseFog = { near: scene.fog.near, far: scene.fog.far };
      const zone = this.W.zoneAt ? this.W.zoneAt(this.car.pos.x, this.car.pos.z) : null;
      const mountain = this.car.pos.y > 120 || (zone && zone.id === 'mountain');
      let near = this._baseFog.near, far = this._baseFog.far;
      if (this.raining) { near = Math.min(near, 120); far = Math.min(far, 700); }
      if (mountain) { near = Math.min(near, 150); far = Math.min(far, 900); }
      scene.fog.near += (near - scene.fog.near) * Math.min(1, dt * 2);
      scene.fog.far += (far - scene.fog.far) * Math.min(1, dt * 2);
    }
  }
  getFogInfo() {
    const f = this.scene && this.scene.fog ? this.scene.fog : null;
    return { raining: this.raining, flooded: this.flooded, fogNear: f ? Math.round(f.near) : null, fogFar: f ? Math.round(f.far) : null };
  }

  // ------------------------------------------------------------ 6. NPCs
  _initNPCs() {
    this.pedestrians = [];
    this.npcs = []; // static interactable NPCs
    this._npcCd = 0;
  }
  _makePerson(color, scale = 1) {
    const T = this.THREE;
    const g = new T.Group();
    const body = new T.Mesh(new T.CapsuleGeometry(0.28 * scale, 0.7 * scale, 4, 8),
      new T.MeshStandardMaterial({ color, roughness: 0.8 }));
    body.position.y = 0.85 * scale; g.add(body);
    const head = new T.Mesh(new T.SphereGeometry(0.22 * scale, 10, 8),
      new T.MeshStandardMaterial({ color: 0xe8b98a, roughness: 0.7 }));
    head.position.y = 1.55 * scale; g.add(head);
    const arm = new T.Mesh(new T.BoxGeometry(0.1, 0.6, 0.1),
      new T.MeshStandardMaterial({ color, roughness: 0.8 }));
    arm.position.set(0.36 * scale, 1.1 * scale, 0); arm.name = 'arm';
    g.add(arm);
    return g;
  }
  _buildStatics() {
    const T = this.THREE;
    // pedestrians: 12 city + 4 village, walking on pavements (road centreline
    // offset hw+3 m), denser downtown than remote — that IS the density rule.
    const cityRoads = this.W.roads.filter(r => r.id.startsWith('st-'));
    const villageRoads = this.W.roads.filter(r => r.id.startsWith('village'));
    const mkPed = (roads, i) => {
      const road = roads[Math.floor(this.rng() * roads.length)];
      const li = 10 + this.rng() * Math.max(11, road.n - 20);
      const colors = [0xd94f4f, 0x4f7dd9, 0x4fd97a, 0xd9c24f, 0x9b4fd9, 0xd97a4f, 0x4fd9c2, 0xeeeeee];
      const mesh = this._makePerson(colors[Math.floor(this.rng() * colors.length)], 0.9 + this.rng() * 0.25);
      this._group.add(mesh);
      return {
        mesh, road, li, dir: this.rng() < 0.5 ? 1 : -1,
        speed: 0.8 + this.rng() * 0.9, side: this.rng() < 0.5 ? 1 : -1,
        sideOff: 0, wave: this.rng() < 0.3, phase: this.rng() * Math.PI * 2,
      };
    };
    for (let i = 0; i < 12; i++) this.pedestrians.push(mkPed(cityRoads.length ? cityRoads : this.W.roads, i));
    for (let i = 0; i < 4; i++) this.pedestrians.push(mkPed(villageRoads.length ? villageRoads : this.W.roads, i));
    // static NPCs: 2 shopkeepers, 2 vendors, 2 construction workers, 2
    // delivery drivers, 2 emergency workers
    const spots = [
      { kind: 'shopkeeper', x: 1850, z: 1650 }, { kind: 'shopkeeper', x: 1980, z: 1750 },
      { kind: 'vendor', x: 1900, z: 1900 }, { kind: 'vendor', x: 1750, z: 1550 },
      { kind: 'worker', x: SYSTEMS_FOOTPRINTS.constructionSites[0].x, z: SYSTEMS_FOOTPRINTS.constructionSites[0].z },
      { kind: 'worker', x: SYSTEMS_FOOTPRINTS.constructionSites[1].x, z: SYSTEMS_FOOTPRINTS.constructionSites[1].z },
      { kind: 'delivery', x: 1750, z: 2100 }, { kind: 'delivery', x: 2000, z: 800 },
      { kind: 'emergency', x: 2100, z: 1400 }, { kind: 'emergency', x: 1600, z: 1200 },
    ];
    const kindColor = { shopkeeper: 0x2a6f8f, vendor: 0xd97a4f, worker: 0xe8c832, delivery: 0x4f7dd9, emergency: 0xd94f4f };
    for (const s of spots) {
      const mesh = this._makePerson(kindColor[s.kind] || 0x888888, 1);
      mesh.position.set(s.x, this._groundY(s.x, s.z), s.z);
      this._group.add(mesh);
      this.npcs.push({ ...s, mesh, lineIdx: 0 });
    }
    // parked helicopters on the 3 helipads + parked plane at the airport spot
    for (const pad of SYSTEMS_FOOTPRINTS.helipads) {
      const h = this._makeHeli();
      h.position.set(pad.x, this._groundY(pad.x, pad.z) + 0.1, pad.z);
      this._group.add(h);
    }
    const plane = this._makePlane();
    plane.position.set(SYSTEMS_FOOTPRINTS.airportPlane.x, this._groundY(SYSTEMS_FOOTPRINTS.airportPlane.x, SYSTEMS_FOOTPRINTS.airportPlane.z) + 0.1, SYSTEMS_FOOTPRINTS.airportPlane.z);
    plane.rotation.y = 0.6;
    this._group.add(plane);
  }
  /** Nearest interactable NPC within 10 m, or null. */
  nearestNPC() {
    let best = null, bd = 10;
    for (const n of this.npcs) {
      const d = dist2(n.x, n.z, this.car.pos.x, this.car.pos.z);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  /** E / prompt-key interaction: a line of dialogue as a HUD toast. */
  tryInteract() {
    if (this._npcCd > 0) return false; // E-spam throttle (L4)
    const n = this.nearestNPC();
    if (!n) return false;
    this._npcCd = 1;
    const lines = DIALOGUE[n.kind] || DIALOGUE.pedestrian;
    const line = lines[n.lineIdx % lines.length];
    n.lineIdx++;
    this.toast(`${n.kind.toUpperCase()}: "${line}"`);
    return true;
  }
  _updateNPCs(dt) {
    const car = this.car;
    const carSpeed = Math.abs(car.vf);
    for (const p of this.pedestrians) {
      const S = this.W.samples;
      const road = p.road;
      p.li += (p.dir * p.speed * dt) / this.W.spacing;
      if (p.li < 4) { p.li = 4; p.dir = 1; }
      if (p.li > road.n - 5) { p.li = road.n - 5; p.dir = -1; }
      const idx = road.i0 + Math.floor(p.li);
      const s = S[Math.min(S.length - 1, Math.max(0, idx))];
      // step aside: car within 15 m and faster than 15 m/s -> move 3 m further off-road
      const dCar = dist2(s.p.x, s.p.z, car.pos.x, car.pos.z);
      const wantOff = (dCar < 15 && carSpeed > 15) ? 3 : 0;
      p.sideOff += (wantOff - p.sideOff) * Math.min(1, dt * 3);
      const lat = p.side * (s.hw + 3 + p.sideOff);
      const x = s.p.x + s.n.x * lat, z = s.p.z + s.n.z * lat;
      p.mesh.position.set(x, s.p.y + 0.05, z);
      p.mesh.rotation.y = Math.atan2(s.t.x * p.dir, s.t.z * p.dir);
      // walk bob + wave (arm up)
      p.phase += dt * 6;
      p.mesh.position.y = s.p.y + 0.05 + Math.abs(Math.sin(p.phase)) * 0.04;
      const arm = p.arm || (p.arm = p.mesh.getObjectByName('arm')); // cached (M20)
      if (arm) arm.rotation.z = p.wave && dCar < 20 ? -2.4 : 0;
    }
    this._npcCd = Math.max(0, this._npcCd - dt);
    // static NPCs idle-sway: absolute angle around their base heading (L4:
    // the old += sin*0.0004 per frame drifted unbounded, frame-rate dependent)
    for (const n of this.npcs) {
      if (n.baseRot === undefined) n.baseRot = n.mesh.rotation.y;
      n.mesh.rotation.y = n.baseRot + Math.sin(this.t * 0.5 + n.x) * 0.3;
    }
  }

  // ------------------------------------------------------------ 7. TRAINS
  _initTrain() {
    this._train = null;
  }
  _buildTrain() {
    const T = this.THREE;
    const pts = RAILWAY.points;
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist2(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1]));
    const cars = [];
    for (let i = 0; i < 3; i++) {
      const g = new T.Group();
      const col = i === 0 ? 0xc8102e : 0x2f5d8a;
      const body = boxMesh(T, 2.6, 2.4, 10, col); body.position.y = 1.6; g.add(body);
      const roof = boxMesh(T, 2.4, 0.3, 9.6, 0x222222); roof.position.y = 2.9; g.add(roof);
      const win = boxMesh(T, 2.62, 0.7, 8, 0x9fd8ff, { emissive: 0x9fd8ff, emissiveIntensity: 0.4 }); win.position.y = 2.0; g.add(win);
      this._group.add(g);
      cars.push(g);
    }
    this._train = { pts, cum, total: cum[cum.length - 1], s: 0, dir: 1, speed: 15, cars };
  }
  _railPointAt(s, out) {
    const tr = this._train;
    const pts = tr.pts, cum = tr.cum;
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const segLen = cum[i + 1] - cum[i] || 1;
    const u = clamp((s - cum[i]) / segLen, 0, 1);
    const x = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u;
    const z = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u;
    const heading = Math.atan2(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
    if (out) { out.x = x; out.z = z; out.heading = heading; return out; }
    return { x, z, heading };
  }
  /** Max lateral deviation of the train from the railway polyline (should be ~0). */
  getTrainDeviation() {
    if (!this._train) return 0;
    let max = 0;
    for (const c of this._train.cars) {
      let best = Infinity;
      const pts = this._train.pts;
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const vx = bx - ax, vz = bz - az, L = vx * vx + vz * vz || 1;
        let u = ((c.position.x - ax) * vx + (c.position.z - az) * vz) / L;
        u = clamp(u, 0, 1);
        best = Math.min(best, dist2(c.position.x, c.position.z, ax + vx * u, az + vz * u));
      }
      max = Math.max(max, best);
    }
    return Math.round(max * 100) / 100;
  }
  _updateTrain(dt) {
    if (!this._train) this._buildTrain();
    const tr = this._train;
    tr.s += tr.dir * tr.speed * dt;
    if (tr.s >= tr.total) { tr.s = tr.total; tr.dir = -1; }
    if (tr.s <= 0) { tr.s = 0; tr.dir = 1; }
    for (let i = 0; i < 3; i++) {
      // trailing cars behind the head in travel direction, clamped to the
      // line: at a terminus they compress instead of stacking past the end
      // or wrapping to the far end (A22)
      const si = clamp(tr.s - i * 12 * tr.dir, 0, tr.total);
      const p = this._railPointAt(si, tr._pt || (tr._pt = {}));
      const car = tr.cars[i];
      // ride the built rail profile (bridge deck blend included, M19);
      // terrain + water hack only if transport has not built yet
      let gy = railHeightAtS(si);
      if (gy === null) {
        gy = this._groundY(p.x, p.z);
        if (inWater(p.x, p.z)) {
          const sx = Math.sin(p.heading) * 22, sz = Math.cos(p.heading) * 22;
          gy = Math.max(gy, this._groundY(p.x + sx, p.z + sz) + 0.5, this._groundY(p.x - sx, p.z - sz) + 0.5);
        }
      }
      car.position.set(p.x, gy + 0.5, p.z);
      car.rotation.y = p.heading + (tr.dir < 0 ? Math.PI : 0);
    }
  }

  // ------------------------------------------------------------ 8. AIRCRAFT
  _initAircraft() {
    this._heli = null; this._plane = null;
  }
  _makeHeli() {
    const T = this.THREE;
    const g = new T.Group();
    const body = boxMesh(T, 1.8, 1.4, 4.2, 0xd94f4f); body.position.y = 1.2; g.add(body);
    const tail = boxMesh(T, 0.5, 0.5, 3.2, 0xd94f4f); tail.position.set(0, 1.4, -3.4); g.add(tail);
    const rotor = new T.Mesh(new T.BoxGeometry(7, 0.08, 0.35), new T.MeshStandardMaterial({ color: 0x222222 }));
    rotor.position.y = 2.1; rotor.name = 'rotor'; g.add(rotor);
    const skid = boxMesh(T, 1.6, 0.1, 3.6, 0x333333); skid.position.y = 0.15; g.add(skid);
    return g;
  }
  _makePlane() {
    const T = this.THREE;
    const g = new T.Group();
    const fus = boxMesh(T, 1.6, 1.6, 9, 0xe8e8e8); fus.position.y = 1.4; g.add(fus);
    const wing = boxMesh(T, 11, 0.18, 1.8, 0x2f7bff); wing.position.y = 1.4; g.add(wing);
    const tail = boxMesh(T, 3.4, 0.16, 1.2, 0x2f7bff); tail.position.set(0, 1.8, -4.2); g.add(tail);
    return g;
  }
  _updateAircraft(dt) {
    const T = this.THREE;
    if (!this._heli) {
      this._heli = this._makeHeli();
      this._group.add(this._heli);
      this._plane = this._makePlane();
      this._group.add(this._plane);
    }
    // ambient only: NOT flyable. A flyable aircraft needs a flight physics
    // mode (lift, pitch/roll control, stall, landing) the ground car physics
    // cannot provide; these are scenery that circles the island.
    const a = this.t * 0.05; // slow patrol loop, ~150 m up
    const hx = 400 + Math.cos(a) * 1400, hz = 300 + Math.sin(a) * 1400;
    this._heli.position.set(hx, 150, hz);
    this._heli.rotation.y = Math.atan2(-Math.sin(a), Math.cos(a)) + Math.PI / 2;
    const rotor = this._heliRotor || (this._heliRotor = this._heli.getObjectByName('rotor')); // cached (M20)
    if (rotor) rotor.rotation.y += dt * 22;
    const b = this.t * 0.03 + 2; // plane circuit, ~200 m up
    const px = -200 + Math.cos(b) * 1900, pz = -200 + Math.sin(b) * 1900;
    this._plane.position.set(px, 200, pz);
    this._plane.rotation.y = Math.atan2(-Math.sin(b), Math.cos(b)) + Math.PI / 2;
  }

  // ------------------------------------------------------------ 11. BUS/TRUCK
  _initBuses() {
    this._busTruck = []; // module-run traffic buses/trucks (traffic.js already
    // spawns cityBus/deliveryTruck GLBs too — see report)
    this.vehicleMode = 'car'; // 'car' | 'bus' | 'truck'
    this._savedStats = null;
    this._busShell = null; this._truckShell = null;
  }
  _buildBusTruck() {
    const T = this.THREE;
    const mk = (kind, color, len) => {
      const g = new T.Group();
      const body = boxMesh(T, 2.5, 2.6, len, color); body.position.y = 1.6; g.add(body);
      const win = boxMesh(T, 2.52, 0.8, len - 1, 0x9fd8ff, { emissive: 0x9fd8ff, emissiveIntensity: 0.3 }); win.position.y = 2.1; g.add(win);
      this._group.add(g);
      return g;
    };
    const defs = [
      { kind: 'bus', roadId: 'velocityhwy', speed: 16, mesh: mk('bus', 0x2f7bff, 11) },
      { kind: 'bus', roadId: 'spine', speed: 14, mesh: mk('bus', 0x3ddc84, 11) },
      { kind: 'truck', roadId: 'ew', speed: 15, mesh: mk('truck', 0xc8102e, 7) },
      { kind: 'truck', roadId: 'ring', speed: 17, mesh: mk('truck', 0xe8e8e8, 7) },
    ];
    for (const d of defs) {
      const road = this.W.roads.find(r => r.id === d.roadId) || this.W.roads[0];
      this._busTruck.push({ ...d, road, li: 20 + this.rng() * Math.max(21, road.n - 40), dir: 1, mesh: d.mesh });
    }
  }
  getBusTruckCount() { return this._busTruck.length; }
  _updateBusTruck(dt) {
    if (!this._busTruck.length) this._buildBusTruck();
    for (const v of this._busTruck) {
      v.li += (v.dir * v.speed * dt) / this.W.spacing;
      if (v.li > v.road.n - 4) { v.li = v.road.n - 4; v.dir = -1; }
      if (v.li < 4) { v.li = 4; v.dir = 1; }
      const idx = v.road.i0 + Math.floor(v.li);
      const s = this.W.samples[Math.min(this.W.samples.length - 1, Math.max(0, idx))];
      const lat = -v.dir * s.hw * 0.3; // right-hand lane
      v.mesh.position.set(s.p.x + s.n.x * lat, s.p.y + 0.05, s.p.z + s.n.z * lat);
      v.mesh.rotation.y = s.heading + (v.dir < 0 ? Math.PI : 0);
    }
  }
  /** B at the bus terminal cycles car -> bus -> truck -> car. The shell is a
   * box added as a child of the car mesh (reversible, no garage UI needed);
   * stats are swapped and restored from the saved copy. */
  tryVehicleSwitch() {
    const term = SYSTEMS_FOOTPRINTS.busTerminal;
    if (dist2(this.car.pos.x, this.car.pos.z, term.x, term.z) > 25) {
      this.toast(`Drive to the Bus Terminal (${term.x}, ${term.z}) to switch vehicle`);
      return false;
    }
    if (Math.abs(this.car.vf) >= 2) { this.toast('Stop to switch vehicle'); return false; }
    const order = ['car', 'bus', 'truck'];
    const next = order[(order.indexOf(this.vehicleMode) + 1) % order.length];
    this._setVehicleMode(next);
    return true;
  }
  _setVehicleMode(mode) {
    const car = this.car;
    // capture UNPENALISED car stats (H2): _baseMax/_baseGrip hold the true
    // base, car.stats may already carry the damage penalty.
    if (!this._savedStats) this._savedStats = { ...car.stats, maxSpeed: this._baseMax || car.stats.maxSpeed, grip: this._baseGrip || car.stats.grip };
    if (!this._busShell) {
      this._busShell = this._makeShell(0x2f7bff, 11);
      this._truckShell = this._makeShell(0xc8102e, 7);
      car.mesh.add(this._busShell); car.mesh.add(this._truckShell);
    }
    this.vehicleMode = mode;
    this._busShell.visible = mode === 'bus';
    this._truckShell.visible = mode === 'truck';
    // _baseMax is the damage-penalty base for the CURRENT mode (H1): the
    // per-frame damage update derives maxSpeed from it, so bus/truck caps
    // must live there, not only in car.stats (which it overwrites).
    if (mode === 'car') {
      Object.assign(car.stats, this._savedStats);
      this._baseMax = this._savedStats.maxSpeed; this._baseGrip = this._savedStats.grip; this._baseAccel = this._savedStats.accel;
      this.toast('Back in your car');
    } else if (mode === 'bus') {
      this._baseMax = 45; this._baseGrip = this._savedStats.grip;
      car.stats.accel = 10; this._baseAccel = 10;
      this.toast('Driving the bus · B again for the truck');
    } else {
      this._baseMax = 42; this._baseGrip = this._savedStats.grip;
      car.stats.accel = 9; this._baseAccel = 9;
      this.toast('Driving the truck · B again for your car');
    }
    // apply the damage penalty immediately (damage update re-derives it anyway)
    car.stats.maxSpeed = this._baseMax * damageTopSpeedFactor(this.damage);
    car.stats.grip = this._baseGrip * (1 - this.damage * SYSTEMS_TUNING.damageGripPerPoint);
    if (this._baseAccel > 0) car.stats.accel = this._baseAccel * damageTorqueFactor(this.damage);
  }
  _makeShell(color, len) {
    const T = this.THREE;
    const g = new T.Group();
    const body = boxMesh(T, 2.5, 2.2, len, color); body.position.y = 1.1; g.add(body);
    const win = boxMesh(T, 2.52, 0.7, len - 1, 0x9fd8ff, { emissive: 0x9fd8ff, emissiveIntensity: 0.3 }); win.position.y = 1.5; g.add(win);
    g.visible = false;
    return g;
  }

  // ------------------------------------------------------------ 13. CUSTOM
  _initCustom() {
    this.spoilerOn = false;
    this._spoiler = null;
  }
  /** P toggles a simple spoiler mesh on the car's rear (child of car.mesh). */
  toggleSpoiler() {
    const car = this.car;
    if (!this._spoiler) {
      const T = this.THREE;
      const g = new T.Group();
      g.userData.wing = boxMesh(T, 1, 0.08, 0.45, 0x111111); g.add(g.userData.wing);
      g.userData.struts = [-1, 1].map(() => { const s = boxMesh(T, 0.08, 1, 0.08, 0x111111); g.add(s); return s; });
      car.mesh.add(g);
      this._spoiler = g;
    }
    // Fit the wing to the current car's rear deck (anchors from its real
    // dims): the limo/formula rear is 2.5 m back, the monster deck is
    // over 2 m up; a fixed wing floated mid-body on both. Refit on every
    // toggle so a garage car swap never leaves the old car's wing size.
    const a = car.mesh.userData.anchors || { spoilerSpan: 1.7, spoilerY: 1.05, spoilerZ: -2.1 };
    const wing = this._spoiler.userData.wing;
    wing.scale.x = a.spoilerSpan;
    wing.position.set(0, a.spoilerY, a.spoilerZ);
    this._spoiler.userData.struts.forEach((s, i) => {
      const h = Math.max(0.18, a.spoilerY * 0.32);
      s.scale.y = h;
      s.position.set((i ? 1 : -1) * a.spoilerSpan * 0.35, a.spoilerY - h / 2, a.spoilerZ);
    });
    this.spoilerOn = !this.spoilerOn;
    this._spoiler.visible = this.spoilerOn;
    this.toast(this.spoilerOn ? 'Spoiler fitted' : 'Spoiler removed');
    return this.spoilerOn;
  }

  // ------------------------------------------------------------ 16. SEASONS
  _initSeasons() {
    this.season = 'summer';
    this.snowline = 250;
  }
  setSeason(name) {
    const seasons = {
      spring: { snowline: 150, fog: 0xbfd9e8 },
      summer: { snowline: 250, fog: 0xcfe5ef },
      autumn: { snowline: 180, fog: 0xd8c9a8 },
      winter: { snowline: 100, fog: 0xdde6ee },
    };
    const s = seasons[name];
    if (!s) return false;
    this.season = name;
    this.snowline = s.snowline;
    // Visible seasonal shift, cheap: the scene fog colour tints with the
    // season. The terrain/vegetation materials live inside horizon.js's
    // merged Batcher meshes and are NOT cleanly reachable from this module,
    // so no ground-colour or tree-colour change is attempted (no terrain
    // rebuild). The snowline value is exposed for the lead to use.
    if (this.scene && this.scene.fog) {
      this.scene.fog.color.setHex(s.fog);
      // do NOT recapture _baseFog here (M9): current fog may be rain/mountain
      // densified, and weather lerps back toward _baseFog.
    }
    this._syncPersisted();
    this.toast(`Season: ${name} · snowline ${s.snowline} m`);
    return true;
  }
  getSeasonInfo() { return { season: this.season, snowline: this.snowline }; }

  // ------------------------------------------------------------ 17. WILDLIFE
  _initWildlife() {
    this.birds = []; this.deer = [];
  }
  _buildWildlife() {
    const T = this.THREE;
    for (let i = 0; i < 6; i++) {
      const g = new T.Group();
      const mat = new T.MeshBasicMaterial({ color: 0x222222, side: T.DoubleSide });
      for (const sd of [-1, 1]) {
        const w = new T.Mesh(new T.PlaneGeometry(1.1, 0.35), mat);
        w.position.x = sd * 0.55; w.rotation.z = sd * 0.5; g.add(w);
      }
      this._group.add(g);
      this.birds.push({ mesh: g, cx: -500 + this.rng() * 1500, cz: -500 + this.rng() * 1500, r: 60 + this.rng() * 80, h: 50 + this.rng() * 50, a: this.rng() * Math.PI * 2, speed: 0.08 + this.rng() * 0.06 });
    }
    for (let i = 0; i < 4; i++) {
      const g = new T.Group();
      const body = boxMesh(T, 0.7, 0.6, 1.5, 0x8a6b45); body.position.y = 0.9; g.add(body);
      const head = boxMesh(T, 0.3, 0.35, 0.5, 0x8a6b45); head.position.set(0, 1.35, 0.85); g.add(head);
      for (const [lx, lz] of [[-0.25, 0.55], [0.25, 0.55], [-0.25, -0.55], [0.25, -0.55]]) {
        const leg = boxMesh(T, 0.12, 0.7, 0.12, 0x6b4f33); leg.position.set(lx, 0.35, lz); g.add(leg);
      }
      // forest / countryside, >= 30 m from any road centreline (checked at spawn)
      let x = -1500 + this.rng() * 2000, z = -800 + this.rng() * 1600, ok = false;
      for (let tries = 0; tries < 20 && !ok; tries++) {
        const s = this._roadSampleNear(x, z);
        ok = !s || dist2(x, z, s.p.x, s.p.z) >= 30;
        if (!ok) { x += 100; z += 100; }
      }
      g.position.set(x, this._groundY(x, z), z);
      this._group.add(g);
      this.deer.push({ mesh: g, x, z, hx: x, hz: z, heading: this.rng() * Math.PI * 2, fleeT: 0, grazeT: this.rng() * 4 });
    }
  }
  _updateWildlife(dt) {
    if (!this.birds.length) this._buildWildlife();
    for (const b of this.birds) {
      b.a += b.speed * dt;
      const x = b.cx + Math.cos(b.a) * b.r, z = b.cz + Math.sin(b.a) * b.r;
      b.mesh.position.set(x, b.h + Math.sin(this.t * 0.8 + b.r) * 4, z);
      b.mesh.rotation.y = Math.atan2(-Math.sin(b.a), Math.cos(b.a));
    }
    for (const d of this.deer) {
      const dCar = dist2(d.x, d.z, this.car.pos.x, this.car.pos.z);
      if (dCar < 20) {
        d.fleeT = 3;
        d.heading = Math.atan2(d.x - this.car.pos.x, d.z - this.car.pos.z); // away from car
      }
      if (d.fleeT > 0) {
        d.fleeT -= dt;
        d.x += Math.sin(d.heading) * 8 * dt;
        d.z += Math.cos(d.heading) * 8 * dt;
      } else {
        d.grazeT -= dt;
        if (d.grazeT <= 0) { d.grazeT = 3 + this.rng() * 4; d.heading = this.rng() * Math.PI * 2; }
        d.x += Math.sin(d.heading) * 0.5 * dt;
        d.z += Math.cos(d.heading) * 0.5 * dt;
      }
      // keep deer on land near their home range (A29): turn back from water
      // or beyond 1200 m from spawn instead of wandering into sea/city
      if (d.hx === undefined) { d.hx = d.x; d.hz = d.z; }
      if (inWater(d.x, d.z) || dist2(d.x, d.z, d.hx, d.hz) > 1200) {
        d.heading = Math.atan2(d.hx - d.x, d.hz - d.z);
        const step = Math.min(2, 8 * dt); // per-second, not 2 m per frame (W1-8)
        d.x += Math.sin(d.heading) * step; d.z += Math.cos(d.heading) * step;
      }
      d.mesh.position.set(d.x, this._groundY(d.x, d.z), d.z);
      d.mesh.rotation.y = d.heading;
    }
  }

  // ------------------------------------------------------------ 18. ROADWORKS
  _initRoadworks() {
    this.roadworks = [];
    this._rwT = 0;
  }
  _buildRoadworks() {
    const T = this.THREE;
    const defs = [
      { id: 'rw-spine', roadId: 'spine', frac: 0.45 },
      { id: 'rw-ew', roadId: 'ew', frac: 0.55 },
    ];
    for (const d of defs) {
      const road = this.W.roads.find(r => r.id === d.roadId);
      if (!road) continue;
      const idx = road.i0 + Math.floor(road.n * d.frac);
      const s = this.W.samples[idx];
      const g = new T.Group();
      // local frame: x = road normal, z = along-road; group rotated to the
      // road heading so the barrier lies across the lane (M10)
      const cones = [];
      for (let i = -3; i <= 3; i++) {
        const cone = new T.Mesh(new T.ConeGeometry(0.35, 0.9, 8),
          new T.MeshStandardMaterial({ color: 0xff6b1a, emissive: 0xff6b1a, emissiveIntensity: 0.25 }));
        cone.position.set(s.hw * 0.5, 0.45, i * 6);
        cone.visible = false; // state 0 = open (M10)
        g.add(cone); cones.push(cone);
      }
      const barrier = boxMesh(T, s.hw, 1.1, 0.3, 0xf5f5f5);
      barrier.position.set(s.hw * 0.5, 0.6, 0);
      barrier.visible = false;
      g.add(barrier);
      const sign = boxMesh(T, 2.2, 1.2, 0.1, 0xffd23f);
      sign.position.set(-(s.hw + 2), 1.4, 0);
      g.add(sign);
      g.position.set(s.p.x, s.p.y + 0.1, s.p.z);
      g.rotation.y = s.heading;
      this._group.add(g);
      this.roadworks.push({ ...d, group: g, cones, barrier, state: 0, stateT: 0 });
    }
  }
  _updateRoadworks(dt) {
    if (!this.roadworks.length) this._buildRoadworks();
    // states: 0 open, 1 one lane closed, 2 closed (but one lane always open).
    // Changes every ~90 s, seeded order. Visual + sign only — the car's
    // physics is never touched, so the drive cannot break.
    for (const rw of this.roadworks) {
      rw.stateT += dt;
      if (rw.stateT >= 90) {
        rw.stateT = 0;
        rw.state = (rw.state + 1 + Math.floor(this.rng() * 2)) % 3;
        rw.cones.forEach(c => { c.visible = rw.state > 0; });
        rw.barrier.visible = rw.state === 2;
        if (rw.state > 0) this.toast(`ROADWORKS on ${rw.roadId.toUpperCase()} — one lane open`);
      }
    }
  }
  getRoadworkStates() { return this.roadworks.map(r => ({ id: r.id, road: r.roadId, state: r.state })); }

  // ------------------------------------------------------------ 20. PRICES
  _initPrices() {
    this._priceDrift = {};
    this._priceT = 0;
    for (const c of CARS) this._priceDrift[c.id] = 1;
  }
  getPrice(carId) {
    const car = CARS.find(c => c.id === carId);
    if (!car) return 0;
    return Math.round((car.price * (this._priceDrift[carId] || 1)) / 50) * 50;
  }
  getPriceDrift(carId) { return Math.round(((this._priceDrift[carId] || 1) - 1) * 1000) / 10; } // percent
  _updatePrices(dt) {
    this._priceT += dt;
    if (this._priceT < 60) return;
    this._priceT = 0;
    for (const c of CARS) {
      const d = (this.rng() - 0.5) * 2 * SYSTEMS_TUNING.priceDrift;
      this._priceDrift[c.id] = clamp((this._priceDrift[c.id] || 1) * (1 + d), 0.9, 1.1);
    }
  }

  // ------------------------------------------------------------ 21. MEMORY
  _initMemory() {
    this.memory = new Map(); // area -> { violations, lastHit, ts }
  }
  _areaKey(x, z) {
    const zone = this.W.zoneAt ? this.W.zoneAt(x, z) : null;
    return zone ? zone.id : `${Math.floor(x / 500)},${Math.floor(z / 500)}`;
  }
  _recordMemory(kind) {
    const k = this._areaKey(this.car.pos.x, this.car.pos.z);
    const m = this.memory.get(k) || { violations: 0, lastHit: 0, ts: 0 };
    m.violations++;
    if (kind === 'hit-traffic') m.lastHit = this.t;
    m.ts = this.t;
    this.memory.set(k, m);
  }
  getMemory() {
    return [...this.memory.entries()].map(([area, m]) => ({ area, ...m }));
  }

  // ------------------------------------------------------------ 22. ACCIDENTS
  _initAccidents() {
    this._debris = []; this._smoke = [];
  }
  _onCrash(impact) {
    const car = this.car;
    if (impact > 12) {
      // spin: a yaw impulse (car.js already has spinTime/slide handling; the
      // impulse adds to the yaw rate the physics then damps)
      car.yawRate += (this.rng() - 0.5) * 2.4;
      car.spinTime = Math.max(car.spinTime || 0, 0.8);
      // debris: 6 small dark boxes that fly out and fade
      for (let i = 0; i < 6; i++) {
        const m = boxMesh(this.THREE, 0.25, 0.15, 0.25, 0x222222);
        m.position.copy(car.pos); m.position.y += 0.6;
        this._group.add(m);
        this._debris.push({ mesh: m, vx: (this.rng() - 0.5) * 10, vz: (this.rng() - 0.5) * 10, vy: 2 + this.rng() * 3, life: 1.2 });
      }
      // smoke: an expanding transparent sphere that fades
      const s = new this.THREE.Mesh(new this.THREE.SphereGeometry(1, 10, 8),
        new this.THREE.MeshBasicMaterial({ color: 0x888888, transparent: true, opacity: 0.5 }));
      s.position.copy(car.pos); s.position.y += 1;
      this._group.add(s);
      this._smoke.push({ mesh: s, life: 2.5, max: 2.5 });
      // emergency dispatch (see §24) — a big crash is the trigger
      if (impact > 15) this._dispatchEmergency(impact);
    }
  }
  _updateAccidents(dt) {
    for (let i = this._debris.length - 1; i >= 0; i--) {
      const d = this._debris[i];
      d.life -= dt;
      d.vy -= 9.8 * dt;
      d.mesh.position.x += d.vx * dt;
      d.mesh.position.y = Math.max(0.1, d.mesh.position.y + d.vy * dt);
      d.mesh.position.z += d.vz * dt;
      d.mesh.material.opacity = Math.max(0, d.life);
      d.mesh.material.transparent = true;
      if (d.life <= 0) { this._disposeObject(d.mesh); this._debris.splice(i, 1); }
    }
    for (let i = this._smoke.length - 1; i >= 0; i--) {
      const s = this._smoke[i];
      s.life -= dt;
      const k = 1 - s.life / s.max;
      s.mesh.scale.setScalar(1 + k * 4);
      s.mesh.material.opacity = 0.5 * (1 - k);
      if (s.life <= 0) { this._disposeObject(s.mesh); this._smoke.splice(i, 1); }
    }
  }

  // ------------------------------------------------------------ 23. CONGESTION
  _initCongestion() {
    this._baseTrafficCount = 0;
    this.rushHour = false;
  }
  isRushHour() { return this.rushHour; }
  _updateCongestion(dt) {
    // no game clock exists, so rush hour is elapsed driving time: 3 min of
    // rush every 15 min. The extra cars queue on the busy roads because the
    // traffic system already queues same-lane cars behind each other.
    const phase = this.t % SYSTEMS_TUNING.rushEverySecs;
    const rush = phase >= SYSTEMS_TUNING.rushEverySecs - SYSTEMS_TUNING.rushDurationSecs; // first rush 12-15 min in, not at spawn (L6/W1-7)
    if (rush !== this.rushHour) {
      this.rushHour = rush;
      const tr = this.g.traffic;
      if (tr) {
        if (!this._baseTrafficCount) this._baseTrafficCount = tr.count;
        tr.count = this._baseTrafficCount + (rush ? SYSTEMS_TUNING.rushExtraCars : 0);
        if (rush) this.toast('Rush hour — traffic is heavier on the highway and city streets');
      }
    }
  }

  // ------------------------------------------------------------ 24. EMERGENCY
  _initEmergency() {
    this._emerg = null; // { mesh, kind, x, z, heading, state, t, target }
    this._emergCd = 0;
  }
  _dispatchEmergency(impact) {
    if (this._emerg || this._emergCd > 0) return;
    this._emergCd = 20;
    // ambulance for a car-car collision (carHit set), fire truck when there
    // is smoke/fire: nitro was boosting, or a very hard hit (> 20 m/s).
    const kind = (this.car.nitroBoosting || impact > 20) ? 'fire' : 'ambulance';
    const T = this.THREE;
    const g = new T.Group();
    const body = boxMesh(T, 2.4, 2.4, 6, kind === 'fire' ? 0xc8102e : 0xf5f5f5); body.position.y = 1.5; g.add(body);
    const cross = boxMesh(T, 1.2, 0.3, 0.1, kind === 'fire' ? 0xffffff : 0xc8102e);
    cross.position.set(0, 1.8, 3.05); g.add(cross); // body depth 6: cross on the front face (L5)
    const cross2 = boxMesh(T, 0.3, 1.2, 0.1, kind === 'fire' ? 0xffffff : 0xc8102e);
    cross2.position.set(0, 1.8, 3.05); g.add(cross2);
    this._group.add(g);
    const s = this._roadSampleNear(this.car.pos.x + 120, this.car.pos.z);
    const start = s ? { x: s.p.x, z: s.p.z } : { x: this.car.pos.x + 120, z: this.car.pos.z };
    this._emerg = { mesh: g, kind, x: start.x, z: start.z, heading: 0, state: 'drive', t: 0, target: { x: this.car.pos.x, z: this.car.pos.z } };
    this.toast(`${kind === 'fire' ? 'Fire truck' : 'Ambulance'} dispatched to the crash`);
  }
  _updateEmergency(dt) {
    this._emergCd = Math.max(-1, this._emergCd - dt);
    const e = this._emerg;
    if (!e) return;
    e.t += dt;
    if (e.state === 'drive') {
      this._steerToward(e, e.target.x, e.target.z, 24, dt);
      if (dist2(e.x, e.z, e.target.x, e.target.z) < 12 || e.t > 40) { e.state = 'wait'; e.t = 0; }
    } else if (e.state === 'wait') {
      if (e.t > 10) { e.state = 'leave'; e.t = 0; }
    } else {
      this._steerToward(e, e.x + Math.sin(e.heading) * 100, e.z + Math.cos(e.heading) * 100, 20, dt);
      if (e.t > 15) { this._disposeObject(e.mesh); this._emerg = null; return; }
    }
    e.mesh.position.set(e.x, this._groundY(e.x, e.z) + 0.1, e.z);
    e.mesh.rotation.y = e.heading;
  }

  // ------------------------------------------------------------ 25. BUSINESSES
  _initBusinesses() {
    this.businesses = [
      { id: 'petrol-hwy', name: 'Highway Petrol', x: 1150, z: 480, price: 4000, owned: false, upgraded: false, earnedToday: 0 },
      { id: 'petrol-city', name: 'City Petrol', x: 1715, z: 1435, price: 4000, owned: false, upgraded: false, earnedToday: 0 },
      { id: 'workshop', name: 'Isle Workshop', x: 1975, z: 800, price: 6000, owned: false, upgraded: false, earnedToday: 0 },
    ];
    this._dayT = 0; // a "day" of driving = 24 h of elapsed driving time
  }
  getBusinesses() { return this.businesses.map(b => ({ ...b })); }
  nearestBusiness() {
    let best = null, bd = 25;
    for (const b of this.businesses) {
      const d = dist2(b.x, b.z, this.car.pos.x, this.car.pos.z);
      if (d < bd) { bd = d; best = b; }
    }
    return best;
  }
  buyBusiness(id) {
    const b = this.businesses.find(x => x.id === id);
    if (!b || b.owned) return { ok: false, reason: b ? 'Already owned' : 'Unknown business' };
    if (this.getCoins() < b.price) return { ok: false, reason: 'Not enough coins' };
    this.addCoins(-b.price);
    b.owned = true;
    this._syncPersisted();
    this.toast(`Bought ${b.name} for ${b.price} coins · earns ${SYSTEMS_TUNING.businessEarnPerMin} coins/min`);
    return { ok: true };
  }
  upgradeBusiness(id) {
    const b = this.businesses.find(x => x.id === id);
    if (!b || !b.owned || b.upgraded) return { ok: false, reason: 'Cannot upgrade' };
    if (this.getCoins() < SYSTEMS_TUNING.businessUpgradeCost) return { ok: false, reason: 'Not enough coins' };
    this.addCoins(-SYSTEMS_TUNING.businessUpgradeCost);
    b.upgraded = true;
    this._syncPersisted();
    this.toast(`${b.name} upgraded · earnings doubled`);
    return { ok: true };
  }
  _updateBusinesses(dt) {
    this._dayT += dt;
    if (this._dayT >= 86400) { this._dayT = 0; for (const b of this.businesses) b.earnedToday = 0; }
    for (const b of this.businesses) {
      const cap = SYSTEMS_TUNING.businessDailyCap * (b.upgraded ? 2 : 1); // upgraded: double rate AND cap (A21)
      if (!b.owned || b.earnedToday >= cap) continue;
      const rate = SYSTEMS_TUNING.businessEarnPerMin * (b.upgraded ? 2 : 1) / 60;
      const earn = Math.min(rate * dt, cap - b.earnedToday);
      b.earnedToday += earn;
      this._bizAcc = (this._bizAcc || 0) + earn;
      if (this._bizAcc >= 10) { const n = Math.floor(this._bizAcc); this._bizAcc -= n; this.addCoins(n); }
    }
  }

  // ------------------------------------------------------------ 26. EVENTS
  _initEvents() {
    this._event = null; // { mesh, kind, x, z, roadId }
    this._eventCd = 30; // first event no earlier than 30 s in
  }
  getActiveEvent() { return this._event ? { kind: this._event.kind, x: this._event.x, z: this._event.z } : null; }
  _updateEvents(dt) {
    this._eventCd -= dt;
    const car = this.car;
    if (this._event) {
      // Spawn is 100-200 m ahead, so a 100 m despawn killed it next frame
      // (A2). Despawn only when passed-and-behind, far away, or old.
      this._event.age = (this._event.age || 0) + dt;
      const ev = this._event;
      const along = (car.pos.x - ev.x) * ev.tx * ev.dir + (car.pos.z - ev.z) * ev.tz * ev.dir;
      if (along > 60 || dist2(ev.x, ev.z, car.pos.x, car.pos.z) > 400 || ev.age > 120) {
        this._disposeObject(ev.mesh); this._event = null;
      }
      return;
    }
    if (this._eventCd > 0) return;
    // spawn 100-200 m ahead on the player's current road; never on the
    // player, never blocking the road completely, max 1 active, once per 60 s
    const road = this.W.roadOf ? this.W.roadOf(car.trackIdx) : null;
    if (!road) return;
    const kinds = ['breakdown', 'tree', 'barrier'];
    const kind = kinds[Math.floor(this.rng() * kinds.length)];
    const ahead = 100 + this.rng() * 100;
    // spawn in the player's travel direction (A2), like roadblocks
    const s0 = this.W.samples[car.trackIdx];
    const dot = s0 ? Math.sin(car.heading) * s0.t.x + Math.cos(car.heading) * s0.t.z : 1;
    const dir = (dot >= 0 ? 1 : -1) * (car.vf < -1 ? -1 : 1);
    // stay on the player's road (M11): past an open road's end, retry later
    // instead of landing on whatever road follows in the sample array
    const spawnIdx = this.W.roadWrap ? this.W.roadWrap(road, car.trackIdx + dir * Math.round(ahead / this.W.spacing)) : -1;
    if (spawnIdx < 0) { this._eventCd = 5; return; }
    const s = this.W.samples[spawnIdx];
    if (!s) return;
    const T = this.THREE;
    const g = new T.Group();
    if (kind === 'breakdown') {
      const body = boxMesh(T, 1.9, 0.7, 4.2, 0x8c939e); body.position.y = 0.6; g.add(body);
      const hz = boxMesh(T, 0.5, 0.3, 0.2, 0xff8800, { emissive: 0xff8800, emissiveIntensity: 2 });
      hz.position.set(0, 1.1, 2); g.add(hz);
    } else if (kind === 'tree') {
      const log = new T.Mesh(new T.CylinderGeometry(0.4, 0.5, 7, 8), new T.MeshStandardMaterial({ color: 0x6b4f33 }));
      log.rotation.z = Math.PI / 2; log.position.y = 0.5; g.add(log);
    } else {
      const bar = boxMesh(T, 2.4, 1.0, 0.3, 0xff6b1a); bar.position.y = 0.6; g.add(bar);
    }
    // on the shoulder / one lane only: offset to one side of the road
    const lat = s.hw * 0.55;
    g.position.set(s.p.x + s.n.x * lat, s.p.y + 0.05, s.p.z + s.n.z * lat);
    g.rotation.y = s.heading;
    this._group.add(g);
    this._event = { mesh: g, kind, x: g.position.x, z: g.position.z, roadId: road.id, tx: s.t.x, tz: s.t.z, dir, age: 0 };
    this._eventCd = 60;
    this.toast(kind === 'breakdown' ? 'Broken-down car ahead — pass carefully' : kind === 'tree' ? 'Fallen tree blocking one lane ahead' : 'Roadwork barrier ahead');
  }

  // ------------------------------------------------------------ keys
  /** Lead hook: call from the keydown handler (or input.justPressed poll).
   * KeyB: vehicle switch at the bus terminal. KeyP: spoiler toggle.
   * KeyE: NPC dialogue (only when no horizon prompt is showing — the lead
   * checks that first; horizon.js already uses E to accept prompts). */
  handleKey(code) {
    if (code === 'KeyB') return this.tryVehicleSwitch();
    if (code === 'KeyP') return this.toggleSpoiler();
    if (code === 'KeyE') return this.tryInteract();
    return false;
  }

  // ------------------------------------------------------------ HUD data
  /** Everything the HUD needs, in one call (the lead wires the bars). */
  /** Phase B pursuit snapshot for HUD/radar. */
  getPursuit() {
    const need = Math.max(SYSTEMS_TUNING.evadeMinSecs, this.wanted * SYSTEMS_TUNING.evadeSecsPerHeat);
    return {
      state: this._pursuitState,
      label: this.wanted <= 0 ? '' : this._pursuitState === 'evading'
        ? `${this._inCover ? 'Hidden' : 'Evading'} ${Math.max(0, Math.ceil(need - this._evadeT))}s`
        : 'Pursuit',
      evadeLeft: this._pursuitState === 'evading' ? Math.max(0, need - this._evadeT) : 0,
      peakHeat: this._peakHeat,
      secondsPursued: this._pursuitStartT === null ? 0 : Math.max(0, this.t - this._pursuitStartT),
      units: this._activePoliceCount(),
      heliTracking: !!(this._policeHeli && this._policeHeli.tracking),
      roadblock: !!this._roadblock,
    };
  }
  getHudData() {
    return {
      fuel: this.getFuel(), damage: this.getDamage(), wanted: this.wanted,
      pursuit: this.getPursuit(),
      policeMarkers: this._police.filter(p => p.active).map(p => ({ x: p.x, z: p.z })),
      heliMarker: this._policeHeli ? { x: this._policeHeli.x, z: this._policeHeli.z, tracking: this._policeHeli.tracking } : null,
      roadblockMarker: this._roadblock ? { x: this._roadblock.x, z: this._roadblock.z } : null,
      reputation: this.getReputation(), coins: this.getCoins(),
      season: this.season, snowline: this.snowline,
      raining: this.raining, flooded: this.flooded, rushHour: this.rushHour,
      vehicleMode: this.vehicleMode, spoiler: this.spoilerOn,
      mission: this.getMissionHud(), event: this.getActiveEvent(),
      roadworks: this.getRoadworkStates(),
      notices: this.notices.slice(-4).map(n => n.text),
    };
  }

  // ------------------------------------------------------------ frame
  update(dt) {
    if (this._disposed) return;
    if (!Number.isFinite(dt) || dt <= 0) return; // non-positive dt is a no-op (A29)
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const car = this.car;
    if (!this._baseMax && car.stats) {
      this._baseMax = car.stats.maxSpeed;
      this._baseGrip = car.stats.grip;
      this._baseAccel = car.stats.accel;
    }
    this._updateFuel(dt);
    this._updateDamage(dt);
    this._updatePolice(dt);
    this._updateMissions(dt);
    this._updateWeather(dt);
    this._updateNPCs(dt);
    this._updateTrain(dt);
    this._updateAircraft(dt);
    this._updateBusTruck(dt);
    this._updateWildlife(dt);
    this._updateRoadworks(dt);
    this._updateAccidents(dt);
    this._updateEmergency(dt);
    this._updateBusinesses(dt);
    this._updateEvents(dt);
    this._slowT += dt;
    if (this._slowT >= 0.25) { const sdt = this._slowT; this._slowT = 0; this._updatePrices(sdt); this._updateCongestion(sdt); this._syncPersisted(); }
  }

  dispose() {
    if (this._disposed) return; // idempotent (A23)
    this._disposed = true;
    this._syncPersisted();
    // traverse-dispose BEFORE horizon's disposeScene (H6): removing the group
    // first put every systems geometry/material out of disposeScene's reach.
    this._disposeObject(this._group);
    // Police kit templates are not in the scene and their geo/mat are
    // marked shared (clones), so dispose them explicitly here.
    for (const key of Object.keys(this._policeKit)) {
      const tpl = this._policeKit[key];
      if (tpl) tpl.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) for (const m of [].concat(o.material)) m.dispose();
      });
      this._policeKit[key] = null;
    }
    this._policeKitState = 'idle';
    for (const m of [this._spoiler, this._busShell, this._truckShell]) this._disposeObject(m);
    this._spoiler = this._busShell = this._truckShell = null;
    this._roadblock = null; this._policeHeli = null; this._police = [];
    this._event = null; this._missionBeam = null; this.vehicleMode = 'car'; this.spoilerOn = false;
    // getters must not report a live pursuit/mission after dispose (W1-13);
    // _syncPersisted above already saved the real wanted value
    this.wanted = 0; this._pursuitState = 'none'; this._peakHeat = 0;
    this._pursuitStartT = null; this._spotted = false; this._evadeT = 0;
    this._hitRunT = 0; this._hitRunPos = null; this._missionHoldT = 0;
    this.activeMission = null; this.missions = [];
  }
}
