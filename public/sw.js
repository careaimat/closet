/* App shell cache: lets the closet open with no connection. Never touches your data:
   Apps Script calls are cross-origin POSTs and pass straight through. */
const CACHE = 'pjs-closet-shell-v1';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      const page = await fetch('./', { cache: 'no-cache' });
      const html = await page.clone().text();
      await cache.put('./', page);
      const assets = [...html.matchAll(/(?:src|href)="(\.\/assets\/[^"]+)"/g)].map((m) => m[1]);
      await cache.addAll(assets);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

async function pageFirstFromNetwork(request) {
  const cache = await caches.open(CACHE);
  try {
    const fresh = await fetch(request, { signal: AbortSignal.timeout(4000) });
    if (fresh.ok) await cache.put('./', fresh.clone());
    return fresh;
  } catch {
    return (await cache.match('./')) ?? Response.error();
  }
}

async function assetFirstFromCache(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const fresh = await fetch(request);
  if (fresh.ok) await cache.put(request, fresh.clone());
  return fresh;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const isFont = /^fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  const inScope = request.url.startsWith(self.registration.scope);
  if (request.mode === 'navigate' && inScope) event.respondWith(pageFirstFromNetwork(request));
  else if (isFont || (inScope && !url.pathname.endsWith('/sw.js'))) {
    event.respondWith(assetFirstFromCache(request));
  }
});
