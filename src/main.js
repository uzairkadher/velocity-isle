import * as THREE from 'three';
import { Input, getControl, connectedPads, TOUCH_DEFAULTS } from './input.js';
import { AudioSystem } from './audio.js';
import { UI } from './ui.js';
import { Race } from './race.js';
import { Horizon } from './horizon.js';
import { GarageStage } from './garage3d.js';
import { disposeCarMesh } from './carmodels.js';
import { preloadGlbCars, preloadTrafficCars } from './glbcars.js';
import { preloadMintScenery } from './mintscenery.js';
import { preloadRoadTextures } from './roadtex.js';
import { fitFov } from './scenekit.js';
import { EVENT_PRIZE } from './worlddef.js';
import { getTrack } from './tracks.js';
import { getCar, getSeries, PLAYER_COLORS, effectiveStats } from './data.js';
import { platform } from './platform/index.js';
import { safeStorage } from './platform/web.js';
import {
  loadProfile, saveProfile, resetProfile, seriesState, seriesField, quickField, playerStats,
  applyCareerResult, restartSeries, buyCar, buyUpgrade, recordBestLap, paintOf,
} from './career.js';

// The static About section in index.html is for crawlers and no-JS visitors; with JS running it
// lives behind the main menu's "About Velocity Isle" button (UI.openAbout).
document.getElementById('about')?.classList.add('hidden');

const GHOST_PREFIX = 'velocityisle.ghost.';
const OLD_GHOST_PREFIX = 'apexrush.ghost.';
const SAVE_KEY = 'velocityisle.save.v1';
const OLD_SAVE_KEY = 'apexrush.save.v1';
// Ghost recordings live in BROWSER-LOCAL storage only, never in the cloud
// store: the CrazyGames Data module caps at 1 MB per player and the career
// save shares it. One recording is capped hard, and the total ghost budget
// (a small fraction of local storage) plus a count cap keep the store small:
// when the budget is hit the slowest ghosts are dropped first.
const ghostStore = safeStorage();
const GHOST_MAX_CHARS = 30000;       // per recording
const GHOST_TOTAL_BUDGET = 200000;   // chars across all ghosts
const GHOST_MAX_COUNT = 24;          // best ghost per track+car, at most 24 kept
// one-time copy of pre-rename saves to the new prefix (runs on the web platform,
// before platform.init() picks the portal adapter; the adapter then copies them on)
function migrateLegacySaves() {
  try {
    if (platform.storage.getItem(SAVE_KEY) === null && platform.storage.getItem(OLD_SAVE_KEY) !== null) {
      platform.storage.setItem(SAVE_KEY, platform.storage.getItem(OLD_SAVE_KEY));
    }
    // Ghosts live in browser-local storage only: move any pre-rename ghosts
    // out of the platform store into local storage (freeing cloud quota).
    for (const k of platform.storage.keys(OLD_GHOST_PREFIX)) {
      const nk = GHOST_PREFIX + k.slice(OLD_GHOST_PREFIX.length);
      const v = platform.storage.getItem(k);
      if (v !== null && ghostStore.getItem(nk) === null) ghostStore.setItem(nk, v);
      try { platform.storage.removeItem(k); } catch { /* ignore */ }
    }
    for (const k of platform.storage.keys(GHOST_PREFIX)) {
      const v = platform.storage.getItem(k);
      // Only remove from the platform store when the ghost was actually moved:
      // on the web build the platform store IS local storage, so deleting here
      // would erase ghosts that are already local (they vanished on next boot).
      if (v !== null && ghostStore.getItem(k) === null) {
        ghostStore.setItem(k, v);
        try { platform.storage.removeItem(k); } catch { /* ignore */ }
      }
    }
  } catch (e) { /* storage unavailable or full */ }
}
migrateLegacySaves();
function loadGhost(key) {
  try {
    const raw = ghostStore.getItem(GHOST_PREFIX + key);
    if (raw) return JSON.parse(raw);
    // One-time migration: a ghost saved to the cloud by an older build moves
    // to local storage (and off the cloud, freeing its quota).
    const cloud = platform.storage.getItem(GHOST_PREFIX + key);
    if (cloud) {
      ghostStore.setItem(GHOST_PREFIX + key, cloud);
      try { platform.storage.removeItem(GHOST_PREFIX + key); } catch { /* ignore */ }
      return JSON.parse(cloud);
    }
    return null;
  } catch (e) { return null; }
}
/** Save a ghost locally. Returns { ok, pruned } or { ok: false, reason }. */
function saveGhost(key, data) {
  try {
    const json = JSON.stringify(data);
    if (json.length > GHOST_MAX_CHARS) return { ok: false, reason: 'too-large' };
    ghostStore.setItem(GHOST_PREFIX + key, json);
    let pruned = 0;
    for (;;) {
      const keys = ghostStore.keys(GHOST_PREFIX);
      let total = 0;
      const entries = [];
      for (const k of keys) {
        const v = ghostStore.getItem(k) || '';
        total += v.length;
        let lap = Infinity;
        try { lap = JSON.parse(v).lapTime ?? Infinity; } catch { /* ignore */ }
        entries.push({ k, lap });
      }
      if (total <= GHOST_TOTAL_BUDGET && keys.length <= GHOST_MAX_COUNT) break;
      // Drop the slowest ghost first, never the one just saved.
      const victim = entries.filter((e) => e.k !== GHOST_PREFIX + key).sort((a, b) => b.lap - a.lap)[0];
      if (!victim) break;
      ghostStore.removeItem(victim.k);
      pruned++;
    }
    return { ok: true, pruned };
  } catch (e) { return { ok: false, reason: 'error' }; }
}

