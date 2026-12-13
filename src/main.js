import * as THREE from 'three';
import { Input, getControl, TOUCH_DEFAULTS } from './input.js';
import { AudioSystem } from './audio.js';
import { UI } from './ui.js';
import { preloadGlbCar, preloadGlbCars, preloadTrafficCars, glbReady, GLB_CARS, MINT_CARS, TRAFFIC_CARS, disposeCarMesh } from './glbcars.js';
import { preloadRoadTextures } from './roadtex.js';
import { fitFov } from './scenekit.js';
import { getCar, getSeries, SERIES, PLAYER_COLORS, effectiveStats, EVENT_PRIZE } from './data.js';
import { platform } from './platform/index.js';
import { safeStorage } from './platform/web.js';
// PERF: the gameplay modules (race.js, horizon.js + the world, garage3d.js,
// mintscenery.js, tracks.js) are NOT statically imported: the menu loads only
// the menu graph (~14 files), and these load lazily on first use — prefetched
// in the background once the menu is up (see _prefetchGameplay below), so PLAY
// rarely waits for them. Each loader caches its module after the first import.
const _lazy = (path) => { let p = null; return () => p || (p = import(path).catch((e) => { p = null; throw e; })); };
const _raceMod = _lazy('./race.js');
const _horizonMod = _lazy('./horizon.js');
const _garageMod = _lazy('./garage3d.js');
const _mintMod = _lazy('./mintscenery.js');
const _tracksMod = _lazy('./tracks.js');
import {
  loadProfile, saveProfile, resetProfile, seriesState, seriesField, quickField, playerStats,
  applyCareerResult, restartSeries, buyCar, buyUpgrade, recordBestLap, explicitPaintOf,
} from './career.js';

