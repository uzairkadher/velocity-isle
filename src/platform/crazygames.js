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
      let settled = false, timer = 0;
      const finish = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
      existing.addEventListener('load', () => finish(resolve), { once: true });
      existing.addEventListener('error', () => finish(reject, new Error('CrazyGames SDK failed to load')), { once: true });
      const t0 = Date.now();
      const check = () => {
        if (settled) return;
        if (globalThis.window?.CrazyGames?.SDK) return finish(resolve);
        if (Date.now() - t0 > INIT_TIMEOUT) return finish(reject, new Error('CrazyGames SDK failed to load'));
        timer = setTimeout(check, 100);
      };
      timer = setTimeout(check, 100);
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
  // Parsed bookkeeping must be a plain object map: valid JSON of the wrong
  // shape (null, a number, an array) would otherwise throw on assignment or
  // poison the budget total. Null-prototype maps keep __proto__ keys inert.
  const parseMap = (raw) => {
    try {
      const v = JSON.parse(raw || '{}');
      if (!v || typeof v !== 'object' || Array.isArray(v)) return Object.create(null);
      const out = Object.create(null);
      for (const [k, val] of Object.entries(v)) out[k] = val;
      return out;
    } catch { return Object.create(null); }
  };
  const loadCloudIndex = () => {
    const idx = parseMap(fallback.getItem(CLOUD_INDEX_KEY));
    for (const k of Object.keys(idx)) {
      const n = Number(idx[k]);
      if (!isFinite(n) || n < 0) delete idx[k]; else idx[k] = n;
    }
    return idx;
  };
  const saveCloudIndex = (idx) => {
    try { fallback.setItem(CLOUD_INDEX_KEY, JSON.stringify(idx)); } catch { /* ignore */ }
  };
  const cloudTotal = (idx) => Object.values(idx).reduce((a, b) => a + (isFinite(b) && b > 0 ? b : 0), 0);
  // SAVE-001: keys whose latest write reached local storage but not the cloud
  // yet (the cloud write threw). Kept in local storage so it survives a
  // reload; getItem() reconciles them with cloud reads below.
  const CLOUD_PENDING_KEY = 'velocityisle.cloud-pending.v1';
  const loadPending = () => parseMap(fallback.getItem(CLOUD_PENDING_KEY));
  const savePending = (p) => {
    try { fallback.setItem(CLOUD_PENDING_KEY, JSON.stringify(p)); } catch { /* ignore */ }
  };
  const markPending = (k) => { const p = loadPending(); p[k] = Date.now(); savePending(p); };
  const clearPending = (k) => { const p = loadPending(); if (p[k] !== undefined) { delete p[k]; savePending(p); } };
  // AUD6-LOW-01: keys whose cloud delete threw (the local copy is kept, the
  // delete is re-asserted on the next read instead of letting the cloud value
  // resurrect the key). Same local-storage record shape as the pending writes.
  const CLOUD_PENDING_DELETE_KEY = 'velocityisle.cloud-delete-pending.v1';
  const loadPendingDelete = () => parseMap(fallback.getItem(CLOUD_PENDING_DELETE_KEY));
  const savePendingDelete = (p) => {
    try { fallback.setItem(CLOUD_PENDING_DELETE_KEY, JSON.stringify(p)); } catch { /* ignore */ }
  };
  const markPendingDelete = (k) => { const p = loadPendingDelete(); p[k] = Date.now(); savePendingDelete(p); };
  const clearPendingDelete = (k) => { const p = loadPendingDelete(); if (p[k] !== undefined) { delete p[k]; savePendingDelete(p); } };
  const storage = {
    lastError: null,
    mode: 'cloud',
    getItem: (k) => {
      try {
        // AUD6-LOW-01: a delete that failed on the cloud stays pending — the
        // key must not resurrect. Re-assert the delete first: if it lands now,
        // drop the local copy and report the key as gone; if it still fails,
        // still report the key as gone (the player deleted it) and keep the
        // marker for the next read. Checked before the pending-write branch:
        // a delete supersedes an earlier failed write for the same key.
        if (loadPendingDelete()[k] !== undefined) {
          try {
            sdk.data.removeItem(k);
            const idx = loadCloudIndex();
            if (idx[k] !== undefined) { delete idx[k]; saveCloudIndex(idx); }
            clearPendingDelete(k);
            clearPending(k);
            try { fallback.removeItem(k); } catch { /* ignore */ }
          } catch { /* still failing: key stays deleted from the caller's view */ }
          return null;
        }
        const v = sdk.data.getItem(k);
        if (v !== null && v !== undefined) {
          const idx = loadCloudIndex();
          const len = String(v).length;
          if (idx[k] !== len) { idx[k] = len; saveCloudIndex(idx); }
          // SAVE-001 / AUD4-HIGH-02: a pending local write is newer than the
          // last successful cloud write for this key (it was written after
          // it), so when the cloud value differs, the caller gets the local
          // value — returning the stale cloud value would let the session
          // save over the newer progress. The re-push still runs so the
          // cloud converges. Multi-device caveat: if another device wrote
          // newer to the cloud after this device's failed write, local-first
          // prefers the older copy; the Data Module stores no timestamps, so
          // local-first is the least-bad deterministic rule for this
          // single-device game, and the failure toast already warns the player.
          if (loadPending()[k] !== undefined) {
            const local = fallback.getItem(k);
            if (local === null || local === undefined) clearPending(k);
            else if (String(v) === String(local)) clearPending(k);
            else { try { storage.setItem(k, local); } catch { /* stays pending */ } return local; }
          }
          return v;
        }
        // SAVE-001: the cloud has nothing for this key, but a failed cloud
        // write may have left a newer copy in local storage. Return it, and
        // try the cloud write again so the account catches up.
        if (loadPending()[k] !== undefined) {
          const local = fallback.getItem(k);
          if (local === null || local === undefined) { clearPending(k); return v; }
          try { storage.setItem(k, local); } catch { /* stays pending, local still returned */ }
          return local;
        }
        // AUD5-LOW-03: the cloud has nothing, but a local copy still exists
        // (e.g. its cloud entry was pruned for budget, or a write failed
        // before the pending marker was recorded). The local copy is the
        // player's progress — return it instead of null. No re-push here:
        // re-pushing would just re-trigger the budget prune; the next
        // explicit save of this key re-syncs it. (removeItem deletes the
        // local copy too, so a deliberately deleted key cannot resurrect
        // here; a stale copy from an earlier failed write is still better
        // than a wiped save.)
        const local = fallback.getItem(k);
        if (local !== null && local !== undefined) return local;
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
            if (other === k || total <= CLOUD_BUDGET) continue;
            try { sdk.data.removeItem(other); } catch { continue; }   // failed prune: keep counting it
            total -= idx[other] || 0;
            delete idx[other];
            // A pruned key must not resurrect from the local fallback copy.
            try { fallback.removeItem(other); } catch { /* ignore */ }
            clearPending(other);
          }
          saveCloudIndex(idx);
          if (total > CLOUD_BUDGET) {
            storage.lastError = { op: 'set', key: k, message: `cloud save budget exceeded (${total} > ${CLOUD_BUDGET} chars)`, at: Date.now() };
            // Same local fallback + pending marker as the exception path:
            // an over-budget write must not simply be lost.
            try { fallback.setItem(k, str); markPending(k); clearPendingDelete(k); } catch { /* ignore */ }
            return false;
          }
        }
        sdk.data.setItem(k, str);
        idx[k] = str.length;
        saveCloudIndex(idx);
        clearPending(k);
        clearPendingDelete(k);   // AUD6-LOW-01: a newer write supersedes a pending delete
        try { fallback.setItem(k, str); } catch { /* mirror, so a later cloud-null read is not stale */ }
        storage.lastError = null;
        return true;
      } catch (e) {
        storage.lastError = { op: 'set', key: k, message: String(e?.message || e), at: Date.now() };
        try { fallback.setItem(k, v); markPending(k); clearPendingDelete(k); } catch { /* ignore */ }
        return false;
      }
    },
    removeItem: (k) => {
      try {
        sdk.data.removeItem(k);
        const idx = loadCloudIndex();
        if (idx[k] !== undefined) { delete idx[k]; saveCloudIndex(idx); }
        clearPending(k);
        clearPendingDelete(k);
        // AUD5-LOW-03: a removed key must stay removed — drop the local
        // fallback copy too, or getItem's local-copy fallback would
        // resurrect the deleted value on the next read.
        try { fallback.removeItem(k); } catch { /* ignore */ }
        storage.lastError = null;
        return true;
      } catch (e) {
        storage.lastError = { op: 'remove', key: k, message: String(e?.message || e), at: Date.now() };
        // AUD6-LOW-01: a failed cloud delete must not delete the local copy
        // and must not be forgotten — keep the local copy and record a
        // pending-delete, so getItem re-asserts the delete instead of letting
        // the cloud value resurrect the key (e.g. resetProfile silently doing
        // nothing). A pending write for the same key is superseded by the delete.
        clearPending(k);
        markPendingDelete(k);
        return false;
      }
    },
    // Extra over the portal contract: the SDK Data module has no key listing, so
    // migrations list the pre-SDK local saves instead.
    keys(prefix = '') {
      // Enumerate through the same fallback the rest of the adapter uses
      // (memory when storage is blocked), minus our own bookkeeping keys.
      const book = new Set([CLOUD_INDEX_KEY, CLOUD_PENDING_KEY, CLOUD_PENDING_DELETE_KEY]);
      try { return (fallback.keys?.(prefix) || []).filter((k) => !book.has(k)); } catch { return []; }
    },
  };

  /** A player who saved before the SDK existed keeps their progress: copy it into the account once.
   * Ghost recordings are excluded: they live in browser-local storage only, never in the cloud store. */
  const migrate = () => {
    const ls = deps.localStorage ?? guard(() => globalThis.localStorage);
    const prefix = PLATFORM_CONFIG.savePrefix;
    const ghostPrefix = PLATFORM_CONFIG.ghostPrefix;
    if (!ls || !prefix) return;
    // AUD5-LOW-01: snapshot the key list first. storage.setItem writes the
    // cloud-index and cloud-pending bookkeeping keys into this same storage
    // mid-iteration, and both start with savePrefix — a live iteration would
    // visit them and upload them as save keys. The bookkeeping keys are
    // local-only and are skipped outright.
    const keys = [];
    guard(() => {
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        // AUD6-LOW-01: never re-upload a key the player deleted (pending-delete
        // marker) — migrate only runs when the cloud has nothing, and a kept
        // local copy of a deleted key would resurrect it.
        if (k?.startsWith(prefix) && !k.startsWith(ghostPrefix) && k !== CLOUD_INDEX_KEY && k !== CLOUD_PENDING_KEY && k !== CLOUD_PENDING_DELETE_KEY && loadPendingDelete()[k] === undefined) keys.push(k);
      }
    });
    for (const k of keys) {
      // AUD5-LOW-02: one throwing cloud read must not abort the whole
      // migration — guard each key so the rest still migrate.
      try {
        // Route through storage.setItem so the cloud budget index tracks the migrated keys.
        // AUD6-INFO-02: a key that vanished mid-migration reads null — never
        // write the literal string "null" to the cloud (setItem String()s it).
        if ((sdk.data.getItem(k) ?? null) === null) {
          const v = ls.getItem(k);
          if (v !== null) storage.setItem(k, v);
        }
      } catch (e) {
        storage.lastError = { op: 'migrate', key: k, message: String(e?.message || e), at: Date.now() };
      }
    }
  };

  // ADS-001: ad pause/mute is reference-counted across requests, so a late
  // adStarted (or two overlapping ads) can never double-pause the game or
  // resume it while another ad is still on screen.
  let adPauses = 0;

  // AUD6-INFO-03: username() + avatar() used to call sdk.user.getUser()
  // separately, and every menu visit re-fetched while the avatar was null
  // (guests: two SDK calls per visit, forever). Fetch the portal user once
  // per session and share it between the two accessors. A successful fetch
  // and an explicit "no account" are cached; a throwing fetch is not, so a
  // transient failure retries on the next explicit refresh. A mid-session
  // sign-in clears the cache through the auth listener registered in init().
  // The in-flight promise is shared too: refreshPortalUser calls
  // username() + avatar() concurrently (Promise.all), and without the
  // shared promise both would see an empty cache and call getUser() twice.
  let cachedUser = undefined; // undefined = not fetched yet; null = fetched, no account
  let userPromise = null; // in-flight fetch, shared by concurrent callers
  let userGen = 0; // bumped by the auth listener: a fetch started before a sign-in must not re-cache the old user
  const fetchUser = async () => {
    if (cachedUser !== undefined) return cachedUser;
    if (!sdk) return null;   // before init: do not cache a null the real SDK would contradict
    const gen = userGen;
    if (!userPromise) {
      userPromise = (async () => {
        if (!sdk?.user?.isUserAccountAvailable) return null;
        return (await sdk.user.getUser()) ?? null;
      })();
    }
    const p = userPromise;
    let user;
    try {
      user = await p;
    } catch {
      if (userPromise === p) userPromise = null;
      return null;
    }
    if (gen !== userGen) return fetchUser();   // auth changed mid-flight: fetch the new user instead
    cachedUser = user;
    if (userPromise === p) userPromise = null;
    return cachedUser;
  };
  const adPause = () => { const first = adPauses === 0; adPauses++; if (first) { try { hooks.adStart?.(); } catch { /* count already taken: pairing holds */ } } };
  const adResume = () => { if (adPauses > 0) { adPauses--; if (adPauses === 0) { try { hooks.adEnd?.(); } catch { /* must not block the ad promise resolving */ } } } };

  const requestAd = (type) =>
    new Promise((resolve) => {
      let settled = false;
      let started = false;
      let lateStarted = false;
      let waiting = 0;
      let running = 0;
      let lateTimer = 0;
      const end = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(waiting);
        clearTimeout(running);
        if (started) adResume(); // adEnd pairs with adStart: a request that never showed resumes nothing
        resolve(ok);
      };
      // ADS-001: an ad that started after this request gave up still needs
      // its finish callback, or the game would stay paused on a missing one.
      const lateEnd = () => {
        if (!lateStarted) return;
        lateStarted = false;
        clearTimeout(lateTimer);
        adResume();
      };
      if (!api.canShowAds) return resolve(false);
      waiting = setTimeout(() => end(false), deps.adTimeout ?? AD_START_TIMEOUT);
      try {
        sdk.ad.requestAd(type, {
          adStarted: () => {
            if (started || lateStarted) return;
            if (!settled) {
              started = true;
              clearTimeout(waiting);
              // A started ad that never finishes or errors must still end: cap its
              // whole run so the game can never stay paused on a missing callback.
              running = setTimeout(() => end(false), deps.adMaxDuration ?? AD_MAX_DURATION);
              adPause(); // pause and mute only now: a request that never fills must not silence the game
              return;
            }
            // ADS-001: the ad started after this request gave up. Pause and
            // mute now — a video playing over live gameplay is worse than a
            // late pause — and cap it so a missing finish still resumes.
            lateStarted = true;
            adPause();
            lateTimer = setTimeout(lateEnd, deps.adMaxDuration ?? AD_MAX_DURATION);
          },
          adFinished: () => {
            if (lateStarted) { lateEnd(); return; }
            end(true);
          },
          adError: (e) => {
            if (ADS_OFF.has(e?.code)) api.canShowAds = false;
            if (lateStarted) { lateEnd(); return; }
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

    /** True when the SDK is usable; false (never throws) when the game should stay on the web platform.
     * Idempotent (one shared promise). `token.aborted` is set by platform/index.js when its
     * init race times out: an abandoned candidate must then do no side effects at all. */
    init(token) {
      if (!this._initPromise) this._initPromise = this._init(token);
      return this._initPromise;
    },
    async _init(token) {
      try {
        if (!getSdk()) await withTimeout(load(SDK_URL), timeout);
        if (token?.aborted) return false;
        sdk = getSdk();
        if (!sdk) return false;
        await withTimeout(sdk.init(), timeout);
        if (token?.aborted) { sdk = null; return false; }
        if (sdk.environment === 'disabled') { sdk = null; return false; }
        // VEL-001: fire loadingStart the moment the SDK is usable — before the
        // save migration, before the App, before any asset preload — so the
        // platform's loading measurement covers startup, not just the menu.
        api.loadingStart();
        migrate();
        // AUD4-MED-01: a rejecting hasAdblock() must never veto the whole
        // integration (cloud saves, gameplay events, site mute). Isolate it:
        // a failure here just means no ads this session.
        try { api.canShowAds = !(await sdk.ad.hasAdblock()); } catch { api.canShowAds = false; }
        if (token?.aborted) { sdk = null; api.canShowAds = false; return false; }
        // AUD6-INFO-03: a mid-session sign-in clears the cached portal user
        // so the next username()/avatar() read re-fetches once. Clear the
        // in-flight fetch too, or it would resolve and re-cache the old user.
        guard(() => sdk.user.addAuthListener?.(() => { cachedUser = undefined; userPromise = null; userGen++; }));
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
      if (loadingStarted || !sdk) return;   // not ready yet: a later call must still fire it
      try { sdk.game.loadingStart(); } catch { return; }
      loadingStarted = true;
      const t0 = typeof window !== 'undefined' ? window.__viBootT0 : null;
      loadingStartElapsedMs = typeof t0 === 'number' ? Math.round(performance.now() - t0) : null;
      if (loadingStartElapsedMs !== null) console.info(`[platform] loadingStart ${loadingStartElapsedMs} ms after page parse`);
    },
    /** ms from page parse to loadingStart, or null before it fires. */
    get loadingStartElapsedMs() {
      return loadingStartElapsedMs;
    },
    loadingStop: () => guard(() => sdk.game.loadingStop()),
    /** The SDK wants one start per play session: repeated calls are dropped here. */
    gameplayStart() {
      if (playing || !sdk) return;
      try { sdk.game.gameplayStart(); } catch { return; }
      playing = true;
    },
    gameplayStop() {
      if (!playing) return;
      if (sdk) { try { sdk.game.gameplayStop(); } catch { return; } }
      playing = false;
    },
    happytime: () => guard(() => sdk.game.happytime()),

    // AUD5-INFO-01: return the outcome so callers can tell whether the ad
    // ran (true), failed or was skipped (false) — it used to swallow it.
    async midgameAd() {
      return requestAd('midgame');
    },
    rewardedAd: () => requestAd('rewarded'),

    /** The SDK's own device info ('desktop' | 'mobile' | 'tablet'), or null when unavailable.
     * The game uses this instead of touch heuristics on CrazyGames, so touchscreen laptops
     * (desktop device, touch points present) are not treated as phones. */
    deviceType: () => { const t = guard(() => sdk.user?.systemInfo?.device?.type); return typeof t === 'string' ? t.toLowerCase() : null; },

    /** The logged-in CrazyGames username, or null. Multiplayer games must show it in-game. */
    async username() {
      const user = await fetchUser();
      return user?.username ?? null;
    },
    /** The logged-in player's profile picture URL, or null (guest, or an
     * account without a picture). AUD5-INFO-02 / R30: getUser() returns
     * { username, profilePictureUrl } (docs.crazygames.com/sdk/user/);
     * older shapes used `profilePicture`, so read both. Only http(s) URLs
     * are returned: the URL lands in an <img src>, and a non-http(s)
     * scheme has no business there. */
    async avatar() {
      const user = await fetchUser();
      const url = user?.profilePictureUrl || user?.profilePicture || null;
      return typeof url === 'string' && /^https?:\/\//.test(url) ? url : null;
    },
    /** AUD6-INFO-10: progression milestones for the platform (docs:
     * docs.crazygames.com/sdk/game/ — reportGameCompletedPercentage(0-100)).
     * The game reports championships completed (100 = every championship).
     * Guarded: a missing method or a throwing SDK never breaks the game,
     * and the value is clamped to 0-100. No-op on plain web (the web
     * adapter defines its own no-op). */
    reportGameCompletedPercentage(pct) {
      const v = Math.max(0, Math.min(100, Math.round(Number(pct) || 0)));
      guard(() => sdk.game.reportGameCompletedPercentage?.(v));
    },
    /** The site's mute setting wins over the in-game volume. */
    onMute(cb) {
      if (!sdk) return false;
      guard(() => cb(!!sdk.game.settings.muteAudio));
      guard(() => sdk.game.addSettingsChangeListener((s) => cb(!!s.muteAudio)));
      return true;
    },

    /** Logging in mid-session (the SDK reloads the page on logout). */
    onLogin: (cb) => { if (!sdk) return false; guard(() => sdk.user.addAuthListener((user) => user?.username && cb(user.username))); return true; },
  };
  return api;
}