class App {
  constructor() {
    this.canvas = document.getElementById('game');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.input = new Input();
    this.audio = new AudioSystem();
    this.profile = loadProfile();
    this.audio.setVolume(this.profile.settings.volume);
    this.audio.setEnabled(this.profile.settings.sound);
    this.input.setTouchPrefs(this.profile.settings.touch);
    this._initTouchScreen();
    this.ui = new UI(this);
    this.race = null;
    this.horizon = null;
    this.demo = null;          // attract-mode race behind the main menu (or null)
    this._demoIdx = 0;         // rotates the demo through a few circuits
    this._demoFailures = 0;
    this.raceCtx = null;
    this.lastRaceConfig = null;
    this.paused = false;
    this.clock = new THREE.Clock();

    window.addEventListener('resize', () => this.onResize());
    // The portal's mute button wins over the in-game volume; an ad freezes the
    // simulation and silences the game while it is on screen.
    this._siteMuted = false;
    this._adPaused = false;
    platform.onMute((muted) => { this._siteMuted = muted; this.audio.setSiteMuted(muted); });
    platform.onAdStart(() => this._pauseForAd());
    platform.onAdEnd(() => this._resumeFromAd());

    // First user gesture unlocks audio — and the handler stays registered:
    // on iOS an interruption (call, lock screen, backgrounding) can suspend
    // the AudioContext again long after the first gesture, and only a gesture
    // can resume it (VEL-002). Every gesture retries the resume.
    const unlock = () => {
      this.audio.init();
      this.audio.resume().then((ok) => { if (!ok) this._showAudioNotice(); });
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('touchstart', unlock, { passive: true });
    window.addEventListener('click', unlock);
    window.addEventListener('keydown', unlock);
    // no engine drone from a background tab or a locked phone; on return, try
    // to resume right away and fall back to the next tap (iOS needs a gesture).
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { this.audio.setHidden(true); return; }
      this.audio.setHidden(false);
      this.audio.resume().then((ok) => { if (!ok) this._showAudioNotice(); });
    });

