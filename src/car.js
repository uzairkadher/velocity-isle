import * as THREE from 'three';
import { buildCarMesh, buildCarLOD, setBrakeLights } from './carmodels.js';

const WHEEL_R = 0.36;
const WHEELBASE = 2.6;
const clamp = THREE.MathUtils.clamp;

// nitro boost: while held, top speed x1.25 and acceleration x1.6; the meter
// drains in 6 s of boost and refills in 12 s, and re-arms only at 25%
const NITRO_TOP = 1.25, NITRO_ACCEL = 1.6, NITRO_DRAIN = 6, NITRO_REFILL = 12, NITRO_REARM = 0.25;

/** Slide-regime tyre tuning (see Car.update). Forces are accelerations as fractions of grip lateral-g. */
const DRIFT = {
  muF: 0.55,      // front axle lateral limit
  peakF: 0.2,     // front slip angle (rad) at which it saturates
  rearHb: 0.2,    // rear axle limit with the handbrake on
  rearOff: 0.5,   // rear limit while sliding, throttle off
  rearOn: 0.36,   // rear limit while sliding, full throttle (power-over holds the drift)
  peakR: 0.1,     // rear slip angle (rad) at which it saturates
  bite: 4,        // how fast the rear bites again past `biteAt` rad of rear slip (self-limits the angle)
  biteAt: 0.35,
  yawDamp: 1.2,   // yaw-rate damping (1/s)
  align: 1,       // restoring yaw toward the velocity direction (rad/s^2 per rad of slip)
  assist: 0.7,    // counter-steer assist: fraction of the front slip the fronts follow by themselves
  hold: 5,        // while a drift is held: pull toward the target drift angle (rad/s^2 per rad)
};

export class Car {
  /**
   * @param {object} o
   * @param {string} o.name
   * @param {number} o.color
   * @param {object} o.stats   effective stats {maxSpeed, accel, grip, turn, brake}
   * @param {string} o.shape   model id from carmodels.js (e.g. 'classic', 'super', 'formula')
   * @param {boolean} o.isPlayer
   * @param {number} o.playerIndex
   * @param {string} [o.quality] 'high' | 'low' mesh detail
   */
  constructor(o) {
    this.name = o.name;
    this.color = o.color;
    this.stats = o.stats;
    this.shape = o.shape || 'classic';
    this.isPlayer = !!o.isPlayer;
    this.playerIndex = o.playerIndex ?? -1;
    this.aiSkill = o.aiSkill ?? 1;

    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.vel = new THREE.Vector3();
    this.vf = 0; // forward speed
    this.vr = 0; // lateral speed (positive = sliding right)
    this.yawRate = 0;
    this.pitch = 0;         // road pitch under the car (radians, nose-up positive)
    this.latAccel = 0;      // smoothed lateral acceleration (for body roll)
    this.longAccel = 0;     // smoothed longitudinal acceleration (for pitch)
    this.steer = 0;          // smoothed steering [-1,1]
    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
    this.nitro = 1;        // nitro meter, 0..1 (full at spawn); drains while boosting, refills when idle
    this.nitroBoosting = false;   // true while the boost is actually pushing the car
    this.nitroLocked = false;     // set when the meter runs dry; re-arms only at 25% full
    this.offroad = false;
    this.drifting = false;
    this.slide = 0;          // 0 = tyres gripping, 1 = rear axle sliding (drift state)
    this.wallHit = 0;        // impulse magnitude this substep (for fx/audio)
    this.wallHitPeak = 0;    // max wallHit across a frame's substeps; race consumes + clears it
    this.carHit = 0;         // change of speed (m/s) from the last car-to-car hit (see crash.js)
    this.spinTime = 0;       // seconds the rear stays loose after a hard or off-centre hit
    this.falling = false;    // airborne after driving off a deck/cliff edge
    this.vy = 0;             // vertical speed while falling (m/s, negative down)
    this.landImpact = 0;     // vertical speed of the last landing (m/s)
    this.waterDepth = 0;     // water depth under the car this frame (open world)
    this.autopilot = false;  // finished players cruise under AI control

    // race bookkeeping
    this.trackIdx = 0;
    this.progress = 0;       // continuous, in samples, grows with laps
    this.lap = 0;
    this.nextSector = 1;
    this.lapStart = 0;
    this.lapTimes = [];
    this.bestLap = Infinity;
    this.finished = false;
    this.finishTime = 0;
    this.wrongWay = false;
    this.stuckTimer = 0;
    this.reverseTimer = 0;
    this.rank = 1;

    this.wheelSpin = 0;
    // the player's camera is always close: full detail; AI cars go one-piece when far away
    this.mesh = o.isPlayer ? buildCarMesh(this.shape, this.color, o.quality, { shadowProxy: true }) : buildCarLOD(this.shape, this.color, o.quality, { liteShadow: true });
    this.wheels = this.mesh.userData.wheels;
    this.frontWheels = this.mesh.userData.frontWheels;
    this.body = this.mesh.userData.body;
    this.brakeLights = this.mesh.userData.brakeLights;
    this.exhaustTips = this.mesh.userData.exhaustTips || [];  // local positions, for the flame fx
    this.mesh.userData.car = this;
  }

