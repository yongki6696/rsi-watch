// 동작 확인: 바늘 각도, 설정 변경, 도시 선택, 달력 이동, 야간 디밍, 날씨 실패·저장본
//   node e2e/check.mjs
import { createRequire } from 'node:module';
import { routeFonts } from './fonts.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4' };

const server = http.createServer((req, res) => {
  let p = path.join(ROOT, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  if (!p.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
  if (!fs.existsSync(p)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}/index.html`;

function forecast(lat, temp) {
  const hours = [];
  for (let i = 0; i < 96; i++) {
    const d = Math.floor(i / 24) + 29, h = i % 24;
    hours.push(`2026-11-${d}T${String(h).padStart(2, '0')}:00`.replace('-11-31', '-12-01').replace('-11-32', '-12-02'));
  }
  return {
    latitude: lat, longitude: 127, timezone: 'Asia/Seoul',
    current: { time: '2026-11-30T15:30', temperature_2m: temp, relative_humidity_2m: 40, apparent_temperature: temp - 3, is_day: 1,
      precipitation: 0, weather_code: 2, cloud_cover: 40, wind_speed_10m: 3.1, wind_direction_10m: 290 },
    hourly: { time: hours, temperature_2m: hours.map((_, i) => 3 + (i % 24) / 4), precipitation_probability: hours.map(() => 10),
      weather_code: hours.map(() => 2), is_day: hours.map((t) => (+t.slice(11, 13) >= 8 && +t.slice(11, 13) < 17 ? 1 : 0)) },
    daily: { time: ['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02'], weather_code: [1, 2, 61, 1],
      temperature_2m_max: [6, 8, 9, 7], temperature_2m_min: [-3, -2, -1, -4], sunrise: ['', '', '', ''], sunset: ['', '', '', ''],
      precipitation_probability_max: [0, 10, 70, 0], uv_index_max: [2, 2, 1, 2] }
  };
}

const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });

async function open(at, settings, opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
  if (settings) await ctx.addInitScript((s) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem('deskclock.settings.v1', JSON.stringify(s)); sessionStorage.setItem('seeded', '1'); } }, settings);
  await routeFonts(ctx);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(at));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const calls = [];
  await page.route('https://api.open-meteo.com/**', (r) => {
    calls.push(r.request().url());
    if (opts.fail) return r.fulfill({ status: 503, body: 'down' });
    const lat = +new URL(r.request().url()).searchParams.get('latitude');
    return r.fulfill({ json: forecast(lat, lat < 36 ? 12.3 : 6.4) });
  });
  await page.route('https://air-quality-api.open-meteo.com/**', (r) => r.fulfill({ json: { current: { pm10: 90, pm2_5: 40 } } }));
  await page.goto(BASE);
  return { ctx, page, errors, calls };
}

function angleOf(m) {
  if (!m || m === 'none') return null;
  const v = m.match(/matrix\(([^)]+)\)/)[1].split(',').map(Number);
  let a = (Math.atan2(v[1], v[0]) * 180) / Math.PI;
  return (a + 360) % 360;
}

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(['✔', name]); } catch (e) { results.push(['✘', name + ' — ' + e.message]); }
}

// 대부분의 확인은 하늘시계 화면에서 (처음 켜면 플립 화이트라 디자인을 정해 둠)
const SEOUL = { v: 2, design: 'sky', askedLocation: true, place: { name: '서울', lat: 37.5665, lon: 126.978, source: 'city' } };

await check('바늘 각도가 실제 시각(15:42:20)과 일치', async () => {
  const { ctx, page, errors } = await open('2026-11-30T15:42:20+09:00', Object.assign({ dial: 'glass' }, SEOUL));
  await page.waitForSelector('body[data-weather="ok"]');
  const a = await page.evaluate(() => ['.hand.h-hour', '.hand.h-min'].map((s) => {
    const el = [...document.querySelectorAll(s)].find((e) => !e.parentNode.classList.contains('hand-shadow'));
    return getComputedStyle(el).transform;
  }));
  const hour = angleOf(a[0]), min = angleOf(a[1]);
  assert.ok(Math.abs(hour - 111.2) < 1.5, `hour ${hour}`);
  assert.ok(Math.abs(min - 254) < 2.5, `minute ${min}`);
  const txt = await page.textContent('#face-time');
  assert.equal(txt, '오후 3:42');
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('설정: 시계판·초침 변경이 즉시 반영되고 저장됨', async () => {
  const { ctx, page, errors } = await open('2026-11-30T15:42:20+09:00', SEOUL);
  await page.waitForSelector('body[data-weather="ok"]');
  assert.match(await page.getAttribute('#clock', 'class'), /globe-dial/);
  await page.mouse.click(900, 100);
  await page.click('#btn-settings');
  await page.click('.seg[data-key="dial"] button[data-v="glass"]');
  assert.match(await page.getAttribute('#clock', 'class'), /glass-dial/);
  await page.click('.seg[data-key="seconds"] button[data-v="tick"]');
  assert.equal(await page.locator('.hand.h-sec.tick').count(), 2);
  await page.click('.seg[data-key="seconds"] button[data-v="off"]');
  assert.match(await page.getAttribute('#clock', 'class'), /no-seconds/);
  await page.click('.seg[data-key="numerals"] button[data-v="bars"]');
  assert.equal(await page.locator('#face text.num').count(), 0);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('deskclock.settings.v1')));
  assert.equal(saved.dial, 'glass');
  assert.equal(saved.seconds, 'off');
  await page.click('[data-act="close"]');
  assert.equal(await page.isHidden('#sheet'), true);
  await page.reload();
  await page.waitForSelector('body[data-ready="1"]');
  assert.match(await page.getAttribute('#clock', 'class'), /glass-dial no-seconds/);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('도시를 고르면 그 지역 날씨를 다시 받아옴', async () => {
  const { ctx, page, errors, calls } = await open('2026-11-30T15:42:20+09:00', SEOUL);
  await page.waitForSelector('body[data-weather="ok"]');
  await page.mouse.click(900, 100);
  await page.click('#btn-settings');
  await page.click('.s-cities button[data-city="부산"]');
  await page.waitForFunction(() => document.querySelector('#w-now').textContent === '12');
  assert.equal(await page.textContent('#w-place'), '부산');
  assert.ok(calls.some((u) => u.includes('latitude=35.18')), 'busan request');
  assert.equal(await page.textContent('#globe-label'), '부산');
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('달력: 다음 달(12월 성탄절)·다음 해(1월 신정)로 이동', async () => {
  const { ctx, page, errors } = await open('2026-11-30T15:42:20+09:00', SEOUL);
  await page.waitForSelector('body[data-ready="1"]');
  await page.click('#c-next');
  assert.equal(await page.textContent('#c-month'), '12월');
  assert.equal(await page.getAttribute('.c-day.holiday:not(.other)', 'title'), '성탄절');
  await page.click('#c-next');
  assert.equal(await page.textContent('#c-month'), '1월');
  assert.equal(await page.textContent('#c-year'), '2027');
  assert.equal(await page.getAttribute('.c-day.holiday:not(.other)', 'title'), '신정');
  await page.click('#c-prev');
  await page.click('#c-prev');
  assert.equal(await page.textContent('#c-month'), '11월');
  assert.equal(await page.textContent('.c-day.today .n'), '30');
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('미세먼지 나쁨이면 요약 줄에 마스크 안내', async () => {
  const { ctx, page } = await open('2026-11-30T15:42:20+09:00', SEOUL);
  await page.waitForSelector('body[data-weather="ok"]');
  assert.match(await page.textContent('#w-note'), /미세먼지 나쁨/);
  assert.match(await page.textContent('#w-chips'), /초미세 나쁨/);
  await ctx.close();
});

await check('밤(23:30)에는 화면이 약하게 어두워짐', async () => {
  const { ctx, page } = await open('2026-11-30T23:30:00+09:00', SEOUL);
  await page.waitForSelector('body[data-ready="1"]');
  const op = await page.evaluate(() => +document.querySelector('#dim').style.opacity);
  assert.ok(Math.abs(op - 0.22) < 0.01, `dim ${op}`);
  await ctx.close();
});

await check('날씨 서버 오류: 안내 문구 + 오류 없이 재시도 대기', async () => {
  const { ctx, page, errors } = await open('2026-11-30T15:42:20+09:00', SEOUL, { fail: true });
  await page.waitForSelector('body[data-weather="none"]');
  assert.equal(await page.textContent('#w-cond'), '날씨를 불러오지 못했어요');
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('인터넷이 끊겨도 마지막 날씨를 저장본으로 표시', async () => {
  const first = await open('2026-11-30T15:42:20+09:00', SEOUL);
  await first.page.waitForSelector('body[data-weather="ok"]');
  const cache = await first.page.evaluate(() => localStorage.getItem('deskclock.weather.v1'));
  await first.ctx.close();
  const ctx = await browser.newContext({ viewport: { width: 1180, height: 820 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
  await ctx.addInitScript(([s, c]) => {
    localStorage.setItem('deskclock.settings.v1', JSON.stringify(s));
    localStorage.setItem('deskclock.weather.v1', c);
  }, [SEOUL, cache]);
  await routeFonts(ctx);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date('2026-11-30T15:50:00+09:00'));
  await page.route('https://**open-meteo.com/**', (r) => r.abort('internetdisconnected'));
  await page.goto(BASE);
  await page.waitForSelector('body[data-weather="ok"]');
  assert.equal(await page.textContent('#w-now'), '6');
  assert.match(await page.textContent('#w-updated'), /15:42 기준/);
  await ctx.close();
});

await check('플립 디자인: 자정이 지나면 카드가 넘어가 TUE 1 DEC가 됨', async () => {
  const { ctx, page, errors } = await open('2026-11-30T23:59:55+09:00', Object.assign({}, SEOUL, { design: 'flip-white' }));
  await page.waitForSelector('body.design-flip');
  const read = () => page.evaluate(() => ['#flip-day', '#flip-date', '#flip-month'].map((s) => document.querySelector(s + ' .fl-top b').textContent));
  assert.deepEqual(await read(), ['MON', '30', 'NOV']);
  assert.equal(await page.getAttribute('#flip', 'class'), 'fc-white');
  assert.match(await page.getAttribute('#fc-clock', 'class'), /classic-dial/);
  await page.clock.setFixedTime(new Date('2026-12-01T00:00:03+09:00'));
  await page.waitForSelector('.flip.go', { timeout: 9000 });
  await page.waitForFunction(() => !document.querySelector('.flip.go'), null, { timeout: 5000 });
  assert.deepEqual(await read(), ['TUE', '1', 'DEC']);
  const bottom = await page.evaluate(() => document.querySelector('#flip-date .fl-bottom b').textContent);
  assert.equal(bottom, '1');
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('설정에서 하늘시계 ↔ 플립 블랙 전환, 한글 표기', async () => {
  const { ctx, page, errors } = await open('2026-11-30T15:42:20+09:00', SEOUL);
  await page.waitForSelector('body[data-ready="1"]');
  await page.mouse.click(900, 100);
  await page.click('#btn-settings');
  await page.click('.seg[data-key="design"] button[data-v="flip-black"]');
  assert.equal(await page.evaluate(() => document.body.classList.contains('design-flip')), true);
  assert.equal(await page.getAttribute('#flip', 'class'), 'fc-black');
  await page.click('.seg[data-key="flipLang"] button[data-v="ko"]');
  await page.waitForTimeout(1300);
  const day = await page.evaluate(() => document.querySelector('#flip-day .fl-top b').textContent);
  assert.equal(day, '월요일');
  // 플립 화면에서도 탭하면 설정 버튼이 나타나 다시 바꿀 수 있어야 함
  await page.click('.s-close');
  await page.mouse.click(400, 600);
  await page.click('#btn-settings');
  await page.click('.seg[data-key="design"] button[data-v="sky"]');
  assert.equal(await page.evaluate(() => document.body.classList.contains('design-flip')), false);
  assert.equal(await page.isVisible('#weather'), true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('플립 디자인: 아이패드를 세로 ↔ 가로로 돌리면 시계가 화면에 맞게 다시 배치됨', async () => {
  const { ctx, page, errors } = await open('2026-11-30T10:09:30+09:00', Object.assign({}, SEOUL, { design: 'flip-white' }));
  await page.waitForSelector('body.design-flip');
  const caseSize = () => page.evaluate(() => {
    const r = document.querySelector('.fc-case').getBoundingClientRect();
    return [Math.round(r.width), Math.round(r.height)];
  });
  assert.deepEqual(await caseSize(), [656, 820]); // 가로: 가운데에 세로로 긴 벽시계
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.waitForTimeout(500);
  assert.deepEqual(await caseSize(), [820, 1180]); // 세로: 화면 전체가 시계
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.waitForTimeout(500);
  assert.deepEqual(await caseSize(), [656, 820]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('홈 화면 이름은 탁상시계, 아이콘은 고른 디자인 색(화이트·블랙)을 따라감', async () => {
  const { ctx, page, errors } = await open('2026-11-30T10:09:30+09:00', SEOUL);
  await page.waitForSelector('body[data-ready="1"]');
  assert.equal(await page.title(), '탁상시계');
  assert.equal(await page.getAttribute('meta[name="apple-mobile-web-app-title"]', 'content'), '탁상시계');
  const manifest = await (await page.request.get(new URL('manifest.webmanifest', BASE).href)).json();
  assert.equal(manifest.short_name, '탁상시계');
  const touchIcon = () => page.getAttribute('link[rel="apple-touch-icon"]', 'href');
  assert.equal(await touchIcon(), 'icons/app-white-180.png');
  // 플립 블랙을 고르면 홈 화면에 추가할 아이콘도 검은색으로
  await page.mouse.click(900, 100);
  await page.click('#btn-settings');
  await page.click('.seg[data-key="design"] button[data-v="flip-black"]');
  assert.equal(await touchIcon(), 'icons/app-black-180.png');
  await page.click('.seg[data-key="design"] button[data-v="flip-white"]');
  assert.equal(await touchIcon(), 'icons/app-white-180.png');
  const icons = ['icons/app-black-180.png', await touchIcon()].concat(manifest.icons.map((i) => i.src));
  for (const src of icons) {
    const res = await page.request.get(new URL(src, BASE).href);
    assert.equal(res.status(), 200, src);
    assert.equal(res.headers()['content-type'], 'image/png', src);
  }
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('처음 켜면 플립 화이트 (예전에 저장된 하늘시계 기본값도 한 번 플립 화이트로)', async () => {
  const fresh = { askedLocation: true, place: SEOUL.place };
  for (const seed of [fresh, Object.assign({ design: 'sky' }, fresh)]) {
    const { ctx, page, errors } = await open('2026-11-30T10:09:30+09:00', seed);
    await page.waitForSelector('body[data-ready="1"]');
    assert.equal(await page.evaluate(() => document.body.classList.contains('design-flip')), true);
    assert.equal(await page.getAttribute('#flip', 'class'), 'fc-white');
    assert.deepEqual(errors, []);
    await ctx.close();
  }
  // 하늘시계를 직접 고른 뒤(v2)에는 다시 켜도 하늘시계
  const kept = await open('2026-11-30T10:09:30+09:00', Object.assign({ v: 2, design: 'sky' }, fresh));
  await kept.page.waitForSelector('body[data-ready="1"]');
  assert.equal(await kept.page.evaluate(() => document.body.classList.contains('design-flip')), false);
  await kept.ctx.close();
  // 앱 스크립트가 늦게 받아져도 첫 화면부터 플립 화이트 (하늘시계 화면이 잠깐 보이지 않음)
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
  await routeFonts(ctx);
  const page = await ctx.newPage();
  await page.route('**/js/app.js', (r) => r.abort());
  await page.route('https://**open-meteo.com/**', (r) => r.abort());
  await page.goto(BASE);
  assert.equal(await page.evaluate(() => document.body.classList.contains('design-flip')), true);
  assert.equal(await page.getAttribute('#flip', 'class'), 'fc-white');
  assert.equal(await page.isVisible('#weather'), false);
  await ctx.close();
});

// iPhone 16 Pro(402×874pt) 홈 화면 앱의 버그를 흉내: 창 높이를 상태 막대(62)만큼 짧은 812로 알려 줌
// probeTop: 기기가 알려 주는 상태 막대 높이 (0 = 아직 못 읽은 경우)
async function openIphoneBug(settings, probeTop = 62) {
  const ctx = await browser.newContext({ viewport: { width: 402, height: 812 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
  await ctx.addInitScript(([s, top]) => {
    Object.defineProperty(navigator, 'standalone', { get: () => true });
    Object.defineProperty(screen, 'width', { get: () => 402 });
    Object.defineProperty(screen, 'height', { get: () => 874 });
    // 상태 막대 높이(safe-area-inset-top = 62)를 흉내
    const orig = window.getComputedStyle;
    window.getComputedStyle = function (el, pseudo) {
      const cs = orig.call(window, el, pseudo);
      if (!el || !el.hasAttribute || !el.hasAttribute('data-safe-probe')) return cs;
      return new Proxy(cs, { get: (t, k) => (k === 'paddingTop' ? top + 'px' : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    };
    localStorage.setItem('deskclock.settings.v1', JSON.stringify(s));
  }, [settings, probeTop]);
  await routeFonts(ctx);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date('2026-12-02T12:09:35+09:00'));
  await page.route('https://**open-meteo.com/**', (r) => r.abort());
  await page.goto(BASE);
  await page.waitForSelector('body[data-ready="1"]');
  return { ctx, page };
}

await check('아이폰: 보이는 높이 안에 시계가 다 들어가고(아래 잘림 없음) 상태 막대가 덮는 만큼 문자판을 내림', async () => {
  // 앱 화면이 812pt만 보이는 경우: 시계는 812 안에 다 들어가야 함 (그 아래는 앱이 그릴 수 없는 곳)
  for (const probeTop of [62, 0]) {
    const { ctx, page } = await openIphoneBug({ askedLocation: true, place: SEOUL.place }, probeTop);
    const r = await page.evaluate(() => {
      const h = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().height);
      const cs = getComputedStyle(document.querySelector('.fc-case'));
      return { appH: document.documentElement.style.getPropertyValue('--app-h'), body: h('body'), flip: h('#flip'), fcase: h('.fc-case'), dim: h('#dim'),
        extraTop: parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) };
    });
    assert.equal(r.appH, '812px');
    assert.deepEqual([r.body, r.flip, r.fcase, r.dim], [812, 812, 812, 812]);
    assert.equal(r.extraTop, probeTop); // 반투명 상태 막대가 덮으면 그만큼 아래에서 문자판 시작, 불투명이면 0
    await ctx.close();
  }
  const sky = await openIphoneBug(Object.assign({}, SEOUL));
  assert.equal(await sky.page.evaluate(() => Math.round(document.querySelector('#app').getBoundingClientRect().height)), 812);
  await sky.ctx.close();
});

await check('상태 막대 · 바탕색 · 앱 정보가 디자인을 따라감 (화이트는 흰 막대, 블랙·하늘시계는 검은 막대)', async () => {
  const read = (page) => page.evaluate(() => ({
    bar: document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]').content,
    theme: document.querySelector('meta[name="theme-color"]').content,
    scheme: document.querySelector('meta[name="color-scheme"]').content,
    manifest: document.querySelector('link[rel="manifest"]').getAttribute('href'),
    icon: document.querySelector('#touch-icon').getAttribute('href'),
    bg: getComputedStyle(document.documentElement).backgroundColor
  }));
  const WHITE = { bar: 'default', theme: '#fbfbfa', scheme: 'light', manifest: 'manifest.webmanifest', icon: 'icons/app-white-180.png', bg: 'rgb(240, 240, 237)' };
  const BLACK = { bar: 'black', theme: '#000000', scheme: 'dark', manifest: 'manifest-dark.webmanifest', icon: 'icons/app-black-180.png', bg: 'rgb(17, 17, 17)' };
  const SKY = { bar: 'black', theme: '#081026', scheme: 'dark', manifest: 'manifest-dark.webmanifest', icon: 'icons/app-white-180.png', bg: 'rgb(8, 16, 38)' };
  // 켤 때 (저장된 디자인) — 앱 스크립트를 막아도 머리말 스크립트가 정함
  for (const [design, want] of [[undefined, WHITE], ['flip-black', BLACK], ['sky', SKY]]) {
    const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
    await ctx.addInitScript((d) => { if (d) localStorage.setItem('deskclock.settings.v1', JSON.stringify({ v: 2, design: d, askedLocation: true })); }, design);
    const page = await ctx.newPage();
    await page.route('**/js/app.js', (r) => r.abort());
    await page.route('https://**/*', (r) => r.abort());
    await page.goto(BASE);
    const got = await read(page);
    delete got.bg; const w = Object.assign({}, want); delete w.bg; // 바탕색은 앱 스크립트까지 봐야 하므로 아래에서
    assert.deepEqual(got, w, String(design));
    await ctx.close();
  }
  // 설정에서 바꿀 때
  const { ctx, page, errors } = await open('2026-11-30T15:42:20+09:00', Object.assign({}, SEOUL, { design: 'flip-white' }));
  await page.waitForSelector('body[data-ready="1"]');
  assert.deepEqual(await read(page), WHITE);
  await page.mouse.click(600, 400);
  await page.click('#btn-settings');
  await page.click('.seg[data-key="design"] button[data-v="flip-black"]');
  assert.deepEqual(await read(page), BLACK);
  await page.click('.seg[data-key="design"] button[data-v="sky"]');
  assert.deepEqual(await read(page), SKY);
  // 어두운 앱 정보 파일과 아이콘
  const dark = await (await page.request.get(new URL('manifest-dark.webmanifest', BASE).href)).json();
  assert.equal(dark.short_name, '탁상시계');
  for (const i of dark.icons) assert.equal((await page.request.get(new URL(i.src, BASE).href)).status(), 200, i.src);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('설정 화면: 아이폰에선 항목 이름 아래 전체 폭 선택지, 아이패드에선 옆에, 흑백 색상', async () => {
  const measure = (page) => page.evaluate(() => {
    const seg = document.querySelector('.seg[data-key="design"]');
    const row = seg.parentNode, L = row.querySelector('span').getBoundingClientRect();
    const S = seg.getBoundingClientRect(), R = row.getBoundingClientRect();
    const on = getComputedStyle(seg.querySelector('button.on'));
    return { labelW: Math.round(L.width), below: S.top >= L.bottom - 1, beside: S.left >= L.right - 1, segW: Math.round(S.width), rowInner: Math.round(R.width - 28),
      onBg: on.backgroundColor, onColor: on.color, card: getComputedStyle(document.querySelector('.sheet-card')).backgroundColor,
      done: getComputedStyle(document.querySelector('.s-close')).backgroundColor };
  });
  const phone = await openIphoneBug({ askedLocation: true, place: SEOUL.place });
  await phone.page.mouse.click(200, 500);
  await phone.page.click('#btn-settings');
  const p = await measure(phone.page);
  assert.ok(p.labelW > 250, 'label ' + p.labelW); // 글자가 한 글자씩 세로로 쌓이지 않음
  assert.equal(p.below, true);
  assert.equal(p.segW, p.rowInner);
  assert.deepEqual([p.onBg, p.onColor, p.card, p.done], ['rgb(255, 255, 255)', 'rgb(0, 0, 0)', 'rgb(15, 15, 15)', 'rgb(255, 255, 255)']);
  await phone.ctx.close();
  const { ctx, page } = await open('2026-11-30T15:42:20+09:00', SEOUL);
  await page.waitForSelector('body[data-ready="1"]');
  await page.mouse.click(900, 100);
  await page.click('#btn-settings');
  const w = await measure(page);
  assert.equal(w.beside, true);
  assert.ok(w.labelW > 150, 'label ' + w.labelW);
  await ctx.close();
});

await check('시계 숫자: 로마 숫자를 고르면 플립·하늘시계 시계판 모두 I~XII, 저장됨', async () => {
  const ARABIC = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
  const ROMAN = ['I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];
  const { ctx, page, errors } = await open('2026-11-30T10:09:30+09:00', Object.assign({}, SEOUL, { design: 'flip-white' }));
  await page.waitForSelector('body[data-ready="1"]');
  const nums = (sel) => page.evaluate((s) => [...document.querySelectorAll(s)].map((t) => t.textContent), sel);
  assert.deepEqual(await nums('#fc-clock .face text.cn-face'), ARABIC);
  await page.mouse.click(600, 400);
  await page.click('#btn-settings');
  await page.click('.seg[data-key="numeralStyle"] button[data-v="roman"]');
  assert.deepEqual(await nums('#fc-clock .face text.cn-face'), ROMAN);
  // 숫자가 시 막대(반지름 452)에 닿지 않음
  const far = await page.evaluate(() => {
    const svg = document.querySelector('#fc-clock .face'), m = svg.getScreenCTM().inverse();
    let max = 0;
    for (const t of svg.querySelectorAll('text.cn-face, .cn-side text')) { // 앞면과 옆면(두께)까지
      const b = t.getBoundingClientRect();
      for (const [x, y] of [[b.left, b.top], [b.right, b.top], [b.left, b.bottom], [b.right, b.bottom]]) {
        const p = new DOMPoint(x, y).matrixTransform(m);
        max = Math.max(max, Math.hypot(p.x - 500, p.y - 500));
      }
    }
    return Math.round(max);
  });
  assert.ok(far < 470, 'numeral box reaches ' + far);
  await page.click('.seg[data-key="design"] button[data-v="sky"]');
  assert.deepEqual(await nums('#clock .face text.num'), ROMAN); // 3D 지구 시계판
  await page.click('.seg[data-key="dial"] button[data-v="glass"]');
  assert.deepEqual(await nums('#clock .face text.num'), ROMAN); // 유리 시계판
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('deskclock.settings.v1')).numeralStyle), 'roman');
  await page.click('.seg[data-key="numeralStyle"] button[data-v="arabic"]');
  assert.deepEqual(await nums('#clock .face text.num'), ARABIC);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('전체 화면: 화면을 탭하면 전체 화면(상단 바 숨김), 설정에서 끄면 해제', async () => {
  const { ctx, page, errors } = await open('2026-11-30T10:09:30+09:00', Object.assign({}, SEOUL, { design: 'flip-white', fullscreen: true }));
  await page.waitForSelector('body[data-ready="1"]');
  assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);
  await page.mouse.click(600, 400);
  await page.waitForFunction(() => !!document.fullscreenElement, null, { timeout: 3000 });
  await page.click('#btn-settings');
  await page.click('.seg[data-key="fullscreen"] button[data-v="false"]');
  await page.waitForFunction(() => !document.fullscreenElement, null, { timeout: 3000 });
  // 끈 뒤에는 탭해도 전체 화면이 되지 않음
  await page.click('.s-close');
  await page.mouse.click(600, 400);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => !!document.fullscreenElement), false);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check('화면 켜짐 유지(영상 방식): 영상은 한 번 받아 메모리에서 재생, 30분마다 새 영상으로 교체', async () => {
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
  await ctx.addInitScript((s) => {
    delete Navigator.prototype.wakeLock; // 정식 화면 켜짐 유지가 없는 기기
    localStorage.setItem('deskclock.settings.v1', JSON.stringify(s));
  }, Object.assign({}, SEOUL, { design: 'flip-white', fullscreen: false }));
  await routeFonts(ctx);
  const page = await ctx.newPage();
  let videoFetches = 0;
  page.on('request', (r) => { if (r.url().includes('keepawake.mp4')) videoFetches++; });
  await page.route('https://**open-meteo.com/**', (r) => r.abort());
  await page.clock.install({ time: new Date('2026-12-02T20:00:00+09:00') });
  await page.goto(BASE);
  await page.waitForSelector('body[data-ready="1"]');
  await page.mouse.click(400, 700);
  await page.waitForFunction(() => document.querySelectorAll('video').length === 1, null, { timeout: 5000 });
  const first = await page.evaluate(() => { const v = document.querySelector('video'); v.dataset.mark = 'first'; return v.src; });
  assert.match(first, /^blob:/);
  await page.clock.runFor(31 * 60000);
  await page.waitForFunction(() => document.querySelectorAll('video').length === 1 && !document.querySelector('video').dataset.mark, null, { timeout: 5000 });
  assert.equal(await page.evaluate(() => document.querySelectorAll('video').length), 1); // 예전 영상은 지워짐
  assert.equal(videoFetches, 1); // 영상 파일은 처음 한 번만 받음
  await ctx.close();
});

await check('아이패드: 상태 막대가 투명(black-translucent), 디자인을 바꿔도 그대로', async () => {
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1180 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
  await ctx.addInitScript((s) => {
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
    localStorage.setItem('deskclock.settings.v1', JSON.stringify(s));
  }, Object.assign({}, SEOUL, { design: 'flip-white' }));
  await routeFonts(ctx);
  const page = await ctx.newPage();
  await page.route('https://**open-meteo.com/**', (r) => r.abort());
  await page.goto(BASE);
  await page.waitForSelector('body[data-ready="1"]');
  const bar = () => page.getAttribute('meta[name="apple-mobile-web-app-status-bar-style"]', 'content');
  assert.equal(await bar(), 'black-translucent');
  await page.mouse.click(400, 700);
  await page.click('#btn-settings');
  for (const d of ['flip-black', 'sky', 'flip-white']) {
    await page.click('.seg[data-key="design"] button[data-v="' + d + '"]');
    assert.equal(await bar(), 'black-translucent', d);
  }
  await ctx.close();
});

// 아이패드 홈 화면 앱 + 투명 상태 막대: 앱 화면이 20pt 짧게(1160) 그려지고 맨 아래 20pt 띠가 남는 경우를 흉내
async function openIpadGap(at, settings) {
  const ctx = await browser.newContext({ viewport: { width: 820, height: 1160 }, timezoneId: 'Asia/Seoul', locale: 'ko-KR' });
  await ctx.addInitScript((s) => {
    Object.defineProperty(navigator, 'standalone', { get: () => true });
    Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
    Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 });
    Object.defineProperty(screen, 'width', { get: () => 820 });
    Object.defineProperty(screen, 'height', { get: () => 1180 });
    const orig = window.getComputedStyle;
    window.getComputedStyle = function (el, pseudo) {
      const cs = orig.call(window, el, pseudo);
      if (!el || !el.hasAttribute || !el.hasAttribute('data-safe-probe')) return cs;
      return new Proxy(cs, { get: (t, k) => (k === 'paddingTop' ? '20px' : typeof t[k] === 'function' ? t[k].bind(t) : t[k]) });
    };
    localStorage.setItem('deskclock.settings.v1', JSON.stringify(s));
  }, settings);
  await routeFonts(ctx);
  const page = await ctx.newPage();
  await page.clock.setFixedTime(new Date(at));
  await page.route('https://**open-meteo.com/**', (r) => r.abort());
  await page.goto(BASE);
  await page.waitForSelector('body[data-ready="1"]');
  return { ctx, page };
}

await check('아이패드 맨 아래 띠: 시계 아래쪽과 같은 색, 밤에 화면을 어둡게 하면 띠도 같이 어둡게', async () => {
  const read = (page) => page.evaluate(() => ({
    gap: document.body.classList.contains('bottom-gap'),
    portrait: document.querySelector('#flip').classList.contains('fc-portrait'),
    theme: document.querySelector('meta[name="theme-color"]').content,
    bg: getComputedStyle(document.documentElement).backgroundColor
  }));
  const day = await openIpadGap('2026-12-03T13:00:00+09:00', Object.assign({}, SEOUL, { design: 'flip-white', dim: 'mild' }));
  let r = await read(day.page);
  assert.deepEqual(r, { gap: true, portrait: true, theme: 'rgb(235, 235, 232)', bg: 'rgb(235, 235, 232)' });
  await day.ctx.close();
  const night = await openIpadGap('2026-12-03T23:00:00+09:00', Object.assign({}, SEOUL, { design: 'flip-white', dim: 'mild' }));
  r = await read(night.page);
  assert.equal(r.theme, 'rgb(183, 183, 181)'); // 22% 어둡게
  assert.equal(r.bg, r.theme);
  await night.ctx.close();
  const black = await openIpadGap('2026-12-03T13:00:00+09:00', Object.assign({}, SEOUL, { design: 'flip-black' }));
  assert.equal((await read(black.page)).theme, 'rgb(18, 18, 18)');
  await black.ctx.close();
  // 아이폰(불투명 상태 막대, 상태 막대가 화면을 덮지 않음)은 띠가 없으므로 그대로
  const phone = await openIphoneBug(Object.assign({}, SEOUL, { design: 'flip-white' }), 0);
  assert.equal(await phone.page.evaluate(() => document.body.classList.contains('bottom-gap')), false);
  await phone.ctx.close();
});

await browser.close();
server.close();
for (const [mark, name] of results) console.log(mark, name);
process.exitCode = results.some((r) => r[0] === '✘') ? 1 : 0;