// The static About section in index.html is for crawlers and no-JS visitors; with JS running it
// lives behind the main menu's "About Velocity Isle" button (UI.openAbout).
document.getElementById('about')?.classList.add('hidden');
document.querySelector('#about .boot-failure')?.remove();   // watchdog notice: the module did boot after all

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
// AUD6-INFO-10: championships completed as a 0-100 percentage — the game's
// progression milestone for reportGameCompletedPercentage (100 = every
// championship won). The value only moves forward: a series cannot un-complete.
const completionPct = (p) => Math.round((SERIES.filter((s) => (p.series[s.id] || {}).complete).length / SERIES.length) * 100);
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
      // W6-5: a quota-failed local write must not delete the only copy:
      // remove the source only once the ghost is confirmed local (or a
      // local copy already exists); otherwise leave it for the next boot.
      if (v === null || ghostStore.getItem(nk) !== null || ghostStore.setItem(nk, v) !== false) {
        try { platform.storage.removeItem(k); } catch { /* ignore */ }
      }
    }
    for (const k of platform.storage.keys(GHOST_PREFIX)) {
      const v = platform.storage.getItem(k);
      // Only remove from the platform store when the ghost was actually moved:
      // on the web build the platform store IS local storage, so deleting here
      // would erase ghosts that are already local (they vanished on next boot).
      // AUD6-MED-02: remove FIRST, then save locally — since the cycle-3
      // LOW-03 fix, removeItem also drops the local copy, so saving first
      // and removing after deletes the ghost just written.
      if (v !== null && ghostStore.getItem(k) === null) {
        // W6-5: confirm the local write lands BEFORE removing the source;
        // on quota failure the platform copy stays for the next boot. The
        // remove also drops the local copy (AUD6-MED-02), so write again
        // after it — the first write proved the bytes fit, and the remove
        // frees that same space, so the rewrite cannot newly fail on quota.
        if (ghostStore.setItem(k, v) !== false) {
          try { platform.storage.removeItem(k); } catch { /* ignore */ }
          ghostStore.setItem(k, v);
        }
      }
    }
  } catch (e) { /* storage unavailable or full */ }
}
migrateLegacySaves();
function loadGhost(key) {
  try {
    const raw = ghostStore.getItem(GHOST_PREFIX + key);
    if (raw) { const g = JSON.parse(raw); return g && Number.isFinite(g.lapTime) ? g : null; }
    // One-time migration: a ghost saved to the cloud by an older build moves
    // to local storage (and off the cloud, freeing its quota). AUD6-MED-02:
    // remove from the cloud FIRST, then save locally — since the cycle-3
    // LOW-03 fix, removeItem also drops the local copy, so the old order
    // (save, then remove) deleted the ghost just written and it was lost
    // on the next boot.
    const cloud = platform.storage.getItem(GHOST_PREFIX + key);
    if (cloud) {
      // W6-5: confirm the local write before removing the cloud copy (see
      // migrateLegacySaves); on failure keep the cloud copy and retry on
      // the next load. The ghost is returned either way.
      if (ghostStore.setItem(GHOST_PREFIX + key, cloud) !== false) {
        try { platform.storage.removeItem(GHOST_PREFIX + key); } catch { /* ignore */ }
        ghostStore.setItem(GHOST_PREFIX + key, cloud);
      }
      const g = JSON.parse(cloud); return g && Number.isFinite(g.lapTime) ? g : null;
    }
    return null;
  } catch (e) { return null; }
}
/** Save a ghost locally. Returns { ok, pruned } or { ok: false, reason }. */
function saveGhost(key, data) {
  try {
    const json = JSON.stringify(data);
    if (json.length > GHOST_MAX_CHARS) return { ok: false, reason: 'too-large' };
    // Drop the slowest ghosts first, never the one being saved, until the
    // store fits the budget/count with `reserve` chars / `reserveCount`
    // slots held for a write that has not landed yet.
    const prune = (reserve = 0, reserveCount = 0) => {
      let pruned = 0;
      for (;;) {
        const keys = ghostStore.keys(GHOST_PREFIX);
        let total = 0;
        const entries = [];
        for (const k of keys) {
          const v = ghostStore.getItem(k) || '';
          total += v.length;
          let lap = Infinity;
          try { const lt = JSON.parse(v).lapTime; lap = Number.isFinite(lt) ? lt : Infinity; } catch { /* ignore */ }
          entries.push({ k, lap });
        }
        if (total + reserve <= GHOST_TOTAL_BUDGET && keys.length + reserveCount <= GHOST_MAX_COUNT) break;
        const victim = entries.filter((e) => e.k !== GHOST_PREFIX + key)
          .sort((a, b) => (b.lap === Infinity) - (a.lap === Infinity) || (b.lap === Infinity ? 0 : b.lap - a.lap))[0];
        if (!victim) break;
        ghostStore.removeItem(victim.k);
        pruned++;
      }
      return pruned;
    };
    // W6-5: safeStorage reports quota failure by returning false. A failed
    // write prunes other ghosts to make room and retries once; if it still
    // fails, report it instead of claiming the ghost saved.
    if (ghostStore.setItem(GHOST_PREFIX + key, json) === false) {
      const isNew = ghostStore.getItem(GHOST_PREFIX + key) === null;
      const pruned = prune(json.length, isNew ? 1 : 0);
      if (ghostStore.setItem(GHOST_PREFIX + key, json) === false) return { ok: false, reason: 'error', pruned };
      return { ok: true, pruned: pruned + prune() };
    }
    return { ok: true, pruned: prune() };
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
    // AgX view transform (r170): highlights roll off without the hue
    // skew ACES gives saturated paint/chrome; exposure lifted to match.
    this.renderer.toneMapping = THREE.AgXToneMapping;
    this.renderer.toneMappingExposure = 1.22;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    this.input = new Input();
    this.audio = new AudioSystem();
    this.profile = loadProfile();
    this._applyPixelRatio();   // low quality caps DPR at 1.25 (see below)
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
    this._adActive = 0;        // ads currently on screen (count: late + next ad can overlap)
    this._adCausedPause = false; // the ad (not the player) paused the game, so the ad ending resumes it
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

    // AUD4-MED-03: the first load was ~16-17 MB (all 12 car GLBs + traffic +
    // scenery) against a 20 MB mobile-homepage ceiling. Only the selected car
    // is needed for the menu demo, so load just that at boot; the other cars
    // and traffic load lazily on first gameplay, and the scenery loads when
    // the demo or a race asks for it (see _mintReadySoon). Everything still
    // falls back to procedural cars until its GLB lands.
    // AUD6-MED-01: preload by SHAPE, not car id — the GLB maps are keyed by
    // shape and two cars (Thunder Coupe 'pony', Apex GT 'v12') have a shape
    // that differs from their id, so preloading by id downloaded their GLBs
    // into templates nothing ever looked up.
    preloadGlbCar(getCar(this.profile.selected).shape).then(() => this._refreshIdleCars()).catch(() => {});
    // Same for the road surface textures (Poly Haven asphalt, CC0, 512 px):
    // tracks and world roads draw them when loaded, flat colour until then.
    preloadRoadTextures();
    // Scenery and the deferred car/traffic preloads start lazily (see
    // _ensureScenery / _ensureDeferredPreloads, both warmed by
    // _prefetchGameplay below). A race or world built before the Mint
    // templates land would have no Mint props at all, so startRace/
    // startHorizon wait for Mint (capped); the cars/traffic swap in async
    // and are never waited for.
    this._mintReady = null;
    this._deferredPreloads = null;
    // PERF: warm the gameplay code + assets in the background once the menu is
    // up, so PLAY rarely waits: first the JS modules (small, and PLAY needs
    // them), then the scenery templates and the other cars/traffic. The menu
    // itself needs none of this, so nothing here blocks the first paint.
    setTimeout(() => this._prefetchGameplay(), 3000);
    this._buildIdleScene();
    this.ui.mainMenu();
    // VEL-003: if storage is memory-only, say so up front, not just on save.
    if (platform.storageMode === 'memory') this._reportTemporarySave();
    platform.loadingStop();   // first playable screen is ready
    window.__viLoadDone?.();   // stop the loading-screen progress observer
    // PERF: the fonts (~150 KB) were kept off the critical path (see
    // index.html): load them now that the menu is up; they swap in when they
    // land and the final look is identical.
    if (!document.querySelector('link[data-vi-fonts]')) {
      const fl = document.createElement('link');
      fl.rel = 'stylesheet'; fl.setAttribute('data-vi-fonts', '');
      fl.href = 'https://fonts.googleapis.com/css2?family=Lexend:wght@700;800&family=Instrument+Sans:wght@400;500;600;700&display=swap';
      document.head.appendChild(fl);
    }
    // PERF: repeat visits open from the cache (sw.js, cache-first for the
    // versioned game files). Best-effort: if registration fails the game
    // works exactly as before, just without the offline cache.
    if ('serviceWorker' in navigator && !this.isCrazyGames) navigator.serviceWorker.register('./sw.js').catch(() => {});
    document.getElementById('loading').style.opacity = '0';
    setTimeout(() => document.getElementById('loading').remove(), 450);
    this.renderer.setAnimationLoop(() => this.frame());
  }

  /** An ad is on screen: freeze the simulation and silence the game. */
  _pauseForAd() {
    this._adActive = (this._adActive || 0) + 1;
    const live = this.race || this.horizon;
    // A finished race is already frozen behind the results screen (engines
    // stopped): mute only, never claim the pause, or the ad ending would
    // unpause it and restart the engines behind the results.
    const finished = this.race && this.race.state === 'finished';
    if (live && !this.paused && !finished) { this.paused = true; live.setPaused(true); this._adCausedPause = true; }
    this.audio.setSiteMuted(true);
  }

  /** The ad ended: only resume if the ad paused us, and keep the site mute as it was. */
  _resumeFromAd() {
    this._adActive = Math.max(0, (this._adActive || 0) - 1);
    if (this._adActive > 0) return;   // another ad is still up: stay frozen and muted
    this.audio.setSiteMuted(!!this._siteMuted);
    if (!this._adCausedPause) return;  // the player had paused before the ad: stay paused
    this._adCausedPause = false;
    const live = this.race || this.horizon;
    // gameplayStart pairs with a publish that skipped it while the ad was
    // up (W6-1); the adapter dedupes it when play never actually stopped.
    if (live) { this.paused = false; live.setPaused(false); platform.gameplayStart(); }
  }

  /** Publish a freshly built / resumed live mode (W6-1): an ad that started
   * during the async build must not find unpaused gameplay behind it, so
   * publish paused, claim the pause for the ad, and skip gameplayStart
   * until the ad ends (_resumeFromAd then unpauses and starts it). */
  _publishLive(live) {
    if (this._adActive) {
      this.paused = true;
      live.setPaused(true);
      this._adCausedPause = true;
    } else {
      this.paused = false;
      platform.gameplayStart();
    }
  }

  /** Police are actively wanted: teleporting away would farm the escape reward. */
  _wantedActive() { return !!(this.horizon && this.horizon.systems && this.horizon.systems.wanted > 0); }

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
    envScene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose(); });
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
      // Wait for the GLB car so the menu shows the real model, not the
      // procedural stand-in, when the player's car is one of the twelve.
      // AUD4-MED-03: only the selected car — the idle showroom shows one car.
      // AUD6-MED-01: preload by shape, not car id (see the boot preload).
      await preloadGlbCar(getCar(this.profile.selected).shape);
      if (token !== this.idle.token) return;
      const car = getCar(this.profile.selected);
      const paint = explicitPaintOf(this.profile);
      const m = buildCarMesh(car.shape, paint === null ? null : PLAYER_COLORS[paint]);
      this.idle.pivot.add(m);
      this.idle.cars.push(m);
    }).catch(() => { /* procedural fallback stays; never fatal */ });
  }

  /** Pixel ratio by quality tier: low caps at 1.25, high at 2. Applied at
   *  boot, on resize (DPR changes across monitors) and live when the
   *  settings quality chip changes (frame() watches for the change, since
   *  ui.js writes the setting directly). Other quality effects (shadows,
   *  traffic counts, scenery density) still apply on the next world build. */
  _applyPixelRatio() {
    const q = this.profile?.settings?.quality;
    const cap = q === 'low' ? 1.25 : 2;
    const pr = Math.min(window.devicePixelRatio || 1, cap);
    this._appliedQuality = q;
    if (pr === this._pixelRatio) return;
    this._pixelRatio = pr;
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
  }

  /** Metered/slow connection (Data Saver or <=3G): background prefetch of
   *  multi-MB model files is skipped entirely; PLAY loads on demand. */
  _slowConnection() {
    const c = navigator.connection;
    return !!(c && (c.saveData || c.effectiveType === 'slow-2g' || c.effectiveType === '2g' || c.effectiveType === '3g'));
  }

  onResize() {
    const w = window.innerWidth, h = window.innerHeight;
    this._applyPixelRatio();
    this.renderer.setSize(w, h);
    this.input.refreshDevice();   // rotation can change the phone/tablet call
    if (this.idle) { this.idle.camera.aspect = w / h; this.idle.camera.fov = fitFov(40, w / h); this.idle.camera.updateProjectionMatrix(); }
    if (this.race) this.race.resize();
    if (this.horizon) this.horizon.resize();
    if (this.demo) this.demo.resize();
    if (this._demoBackdrop) this._demoBackdrop.resize();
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
  /** True on CrazyGames (the portal supplies fullscreen itself). Host-based
   * as well as SDK-based (W6-2): on a crazygames.com host / portal embed
   * with a blocked or failed SDK the adapter falls back to web, but the
   * portal's no-custom-fullscreen / no-service-worker rules still apply. */
  get isCrazyGames() { return platform.name === 'crazygames' || platform.onCrazyGamesHost; }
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
    if (this.isCrazyGames) return;   // portal supplies fullscreen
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
    if (this.profile.settings.quality !== this._appliedQuality) this._applyPixelRatio();
    // AUD4-HIGH-01: a zero-delta frame (virtual-time / fast-forward) would make
    // car physics divide 0/0 and poison the game with NaN; never pass dt = 0 on.
    const dt = Math.min(Math.max(this.clock.getDelta(), 1e-4), 0.1);
    if (this.race || this.horizon) {
      this._touchGuard();
      if (this.horizon && !this.race && !this._photo && !this.input.editing && this.input.justPressed('KeyV')) this.openPhotoMode();
      let pauseKey = !this._photo && (this.input.justPressed('Escape') || this.input.touch.pause);
      if (this.input.padStartPressed()) pauseKey = true;
      if (pauseKey && !this._adActive && !this.input.editing && !(this.race && this.race.state === 'finished')) {
        if (this.ui.mapOpen) { if (this.ui.worldMap) this.ui.worldMap.close(); else this.closeMap(); }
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
        if (this._photo) { /* photo mode owns the camera and renders on demand */ }
        else if (this.garage3d) { this.garage3d.update(dt); this.garage3d.render(); }   // inside a garage: its room instead of the island
        else this.horizon.render();
      }
    } else if (this.demo || this._demoBackdrop) {
      // Attract mode: a live AI race behind the menu. Any error here must
      // never break the menu: after two bad frames the demo stops and the
      // turntable showroom takes over.
      try {
        if (this.demo && !this.paused) this.demo.update(dt);
        // update() can finish the demo (onFinish moves it to the backdrop
        // and starts the next circuit): render the live demo, or the frozen
        // backdrop frame while its replacement builds (W6-6), never the
        // turntable flash between circuits.
        if (this.demo) this.demo.render();
        else if (this._demoBackdrop) this._demoBackdrop.render();
      } catch (e) {
        console.warn('[demo] frame failed, stopping demo', e);
        this._demoFailures = (this._demoFailures || 0) + 1;
        if (this._demoFailures >= 2 || !this.demo) this._stopDemo();   // a backdrop render error drops the backdrop at once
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
    if (this.demo || this.race || this.horizon || this._startingHorizon || this._startingRace) return;
    if (this._demoStarting) return;   // W6-6: one build at a time; menu re-renders must not queue more
    if (document.hidden) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;   // keep the turntable
    if (this._slowConnection()) return;   // the demo pulls ~2.3 MB of scenery GLBs: not on metered/slow links
    this._demoStarting = true;
    try {
      // PERF: the demo used to start 400 ms after the menu and build a full
      // Race while the player might press PLAY — its constructor then fought
      // the Horizon build on the main thread. Wait 8 s of menu idle first, and
      // never start (or keep building) while a Horizon/Race start is in flight.
      if (!this._demoWarmed) {
        await new Promise((r) => setTimeout(r, 8000));
        if (this.demo || this.race || this.horizon || this._startingHorizon || this._startingRace || document.hidden) return;
        // W6-6: mark warmed only once the idle wait has actually elapsed,
        // so a menu re-render inside the 8 s cannot skip it.
        this._demoWarmed = true;
      }
      // Let the menu paint first, then build the race world in the background.
      await new Promise((r) => setTimeout(r, 400));
      if (this.demo || this.race || this.horizon || this._startingHorizon || this._startingRace || document.hidden) return;
      await this._mintReadySoon();
      if (this.demo || this.race || this.horizon || this._startingHorizon || this._startingRace || document.hidden) return;
      const { getTrack } = await _tracksMod();
      const track = getTrack(App.DEMO_TRACKS[this._demoIdx % App.DEMO_TRACKS.length]);
      this._demoIdx++;
      const car = getCar(this.profile.selected);
      // The "player" car is AI-driven (autopilot, set by the Race when
      // attract is true); the five AI opponents use the quick-race field.
      const players = [this._playerEntry(
        { name: 'Velocity', colorIndex: explicitPaintOf(this.profile), control: 'wasd' }, 0,
        effectiveStats(car, { engine: 2, tires: 2, brakes: 2, aero: 2 }), car.shape)];
      const ai = quickField(5, 0.8, car.id);
      const { Race } = await _raceMod();
      if (this.demo || this.race || this.horizon || this._startingHorizon || this._startingRace || document.hidden) return;
      this.demo = new Race({
        renderer: this.renderer,
        config: { track, laps: 3, players, ai, mode: 'quick', quality: this.profile.settings.quality, attract: true },
        input: this.input, audio: this.audio,
        onFinish: () => {
          // W6-6: keep the finished demo as a frozen backdrop while the
          // next circuit builds, instead of flashing the turntable.
          if (this._demoBackdrop) { try { this._demoBackdrop.dispose(); } catch { /* already gone */ } }
          this._demoBackdrop = this.demo;
          this.demo = null;
          this._startDemo();   // loop: next circuit
        },
      });
      if (this._demoBackdrop) { try { this._demoBackdrop.dispose(); } catch { /* already gone */ } this._demoBackdrop = null; }
      this.demo.players[0].autopilot = true;
      // The Race constructor shows the HUD layer and the touch controls: the
      // demo is a backdrop, so both stay hidden.
      document.getElementById('hud-layer').classList.add('hidden');
      this.input.setTouchVisible(false);
      this._demoFailures = 0;
    } catch (e) {
      console.warn('[demo] could not start, keeping the turntable', e);
      this.demo = null;
      if (this._demoBackdrop) { try { this._demoBackdrop.dispose(); } catch { /* already gone */ } this._demoBackdrop = null; }
    } finally {
      this._demoStarting = false;
    }
  }

  /** Stop the demo cleanly (entering any mode) and leave nothing behind. */
  _stopDemo() {
    if (!this.demo && !this._demoBackdrop) return;
    try { this.demo?.dispose(); } catch (e) { /* already gone */ }
    try { this._demoBackdrop?.dispose(); } catch (e) { /* already gone */ }
    this.demo = null;
    this._demoBackdrop = null;
    this.input.setTouchVisible(false);
  }

  // ------------------------------------------------------------ Races
  _playerEntry(p, i, stats, shape) {
    const c = getControl(p.control || (i === 0 ? 'wasd' : 'arrows'));
    // colorIndex null = no respray chosen: the baked factory finish.
    const ci = p.colorIndex === null || p.colorIndex === undefined ? null
      : ((p.colorIndex % PLAYER_COLORS.length) + PLAYER_COLORS.length) % PLAYER_COLORS.length;
    return { name: p.name, color: ci === null ? null : PLAYER_COLORS[ci], stats, shape, scheme: c.scheme, pad: c.pad };
  }

  async startQuickRace(mode) {
    try { await this._startQuickRace(mode); }
    catch (e) { console.warn('[race] quick start failed', e); this.ui.toast('That race could not start. Please try again.'); if (!this.race && !this.horizon) this.ui.mainMenu(); }
  }
  async _startQuickRace(mode) {
    const { getTrack } = await _tracksMod();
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
    await this.startRace({ track, laps, players, ai, mode, ghost, dynamic, quality: this.profile.settings.quality }, { mode, trackName: track.name, laps, trackId: track.id, carId: st.players[0].carId, hasGhost: !!ghost, dynamic, stage: !!track.open });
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
    if (!hz || this.race) return false;
    this.paused = true;
    hz.setPaused(true);
    // Driving touch buttons (CAM/LIGHT/NIGHT) must not leak over the
    // garage/championship panel; counted suspend, restored on close.
    if (hz.carSystems) hz.carSystems.setButtonsVisible(false);
    platform.gameplayStop();
    let closed = false;
    const close = () => {
      if (this._adActive) return;   // an ad is up: closing must not unpause behind it
      if (closed) return;   // double-tap / stale handler: run once only
      closed = true;
      if (this.ui.worldPanelClose === close) this.ui.worldPanelClose = null;
      if (hz.carSystems) hz.carSystems.setButtonsVisible(true);
      if (this.horizon !== hz) return;   // world already disposed/replaced
      this.ui.hide();
      this.paused = false;
      hz.setPaused(false);
      hz.promptCooldown = 1.5;
      platform.gameplayStart();
      after();
    };
    this.ui.worldPanelClose = close;
    show(close);
    return true;
  }

  /** A garage in the world: Festival HQ (everything), the dealership (buy) or a tuning shop (upgrades). */
  /** Photo mode over the garage stage or paused free roam (feat-photo.js, lazy). */
  async openPhotoMode() {
    if (this._photo || this.race || !this.horizon) return;
    const hz = this.horizon;
    const wasPaused = this.paused;
    if (!wasPaused) { this.paused = true; hz.setPaused(true); }
    if (hz.carSystems) hz.carSystems.setButtonsVisible(false);
    try {
      const { PhotoMode } = await import('./feat-photo.js');
      if (this.horizon !== hz) return;
      const car = getCar(this.profile.selected);
      const carClass = car.price >= 50000 ? 'Hypercar' : car.price >= 25000 ? 'Sport-GT' : 'Street';
      const inGarage = !!this.garage3d;
      this._photo = new PhotoMode({
        renderer: this.renderer,
        scene: inGarage ? this.garage3d.scene : hz.scene,
        camera: inGarage ? this.garage3d.camera : hz.camera,
        target: inGarage ? new THREE.Vector3(0, 0.7, 0) : hz.car.pos.clone().add(new THREE.Vector3(0, 0.7, 0)),
        dist: 9, carName: car.name, carClass,
        render: () => { if (this.garage3d) this.garage3d.render(); else hz.render(); },
        onClose: () => {
          this._photo = null;
          if (hz.carSystems) hz.carSystems.setButtonsVisible(true);
          if (!wasPaused && this.horizon === hz && !this.ui.worldPanelClose) { this.paused = false; hz.setPaused(false); }
          if (this.garage3d) this.garage3d.resize();
          else hz.resize();
        },
      });
    } catch (e) {
      console.warn('[photo] could not load', e);
      if (!wasPaused) { this.paused = false; hz.setPaused(false); }
      if (hz.carSystems) hz.carSystems.setButtonsVisible(true);
      this.ui.toast('Photo mode could not load. Please try again.');
    }
  }

  openGarage(marker = this.horizon && this.horizon.world.garages[0]) {
    const hz = this.horizon;
    if (!hz || this.race || !marker) return;
    if (this.garage3d) { this.garage3d.dispose(); this.garage3d = null; }
    // AUD6-LOW-03: the delayed stage build must not fire after the player has
    // moved on (e.g. closed the garage and opened another world panel within
    // 60 ms): only the latest openGarage call builds, mirroring raceSetup.
    const gen = (this._garageGen = (this._garageGen || 0) + 1);
    // Skeleton while the 3D room builds, so the tap never lands on a blank screen.
    const opened = this._worldPanel((close) => {
      document.body.classList.add('in-garage');   // hides the driving HUD
      this.ui.skeletonScreen('Garage');
      setTimeout(() => {
        if (this._garageGen !== gen || this.ui.worldPanelClose !== close) return;   // stale call, or this panel was closed/replaced already
        _garageMod().then(({ GarageStage }) => {
          if (this._garageGen !== gen || this.ui.worldPanelClose !== close) return;
          this.garage3d = new GarageStage(this.renderer, marker.type);
          this.ui.garage({ inWorld: true, mode: marker.type, name: marker.name, stage: this.garage3d, onClose: close });
        }).catch((e) => {
          console.warn('[garage] could not load', e);
          if (this._garageGen === gen && this.ui.worldPanelClose === close) { this.ui.toast('The garage could not load. Please try again.'); close(); }
        });
      }, 60);
    }, () => {
      this._closeGarageStage();
      hz.swapCar(); hz.onGarageClosed();
    });
    if (!opened) document.body.classList.remove('in-garage');
  }

  openSeries(marker) {
    this._worldPanel((close) => this.ui.seriesPanel(marker.series, { onClose: close, onRace: () => { if (this._adActive) return; this.ui.worldPanelClose = null; this.paused = false; this.horizon.setPaused(false); if (this.horizon.carSystems) this.horizon.carSystems.setButtonsVisible(true); platform.gameplayStart(); this.startWorldSeriesRace(marker); } }));
  }

  /** Pause menu → "Go to garage": fast travel to Festival HQ and open it. */
  goToGarage() {
    const hz = this.horizon;
    if (!hz || this._adActive) return;
    if (this._wantedActive()) { this.ui.toast('Lose the police first'); return; }
    this.paused = false;
    hz.setPaused(false);
    this.ui.hide();
    hz.teleportTo(hz.world.garages[0]);
    this.openGarage(hz.world.garages[0]);
  }

  /** A championship round raced from its venue; the results screen returns to the world. */
  startWorldSeriesRace(marker) {
    const hz = this.horizon;
    if (!hz || this._startingRace) return;
    hz.saveState();
    hz.suspend();
    this.startCareerRace(marker.series, marker);
  }

  async startCareerRace(seriesId, marker = null) {
    try {
      const series = getSeries(seriesId);
      const st = seriesState(this.profile, seriesId);
      const ev = series.events[st.event];
      if (!ev) { this._resumeHorizonAfterFailedStart(marker); return; }
      const { getTrack } = await _tracksMod();
      const track = getTrack(ev.track);
      const car = getCar(this.profile.selected);
      const players = [this._playerEntry({ name: this.profile.name, colorIndex: explicitPaintOf(this.profile), control: this.profile.settings.p1Control }, 0, playerStats(this.profile), car.shape)];
      const ai = seriesField(series);
      await this.startRace({ track, laps: ev.laps, players, ai, mode: 'career', quality: this.profile.settings.quality },
        { mode: 'career', seriesId, trackName: track.name, laps: ev.laps, trackId: track.id, carId: car.id, marker });
    } catch (e) {
      console.warn('[race] championship start failed', e);
      this.ui.toast('That race could not start. Please try again.');
      this._resumeHorizonAfterFailedStart(marker);
    }
  }

  /** A race start from the world failed/was dropped: unsuspend the world. */
  _resumeHorizonAfterFailedStart(marker = null) {
    if (this.race) return;
    if (this.horizon) { this.ui.hide(); this.horizon.resume(marker); this._publishLive(this.horizon); }
    else { this.paused = false; this.ui.mainMenu(); }
  }

  /** Warm the gameplay CODE after the menu is up (best-effort: PLAY imports
   *  on demand if any of this has not landed yet). The model files are the
   *  big bytes (~10 MB of car/scenery/traffic GLBs; menu+6 s used to pull
   *  11.2 MB for every visitor, including bounce visitors who never press
   *  PLAY), so they are deferred to a long menu idle (30 s) or to PLAY /
   *  race entry, which already trigger the same preloads. Trade-off: a
   *  PLAY pressed in the first seconds waits on the capped scenery preload
   *  (5 s cap, then procedural fallback) and other cars swap in async,
   *  exactly as a cold-cache PLAY did before; a player who idles on the
   *  menu still gets the instant PLAY. On metered/slow connections
   *  (saveData / <=3G) even the code prefetch is skipped. The selected
   *  car (menu showroom) is still loaded at boot. */
  async _prefetchGameplay() {
    if (this.race || this.horizon || this._startingHorizon || this._startingRace) return;
    if (this._slowConnection()) return;
    try {
      await Promise.all([_raceMod(), _horizonMod(), _garageMod(), _tracksMod(), _mintMod(), import('./worldmap.js')]);
    } catch (e) { /* best-effort; PLAY imports on demand */ }
    if (this.race || this.horizon || this._assetPrefetchTimer) return;
    const warmAssets = () => {
      this._assetPrefetchTimer = null;
      if (this.race || this.horizon || document.hidden || this._slowConnection()) return;
      this._ensureScenery();
      this._ensureDeferredPreloads();
    };
    this._assetPrefetchTimer = setTimeout(() => {
      if (window.requestIdleCallback) requestIdleCallback(warmAssets, { timeout: 10000 });
      else warmAssets();
    }, 30000);
  }

  /** Start the Mint scenery preload once; the demo and races wait for it (capped). */
  _ensureScenery() {
    if (!this._mintReady) {
      const p = this._mintReady = _mintMod().then((m) => m.preloadMintScenery());
      p.catch(() => { if (this._mintReady === p) this._mintReady = null; });   // retry next time, never unhandled
    }
    return this._mintReady;
  }

  /** Wait for the Mint scenery templates; capped so a slow load never holds up play. */
  _mintReadySoon() {
    this._ensureScenery();
    return Promise.race([this._mintReady, new Promise((r) => setTimeout(r, 5000))]).catch(() => {});
  }

  /** Start the deferred car + traffic preloads (scenery has its own trigger
   * above). W5-2: the promise is cached only while in flight or once every
   * template landed; a settle with failures clears the cache, so the next
   * gameplay entry re-calls the preloads and their explicit-retry path
   * (F18) actually runs instead of staying unreachable for the session. */
  _ensureDeferredPreloads() {
    if (this._deferredPreloads) return this._deferredPreloads;
    const p = Promise.all([
      preloadGlbCars().then((templates) => { this._refreshIdleCars(); return templates; }),
      preloadTrafficCars(),
    ]);
    const cached = this._deferredPreloads = p.catch(() => {});
    const expectedCars = Object.keys(GLB_CARS).length + Object.keys(MINT_CARS).length;
    const expectedTraffic = Object.keys(TRAFFIC_CARS).length;
    p.then(([cars, traffic]) => {
      if ((cars?.size ?? 0) < expectedCars || (traffic?.size ?? 0) < expectedTraffic) {
        if (this._deferredPreloads === cached) this._deferredPreloads = null;   // incomplete: retry on next entry
      }
    }, () => { if (this._deferredPreloads === cached) this._deferredPreloads = null; });
    return this._deferredPreloads;
  }

  // ------------------------------------------------------------ Free Roam
  /** Show the PLAY loading overlay with a phase line (see index.html). */
  _showPlayLoading(phase) {
    const el = document.getElementById('play-loading');
    if (!el) return;
    el.classList.remove('hidden');
    this._setPlayPhase(phase);
  }
  _setPlayPhase(phase) {
    const sub = document.querySelector('#play-loading .sub');
    if (sub && phase) sub.textContent = phase;
  }
  _hidePlayLoading() {
    document.getElementById('play-loading')?.classList.add('hidden');
  }

  async startHorizon() {
    // AUD5-LOW-05: starting is async (preloads first); a second call while a
    // build is in flight would build the world twice and dispose the first
    // mid-flight. Drop re-entrant starts; the player can retry once it lands.
    if (this._startingHorizon || this._adActive) return;
    this._startingHorizon = true;
    this._ensureDeferredPreloads();   // W5-2: gameplay entry retries any failed car/traffic preloads
    this._showPlayLoading('Loading scenery…');
    // let the overlay paint before the waits below (the menu hides behind it)
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    let hz = null;
    try {
      this._stopDemo();
      // PERF: no _deferredSoon wait any more — the other cars and traffic swap
      // in asynchronously once their GLBs land (procedural fallbacks until
      // then), so PLAY no longer waits on their parsing. Only the Mint scenery
      // (capped 5 s) and the player's own car (capped 2 s, preloaded at boot)
      // are waited for; both are prefetched in the background after the menu.
      await this._mintReadySoon();
      this._setPlayPhase('Loading your car…');
      await Promise.race([preloadGlbCar(getCar(this.profile.selected).shape), new Promise((r) => setTimeout(r, 2000))]).catch(() => {});
      this.disposeRace();
      this.disposeHorizon();
      this.ui.hide();
      this.audio.init();
      const { Horizon } = await _horizonMod();
      // PERF: init() is async (it yields between phases so the overlay can
      // repaint). Keep the horizon in a local until init finishes: the frame
      // loop treats a set app.horizon as live, and a half-built horizon would
      // crash its update. Only a fully built horizon is published.
      hz = new Horizon({
        renderer: this.renderer, input: this.input, audio: this.audio, profile: this.profile, quality: this.profile.settings.quality,
        onEvent: (marker) => this.onWorldMarker(marker),
        onSave: () => this.save(),
        onLevel: () => this._refreshIdleCars(),
      });
      await hz.init((phase) => this._setPlayPhase(phase));
      // Paint the map/radar terrain layer now, under the loading overlay:
      // its first use was the first radar draw, freezing the first driving
      // frame. Best-effort: on failure the radar/map builds it as before.
      this._setPlayPhase('Painting the map…');
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
      try { const { terrainLayer } = await import('./worldmap.js'); terrainLayer(hz.world); } catch (e) { /* radar/map retries */ }
      this.horizon = hz;
      this._publishLive(hz);   // W6-1: an ad may have started during the build
    } catch (e) {
      // A failed build must not leave a half-built horizon for the frame loop
      // to update: dispose the partial world and return to the menu so the
      // player can retry PLAY. Never rethrow into the fatal overlay.
      console.warn('[horizon] build failed', e);
      if (hz) { try { hz.dispose(); } catch { /* partial build */ } }
      this.horizon = null;
      this.paused = false;
      this.ui.toast('Free Roam could not start. Please try again.');
      this.ui.mainMenu();
    } finally {
      this._startingHorizon = false;
      this._hidePlayLoading();
    }
  }

  /** Drive-up event inside Free Roam: run the circuit as a race, then return to the world. */
  startHorizonEvent(marker) {
    const hz = this.horizon;
    if (!hz || this._startingRace) return;
    hz.saveState();
    hz.suspend();
    const car = getCar(this.profile.selected);
    const players = [this._playerEntry({ name: this.profile.name, colorIndex: explicitPaintOf(this.profile), control: this.profile.settings.p1Control }, 0, playerStats(this.profile), car.shape)];
    const ai = quickField(marker.ai, 0.85, car.id);
    const laps = marker.track.open ? 1 : marker.laps;
    this.startRace({ track: marker.track, laps, players, ai, mode: 'horizon', dynamic: true, quality: this.profile.settings.quality },
      { mode: 'horizon', eventId: marker.id, trackName: marker.track.name, laps, trackId: marker.track.id, carId: car.id, dynamic: true, stage: !!marker.track.open, marker });
  }

  /** Back to the world after an event (results screen "Back to Free Roam"). */
  returnToHorizon() {
    const marker = this.raceCtx && this.raceCtx.marker;
    this.disposeRace();
    this.ui.hide();
    if (this.horizon) this.horizon.resume(marker);
    else { this.startHorizon(); return; }
    this._publishLive(this.horizon);   // W6-1: never unpause behind an ad
  }

  quitHorizon() {
    this._invalidateRaceStart();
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
    this._demoWarmed = false;   // next menu visit re-arms the demo's 8 s idle wait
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
    this.ui.hide();
    if (this._adActive) { this._publishLive(this.horizon); return; }   // W6-1: stay paused behind the ad
    this.paused = false;
    this.horizon.setPaused(false);
    platform.gameplayStart();
  }

  setWaypoint(marker) { if (this.horizon) this.horizon.setWaypoint(marker); }

  fastTravel(marker) {
    if (!this.horizon || this._adActive) return;
    if (this._wantedActive()) { this.ui.toast('Lose the police first'); return; }
    this.horizon.teleportTo(marker);
    this.closeMap();
  }

  async startRace(config, ctx) {
    // AUD5-LOW-05: same guard as startHorizon — starting is async, so a
    // second call while a build is in flight would build the race twice and
    // dispose the first mid-flight. Drop re-entrant starts.
    if (this._startingRace || this._adActive) return false;
    this._startingRace = true;
    // W5-2/F12: gameplay entry retries failed preloads; remember whether a
    // preload was already in flight, for the capped wait below.
    const preloadInFlight = this._deferredPreloads;
    this._ensureDeferredPreloads();
    const gen = this._raceStartGen || 0;   // navigating away during the wait cancels this start
    this._showPlayLoading('Building race…');
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    try {
      this._stopDemo();
      // PERF: same as startHorizon — no _deferredSoon wait; only the Mint
      // scenery is waited for (capped), the other cars/traffic swap in async.
      await this._mintReadySoon();
      if ((this._raceStartGen || 0) !== gen) return false;   // player left during the wait: do not yank them back
      // F12 (caller side, bounded): AI/player cars built before their GLB
      // lands stay procedural for the whole race. If a car preload was
      // already in flight at entry and a field shape is still missing,
      // give it up to 2 s (the player-car wait's cap) before building.
      // A retry started by this entry is NOT waited on, so a permanently
      // failing GLB cannot add 2 s to every race start.
      const fieldShapes = [...(config.players || []), ...(config.ai || [])].map((e) => e.shape).filter(Boolean);
      if (preloadInFlight && fieldShapes.some((s) => !glbReady(s))) {
        await Promise.race([preloadGlbCars(), new Promise((r) => setTimeout(r, 2000))]).catch(() => {});
        if ((this._raceStartGen || 0) !== gen) return false;
      }
      this.disposeRace();
      // Store copies: Race/restart mutations must not rewrite the restart config.
      this.lastRaceConfig = {
        config: { ...config, players: config.players?.map((p) => ({ ...p })), ai: config.ai?.map((a) => ({ ...a })) },
        ctx: { ...ctx },
      };
      this.raceCtx = ctx;
      this.ui.hide();
      this.audio.init();
      const { Race } = await _raceMod();
      if ((this._raceStartGen || 0) !== gen) return false;
      this.race = new Race({ renderer: this.renderer, config, input: this.input, audio: this.audio, onFinish: (results) => this.onRaceFinished(results) });
      this._publishLive(this.race);   // W6-1: an ad may have started during the build
      return true;
    } catch (e) {
      console.warn('[race] build failed', e);
      if (this.race) { try { this.race.dispose(); } catch { /* partial build */ } this.race = null; }
      this.ui.toast('That race could not start. Please try again.');
      this._resumeHorizonAfterFailedStart(ctx && ctx.marker);
      return false;
    } finally {
      this._startingRace = false;
      this._hidePlayLoading();
    }
  }

  onRaceFinished(results) {
    if (this.race && this._finishedFor === this.race) return;   // rewards apply once per race
    this._finishedFor = this.race;
    platform.gameplayStop();
    // GAME-001: freeze the race and silence it the moment results are final.
    // update() also returns early once finished, so the simulation cannot
    // keep running behind the results screen; setPaused stops the engines.
    if (this.race) this.race.setPaused(true);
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
          this.ui.toast(res.reason === 'too-large' ? 'Ghost too large to save. Your best lap is kept.' : 'Ghost could not be saved. Your best lap is kept.', 4000);
        }
      }
    }
    if (ctx.mode === 'career') {
      ctx.career = applyCareerResult(this.profile, ctx.seriesId, results);
      if (!ctx.career.cloudOk) this._reportSaveFailure(true); // VEL-AUD-001: points/prize kept locally, cloud sync failed
      // AUD6-INFO-10: a finished championship is a progression milestone.
      if (ctx.career.seriesComplete) platform.reportGameCompletedPercentage(completionPct(this.profile));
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
    const stored = this.lastRaceConfig;
    const config = { ...stored.config, players: stored.config.players?.map((p) => ({ ...p })), ai: stored.config.ai?.map((a) => ({ ...a })) };
    const ctx = { ...stored.ctx };
    if (ctx.mode === 'timetrial') { config.ghost = loadGhost(`${ctx.trackId}:${ctx.carId}`); ctx.hasGhost = !!config.ghost; }
    if (ctx.mode === 'career') {
      // Career events can't be replayed once scored; only allow restart mid-race.
      if (this.race && this.race.state !== 'finished') { this.startRace(config, ctx); return; }
      return this.horizon ? this.returnToHorizon() : this.ui.mainMenu();
    }
    this.startRace(config, ctx);
  }

  quitRace() {
    this._invalidateRaceStart();
    if (this.horizon) return this.returnToHorizon();
    this.disposeRace();
    this.paused = false;
    platform.gameplayStop();
    this.ui.mainMenu();
  }

  /** Leave a finished race and show a menu screen ('menu' | 'career'). */
  leaveRace(where = 'menu') {
    this._invalidateRaceStart();
    // championships are raced from the world, so they go back to it
    if (where === 'horizon' || (where === 'career' && this.horizon)) return this.returnToHorizon();
    this.disposeRace();
    this.paused = false;
    platform.gameplayStop();
    this.ui.mainMenu();
  }

  disposeRace() {
    this._demoWarmed = false;   // next menu visit re-arms the demo's 8 s idle wait
    if (this.race) { this.race.dispose(); this.race = null; }
    this.renderer.setScissorTest(false);
    this.renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
  }

  /** Cancel a race start still waiting on scenery (player navigated away). */
  _invalidateRaceStart() { this._raceStartGen = (this._raceStartGen || 0) + 1; }

  togglePause() {
    if (this._adActive) return;   // only the ad ending resumes the game
    const live = this.race || this.horizon;
    if (!live) return;
    this.paused = !this.paused;
    if (this.paused && this.horizon) this.horizon.requestMap = false;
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
  buyCar(id, paint, price) { const r = buyCar(this.profile, id, paint, price); if (r.ok) { this._refreshIdleCars(); if (!r.cloudOk) this._reportSaveFailure(true); } return r.ok; }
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
window.__viModuleStarted = true;
const loadingSub = document.querySelector('#loading .sub');
if (loadingSub) loadingSub.textContent = 'Starting engine…';
await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve)));

