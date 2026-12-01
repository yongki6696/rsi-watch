// 홈 화면 아이콘: 플립 달력 벽시계(화이트)를 작게 줄인 미니어처를 그려 PNG로 저장합니다.
//   node e2e/icons.mjs            → public/icons/ 에 180·192·512·maskable 512 저장
//   node e2e/icons.mjs <폴더> preview → 1024px 미리보기만 저장
// 아이콘 크기에서도 보이도록 테두리·바늘·눈금은 실제 화면보다 조금 굵게 그립니다.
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

// 시계판(1000×1000 좌표, 가운데 500,500) — 앱의 클래식 시계판과 같은 배치
function dial() {
  let s = '';
  for (let i = 0; i < 60; i++) {
    const a = (i * 6 * Math.PI) / 180;
    const sin = Math.sin(a), cos = -Math.cos(a);
    if (i % 5 === 0) {
      s += `<line x1="${f1(500 + sin * 450)}" y1="${f1(500 + cos * 450)}" x2="${f1(500 + sin * 484)}" y2="${f1(500 + cos * 484)}" stroke="#141414" stroke-width="20"/>`;
    } else {
      s += `<circle cx="${f1(500 + sin * 467)}" cy="${f1(500 + cos * 467)}" r="8" fill="#141414"/>`;
    }
  }
  for (let h = 1; h <= 12; h++) {
    const a = (h * 30 * Math.PI) / 180;
    s += `<text x="${f1(500 + Math.sin(a) * 372)}" y="${f1(500 - Math.cos(a) * 372 + 46)}" font-size="132" font-weight="700" text-anchor="middle" fill="#141414">${h}</text>`;
  }
  s += `<text x="500" y="262" font-size="40" font-weight="700" letter-spacing="7" text-anchor="middle" fill="#141414">QUARTZ</text>`;
  return s;
}

// 10시 9분 37초 — 시계 광고에서 흔히 쓰는, 숫자를 가리지 않는 자세
function hands() {
  const hourA = (10 + 9 / 60 + 37 / 3600) * 30;
  const minA = (9 + 37 / 60) * 6;
  const secA = 37 * 6;
  const hour = 'M482 566 L518 566 L509 232 L500 206 L491 232 Z';
  const minute = 'M486 576 L514 576 L506 100 L500 76 L494 100 Z';
  const rot = (a) => `rotate(${f1(a)} 500 500)`;
  let s = '<g filter="url(#handShadow)" opacity="0.22" transform="translate(8 14)">';
  s += `<path d="${hour}" transform="${rot(hourA)}"/><path d="${minute}" transform="${rot(minA)}"/><circle cx="500" cy="500" r="34"/>`;
  s += `<g transform="${rot(secA)}"><rect x="493" y="70" width="14" height="500"/><rect x="490" y="560" width="20" height="70"/></g></g>`;
  s += `<path d="${hour}" transform="${rot(hourA)}" fill="#111"/>`;
  s += `<path d="${minute}" transform="${rot(minA)}" fill="#111"/>`;
  s += '<circle cx="500" cy="500" r="34" fill="#111"/>';
  s += `<g transform="${rot(secA)}" fill="#d3291d"><rect x="493" y="70" width="14" height="500"/><rect x="490" y="560" width="20" height="70"/></g>`;
  s += '<circle cx="500" cy="500" r="18" fill="#d3291d"/><circle cx="500" cy="500" r="6" fill="#5a0f0a"/>';
  return s;
}

// 플립 카드 한 장 (x, y, 너비, 높이, 글자, 글자 폭을 맞출지)
function card(x, y, w, h, text, squeeze, u) {
  const r = 0.8 * u;
  const mid = y + h / 2;
  const fs = 15.4 * u;
  const len = squeeze ? ` textLength="${f1(w * 0.84)}" lengthAdjust="spacingAndGlyphs"` : '';
  let s = `<g filter="url(#cardShadow)"><rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}" rx="${f1(r)}" fill="#262626"/></g>`;
  s += `<path d="M${f1(x)} ${f1(mid)} V${f1(y + r)} Q${f1(x)} ${f1(y)} ${f1(x + r)} ${f1(y)} H${f1(x + w - r)} Q${f1(x + w)} ${f1(y)} ${f1(x + w)} ${f1(y + r)} V${f1(mid)} Z" fill="url(#cardTop)"/>`;
  s += `<text x="${f1(x + w / 2)}" y="${f1(mid + fs * 0.36)}" font-size="${f1(squeeze ? fs * 0.92 : fs)}" font-weight="700" text-anchor="middle" fill="#f5f5f5"${len}>${text}</text>`;
  s += `<rect x="${f1(x)}" y="${f1(mid - 0.35 * u)}" width="${f1(w)}" height="${f1(0.7 * u)}" fill="#cfcfcf" opacity="0.9"/>`;
  return s;
}

