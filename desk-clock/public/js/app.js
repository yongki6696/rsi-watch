// 탁상시계 — 전체 연결
import { sunTimes, sunPosition } from './astro.js';
import { createClock } from './clock.js';
import { createSky } from './sky.js';
import { createRealSky } from './realsky.js';
import { createGlobe } from './globe.js';
import { renderCalendar } from './calendar.js';
import { fetchForecast, fetchAir, loadCache, saveCache, renderWeather, describe } from './weather.js';
import { loadSettings, saveSettings, createSettingsSheet, locateGps, SEOUL } from './settings.js';
import { createWake } from './wake.js';
import { createFlipCalendar } from './flip.js';

var $ = function (s) { return document.querySelector(s); };
var DIM_LEVEL = { off: 0, mild: 0.22, medium: 0.4, strong: 0.6 };

// 전체 화면: 아이패드의 위쪽 상태 막대(시각·배터리·•••)까지 숨김.
// 기기가 사용자의 '탭'이 있을 때만 허락하므로 화면을 탭할 때 들어감 (설정에서 끌 수 있음)
function fsSupported() {
  var d = document, el = d.documentElement;
  return !!(d.fullscreenEnabled || d.webkitFullscreenEnabled) && !!(el.requestFullscreen || el.webkitRequestFullscreen);
}
function fsActive() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement);
}
// 전체 화면이 안 될 때(아이패드 홈 화면 앱 등) 탭해도 반응이 없으면 헷갈리므로 이유와 방법을 한 번 알려 줌
var fsExplained = false;
function explainNoFullscreen() {
  if (fsActive() || fsExplained) return;
  fsExplained = true;
  try { localStorage.setItem('deskclock.fsfail', '1'); } catch (e) { /* 저장 불가 */ }
  var standalone = navigator.standalone || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  toast(standalone
    ? '홈 화면 앱에서는 아이패드가 전체 화면을 허락하지 않아요. Safari에서 이 주소를 열고 화면을 탭하면 위쪽 막대 없이 볼 수 있어요.'
    : '이 기기에서는 전체 화면을 쓸 수 없어요.', 9000);
}
function enterFullscreen() {
  if (!state.settings.fullscreen || fsActive()) return;
  if (!fsSupported()) { explainNoFullscreen(); return; }
  var el = document.documentElement;
  try {
    var p = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
    if (p && p.catch) p.catch(explainNoFullscreen);
  } catch (e) { explainNoFullscreen(); return; }
  // 오류 없이 아무 일도 일어나지 않는 기기도 있어서 잠시 뒤 확인
  setTimeout(function () { if (!fsActive()) explainNoFullscreen(); }, 1200);
}
function exitFullscreen() {
  if (!fsActive()) return;
  try {
    var p = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
    if (p && p.catch) p.catch(function () {});
  } catch (e) { /* 무시 */ }
}

var state = {
  fsSupported: fsSupported(),
  settings: loadSettings(),
  forecast: null,
  air: null,
  error: false,
  wake: 'idle',
  view: null,
  times: null,
  timesKey: '',
  lastDay: '',
  startedAt: Date.now()
};

function place() {
  return state.settings.place || SEOUL;
}

// 플립 달력 시계 디자인(화이트/블랙)인지
function isFlip() {
  return state.settings.design === 'flip-white' || state.settings.design === 'flip-black';
}

function save() {
  saveSettings(state.settings);
}

// ───────── 구성 요소 ─────────

var clock = createClock($('#clock'));
var flipClock = createClock($('#fc-clock'), 'classic');
var flipCal = createFlipCalendar($('#flip'));
var sky = createSky($('#sky'));
var realSky = createRealSky($('#skygl'));
var globe = createGlobe($('#globe'), { marker: $('.globe-marker'), label: $('#globe-label'), sun: $('.globe-sun') }, '');
var wake = createWake('', function (s) {
  state.wake = s;
  if (sheet && sheet.isOpen()) sheet.render();
});

