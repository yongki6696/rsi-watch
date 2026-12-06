// 아이폰 스크립트(iphone/naver-review.user.js) 끝에서 끝까지 테스트.
// 이 PC 안의 "가짜 네이버 모바일" 화면(lib/demo-mobile.js)을 아이폰처럼 꾸민 크롬으로 열고,
// 만든 스크립트를 Userscripts 앱처럼 모든 창·안쪽 창에 넣어서 확인한다. 실제 네이버에는 접속하지 않는다.
// GM 저장소는 테스트가 흉내 낸다 (Userscripts 앱처럼 모든 창이 같은 저장소를 쓴다).
//   실행: npm run test:e2e        크롬 경로를 직접 줄 때: RH_BROWSER_PATH=/path/to/chrome
//   README용 화면 사진을 새로 찍으려면: RH_SHOTS=1
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright-core';
import { startDemoSites } from '../lib/demo-sites.js';
import { findBrowser } from '../lib/browser.js';
import { buildUserscript } from '../iphone/build.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const BROWSER = process.env.RH_BROWSER_PATH || findBrowser('');
const RAW_ARGS = process.env.RH_BROWSER_ARGS !== undefined ? process.env.RH_BROWSER_ARGS.split(/\s+/).filter(Boolean) : ['--headless=new'];
const HEADLESS = RAW_ARGS.some((a) => a.startsWith('--headless'));
const ARGS = RAW_ARGS.filter((a) => !a.startsWith('--headless'));
const SKIP = BROWSER ? false : '크롬이나 엣지를 찾지 못해서 건너뜀 (RH_BROWSER_PATH로 경로를 줄 수 있어요)';
const T = { timeout: 150000, skip: SKIP };
const SHOTS = Boolean(process.env.RH_SHOTS);
const SCRIPT = buildUserscript();
const { defaultBrowserType, ...IPHONE } = devices['iPhone 13']; // eslint-disable-line no-unused-vars
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {{settings?:object, popupBlocker?:boolean}} opts
 *  popupBlocker: 아이폰 사파리처럼, 화면을 누른 순간이 아니면 새 창(window.open)을 막는다.
 */
async function setup({ settings = { countdown: 0, autoSubmit: true }, popupBlocker = false } = {}) {
  const demo = await startDemoSites();
  const browser = await chromium.launch({ executablePath: BROWSER, headless: HEADLESS, args: ARGS });
  const context = await browser.newContext({ ...IPHONE, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) });
  const gm = new Map([['rh.settings', JSON.stringify(settings)]]);
  const clip = [];
  await context.exposeBinding('__rhGM', (_source, op, key, val) => {
    if (op === 'get') return gm.has(key) ? gm.get(key) : null;
    if (op === 'set') { gm.set(key, val); return true; }
    if (op === 'del') { gm.delete(key); return true; }
    if (op === 'clip') { clip.push(key); return true; }
    return null;
  });
  await context.addInitScript(() => {
    window.GM = {
      getValue: (k, d) => window.__rhGM('get', k).then((v) => (v === null || v === undefined ? d : v)),
      setValue: (k, v) => window.__rhGM('set', k, v),
      deleteValue: (k) => window.__rhGM('del', k),
      setClipboard: (text) => window.__rhGM('clip', text),
    };
  });
  if (popupBlocker) {
    await context.addInitScript(() => {
      const open = window.open;
      window.__blockedPopups = 0;
      window.open = function (...a) {
        if (!(navigator.userActivation && navigator.userActivation.isActive)) { window.__blockedPopups += 1; return null; }
        return open.apply(this, a);
      };
    });
  }
  await context.addInitScript({ content: SCRIPT });
  const errors = [];
  context.on('weberror', (e) => errors.push(String(e.error())));
  context.on('console', (m) => { if (m.text().includes('[리뷰 도우미]')) errors.push(m.text()); });
  context.on('dialog', (d) => { d.accept().catch(() => {}); }); // 네이버가 "등록하시겠습니까?" 물으면 [확인]
  const page = await context.newPage();
  const queue = () => { const v = gm.get('rh.queue'); return v ? JSON.parse(v) : null; };
  const received = () => demo.state.received.map((r) => [r.item, r.rating, r.mode]);
  return {
    demo, context, page, gm, clip, queue, received, errors,
    close: async () => { await browser.close(); await demo.close(); },
  };
}