    // Start loading the five GLB cars in the background: the idle menu, garage
    // and races use them once ready and fall back to procedural cars until then.
    preloadGlbCars().then(() => this._refreshIdleCars());
    // Same for the traffic vehicles: Free Roam only picks a traffic shape once
    // its template is loaded, so a slow preload degrades to the old mix.
    preloadTrafficCars();
    // Same for the road surface textures (Poly Haven asphalt, CC0, 512 px):
    // tracks and world roads draw them when loaded, flat colour until then.
    preloadRoadTextures();
    // Same for the Mint scenery props: races and Free Roam add them once ready.
    // A race or world built before the templates land would have no Mint props
    // at all, so startRace/startHorizon wait for this (capped, never blocking play).
    this._mintReady = preloadMintScenery();
    this._buildIdleScene();
    this.ui.mainMenu();
    // VEL-003: if storage is memory-only, say so up front, not just on save.
    if (platform.storageMode === 'memory') this._reportTemporarySave();
    platform.loadingStop();   // first playable screen is ready
    document.getElementById('loading').style.opacity = '0';
    setTimeout(() => document.getElementById('loading').remove(), 450);
    this.renderer.setAnimationLoop(() => this.frame());
  }

  /** An ad is on screen: freeze the simulation and silence the game. */
  _pauseForAd() {
    const live = this.race || this.horizon;
    this._adPaused = !!(live && !this.paused);
    if (live && !this.paused) { this.paused = true; live.setPaused(true); }
    this.audio.setSiteMuted(true);
  }

  /** The ad ended: only resume if the ad paused us, and keep the site mute as it was. */
  _resumeFromAd() {
    this.audio.setSiteMuted(!!this._siteMuted);
    if (!this._adPaused) return;
    this._adPaused = false;
    const live = this.race || this.horizon;
    if (live) { this.paused = false; live.setPaused(false); }
  }

  // A showroom with the player's current car, shown behind the menus.
  _buildIdleScene() {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a141a);
    scene.fog = new THREE.Fog(0x0a141a, 18, 45);
    scene.add(new THREE.HemisphereLight(0x8ab4ff, 0x1a1c24, 1.6));
    const key = new THREE.SpotLight(0xffffff, 260, 40, 0.42, 0.6, 1.6); key.position.set(2, 11, 4); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); scene.add(key); scene.add(key.target);
    const rim = new THREE.DirectionalLight(0xff6b1a, 2.5); rim.position.set(-6, 3, -6); scene.add(rim);
    const fill = new THREE.DirectionalLight(0x00e5c7, 1.2); fill.position.set(6, 2, -4); scene.add(fill);
    const floor = new THREE.Mesh(new THREE.CircleGeometry(30, 48), new THREE.MeshStandardMaterial({ color: 0x14161c, roughness: 0.35, metalness: 0.5 }));
    floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
    const disc = new THREE.Mesh(new THREE.CylinderGeometry(3.6, 3.8, 0.12, 48), new THREE.MeshStandardMaterial({ color: 0x1f2230, roughness: 0.3, metalness: 0.6 }));
    disc.position.y = 0.06; disc.receiveShadow = true; scene.add(disc);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(3.7, 0.04, 8, 64), new THREE.MeshStandardMaterial({ color: 0xff6b1a, emissive: 0xff6b1a, emissiveIntensity: 2 }));
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.13; scene.add(ring);
    // simple reflections for the paint
    const pm = new THREE.PMREMGenerator(this.renderer);
    const envScene = new THREE.Scene();
    envScene.add(new THREE.Mesh(new THREE.SphereGeometry(30, 12, 8), new THREE.MeshBasicMaterial({ color: 0x2a3140, side: THREE.BackSide })));
    for (const [x, y, z] of [[10, 12, 6], [-8, 10, -6], [0, 14, -10]]) { const l = new THREE.Mesh(new THREE.BoxGeometry(6, 1, 12), new THREE.MeshBasicMaterial({ color: 0xffffff })); l.position.set(x, y, z); l.lookAt(0, 0, 0); envScene.add(l); }
    scene.environment = pm.fromScene(envScene, 0.04).texture;
    pm.dispose();
    this.idle = { scene, camera: new THREE.PerspectiveCamera(40, 1, 0.1, 100), cars: [], t: 0, pivot: new THREE.Group() };
    scene.add(this.idle.pivot);
    this.idle.pivot.position.set(0, 0.12, 0);
    this._refreshIdleCars();
    this.onResize();
  }

  _refreshIdleCars() {
    if (!this.idle) return;
    for (const c of this.idle.cars) { this.idle.pivot.remove(c); disposeCarMesh(c); }
    this.idle.cars = [];
    // the model loads asynchronously: if another refresh starts before it lands, only the
    // latest one adds its car (otherwise two calls in a row would stack two cars)
    const token = this.idle.token = (this.idle.token || 0) + 1;
    import('./car.js').then(async ({ buildCarMesh }) => {
      // Wait for the GLB cars so the menu shows the real model, not the
      // procedural stand-in, when the player's car is one of the five.
      await preloadGlbCars();
      if (token !== this.idle.token) return;
      const car = getCar(this.profile.selected);
      const m = buildCarMesh(car.shape, PLAYER_COLORS[paintOf(this.profile)]);
      this.idle.pivot.add(m);
      this.idle.cars.push(m);
    });
  }

  onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h);
    this.input.refreshDevice();   // rotation can change the phone/tablet call
    if (this.idle) { this.idle.camera.aspect = w / h; this.idle.camera.fov = fitFov(40, w / h); this.idle.camera.updateProjectionMatrix(); }
    if (this.race) this.race.resize();
    if (this.horizon) this.horizon.resize();
    if (this.demo) this.demo.resize();
  }

  // ------------------------------------------------------------ Phones: portrait + landscape, full screen
  // Both orientations play: no rotate overlay, no landscape lock.
  _initTouchScreen() {
    this._appMQ = matchMedia('(display-mode: fullscreen), (display-mode: standalone)');
    this.input.onFullscreen = () => this.fullscreenTap();
    // On CrazyGames the touch HUD has no fullscreen button at all: the
    // portal draws its own. Everywhere else it shows while not fullscreen.
    const sync = () => this.input.setFullscreenButton(!this.isFullscreen() && !this.isCrazyGames);
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    sync();
    // Starting to drive from a tap goes full screen (the browser only allows it during a tap).
    document.addEventListener('click', (e) => {
      if (!this.input.isTouchDevice || !this.input.touchPrefs.fullscreen) return;
      if (e.target.closest && e.target.closest('[data-start],[data-fresh],[data-resume],[data-drive]')) this.enterFullscreen();
    }, true);
  }

  fullscreenSupported() { const d = document.documentElement; return !!(d.requestFullscreen || d.webkitRequestFullscreen); }
  /** True on CrazyGames (the portal supplies fullscreen itself). */
  get isCrazyGames() { return platform.name === 'crazygames'; }
  /** Custom fullscreen is allowed only where the portal does not supply its own. */
  fullscreenAllowed() { return this.fullscreenSupported() && !this.isCrazyGames; }
  isFullscreen() { return !!(document.fullscreenElement || document.webkitFullscreenElement) || this._appMQ.matches || navigator.standalone === true; }

  enterFullscreen() {
    // CrazyGames prohibits custom in-game fullscreen buttons and requests:
    // the platform supplies fullscreen itself.
    if (this.isCrazyGames) return;
    if (this.isFullscreen() || !this.fullscreenSupported()) return;
    const d = document.documentElement;
    try {
      const p = d.requestFullscreen ? d.requestFullscreen({ navigationUI: 'hide' }) : d.webkitRequestFullscreen();
      if (p && p.catch) p.catch(() => {});
    } catch (e) { /* refused */ }
  }

  /** The fullscreen button: full screen where the browser allows it, otherwise how to get it (iPhone). */
  fullscreenTap() {
    if (this.fullscreenSupported()) this.enterFullscreen();
    else this.ui.toast('For full screen on iPhone: tap Share, then “Add to Home Screen”, and open Velocity Isle from your home screen.', 7000);
  }

  /** First drive on a touch screen: drive with the default layout, no
   * blocking chooser (direct gameplay). The layout can be changed any time
   * from the pause menu. Portrait and landscape both play, so there is no
   * rotate pause. */
  _touchGuard() {
    const raceDone = this.race && this.race.state === 'finished';
    const busy = raceDone || this.ui.mapOpen || this.ui.worldPanelClose;
    if (this.input.touchVisible && !this.paused && !busy && !this.input.touchPrefs.chosen) {
      const t = this.profile.settings.touch = { ...TOUCH_DEFAULTS, ...(this.profile.settings.touch || {}), chosen: true };
      this.input.setTouchPrefs(t);
      this.save();
      this.ui.toast('Touch controls: change the layout any time from the pause menu', 4000);
    }
  }

  frame() {
    const dt = Math.min(this.clock.getDelta(), 0.1);
    if (this.race || this.horizon) {
      this._touchGuard();
      let pauseKey = this.input.justPressed('Escape') || this.input.touch.pause;
      for (const pd of connectedPads()) if (this.input.read('none', pd.index, -1).pause) pauseKey = true;
      if (pauseKey && !this.input.editing && !(this.race && this.race.state === 'finished')) {
        if (this.ui.mapOpen) this.closeMap();
        else if (this.ui.worldPanelClose) this.ui.worldPanelClose();   // garage / championship screen over the world
        else this.togglePause();
      }
      if (this.race) {
        if (!this.paused) this.race.update(dt);
        this.race.render();
      } else {
        if (!this.paused) {
          this.horizon.update(dt);
          if (this.horizon.requestMap) { this.horizon.requestMap = false; this.openMap(); }
        }
        if (this.garage3d) { this.garage3d.update(dt); this.garage3d.render(); }   // inside a garage: its room instead of the island
        else this.horizon.render();
      }
    } else if (this.demo) {
      // Attract mode: a live AI race behind the menu. Any error here must
      // never break the menu: after two bad frames the demo stops and the
      // turntable showroom takes over.
      try {
        if (!this.paused) this.demo.update(dt);
        // update() can finish the demo (onFinish stops it and restarts a new
        // one): only render while a demo is still live.
        if (this.demo) this.demo.render();
      } catch (e) {
        console.warn('[demo] frame failed, stopping demo', e);
        this._demoFailures = (this._demoFailures || 0) + 1;
        if (this._demoFailures >= 2) this._stopDemo();
      }
    } else if (this.idle) {
      this.idle.t += dt;
      this.idle.pivot.rotation.y = this.idle.t * 0.35;
      // keep the car on the right-hand side, clear of the centred menu panel
      const wide = window.innerWidth > 900;
      const portrait = window.innerHeight > window.innerWidth;
      this.idle.camera.position.set(wide ? 5 : 0, 2.6 + Math.sin(this.idle.t * 0.3) * 0.2, portrait ? 18 : 13);
      this.idle.camera.lookAt(wide ? -6 : 0, 0.5, 0);
      this.renderer.render(this.idle.scene, this.idle.camera);
    }
    this.input.endFrame();
  }

  // ------------------------------------------------------------ Attract-mode demo
  /** Circuits the menu demo rotates through (short, varied scenery). */
  static DEMO_TRACKS = ['sunrise', 'coastal', 'monza', 'pinecrest'];

  /** Start the live demo behind the main menu: an AI-driven race on a real
   * circuit, chase camera, muted, looping. Safe to call any time: it starts
   * only on the menu (no race, no world, no demo already running) and any
   * failure leaves the turntable showroom in place, never a blank screen. */
  async _startDemo() {
    if (this.demo || this.race || this.horizon) return;
    if (document.hidden) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;   // keep the turntable
    try {
      // Let the menu paint first, then build the race world in the background.
      await new Promise((r) => setTimeout(r, 400));
      if (this.demo || this.race || this.horizon || document.hidden) return;
      await this._mintReadySoon();
      if (this.demo || this.race || this.horizon || document.hidden) return;
      const track = getTrack(App.DEMO_TRACKS[this._demoIdx % App.DEMO_TRACKS.length]);
      this._demoIdx++;
      const car = getCar(this.profile.selected);
      // The "player" car is AI-driven (autopilot, set by the Race when
      // attract is true); the five AI opponents use the quick-race field.
      const players = [this._playerEntry(
        { name: 'Velocity', colorIndex: paintOf(this.profile), control: 'wasd' }, 0,
        effectiveStats(car, { engine: 2, tires: 2, brakes: 2, aero: 2 }), car.shape)];
      const ai = quickField(5, 0.8, car.id);
      this.demo = new Race({
        renderer: this.renderer,
        config: { track, laps: 3, players, ai, mode: 'quick', quality: this.profile.settings.quality, attract: true },
        input: this.input, audio: this.audio,
        onFinish: () => { this._stopDemo(); this._startDemo(); },   // loop: next circuit
      });
      this.demo.players[0].autopilot = true;
      // The Race constructor shows the HUD layer and the touch controls: the
      // demo is a backdrop, so both stay hidden.
      document.getElementById('hud-layer').classList.add('hidden');
      this.input.setTouchVisible(false);
      this._demoFailures = 0;
    } catch (e) {
      console.warn('[demo] could not start, keeping the turntable', e);
      this.demo = null;
    }
  }

  /** Stop the demo cleanly (entering any mode) and leave nothing behind. */
  _stopDemo() {
    if (!this.demo) return;
    try { this.demo.dispose(); } catch (e) { /* already gone */ }
    this.demo = null;
    this.input.setTouchVisible(false);
  }

  // ------------------------------------------------------------ Races
  _playerEntry(p, i, stats, shape) {
    const c = getControl(p.control || (i === 0 ? 'wasd' : 'arrows'));
    return { name: p.name, color: PLAYER_COLORS[p.colorIndex % PLAYER_COLORS.length], stats, shape, scheme: c.scheme, pad: c.pad };
  }

  startQuickRace(mode) {
    const st = this.setup;
    const track = getTrack(st.trackId);
    const nPlayers = mode === 'split' ? 2 : 1;
    const players = st.players.slice(0, nPlayers).map((p, i) => {
      const car = getCar(p.carId);
      return this._playerEntry(p, i, effectiveStats(car, { engine: 2, tires: 2, brakes: 2, aero: 2 }), car.shape);
    });
    const dynamic = st.difficulty === 3;
    const difficulty = dynamic ? 0.85 : ([0.45, 0.75, 1.0][st.difficulty] ?? 0.75);
    const ai = mode === 'timetrial' ? [] : quickField(st.aiCount, difficulty, st.players[0].carId);
    const ghost = mode === 'timetrial' ? loadGhost(`${track.id}:${st.players[0].carId}`) : null;
    const laps = track.open ? 1 : st.laps;
    this.startRace({ track, laps, players, ai, mode, ghost, dynamic, quality: this.profile.settings.quality }, { mode, trackName: track.name, laps, trackId: track.id, carId: st.players[0].carId, hasGhost: !!ghost, dynamic, stage: !!track.open });
  }

  /** Enter pressed at a marker in the world: race an event, open a championship or the garage. */
  onWorldMarker(marker) {
    if (marker.kind === 'event') this.startHorizonEvent(marker);
    else if (marker.kind === 'garage') this.openGarage(marker);
    else if (marker.kind === 'series') this.openSeries(marker);
  }

  /** Pause the world under a full-screen panel; `show(close)` draws it and must call close() to leave. */
  _worldPanel(show, after = () => {}) {
    const hz = this.horizon;
    if (!hz || this.race) return;
    this.paused = true;
    hz.setPaused(true);
    platform.gameplayStop();
    const close = () => {
      this.ui.worldPanelClose = null;
      this.ui.hide();
      this.paused = false;
      hz.setPaused(false);
      hz.promptCooldown = 1.5;
      platform.gameplayStart();
      after();
    };
    this.ui.worldPanelClose = close;
    show(close);
  }

  /** A garage in the world: Festival HQ (everything), the dealership (buy) or a tuning shop (upgrades). */
  openGarage(marker = this.horizon && this.horizon.world.garages[0]) {
    const hz = this.horizon;
    if (this.garage3d) this.garage3d.dispose();
    document.body.classList.add('in-garage');   // hides the driving HUD
    // Skeleton while the 3D room builds, so the tap never lands on a blank screen.
    this._worldPanel((close) => {
      this.ui.skeletonScreen('Garage');
      setTimeout(() => {
        if (!this.ui.worldPanelClose) return;   // the panel was closed already
        this.garage3d = new GarageStage(this.renderer, marker.type);
        this.ui.garage({ inWorld: true, mode: marker.type, name: marker.name, stage: this.garage3d, onClose: close });
      }, 60);
    }, () => {
      this._closeGarageStage();
      hz.swapCar(); hz.onGarageClosed();
    });
  }

  openSeries(marker) {
    this._worldPanel((close) => this.ui.seriesPanel(marker.series, { onClose: close, onRace: () => { this.ui.worldPanelClose = null; this.horizon.paused = false; this.startWorldSeriesRace(marker); } }));
  }

  /** Pause menu → "Go to garage": fast travel to Festival HQ and open it. */
  goToGarage() {
    const hz = this.horizon;
    if (!hz) return;
    this.paused = false;
    hz.setPaused(false);
    this.ui.hide();
    hz.teleportTo(hz.world.garages[0]);
    this.openGarage(hz.world.garages[0]);
  }

  /** A championship round raced from its venue; the results screen returns to the world. */
  startWorldSeriesRace(marker) {
    const hz = this.horizon;
    hz.saveState();
    hz.suspend();
    this.startCareerRace(marker.series, marker);
  }

  startCareerRace(seriesId, marker = null) {
    const series = getSeries(seriesId);
    const st = seriesState(this.profile, seriesId);
    const ev = series.events[st.event];
    if (!ev) return;
    const track = getTrack(ev.track);
    const car = getCar(this.profile.selected);
    const players = [this._playerEntry({ name: this.profile.name, colorIndex: paintOf(this.profile), control: this.profile.settings.p1Control }, 0, playerStats(this.profile), car.shape)];
    const ai = seriesField(series);
    this.startRace({ track, laps: ev.laps, players, ai, mode: 'career', quality: this.profile.settings.quality },
      { mode: 'career', seriesId, trackName: track.name, laps: ev.laps, trackId: track.id, carId: car.id, marker });
  }

  /** Wait for the Mint scenery templates; capped so a slow load never holds up play. */
  _mintReadySoon() {
    return Promise.race([this._mintReady, new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
  }

  // ------------------------------------------------------------ Free Roam
  async startHorizon() {
    this._stopDemo();
    await this._mintReadySoon();
    this.disposeRace();
    this.disposeHorizon();
    this.ui.hide();
    this.audio.init();
    this.horizon = new Horizon({
      renderer: this.renderer, input: this.input, audio: this.audio, profile: this.profile, quality: this.profile.settings.quality,
      onEvent: (marker) => this.onWorldMarker(marker),
      onSave: () => this.save(),
      onLevel: () => this._refreshIdleCars(),
    });
    this.paused = false;
    platform.gameplayStart();
  }

  /** Drive-up event inside Free Roam: run the circuit as a race, then return to the world. */
  startHorizonEvent(marker) {
    const hz = this.horizon;
    if (!hz) return;
    hz.saveState();
    hz.suspend();
    const car = getCar(this.profile.selected);
    const players = [this._playerEntry({ name: this.profile.name, colorIndex: paintOf(this.profile), control: this.profile.settings.p1Control }, 0, playerStats(this.profile), car.shape)];
    const ai = quickField(marker.ai, 0.85, car.id);
    const laps = marker.track.open ? 1 : marker.laps;
    this.startRace({ track: marker.track, laps, players, ai, mode: 'horizon', dynamic: true, quality: this.profile.settings.quality },
      { mode: 'horizon', eventId: marker.id, trackName: marker.track.name, laps, trackId: marker.track.id, carId: car.id, dynamic: true, stage: !!marker.track.open, marker });
  }

  /** Back to the world after an event (results screen "Back to Free Roam"). */
  returnToHorizon() {
    const marker = this.raceCtx && this.raceCtx.marker;
    this.disposeRace();
    this.paused = false;
    this.ui.hide();
    if (this.horizon) this.horizon.resume(marker);
    else this.startHorizon();
    platform.gameplayStart();
  }

  quitHorizon() {
    if (this.horizon) this.horizon.saveState();
    this.disposeHorizon();
    this.paused = false;
    this.ui.mapOpen = false;
    this.ui.worldPanelClose = null;
    platform.gameplayStop();
    this.ui.mainMenu();
  }

  _closeGarageStage() {
    if (this.garage3d) { this.garage3d.dispose(); this.garage3d = null; }
    document.body.classList.remove('in-garage');
  }

  disposeHorizon() {
    this._closeGarageStage();
    if (this.horizon) { this.horizon.dispose(); this.horizon = null; }
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
  }

  openMap(fromPause = false) {
    if (!this.horizon || this.race) return;
    this.paused = true;
    this.horizon.setPaused(true);
    platform.gameplayStop();
    this.ui.horizonMap(fromPause);
  }

  closeMap() {
    this.ui.mapOpen = false;
    // the key that closed the map must not reopen it on the next frame
    for (const k of ['KeyM', 'Tab']) this.input.pressed.delete(k);
    if (!this.horizon) return;
    this.horizon.requestMap = false;
    this.paused = false;
    this.horizon.setPaused(false);
    platform.gameplayStart();
    this.ui.hide();
  }

  setWaypoint(marker) { if (this.horizon) this.horizon.setWaypoint(marker); }

  fastTravel(marker) {
    if (!this.horizon) return;
    this.horizon.teleportTo(marker);
    this.closeMap();
  }

  async startRace(config, ctx) {
    this._stopDemo();
    await this._mintReadySoon();
    this.disposeRace();
    this.lastRaceConfig = { config, ctx };
    this.raceCtx = ctx;
    this.ui.hide();
    this.audio.init();
    this.race = new Race({ renderer: this.renderer, config, input: this.input, audio: this.audio, onFinish: (results) => this.onRaceFinished(results) });
    this.paused = false;
    platform.gameplayStart();
  }

  onRaceFinished(results) {
    platform.gameplayStop();
    const ctx = { ...this.raceCtx };
    const me = results.find(r => r.isPlayer && r.playerIndex === 0);
    if (me && me.bestLap && ctx.carId) {
      const lap = recordBestLap(this.profile, ctx.trackId, ctx.carId, me.bestLap);
      if (lap.newBest) ctx.newBest = me.bestLap;
      if (!lap.cloudOk) this._reportSaveFailure(true); // VEL-AUD-001: best lap kept locally, cloud sync failed
    }
    if (ctx.mode === 'timetrial' && this.race) {
      const g = this.race.ghostCandidate();
      const key = `${ctx.trackId}:${ctx.carId}`;
      const prev = loadGhost(key);
      if (g && (!prev || g.lapTime < prev.lapTime)) {
        const res = saveGhost(key, g);
        if (res.ok) {
          ctx.ghostSaved = true;
          if (res.pruned) console.info(`[ghost] saved ${key}, pruned ${res.pruned} older ghost(s)`);
        } else {
          console.warn(`[ghost] not saved (${res.reason}): ${key}`);
          this.ui.toast('Ghost too large to save. Best lap kept for this session only', 4000);
        }
      }
    }
    if (ctx.mode === 'career') {
      ctx.career = applyCareerResult(this.profile, ctx.seriesId, results);
      if (!ctx.career.cloudOk) this._reportSaveFailure(true); // VEL-AUD-001: points/prize kept locally, cloud sync failed
      this._refreshIdleCars();
    }
    if (ctx.mode === 'horizon' && me && this.horizon) {
      const field = results.length;
      const credits = Math.round((EVENT_PRIZE[me.rank - 1] || 200) * (ctx.laps > 2 ? 1.3 : 1));
      const xp = 500 + Math.max(0, field - me.rank) * 90 + (me.rank === 1 ? 500 : me.rank <= 3 ? 200 : 0);
      this.profile.money += credits;
      this.profile.stats.races++;
      if (me.rank === 1) this.profile.stats.wins++;
      if (me.rank <= 3) this.profile.stats.podiums++;
      const prev = this.profile.horizon.events[ctx.eventId];
      if (!prev || me.rank < prev) this.profile.horizon.events[ctx.eventId] = me.rank;
      this.horizon.addXp(xp);
      ctx.horizonReward = { credits, xp };
      this.save();
    }
    document.getElementById('hud-layer').classList.add('hidden');
    this.ui.results(results, ctx);
    // Natural break (race over): a midgame ad may run here on Full Launch. While
    // the ad request is pending the results screen is locked behind a veil, so
    // the player cannot interact with it until the platform reports completion
    // or failure; the veil always lifts when the request settles, fails or
    // times out. Basic Launch has no ads and canShowAds stays false, so this
    // is a no-op there. The plain-web path has no SDK and no ad, so no block.
    if (platform.canShowAds) {
      this.ui.showAdVeil();
      platform.midgameAd().finally(() => this.ui.hideAdVeil());
    }
  }

  restartRace() {
    if (!this.lastRaceConfig) return this.ui.mainMenu();
    const { config, ctx } = this.lastRaceConfig;
    if (ctx.mode === 'timetrial') { config.ghost = loadGhost(`${ctx.trackId}:${ctx.carId}`); ctx.hasGhost = !!config.ghost; }
    if (ctx.mode === 'career') {
      // Career events can't be replayed once scored; only allow restart mid-race.
      if (this.race && this.race.state !== 'finished') { this.startRace(config, ctx); return; }
      return this.horizon ? this.returnToHorizon() : this.ui.mainMenu();
    }
    this.startRace(config, ctx);
  }

  quitRace() {
    if (this.horizon) return this.returnToHorizon();
    this.disposeRace();
    this.paused = false;
    platform.gameplayStop();
    this.ui.mainMenu();
  }

  /** Leave a finished race and show a menu screen ('menu' | 'career'). */
  leaveRace(where = 'menu') {
    // championships are raced from the world, so they go back to it
    if (where === 'horizon' || (where === 'career' && this.horizon)) return this.returnToHorizon();
    this.disposeRace();
    this.paused = false;
    platform.gameplayStop();
    this.ui.mainMenu();
  }

  disposeRace() {
    if (this.race) { this.race.dispose(); this.race = null; }
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
  }

  togglePause() {
    const live = this.race || this.horizon;
    if (!live) return;
    this.paused = !this.paused;
    live.setPaused(this.paused);
    if (this.paused) { platform.gameplayStop(); this.ui.pause(); } else { platform.gameplayStart(); this.ui.hide(); }
  }

  // ------------------------------------------------------------ Profile
  save() {
    const ok = saveProfile(this.profile);
    if (!ok) { this._reportSaveFailure(); return false; }
    if (platform.storageMode === 'memory') this._reportTemporarySave();
    return ok;
  }

  /** Sound could not be resumed without a tap (iOS after an interruption):
   * say so once, and the next tap restores it via the unlock handler. */
  _showAudioNotice() {
    if (!this.audio.ctx) return;
    const now = Date.now();
    if (now - (this._lastAudioWarn || 0) < 30000) return;
    this._lastAudioWarn = now;
    this.ui.toast('Sound is paused. Tap anywhere to restore it', 5000);
  }

  /** Storage is memory-only (VEL-003): the save landed, but it is lost on
   * reload. Say so plainly, throttled so autosaves cannot spam. */
  _reportTemporarySave() {
    console.warn('[save] storage is memory-only. Progress will be lost on reload');
    const now = Date.now();
    if (now - (this._lastTempSaveWarn || 0) > 60000) {
      this._lastTempSaveWarn = now;
      this.ui.toast('Progress is temporary. This browser is blocking storage, so it will be lost when you reload', 7000);
    }
  }

  /** A failed cloud save must be visible, never silent: log it and tell the
   * player. Autosaves are throttled to once a minute so they cannot spam;
   * a purchase or race result is a transaction the player just made, so its
   * warning always shows (force). The career data is still kept in the
   * local fallback copy. */
  _reportSaveFailure(force = false) {
    console.warn('[save] cloud save failed. Progress kept on this device only', platform.storageError || '');
    const now = Date.now();
    if (!force && now - (this._lastSaveWarn || 0) <= 60000) return;
    this._lastSaveWarn = now;
    this.ui.toast('Cloud save failed. Progress saved on this device only', 5000);
  }
  resetProfile() { this.profile = resetProfile(); this.setup = null; this._refreshIdleCars(); this.input.setTouchPrefs(this.profile.settings.touch); }
  // VEL-AUD-001: a purchase goes through locally even when the cloud save fails;
  // the failure is reported at the moment of the transaction, never silently.
  buyCar(id, paint) { const r = buyCar(this.profile, id, paint); if (r.ok) { this._refreshIdleCars(); if (!r.cloudOk) this._reportSaveFailure(true); } return r.ok; }
  buyUpgrade(carId, upId) { const r = buyUpgrade(this.profile, carId, upId); if (r.ok && !r.cloudOk) this._reportSaveFailure(true); return r.ok; }
  restartSeries(id) { if (!restartSeries(this.profile, id)) this._reportSaveFailure(true); }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen?.();
    else this.fullscreenTap();
  }
}

