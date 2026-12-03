// 오프라인에서도 시계가 뜨도록 앱 파일과 글꼴(Noto Sans KR)을 저장해 둡니다.
// 날씨 API 응답은 저장하지 않습니다(앱이 기기 저장소에 마지막 값을 따로 보관).
var VERSION = 'desk-clock-v20';
var FONTS = 'desk-clock-fonts-v1';
var SHELL = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'manifest-dark.webmanifest',
  'js/app.js', 'js/astro.js', 'js/holidays.js', 'js/clock.js', 'js/weather.js', 'js/icons.js',
  'js/calendar.js', 'js/sky.js', 'js/realsky.js', 'js/globe.js', 'js/settings.js', 'js/cities.js', 'js/wake.js', 'js/flip.js',
  'textures/earth-day.jpg', 'textures/earth-night.jpg', 'textures/earth-water.png',
  'media/keepawake.mp4', 'icons/app-white-180.png', 'icons/app-black-180.png', 'icons/app-white-192.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSION).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== VERSION && k !== FONTS; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;

  // 글꼴 파일은 바뀌지 않으므로 저장본 우선
  if (url.hostname === 'fonts.gstatic.com') {
    e.respondWith(caches.open(FONTS).then(function (c) {
      return c.match(e.request).then(function (hit) {
        return hit || fetch(e.request).then(function (res) {
          if (res && (res.ok || res.type === 'opaque')) c.put(e.request, res.clone());
          return res;
        });
      });
    }));
    return;
  }
  // 글꼴 목록(CSS)은 저장본을 바로 쓰고 뒤에서 새로 받아 둠
  if (url.hostname === 'fonts.googleapis.com') {
    e.respondWith(caches.open(FONTS).then(function (c) {
      return c.match(e.request).then(function (hit) {
        var net = fetch(e.request).then(function (res) {
          if (res && res.ok) c.put(e.request, res.clone());
          return res;
        }).catch(function () { return hit; });
        return hit || net;
      });
    }));
    return;
  }
  if (url.origin !== location.origin) return;

  // 앱 파일: 네트워크 우선(새 버전 반영 — 브라우저 캐시를 거치지 않고 서버에 확인), 실패하면 저장본
  var req = e.request;
  // 부분 요청(동영상 등)은 브라우저가 직접 처리 — 반복 재생 때마다 저장소에 쓰지 않도록
  if (req.headers.get('range')) return;
  var net;
  if (req.mode === 'navigate') net = fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' });
  else net = fetch(new Request(req, { cache: 'no-cache' }));
  e.respondWith(
    net.then(function (res) {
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
