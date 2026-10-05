// The service worker of Thousand Realms (decision Р-091). Plain JavaScript: the browser runs it as it is.
//
// - The game opens from the cache: without a network the page starts, says "no connection" and
//   logs in by itself when the network is back. The game itself is never played from the cache.
// - Requests to /api/ always go to the server and are never kept.
// - Modules of a release (`?r=` in the address, see server/src/http/modules.ts) never change, so
//   they are taken from the cache; a module of a newer release pushes out the older copy.
// - Notifications sent by the server (Web Push) are shown, and a tap opens the game.

const CACHE = 'thousandrealms-1';
const RELEASE_PARAM = 'r';
/** What the page needs to say "no connection" in its own look. */
const SHELL = ['/', '/client/styles.css', '/client/fonts/rubik.woff2', '/client/brand/wordmark-stacked-light.svg', '/client/brand/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => undefined)
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) => Promise.all(names.filter((name) => name !== CACHE).map((name) => caches.delete(name))))
      .then(() => self.clients.claim()),
  );
});

/** Keeps a good answer; a module of a release replaces the copies of other releases. */
async function keep(request, response) {
  if (!response.ok || response.type !== 'basic') return;
  const cache = await caches.open(CACHE);
  const url = new URL(request.url);
  if (url.searchParams.has(RELEASE_PARAM)) {
    for (const old of await cache.keys()) {
      const oldUrl = new URL(old.url);
      if (oldUrl.pathname === url.pathname && oldUrl.search !== url.search) await cache.delete(old);
    }
  }
  await cache.put(request.mode === 'navigate' ? '/' : request, response);
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    keep(request, response.clone()).catch(() => undefined);
    return response;
  } catch (error) {
    const cached = await caches.match(request.mode === 'navigate' ? '/' : request);
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  keep(request, response.clone()).catch(() => undefined);
  return response;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  if (request.mode === 'navigate') {
    // Only the game's own page: the rules and the policy open as they are.
    if (url.pathname === '/' || url.pathname === '/client/index.html') event.respondWith(networkFirst(request));
    return;
  }
  event.respondWith(url.searchParams.has(RELEASE_PARAM) ? cacheFirst(request) : networkFirst(request));
});

self.addEventListener('push', (event) => {
  let message = { title: 'Thousand Realms', body: '', tag: 'game' };
  try {
    message = { ...message, ...event.data.json() };
  } catch {
    // A message that cannot be read is still worth a look at the game.
  }
  event.waitUntil(
    self.registration.showNotification(message.title, {
      body: message.body,
      tag: message.tag,
      icon: '/client/brand/icon-192.png',
      badge: '/client/brand/favicon-32.png',
      data: { url: '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((client) => new URL(client.url).origin === self.location.origin);
      if (open) return open.focus();
      return self.clients.openWindow('/');
    }),
  );
});
