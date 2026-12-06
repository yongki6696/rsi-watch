#!/usr/bin/env node
// 리뷰 도우미 — 네이버·쿠팡에서 산 상품의 리뷰를 쉽게 남기도록 돕는 개인용 프로그램
//   npm start              실제 네이버·쿠팡
//   npm run demo           체험용 가짜 쇼핑몰 (이 PC 안에서만 열림)
//   옵션: --port 3100  --host 127.0.0.1(휴대폰 접속 끄기)  --open(화면 자동으로 열기)
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createApp, VERSION } from './lib/app.js';
import { findBrowser } from './lib/browser.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const DEMO = args.includes('--demo') || process.env.RH_DEMO === '1';
const PORT = Number(argVal('--port') || process.env.PORT || 3100);
const HOST = argVal('--host') || process.env.HOST || '0.0.0.0';
const DATA_DIR = path.resolve(process.env.RH_DATA_DIR || path.join(__dirname, 'data'));
const BROWSER_PATH = process.env.RH_BROWSER_PATH || '';
const BROWSER_ARGS = (process.env.RH_BROWSER_ARGS || '').split(/\s+/).filter(Boolean);
const ALLOWED_HOSTS = (process.env.RH_ALLOWED_HOSTS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);

function openInBrowser(url) {
  const cmd = process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd[0], cmd[1], { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* 무시 */ }
}

let app;
try {
  app = await createApp({
    dataDir: DATA_DIR,
    demo: DEMO,
    port: PORT,
    host: HOST,
    browserPath: BROWSER_PATH,
    browserArgs: BROWSER_ARGS,
    allowedHosts: ALLOWED_HOSTS,
  });
} catch (e) {
  if (e.code === 'EADDRINUSE') {
    console.error(`\n  포트 ${PORT}을(를) 이미 다른 프로그램이 쓰고 있어요.\n  리뷰 도우미가 이미 켜져 있다면 http://localhost:${PORT} 를 열어 주세요.\n  다른 포트로 켜려면: npm start -- --port ${PORT + 1}\n`);
  } else {
    console.error('\n  시작하지 못했어요:', e);
  }
  process.exit(1);
}

const local = `http://localhost:${app.port}`;
const lines = [
  '',
  `  리뷰 도우미 v${VERSION}${DEMO ? '  (체험 모드: 이 PC 안의 가짜 쇼핑몰로 연습해요)' : ''}`,
  `  PC에서 열기:       ${local}`,
];
const phone = app.phoneUrls();
if (phone.length) {
  for (const u of phone) lines.push(`  휴대폰에서 열기:   ${u}   (같은 와이파이, PIN ${app.store.pin})`);
}
if (!findBrowser(BROWSER_PATH || app.store.settings.browserPath)) {
  lines.push('', '  ⚠ 크롬이나 엣지를 찾지 못했어요. 크롬을 설치하거나, 화면의 설정 → 고급에서 브라우저 경로를 넣어 주세요.');
}
lines.push(`  데이터 폴더:       ${app.dirs.photos.replace(/[\\/]photos$/, '')}`, '  끄려면 이 창에서 Ctrl + C', '');
console.log(lines.join('\n'));
if (args.includes('--open')) openInBrowser(local);

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  console.log('  끄는 중...');
  const force = setTimeout(() => process.exit(0), 10000);
  force.unref();
  await app.close().catch((e) => console.error(e));
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (e) => console.error('[처리 안 된 오류]', e));