var weatherEls = {
  place: $('#w-place'), updated: $('#w-updated'), icon: $('#w-icon'), now: $('#w-now'), cond: $('#w-cond'),
  hi: $('#w-hi'), lo: $('#w-lo'), feels: $('#w-feels'), chips: $('#w-chips'), hourly: $('#w-hourly'),
  sun: $('#w-sun'), note: $('#w-note')
};
var calEls = { month: $('#c-month'), year: $('#c-year'), sub: $('#c-sub'), grid: $('#c-grid'), foot: $('#c-foot') };

var toastTimer = 0;
function toast(msg, ms) {
  var t = $('#toast');
  t.textContent = msg;
  t.className = 'on';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.className = ''; }, ms || 5000);
}

var sheet = createSettingsSheet($('#sheet'), $('#sheet-card'), function () { return state; }, onSettingChange, toast);

// ───────── 해 시각 ─────────

function sunInfo(now) {
  var p = place();
  var key = now.getFullYear() + '-' + now.getMonth() + '-' + now.getDate() + '@' + p.lat + ',' + p.lon;
  if (state.timesKey !== key) {
    state.times = sunTimes(now, p.lat, p.lon);
    var tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12);
    state.times.nextSunrise = sunTimes(tomorrow, p.lat, p.lon).sunrise;
    // 실사 하늘의 가로 시야: 오늘 해가 뜨고 지는 방위가 모두 화면 안에 들어오도록
    var t = state.times;
    var riseAz = t.sunrise ? sunPosition(t.sunrise, p.lat, p.lon).azimuth : 90;
    var setAz = t.sunset ? sunPosition(t.sunset, p.lat, p.lon).azimuth : 270;
    var width = p.lat >= 0 ? setAz - riseAz : 360 - (setAz - riseAz);
    t.span = Math.max(160, Math.min(280, width + 40));
    state.timesKey = key;
  }
  return state.times;
}

// ───────── 그리기 ─────────

function renderSky(now) {
  if (isFlip()) {
    realSky.stop();
    $('#fx').className = '';
    return;
  }
  var p = place();
  var cur = state.forecast ? state.forecast.current : null;
  var d = cur ? describe(cur.code) : null;
  var cloud = 25;
  if (cur) {
    cloud = cur.cloud !== undefined && cur.cloud !== null ? cur.cloud
      : cur.code === 3 ? 95 : cur.code === 2 ? 45 : cur.code === 1 ? 15 : cur.code >= 45 ? 90 : 0;
  }
  var useReal = state.settings.background === 'sky' && realSky.ok() && document.visibilityState !== 'hidden';
  document.body.classList.toggle('realsky', state.settings.background === 'sky' && realSky.ok());
  if (useReal) {
    realSky.update({
      lat: p.lat,
      lon: p.lon,
      cover: cloud / 100,
      code: cur ? cur.code : 1,
      windSpeed: cur && cur.wind !== undefined && cur.wind !== null ? cur.wind : 4,
      windDir: cur && cur.windDir !== undefined && cur.windDir !== null ? cur.windDir : 270,
      span: sunInfo(now).span
    });
    realSky.start();
  } else {
    realSky.stop();
    sky.render({
      now: now,
      lat: p.lat,
      lon: p.lon,
      times: sunInfo(now),
      cloud: cloud,
      precip: d ? d.precip : null,
      mode: state.settings.background
    });
  }
  var fx = $('#fx');
  var precip = d && d.precip && state.settings.fx && state.settings.background === 'sky' ? d.precip : null;
  if (precip && fx.getAttribute('data-kind') !== precip) {
    var url = 'url(' + sky.fxTile(precip) + ')';
    fx.querySelector('.fx-a').style.backgroundImage = url;
    fx.querySelector('.fx-b').style.backgroundImage = url;
    fx.querySelector('.fx-b').style.backgroundSize = '170px 170px';
    fx.setAttribute('data-kind', precip);
  }
  fx.className = precip ? (precip === 'snow' ? 'snow on' : 'on') : '';
}

