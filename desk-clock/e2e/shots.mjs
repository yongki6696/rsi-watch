// 아이패드 화면 크기로 렌더링해 스크린샷을 찍고 콘솔 오류를 확인합니다.
// 날씨 API는 실제 Open-Meteo 응답과 같은 형식의 예시 데이터로 대체합니다.
//   node e2e/shots.mjs [출력폴더] [시나리오이름...]
import { createRequire } from 'node:module';
import { routeFonts } from './fonts.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// 전역 설치된 Playwright도 찾을 수 있게 CommonJS 방식으로 불러옴
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const OUT = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const ONLY = process.argv.slice(3);
fs.mkdirSync(OUT, { recursive: true });

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.svg': 'image/svg+xml' };

function serve() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://x');
      let p = path.join(ROOT, decodeURIComponent(u.pathname));
      if (!p.startsWith(ROOT)) { res.writeHead(403).end(); return; }
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html');
      if (!fs.existsSync(p)) { res.writeHead(404).end('not found'); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream' });
      fs.createReadStream(p).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

const pad = (n) => String(n).padStart(2, '0');
function kst(date) {
  const d = new Date(date.getTime() + 9 * 3600000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), h: d.getUTCHours(), mi: d.getUTCMinutes() };
}
const dayStr = (t) => `${t.y}-${pad(t.m)}-${pad(t.d)}`;

// 실제 응답 형식을 흉내 낸 예시 예보
function mockForecast(now, w) {
  const t = kst(now);
  const start = Date.UTC(t.y, t.m - 1, t.d - 1) - 9 * 3600000; // 어제 0시(KST)
  const hourly = { time: [], temperature_2m: [], precipitation_probability: [], weather_code: [], is_day: [] };
  for (let i = 0; i < 96; i++) {
    const at = new Date(start + i * 3600000);
    const k = kst(at);
    const day = Math.floor(i / 24);
    const base = (w.min + w.max) / 2 + (day === 0 ? -1.5 : day === 2 ? 1 : 0);
    const amp = (w.max - w.min) / 2;
    hourly.time.push(`${dayStr(k)}T${pad(k.h)}:00`);
    hourly.temperature_2m.push(+(base + amp * Math.cos(((k.h - 15) / 24) * 2 * Math.PI)).toFixed(1));
    const rainSoon = w.rainAt !== undefined && i - (24 + t.h) >= w.rainAt && i - (24 + t.h) < w.rainAt + 4;
    hourly.precipitation_probability.push(rainSoon ? 70 : w.code >= 61 ? 90 : [0, 5, 10, 10, 20][i % 5]);
    hourly.weather_code.push(rainSoon ? 61 : w.code >= 61 ? w.code : [0, 1, 2, 2, 1, 3][i % 6]);
    hourly.is_day.push(k.h * 60 >= 7 * 60 + 26 && k.h * 60 < 17 * 60 + 14 ? 1 : 0);
  }
  const daily = { time: [], weather_code: [], temperature_2m_max: [], temperature_2m_min: [], sunrise: [], sunset: [],
    precipitation_probability_max: [], uv_index_max: [] };
  for (let d = 0; d < 4; d++) {
    const k = kst(new Date(start + d * 86400000 + 12 * 3600000));
    daily.time.push(dayStr(k));
    daily.weather_code.push(d === 2 ? 61 : w.code);
    daily.temperature_2m_max.push(w.max + (d === 0 ? -1.5 : d === 2 ? 1 : 0));
    daily.temperature_2m_min.push(w.min + (d === 0 ? -1.5 : d === 2 ? 1 : 0));
    daily.sunrise.push(`${dayStr(k)}T07:26`);
    daily.sunset.push(`${dayStr(k)}T17:14`);
    daily.precipitation_probability_max.push(d === 2 ? 70 : 20);
    daily.uv_index_max.push(2.4);
  }
  return {
    latitude: 37.55, longitude: 127, timezone: 'Asia/Seoul', utc_offset_seconds: 32400,
    current: {
      time: `${dayStr(t)}T${pad(t.h)}:${pad(Math.floor(t.mi / 15) * 15)}`, interval: 900,
      temperature_2m: w.temp, relative_humidity_2m: w.code >= 61 ? 88 : 42, apparent_temperature: w.temp - 3.2,
      is_day: t.h * 60 + t.mi >= 7 * 60 + 26 && t.h * 60 + t.mi < 17 * 60 + 14 ? 1 : 0, precipitation: w.code >= 61 ? 1.2 : 0, weather_code: w.code,
      cloud_cover: w.cloud, wind_speed_10m: 2.8, wind_direction_10m: 315
    },
    hourly, daily
  };
}

