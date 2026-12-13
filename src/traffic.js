// Ambient traffic for Free Roam: kinematic cars that follow the road network in
// their lane, slow for corners, queue behind each other and the player, pick a
// turn at junctions, and are recycled as the player moves on.
import * as THREE from 'three';
import { buildCarLOD, setBrakeLights, disposeCarMesh } from './carmodels.js';
import { trafficReady, trafficSpeedFactor, TRAFFIC_CARS, carWheelRadius } from './glbcars.js';
import { mulberry32 } from './world.js';
import { specOf, contact, resolve, applyToCar, carBody } from './crash.js';

/** Highways and main roads have two lanes each way. */
const multiLane = (road) => road.kind === 'highway' || road.kind === 'road';

// Everyday roster bodies only (van, pickup, rally hatch, muscle coupe,
// roadster, patrol sedan): the limo, monster truck, buggy, supercar,
// hypercar and formula car stay player-only. All roster cars now have
// procedural spinning wheels and mask paint, so they work in traffic
// exactly like the dedicated traffic GLBs.
const SHAPES = ['pony', 'raiden', 'classic', 'muscle', 'raiden', 'pony', 'classic', 'mamba', 'muscle', 'rally'];
/** Real GLB traffic vehicles (Polyfork, CC BY 4.0 + Kenney, CC0): town cars, a cab, a police cruiser, a bus, a truck, an SUV and a van. Bus/truck are rarer (one entry each). */
const TRAFFIC_SHAPES = ['townCar', 'yellowCab', 'police', 'townCar', 'yellowCab', 'deliveryTruck', 'suvLuxury', 'van', 'townCar', 'cityBus'];
const COLORS = [0xd9d9df, 0x2b2e36, 0x8c939e, 0xb52a2a, 0x1f4e9c, 0xe6e6e6, 0x3f3f46, 0x6c8f3a, 0xc27a1a, 0x00e5c7];
const KIND_SPEED = { highway: 29, road: 22, lane: 17, dirt: 12, street: 13 };
const SPAWN_MIN = 200, SPAWN_MAX = 520, DESPAWN = 640;

export class Traffic {
  /** @param {import('./horizon.js').Horizon} hz */
  constructor(hz, count) {
    this.hz = hz; this.W = hz.world;
    this.count = count;
    this.cars = [];
    this.group = new THREE.Group();
    hz.scene.add(this.group);
    this.rand = mulberry32(1337);
    this.pool = [];
    this.nearMissCd = 0;
    this.knocks = 0;
  }

  /** Right-hand lane offset (metres along the left normal) for a road and travel direction. */
  laneFor(road, dir, slot = 0) {
    const hw = road.width / 2;
    const k = multiLane(road) ? (slot ? 0.74 : 0.28) : 0.5;
    return -dir * hw * k;
  }

  _spawn() {
    const W = this.W, p = this.hz.car.pos;
    for (let tries = 0; tries < 60; tries++) {
      const idx = Math.floor(this.rand() * W.count);
      const s = W.samples[idx];
      const d = Math.hypot(s.p.x - p.x, s.p.z - p.z);
      if (d < SPAWN_MIN || d > SPAWN_MAX) continue;
      const road = W.roadOf(idx);
      if (road.kind === 'dirt' && this.rand() < 0.7) continue;
      if (!road.closed && (s.li < 30 || s.li > road.n - 30)) continue;
      // keep a gap from other traffic
      if (this.cars.some(c => Math.hypot(c.pos.x - s.p.x, c.pos.z - s.p.z) < 25)) continue;
      const dir = this.rand() < 0.5 ? 1 : -1;
      const car = this.pool.pop() || this._makeCar();
      car.road = road; car.dir = dir; car.s = s.li; car.slot = multiLane(road) && this.rand() < 0.4 ? 1 : 0;
      car.lane = this.laneFor(road, dir, car.slot); car.lat = car.lane;
      car.speed = KIND_SPEED[road.kind] * (0.8 + this.rand() * 0.2) * car.speedFactor; car.cruise = KIND_SPEED[road.kind] * (0.85 + this.rand() * 0.25) * car.speedFactor;
      car.brake = false; car.heading = s.heading + (dir < 0 ? Math.PI : 0); car.lastJunction = -1; car.lastJunctionRoad = null; car.lastJunctionOther = -1; car.knock = null;
      car.mesh.visible = true;
      this._placeMesh(car);
      this.cars.push(car);
      return true;
    }
    return false;
  }