function renderWeatherCard(now) {
  var w = $('#weather');
  var em = w.getBoundingClientRect().width / parseFloat(w.style.fontSize || 16);
  var times = sunInfo(now);
  renderWeather(weatherEls, state.forecast, state.air, {
    now: now,
    place: place().name,
    error: state.error,
    slots: em > 25 ? 6 : 5,
    sun: { sunrise: times.sunrise, sunset: times.sunset, nextSunrise: times.nextSunrise }
  });
  fit(w);
}

function renderCal(now) {
  var rows = renderCalendar(calEls, now, state.view);
  var c = $('#calendar');
  var grid = calEls.grid.getBoundingClientRect();
  var fs = parseFloat(c.style.fontSize || 16);
  c.classList.toggle('compact', grid.height / rows < fs * 2.75);
}

function updateDim(now) {
  var p = place();
  var alt = sunPosition(now, p.lat, p.lon).altitude;
  var night = Math.max(0, Math.min(1, (-alt + 0.5) / 7));
  state.dimLevel = (DIM_LEVEL[state.settings.dim] || 0) * night;
  $('#dim').style.opacity = String(state.dimLevel);
  applyBottom();
}

// 맨 아래 띠(index.html 의 gap)와 시계 아래쪽을 같은 색으로 이어 줌.
// 띠는 앱 바깥이라 밤에 화면을 어둡게 하는 막이 덮이지 않으므로, 띠 색도 그만큼 어둡게 계산해서 칠함
var STRIP = {
  'flip-white': { portrait: [235, 235, 232], landscape: [194, 190, 182] },
  'flip-black': { portrait: [18, 18, 18], landscape: [36, 36, 36] },
  sky: [4, 6, 13]
};
function applyBottom() {
  var vp = viewport();
  var gap = vp.gap > 0;
  var d = state.settings.design;
  document.body.classList.toggle('bottom-gap', gap);
  var theme = d === 'flip-white' ? '#fbfbfa' : d === 'flip-black' ? '#000000' : '#081026';
  var bg = d === 'flip-white' ? '#f0f0ed' : d === 'flip-black' ? '#111111' : '';
  if (gap) {
    var portrait = vp.h >= vp.w * 1.08;
    var base = isFlip() ? STRIP[d][portrait ? 'portrait' : 'landscape'] : STRIP.sky;
    var k = 1 - (state.dimLevel || 0);
    theme = bg = 'rgb(' + base.map(function (v) { return Math.round(v * k); }).join(', ') + ')';
  }
  document.documentElement.style.backgroundColor = bg;
  document.body.style.backgroundColor = bg;
  var m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', theme);
}

var shiftStep = 0;
function burnInShift() {
  var app = $('#app'), flip = $('#flip');
  if (!state.settings.burnIn) { app.style.transform = flip.style.transform = ''; return; }
  shiftStep = (shiftStep + 1) % 8;
  var a = (shiftStep / 8) * Math.PI * 2;
  app.style.transform = flip.style.transform =
    'translate(' + (Math.cos(a) * 3).toFixed(1) + 'px,' + (Math.sin(a) * 3).toFixed(1) + 'px)';
}

// intro: 디자인을 막 골랐을 때 달력을 어제 → 오늘로 한 번 넘겨 보여 줌
function applySettings(intro) {
  var s = state.settings;
  var flip = isFlip();
  document.body.classList.toggle('design-flip', flip);
  $('#flip').className = flip ? (s.design === 'flip-black' ? 'fc-black' : 'fc-white') : '';
  realSky.setAnimated(s.skyMotion !== false);
  if (flip) {
    clock.stop();
    globe.release();
    realSky.stop();
    flipClock.configure({ dial: 'classic', seconds: s.seconds, numeralStyle: s.numeralStyle });
    flipCal.setLang(s.flipLang || 'en');
    layoutFlip();
    flipCal.show(new Date(), intro ? 'intro' : 'instant');
  } else {
    flipClock.stop();
    clock.configure({ dial: s.dial, numerals: s.numerals, numeralStyle: s.numeralStyle, seconds: s.seconds, digital: s.digital });
    if (s.dial === 'globe') {
      globe.setAnimated(!!s.globeMotion);
      globe.start();
      globe.setPlace(place().lat, place().lon, place().name);
      setTimeout(function () { globe.resize(); }, 50);
    } else {
      globe.release();
    }
  }
  wake.setEnabled(!!s.keepAwake);
  if (!s.burnIn) $('#app').style.transform = $('#flip').style.transform = '';
  applyChrome(s.design);
}