  place(x, z, heading, y = 0) {
    // A non-finite placement (corrupt save) must not NaN the car forever.
    this.pos.set(Number.isFinite(x) ? x : 0, (Number.isFinite(y) ? y : 0) + 0.12, Number.isFinite(z) ? z : 0);
    this.heading = Number.isFinite(heading) ? heading : 0;
    this.pitch = 0;
    this.vf = this.vr = 0;
    this.yawRate = 0; this.latAccel = 0; this.longAccel = 0;
    this.slide = 0; this.drifting = false; this.spinTime = 0;
    this.falling = false; this.vy = 0; this.landImpact = 0;
    // No stale input/impact state after a reset. The nitro meter is a
    // resource, not stale state: refilling it here would make reset a refill.
    this.steer = 0; this.offroad = false; this.parked = false;
    this.reverseTimer = 0; this.stuckTimer = 0; this.wrongWay = false; this.autopilot = false; this.lastSteer = 0;
    this.wallHit = 0; this.wallHitPeak = 0; this.carHit = 0; this.nitroBoosting = false;
    this.input = { throttle: 0, brake: 0, steer: 0, handbrake: false, nitro: false };
    this.vel.set(0, 0, 0);
    this.updateMesh();
  }

  get speed() { return Math.abs(this.vf); }
  get forward() { return new THREE.Vector3(Math.sin(this.heading), 0, Math.cos(this.heading)); }

