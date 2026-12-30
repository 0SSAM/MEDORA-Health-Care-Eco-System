/* MEDORA service worker — precache-manifest driven.
 * - Install: fetch /precache-manifest.json (no-store), precache exactly the
 *   hashed assets of this release into medora-shell-<version>.
 * - Activate: delete every other medora/legacy cache (cache hygiene).
 * - API (/api/) is NEVER intercepted. Navigation: network-first, shell
 *   fallback. Hashed assets: cache-first (immutable). Other same-origin
 *   GET: stale-while-revalidate, only caching successful basic responses.
 * - Update flow: page prompts the user, then posts SKIP_WAITING.
 */
const CACHE_PREFIX = "medora-shell-";
const LEGACY_CACHES = ["medora-health-care-shell-v5", "medora-health-care-shell-v4", "aldo-health-care-shell-v3", "bdf-pharma-shell-v2"];
const API_PREFIX = "/api/";
let currentCache = null;

async function loadManifest() {
  const res = await fetch("/precache-manifest.json", { cache: "no-store" });
  if (!res.ok) throw new Error("precache-manifest-unavailable");
  return res.json();
}

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    try {
      const manifest = await loadManifest();
      currentCache = CACHE_PREFIX + manifest.version;
      const cache = await caches.open(currentCache);
      await cache.addAll(manifest.assets);
    } catch {
      // Offline first install: fall back to shell-only cache; next online
      // visit installs the full precache. Never fail installation.
      currentCache = CACHE_PREFIX + "fallback";
      const cache = await caches.open(currentCache);
      await cache.addAll(["/", "/login"]).catch(() => undefined);
    }
    // No skipWaiting here: the page shows an update prompt first.
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    let keep = currentCache;
    if (!keep) {
      try { keep = CACHE_PREFIX + (await loadManifest()).version; } catch { keep = null; }
    }
    const keys = await caches.keys();
    await Promise.all(keys
      .filter((key) => key !== keep && (key.startsWith(CACHE_PREFIX) || LEGACY_CACHES.includes(key) || key.startsWith("medora-")))
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

function isHashedAsset(pathname) {
  return /\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(js|css|woff2?|png|jpg|svg)$/.test(pathname);
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  const appOrigin = (self.location && self.location.origin) || url.origin;
  if (url.origin !== appOrigin) return;
  if (url.pathname.startsWith(API_PREFIX)) return;
  if (url.pathname === "/precache-manifest.json" || url.pathname === "/sw.js") return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(currentCache || CACHE_PREFIX + "fallback")
              .then((cache) => cache.put("/", copy)).catch(() => undefined);
          }
          return response;
        })
        .catch(async () => (await caches.match(request)) || caches.match("/")),
    );
    return;
  }

  if (isHashedAsset(url.pathname)) {
    event.respondWith((async () => {
      const cached = await caches.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && response.type === "basic") {
        const copy = response.clone();
        caches.open(currentCache || CACHE_PREFIX + "fallback")
          .then((cache) => cache.put(request, copy)).catch(() => undefined);
      }
      return response;
    })());
    return;
  }

  event.respondWith((async () => {
    const cached = await caches.match(request);
    const network = fetch(request)
      .then((response) => {
        if (response.ok && response.type === "basic") {
          const copy = response.clone();
          caches.open(currentCache || CACHE_PREFIX + "fallback")
            .then((cache) => cache.put(request, copy)).catch(() => undefined);
        }
        return response;
      })
      .catch(() => cached);
    return cached || network;
  })());
});

self.addEventListener("message", (event) => {
  const type = event.data && event.data.type;
  if (type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (type === "MEDORA_SYNC_STATUS" || type === "ALDO_SYNC_STATUS" || type === "X-ALDO-Regulated-Operation") {
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      clients.forEach((client) => client.postMessage({ type, payload: event.data.payload }));
    });
  }
});
