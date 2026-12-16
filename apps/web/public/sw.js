// Navigation stays with the browser: an old cached entry can reference bundles
// that a later release no longer serves. Only fingerprinted assets are reused.
const CACHE_NAME = "agentfleet-shell-v6";
const ASSET_PATH = /^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:js|css|woff2?)$/;
const CACHE_READ_BUDGET_MS = 250;

self.addEventListener("install", () => { self.skipWaiting(); });
self.addEventListener("activate", (event) => {
  // Keep existing immutable assets usable for already-open tabs. No forced reload
  // and no cache deletion on activation (which can race another page's startup).
  event.waitUntil(self.clients.claim());
});

async function cachedAsset(request) {
  let timer;
  try {
    return await Promise.race([
      caches.open(CACHE_NAME).then(cache => cache.match(request)).catch(() => undefined),
      new Promise(resolve => { timer = setTimeout(() => resolve(undefined), CACHE_READ_BUDGET_MS); }),
    ]);
  } finally { clearTimeout(timer); }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // Do not intercept entry HTML, authentication, APIs, or user images/files.
  if (request.method !== "GET" || request.mode === "navigate" || url.origin !== self.location.origin || !ASSET_PATH.test(url.pathname)) return;

  event.respondWith((async () => {
    const cached = await cachedAsset(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && response.type === "basic") {
      const copy = response.clone();
      event.waitUntil((async () => {
        try { await (await caches.open(CACHE_NAME)).put(request, copy); }
        catch { /* Cache storage must never block the response. */ }
      })());
    }
    return response;
  })());
});