/** 스크립트가 띄운 화면(그림자 DOM 안)의 요소 */
const ui = (page, sel) => page.locator(`rh-review-helper ${sel}`);
const textOf = async (loc) => (await loc.count()) ? loc.first().innerText().catch(() => '') : '';

async function until(fn, ms, what) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`기다리던 상태가 되지 않았어요: ${what}`);
    await sleep(200);
  }
}

async function shot(page, name) {
  if (!SHOTS) return;
  await sleep(400);
  await page.screenshot({ path: path.join(ROOT, 'docs', `iphone-${name}.png`) });
}

/** 목록 화면에서 [★ 리뷰 쓸 상품 N개] → 상품마다 별점 고르기 → [N개 올리기] */
async function pickAndGo(page, picks, { expectRows } = {}) {
  const pill = ui(page, '[data-act="list"]');
  await pill.waitFor({ timeout: 15000 });
  await pill.click();
  await ui(page, '.sheet').waitFor();
  if (expectRows !== undefined) assert.equal(await ui(page, '.row').count(), expectRows);
  for (const [name, n] of picks) await ui(page, `.row:has-text("${name}") [data-star="${n}"]`).click();
  const go = ui(page, '[data-act="go"]');
  assert.equal(await go.innerText(), `${picks.length}개 올리기`);
  return go;
}

async function summary(page, ms = 90000) {
  const el = ui(page, '[data-summary]');
  await el.waitFor({ timeout: ms });
  return el.innerText();
}

test('같은 탭 작성 화면: 별점만 고르면 [더보기] 뒤 상품까지 차례로 올리고, 끝나면 요약을 보여 준다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page`);
  const pill = ui(page, '[data-act="list"]');
  await pill.waitFor({ timeout: 15000 });
  assert.match(await pill.innerText(), /리뷰 쓸 상품 2개/, '이미 리뷰를 쓴 상품과 [더보기] 뒤 상품은 아직 안 센다');
  await shot(page, 'list');
  await pill.click();
  await ui(page, '.sheet').waitFor();
  assert.equal(await ui(page, '.row').count(), 2);
  await ui(page, '.links button:has-text("더 불러오기")').click();
  await until(async () => (await ui(page, '.row').count()) === 3, 10000, '[더 불러오기] 뒤 3개');
  await ui(page, '.row:has-text("고구마") [data-star="5"]').click();
  await ui(page, '.row:has-text("텀블러") [data-star="4"]').click();
  await shot(page, 'pick');
  const go = ui(page, '[data-act="go"]');
  assert.equal(await go.innerText(), '2개 올리기');
  await go.click();

  assert.match(await summary(page), /2개 중 2개/);
  await shot(page, 'summary');
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m4', 4, 'page']], '고른 상품만, 고른 별점으로');
  for (const r of env.demo.state.received) assert.ok(r.content.trim().length >= 10, r.content);
  const q = env.queue();
  assert.equal(q.active, false);
  assert.deepEqual(q.items.map((i) => i.status), ['done', 'done']);
  assert.match(page.url(), /\/m\/naver\/history\?mode=page$/, '끝나면 목록 화면');
  assert.deepEqual(env.errors, []);
});

