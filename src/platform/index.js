import { createWebPlatform } from './web.js';
import createCrazyGamesPlatform from './crazygames.js';
import { PLATFORM_CONFIG } from './config.js';

/** The longest a portal may hold up the boot. Each adapter also gives up on its own, sooner. */
const INIT_TIMEOUT = isFinite(PLATFORM_CONFIG.initTimeout) && PLATFORM_CONFIG.initTimeout > 0 ? Math.min(60000, Math.max(1000, PLATFORM_CONFIG.initTimeout)) : 12000;

/**
 * The only door between the game and the site it runs on (ads, saves, lifecycle signals, accounts).
 * Game code imports `platform` from here and never touches localStorage or a portal SDK directly.
 *
 * No build step in this game, so the portal is picked at runtime instead of at build time:
 * CrazyGames on a crazygames.com host, when embedded by CrazyGames (referrer), on
 * localhost (the SDK's local demo environment), or with `?platform=crazygames` /
 * `?useLocalSdk=true` (local testing). index.html injects the SDK tag under exactly
 * those conditions, so on the plain web build no SDK request is made at all and the
 * game boots without waiting for one. An already-present SDK global (injected by a
 * portal embed) is also honoured.
 */
const adStartFns = new Set();
const adEndFns = new Set();
const hooks = {
  adStart: () => adStartFns.forEach((f) => { try { f(); } catch { /* one hook must not block the rest */ } }),
  adEnd: () => adEndFns.forEach((f) => { try { f(); } catch { /* same */ } }),
};

function loadAdapter() {
  const params = new URLSearchParams(location.search);
  // ?platform=web forces the web platform (local testing of the fallback path).
  if (params.get('platform') === 'web') return null;
  let refHost = '';
  try { refHost = document.referrer ? new URL(document.referrer).hostname : ''; } catch { /* opaque referrer */ }
  const onCrazyGames =
    params.get('platform') === 'crazygames' ||
    params.get('useLocalSdk') === 'true' ||
    !!globalThis.window?.CrazyGames ||
    location.hostname === 'localhost' || location.hostname === '127.0.0.1' ||
    /(^|\.)crazygames\.com$/.test(location.hostname) ||
    /(^|\.)crazygames\.com$/.test(refHost);
  return onCrazyGames ? createCrazyGamesPlatform : null;
}

/** CG-SDK-001: the SDK tag loads async, so a one-shot check can miss a late
 *  SDK global. If a CrazyGames script tag is still in flight, wait briefly
 *  for the SDK to appear before finalising the web adapter. Bounded (3 s)
 *  and cut short by a script error, so a missing or blocked SDK never stalls
 *  the boot; plain-web play is unchanged when the SDK never arrives. */
const SDK_WAIT_MS = 3000;
function waitForSdkTag(timeoutMs = SDK_WAIT_MS) {
  if (typeof document === 'undefined') return Promise.resolve(false);
  const tag = document.querySelector('script[src*="crazygames-sdk"]');
  if (!tag) return Promise.resolve(false);
  if (globalThis.window?.CrazyGames?.SDK) return Promise.resolve(true);
  try {
    // The tag already finished loading (or failed) without producing the
    // SDK global: it will not appear later, so do not wait the full window.
    const entries = performance.getEntriesByName(tag.src);
    if (entries.some((e) => e.responseEnd > 0)) return Promise.resolve(false);
  } catch { /* fall through to polling */ }
  return new Promise((resolve) => {
    let done = false, timer = 0;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    tag.addEventListener('error', () => finish(false), { once: true });
    tag.addEventListener('load', () => finish(!!globalThis.window?.CrazyGames?.SDK), { once: true });
    const t0 = Date.now();
    const check = () => {
      if (done) return;
      if (globalThis.window?.CrazyGames?.SDK) return finish(true);
      if (Date.now() - t0 > timeoutMs) return finish(false);
      timer = setTimeout(check, 100);
    };
    timer = setTimeout(check, 100);
  });
}

