import * as THREE from 'three';
import { Track } from './track.js';
import { buildScenery } from './scenery.js';
import { Car, makeGhost } from './car.js';
import { driveAI } from './ai.js';
import { collideCars, crashShake } from './crash.js';
import { HUD } from './hud.js';
import { DriftFx, FlameFx } from './fx.js';
import { buildSun, aimSun, buildEnvironment, disposeEnvironment, disposeScene, releaseShadowTextures, updateChaseCamera, snapChaseCamera, fitFov } from './scenekit.js';
import { buildSky, buildBackdrop } from './sky.js';
import { fmtTime } from './util.js';
import { liveSettings } from './career.js';
import { CarSystems } from './feat-car-systems.js';

const clamp = THREE.MathUtils.clamp;

export class Race {
  /**
   * @param {object} o
   * @param {THREE.WebGLRenderer} o.renderer
   * @param {object} o.config  { track, laps, players:[], ai:[], mode, quality, attract }
   * attract: the main-menu demo. The player car is AI-driven, the HUD stays
   * hidden and no audio is made at all (no engine voices, no beeps, no crowd).
   * @param {Input} o.input
   * @param {AudioSystem} o.audio
   * @param {function} o.onFinish(results)
   */
  constructor(o) {
    // Validate before building anything (W9-9): a bad config must fail
    // cleanly, not part-way through scene/HUD/audio construction.
    if (!o || !o.config || !Array.isArray(o.config.players) || o.config.players.length === 0) {
      throw new TypeError('Race: config.players must be a non-empty array');
    }
    if (o.config.ai !== undefined && !Array.isArray(o.config.ai)) throw new TypeError('Race: config.ai must be an array');
    this.renderer = o.renderer;
    this.config = o.config;
    if (!this.config.ai) this.config.ai = [];
    this.attract = !!o.config.attract;
    this.input = o.input;
    this.audio = o.audio;
    this.onFinish = o.onFinish;
    this.quality = o.config.quality || 'high';
    this.disposed = false;
    this._pendingFlashes = [];

    try {
      this.scene = new THREE.Scene();
      this.track = new Track(o.config.track, this.quality);
      this.theme = this.track.theme;
      this.scene.fog = new THREE.Fog(this.theme.fog, this.theme.night ? 140 : 180, this.theme.night ? 950 : 1400);
      buildSky(this.scene, this.theme);
      // the coastal sea lies off the +z side of the track: keep the backdrop low there
      buildBackdrop(this.scene, this.theme, { seed: String(this.track.def.id || '').length * 131 + 7, seaDir: this.theme.water !== null ? Math.PI / 2 : null });
      this.scene.add(this.track.group);
      this.scene.add(buildScenery(this.track, this.quality));
      this._lights();
      this._environment();

      this.cars = [];
      this.players = [];
      this.time = 0;
      this.state = 'countdown';
      this.countdown = 3.9;
      this.lastCount = -1;
      this.finishDelay = 0;
      this.paused = false;
      this.elapsed = 0;

      this.tmp = new THREE.Vector3();
      this.tmp2 = new THREE.Vector3();
      this._setupCars();
      this.fx = new DriftFx(this.scene, this.track, this.quality);
      this.flames = new FlameFx(this.scene, this.quality);
      this.hud = new HUD(this.players.length, this.track, this.cars, this.config);
      this._setupCameras();
      // Car systems for player 1 (driver/cockpit/beams; night is theme-fixed
      // in races, damage/customisation live in free roam + garage).
      if (!this.attract && this.players.length === 1) {
        this.carSystems = new CarSystems({ scene: this.scene, camera: this.cameras[0], car: this.players[0], quality: this.quality, renderer: this.renderer, allowNight: false });
        if (this.theme.night) this.carSystems.night.setBeam('low');
      }
      this._setupAudio();
      this.input.setTouchVisible(this.players.length === 1);
      this.track.setStartLights(0, false);
      this._setupGhost();
    } catch (e) {
      // A part-built race must not leak its scene/HUD/engine voices: the
      // caller only ever sees the throw, never the partial object (W9-9).
      try { this.dispose(); } catch { /* disposal must not mask the real error */ }
      throw e;
    }
  }