test('새 창 작성 화면: 첫 상품은 바로 열고, 새 창이 막히는 다음 상품부터는 [다음 상품 열기]로 연다', T, async (t) => {
  const env = await setup({ popupBlocker: true });
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=popup`);
  const go = await pickAndGo(page, [['고구마', 5], ['텀블러', 3]], { expectRows: 3 });
  const first = page.waitForEvent('popup');
  await go.click(); // 사용자가 누른 순간에 첫 상품을 연다 → 새 창이 막히지 않는다
  const p1 = await first;
  await p1.waitForEvent('close', { timeout: 60000 }); // 등록할지 묻는 창 [확인] → 알림 → 창이 스스로 닫힌다
  assert.deepEqual(env.received(), [['m1', 5, 'popup']]);

  const tap = ui(page, '[data-act="open-next"]');
  await tap.waitFor({ timeout: 30000 });
  assert.match(await tap.innerText(), /다음 상품 열기 \(2\/2\)/);
  assert.match(await tap.innerText(), /텀블러/);
  await shot(page, 'open-next');
  const second = page.waitForEvent('popup');
  await tap.click();
  const p2 = await second;
  await p2.waitForEvent('close', { timeout: 60000 });

  assert.match(await summary(page, 30000), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m1', 5, 'popup'], ['m4', 3, 'popup']]);
  assert.equal(await page.evaluate(() => window.__blockedPopups), 0, '막힐 새 창을 스스로 열려고 하지 않는다');
  assert.deepEqual(env.errors, []);
});

test('새 창을 그냥 닫아 버리면, 진행 창의 [이 상품 건너뛰기]로 그 상품만 두고 다음으로 간다', T, async (t) => {
  const env = await setup({ settings: { countdown: 10, autoSubmit: true }, popupBlocker: true });
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=popup`);
  const go = await pickAndGo(page, [['고구마', 5], ['텀블러', 4]]);
  const first = page.waitForEvent('popup');
  await go.click();
  const p1 = await first;
  await ui(p1, '.bar .acts button:has-text("취소")').waitFor({ timeout: 30000 }); // 등록 전 기다리는 중에
  await p1.close(); // 사용자가 탭을 닫아 버림
  await page.bringToFront();

  await ui(page, '[data-act="progress"]').click();
  await ui(page, '[data-act="skip-cur"]').click();
  const tap = ui(page, '[data-act="open-next"]');
  await tap.waitFor({ timeout: 15000 });
  assert.match(await tap.innerText(), /텀블러/);
  const second = page.waitForEvent('popup');
  await tap.click();
  const p2 = await second;
  await ui(p2, '.bar .acts button:has-text("지금 등록")').click();
  await p2.waitForEvent('close', { timeout: 60000 });

  assert.match(await summary(page, 30000), /2개 중 1개/);
  assert.deepEqual(env.received(), [['m4', 4, 'popup']]);
  assert.deepEqual(env.queue().items.map((i) => i.status), ['skip', 'done']);
  assert.deepEqual(env.errors, []);
});

test('목록 위 작성 창: 별점을 먼저 고르면 글칸이 나오는 화면도 차례로 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=modal`);
  const go = await pickAndGo(page, [['고구마', 3], ['텀블러', 5]], { expectRows: 3 });
  await go.click();
  assert.match(await summary(page), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m1', 3, 'modal'], ['m4', 5, 'modal']]);
  assert.equal(await page.locator('#layer:not([hidden])').count(), 0, '작성 창은 닫혀 있다');
  assert.deepEqual(env.errors, []);
});

test('안쪽 창(iframe) 작성 화면: 라디오 버튼으로 된 별점도 누르고 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=frame`);
  const go = await pickAndGo(page, [['고구마', 4]]);
  await go.click();
  assert.match(await summary(page), /1개 중 1개/);
  assert.deepEqual(env.received(), [['m1', 4, 'frame']]);
  assert.deepEqual(env.errors, []);
});

test('사이트가 묻는 필수 질문은 대신 고르지 않고, 사용자가 고른 뒤 [등록]을 누르면 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page`);
  const go = await pickAndGo(page, [['이어폰', 5]]);
  await go.click();

  await until(async () => /착용감/.test(await textOf(ui(page, '.bar'))), 30000, '필수 질문 안내');
  await shot(page, 'question');
  assert.equal(env.demo.state.received.length, 0);
  assert.equal(await page.locator('input[name="q1"]:checked').count(), 0, '질문은 대신 고르지 않는다');
  assert.equal(await page.locator('.star_btn.on').count(), 5, '별점은 넣어 둔다');
  assert.ok((await page.locator('#content').inputValue()).length >= 10, '글도 넣어 둔다');

  await ui(page, '.bar .acts button.primary').click(); // 고르지 않고 [등록]
  await until(async () => /먼저 골라/.test(await textOf(ui(page, '.toast'))), 5000, '먼저 고르라는 안내');
  assert.equal(env.demo.state.received.length, 0);

  await page.getByRole('radio', { name: '편해요', exact: true }).check();
  await ui(page, '.bar .acts button.primary').click();
  assert.match(await summary(page, 60000), /1개 중 1개/);
  const [r] = env.demo.state.received;
  assert.deepEqual([r.item, r.rating, r.answers], ['m2', 5, ['편해요']]);
  assert.deepEqual(env.errors, []);
});

