// Velocity Isle service worker: repeat visits open instantly from the cache.
//
// Strategy:
//  - index.html (and anything not listed below): network-first, falling back to
//    the cache when offline, so a new deploy is picked up on the next load.
//  - Versioned game files (dist/*.js?v=N, vendor/*, assets/*, style.css?v=N):
//    cache-first. The ?v= on the JS entry files (see tools/build-dist.mjs) makes
//    every deploy a new URL, so a cached file can never be stale for its URL;
//    old caches are deleted on activate below.
//  - Everything cross-origin (Google Fonts, CrazyGames SDK): never cached here;
//    the browser's own HTTP cache handles those.
//
// The cache name bumps with every ?v= deploy. VERSION is the single line
// to bump (with the dist rebuild's ?v=): the cache name and every versioned
// precache URL below derive from it. Registration is in main.js (after the
// menu shows) and is best-effort: if it fails, the game works exactly as
// before, just without the offline cache.
const VERSION = 11;
const CACHE = `velocity-isle-v${VERSION}`;
// Menu module graph: the static import closure of dist/main.js (17 files,
// all requested as ./dist/<name>.js?v=VERSION) plus the vendor files the
// import map / GLTFLoader pull in unversioned. Precaching these is what
// makes a repeat visit open from cache: the SW registers after the menu,
// so first-visit menu modules were fetched before SW control and never
// entered the runtime cache (repeat visit used to re-fetch ~1.29 MB).
const MENU_MODULES = [
  'main', 'audio', 'career', 'carkit', 'carmodels', 'data', 'glbcars',
  'input', 'roadtex', 'scenekit', 'surface', 'ui', 'util',
  'platform/config', 'platform/crazygames', 'platform/index', 'platform/web',
];
const CORE = [
  './',
  './index.html',
  `./style.css?v=${VERSION}`,
  ...MENU_MODULES.map((m) => `./dist/${m}.js?v=${VERSION}`),
  './vendor/three.module.js',
  './vendor/addons/loaders/GLTFLoader.js',
  './vendor/addons/libs/meshopt_decoder.module.js',
  './vendor/addons/utils/BufferGeometryUtils.js',
  './site.webmanifest',
];

// The entries the game cannot boot offline without. Derived from CORE so a
// version bump only has to update CORE/CACHE above.
const CRITICAL = CORE.filter((u) => u.endsWith('index.html') || u.includes('style.css') || u.includes('dist/main.js'));

self.addEventListener('install', (event) => {
  event.waitUntil(
    // Per-item: one missing file (e.g. no manifest in a portal zip) must not
    // reject the whole precache and leave an empty core cache. But a worker
    // whose critical precache failed (transiently broken deploy) must not
    // activate over the previous working one: it waits instead, and the old
    // worker/cache keep serving until a good deploy arrives. A first-ever
    // install has no incumbent, so it activates regardless.
    caches.open(CACHE)
      // Only fetch entries the cache does not already hold: a reinstall of
      // the same version (update check, browser restart) must not re-pull
      // the whole menu graph over the network. A version bump uses a new
      // cache name, so its precache still fetches everything fresh.
      .then((cache) => Promise.all(CORE.map(async (u) => {
        if (await cache.match(u).catch(() => null)) return true;
        return cache.add(u).then(() => true, () => false);
      })))
      .then((results) => {
        const criticalOk = CRITICAL.every((u) => results[CORE.indexOf(u)]);
        if (criticalOk) return self.skipWaiting();
      })
      .catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    // Only delete the previous cache once this cache actually holds the
    // critical entries; otherwise keep it as the offline fallback (fetch
    // matching is by exact versioned URL, so it cannot serve stale files
    // to a new page).
    caches.open(CACHE)
      .then((cache) => Promise.all(CRITICAL.map((u) => cache.match(u))))
      .then((hits) => {
        if (!hits.every(Boolean)) return undefined;
        return caches.keys()
          // Cache Storage is origin-wide: only delete THIS game's old caches,
          // never other apps'/games' caches sharing the origin.
          .then((keys) => Promise.all(keys.filter((k) => k.startsWith('velocity-isle-') && k !== CACHE).map((k) => caches.delete(k))));
      })
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;   // fonts, SDK: leave alone
  const path = url.pathname;
  const isDoc = request.mode === 'navigate' || path.endsWith('/') || path.endsWith('.html');
  const isVersionedAsset =
    path.startsWith('/velocity-isle/dist/') || path.startsWith('/velocity-isle/vendor/') ||
    path.startsWith('/velocity-isle/assets/') || path.includes('style.css');
  // Local development / other hosts: match by path suffix instead of the repo prefix.
  const isAsset = isVersionedAsset || path.includes('/dist/') || path.includes('/vendor/') || path.includes('/assets/') || path.includes('style.css');
  if (isDoc && !isAsset) {
    // Documents: network first, cache fallback — on a network failure AND on
    // an error response (a transient 500 must not replace a cached game).
    // The cached index is only a fallback for the game document itself, not
    // for other pages (an offline showroom.html must not serve the game).
    const cachedDoc = async () =>
      (await caches.match(request, { ignoreSearch: true })) ||
      (path.endsWith('/') || path.endsWith('/index.html') || (request.mode === 'navigate' && !path.endsWith('.html'))
        ? caches.match('./index.html', { ignoreSearch: true })
        : undefined);
    const net = fetch(request).then(async (res) => {
      if (res && res.ok) {   // never cache an error page as the offline fallback
        const copy = res.clone();
        event.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {}));
        return res;
      }
      return (await cachedDoc()) || res;
    });
    event.respondWith(net.catch(async () => (await cachedDoc()) || Response.error()));
    return;
  }
  if (isAsset) {
    // Versioned (?v=) assets: cache first. Unversioned vendor/assets files:
    // stale-while-revalidate, so an update without a cache-name bump still lands.
    const versioned = url.search.includes('v=');
    const fetched = () => fetch(request).then((res) => {
      if (res && res.ok) {
        const copy = res.clone();
        event.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {}));
      }
      return res;
    });
    event.respondWith(caches.match(request, { ignoreVary: true }).then((hit) => {
      if (hit) { if (!versioned) event.waitUntil(fetched().catch(() => {})); return hit; }
      return fetched();
    }));
    return;
  }
  // Other same-origin GETs (manifest, icons): stale-while-revalidate, so an
  // update without a cache-name bump still lands on the next load.
  event.respondWith(
    caches.match(request, { ignoreSearch: true, ignoreVary: true }).then((hit) => {
      const fetched = fetch(request).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          event.waitUntil(caches.open(CACHE).then((c) => c.put(request, copy)).catch(() => {}));
        }
        return res;
      });
      if (hit) { event.waitUntil(fetched.catch(() => {})); return hit; }
      return fetched;
    })
  );
});
