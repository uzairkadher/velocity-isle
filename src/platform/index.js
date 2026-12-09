import { createWebPlatform } from './web.js';
import createCrazyGamesPlatform from './crazygames.js';
import { PLATFORM_CONFIG } from './config.js';

/** The longest a portal may hold up the boot. Each adapter also gives up on its own, sooner. */
const INIT_TIMEOUT = PLATFORM_CONFIG.initTimeout ?? 12000;

/**
 * The only door between the game and the site it runs on (ads, saves, lifecycle signals, accounts).
 * Game code imports `platform` from here and never touches localStorage or a portal SDK directly.
 *
 * No build step in this game, so the portal is picked at runtime instead of at build time:
 * CrazyGames when its SDK tag loaded, when the page runs on a crazygames domain, or when
 * `?platform=crazygames` is set (local fake-SDK testing). Everywhere else the web platform
 * is used and no SDK request is made at all, so the game boots exactly as before.
 */
const adStartFns = new Set();
const adEndFns = new Set();
const hooks = {
  adStart: () => adStartFns.forEach((f) => f()),
  adEnd: () => adEndFns.forEach((f) => f()),
};

function loadAdapter() {
  const params = new URLSearchParams(location.search);
  // ?platform=web forces the web platform (local testing of the fallback path).
  if (params.get('platform') === 'web') return null;
  const onCrazyGames =
    params.get('platform') === 'crazygames' ||
    !!globalThis.window?.CrazyGames ||
    /(^|\.)crazygames\.com$/.test(location.hostname);
  return onCrazyGames ? createCrazyGamesPlatform : null;
}

let impl = createWebPlatform(hooks);
const web = impl;
/** The loading lifecycle has exactly one completion event (VEL-AUD-002). */
let loadingStopped = false;
/** A portal adapter may leave a method out: the web version answers instead, so a call can never throw. */
const call = (name, ...args) => (impl[name] ?? web[name])?.(...args);

export const platform = {
  get name() {
    return impl.name;
  },
  /** True on CrazyGames (SDK active), false on the plain web build. */
  get isCrazyGames() {
    return impl.name === 'crazygames';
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
    return impl.deviceType?.() ?? null;
  },

  /** Never throws. Falls back to the web platform when the SDK is missing, blocked or slow
   *  (PLATFORM_CONFIG.initTimeout, 12 s by default; the adapters give up sooner on their own). */
  async init() {
    let timer = 0;
    try {
      const create = loadAdapter();
      const candidate = create?.(hooks);
      if (!candidate) return true;
      const ready = await Promise.race([
        Promise.resolve(candidate.init()).catch(() => false),
        new Promise((resolve) => (timer = setTimeout(() => resolve(false), INIT_TIMEOUT))),
      ]);
      if (ready) impl = candidate;
    } catch {
      // stay on the web platform
    } finally {
      clearTimeout(timer);
    }
    return true;
  },

  loadingStart: () => call('loadingStart'),
  /** VEL-AUD-002: the loading lifecycle closes exactly once, on success (the App
   * constructor) or on a start-up failure (the boot catch in main.js). A second
   * call — e.g. a constructor that threw after its own loadingStop — is a no-op,
   * so the portal never sees a duplicate completion event. */
  loadingStop: () => {
    if (loadingStopped) return;
    loadingStopped = true;
    call('loadingStop');
  },
  /** Call when real play begins and when it stops (menu, pause, death). Repeats are ignored by the adapters. */
  gameplayStart: () => call('gameplayStart'),
  gameplayStop: () => call('gameplayStop'),
  /** A moment worth celebrating (boss down, record beaten). */
  happytime: () => call('happytime'),

  /** An ad at a natural break. Resolves when the game may continue, whatever happened. */
  async midgameAd() {
    try {
      await call('midgameAd');
    } catch {
      // an ad must never stop the game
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
  /** The site's own mute button: cb(true) must silence the game. */
  onMute: (cb) => call('onMute', cb),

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
