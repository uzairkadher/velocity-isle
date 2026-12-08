import { safeStorage } from './web.js';
import { PLATFORM_CONFIG } from './config.js';

const SDK_URL = 'https://sdk.crazygames.com/crazygames-sdk-v3.js';
const INIT_TIMEOUT = 4000;
const AD_START_TIMEOUT = 8000; // no ad on screen by then: give up, so a button never hangs
// A started ad that never reports back (no adFinished/adError) must not freeze
// the game: cap the whole run so the game always resumes.
const AD_MAX_DURATION = 60000;
const CLOUD_BUDGET = 512000; // chars: half the 1 MB Data Module limit, total for every cloud key
const CLOUD_INDEX_KEY = 'velocityisle.cloud-index.v1'; // key -> chars, kept in local storage
// Ad errors that mean "no ads at all this session" (the others, like unfilled or adCooldown, are per request).
const ADS_OFF = new Set(['adsDisabled', 'adblock']);

/**
 * The HTML page already loads the SDK (<script async src=...> in index.html):
 * that tag is the single source of truth, and there is exactly one SDK
 * request. Only ever inject a script when no SDK script exists in the
 * document at all, so two SDK requests can never race.
 */
const loadScriptOnce = (src) =>
  new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
      // The tag is already loading (or loaded): wait for it instead of
      // injecting a second one. Its load/error may already have fired, so
      // poll for the SDK object as a backstop; init() times out anyway.
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('CrazyGames SDK failed to load')), { once: true });
      const t0 = Date.now();
      const check = () => {
        if (globalThis.window?.CrazyGames?.SDK) return resolve();
        if (Date.now() - t0 > INIT_TIMEOUT) return reject(new Error('CrazyGames SDK failed to load'));
        setTimeout(check, 100);
      };
      setTimeout(check, 100);
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error('CrazyGames SDK failed to load'));
    document.head.appendChild(s);
  });

const withTimeout = (promise, ms) =>
  Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), ms))]);

/**
 * CrazyGames SDK v3 (https://docs.crazygames.com/sdk/intro/). `hooks.adStart/adEnd` let the game pause and
 * mute around ads; `deps` lets tests hand in a fake SDK. Every SDK call is wrapped: the SDK throws in the
 * `disabled` environment and the game must never break.
 */
