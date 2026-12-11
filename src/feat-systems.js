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
import { mulberry32, inWater } from './world.js';
import { RAILWAY, RIVER } from './worlddef.js';
import { CARS } from './data.js';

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
  bustedDist: 8, bustedSecs: 3, wantedDecaySecs: 20, losSecs: 10, losDist: 150,
  rainCycleSecs: 600, rainDurationSecs: 60, rainDrops: 800,
  businessEarnPerMin: 10, businessDailyCap: 500, businessUpgradeCost: 500,
  priceDrift: 0.05, rushEverySecs: 900, rushDurationSecs: 180, rushExtraCars: 3,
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
    this._baseMax = 0; this._baseGrip = 0;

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
    this.toast(sub ? `${main} · ${sub}` : main);
  }
  getCoins() { return this.g.profile && typeof this.g.profile.money === 'number' ? this.g.profile.money : this._coinsInternal; }
  addCoins(n) {
    if (this.g.profile && typeof this.g.profile.money === 'number') this.g.profile.money = Math.max(0, Math.round(this.g.profile.money + n));
    else this._coinsInternal = Math.max(0, Math.round(this._coinsInternal + n));
    return this.getCoins();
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
      let rate = (100 / 1200) * (0.4 + 0.6 * speedFrac);
      if (car.nitroBoosting) rate *= SYSTEMS_TUNING.fuelNitroMult;
      this.fuel = Math.max(0, this.fuel - rate * dt);
      if (this.fuel <= 0 && !this._fuelEmpty) { this._fuelEmpty = true; this.toast('OUT OF FUEL — press R to refuel to 25%'); }
    }
    if (this.fuel <= 0) {
      // coast to a stop: no throttle, extra drag (applied after Car.update,
      // so it bites from the next frame on).
      if (car.input) car.input.throttle = 0;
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
        if (this.fuel >= 100) { this._refuelAt = null; this._fuelEmpty = false; this.toast('Tank full · 100% fuel'); }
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
    this._prevVf = 0; this._crashCd = 0; this._lastImpact = 0;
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
    let impact = 0;
    if (car.carHit > 0.5) impact = car.carHit;
    else if (drop > 8) impact = drop;
    else if (car.wallHit > 6) impact = car.wallHit;
    this._prevVf = car.vf;
    if (impact > 0 && this._crashCd <= 0) {
      this._crashCd = 0.5;
      this._lastImpact = impact;
      const add = Math.min(SYSTEMS_TUNING.damagePerCrashCap, impact / 2);
      this.damage = Math.min(100, this.damage + add);
      this._onCrash(impact);
      if (this.damage >= 100) this.toast('Damage 100% — visit the workshop (1975, 800)');
    }
    // apply the penalty from the captured base stats (never compounds).
    if (this._baseMax > 0 && car.stats) {
      car.stats.maxSpeed = this._baseMax * (1 - this.damage * SYSTEMS_TUNING.damageTopSpeedPerPoint);
      car.stats.grip = this._baseGrip * (1 - this.damage * SYSTEMS_TUNING.damageGripPerPoint);
    }
    // repair: within 25 m of the workshop AND speed < 2 m/s for 2 s -> 0 over 3 s
    const ws = SYSTEMS_FOOTPRINTS.workshop;
    if (dist2(car.pos.x, car.pos.z, ws.x, ws.z) < 25 && Math.abs(car.vf) < 2 && this.damage > 0) {
      this._repairT = (this._repairT || 0) + dt;
      if (this._repairT >= 2 && this._repairT - dt < 2) this.toast('REPAIRING...');
      if (this._repairT >= 2) {
        this.damage = Math.max(0, this.damage - (100 / 3) * dt);
        if (this.damage <= 0) { this.damage = 0; this._repairT = 0; this.toast('REPAIRED · damage 0% (free)'); }
      }
    } else this._repairT = 0;
  }

  // ------------------------------------------------------------ 3. POLICE
  _initPolice() {
    this.wanted = 0;
    this.reputation = 0;
    this._cleanT = 0; this._losT = 0; this._bustedT = 0;
    this._camCd = new Map(); this._cpCd = new Map();
    this._police = [];
    for (let i = 0; i < 2; i++) {
      const mesh = this._makePoliceMesh();
      this._group.add(mesh);
      this._police.push({ mesh, x: 1900 + i * 120, z: 1700 + i * 80, heading: 0, speed: 0, target: null, flash: 0, lightA: null, lightB: null });
      // light bar refs are stored on the mesh
      this._police[i].lightA = mesh.userData.lightA; this._police[i].lightB = mesh.userData.lightB;
    }
    this._hitRunT = 0; // investigation: extra police presence near the area
    this._hitRunPos = null;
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
    if (this.wanted >= 5) return;
    this.wanted = Math.min(5, this.wanted + n);
    this.reputation = Math.min(100, this.reputation + 3 * n);
    this._cleanT = 0;
    this._recordMemory(why);
    if (this.wanted >= 1) this.toast(`WANTED ${'★'.repeat(this.wanted)}${'☆'.repeat(5 - this.wanted)}`);
  }
  _fine(amount, label) {
    this.addCoins(-amount);
    this.toast(`${label} -${amount} coins`);
  }
  _nearestPoliceDist() {
    let best = Infinity;
    for (const p of this._police) best = Math.min(best, dist2(p.x, p.z, this.car.pos.x, this.car.pos.z));
    return best;
  }
  _updatePolice(dt) {
    const car = this.car;
    const speed = Math.abs(car.vf);
    const speedLimit = SYSTEMS_TUNING.cameraSpeedLimit;
    // speed cameras: W.traps from world.js (the gantry cameras in horizon.js)
    const traps = this.W.traps || [];
    for (const tr of traps) {
      if (dist2(car.pos.x, car.pos.z, tr.x, tr.z) < 15 && speed > speedLimit) {
        const last = this._camCd.get(tr.idx) || -99;
        if (this.t - last > 5) {
          this._camCd.set(tr.idx, this.t);
          this._raiseWanted(1, 'camera');
          this._fine(SYSTEMS_TUNING.cameraFine, 'SPEEDING FINE');
        }
      }
    }
    // police checkpoints: running through at > 10 m/s without slowing
    for (const cp of SYSTEMS_FOOTPRINTS.policeCheckpoints) {
      if (dist2(car.pos.x, car.pos.z, cp.x, cp.z) < 12 && speed > 10) {
        const last = this._cpCd.get(cp.id) || -99;
        if (this.t - last > 8) {
          this._cpCd.set(cp.id, this.t);
          this._raiseWanted(1, 'checkpoint');
          this._fine(SYSTEMS_TUNING.checkpointFine, 'CHECKPOINT FINE');
        }
      }
    }
    // hitting a traffic car: same crash trigger as damage, only when a
    // traffic car is within 6 m (traffic collision is what sets carHit).
    // Consume _lastImpact here so one crash raises wanted at most once.
    const li = this._lastImpact; this._lastImpact = 0;
    if (li > 1.5 && this._crashCd > 0.4) {
      const tr = this.g.traffic;
      if (tr && tr.cars) {
        for (const tc of tr.cars) {
          if (dist2(tc.pos.x, tc.pos.z, car.pos.x, car.pos.z) < 6) {
            this._raiseWanted(1, 'hit-traffic');
            this._hitRunT = 60; this._hitRunPos = { x: car.pos.x, z: car.pos.z };
            this.toast('HIT AND RUN — police converging on the area');
            break;
          }
        }
      }
    }
    // clean driving: -1 per 20 s under the limit with no violation
    if (speed < speedLimit && this.wanted > 0) {
      this._cleanT += dt;
      if (this._cleanT >= SYSTEMS_TUNING.wantedDecaySecs) {
        this._cleanT = 0; this.wanted = Math.max(0, this.wanted - 1);
        this.reputation = Math.max(0, this.reputation - 1);
        this.toast(`Wanted down to ${this.wanted}`);
      }
    } else this._cleanT = 0;
    // line of sight: no police car within 150 m for 10 s -> -1
    if (this.wanted > 0) {
      if (this._nearestPoliceDist() > SYSTEMS_TUNING.losDist) {
        this._losT += dt;
        if (this._losT >= SYSTEMS_TUNING.losSecs) {
          this._losT = 0; this.wanted = Math.max(0, this.wanted - 1);
          this.toast(`Lost the police · wanted ${this.wanted}`);
        }
      } else this._losT = 0;
    }
    if (this._hitRunT > 0) this._hitRunT -= dt;
    // police cars: patrol when wanted 0, chase when wanted >= 1
    const topSpeed = car.stats ? car.stats.maxSpeed : 60;
    for (let i = 0; i < this._police.length; i++) {
      const p = this._police[i];
      p.flash += dt;
      const on = Math.floor(p.flash * 4) % 2 === 0;
      if (p.lightA) p.lightA.material.emissiveIntensity = this.wanted > 0 && on ? 3 : 0.4;
      if (p.lightB) p.lightB.material.emissiveIntensity = this.wanted > 0 && !on ? 3 : 0.4;
      if (this.wanted >= 1) {
        // chase: steer at the player, capped at the player's top speed (beatable);
        // slow down when close so the car can hold position instead of overshooting
        const pd = dist2(p.x, p.z, car.pos.x, car.pos.z);
        const chaseSpeed = Math.min(topSpeed, 32 + this.wanted * 4, Math.max(6, pd * 1.2));
        this._steerToward(p, car.pos.x, car.pos.z, chaseSpeed, dt);
      } else {
        // patrol: pick a road sample far from the player, drive to it, repeat
        if (!p.target || dist2(p.x, p.z, p.target.x, p.target.z) < 20) {
          const s = this._randomRoadSample(car.pos.x, car.pos.z, 200);
          p.target = { x: s.p.x, z: s.p.z };
        }
        this._steerToward(p, p.target.x, p.target.z, 20, dt);
      }
      // second car converges on a hit-and-run area for 60 s (investigation)
      if (this._hitRunT > 0 && i === 1 && this._hitRunPos) {
        this._steerToward(p, this._hitRunPos.x, this._hitRunPos.z, 26, dt);
      }
      p.mesh.position.set(p.x, this._groundY(p.x, p.z) + 0.12, p.z);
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
    this.addCoins(-SYSTEMS_TUNING.bustedFine);
    const pr = SYSTEMS_FOOTPRINTS.prison;
    const s = this._roadSampleNear(pr.x, pr.z);
    if (this.car.place) this.car.place(pr.x, pr.z, s ? s.heading : 0, s ? s.p.y : 0);
    else { this.car.pos.set(pr.x, 0.12, pr.z); this.car.vf = 0; }
    this.toast(`BUSTED — ${SYSTEMS_TUNING.bustedFine} coin fine · released at the prison`);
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
  getMissions() { return this.missions.map(m => ({ ...m })); }
  getActiveMission() { return this.activeMission ? { ...this.activeMission } : null; }
  acceptMission(id) {
    const m = this.missions.find(x => x.id === id);
    if (!m || this.activeMission) return false;
    m.state = 'active'; m.timeLeft = m.timeLimit;
    this.activeMission = m;
    this.missions = this.missions.filter(x => x.id !== id);
    if (this._missionBeam) { this._group.remove(this._missionBeam); this._missionBeam = null; }
    this._missionBeam = makeBeamMesh(this.THREE, 0xffd23f, 70);
    // the beam marks the next target: the pickup for a taxi (the drop-off
    // only after the passenger is aboard — _updateMissions moves it there),
    // the destination for delivery / time-trial.
    const beamAt = m.type === 'taxi' ? m.start : m.end;
    this._missionBeam.position.set(beamAt.x, this._groundY(beamAt.x, beamAt.z), beamAt.z);
    this._group.add(this._missionBeam);
    this.toast(`Mission accepted: ${m.type} · ${m.dist} m · ${m.reward} coins · ${m.timeLimit}s`);
    return true;
  }
  completeMission() { // manual complete (debug / hook); normal path is arrival
    if (!this.activeMission) return false;
    return this._finishMission(true);
  }
  _finishMission(success) {
    const m = this.activeMission;
    if (!m) return false;
    if (this._missionBeam) { this._group.remove(this._missionBeam); this._missionBeam = null; }
    this.activeMission = null;
    if (success) {
      this.addCoins(m.reward);
      this.popup('MISSION COMPLETE', `+${m.reward} coins`);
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
    m.timeLeft -= dt;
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
    this._floodT = 0; this.flooded = false; this._floodUntil = 0;
    this._rainPts = null; this._rainVel = null;
    this._baseFog = null;
    this._floodSpots = [];
    this._floodMeshes = [];
    this._season = 'summer';
    this._snowline = 250;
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
    this._npcLines = {};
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
    const n = this.nearestNPC();
    if (!n) return false;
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
      const arm = p.mesh.getObjectByName('arm');
      if (arm) arm.rotation.z = p.wave && dCar < 20 ? -2.4 : 0;
    }
    // static NPCs idle-sway (cheap: a slow rotation wobble)
    for (const n of this.npcs) n.mesh.rotation.y += Math.sin(this.t * 0.5 + n.x) * 0.0004;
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
  _railPointAt(s) {
    const tr = this._train;
    const pts = tr.pts, cum = tr.cum;
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < s) i++;
    const segLen = cum[i + 1] - cum[i] || 1;
    const u = clamp((s - cum[i]) / segLen, 0, 1);
    const x = pts[i][0] + (pts[i + 1][0] - pts[i][0]) * u;
    const z = pts[i][1] + (pts[i + 1][1] - pts[i][1]) * u;
    const heading = Math.atan2(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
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
      const p = this._railPointAt(Math.max(0, tr.s - i * 12 * tr.dir));
      const car = tr.cars[i];
      // over the river bridge the train rides at deck (bank) height, not
      // down through the river bed with the terrain
      let gy = this._groundY(p.x, p.z);
      if (inWater(p.x, p.z)) {
        const sx = Math.sin(p.heading) * 22, sz = Math.cos(p.heading) * 22;
        gy = Math.max(gy, this._groundY(p.x + sx, p.z + sz) + 0.5, this._groundY(p.x - sx, p.z - sz) + 0.5);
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
    const rotor = this._heli.getObjectByName('rotor');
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
      this.toast('Drive to the Bus Terminal (1750, 2100) to switch vehicle');
      return false;
    }
    const order = ['car', 'bus', 'truck'];
    const next = order[(order.indexOf(this.vehicleMode) + 1) % order.length];
    this._setVehicleMode(next);
    return true;
  }
  _setVehicleMode(mode) {
    const car = this.car;
    if (!this._savedStats) this._savedStats = { ...car.stats };
    if (!this._busShell) {
      this._busShell = this._makeShell(0x2f7bff, 11);
      this._truckShell = this._makeShell(0xc8102e, 7);
      car.mesh.add(this._busShell); car.mesh.add(this._truckShell);
    }
    this.vehicleMode = mode;
    this._busShell.visible = mode === 'bus';
    this._truckShell.visible = mode === 'truck';
    if (mode === 'car') {
      Object.assign(car.stats, this._savedStats);
      // damage penalty re-applies from base on the next damage update
      this.toast('Back in your car');
    } else if (mode === 'bus') {
      car.stats.maxSpeed = 45; car.stats.accel = 10;
      this.toast('Driving the bus · B again for the truck');
    } else {
      car.stats.maxSpeed = 42; car.stats.accel = 9;
      this.toast('Driving the truck · B again for your car');
    }
    // keep the damage base in sync so returning to the car restores it
    if (mode === 'car') { this._baseMax = this._savedStats.maxSpeed; this._baseGrip = this._savedStats.grip; }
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
      const wing = boxMesh(T, 1.7, 0.08, 0.45, 0x111111); wing.position.set(0, 1.05, -2.1); g.add(wing);
      for (const sx of [-0.6, 0.6]) {
        const strut = boxMesh(T, 0.08, 0.35, 0.08, 0x111111);
        strut.position.set(sx, 0.85, -2.1); g.add(strut);
      }
      car.mesh.add(g);
      this._spoiler = g;
    }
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
      this._baseFog = { near: this.scene.fog.near, far: this.scene.fog.far };
    }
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
      this.deer.push({ mesh: g, x, z, heading: this.rng() * Math.PI * 2, fleeT: 0, grazeT: this.rng() * 4 });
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
      const cones = [];
      for (let i = -3; i <= 3; i++) {
        const cone = new T.Mesh(new T.ConeGeometry(0.35, 0.9, 8),
          new T.MeshStandardMaterial({ color: 0xff6b1a, emissive: 0xff6b1a, emissiveIntensity: 0.25 }));
        cone.position.set(s.n.x * (s.hw * 0.5) + s.t.x * i * 6, 0.45, s.n.z * (s.hw * 0.5) + s.t.z * i * 6);
        g.add(cone); cones.push(cone);
      }
      const barrier = boxMesh(T, s.hw, 1.1, 0.3, 0xf5f5f5);
      barrier.position.set(s.n.x * (s.hw * 0.5), 0.6, s.n.z * (s.hw * 0.5));
      g.add(barrier);
      const sign = boxMesh(T, 2.2, 1.2, 0.1, 0xffd23f);
      sign.position.set(-s.n.x * (s.hw + 2), 1.4, -s.n.z * (s.hw + 2));
      g.add(sign);
      g.position.set(s.p.x, s.p.y + 0.1, s.p.z);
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
      if (d.life <= 0) { this._group.remove(d.mesh); this._debris.splice(i, 1); }
    }
    for (let i = this._smoke.length - 1; i >= 0; i--) {
      const s = this._smoke[i];
      s.life -= dt;
      const k = 1 - s.life / s.max;
      s.mesh.scale.setScalar(1 + k * 4);
      s.mesh.material.opacity = 0.5 * (1 - k);
      if (s.life <= 0) { this._group.remove(s.mesh); this._smoke.splice(i, 1); }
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
    const rush = phase < SYSTEMS_TUNING.rushDurationSecs;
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
    cross.position.set(0, 1.8, 1.25); g.add(cross);
    const cross2 = boxMesh(T, 0.3, 1.2, 0.1, kind === 'fire' ? 0xffffff : 0xc8102e);
    cross2.position.set(0, 1.8, 1.25); g.add(cross2);
    this._group.add(g);
    const s = this._roadSampleNear(this.car.pos.x + 120, this.car.pos.z);
    const start = s ? { x: s.p.x, z: s.p.z } : { x: this.car.pos.x + 120, z: this.car.pos.z };
    this._emerg = { mesh: g, kind, x: start.x, z: start.z, heading: 0, state: 'drive', t: 0, target: { x: this.car.pos.x, z: this.car.pos.z } };
    this.toast(`${kind === 'fire' ? 'Fire truck' : 'Ambulance'} dispatched to the crash`);
  }
  _updateEmergency(dt) {
    this._emergCd -= dt;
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
      if (e.t > 15) { this._group.remove(e.mesh); this._emerg = null; return; }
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
    this.toast(`Bought ${b.name} for ${b.price} coins · earns ${SYSTEMS_TUNING.businessEarnPerMin} coins/min`);
    return { ok: true };
  }
  upgradeBusiness(id) {
    const b = this.businesses.find(x => x.id === id);
    if (!b || !b.owned || b.upgraded) return { ok: false, reason: 'Cannot upgrade' };
    if (this.getCoins() < SYSTEMS_TUNING.businessUpgradeCost) return { ok: false, reason: 'Not enough coins' };
    this.addCoins(-SYSTEMS_TUNING.businessUpgradeCost);
    b.upgraded = true;
    this.toast(`${b.name} upgraded · earnings doubled`);
    return { ok: true };
  }
  _updateBusinesses(dt) {
    this._dayT += dt;
    if (this._dayT >= 86400) { this._dayT = 0; for (const b of this.businesses) b.earnedToday = 0; }
    for (const b of this.businesses) {
      if (!b.owned || b.earnedToday >= SYSTEMS_TUNING.businessDailyCap) continue;
      const rate = SYSTEMS_TUNING.businessEarnPerMin * (b.upgraded ? 2 : 1) / 60;
      const earn = Math.min(rate * dt, SYSTEMS_TUNING.businessDailyCap - b.earnedToday);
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
      // cleared after the player passes (despawn when > 100 m behind)
      const dx = this._event.x - car.pos.x, dz = this._event.z - car.pos.z;
      const ahead = dx * Math.sin(car.heading) + dz * Math.cos(car.heading);
      if (dist2(this._event.x, this._event.z, car.pos.x, car.pos.z) > 100 && ahead < 0) {
        this._group.remove(this._event.mesh); this._event = null;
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
    const s = this.W.samples[Math.min(this.W.samples.length - 1, Math.max(0, car.trackIdx + Math.round(ahead / this.W.spacing)))];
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
    this._event = { mesh: g, kind, x: g.position.x, z: g.position.z, roadId: road.id };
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
  getHudData() {
    return {
      fuel: this.getFuel(), damage: this.getDamage(), wanted: this.wanted,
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
  update(dt, t) {
    if (!dt || dt <= 0) dt = 0.016;
    dt = Math.min(dt, 0.1);
    this.t += dt;
    const car = this.car;
    if (!this._baseMax && car.stats) {
      this._baseMax = car.stats.maxSpeed;
      this._baseGrip = car.stats.grip;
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
    if (this._slowT >= 0.25) { const sdt = this._slowT; this._slowT = 0; this._updatePrices(sdt); this._updateCongestion(sdt); }
  }

  dispose() {
    if (this.scene) this.scene.remove(this._group);
  }
}