const SCENARIOS = [
  { name: 'landscape-afternoon', vp: [1180, 820], at: '2026-11-30T15:42:20+09:00', w: { temp: 6.4, min: -2, max: 8, code: 1, cloud: 20, rainAt: 30 } },
  { name: 'landscape-sunrise', vp: [1180, 820], at: '2026-11-30T07:24:00+09:00', w: { temp: -1.6, min: -2, max: 8, code: 0, cloud: 5 }, s: { dial: 'glass' } },
  { name: 'landscape-sunset', vp: [1180, 820], at: '2026-11-30T17:19:00+09:00', w: { temp: 4.1, min: -2, max: 8, code: 1, cloud: 15 } },
  { name: 'landscape-night', vp: [1180, 820], at: '2026-11-30T22:08:00+09:00', w: { temp: 0.8, min: -2, max: 8, code: 0, cloud: 0 } },
  { name: 'portrait-morning', vp: [820, 1180], at: '2026-11-30T10:10:30+09:00', w: { temp: 3.2, min: -2, max: 8, code: 2, cloud: 45 } },
  { name: 'ipad-old-noon', vp: [1024, 768], at: '2026-11-30T12:24:00+09:00', w: { temp: 6.9, min: -2, max: 8, code: 1, cloud: 10 }, s: { dial: 'glass', numerals: 'bars' } },
  { name: 'rainy-glass', vp: [1180, 820], at: '2026-11-30T14:05:00+09:00', w: { temp: 5.2, min: 2, max: 7, code: 63, cloud: 100 }, s: { dial: 'glass' } },
  { name: 'snowy-evening', vp: [1180, 820], at: '2026-11-30T19:03:00+09:00', w: { temp: -1.2, min: -4, max: 1, code: 73, cloud: 100 } },
  { name: 'space-night', vp: [1366, 1024], at: '2026-11-30T23:30:00+09:00', w: { temp: -0.5, min: -2, max: 8, code: 0, cloud: 0 }, s: { background: 'space' } },
  { name: 'flip-white-portrait', vp: [820, 1180], at: '2026-11-30T10:09:30+09:00', w: { temp: 3, min: -2, max: 8, code: 1, cloud: 10 }, s: { design: 'flip-white', seconds: 'tick' } },
  { name: 'flip-black-portrait', vp: [820, 1180], at: '2026-11-30T21:41:00+09:00', w: { temp: 1, min: -2, max: 8, code: 0, cloud: 0 }, s: { design: 'flip-black', dim: 'off' } },
  { name: 'flip-white-ipad', vp: [768, 1024], at: '2026-11-30T15:42:20+09:00', w: { temp: 6, min: -2, max: 8, code: 1, cloud: 20 }, s: { design: 'flip-white', flipLang: 'ko' } },
  { name: 'flip-white-roman', vp: [820, 1180], at: '2026-11-30T10:09:30+09:00', w: { temp: 3, min: -2, max: 8, code: 1, cloud: 10 }, s: { design: 'flip-white', numeralStyle: 'roman' } },
  { name: 'roman-globe', vp: [1180, 820], at: '2026-11-30T15:42:20+09:00', w: { temp: 6.4, min: -2, max: 8, code: 1, cloud: 20 }, s: { numeralStyle: 'roman' } },
  { name: 'roman-glass', vp: [1180, 820], at: '2026-11-30T10:10:30+09:00', w: { temp: 3.2, min: -2, max: 8, code: 2, cloud: 45 }, s: { numeralStyle: 'roman', dial: 'glass' } },
  { name: 'flip-white-landscape', vp: [1180, 820], at: '2026-11-30T15:42:20+09:00', w: { temp: 6, min: -2, max: 8, code: 1, cloud: 20 }, s: { design: 'flip-white' } },
  { name: 'settings', vp: [1180, 820], at: '2026-11-30T15:42:20+09:00', w: { temp: 6.4, min: -2, max: 8, code: 1, cloud: 20 }, open: true }
];