  _lights() {
    this.sun = buildSun(this.scene, this.theme, this.quality !== 'low');
  }

  _environment() {
    this.envTex = buildEnvironment(this.renderer, this.theme);
    this.scene.environment = this.envTex;
    this.scene.environmentIntensity = this.theme.night ? 0.5 : 0.9;
  }

  _setupGhost() {
    this.ghost = null;
    // Stored ghost data is untrusted: a corrupt/legacy shape must disable the
    // ghost, not throw (or NaN) inside update.
    const g = this.config.ghost;
    this.ghostData = (g && Array.isArray(g.samples) && g.samples.length >= 10 && g.step > 0 && Number.isFinite(g.step)
      && Number.isFinite(g.lapTime) && g.samples.every(s => Array.isArray(s) && s.length >= 3 && s.every(v => Number.isFinite(v)))) ? g : null;
    this.recording = null;
    this.bestRecording = null;
    if (this.config.mode !== 'timetrial') return;
    const p = this.players[0];
    const ghostMesh = makeGhost(p.shape, 0x9ad6ff, this.quality);
    ghostMesh.visible = false;
    this.scene.add(ghostMesh);
    this.ghost = ghostMesh;
  }

  _updateGhost(dt) {
    if (!this.ghost) return;
    const p = this.players[0];
    if (this.state === 'countdown' || p.lap < 1 || p.finished) { this.ghost.visible = false; return; }
    const t = this.time - p.lapStart;
    // record current lap at 5 Hz, coordinates rounded: a 90 s lap is ~450
    // samples / ~9 KB, so the local ghost store stays far inside its budget.
    if (this.recording) {
      const need = Math.floor(t / this.recording.step);
      // Cap: a lap that never completes (idle/wrong-way) grew ~18k samples/hr
      // and any time jump backfilled every missed slot in one frame.
      if (t > 600 || need > 3000) this.recording = null;
      else while (this.recording.samples.length <= need) this.recording.samples.push([+p.pos.x.toFixed(1), +p.pos.z.toFixed(1), +p.heading.toFixed(2)]);
    }
    const g = this.ghostData;
    if (!g || !g.samples.length) { this.ghost.visible = false; return; }
    const f = t / g.step;
    const i = Math.min(g.samples.length - 1, Math.floor(f));
    const j = Math.min(g.samples.length - 1, i + 1);
    const k = f - i;
    const a = g.samples[i], b = g.samples[j];
    this.ghost.visible = t < g.lapTime + 0.5;
    const gx = a[0] + (b[0] - a[0]) * k, gz = a[1] + (b[1] - a[1]) * k;
    this.tmp.set(gx, 0, gz);
    this.ghostIdx = this.track.nearestIndex(this.tmp, this.ghostIdx ?? null);
    this.ghost.position.set(gx, this.track.heightAtPos(this.tmp, this.ghostIdx) + 0.12, gz);
    let dh = b[2] - a[2];
    while (dh > Math.PI) dh -= Math.PI * 2;
    while (dh < -Math.PI) dh += Math.PI * 2;
    this.ghost.rotation.y = a[2] + dh * k;
    const wheels = this.ghost.userData.wheels;
    for (const w of wheels) w.rotation.x += dt * 30;
  }

