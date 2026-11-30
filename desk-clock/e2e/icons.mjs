// 앱 아이콘 PNG 생성 (개발용): node e2e/icons.mjs
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'icons');

function svg(pad) {
  // pad: 마스크 가능 아이콘용 안쪽 여백 비율
  const s = 1 - pad * 2;
  const ticks = Array.from({ length: 12 }, (_, i) => {
    const a = (i * 30 * Math.PI) / 180;
    const r1 = i % 3 === 0 ? 205 : 222, r2 = 248;
    return `<line x1="${512 + r1 * Math.sin(a)}" y1="${430 - r1 * Math.cos(a)}" x2="${512 + r2 * Math.sin(a)}" y2="${430 - r2 * Math.cos(a)}" stroke="#fff" stroke-width="${i % 3 === 0 ? 20 : 12}" stroke-linecap="round"/>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#14295e"/><stop offset="0.5" stop-color="#5b4f93"/><stop offset="0.8" stop-color="#e08a78"/><stop offset="1" stop-color="#ffb070"/>
    </linearGradient>
    <radialGradient id="sun" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="#fff4c9"/><stop offset="0.35" stop-color="#ffd27a"/><stop offset="1" stop-color="#ffb35c" stop-opacity="0"/></radialGradient>
    <radialGradient id="glass" cx="0.5" cy="0.3" r="0.7"><stop offset="0" stop-color="#fff" stop-opacity="0.3"/><stop offset="1" stop-color="#fff" stop-opacity="0.08"/></radialGradient>
  </defs>
  <rect width="1024" height="1024" fill="url(#sky)"/>
  <g transform="translate(${512 * (1 - s)} ${512 * (1 - s)}) scale(${s})">
    <circle cx="512" cy="840" r="230" fill="url(#sun)"/>
    <path d="M0 860 L140 790 L260 830 L380 760 L520 820 L650 770 L790 830 L900 780 L1024 820 V1024 H0Z" fill="#4a3a6a"/>
    <path d="M0 920 L170 860 L320 900 L470 850 L640 905 L800 860 L1024 910 V1024 H0Z" fill="#2a2145"/>
    <circle cx="512" cy="430" r="262" fill="url(#glass)" stroke="#fff" stroke-opacity="0.85" stroke-width="14"/>
    ${ticks}
    <line x1="512" y1="430" x2="400" y2="350" stroke="#fff" stroke-width="30" stroke-linecap="round"/>
    <line x1="512" y1="430" x2="660" y2="300" stroke="#fff" stroke-width="22" stroke-linecap="round"/>
    <line x1="512" y1="480" x2="512" y2="225" stroke="#ff8a3d" stroke-width="9" stroke-linecap="round"/>
    <circle cx="512" cy="430" r="20" fill="#ff8a3d"/>
  </g>
</svg>`;
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1024, height: 1024 } });
for (const [name, size, pad] of [['icon-180', 180, 0], ['icon-192', 192, 0], ['icon-512', 512, 0], ['icon-maskable-512', 512, 0.1]]) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<html><body style="margin:0">${svg(pad).replace('width="1024" height="1024"', `width="${size}" height="${size}"`)}</body></html>`);
  await page.screenshot({ path: path.join(OUT, `${name}.png`), clip: { x: 0, y: 0, width: size, height: size } });
}
await browser.close();
console.log('icons written to', OUT);
