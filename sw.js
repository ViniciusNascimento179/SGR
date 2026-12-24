'use strict';
// Only a public, static offline page is stored. Never cache app responses,
// task data, login links, recovery tokens or requests to the database.
const SCOPE = new URL(self.registration.scope);
const CACHE_PREFIX = 'sgr-pwa:' + SCOPE.pathname + ':offline-';
const CACHE_NAME = CACHE_PREFIX + 'v2';
const OFFLINE_URL = new URL('offline.html', SCOPE).href;
const INDEX_PATH = new URL('index.html', SCOPE).pathname;

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.add(
    new Request(OFFLINE_URL, {cache:'reload'})
  )));
  // Let an existing version finish naturally; never reload unsaved forms.
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.mode !== 'navigate' || url.origin !== SCOPE.origin ||
      (url.pathname !== SCOPE.pathname && url.pathname !== INDEX_PATH)) return;
  event.respondWith((async () => {
    try {
      return await fetch(request, {cache:'no-store'});
    } catch {
      const cache = await caches.open(CACHE_NAME);
      return await cache.match(OFFLINE_URL) || new Response(
        'Brasa sem conexão. Reconecte-se à internet e tente novamente.',
        {status:503, headers:{'Content-Type':'text/plain; charset=utf-8'}}
      );
    }
  })());
});
