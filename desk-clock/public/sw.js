// 오프라인에서도 시계가 뜨도록 앱 파일을 저장해 둡니다.
// 날씨 API 응답은 저장하지 않습니다(앱이 기기 저장소에 마지막 값을 따로 보관).
var VERSION = 'desk-clock-v1';
var SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/astro.js', 'js/holidays.js', 'js/clock.js', 'js/weather.js', 'js/icons.js',
  'js/calendar.js', 'js/sky.js', 'js/globe.js', 'js/settings.js', 'js/cities.js', 'js/wake.js',
  'textures/earth-day.jpg', 'textures/earth-night.jpg', 'textures/earth-water.png',
  'media/keepawake.mp4', 'icons/icon-180.png', 'icons/icon-192.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // 네트워크 우선(새 버전 반영), 실패하면 저장본
  e.respondWith(
    fetch(e.request).then(function (res) {
      if (res && res.ok && res.type === 'basic') {
        var copy = res.clone();
        caches.open(VERSION).then(function (c) { c.put(e.request, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(e.request).then(function (hit) { return hit || caches.match('index.html'); });
    })
  );
});
