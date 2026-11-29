// Service worker: caches the app shell so the app opens without a connection,
// and keeps the last response of read-only API calls as an offline fallback.
// Writes (diary entries) are queued by the app itself and retried when back online.
const VERSION = 'open-nutrilog-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// The cache would otherwise grow with every search and every release: keep the newest entries of each kind.
const LIMITS = { '/api/': 300, '/assets/': 80 };
let stores = 0;

async function store(key, res) {
  const c = await caches.open(VERSION);
  await c.put(key, res);
  // Trimming reads every key, so not after every response.
  if (++stores % 25 !== 0) return;
  for (const [p, max] of Object.entries(LIMITS)) {
    const keys = (await c.keys()).filter((k) => new URL(k.url).pathname.startsWith(p));
    // Keys come oldest first; a key stored again moves to the end.
    for (const k of keys.slice(0, Math.max(0, keys.length - max))) await c.delete(k);
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET') return;
  if (url.origin !== self.location.origin) return;

  // Exports are always live.
  if (url.pathname.startsWith('/api/export')) return;

  if (url.pathname.startsWith('/api/')) {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(store(req, copy));
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || Response.json({ error: 'Offline' }, { status: 503 }))),
    );
    return;
  }

  // Hashed build assets never change: cache first.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              event.waitUntil(store(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  // Navigations: network first, fall back to the cached shell (SPA routes). Only a good page is kept as the shell; while
  // the server is briefly away (a new release rolling out answers 502/503 for a moment) the kept one opens instead.
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            event.waitUntil(caches.open(VERSION).then((c) => c.put('/', copy)));
            return res;
          }
          return res.status >= 500 ? caches.match('/').then((hit) => hit || res) : res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  event.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});

// Reminders pushed by the server (see server/services/reminders.ts and web/src/notifications.ts).
self.addEventListener('push', (event) => {
  let data = { title: 'Open Nutrilog', body: '', tag: 'open-nutrilog', url: '/' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    // A push without JSON still shows the default notification.
  }
  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      tag: data.tag,
      renotify: true,
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      data: { url: data.url },
    }),
  );
});

// Tapping a reminder opens the app where it points (the diary, progress, today).
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windows) => {
      const open = windows.find((w) => 'focus' in w);
      if (open) return open.navigate(url).then((w) => (w || open).focus());
      return self.clients.openWindow(url);
    }),
  );
});