  _makeCar() {
    // About half the traffic is a dedicated GLB vehicle (town car, cab,
    // police, bus, truck, SUV, van); the rest is everyday roster bodies.
    // A traffic shape is only picked once its template is loaded, so a slow
    // preload degrades to the old mix instead of a missing car.
    let shape;
    if (this.rand() < 0.55) {
      const ready = TRAFFIC_SHAPES.filter((s) => trafficReady(s));
      shape = ready.length ? ready[Math.floor(this.rand() * ready.length)] : SHAPES[Math.floor(this.rand() * SHAPES.length)];
    } else {
      shape = SHAPES[Math.floor(this.rand() * SHAPES.length)];
    }
    const color = COLORS[Math.floor(this.rand() * COLORS.length)];
    // full detail up close; one draw call per car beyond CAR_LITE_FROM metres (the renderer picks per frame)
    let mesh = buildCarLOD(shape, color, this.hz.quality);
    if (!mesh.userData.wheels?.length) {
      // A car with no spinning wheels (procedural stand-in before its GLB
      // landed is fine, it has wheels; this guards any future frozen-wheel
      // shape) would drive wrong: use a dedicated traffic vehicle instead.
      const ready = TRAFFIC_SHAPES.filter((s) => trafficReady(s));
      if (ready.length) {
        shape = ready[Math.floor(this.rand() * ready.length)];
        disposeCarMesh(mesh);   // substituted: free the abandoned car's per-car materials
        mesh = buildCarLOD(shape, color, this.hz.quality);
      }
    }
    this.group.add(mesh);
    // id is read by horizon.js as the crowd-audio voice key ('tr'+id) —
    // not dead, despite W1-12's grep; front/steer were and are gone.
    this.nextId = (this.nextId || 0) + 1;
    // wheelR per shape (bus 0.5, truck 0.45, traffic cars 0.34, roster
    // bodies their measured radius, procedural 0.36): a fixed 0.36 spun
    // bus wheels ~39% too fast (W1-13)
    return { id: this.nextId, mesh, pos: new THREE.Vector3(), wheels: mesh.userData.wheels, brakeLights: mesh.userData.brakeLights, spin: 0, crash: specOf(shape, 150), knock: null, speedFactor: trafficSpeedFactor(shape), wheelR: TRAFFIC_CARS[shape]?.wheelR ?? carWheelRadius(shape) ?? 0.36 };
  }

  _recycle(car) {
    car.mesh.visible = false;
    this.pool.push(car);
  }