// All modules are loaded: say so, and give the browser one frame to paint it before the
// (synchronous) renderer and menu set-up below blocks the main thread.
const loadingSub = document.querySelector('#loading .sub');
if (loadingSub) loadingSub.textContent = 'Starting engine…';
await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

try {
  // Platform first: the save system (career.js) reads through platform.storage,
  // so init must finish before the App loads the profile. Never throws: on the
  // web build, or when the SDK is missing/slow, this stays on the web platform.
  await platform.init();
  // The About section is static HTML, written for the independent web build.
  // On CrazyGames its wording must match the portal: platform ads may run
  // between races, fullscreen comes from the site, and career progress syncs
  // to the player's account. The web text is left exactly as written.
  if (platform.isCrazyGames) {
    const free = document.getElementById('about-free-answer');
    if (free) free.textContent = 'Yes. The whole game is free to play, with no in-app purchases and no account. On CrazyGames it may show short platform advertisements between races, which keep it free.';
    const fs = document.getElementById('about-fullscreen-note');
    if (fs) fs.textContent = 'Play with the phone sideways; use the site’s full-screen button to play full screen.';
    const save = document.getElementById('about-save-answer');
    if (save) save.textContent = 'On CrazyGames your career is saved to your CrazyGames account, so it follows you between devices. Time-trial ghosts stay on this device only. Nothing else is uploaded.';
  }
  // VEL-001: loadingStart already fired inside platform.init() the moment the
  // SDK was usable; this call is a deduped no-op on CrazyGames and keeps the
  // web path (no SDK) unchanged.
  platform.loadingStart();
  window.app = new App();
} catch (err) {
  // No WebGL (or another start-up failure): close the loading lifecycle
  // (VEL-AUD-002: exactly once, guarded in platform.loadingStop), clear the
  // loading screen and show the About page instead.
  console.error(err);
  try { platform.loadingStop(); } catch { /* loadingStop must never break the fallback */ }
  document.getElementById('loading')?.remove();
  const about = document.getElementById('about');
  if (about) {
    about.querySelectorAll('.about-backbar, .about-back, .about-done').forEach((b) => b.remove());
    about.querySelector('.about-panel')?.insertAdjacentHTML('afterbegin', '<p class="notice">Velocity Isle could not start: this browser or device does not seem to support WebGL. Try a current version of Chrome, Edge, Firefox or Safari, with hardware acceleration turned on.</p>');
    about.classList.remove('hidden');
  }
}
