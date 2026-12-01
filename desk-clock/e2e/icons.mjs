// 홈 화면 아이콘: 플립 달력 벽시계를 아이콘 칸에 꽉 차게 단순화해서 그립니다 (화이트 · 블랙).
//   node e2e/icons.mjs              → public/icons/ 에 PNG 저장
//   node e2e/icons.mjs <폴더> preview → 1024px 미리보기만 저장
// 아이콘 칸 전체가 시계 케이스이고, 그 안에 검은 테두리 · 플립 카드 3장 · 큰 숫자 시계판을 넣습니다.
// 작은 크기에서도 또렷하도록 분 눈금 · 문구 · 그림자는 빼고 선과 바늘을 굵게 했어요.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = process.argv[2] || path.join(HERE, '..', 'public', 'icons');
const PREVIEW = process.argv[3] === 'preview';

const FONT = "FreeSans, 'Helvetica Neue', Helvetica, Arial, sans-serif";
const f1 = (n) => Math.round(n * 10) / 10;

const THEMES = {
  white: {
    case: ['#ffffff', '#e7e7e4'], frame: '#161616', face: '#fdfdfc', ink: '#141414', sec: '#d3291d', cap: '#5a0f0a',
    cardTop: ['#4a4a4a', '#2f2f2f'], cardBot: '#262626', cardInk: '#f5f5f5', seam: '#d2d2d2'
  },
  black: {
    case: ['#2a2a2a', '#111111'], frame: '#e9e9e9', face: '#060606', ink: '#f2f2f2', sec: '#e2352a', cap: '#ffd9d4',
    cardTop: ['#ffffff', '#e9e9e9'], cardBot: '#dcdcdc', cardInk: '#121212', seam: '#3c3c3c'
  }
};

// 시계판 (1000×1000 좌표, 가운데 500,500)
function dial(t) {
  let s = '';
  for (let h = 0; h < 12; h++) {
    const a = (h * 30 * Math.PI) / 180;
    const sin = Math.sin(a), cos = -Math.cos(a);
    s += `<line x1="${f1(500 + sin * 446)}" y1="${f1(500 + cos * 446)}" x2="${f1(500 + sin * 496)}" y2="${f1(500 + cos * 496)}" stroke="${t.ink}" stroke-width="30"/>`;
  }
  for (let h = 1; h <= 12; h++) {
    const a = (h * 30 * Math.PI) / 180;
    s += `<text x="${f1(500 + Math.sin(a) * 322)}" y="${f1(500 - Math.cos(a) * 322 + 50)}" font-size="142" font-weight="700" text-anchor="middle" fill="${t.ink}">${h}</text>`;
  }
  // 10시 9분 37초
  const rot = (a) => `rotate(${f1(a)} 500 500)`;
  s += `<path d="M476 562 L524 562 L512 246 L500 216 L488 246 Z" transform="${rot((10 + 9 / 60 + 37 / 3600) * 30)}" fill="${t.ink}"/>`;
  s += `<path d="M481 572 L519 572 L508 112 L500 82 L492 112 Z" transform="${rot((9 + 37 / 60) * 6)}" fill="${t.ink}"/>`;
  s += `<circle cx="500" cy="500" r="42" fill="${t.ink}"/>`;
  s += `<g transform="${rot(37 * 6)}" fill="${t.sec}"><rect x="492" y="86" width="16" height="490"/><rect x="488" y="560" width="24" height="80"/></g>`;
  s += `<circle cx="500" cy="500" r="24" fill="${t.sec}"/><circle cx="500" cy="500" r="8" fill="${t.cap}"/>`;
  return s;
}

function card(t, x, y, w, h, text, squeeze) {
  const r = 16, mid = y + h / 2, fs = h * 0.64;
  const len = squeeze ? ` textLength="${f1(w * 0.82)}" lengthAdjust="spacingAndGlyphs"` : '';
  let s = `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${t.cardBot}"/>`;
  s += `<path d="M${x} ${mid} V${y + r} Q${x} ${y} ${x + r} ${y} H${x + w - r} Q${x + w} ${y} ${x + w} ${y + r} V${mid} Z" fill="url(#cardTop)"/>`;
  s += `<text x="${f1(x + w / 2)}" y="${f1(mid + fs * 0.36)}" font-size="${f1(fs)}" font-weight="700" text-anchor="middle" fill="${t.cardInk}"${len}>${text}</text>`;
  s += `<rect x="${x}" y="${f1(mid - 3)}" width="${w}" height="6" fill="${t.seam}"/>`;
  return s;
}

// scale: 안쪽 그림 크기 (maskable 아이콘은 가운데 안전 영역에 들어오게 줄임)
function icon(theme, scale = 1) {
  const t = THEMES[theme];
  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" font-family="${FONT}">`;
  s += `<defs>
    <linearGradient id="case" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.case[0]}"/><stop offset="1" stop-color="${t.case[1]}"/></linearGradient>
    <linearGradient id="cardTop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${t.cardTop[0]}"/><stop offset="1" stop-color="${t.cardTop[1]}"/></linearGradient>
  </defs>`;
  // 아이콘 칸 전체 = 시계 케이스
  s += '<rect width="1024" height="1024" fill="url(#case)"/>';
  s += `<g transform="translate(${f1(512 - 512 * scale)} ${f1(512 - 512 * scale)}) scale(${scale})">`;
  // 검은 테두리 + 문자판
  s += `<rect x="79" y="79" width="866" height="866" rx="126" fill="${t.face}" stroke="${t.frame}" stroke-width="30"/>`;
  // 플립 카드 3장
  const w = 212, h = 166, gap = 32, x0 = 512 - (3 * w + 2 * gap) / 2, y0 = 146;
  s += card(t, x0, y0, w, h, 'MON', true);
  s += card(t, x0 + w + gap, y0, w, h, '30', false);
  s += card(t, x0 + 2 * (w + gap), y0, w, h, 'NOV', true);
  // 시계판
  const ds = 586, cx = 512, cy = 622, k = ds / 1000;
  s += `<g transform="translate(${f1(cx - 500 * k)} ${f1(cy - 500 * k)}) scale(${k})">${dial(t)}</g>`;
  s += '</g></svg>';
  return s;
}

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
async function render(svg, size, file) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<!doctype html><html><body style="margin:0;background:#000">${svg.replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: file, clip: { x: 0, y: 0, width: size, height: size } });
}

fs.mkdirSync(OUT, { recursive: true });
if (PREVIEW) {
  await render(icon('white'), 1024, path.join(OUT, 'app-white-preview.png'));
  await render(icon('black'), 1024, path.join(OUT, 'app-black-preview.png'));
} else {
  for (const size of [180, 192, 512]) await render(icon('white'), size, path.join(OUT, `app-white-${size}.png`));
  await render(icon('white', 0.84), 512, path.join(OUT, 'app-white-maskable-512.png'));
  await render(icon('black'), 180, path.join(OUT, 'app-black-180.png'));
}
await browser.close();
console.log('icons written to', OUT);