  /** World position/heading for a car from its road parameter and lateral offset. */
  _placeMesh(car, dt = 1 / 60) {
    const W = this.W, road = car.road;
    const N = road.n;
    let f = car.s;
    if (road.closed) f = ((f % N) + N) % N; else f = Math.max(0, Math.min(N - 1, f));
    const i0 = Math.floor(f), u = f - i0;
    const a = W.samples[road.i0 + i0], b = W.samples[W.roadWrap(road, road.i0 + i0 + 1, true)];
    const px = a.p.x + (b.p.x - a.p.x) * u, pz = a.p.z + (b.p.z - a.p.z) * u, py = a.p.y + (b.p.y - a.p.y) * u;
    const nx = a.n.x + (b.n.x - a.n.x) * u, nz = a.n.z + (b.n.z - a.n.z) * u;
    const tilt = a.yl !== undefined ? W.surfaceAt(a, car.lat) - a.p.y : 0;   // junctions: lie on the major road
    car.pos.set(px + nx * car.lat, py + tilt + road.yOff + 0.02, pz + nz * car.lat);
    let h = Math.atan2(a.t.x, a.t.z) + (car.dir < 0 ? Math.PI : 0);
    // steer visually toward the lane change
    const dLat = (car.lane - car.lat) * car.dir;
    h += Math.max(-0.35, Math.min(0.35, dLat * 0.25));
    let dh = h - car.heading;
    dh = ((dh + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    // per-second smoothing (0.3/frame at 60 fps), not per-frame: refresh-rate independent
    car.heading += dh * (1 - Math.exp(-21.4 * dt));
    car.heading = ((car.heading + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    const slope = (a.slope + (b.slope - a.slope) * u) * car.dir;
    car.mesh.position.copy(car.pos);
    car.mesh.rotation.set(-Math.atan(slope), car.heading, 0, 'YXZ');
  }

  update(dt) {
    const W = this.W, player = this.hz.car;
    const pp = player.pos;
    // population
    for (let i = this.cars.length - 1; i >= 0; i--) {
      const c = this.cars[i];
      if (Math.hypot(c.pos.x - pp.x, c.pos.z - pp.z) > DESPAWN) { this._recycle(c); this.cars.splice(i, 1); }
    }
    // Back off after a failed spawn frame instead of rescanning 60 tries
    // per frame forever when the player is far from any spawnable road.
    this.spawnCd = Math.max(0, (this.spawnCd || 0) - dt);
    let spawnBudget = this.spawnCd > 0 ? 0 : 2;
    while (this.cars.length < this.count && spawnBudget-- > 0) if (!this._spawn()) { this.spawnCd = 0.5; break; }

    const playerRoad = W.roadOf(player.trackIdx);
    const playerLat = W.lateral(pp, player.trackIdx);
    const playerLi = W.samples[player.trackIdx].li;
    const playerOnRoad = Math.abs(playerLat) < W.samples[player.trackIdx].hw + 1.5;

    for (let i = this.cars.length - 1; i >= 0; i--) {
      const car = this.cars[i];
      if (car.knock) { this._knocked(car, dt); continue; }
      const road = car.road, N = road.n, sp = W.spacing;
      // target speed: cruise, limited by curvature ahead
      let target = car.cruise;
      const lookM = 12 + car.speed * 2.2;
      let maxCurv = 0;
      for (let m = 4; m < lookM; m += 8) {
        const idx = W.roadWrap(road, road.i0 + Math.round(car.s) + car.dir * Math.round(m / sp), true);
        maxCurv = Math.max(maxCurv, Math.abs(W.samples[idx].curv));
      }
      if (maxCurv > 1e-4) target = Math.min(target, Math.sqrt(3.2 / maxCurv));
      // queue behind traffic in the same lane and direction
      for (const o of this.cars) {
        if (o === car) continue;
        let ds, oSpeed;
        if (o.knock) {
          // A wreck's s/lane are frozen where it was hit; queue behind where
          // it actually slid to, not behind the ghost of its old lane slot.
          const dx = o.pos.x - car.pos.x, dz = o.pos.z - car.pos.z;
          const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
          ds = dx * fx + dz * fz;
          if (Math.abs(dx * -fz + dz * fx) > 2.6) continue;
          oSpeed = 0;
        } else {
          if (o.road !== road || o.dir !== car.dir || Math.abs(o.lat - car.lat) > 2) continue;
          ds = (o.s - car.s) * car.dir * sp;
          if (road.closed) { const L = N * sp; ds = ((ds % L) + L) % L; }
          oSpeed = o.speed;
        }
        if (ds > 0 && ds < 45) {
          const gap = 7 + car.speed * 0.9;
          if (ds < gap) target = Math.min(target, ds < 6 ? 0 : oSpeed * 0.9);
          else target = Math.min(target, oSpeed + (ds - gap) * 0.3);
        }
      }
      // the player ahead in our lane
      if (playerOnRoad && playerRoad === road && Math.abs(playerLat - car.lat) < 2.6) {
        let ds = (playerLi - car.s) * car.dir * sp;
        if (road.closed) { const L = N * sp; ds = ((ds % L) + L) % L; }
        if (ds > 0 && ds < 40) {
          const along = player.vel.x * Math.sin(car.heading) + player.vel.z * Math.cos(car.heading);
          target = Math.min(target, ds < 9 ? 0 : Math.max(0, along) + (ds - 9) * 0.4);
        }
      }
      // accelerate / brake
      const dv = target - car.speed;
      car.speed += Math.max(-9 * dt, Math.min(2.8 * dt, dv));
      car.brake = dv < -1.5;
      if (car.speed < 0) car.speed = 0;
      // lane change easing
      car.lat += Math.max(-3 * dt, Math.min(3 * dt, car.lane - car.lat));
      // advance
      const prevS = car.s;
      car.s += (car.dir * car.speed * dt) / sp;
      // Forget the last junction once well past it, or a declined turn on a
      // closed road suppresses that junction on every later lap. The memory
      // is road-qualified (W1-11): a bare li also suppressed an unrelated
      // junction on the new road that happened to share the li.
      if (car.lastJunction >= 0 && car.lastJunctionRoad === road) {
        let dj = Math.abs(((car.s % N) + N) % N - car.lastJunction);
        if (road.closed) dj = Math.min(dj, N - dj);
        if (dj > 20) { car.lastJunction = -1; car.lastJunctionRoad = null; car.lastJunctionOther = -1; }
      }
      // junctions: maybe turn onto the crossing road
      for (const j of W.roadJunctions[W.samples[road.i0].road]) {
        // Wrap-aware crossing on closed roads: a junction at li=0 is crossed
        // from s=N-eps to N+eps, which prevS < 0 could never satisfy. A car
        // spawned/rejoined exactly ON the junction (off 0, no junction
        // memory) counts as passing it on its first moving frame (W1-11).
        let passed;
        if (road.closed) {
          const prevN = ((prevS % N) + N) % N;
          const travelled = Math.abs(car.s - prevS);
          const off = car.dir > 0 ? ((j.li - prevN) % N + N) % N : ((prevN - j.li) % N + N) % N;
          passed = travelled > 0 && off <= travelled && (off > 0 || car.lastJunction < 0 || car.lastJunction === j.li);
        } else {
          const exactStart = prevS === j.li && (car.lastJunction < 0 || car.lastJunction === j.li);
          passed = car.dir > 0 ? ((prevS < j.li && car.s >= j.li) || (exactStart && car.s > j.li))
            : ((prevS > j.li && car.s <= j.li) || (exactStart && car.s < j.li));
        }
        if (!passed) continue;
        if (car.lastJunction === j.li && car.lastJunctionRoad === road && car.lastJunctionOther === j.other) continue;
        car.lastJunction = j.li; car.lastJunctionRoad = road; car.lastJunctionOther = j.other;
        let turned = false;
        if (this.rand() < 0.4) {
          const other = W.samples[j.other], oroad = W.roadOf(j.other);
          if (oroad.closed || (other.li > 25 && other.li < oroad.n - 25)) {
            car.road = oroad; car.s = other.li; car.dir = this.rand() < 0.5 ? 1 : -1;
            car.slot = multiLane(oroad) && this.rand() < 0.4 ? 1 : 0;
            car.lane = this.laneFor(oroad, car.dir, car.slot); car.lat = car.lat * 0.5 + car.lane * 0.5;
            car.cruise = KIND_SPEED[oroad.kind] * (0.85 + this.rand() * 0.25) * car.speedFactor;
            car.speed = Math.min(car.speed, 9);
            // remember the crossing on the NEW road so it does not turn
            // straight back; `other` names the sample we came from
            car.lastJunction = other.li; car.lastJunctionRoad = oroad; car.lastJunctionOther = road.i0 + j.li;
            turned = true;
          }
        }
        // turned: the junction list belongs to the old road, stop. Declined:
        // keep scanning — a second junction at the same/adjacent li (multi-
        // road crossing) is still in reach this frame and behind prevS the
        // next (W1-11); the memory above stops re-rolling this one.
        if (turned) break;
      }
      // On a closed road the position wraps in _placeMesh but car.s itself
      // never did: after the first lap car.s > N and the junction test above
      // (j.li < N) could never pass again, so traffic stopped turning at
      // junctions. Wrap after the test, so a lap behaves like the first one.
      // Re-read the road: a junction turn above may have switched it, and
      // wrapping/recycling the new s against the OLD road teleported the car
      // along its new road or recycled it on the spot at the junction.
      const cur = car.road;
      if (cur.closed) car.s = ((car.s % cur.n) + cur.n) % cur.n;
      // off the end of an open road: recycle
      if (!cur.closed && (car.s < 2 || car.s > cur.n - 3)) { this._recycle(car); this.cars.splice(i, 1); continue; }
      this._placeMesh(car, dt);
      // wheels & lights
      car.spin += (car.speed / (car.wheelR || 0.36)) * dt;
      for (const w of car.wheels) w.rotation.x = car.spin;
      setBrakeLights(car.brakeLights, car.brake);
    }
    this._collidePlayer(dt);
    this._collideKnocked();
  }

  /** A car sliding out of control hits the traffic around it: pile-ups. */
  _collideKnocked() {
    for (const a of this.cars) {
      if (!a.knock) continue;
      for (const b of this.cars) {
        if (b === a || (b.knock && b.knockId < a.knockId)) continue;
        if (Math.abs(a.pos.y - b.pos.y) >= 3) continue; // different level: no crash through a deck (W1-2)
        const A = this._body(a, this._bodyA || (this._bodyA = {})), B = this._body(b, this._bodyB || (this._bodyB = {}));
        const hit = contact(A, B);
        if (!hit) continue;
        const r = resolve(A, B, hit);
        a.pos.x = A.x; a.pos.z = A.z;
        if (!r) { this._syncSeparated(b, B); continue; }
        Object.assign(a.knock, { vx: A.vx, vz: A.vz, w: A.w, rest: 0 });
        this._knock(b, B, r);
      }
    }
  }

  /**
   * The player and traffic crash as rigid bodies (crash.js): both cars' mass, where they
   * touch and how fast they close decide the new speeds and spins. A traffic car that is
   * hit stops driving its lane and slides free (knocked) until it comes to rest, then
   * pulls back into traffic. Close passes without a touch give near-miss XP.
   */
  _collidePlayer(dt) {
    const player = this.hz.car;
    this.nearMissCd -= dt;
    const P = carBody(player, this._bodyP || (this._bodyP = {})); // resolve() keeps it in step with the player
    for (const c of this.cars) {
      if (Math.abs(player.pos.y - c.pos.y) >= 3) continue; // flyover deck between us: no contact, no near-miss (W1-2)
      const dx = player.pos.x - c.pos.x, dz = player.pos.z - c.pos.z;
      // Gate on the bodies' reach, not a fixed 6 m: a bus (hl 5.5) touches a
      // long player car at ~8.3 m centre distance, long before 6 m.
      const reach = P.hl + c.crash.hl + 1;
      if (dx * dx + dz * dz > reach * reach) continue;
      const T = this._body(c, this._bodyT || (this._bodyT = {}));
      const hit = contact(P, T);
      if (hit) {
        const r = resolve(P, T, hit);
        player.pos.x = P.x; player.pos.z = P.z;
        if (!r) { this._syncSeparated(c, T); continue; } // separating: T was still pushed out of overlap
        applyToCar(player, P, r.dvA, r.dwA);
        this._knock(c, T, r);
      } else if (this.nearMissCd <= 0 && player.speed > 18 && !c.knock && Math.hypot(dx, dz) < 4.2) {
        const rel = Math.hypot(player.vel.x - Math.sin(c.heading) * c.speed, player.vel.z - Math.cos(c.heading) * c.speed);
        if (rel > 12) { this.nearMissCd = 1.5; this.hz.nearMiss(); }
      }
    }
  }

  /** A traffic car as a crash body: driving its lane, or sliding free after a hit. */
  _body(c, out) {
    const k = c.knock, S = c.crash;
    const b = out || {};
    b.x = c.pos.x; b.z = c.pos.z; b.h = c.heading;
    b.vx = k ? k.vx : Math.sin(c.heading) * c.speed; b.vz = k ? k.vz : Math.cos(c.heading) * c.speed;
    b.w = k ? k.w : 0; b.m = S.m; b.I = S.I; b.hl = S.hl; b.hw = S.hw;
    return b;
  }

  /** Write a resolve() separation back to a traffic car. A driving car's pos
   * is recomputed from s/lat every frame, so the push must move s/lat too or
   * it is erased next frame and the overlap re-triggers forever. */
  _syncSeparated(c, T) {
    const dx = T.x - c.pos.x, dz = T.z - c.pos.z;
    c.pos.x = T.x; c.pos.z = T.z;
    if (c.knock || (!dx && !dz)) return;
    const W = this.W, road = c.road;
    const samp = W.samples[W.roadWrap(road, road.i0 + Math.round(c.s), true)];
    c.s += (dx * samp.t.x + dz * samp.t.z) / W.spacing;
    c.lat += dx * samp.n.x + dz * samp.n.z;
    c.lat = Math.max(-samp.hw - 2, Math.min(samp.hw + 2, c.lat));
    if (road.closed) c.s = ((c.s % road.n) + road.n) % road.n;
    else c.s = Math.max(2, Math.min(road.n - 3, c.s));
  }

  _knock(c, T, r) {
    if (c.knock) { c.pos.x = T.x; c.pos.z = T.z; Object.assign(c.knock, { vx: T.vx, vz: T.vz, w: T.w, rest: 0 }); return; }
    // a nudge at parking speed: it just brakes; anything harder knocks it out of its lane
    if (r.dvB < 1.2 && r.dwB < 0.3) { this._syncSeparated(c, T); c.speed = Math.max(0, T.vx * Math.sin(c.heading) + T.vz * Math.cos(c.heading)); return; }
    c.pos.x = T.x; c.pos.z = T.z;
    c.knock = { vx: T.vx, vz: T.vz, w: T.w, rest: 0, idx: this.W.roadWrap(c.road, c.road.i0 + Math.round(c.s), true) };
    c.knockId = ++this.knocks;
    c.speed = 0; c.brake = true;
    setBrakeLights(c.brakeLights, true);
  }

  /**
   * A knocked car slides on its tyres: its velocity splits into rolling (along the nose,
   * slowed by the driver braking, ~6 m/s²) and sideways scrub (tyres sliding, ~8 m/s²),
   * while yaw friction bleeds off the spin. Once it has been at rest for a moment it
   * rejoins the nearest lane, facing whichever way it ended up pointing.
   */
  _knocked(car, dt) {
    const W = this.W, k = car.knock;
    const fx = Math.sin(car.heading), fz = Math.cos(car.heading);
    let vf = k.vx * fx + k.vz * fz, vr = k.vx * -fz + k.vz * fx;
    vf -= Math.sign(vf) * Math.min(Math.abs(vf), 6 * dt);
    vr -= Math.sign(vr) * Math.min(Math.abs(vr), 8 * dt);
    k.vx = fx * vf - fz * vr; k.vz = fz * vf + fx * vr;
    k.w -= Math.sign(k.w) * Math.min(Math.abs(k.w), (1.6 + 0.6 * Math.abs(k.w)) * dt);
    car.pos.x += k.vx * dt; car.pos.z += k.vz * dt;
    car.heading -= k.w * dt;
    car.heading = ((car.heading + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
    k.idx = W.nearestIndex(car.pos, k.idx);
    // AUD4-LOW-03: the road mesh is raised by road.yOff (world.js), so a
    // knocked car must sit on the raised road, not the terrain height.
    const kRoad = W.roadOf(k.idx);
    car.pos.y = W.heightAtPos(car.pos, k.idx) + (kRoad ? kRoad.yOff : 0) + 0.02;
    car.mesh.position.copy(car.pos);
    car.mesh.rotation.set(0, car.heading, 0, 'YXZ');
    car.spin += (vf / (car.wheelR || 0.36)) * dt;
    for (const w of car.wheels) w.rotation.x = car.spin;
    const still = Math.hypot(k.vx, k.vz) < 0.4 && Math.abs(k.w) < 0.15;
    k.rest = still ? k.rest + dt : 0;
    if (k.rest < 1.6) return;
    // back into traffic on the nearest road, in the lane for the way it is facing
    const s = W.samples[k.idx], road = W.roadOf(k.idx);
    const dir = (fx * s.t.x + fz * s.t.z) >= 0 ? 1 : -1;
    car.road = road; car.dir = dir; car.s = s.li; car.slot = 0;
    car.lane = this.laneFor(road, dir, 0);
    car.lat = Math.max(-s.hw - 2, Math.min(s.hw + 2, W.lateral(car.pos, k.idx)));
    car.cruise = KIND_SPEED[road.kind] * (0.85 + this.rand() * 0.25) * car.speedFactor;
    car.lastJunction = -1; car.lastJunctionRoad = null; car.lastJunctionOther = -1; car.speed = 0; car.knock = null;
    if (!road.closed && (s.li < 4 || s.li > road.n - 5)) { car.s = Math.max(4, Math.min(road.n - 5, s.li)); }
  }
}