  /** Advance physics by dt seconds. `env` = { track, live } */
  update(dt, env) {
    const { track } = env;
    const inp = this.input;
    // Input/stats hygiene (pass-3 W5 note): callers clamp dt and stats come
    // from effectiveStats, but one NaN throttle or a zero maxSpeed/offroad
    // factor would poison vf/vr permanently. Sanitise into locals; the
    // shipped values pass through unchanged.
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0;
    const pos = (v, dflt) => (Number.isFinite(v) && v > 0 ? v : dflt);
    const stMaxSpeed = pos(this.stats?.maxSpeed, 1), stAccel = pos(this.stats?.accel, 1);
    const stGrip = pos(this.stats?.grip, 1), stBrake = pos(this.stats?.brake, 1);
    const stTurn = Number.isFinite(this.stats?.turn) ? Math.max(0, this.stats.turn) : 1;
    const stOffroad = Number.isFinite(this.stats?.offroad) ? clamp(this.stats.offroad, 0.1, 1) : 0.6;
    inp.throttle = Number.isFinite(inp.throttle) ? clamp(inp.throttle, 0, 1) : 0;
    inp.brake = Number.isFinite(inp.brake) ? clamp(inp.brake, 0, 1) : 0;
    inp.steer = Number.isFinite(inp.steer) ? clamp(inp.steer, -1, 1) : 0;
    if (!env.live) { inp.throttle = 0; inp.brake = 0; inp.steer = 0; inp.handbrake = true; inp.nitro = false; } // countdown: holding brake, no boost held over GO

    // Smooth steering: quick to apply, quicker to release, and gentler at speed
    const target = clamp(inp.steer, -1, 1);
    const rate = Math.abs(target) > Math.abs(this.steer) ? 6 : 10;
    this.steer += clamp(target - this.steer, -rate * dt, rate * dt);

    // Track relation
    this.trackIdx = track.nearestIndex(this.pos, this.trackIdx);
    const lat = track.lateral(this.pos, this.trackIdx);
    this.offroad = Math.abs(lat) > track.samples[this.trackIdx].hw + 0.6;

    const prevVf = this.vf;

    // ---- Longitudinal ----------------------------------------------------
    const offroadK = stOffroad;
    const maxS = stMaxSpeed * (this.offroad ? offroadK : 1);
    // nitro boost: held with the throttle down and the meter above zero; running
    // dry locks it until a quarter has refilled, so the player cannot feather it
    let nitro = false;
    if (inp.nitro && inp.throttle > 0 && this.nitro > 0) {
      if (!this.nitroLocked || this.nitro >= NITRO_REARM) { nitro = true; this.nitroLocked = false; }
    }
    if (nitro) {
      this.nitro = Math.max(0, this.nitro - dt / NITRO_DRAIN);
      if (this.nitro <= 0) this.nitroLocked = true;
    } else {
      this.nitro = Math.min(1, this.nitro + dt / NITRO_REFILL);
    }
    this.nitroBoosting = nitro;
    const effMaxS = nitro ? maxS * NITRO_TOP : maxS;   // the boost raises the soft cap too
    if (inp.throttle > 0) {
      const room = Math.max(0, 1 - this.vf / effMaxS);
      // strong low-end, tapering toward top speed
      // sliding or locked rear wheels put less power down
      this.vf += stAccel * inp.throttle * (0.3 + 0.9 * Math.pow(room, 0.8)) * (1 - 0.35 * this.slide) * (nitro ? NITRO_ACCEL : 1) * dt;
    }
    if (inp.brake > 0) {
      if (this.vf > 0.3) this.vf = Math.max(0, this.vf - stBrake * inp.brake * dt);
      else this.vf = Math.max(-14, this.vf - stAccel * 0.5 * inp.brake * dt);
    }
    // passive drag & rolling resistance
    const drag = this.offroad ? 0.9 * (0.6 / offroadK) : 0.035;
    this.vf -= this.vf * drag * dt + Math.sign(this.vf) * Math.min(Math.abs(this.vf), 1.2 * dt);
    if (this.vf > effMaxS) this.vf -= (this.vf - effMaxS) * 2.5 * dt;
    // Water (open world only; env.waterDepth is passed by Horizon): off the
    // road in a lake/pond/river the water drags hard and caps the speed -
    // a shallow river crossing stays possible but slow, deep water is a
    // crawl. On a bridge deck the car is on-road, so crossings are unaffected.
    this.waterDepth = (env.waterDepth && this.offroad && !this.falling) ? env.waterDepth(this.pos.x, this.pos.z) : 0;
    if (this.waterDepth > 0) {
      const cap = clamp(7 - this.waterDepth * 2, 1.8, 7);   // m/s
      if (Math.abs(this.vf) > cap) this.vf -= Math.sign(this.vf) * (Math.abs(this.vf) - cap) * Math.min(1, 12 * dt);
      this.vf -= this.vf * 3 * dt;
      this.vr *= Math.exp(-2 * dt);
    }
    if (inp.handbrake) this.vf -= Math.sign(this.vf) * Math.min(Math.abs(this.vf), 7 * dt);

    // ---- Tyres: grip regime vs. slide regime ----------------------------
    // Grip: a kinematic bicycle model (yaw follows the steering angle directly) with the
    // lateral velocity scrubbed off by tyre grip and a lateral-g cap that gives understeer.
    // Slide: the rear axle has let go (handbrake, a spin from an impact). Front and rear
    // tyres then generate real lateral forces from their slip angles and the yaw rate is
    // integrated with inertia, so the tail steps out, the car holds a drift angle under
    // throttle, counter-steering catches it, and it hooks up again as the slip decays.
    // `slide` in [0,1] blends the two and is the drift state exposed to fx/audio.
    const v = Math.abs(this.vf);
    const grip = stGrip * (this.offroad ? 0.45 * (offroadK / 0.6) : 1);
    const maxLat = stGrip * 2.6 * (this.offroad ? 0.5 : 1);    // m/s^2 the tyres can hold on grip
    const handbrake = inp.handbrake && v > 2;
    const slipV = Math.abs(this.vr);
    const hookSlip = (maxLat / grip) * 1.3 + 0.8;               // lateral speed the tyres can carry without letting go
    // Holding a drift: handbrake, or a driver steering into the slide with the throttle on.
    // AI cars always recover instead, so one can never get stuck in an endless slide.
    const intoSlide = inp.steer * -Math.sign(this.vr) > 0.25;
    const holding = handbrake || (this.isPlayer && !this.autopilot && intoSlide && inp.throttle > 0.2);
    let slideT = 0;
    if (handbrake) slideT = 1;
    else if (this.slide > 0.05 && holding && v > 8) slideT = 1;            // a drift lasts as long as it is held
    else if (this.slide > 0.05 && slipV > hookSlip && v > 4) slideT = 1;  // keep sliding until hooked up
    else if (slipV > hookSlip * 2.5 && v > 6) slideT = 1;               // spun by an impact / overload
    if (this.spinTime > 0) { this.spinTime -= dt; slideT = 1; }          // knocked loose by another car
    this.slide += (slideT - this.slide) * Math.min(1, dt * (slideT > this.slide ? 16 : 4));
    const sl = this.slide;
    this.drifting = sl > 0.5 && v > 5 && slipV > 2.5 && this.spinTime <= 0;   // being spun round is not a drift

    // Steering lock shrinks with speed on grip; sliding frees up more lock for counter-steer.
    const lockGrip = (0.62 * stTurn) / (1 + v / 22);
    const lockSlide = (0.62 * stTurn) / (1 + v / 70);
    const maxSteer = lockGrip + (lockSlide - lockGrip) * sl;
    const delta = this.steer * maxSteer;

    // Grip regime: kinematic yaw rate, capped by the lateral-g the tyres can hold (understeer).
    let yawK = (v * Math.tan(delta)) / WHEELBASE;
    if (v > 1 && Math.abs(yawK) * v > maxLat) {
      const excess = Math.abs(yawK) * v - maxLat;
      yawK = Math.sign(yawK) * (maxLat / v);
      this.vf -= Math.sign(this.vf) * Math.min(Math.abs(this.vf), excess * 0.15 * (1 - sl) * dt);
    }
    if (this.vf < 0) yawK = -yawK;

    // Slide regime: front/rear slip angles -> saturating lateral forces (accelerations, m/s^2).
    // Conventions: yawRate > 0 turns the nose right, vr > 0 is velocity to the right of the nose.
    const P = DRIFT;
    const A = 1.2, B = WHEELBASE - A, K2 = 1.6;                 // CG to front/rear axle, yaw inertia / mass
    const vFwd = Math.max(v, 1);
    const yaw0 = this.yawRate;
    const dir = this.vf < 0 ? -1 : 1;
    const slipF = this.vr + A * yaw0, slipR = this.vr - B * yaw0;    // lateral velocity at each axle
    // Counter-steer assist: the fronts follow the slide partly on their own (like an arcade
    // drift), so steering into the corner deepens the angle and letting go straightens up.
    const alphaF = Math.atan2(slipF, vFwd) * (1 - P.assist) - delta * dir;
    const alphaR = Math.atan2(slipR, vFwd);
    const muF = maxLat * P.muF;
    // rear: locked by the handbrake, loosened by throttle (power-over), and biting again past ~25deg
    // so a held drift settles at an angle instead of spinning out.
    const rearK = handbrake ? P.rearHb : P.rearOff - (P.rearOff - P.rearOn) * inp.throttle;
    const muR = maxLat * rearK * (1 + P.bite * Math.max(0, Math.abs(alphaR) - P.biteAt));
    // Each axle can at most cancel its own slip within a step (keeps big frames stable).
    // AUD4-HIGH-01: dt can be exactly 0 (virtual-time / fast-forward frames); a 0/0
    // division here poisons vf/vr with NaN and freezes the game, so never divide by 0.
    const dtSafe = dt > 0 ? dt : 1e-4;
    const capF = Math.abs(slipF - vFwd * Math.tan(delta * dir)) / dtSafe * 0.5;
    const capR = Math.abs(slipR) / dtSafe * 0.5;
    const FF = -Math.sign(alphaF) * Math.min((muF / P.peakF) * Math.abs(alphaF), muF, capF);
    const FR = -Math.sign(alphaR) * Math.min((muR / P.peakR) * Math.abs(alphaR), muR, capR);
    const latAccD = FF + FR;
    const beta = Math.atan2(this.vr, vFwd);
    const yawAccD = (A * FF - B * FR) / K2 - yaw0 * P.yawDamp + beta * P.align;

    // What the slide does depends on the driver. Holding a drift (handbrake, or steering into
    // the slide on the throttle) runs the tyre model above, whose restoring forces keep the
    // angle steady. Knocked loose by a hit, the car spins freely and the spin dies away with
    // friction. Otherwise (steering released or counter-steering) the car is recovering: it
    // turns only as the steering asks and its velocity swings round to where the nose points,
    // so it drives off the way it is facing instead of the nose swinging back to the old line.
    // While held, the slip angle is drawn toward a natural drift angle (~17 deg at full lock),
    // so even a quick handbrake flick turns into a proper drift instead of fizzling out.
    let yawSlide, vrSlide;
    if (this.spinTime > 0) { yawSlide = -yaw0 * 2.5 * dt; vrSlide = -this.vr * (1 - Math.exp(-1.5 * dt)); }
    else if (holding) {
      const betaT = -Math.sign(inp.steer) * 0.3 * Math.min(1, Math.abs(inp.steer));
      yawSlide = (yawAccD + (handbrake ? 0 : P.hold * (beta - betaT))) * dt;
      vrSlide = latAccD * dt;
    }
    else { yawSlide = (yawK - yaw0) * Math.min(1, dt * 8); vrSlide = -this.vr * (1 - Math.exp(-3.2 * dt)); }

    // Blend regimes. Grip: yaw snaps to the kinematic value and lateral velocity decays.
    this.yawRate += (yawK - this.yawRate) * (1 - sl) * Math.min(1, dt * 30) + sl * yawSlide;
    this.vr *= Math.exp(-grip * (1 - sl) * dt);
    this.vr += sl * vrSlide;
    // Sliding tyres scrub speed: the rear drags, and the fronts when they are heavily slipped.
    this.vf -= Math.sign(this.vf) * Math.min(v, sl * (Math.abs(FR) * 0.18 + Math.abs(FF) * Math.abs(Math.sin(alphaF)) * 0.5) * dt);
    const yaw = this.yawRate;
    this.heading -= yaw * dt;
    this.heading = ((this.heading + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;

    // Rotating the frame keeps the velocity vector fixed in the world while the nose turns:
    // turning the nose right (yaw > 0) leaves the velocity pointing left of it, so vr goes negative.
    const th = yaw * dt;
    const cos = Math.cos(th), sin = Math.sin(th);
    const nvf = this.vf * cos + this.vr * sin;
    const nvr = -this.vf * sin + this.vr * cos;
    this.vf = nvf; this.vr = nvr;

    // Integrate
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const rx = -fz, rz = fx;
    this.vel.set(fx * this.vf + rx * this.vr, 0, fz * this.vf + rz * this.vr);
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;

    // ---- Barrier collision ---------------------------------------------
    this.wallHit = 0;
    this.trackIdx = track.nearestIndex(this.pos, this.trackIdx);
    const samp = track.samples[this.trackIdx];
    const lat2 = track.lateral(this.pos, this.trackIdx);
    const limit = samp.wall - 1.0;
    if (Math.abs(lat2) > limit) {
      const side = Math.sign(lat2);
      const pen = Math.abs(lat2) - limit;
      this.pos.x -= samp.n.x * side * pen;
      this.pos.z -= samp.n.z * side * pen;
      const vn = this.vel.x * samp.n.x + this.vel.z * samp.n.z;
      if (vn * side > 0) {
        this.vel.x -= samp.n.x * vn * 1.4;
        this.vel.z -= samp.n.z * vn * 1.4;
        this.wallHit = Math.abs(vn);
        this.wallHitPeak = Math.max(this.wallHitPeak, this.wallHit);
        this.vf = this.vel.x * fx + this.vel.z * fz;
        this.vr = this.vel.x * rx + this.vel.z * rz;
        this.vf *= 0.85;
        // On a glancing scrape, nudge the heading toward the track so cars don't grind along
        // the wall. A real hit (steeper than ~25 deg) keeps whatever angle it left the car at.
        let d = samp.heading - this.heading;
        while (d > Math.PI) d -= Math.PI * 2;
        while (d < -Math.PI) d += Math.PI * 2;
        if (Math.abs(d) < 0.45) this.heading += d * Math.min(0.5, this.wallHit * 0.03);
      }
    }

    // Point-to-point stages: solid barriers across both ends of the road
    if (track.open) {
      const N = track.samples.length;
      const f = track._param(this.pos, this.trackIdx);
      if ((this.trackIdx >= N - 1 && f > 0.2) || (this.trackIdx <= 0 && f < -0.2)) {
        const along = this.trackIdx >= N - 1 ? 0.4 : -0.4; // metres from the end sample
        const latC = Math.max(-samp.wall + 1, Math.min(samp.wall - 1, lat2));
        this.pos.x = samp.p.x + samp.t.x * along + samp.n.x * latC;
        this.pos.z = samp.p.z + samp.t.z * along + samp.n.z * latC;
        this.wallHit = Math.max(this.wallHit, Math.abs(this.vf));
        this.wallHitPeak = Math.max(this.wallHitPeak, this.wallHit);
        this.vf *= -0.2; this.vr = 0;
        this.vel.set(fx * this.vf, 0, fz * this.vf);
      }
    }

    // Elevation: sit on the road surface, pitch with it, and feel gravity on climbs.
    // If the ground drops away sharply (driving off a viaduct/bridge/cliff
    // edge) the car falls under gravity instead of snapping to the ground
    // far below, and landing scrubs speed (and reports a wallHit so the
    // damage system feels a hard landing). Normal slopes, ramps, tunnels
    // and jumps never drop the ground more than the threshold in one step.
    const dot = fx * samp.t.x + fz * samp.t.z;
    const grade = track.slopeAtPos(this.pos, this.trackIdx) * dot; // positive = climbing in the direction we face
    const groundY = track.heightAtPos(this.pos, this.trackIdx) + 0.12;
    if (!this.falling && groundY < this.pos.y - 2.5) { this.falling = true; this.vy = 0; }
    if (this.falling) {
      this.vy -= 22 * dt;
      this.pos.y += this.vy * dt;
      this.pitch += (clamp(this.vy * 0.01, -0.35, 0) - this.pitch) * Math.min(1, dt * 4);
      if (this.pos.y <= groundY) {
        this.pos.y = groundY;
        this.landImpact = -this.vy;
        this.falling = false; this.vy = 0;
        if (this.landImpact > 6) {
          this.vf *= clamp(1 - this.landImpact * 0.012, 0.35, 1);
          this.wallHit = Math.max(this.wallHit, this.landImpact * 0.35);
          this.wallHitPeak = Math.max(this.wallHitPeak, this.wallHit);
        }
      }
    } else {
      this.pos.y = groundY;
      this.pitch += (-Math.atan(grade) - this.pitch) * Math.min(1, dt * 12);
      if (env.live) this.vf -= 9.81 * grade * 0.6 * dt; // held on the grid: slope gravity must not roll cars before GO
    }

    // Wrong way detection
    this.wrongWay = this.vf > 3 && dot < -0.3;

    // Stuck detection for AI
    if (!this.isPlayer || this.autopilot) {
      if (this.speed < 1.5 && env.live) this.stuckTimer += dt; else this.stuckTimer = 0;
    }

    // Smoothed accelerations for body animation
    const la = this.yawRate * this.vf * (1 - sl) + latAccD * sl;   // lateral accel felt (m/s^2)
    const lo = (this.vf - prevVf) / Math.max(dt, 1e-4);
    this.latAccel += (la - this.latAccel) * Math.min(1, dt * 6);
    this.longAccel += (clamp(lo, -30, 30) - this.longAccel) * Math.min(1, dt * 5);

    this.wheelSpin += (this.vf / WHEEL_R) * dt;
    this.updateMesh(dt);
  }

  updateMesh(dt = 0.016) {
    this.mesh.position.copy(this.pos);
    this.mesh.rotation.set(this.pitch, this.heading, 0, 'YXZ');
    // Body roll/pitch: only the painted shell moves, wheels stay planted.
    // Positive latAccel = turning right (yawRate > 0) -> body leans out to the left (+z roll lifts the left side).
    const roll = clamp(-this.latAccel * 0.0028, -0.06, 0.06);
    const pitch = clamp(-this.longAccel * 0.0025, -0.035, 0.035);
    this.body.rotation.z = roll;
    this.body.rotation.x = pitch;
    for (const w of this.wheels) w.rotation.x = this.wheelSpin;
    for (const w of this.frontWheels) w.rotation.y = -this.steer * 0.42;
    const braking = this.input.brake > 0 || this.input.handbrake;
    setBrakeLights(this.brakeLights, braking);
  }
}

/* ----------------------------------------------------------------- Meshes */

export { buildCarMesh };

/**
 * Make a translucent copy of a car mesh for ghost replays. Disposal: either
 * disposeScene or disposeCarMesh — ghost clones are tagged role 'ghost' so
 * disposeCarMesh frees them too (the original per-car role materials stay
 * tracked in userData.roleMaterials and are freed from there, plate/num
 * canvas maps included, so the ghost tag also stops a double map dispose).
 */
export function makeGhost(shape, color, quality) {
  const m = buildCarMesh(shape, color, quality);
  const clones = new Map();   // one clone per source material, not per mesh
  const ghostMat = (mm) => {
    if (!clones.has(mm)) {
      const c = mm.clone();
      // Material.clone() does not copy the shader hooks: without this a GLB
      // ghost loses paintMaterial's onBeforeCompile and renders in baked
      // colours instead of the ghost tint (tyres/rims/glass included). The
      // closure uniforms are per source material and are what we want.
      c.onBeforeCompile = mm.onBeforeCompile;
      c.customProgramCacheKey = mm.customProgramCacheKey;
      // Ghost clones are per-ghost, not shared: clear the flag clone() copies
      // from shared/folded originals or disposeScene skips (leaks) them.
      delete c.userData.shared;
      c.userData.role = 'ghost';
      c.transparent = true; c.opacity = 0.35; c.depthWrite = false;
      clones.set(mm, c);
    }
    return clones.get(mm);
  };
  m.traverse((o) => {
    if (o.isMesh) {
      o.material = Array.isArray(o.material) ? o.material.map(ghostMat) : ghostMat(o.material);
      o.castShadow = false; o.receiveShadow = false;
    }
  });
  return m;
}