let impl = createWebPlatform(hooks);
const web = impl;
/** The loading lifecycle has exactly one completion event (VEL-AUD-002). */
let loadingStopped = false;
let initPromise = null, initDone = false;
const queuedListeners = [];   // onMute/onLogin registered before init: replayed onto the real adapter
/** A portal adapter may leave a method out: the web version answers instead.
 * Called as a method (receiver kept); lifecycle wrappers below guard throws. */
const call = (name, ...args) => {
  const target = impl[name] ? impl : web;
  return target[name]?.(...args);
};
const callSafe = (name, ...args) => { try { return call(name, ...args); } catch { return undefined; } };

export const platform = {
  get name() {
    return impl.name;
  },
  /** True on CrazyGames (SDK active), false on the plain web build. */
  get isCrazyGames() {
    return impl.name === 'crazygames';
  },
  /** W6-2: true on a crazygames.com host or a page embedded by CrazyGames
   * (referrer), independent of whether the SDK loaded. Portal rules that
   * bind the page itself (no custom fullscreen, no service worker on the
   * portal origin) gate on this, not on adapter success. Localhost and
   * ?platform=crazygames testing are deliberately excluded: there the
   * web fallbacks (fullscreen, SW) stay available when the SDK is absent. */
  get onCrazyGamesHost() {
    try {
      if (/(^|\.)crazygames\.com$/.test(location.hostname)) return true;
      const refHost = document.referrer ? new URL(document.referrer).hostname : '';
      return /(^|\.)crazygames\.com$/.test(refHost);
    } catch { return false; }
  },
  get canShowAds() {
    return !!impl.canShowAds;
  },
  get storage() {
    return impl.storage ?? web.storage;
  },
  /** Where saves actually land: 'cloud' (CrazyGames), 'local' (browser storage)
   * or 'memory' (storage blocked — progress is lost on reload, VEL-003). */
  get storageMode() {
    return impl.storage?.mode ?? web.storage?.mode ?? 'local';
  },
  /** ms from page parse to loadingStart (VEL-001), or null before it fires / on plain web. */
  get loadingStartElapsedMs() {
    return impl.loadingStartElapsedMs ?? null;
  },
  /** Last cloud-storage write failure ({ op, key, message, at }), or null. */
  get storageError() {
    return impl.storage?.lastError ?? null;
  },
  /** The portal's own device info ('mobile' | 'tablet' | 'desktop'), or null on plain web. */
  deviceType() {
    try { return impl.deviceType?.() ?? null; } catch { return null; }
  },

  /** Never throws. Falls back to the web platform when the SDK is missing, blocked or slow
   *  (PLATFORM_CONFIG.initTimeout, 12 s by default; the adapters give up sooner on their own). */
  init() {
    if (!initPromise) initPromise = this._init();
    return initPromise;
  },
  async _init() {
    let timer = 0;
    const token = { aborted: false };
    try {
      let create = loadAdapter();
      if (!create && new URLSearchParams(location.search).get('platform') !== 'web') {
        // CG-SDK-001: the SDK tag loads async; if it is still in flight, the
        // one-shot check above can miss it. Wait briefly, then check again —
        // never silently finalise the web adapter while the SDK may still
        // arrive. An explicit ?platform=web is never overridden.
        if (await waitForSdkTag()) create = loadAdapter();
      }
      const candidate = create?.(hooks);
      if (candidate) {
        const ready = await Promise.race([
          Promise.resolve(candidate.init(token)).catch(() => false),
          new Promise((resolve) => (timer = setTimeout(() => resolve(false), INIT_TIMEOUT))),
        ]);
        if (ready === true) impl = candidate;
        else token.aborted = true;   // abandoned candidate: no migration/listeners/loading events
      }
    } catch {
      token.aborted = true;
      // stay on the web platform
    } finally {
      clearTimeout(timer);
      initDone = true;
      for (const [name, cb] of queuedListeners.splice(0)) callSafe(name, cb);
    }
    return true;
  },

  loadingStart: () => callSafe('loadingStart'),
  /** VEL-AUD-002: the loading lifecycle closes exactly once, on success (the App
   * constructor) or on a start-up failure (the boot catch in main.js). A second
   * call — e.g. a constructor that threw after its own loadingStop — is a no-op,
   * so the portal never sees a duplicate completion event. */
  loadingStop: () => {
    if (loadingStopped) return;
    try { call('loadingStop'); } catch { return; }   // a throw must not suppress a retry
    loadingStopped = true;
  },
  /** Call when real play begins and when it stops (menu, pause, death). Repeats are ignored by the adapters. */
  gameplayStart: () => callSafe('gameplayStart'),
  gameplayStop: () => callSafe('gameplayStop'),
  /** A moment worth celebrating (boss down, record beaten). */
  happytime: () => callSafe('happytime'),

  /** An ad at a natural break. Resolves true when the ad ran, false when it
   * failed, timed out or was skipped — whatever happened, the game continues. */
  async midgameAd() {
    try {
      return !!(await call('midgameAd'));
    } catch {
      // an ad must never stop the game
      return false;
    }
  },
  /** Resolves true only when the player watched the whole ad. */
  async rewardedAd() {
    try {
      return !!(await call('rewardedAd'));
    } catch {
      return false;
    }
  },
  /** The signed-in portal username, or null. */
  async username() {
    try {
      return (await call('username')) ?? null;
    } catch {
      return null;
    }
  },
  /** The signed-in portal player's profile picture URL, or null. */
  async avatar() {
    try {
      return (await call('avatar')) ?? null;
    } catch {
      return null;
    }
  },
  /** AUD6-INFO-10: progression milestones, 0-100 (docs.crazygames.com/sdk/game/).
   * No-op on plain web; guarded in the adapter on CrazyGames. */
  reportGameCompletedPercentage(pct) {
    callSafe('reportGameCompletedPercentage', pct);
  },
  /**
   * Leaderboard stub (Gate 2): submit a personal record under a game-side
   * board key. No-op returning false on web and while PLATFORM_CONFIG has
   * no dashboard id for the key - no invented ids, no fake rankings. When
   * ids exist, the adapter receives (boardId, value); the CrazyGames
   * adapter still needs its SDK call verified against the official docs
   * before it stops being a no-op (see crazygames.js).
   */
  submitScore(boardKey, value) {
    if (typeof boardKey !== 'string' || !boardKey || !Number.isFinite(value)) return false;
    const id = PLATFORM_CONFIG.leaderboardIds?.[boardKey];
    if (typeof id !== 'string' || !id) return false;
    try { return call('submitScore', id, value) === true; } catch { return false; }
  },
  /** Leaderboard stub: null on web / unconfigured boards (never fake rows). */
  getLeaderboard(boardKey) {
    if (typeof boardKey !== 'string' || !boardKey) return null;
    const id = PLATFORM_CONFIG.leaderboardIds?.[boardKey];
    if (typeof id !== 'string' || !id) return null;
    try { return call('getLeaderboard', id) ?? null; } catch { return null; }
  },
  leaderboard(boardKey) { return this.getLeaderboard(boardKey); },
  /** A mid-session sign-in (the SDK reloads the page on logout). */
  onLogin(cb) {
    if (!initDone) { queuedListeners.push(['onLogin', cb]); return; }
    callSafe('onLogin', cb);
  },
  /** The site's own mute button: cb(true) must silence the game. */
  onMute(cb) {
    if (!initDone) { queuedListeners.push(['onMute', cb]); return; }
    callSafe('onMute', cb);
  },

  /** Pause and mute while an ad is on screen. Returns an unsubscribe function. */
  onAdStart(fn) {
    adStartFns.add(fn);
    return () => adStartFns.delete(fn);
  },
  onAdEnd(fn) {
    adEndFns.add(fn);
    return () => adEndFns.delete(fn);
  },
};