// 아이콘 전체. scale: 시계 크기(maskable은 안전 영역 안에 들어오게 줄임)
function icon({ scale = 1 } = {}) {
  const CW = 640 * scale, CH = 830 * scale;
  const X = (1024 - CW) / 2, Y = (1024 - CH) / 2 - 10 * scale;
  const R = 46 * scale; // 케이스 모서리
  const B = 0.065 * 640 * scale; // 케이스 테두리 폭
  const L = 12 * scale; // 검은 안쪽 테두리
  const fx = X + B + L, fy = Y + B + L, fw = CW - 2 * (B + L), fh = CH - 2 * (B + L);
  const u = fw / 100;
  const fhU = fh / u;
  const extra = Math.max(0, fhU - 130);
  const calTop = 5.8 + extra * 0.25;
  const ds = Math.min(95.7, fhU - 33 - extra * 0.25) * u;
  const cy = fy + (calTop + 19.6 + (fhU - calTop - 19.6) / 2 + 1.5) * u;
  const cx = fx + 50 * u;
  const rx = 3.2 * u;

  let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" font-family="${FONT}">`;
  s += `<defs>
    <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#efece6"/><stop offset="1" stop-color="#cbc5bb"/></linearGradient>
    <radialGradient id="light" cx="0.5" cy="0.32" r="0.62"><stop offset="0" stop-color="#ffffff" stop-opacity="0.55"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient>
    <linearGradient id="case" x1="0.33" y1="0.03" x2="0.67" y2="0.97"><stop offset="0" stop-color="#fdfdfc"/><stop offset="0.55" stop-color="#fbfbfa"/><stop offset="1" stop-color="#e4e4e0"/></linearGradient>
    <linearGradient id="bevel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="0.9"/><stop offset="0.05" stop-color="#fff" stop-opacity="0"/><stop offset="0.93" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.13"/></linearGradient>
    <linearGradient id="cardTop" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#474747"/><stop offset="1" stop-color="#2e2e2e"/></linearGradient>
    <filter id="caseShadow" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="${f1(20 * scale)}"/></filter>
    <filter id="cardShadow" x="-20%" y="-20%" width="140%" height="160%"><feDropShadow dx="0" dy="${f1(0.45 * u)}" stdDeviation="${f1(0.6 * u)}" flood-color="#000" flood-opacity="0.35"/></filter>
    <filter id="handShadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter>
  </defs>`;
  s += '<rect width="1024" height="1024" fill="url(#wall)"/><rect width="1024" height="1024" fill="url(#light)"/>';
  // 벽에 드리운 그림자
  s += `<rect x="${f1(X + 10 * scale)}" y="${f1(Y + 34 * scale)}" width="${f1(CW - 20 * scale)}" height="${f1(CH - 10 * scale)}" rx="${f1(R)}" fill="#000" opacity="0.32" filter="url(#caseShadow)"/>`;
  // 케이스
  s += `<rect x="${f1(X)}" y="${f1(Y)}" width="${f1(CW)}" height="${f1(CH)}" rx="${f1(R)}" fill="url(#case)"/>`;
  s += `<rect x="${f1(X)}" y="${f1(Y)}" width="${f1(CW)}" height="${f1(CH)}" rx="${f1(R)}" fill="url(#bevel)"/>`;
  s += `<rect x="${f1(X + 1)}" y="${f1(Y + 1)}" width="${f1(CW - 2)}" height="${f1(CH - 2)}" rx="${f1(R - 1)}" fill="none" stroke="#000" stroke-opacity="0.1" stroke-width="2"/>`;
  // 검은 안쪽 테두리 + 흰 문자판
  s += `<rect x="${f1(fx - L)}" y="${f1(fy - L)}" width="${f1(fw + 2 * L)}" height="${f1(fh + 2 * L)}" rx="${f1(rx + L)}" fill="#1c1c1c"/>`;
  s += `<rect x="${f1(fx)}" y="${f1(fy)}" width="${f1(fw)}" height="${f1(fh)}" rx="${f1(rx)}" fill="#fdfdfc"/>`;
  // 플립 카드 (요일 · 날짜 · 월)와 오른쪽 작은 손잡이
  const cw = 22.9 * u, ch = 19.6 * u, step = (22.9 + 6.7) * u;
  const left = fx + 8.95 * u, top = fy + calTop * u;
  s += card(left, top, cw, ch, 'MON', true, u);
  s += card(left + step, top, cw, ch, '30', false, u);
  s += card(left + 2 * step, top, cw, ch, 'NOV', true, u);
  s += `<rect x="${f1(fx + 95.2 * u)}" y="${f1(top + (15.9 - 5.8) * u)}" width="${f1(1.5 * u)}" height="${f1(3.9 * u)}" fill="#262626"/>`;
  // 시계판
  const k = ds / 1000;
  s += `<g transform="translate(${f1(cx - 500 * k)} ${f1(cy - 500 * k)}) scale(${k.toFixed(4)})">${dial()}${hands()}</g>`;
  s += '</svg>';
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
  await render(icon(), 1024, path.join(OUT, 'icon-preview.png'));
  await render(icon({ scale: 0.8 }), 1024, path.join(OUT, 'icon-preview-maskable.png'));
} else {
  const svg = icon();
  for (const size of [180, 192, 512]) await render(svg, size, path.join(OUT, `flip-${size}.png`));
  await render(icon({ scale: 0.8 }), 512, path.join(OUT, 'flip-maskable-512.png'));
}
await browser.close();
console.log('icons written to', OUT);