  _setupCars() {
    const cfg = this.config;
    const grid = [];
    this.dynamic = !!cfg.dynamic;
    cfg.ai.forEach((a, i) => {
      const car = new Car({ name: a.name, color: a.color, stats: a.stats, shape: a.shape, isPlayer: false, aiSkill: a.skill, quality: this.quality });
      car.laneBase = ((i % 3) - 1) * this.track.halfWidth * 0.35;
      if (this.dynamic) {
        car.paceScale = 0.95;
        // Target time gap to the player in seconds: a couple of drivers just ahead, most just behind.
        car.desiredGap = -1.5 + (i / Math.max(1, cfg.ai.length - 1)) * 6.5;
      }
      grid.push(car);
    });
    cfg.players.forEach((p, i) => {
      const car = new Car({ name: p.name, color: p.color, stats: p.stats, shape: p.shape, isPlayer: true, playerIndex: i, quality: this.quality });
      car.scheme = p.scheme; car.pad = p.pad ?? -1;
      this.players.push(car);
      grid.push(car);
    });
    // Players start at the back of the grid.
    grid.forEach((car, slot) => {
      const g = this.track.gridSlot(slot);
      car._lapClean = true; car.cleanLaps = 0; car.topSpeedKph = 0; // Gate 2 records
      car.place(g.x, g.z, g.heading, g.y);
      car.trackIdx = g.idx;
      if (this.track.open) { car.lap = 1; car.nextSector = 1; car.progress = g.idx; }
      else { car.lap = 0; car.nextSector = this.track.sectorCount; car.progress = -(this.track.count - g.idx); } // waiting to cross the line
      this.scene.add(car.mesh);
      this.cars.push(car);
    });
    // headlights for players at night
    if (this.theme.night) {
      for (const car of this.players) {
        // Anchors from the car's real dims: a van/monster lamp sits far
        // higher and further forward than a formula car's.
        const a = car.mesh.userData.anchors || { headlightX: 0.6, headlightY: 0.7, headlightZ: 2 };
        for (const sx of [-a.headlightX, a.headlightX]) {
          const spot = new THREE.SpotLight(0xfff6d5, 60, 70, 0.45, 0.5, 1.2);
          spot.position.set(sx, a.headlightY, a.headlightZ);
          spot.target.position.set(sx, 0.2, a.headlightZ + 28);
          car.mesh.add(spot); car.mesh.add(spot.target);
        }
      }
    }
  }

  _setupCameras() {
    this.cameras = this.players.map(() => {
      const cam = new THREE.PerspectiveCamera(70, 1, 0.5, 2500);
      cam.userData.shake = 0;
      return cam;
    });
    this.cameras.forEach((cam, i) => this._snapCamera(cam, this.players[i]));
    this.resize();
  }

