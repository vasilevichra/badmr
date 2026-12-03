// Service Worker офлайн-режима.
// Инвариант: /api никогда не кешируется — офлайн-ответы на API отдаёт
// перехватчик запросов в странице (offline-fetch), а не SW; кеш SW —
// только статика и последние HTML страниц турниров (задача 8).
const CACHE = 'badmr-v1';

// ядро, без которого страница не поднимется без сети; остальная статика
// кладётся в кеш при первом онлайн-визите (runtime-кеш ниже)
const PRECACHE = [
  '/css/index.css',
  '/css/bootstrap.min.css',
  '/css/bootstrap-icons.min.css',
  '/js/jquery.min.js',
  '/js/jquery.cookie.js',
  '/js/bootstrap.bundle.min.js',
  '/js/bootstrap-table.min.js',
  '/js/ejs.js',
  '/js/moment.min.js',
  '/js/lodash.min.js',
  '/js/lib.js',
  '/js/share.js',
  '/js/index.js',
  '/js/game.js',
  '/js/group.js',
  '/js/offline-bundle.js',
  '/js/offline-worker.js',
  '/offline/sqlite3.wasm',
  '/offline',
  '/assets/icons/favicon.png',
  '/assets/icons/icon-192.png',
  '/assets/icons/icon-512.png',
  '/manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  // API — всегда сеть: кешированный ответ API врёт о состоянии турнира
  if (url.pathname.startsWith('/api/')) return;

  // сборочные артефакты офлайна: network-first — после релиза бандл
  // обязан обновиться, офлайн отдаём последний закешированный
  if (url.pathname.startsWith('/js/offline-')) {
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() => caches.match(req) as Promise<Response>)
    );
    return;
  }

  // навигации (HTML): онлайн — сеть и пополнение кеша для страниц
  // турниров; офлайн — последний закешированный HTML, без него — заглушка
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).then((res) => {
        if (res.ok && url.pathname.startsWith('/t/')) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      }).catch(() =>
        caches.match(req).then((hit) => hit || caches.match('/offline'))
      )
    );
    return;
  }

  // статика: cache-first, при промахе — сеть и пополнение кеша
  event.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((cache) => cache.put(req, copy));
      }
      return res;
    }))
  );
});