// 플립 시계: 세로 화면이면 아이패드 화면 전체가 시계 몸체, 가로면 가운데에 세워 둔 모양
// 상태 막대 · 바탕색 · 홈 화면 아이콘을 디자인에 맞춤 (index.html 머리말 스크립트와 같은 규칙)
//  · 상태 막대는 불투명: 플립 화이트는 흰색, 플립 블랙·하늘시계는 검은색
//  · 홈 화면에 추가할 때 쓰는 아이콘·앱 정보(manifest)도 지금 디자인 색으로
function applyChrome(design) {
  var white = design === 'flip-white', black = design === 'flip-black';
  var set = function (sel, attr, v) { var el = document.querySelector(sel); if (el) el.setAttribute(attr, v); };
  // 아이패드는 투명(시계가 상태 막대 밑까지), 아이폰은 아래가 잘리는 문제 때문에 불투명
  set('meta[name="apple-mobile-web-app-status-bar-style"]', 'content', window.__deskIpad ? 'black-translucent' : white ? 'default' : 'black');
  set('meta[name="color-scheme"]', 'content', white ? 'light' : 'dark');
  set('link[rel="manifest"]', 'href', white ? 'manifest.webmanifest' : 'manifest-dark.webmanifest');
  set('#touch-icon', 'href', black ? 'icons/app-black-180.png' : 'icons/app-white-180.png');
  applyBottom(); // 바탕색 · 테마 색 · 맨 아래 띠
}

// 화면 크기 (실제로 보이는 크기와 상태 막대 높이, index.html 첫 스크립트 참고)
function viewport() {
  return window.deskViewport ? window.deskViewport() : { w: window.innerWidth, h: window.innerHeight, top: 0 };
}

function layoutFlip() {
  var vp = viewport();
  var W = vp.w, H = vp.h;
  var portrait = H >= W * 1.08;
  var cw = portrait ? W : Math.min(W, Math.round(H * 0.8));
  var ch = H;
  var b = Math.round(cw * 0.065);
  // 세로로 화면을 꽉 채울 때는 위쪽 상태 막대(시각·배터리) 아래부터 문자판이 오도록
  var bt = portrait ? b + Math.round(vp.top) : b;
  var line = Math.max(2, Math.round(cw * 0.0075));
  var fw = cw - 2 * b - 2 * line;
  var fh = ch - b - bt - 2 * line;
  var u = fw / 100;
  var fhU = fh / u;
  var extra = Math.max(0, fhU - 130); // 참고 사진(문자판 100×130)보다 남는 세로 길이
  var calTop = 5.8 + extra * 0.25;
  var ds = Math.max(40, Math.min(95.7, fhU - 33 - extra * 0.25)) * u;
  var cy = (calTop + 19.6 + (fhU - calTop - 19.6) / 2 + 1.5) * u;
  var el = $('#flip');
  var set = function (k, v) { el.style.setProperty(k, v); };
  set('--fc-cw', cw + 'px');
  set('--fc-ch', ch + 'px');
  set('--fc-b', b + 'px');
  set('--fc-bt', bt + 'px');
  set('--fc-line', line + 'px');
  set('--fc-u', u.toFixed(3) + 'px');
  set('--fc-r', portrait ? '0px' : Math.round(cw * 0.075) + 'px'); // 가로: 사진처럼 둥근 모서리
  set('--fc-ds', Math.round(ds) + 'px');
  set('--fc-cy', Math.round(cy) + 'px');
  set('--fc-top', (calTop * u).toFixed(1) + 'px');
  el.classList.toggle('fc-portrait', portrait);
  applyBottom();
  flipCal.refit();
}