  _setupAudio() {
    // Attract mode: muted by construction. No AudioContext is created here
    // and no engine voices exist, so updateEngine/updateCrowd stay silent
    // even after the player taps (which inits audio for menu clicks).
    if (this.attract) { this.engineVoices = this.players.map(() => null); return; }
    this.audio.init();
    this.engineVoices = this.players.map((p) => this.audio.createEngine({ road: true, shape: p.shape }));
  }

  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    const n = this.players.length;
    this.vertical = n === 2 && w / h >= 1.35;
    this.viewports = [];
    if (n === 1) this.viewports.push({ x: 0, y: 0, w, h });
    else if (this.vertical) { this.viewports.push({ x: 0, y: 0, w: w / 2, h }, { x: w / 2, y: 0, w: w / 2, h }); }
    else { this.viewports.push({ x: 0, y: h / 2, w, h: h / 2 }, { x: 0, y: 0, w, h: h / 2 }); }
    this.viewports.forEach((v, i) => { this.cameras[i].aspect = v.w / v.h; this.cameras[i].fov = fitFov(70, v.w / v.h); this.cameras[i].updateProjectionMatrix(); });
    this.hud.layout(n, this.vertical);
  }

  _snapCamera(cam, car) { snapChaseCamera(cam, car, this.tmp2); }

  _updateCamera(cam, car, dt) {
    updateChaseCamera(cam, car, dt, this.tmp2);
    if (this.carSystems && car === this.players[0]) {
      for (const k of ['KeyC', 'KeyL']) if (this.input.justPressed(k)) this.carSystems.handleKey(k);
      this.carSystems.update(dt);
    }
  }

  /** Move a player car back onto the track facing the right way. */
  resetCar(car) {
    car._lapClean = false; // a reset is not a clean lap
    const prevProgress = car.progress;
    // Place the car at the sample matching its pre-reset progress, not at
    // trackIdx (W9-5): trackIdx is a nearest-index window and on
    // self-approaching layouts can sit on a later parallel leg, so the old
    // placement physically teleported the car up to a window (~80 m) of
    // progress forward and the jump landed in progress/rank a frame later.
    // Progress is the authoritative position; floor so the placed sample
    // never sits ahead of it. Corrupt progress/trackIdx fall back through
    // wrap() instead of indexing samples[NaN].
    let idx;
    if (Number.isFinite(prevProgress)) {
      idx = this.track.open
        ? Math.max(0, Math.min(this.track.count - 1, Math.floor(prevProgress)))
        : this.track.wrap(Math.floor(prevProgress - (car.lap - 1) * this.track.count));
    } else {
      idx = this.track.wrap(car.trackIdx);
    }
    const s = this.track.samples[idx];
    car.trackIdx = idx;
    car.place(s.p.x, s.p.z, s.heading, s.p.y);
    car.wrongWay = false;
    // A reset must not ratify a sector jump either: clamp the armed sector
    // to the sector actually occupied (never ahead), and never let progress
    // move forward from the reset itself.
    if (!this.track.open) {
      const sector = this.track.sectorOf(idx);
      car.nextSector = Math.min(car.nextSector, Math.min(this.track.sectorCount, sector + 1));
      car.progress = Number.isFinite(prevProgress)
        ? Math.min(prevProgress, (car.lap - 1) * this.track.count + this.track.progressAt(car.pos, idx))
        : (car.lap - 1) * this.track.count + this.track.progressAt(car.pos, idx);
    } else {
      car.progress = Number.isFinite(prevProgress)
        ? Math.min(prevProgress, this.track.progressAt(car.pos, idx))
        : this.track.progressAt(car.pos, idx);
    }
  }

  update(dt) {
    if (this.paused) return;
    // GAME-001: once the results are final, the simulation freezes. Cars, AI,
    // effects, cameras, HUD and engine/crowd audio all stop behind the results
    // screen; the final result and ghost data are already recorded by then.
    if (this.state === 'finished') return;
    // NaN dt wedged the race (countdown/physics NaN), negative dt ran it
    // backwards (W9-10); guard like fx.js already does.
    dt = Number.isFinite(dt) ? Math.max(0, Math.min(dt, 1 / 20)) : 0;
    this.elapsed += dt;

    // Countdown
    if (this.state === 'countdown') {
      this.countdown -= dt;
      const n = Math.ceil(this.countdown);
      if (n !== this.lastCount) {
        this.lastCount = n;
        if (n >= 1 && n <= 3) { this.hud.showCountdown(String(n)); if (!this.attract) this.audio.countdown(n); this.track.setStartLights(5, false); }
        if (n <= 0) {
          this.hud.showCountdown('GO!', true); if (!this.attract) this.audio.countdown(0); this.track.setStartLights(0, true); this.state = 'racing'; this.time = 0;
          for (const c of this.cars) c.lapStart = 0;
          if (this.ghost && this.track.open) this.recording = { step: 0.2, samples: [], lapTime: null };
        }
      }
    } else {
      this.time += dt;
    }
    const live = this.state !== 'countdown';

    // Inputs
    this.players.forEach((car, i) => {
      if (i === 0) this.input.vf = car.vf;
      const r = this.input.read(car.scheme, car.pad, i);
      if (car.finished && this.track.open) { car.input.throttle = 0; car.input.steer = 0; car.input.brake = car.vf > 1 ? 1 : 0; car.input.handbrake = car.vf <= 1; car.input.nitro = false; car.parked = car.speed < 0.5; }
      else if (car.finished) { car.autopilot = true; car.aiSkill = 0.7; car.input.nitro = false; }
      else { car.input.throttle = r.throttle; car.input.brake = r.brake; car.input.steer = r.steer; car.input.handbrake = r.handbrake; car.input.nitro = r.nitro; }
      if (r.reset && live && !car.finished) this.resetCar(car);
    });
    // A finished player on a closed track autopilots and keeps lapping, so
    // its progress wraps down every line crossing (W9-6): once another
    // player is still racing, the finished one no longer sets the lead.
    const leadPool = this.players.some(p => !p.finished) ? this.players.filter(p => !p.finished) : this.players;
    let bestPlayerProgress = null;
    for (const p of leadPool) if (bestPlayerProgress === null || p.progress > bestPlayerProgress) bestPlayerProgress = p.progress;
    const ctx = this._ctx || (this._ctx = { track: this.track, cars: this.cars, live, bestPlayerProgress, time: this.time, dynamic: this.dynamic });
    ctx.live = live; ctx.bestPlayerProgress = bestPlayerProgress; ctx.time = this.time;
    for (const car of this.cars) {
      if (car.finished && this.track.open) { car.input.throttle = 0; car.input.steer = 0; car.input.brake = car.vf > 1 ? 1 : 0; car.input.handbrake = car.vf <= 1; car.input.nitro = false; car.parked = car.speed < 0.5; continue; }
      if (!car.isPlayer || car.autopilot) driveAI(car, ctx, dt);
    }

    // Physics (sub-step for stability at high speed)
    const steps = 2, sdt = dt / steps;
    const env = this._env || (this._env = { track: this.track, live });
    env.live = live;
    for (let s = 0; s < steps; s++) {
      for (const car of this.cars) car.update(sdt, env);
      this._collideCars();
    }

    // Laps / progress / ranking. Not during countdown: a car nudged/rolling
    // across the line before GO must not arm lap++/finished (lapStart resets
    // at GO, the lap count would not).
    if (live) for (const car of this.cars) this._lapLogic(car);
    this._rank();
    // Finish flashes are deferred to here (W9-15): flashing inside
    // _lapLogic used last frame's rank, so a photo-finish overtake on the
    // crossing frame could flash the wrong P-position.
    if (this._pendingFlashes.length) {
      for (const f of this._pendingFlashes) this.hud.flash(f.car.playerIndex, f.text, f.sub === null ? `P${f.car.rank}` : f.sub);
      this._pendingFlashes.length = 0;
    }
    this._updateDynamic(dt);

    // Skid marks and tyre smoke
    this.fx.setViewport(this.viewports[0].h, this.cameras[0].fov);
    this.fx.update(this.cars, dt);
    this.flames.setViewport(this.viewports[0].h, this.cameras[0].fov);
    this.flames.update(this.cars, dt);

    // Cameras, audio, fx
    const shakeOn = liveSettings().shake !== false;
    this.players.forEach((car, i) => {
      const cam = this.cameras[i];
      // Clean-lap contact flag: wall/car contact above the impact threshold
      // dirties the current lap (paid once per race on the results screen).
      if (car.wallHitPeak > 3 || car.carHit > 2) car._lapClean = false;
      const kph = car.speed * 3.6;
      if (Number.isFinite(kph) && kph > (car.topSpeedKph || 0)) car.topSpeedKph = kph;
      if (!shakeOn) cam.userData.shake = 0;
      // wallHitPeak spans both physics substeps (wallHit alone is per-substep,
      // so a first-substep hit used to be overwritten before this read).
      if (car.wallHitPeak > 4) { if (shakeOn) cam.userData.shake = Math.min(0.6, car.wallHitPeak * 0.05); if (!this.attract) this.audio.impact(car.wallHitPeak); }
      if (car.carHit > 1.5) { if (shakeOn) cam.userData.shake = Math.max(cam.userData.shake, crashShake(car.carHit)); if (!this.attract) this.audio.impact(car.carHit); }
      this._updateCamera(cam, car, dt);
      const v = this.engineVoices[i];
      const vg = (this.players.length > 1 ? 0.7 : 1) * (car.finished ? 0.25 : 1);
      if (v) this.audio.updateEngine(v, clamp(car.speed / car.stats.maxSpeed, 0, 1), car.input.throttle, car.drifting || (car.input.handbrake && car.speed > 5), vg);
      if (v) this.audio.updateRoad(v, car.speed, car.offroad, vg);
    });
    for (const car of this.cars) { car.carHit = 0; car.wallHitPeak = 0; } // consumed; AI included
    // the AI cars nearest player 1's camera
    const cam0 = this.cameras[0], e = cam0.matrixWorld.elements, rl = Math.hypot(e[0], e[2]) || 1;
    const others = this._others || (this._others = []);
    let oi = 0;
    this.cars.forEach((c, i) => {
      if (c.isPlayer) return;
      const o = others[oi] || (others[oi] = {});
      o.key = 'ai' + i; o.x = c.pos.x; o.z = c.pos.z;
      o.speedFrac = clamp(c.speed / c.stats.maxSpeed, 0, 1); o.throttle = c.input.throttle;
      oi++;
    });
    others.length = oi;
    if (!this.attract) {
      const L = this._listener || (this._listener = {});
      L.x = cam0.position.x; L.z = cam0.position.z; L.rx = e[0] / rl; L.rz = e[2] / rl;
      this.audio.updateCrowd(others, L, this.players.length > 1 ? 0.7 : 1);
    }

    // Shadow camera follows the players, snapped to shadow-map texels so edges don't shimmer
    const focus = this.tmp.copy(this.players[0].pos); if (this.players.length > 1) focus.add(this.players[1].pos).multiplyScalar(0.5);
    aimSun(this.sun, focus);
    if (this.players.length > 1) {
      const d = this.players[0].pos.distanceTo(this.players[1].pos);
      const sz = clamp(60 + d * 0.6, 90, 260);
      if (Math.abs(this.sun.shadow.camera.right - sz) > 5) {
        this.sun.shadow.camera.left = -sz; this.sun.shadow.camera.right = sz; this.sun.shadow.camera.top = sz; this.sun.shadow.camera.bottom = -sz;
        this.sun.shadow.camera.updateProjectionMatrix();
      }
    }

    this._updateGhost(dt);
    this.hud.update(this, dt);

    // Finish handling
    if (this.state === 'racing' && this.players.every(p => p.finished)) {
      this.state = 'finishing';
      this.finishDelay = 2.5;
      if (!this.attract) this.audio.finish();
    }
    if (this.state === 'finishing') {
      this.finishDelay -= dt;
      if (this.finishDelay <= 0) { this.state = 'finished'; this.onFinish(this.results()); }
    }
  }

  /** Car-to-car contact as rigid-body crashes: mass, where they touch, spin (see crash.js). */
  _collideCars() {
    const cars = this.cars;
    for (let i = 0; i < cars.length; i++) {
      const a = cars[i];
      if (a.parked) continue;
      for (let j = i + 1; j < cars.length; j++) {
        const b = cars[j];
        if (b.parked) continue;
        collideCars(a, b);
      }
    }
  }

  _lapLogic(car) {
    const tr = this.track;
    if (tr.open) {
      if (!car.finished && car.trackIdx >= tr.finishIdx && tr._param(car.pos, car.trackIdx) >= 0) {
        const t = this.time - car.lapStart;
        car.lapTimes.push(t); car.bestLap = t;
        if (car._lapClean && !this.attract) car.cleanLaps = (car.cleanLaps || 0) + 1;
        car.finished = true; car.finishTime = this.time;
        if (car.isPlayer) {
          let sub = null;   // null = P-position, filled in after _rank() (W9-15)
          if (this.ghost && car.playerIndex === 0) {
            const ref = this.ghostData ? this.ghostData.lapTime : null;
            if (ref) { const d = t - ref; sub = `${d <= 0 ? '' : '+'}${d.toFixed(3)} vs ghost`; }
            if (this.recording) { this.recording.lapTime = t; this.bestRecording = this.recording; this.recording = null; }
          }
          if (!this.attract) this.audio.lap();
          (this._pendingFlashes ||= []).push({ car, text: `FINISH · ${fmtTime(t)}`, sub });
        }
      }
      car.progress = tr.progressAt(car.pos, car.trackIdx);
      return;
    }
    const sector = tr.sectorOf(car.trackIdx);
    const C = tr.sectorCount;
    // Advance over a sector the sampling jumped across (tight/self-approaching
    // layouts), but only a small forward jump: a big one is reversing over
    // the line or a teleport, and must not arm the lap counter.
    if (car.nextSector < C && sector >= car.nextSector && sector - car.nextSector <= 2) car.nextSector = Math.min(C, sector + 1);
    else if (car.nextSector === C && sector === 0 && !car.finished) {
      // crossed the start/finish line in the right direction
      if (car.lap >= 1) {
        const t = this.time - car.lapStart;
        if (car._lapClean && !this.attract && t > 0) car.cleanLaps = (car.cleanLaps || 0) + 1;
        car.lapTimes.push(t);
        const wasBest = t < car.bestLap;
        if (wasBest) car.bestLap = t;
        if (car.isPlayer) {
          if (!this.attract) this.audio.lap();
          let sub = wasBest ? 'BEST LAP' : '';
          if (this.ghost && car.playerIndex === 0) {
            const ref = this.ghostData ? this.ghostData.lapTime : null;
            if (ref) { const d = t - ref; sub = `${d <= 0 ? '' : '+'}${d.toFixed(3)} vs ghost`; }
            if (this.recording && (!this.bestRecording || t < this.bestRecording.lapTime)) {
              this.recording.lapTime = t;
              this.bestRecording = this.recording;
            }
          }
          this.hud.flash(car.playerIndex, `LAP ${car.lap} · ${fmtTime(t)}`, sub);
        }
      }
      car.lap++;
      car._lapClean = true;
      car.lapStart = this.time;
      car.nextSector = 1;
      if (this.ghost && car.playerIndex === 0 && !car.finished) this.recording = { step: 0.2, samples: [], lapTime: null };
      if (this.ghost && car.playerIndex === 0 && car.lap > this.config.laps) this.recording = null;
      if (car.lap > this.config.laps) {
        car.finished = true;
        car.finishTime = this.time;
        if (car.isPlayer) (this._pendingFlashes ||= []).push({ car, text: 'FINISH!', sub: null });   // rank filled after _rank() (W9-15)
      }
      if (car.isPlayer && car.lap === this.config.laps && !car.finished) this.hud.flash(car.playerIndex, 'FINAL LAP', '');
    }
    car.progress = (car.lap - 1) * tr.count + tr.progressAt(car.pos, car.trackIdx);
  }

  _rank() {
    if (!this.ranking || this.ranking.length !== this.cars.length) this.ranking = [...this.cars];
    const sorted = this.ranking.sort((a, b) => {
      if (a.finished && b.finished) return a.finishTime - b.finishTime;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.progress - a.progress;
    });
    sorted.forEach((c, i) => c.rank = i + 1);
  }

  /**
   * Dynamic AI: real-time pace matching. Keeps a timeline of the lead player's
   * progress so each AI's time gap to the player is known every frame, then
   * steers the AI's pace toward its own target gap. Works from the first
   * metre and on point-to-point stages, no lap needed.
   */
  _updateDynamic(dt) {
    if (!this.dynamic || this.state === 'countdown') return;
    // Exclude finished players while another is still racing (W9-6): a
    // finished autopilot's progress wraps down each lap, which switched
    // the lead player and made the timeline pop loop erase the pace
    // history, jumping every AI gap.
    const pool = this.players.some(q => !q.finished) ? this.players.filter(q => !q.finished) : this.players;
    let p = null;
    for (const q of pool) if (!p || q.progress > p.progress) p = q;
    if (!p) return;
    this.timeline = this.timeline || [];
    if (this._dynLead && this._dynLead !== p && this._dynLead.finished && !p.finished) this.timeline.length = 0;
    this._dynLead = p;
    if (this.timeline.length === 0 || this.time - this.timeline[this.timeline.length - 1][0] >= 0.2) {
      // Keep progress monotonic for the binary search: reversing/resetting
      // drops progress, so drop entries at/after it (the latest time the
      // player was at each progress is the one that counts).
      while (this.timeline.length && this.timeline[this.timeline.length - 1][1] >= p.progress) this.timeline.pop();
      this.timeline.push([this.time, p.progress]);
    }
    // gaps are clamped to +/-15 s, so history older than 20 s is never read: prune it
    let prune = 0;
    while (this.timeline.length - prune > 2 && this.time - this.timeline[prune][0] > 20) prune++;
    if (prune) this.timeline.splice(0, prune);
    const spacing = this.track.spacing;
    const vRef = Math.max(8, p.speed);
    for (const car of this.cars) {
      if (car.isPlayer || car.paceScale === undefined || car.finished) continue;
      let gap; // seconds the AI is behind the player (negative = ahead)
      if (car.progress <= p.progress) gap = this.time - this._timeAtProgress(car.progress);
      else gap = -((car.progress - p.progress) * spacing) / vRef;
      gap = Math.max(-15, Math.min(15, gap));
      const err = gap - car.desiredGap; // positive: further behind than wanted -> more pace
      const want = Math.max(0.7, Math.min(1.3, 1 + (err / 4) * 0.18));
      car.paceScale += (want - car.paceScale) * Math.min(1, dt * 1.2);
    }
  }

  _timeAtProgress(P) {
    const tl = this.timeline;
    if (!tl || !tl.length || P <= tl[0][1]) return tl && tl.length ? tl[0][0] : 0;
    let lo = 0, hi = tl.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tl[mid][1] < P) lo = mid + 1; else hi = mid; }
    const b = tl[lo], a = tl[Math.max(0, lo - 1)];
    const span = b[1] - a[1];
    const f = span > 0 ? (P - a[1]) / span : 1;
    return a[0] + (b[0] - a[0]) * Math.max(0, Math.min(1, f));
  }

  /** Best recorded lap of this session (time trial), or null. */
  ghostCandidate() {
    const r = this.bestRecording;
    if (!r || !r.lapTime || r.samples.length < 10) return null;
    return { step: r.step, samples: r.samples, lapTime: r.lapTime };
  }

  results() {
    this._rank();
    return this.ranking.map(c => ({
      name: c.name, isPlayer: c.isPlayer, playerIndex: c.playerIndex, color: c.color, rank: c.rank,
      finished: c.finished, time: c.finished ? c.finishTime : null, bestLap: isFinite(c.bestLap) ? c.bestLap : null,
      cleanLap: (c.cleanLaps || 0) > 0, cleanLaps: c.cleanLaps || 0, topSpeedKph: Math.round(c.topSpeedKph || 0),
      laps: c.finished ? this.config.laps : Math.max(0, c.lap - 1),
      stagePct: this.track.open ? (this.track.finishIdx > this.track.startIdx ? Math.round(100 * Math.max(0, Math.min(1, (c.trackIdx - this.track.startIdx) / (this.track.finishIdx - this.track.startIdx)))) : 0) : null,
    }));
  }

  render() {
    const r = this.renderer;
    r.setScissorTest(true);
    this.viewports.forEach((v, i) => {
      r.setViewport(v.x, v.y, v.w, v.h);
      r.setScissor(v.x, v.y, v.w, v.h);
      // hide the driver's own car body? no – third person, keep it.
      r.render(this.scene, this.cameras[i]);
    });
    r.setScissorTest(false);
  }

  setPaused(p) {
    if (this.disposed || p === this.paused) return;   // never recreate engine voices on a dead race (W9-9)
    this.paused = p;
    if (p) this.audio.stopEngines(); else if (!this.attract) this._setupAudio();
  } // idempotent: a double resume must not stack engine voices

  dispose() {
    if (this.disposed) return;   // idempotent, and safe on a part-built race (W9-9)
    this.disposed = true;
    this.audio?.stopEngines();
    this.carSystems?.dispose();
    this.hud?.dispose();
    this.fx?.dispose();
    if (this.envTex) disposeEnvironment(this.envTex);
    this.input?.setTouchVisible(false);
    if (this.scene) disposeScene(this.scene);
    if (this.renderer) releaseShadowTextures(this.renderer);
  }
}

// PERF: fmtTime/escapeHtml live in util.js now (moved verbatim); re-exported
// here so existing importers keep working. The menu imports util.js directly
// instead of pulling in this whole module.
export { fmtTime, escapeHtml } from './util.js';