// AUD4-HIGH-01: an uncaught runtime error (e.g. in the frame loop) would otherwise
// freeze the game silently with no recovery. Show the same fallback
// the boot catch shows, once only. (No console.error here: the browser
// already logs the uncaught error/rejection, and the boot catch logs its
// own error — a second entry would only duplicate it.)
let _fatalShown = false;
function showFatalError(message) {
  if (_fatalShown) return;
  _fatalShown = true;
  // VEL-AUD-002: close the loading lifecycle exactly once, guarded in platform.loadingStop.
  try { platform.loadingStop(); } catch { /* loadingStop must never break the fallback */ }
  document.getElementById('loading')?.remove();
  const about = document.getElementById('about');
  if (about) {
    about.querySelectorAll('.about-backbar, .about-back, .about-done').forEach((b) => b.remove());
    about.querySelector('.about-panel')?.insertAdjacentHTML('afterbegin', `<p class="notice">${message}</p>`);
    about.classList.remove('hidden');
  }
}
const FATAL_MESSAGE = 'Velocity Isle hit a problem and had to stop. Please reload the page; if it keeps happening, try a current version of Chrome, Edge, Firefox or Safari, with hardware acceleration turned on.';
// Fatal overlay only for boot failure. Once the game is up, a stray async
// failure must not cover a working game: log it and toast, throttled.
let _lastRuntimeWarn = 0;
const _runtimeError = (e) => {
  if (!window.__viBooted) { showFatalError(FATAL_MESSAGE); return; }
  console.warn('[runtime]', e?.reason || e?.error || e);
  const now = Date.now();
  if (now - _lastRuntimeWarn > 10000) { _lastRuntimeWarn = now; window.app?.ui?.toast('Something went wrong, but the game is still running.'); }
};
window.addEventListener('error', (e) => { if (!e.target || e.target === window) _runtimeError(e); });
window.addEventListener('unhandledrejection', _runtimeError);