function layout() {
  if (isFlip()) {
    layoutFlip();
    return;
  }
  var vp = viewport(), w = vp.w, h = vp.h;
  document.body.classList.toggle('portrait', h > w * 1.05);
  var area = $('#clock-area').getBoundingClientRect();
  var size = Math.floor(Math.min(area.width, area.height) * 0.97);
  document.documentElement.style.setProperty('--clock', size + 'px');

  var wcard = $('#weather');
  var wr = wcard.getBoundingClientRect();
  var tall = wr.height > wr.width * 1.15;
  wcard.classList.toggle('tall', tall);
  var wfs = Math.max(10, Math.min(30, tall ? Math.min(wr.width / 21.5, wr.height / 27) : Math.min(wr.width / 25.5, wr.height / 20.5)));
  wcard.style.fontSize = wfs.toFixed(2) + 'px';
  var hEm = wr.height / wfs;
  wcard.classList.toggle('small', hEm < 19.8);
  wcard.classList.toggle('tiny', hEm < 14);

  var ccard = $('#calendar');
  var cr = ccard.getBoundingClientRect();
  ccard.classList.toggle('tall', cr.height > cr.width * 1.15);
  var cfs = Math.max(10, Math.min(30, Math.min(cr.width / 19.5, cr.height / 15.5)));
  ccard.style.fontSize = cfs.toFixed(2) + 'px';

  sky.resize();
  realSky.resize();
  globe.resize();
  var now = new Date();
  renderSky(now);
  renderWeatherCard(now);
  renderCal(now);
  fit(wcard);
  fit(ccard);
  renderCal(now);
  applyBottom();
}

// 내용이 카드보다 크면 글자 크기를 조금씩 줄여 딱 맞춤
function fit(card) {
  var fs = parseFloat(card.style.fontSize) || 16;
  for (var i = 0; i < 40 && card.scrollHeight > card.clientHeight + 1 && fs > 9; i++) {
    fs -= 0.5;
    card.style.fontSize = fs + 'px';
  }
}

// ───────── 날씨 가져오기 ─────────

var retryDelay = 2 * 60000;
var weatherTimer = 0;
var loadingWeather = false;

function refreshWeather() {
  if (loadingWeather) return;
  loadingWeather = true;
  clearTimeout(weatherTimer);
  var p = place();
  var lat = p.lat, lon = p.lon;
  var airDue = !state.air || Date.now() - state.air.fetchedAt > 25 * 60000;
  Promise.all([
    fetchForecast(lat, lon),
    airDue ? fetchAir(lat, lon).catch(function () { return state.air; }) : Promise.resolve(state.air)
  ]).then(function (res) {
    if (place().lat !== lat || place().lon !== lon) return; // 그 사이 위치가 바뀜
    state.forecast = res[0];
    state.air = res[1];
    state.error = false;
    retryDelay = 2 * 60000;
    saveCache(lat, lon, state.forecast, state.air);
    weatherTimer = setTimeout(refreshWeather, 15 * 60000);
  }).catch(function () {
    state.error = !state.forecast;
    weatherTimer = setTimeout(refreshWeather, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 20 * 60000);
  }).then(function () {
    loadingWeather = false;
    var now = new Date();
    renderWeatherCard(now);
    renderSky(now);
    document.body.setAttribute('data-weather', state.forecast ? 'ok' : 'none');
  });
}

function loadCachedWeather() {
  var p = place();
  var c = loadCache(p.lat, p.lon);
  state.forecast = c ? c.forecast : null;
  state.air = c ? c.air : null;
}

// ───────── 설정 변경 ─────────