test('기다리는 동안 [취소]하면 멈추고, [건너뛰기]한 상품은 두고 다음 상품으로 넘어간다', T, async (t) => {
  const env = await setup({ settings: { countdown: 5, autoSubmit: true } });
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=modal`);
  const go = await pickAndGo(page, [['고구마', 5], ['텀블러', 4]]);
  await go.click();

  const cancel = ui(page, '.bar .acts button:has-text("취소")');
  await cancel.waitFor({ timeout: 30000 });
  await shot(page, 'countdown');
  await cancel.click();
  await until(async () => /등록을 멈췄어요/.test(await textOf(ui(page, '.bar'))), 5000, '멈춤 안내');
  await sleep(1500);
  assert.equal(env.demo.state.received.length, 0, '취소하면 올리지 않는다');
  await ui(page, '.bar .acts button:has-text("건너뛰기")').click();

  const now = ui(page, '.bar .acts button:has-text("지금 등록")');
  await now.waitFor({ timeout: 30000 });
  await now.click();
  assert.match(await summary(page, 60000), /2개 중 1개/);
  assert.deepEqual(env.received(), [['m4', 4, 'modal']]);
  assert.deepEqual(env.queue().items.map((i) => i.status), ['skip', 'done']);
  assert.equal(await page.locator('#layer:not([hidden])').count(), 0, '건너뛴 상품의 작성 창은 닫는다');
  assert.deepEqual(env.errors, []);
});

test('작성 화면을 직접 열면 위에 별점 막대가 뜨고, 자동 등록을 끄면 채우기만 하고 [등록]을 기다린다', T, async (t) => {
  const env = await setup({ settings: { countdown: 0, autoSubmit: false } });
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/review/write?item=m1&mode=page`);
  const four = ui(page, '.bar [data-rate="4"]');
  await four.waitFor({ timeout: 15000 });
  await four.click();
  await until(async () => /확인하고 \[등록\]/.test(await textOf(ui(page, '.bar'))), 15000, '등록 확인 안내');
  assert.equal(await page.locator('.star_btn.on').count(), 4);
  assert.ok((await page.locator('#content').inputValue()).length >= 10);
  await sleep(1000);
  assert.equal(env.demo.state.received.length, 0, '자동 등록을 끄면 직접 누를 때까지 올리지 않는다');
  await ui(page, '.bar .acts button.primary').click();
  await until(() => env.demo.state.received.length === 1, 15000, '등록');
  assert.deepEqual(env.received(), [['m1', 4, 'page']]);
  assert.deepEqual(env.errors, []);
});

test('리뷰쓰기 버튼이 없는 화면에는 작은 ★만 띄우고, [진단 복사]로 원인 찾기용 글을 복사한다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/naver/plain`);
  const idle = ui(page, '[data-act="idle"]');
  await idle.waitFor({ timeout: 15000 });
  await idle.click();
  await ui(page, '.sheet .links button:has-text("진단 복사")').click();
  await until(() => env.clip.length === 1, 5000, '진단 복사');
  const diag = env.clip[0];
  assert.ok(diag.startsWith(`[리뷰 도우미 진단 v${VERSION}]`), diag);
  assert.match(diag, /리뷰쓰기 버튼: 0개/);
  assert.match(diag, /'리뷰' 글자 \d+곳/);
  assert.match(diag, /--- 화면 요약 ---/);

  await page.goto(`${env.demo.url}/naver/login`);
  await sleep(1500);
  assert.equal(await ui(page, '.pill').count(), 0, '로그인 화면에서는 아무것도 띄우지 않는다');
  assert.deepEqual(env.errors, []);
});