try {
  // Platform first: the save system (career.js) reads through platform.storage,
  // so init must finish before the App loads the profile. Never throws: on the
  // web build, or when the SDK is missing/slow, this stays on the web platform.
  await platform.init();
  // The About section is static HTML, written for the independent web build.
  // On CrazyGames its wording must match the portal: platform ads may run
  // between races, fullscreen comes from the site, and career progress syncs
  // to the player's account. The web text is left exactly as written.
  if (platform.isCrazyGames || platform.onCrazyGamesHost) {   // W6-2: portal wording even if the SDK failed
    const free = document.getElementById('about-free-answer');
    if (free) free.textContent = 'Yes. The whole game is free to play, with no in-app purchases and no account. On CrazyGames it may show short platform advertisements between races, which keep it free.';
    const fs = document.getElementById('about-fullscreen-note');
    if (fs) fs.textContent = 'Play with the phone sideways; use the site’s full-screen button to play full screen.';
    const save = document.getElementById('about-save-answer');
    if (save) save.textContent = 'On CrazyGames your career is saved through the platform Data module, so it follows you between devices when you are logged in (guests keep progress on this device). Time-trial ghosts stay on this device only. Nothing else is uploaded.';
  }
  // VEL-001: loadingStart already fired inside platform.init() the moment the
  // SDK was usable; this call is a deduped no-op on CrazyGames and keeps the
  // web path (no SDK) unchanged.
  platform.loadingStart();
  window.app = new App();
  window.__viBooted = true;
  // AUD6-INFO-10: report the player's current championship progress when the
  // game loads (docs: report the correct percentage on game start, so a
  // returning player who already finished series is not shown as 0%).
  // No-op on plain web; guarded in the adapter on CrazyGames.
  platform.reportGameCompletedPercentage(completionPct(window.app.profile));

  // AUD4-MED-02 / AUD5-INFO-02 (R30): show the signed-in CrazyGames username
  // AND avatar on the main menu. username() + avatar() are fetched together
  // and may resolve after the first menu render; when they do, re-render the
  // menu only if it is still the screen showing. Either may be null (guest,
  // or an account without a picture) - the menu then shows username-only or
  // nothing, never an error and never a broken image (the <img> drops
  // itself on error). On plain web the adapter returns null for both, so
  // nothing appears. refreshPortalUser is also called on each menu visit, so
  // a sign-in that happens after boot shows up the next time the menu opens.
  const showPortalUser = (name, avatarUrl) => {
    if (!name && !avatarUrl) return;
    if (window.app.portalUsername === name && window.app.portalAvatar === avatarUrl) return;
    window.app.portalUsername = name || null;
    window.app.portalAvatar = avatarUrl || null;
    // AUD6-LOW-06: update only the user line in place — never re-render the
    // whole menu, or a late-resolving avatar would yank the player out of
    // Settings, About, TOS/Privacy or race setup and drop their position.
    window.app.ui.updatePortalUserLine();
  };
  window.app.refreshPortalUser = () => Promise.all([platform.username(), platform.avatar()]).then(([name, avatarUrl]) => { window.app.portalUserFetched = true; showPortalUser(name, avatarUrl); }).catch(() => { window.app.portalUserFetched = true; });
  window.app.refreshPortalUser();
  // AUD6-LOW-06 / INFO-03: a mid-session sign-in re-fetches once. The
  // per-visit re-check in mainMenu() only fires while no fetch has run yet
  // this session, so a logged-in player without a picture is not re-fetched
  // on every menu visit.
  platform.onLogin?.(() => { window.app.portalUserFetched = false; window.app.refreshPortalUser(); });

  // AUD4-LOW-08: minimal debug hook so the project e2e suite (tools/e2e/)
  // can drive the game. Only behind ?debug, so a normal player never sees it.
  // Read-only state plus two guarded controls; nothing here touches saves,
  // money or the platform.
  if (new URLSearchParams(location.search).has('debug')) {
    window.__game = {
      get state() { const a = window.app; if (!a) return null; return (a.race || a.horizon) ? (a.paused ? 'paused' : 'playing') : 'menu'; },
      get screen() { return document.querySelector('.screen')?.className ?? ''; },
      get platform() { return platform.name; },
      get paused() { return !!window.app?.paused; },
      get adActive() { return !!(window.app?._adActive > 0); },
      pause() { const a = window.app, live = a?.race || a?.horizon; if (live && !a.paused) { a.paused = true; live.setPaused(true); } },
      resume() { const a = window.app, live = a?.race || a?.horizon; if (live && a.paused) { a.paused = false; live.setPaused(false); } },
    };
  }
} catch (err) {
  // No WebGL (or another start-up failure): close the loading lifecycle
  // (VEL-AUD-002: exactly once, guarded in platform.loadingStop), clear the
  // loading screen and show the About page instead.
  console.error(err);
  showFatalError('Velocity Isle could not start: this browser or device does not seem to support WebGL. Try a current version of Chrome, Edge, Firefox or Safari, with hardware acceleration turned on.');
}