function onSettingChange(key) {
  save();
  var now = new Date();
  if (key === 'place') {
    state.timesKey = '';
    loadCachedWeather();
    state.error = false;
    globe.setPlace(place().lat, place().lon, place().name);
    renderWeatherCard(now);
    renderSky(now);
    updateDim(now);
    loadingWeather = false;
    refreshWeather();
    return;
  }
  if (key === 'fullscreen') {
    if (state.settings.fullscreen) enterFullscreen(); else exitFullscreen();
    return;
  }
  if (key === 'flipLang') {
    flipCal.setLang(state.settings.flipLang || 'en');
    return;
  }
  applySettings(key === 'design');
  if (key === 'design') {
    setTimeout(layout, 30);
    renderSky(now);
    renderWeatherCard(now);
  }
  if (key === 'background' || key === 'fx') renderSky(now);
  if (key === 'dim') updateDim(now);
  if (key === 'dial') setTimeout(layout, 30);
}

// ───────── 시간 흐름 ─────────

var minuteCount = 0;
function onMinute() {
  var now = new Date();
  clock.updateTexts(now);
  if (isFlip()) flipCal.show(now, 'animate');
  var day = now.toDateString();
  if (day !== state.lastDay) {
    state.lastDay = day;
    state.view = null;
    renderCal(now);
    refreshWeather(); // 자정이 지나면 '오늘' 최고·최저를 새 날짜로
  }
  renderWeatherCard(now);
  renderSky(now);
  updateDim(now);
  minuteCount++;
  if (minuteCount % 3 === 0) burnInShift();
  // 새벽 4시 자동 새로고침 (켜 둔 지 1시간 이상, 인터넷 연결 시)
  // 전체 화면 중에는 새로고침하면 다시 탭해야 하므로 건너뜀 (새 버전 적용은 따로 자동)
  if (state.settings.autoReload && now.getHours() === 4 && now.getMinutes() === 0 && !fsActive() &&
      Date.now() - state.startedAt > 3600000 && navigator.onLine !== false && !sheet.isOpen()) {
    location.reload();
  }
}

function scheduleMinute() {
  var now = new Date();
  setTimeout(function () {
    onMinute();
    scheduleMinute();
  }, 60000 - (now.getSeconds() * 1000 + now.getMilliseconds()) + 30);
}

// ───────── 터치 ─────────

var uiTimer = 0;
function showUi() {
  document.body.classList.add('ui');
  clearTimeout(uiTimer);
  uiTimer = setTimeout(function () { document.body.classList.remove('ui'); }, 6000);
}

document.addEventListener('click', function (e) {
  wake.onGesture();
  enterFullscreen();
  if (sheet.isOpen()) return;
  var t = e.target;
  if (t.closest && (t.closest('#toolbar') || t.closest('.c-nav'))) return;
  showUi();
});

$('#btn-settings').addEventListener('click', function () {
  document.body.classList.remove('ui');
  sheet.open();
});

var viewTimer = 0;
function shiftMonth(delta) {
  var now = new Date();
  var v = state.view || { y: now.getFullYear(), m: now.getMonth() + 1 };
  var m = v.m + delta, y = v.y;
  if (m < 1) { m = 12; y--; }
  if (m > 12) { m = 1; y++; }
  state.view = y === now.getFullYear() && m === now.getMonth() + 1 ? null : { y: y, m: m };
  renderCal(now);
  clearTimeout(viewTimer);
  viewTimer = setTimeout(function () { state.view = null; renderCal(new Date()); }, 60000);
}
$('#c-prev').addEventListener('click', function () { shiftMonth(-1); });
$('#c-next').addEventListener('click', function () { shiftMonth(1); });

document.addEventListener('gesturestart', function (e) { e.preventDefault(); });

document.addEventListener('visibilitychange', function () {
  if (document.visibilityState !== 'visible') {
    globe.stop();
    realSky.stop();
    return;
  }
  clock.resync(true);
  flipClock.resync(true);
  onMinute();
  if (!isFlip() && state.settings.dial === 'globe') globe.start();
  if (!state.forecast || Date.now() - state.forecast.fetchedAt > 15 * 60000) refreshWeather();
  layout();
});
window.addEventListener('pageshow', function () { clock.resync(true); flipClock.resync(true); layout(); });