const server = await serve();
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failures = 0;

for (const sc of SCENARIOS) {
  if (ONLY.length && !ONLY.includes(sc.name)) continue;
  const ctx = await browser.newContext({
    viewport: { width: sc.vp[0], height: sc.vp[1] }, deviceScaleFactor: +(process.env.SCALE || 2), timezoneId: 'Asia/Seoul', locale: 'ko-KR'
  });
  const settings = Object.assign({ v: 2, design: 'sky', askedLocation: true, place: { name: '서울', lat: 37.5665, lon: 126.978, source: 'city' } }, sc.s || {});
  await ctx.addInitScript((s) => { localStorage.setItem('deskclock.settings.v1', JSON.stringify(s)); }, settings);
  await routeFonts(ctx);
  const page = await ctx.newPage();
  const now = new Date(sc.at);
  await page.clock.setFixedTime(now);
  const errors = [];
  page.on('console', (m) => {
    // 헤드리스 소프트웨어 GPU(SwiftShader)가 스크린샷 때 내는 성능 경고는 무시
    if ((m.type() === 'error' || m.type() === 'warning') && !/GL Driver Message|GPU stall/.test(m.text())) errors.push(`${m.type()}: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => errors.push(`requestfailed: ${r.url()}`));
  await page.route('https://api.open-meteo.com/**', (r) => r.fulfill({ json: mockForecast(now, sc.w) }));
  await page.route('https://air-quality-api.open-meteo.com/**', (r) => r.fulfill({ json: { current: { time: 'x', pm10: 34, pm2_5: 14 } } }));
  await page.route('https://geocoding-api.open-meteo.com/**', (r) => r.fulfill({ json: { results: [] } }));
  await page.goto(base + 'index.html');
  await page.waitForSelector('body[data-weather="ok"]', { timeout: 15000 });
  await page.waitForTimeout(2500);
  if (sc.open) {
    await page.mouse.click(sc.vp[0] * 0.75, sc.vp[1] * 0.12);
    await page.click('#btn-settings');
    await page.waitForTimeout(400);
  }
  const file = path.join(OUT, `${sc.name}.png`);
  await page.screenshot({ path: file });
  const summary = await page.evaluate(() => ({
    clock: getComputedStyle(document.documentElement).getPropertyValue('--clock'),
    wfs: document.querySelector('#weather').style.fontSize,
    cfs: document.querySelector('#calendar').style.fontSize,
    weatherClass: document.querySelector('#weather').className,
    calClass: document.querySelector('#calendar').className,
    overflowW: document.querySelector('#weather').scrollHeight - document.querySelector('#weather').clientHeight,
    overflowC: document.querySelector('#calendar').scrollHeight - document.querySelector('#calendar').clientHeight
  }));
  console.log(sc.name, JSON.stringify(summary));
  if (errors.length) { failures++; console.log('  ⚠', errors.join('\n  ⚠ ')); }
  await ctx.close();
}

await browser.close();
server.close();
process.exitCode = failures ? 1 : 0;