export default function createCrazyGamesPlatform(hooks = {}, deps = {}) {
  const getSdk = deps.getSdk ?? (() => globalThis.window?.CrazyGames?.SDK);
  const load = deps.loadScript ?? loadScriptOnce;
  const timeout = deps.timeout ?? INIT_TIMEOUT;
  const fallback = safeStorage();
  let sdk = null;
  let playing = false;
  let loadingStarted = false;
  let loadingStartElapsedMs = null;
  const guard = (fn) => {
    try {
      return fn();
    } catch {
      return undefined;
    }
  };

  /** SDK Data module (synced with the player's account), falling back to local storage if it throws.
   * setItem/removeItem return false on a cloud failure (the local copy is still kept) and record
   * the failure in lastError: a failed cloud save must be visible to the game, never silent.
   * Total cloud budget: every key the game writes is measured before the write (sizes are
   * tracked in a local index, since the Data module has no listing/size API). If a write
   * would push the total over CLOUD_BUDGET, other cloud keys are pruned first; if it still
   * does not fit, the write is refused and the failure is reported, never silently lost. */
  const loadCloudIndex = () => {
    try { return JSON.parse(fallback.getItem(CLOUD_INDEX_KEY) || '{}'); } catch { return {}; }
  };
  const saveCloudIndex = (idx) => {
    try { fallback.setItem(CLOUD_INDEX_KEY, JSON.stringify(idx)); } catch { /* ignore */ }
  };
  const cloudTotal = (idx) => Object.values(idx).reduce((a, b) => a + (b || 0), 0);
  const storage = {
    lastError: null,
    mode: 'cloud',
    getItem: (k) => {
      try {
        const v = sdk.data.getItem(k);
        if (v !== null && v !== undefined) {
          const idx = loadCloudIndex();
          const len = String(v).length;
          if (idx[k] !== len) { idx[k] = len; saveCloudIndex(idx); }
        }
        return v;
      } catch {
        return fallback.getItem(k);
      }
    },
    setItem: (k, v) => {
      const str = String(v);
      try {
        const idx = loadCloudIndex();
        let total = cloudTotal(idx) - (idx[k] || 0) + str.length;
        if (total > CLOUD_BUDGET) {
          // Prune other cloud keys first (old saves), then refuse if it still does not fit.
          for (const other of Object.keys(idx)) {
            if (other === k || total <= CLOUD_BUDGET) break;
            try { sdk.data.removeItem(other); } catch { /* ignore */ }
            total -= idx[other] || 0;
            delete idx[other];
          }
          if (total > CLOUD_BUDGET) {
            storage.lastError = { op: 'set', key: k, message: `cloud save budget exceeded (${total} > ${CLOUD_BUDGET} chars)`, at: Date.now() };
            return false;
          }
          saveCloudIndex(idx);
        }
        sdk.data.setItem(k, str);
        idx[k] = str.length;
        saveCloudIndex(idx);
        return true;
      } catch (e) {
        storage.lastError = { op: 'set', key: k, message: String(e?.message || e), at: Date.now() };
        try { fallback.setItem(k, v); } catch { /* ignore */ }
        return false;
      }
    },
    removeItem: (k) => {
      try {
        sdk.data.removeItem(k);
        const idx = loadCloudIndex();
        if (idx[k] !== undefined) { delete idx[k]; saveCloudIndex(idx); }
        return true;
      } catch (e) {
        storage.lastError = { op: 'remove', key: k, message: String(e?.message || e), at: Date.now() };
        try { fallback.removeItem(k); } catch { /* ignore */ }
        return false;
      }
    },
    // Extra over the portal contract: the SDK Data module has no key listing, so
    // migrations list the pre-SDK local saves instead.
    keys(prefix = '') {
      const ls = guard(() => globalThis.localStorage);
      const out = [];
      if (!ls) return out;
      guard(() => {
        for (let i = 0; i < ls.length; i++) { const k = ls.key(i); if (k && k.startsWith(prefix)) out.push(k); }
      });
      return out;
    },
  };

  /** A player who saved before the SDK existed keeps their progress: copy it into the account once.
   * Ghost recordings are excluded: they live in browser-local storage only, never in the cloud store. */
  const migrate = () => {
    const ls = deps.localStorage ?? guard(() => globalThis.localStorage);
    const prefix = PLATFORM_CONFIG.savePrefix;
    const ghostPrefix = PLATFORM_CONFIG.ghostPrefix;
    if (!ls || !prefix) return;
    guard(() => {
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        // Route through storage.setItem so the cloud budget index tracks the migrated keys.
        if (k?.startsWith(prefix) && !k.startsWith(ghostPrefix) && (sdk.data.getItem(k) ?? null) === null) storage.setItem(k, ls.getItem(k));
      }
    });
  };

  const requestAd = (type) =>
    new Promise((resolve) => {
      let settled = false;
      let started = false;
      let waiting = 0;
      let running = 0;
      const end = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiting);
        clearTimeout(running);
        if (started) hooks.adEnd?.(); // adEnd pairs with adStart: a request that never showed resumes nothing
        resolve(ok);
      };
      if (!api.canShowAds) return resolve(false);
      waiting = setTimeout(() => end(false), deps.adTimeout ?? AD_START_TIMEOUT);
      try {
        sdk.ad.requestAd(type, {
          adStarted: () => {
            // An ad that starts after this request gave up is not paused for: pausing now would never be
            // undone, because adEnd only fires for an open request (the game would stay frozen and muted).
            if (settled || started) return;
            started = true;
            clearTimeout(waiting);
            // A started ad that never finishes or errors must still end: cap its
            // whole run so the game can never stay paused on a missing callback.
            running = setTimeout(() => end(false), deps.adMaxDuration ?? AD_MAX_DURATION);
            hooks.adStart?.(); // pause and mute only now: a request that never fills must not silence the game
          },
          adFinished: () => end(true),
          adError: (e) => {
            if (ADS_OFF.has(e?.code)) api.canShowAds = false;
            end(false);
          },
        });
      } catch {
        end(false);
      }
    });

  const api = {
    name: 'crazygames',
    canShowAds: false,
    storage,

    /** True when the SDK is usable; false (never throws) when the game should stay on the web platform. */
    async init() {
      try {
        if (!getSdk()) await withTimeout(load(SDK_URL), timeout);
        sdk = getSdk();
        if (!sdk) return false;
        await withTimeout(sdk.init(), timeout);
        if (sdk.environment === 'disabled') return false;
        // VEL-001: fire loadingStart the moment the SDK is usable — before the
        // save migration, before the App, before any asset preload — so the
        // platform's loading measurement covers startup, not just the menu.
        api.loadingStart();
        migrate();
        api.canShowAds = !(await guard(() => sdk.ad.hasAdblock()));
        return true;
      } catch {
        sdk = null;
        return false;
      }
    },

    loadingStart() {
      // VEL-001: the SDK only accepts one loadingStart; later calls (e.g. from
      // main.js after platform.init()) are no-ops. The elapsed time is measured
      // against the parse-time marker in index.html, so it covers startup.
      if (loadingStarted) return;
      loadingStarted = true;
      const t0 = typeof window !== 'undefined' ? window.__viBootT0 : null;
      loadingStartElapsedMs = typeof t0 === 'number' ? Math.round(performance.now() - t0) : null;
      if (loadingStartElapsedMs !== null) console.info(`[platform] loadingStart ${loadingStartElapsedMs} ms after page parse`);
      guard(() => sdk.game.loadingStart());
    },
    /** ms from page parse to loadingStart, or null before it fires. */
    get loadingStartElapsedMs() {
      return loadingStartElapsedMs;
    },
    loadingStop: () => guard(() => sdk.game.loadingStop()),
    /** The SDK wants one start per play session: repeated calls are dropped here. */
    gameplayStart() {
      if (playing) return;
      playing = true;
      guard(() => sdk.game.gameplayStart());
    },
    gameplayStop() {
      if (!playing) return;
      playing = false;
      guard(() => sdk.game.gameplayStop());
    },
    happytime: () => guard(() => sdk.game.happytime()),

    async midgameAd() {
      await requestAd('midgame');
    },
    rewardedAd: () => requestAd('rewarded'),

    /** The SDK's own device info ('desktop' | 'mobile' | 'tablet'), or null when unavailable.
     * The game uses this instead of touch heuristics on CrazyGames, so touchscreen laptops
     * (desktop device, touch points present) are not treated as phones. */
    deviceType: () => guard(() => sdk.user?.systemInfo?.device?.type)?.toLowerCase() ?? null,

    /** The logged-in CrazyGames username, or null. Multiplayer games must show it in-game. */
    async username() {
      try {
        if (!sdk?.user?.isUserAccountAvailable) return null;
        return (await sdk.user.getUser())?.username ?? null;
      } catch {
        return null;
      }
    },
    /** The site's mute setting wins over the in-game volume. */
    onMute(cb) {
      guard(() => cb(!!sdk.game.settings.muteAudio));
      guard(() => sdk.game.addSettingsChangeListener((s) => cb(!!s.muteAudio)));
    },

    // Multiplayer extras, reached through platform.extra(name, ...).
    inviteLink: (code) => guard(() => sdk.game.inviteLink({ room: code })) ?? `${location.origin}${location.pathname}?room=${code}`,
    roomFromUrl: () =>
      guard(() => sdk.game.getInviteParam('room') || sdk.game.getInviteParam('roomName')) ||
      new URLSearchParams(location.search).get('room') ||
      '',
    /** A friend's invite accepted while the game is already open. */
    onJoinRoom: (cb) => guard(() => sdk.game.addJoinRoomListener((p) => cb(p?.room ?? p?.roomName ?? ''))),
    roomOpen: (code) => guard(() => sdk.game.updateRoom({ roomId: code, isJoinable: true, inviteParams: { room: code } })),
    roomLeft: () => guard(() => sdk.game.leftRoom()),
    /** Logging in mid-session (the SDK reloads the page on logout). */
    onLogin: (cb) => guard(() => sdk.user.addAuthListener((user) => user?.username && cb(user.username))),
    /** Opened from a friend's party: go straight into a private room. */
    isInstantMultiplayer: () => !!guard(() => sdk.game.isInstantMultiplayer),
  };
  return api;
}