// 새 버전 자동 적용: 배포하면 sw.js가 바뀌고, 새 서비스 워커가 켜지면(controllerchange) 화면을 새로고침
function watchUpdates(reg) {
  var sw = navigator.serviceWorker;
  var had = !!sw.controller;
  var reloading = false;
  sw.addEventListener('controllerchange', function () {
    if (!had) { had = true; return; } // 처음 설치될 때는 그대로
    if (reloading) return;
    reloading = true;
    (function go() {
      if (sheet.isOpen()) { setTimeout(go, 5000); return; } // 설정을 보는 중이면 닫은 뒤에
      location.reload();
    })();
  });
  // 계속 켜 두는 화면도 다시 볼 때와 30분마다 새 버전이 있는지 확인
  var check = function () {
    try { var p = reg.update(); if (p && p.catch) p.catch(function () {}); } catch (e) { /* 무시 */ }
  };
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') check(); });
  setInterval(check, 30 * 60000);
}

var resizeTimer = 0;
window.addEventListener('resize', function () {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(layout, 120);
});
// 아이패드를 돌리면 다시 배치 (iOS는 회전 직후 화면 크기를 늦게 알려 줄 때가 있어 한 번 더)
window.addEventListener('orientationchange', function () { setTimeout(layout, 300); setTimeout(layout, 1000); });
window.addEventListener('online', function () { refreshWeather(); });

// ───────── 시작 ─────────

function boot() {
  if (state.settings.dial === 'globe' && !globe.supported()) state.settings.dial = 'glass';
  loadCachedWeather();
  state.lastDay = new Date().toDateString();
  applySettings();
  layout();
  clock.updateTexts(new Date());
  updateDim(new Date());
  scheduleMinute();
  setInterval(function () { clock.resync(false); flipClock.resync(false); }, 30000);
  wake.start();
  refreshWeather();

  if (!state.settings.askedLocation) {
    state.settings.askedLocation = true;
    save();
    locateGps().then(function (p) {
      state.settings.place = p;
      onSettingChange('place');
      toast('📍 ' + p.name + ' 날씨를 보여 드릴게요');
    }).catch(function () {
      toast('기본 위치는 서울이에요. 화면을 탭한 뒤 ‘설정’에서 바꿀 수 있어요.', 7000);
    });
  }

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').then(watchUpdates).catch(function () {});
  }
  if (document.fonts) {
    var relayout = function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(layout, 150); };
    if (document.fonts.ready) document.fonts.ready.then(relayout);
    if (document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', relayout);
  }
  // 전체 화면이 켜지고 꺼질 때 다시 배치 (상태 막대 자리가 생기거나 없어짐)
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (ev) {
    document.addEventListener(ev, function () {
      if (fsActive()) { try { localStorage.removeItem('deskclock.fsfail'); } catch (e) { /* 무시 */ } }
      setTimeout(layout, 60);
      setTimeout(layout, 600);
    });
  });
  var fsFailedBefore = false;
  try { fsFailedBefore = localStorage.getItem('deskclock.fsfail') === '1'; } catch (e) { /* 무시 */ }
  if (state.settings.fullscreen && state.fsSupported && !fsActive() && !fsFailedBefore) {
    setTimeout(function () {
      if (!fsActive()) toast('화면을 한 번 탭하면 위쪽 막대가 사라지고 전체 화면이 돼요', 5000);
    }, 1500);
  }
  // 켠 직후에는 화면 크기·상태 막대 높이를 늦게 알려 주는 기기가 있어 조금 뒤 한 번 더 배치
  setTimeout(layout, 600);
  setTimeout(layout, 2500);
  window.__deskclock = { state: state, layout: layout, refreshWeather: refreshWeather, flipCal: flipCal };
  document.body.setAttribute('data-ready', '1');
}

boot();
