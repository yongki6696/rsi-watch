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
import { MOBILE_ITEMS } from '../lib/demo-mobile.js';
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
/** 긴 목록(list=pages·spapages)의 리뷰 쓸 상품을 페이지 순서로 (이름 앞 12자) */
const MOBILE_ORDER = MOBILE_ITEMS.filter((i) => !i.reviewed).map((i) => i.name.slice(0, 12));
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

/** 목록 창이 [더보기]·끝까지 내리기·다음 페이지까지 다 모을 때까지 기다린다 (제목이 '찾는 중…'에서 'N개'로 바뀜) */
async function collected(page, ms = 90000) {
  await until(async () => /^리뷰 쓸 상품 \d+개$/.test((await textOf(ui(page, '[data-head]'))).trim()), ms, '리뷰 쓸 상품 다 모으기');
}

/** 목록 화면에서 [★ 리뷰 쓸 상품 N개] → 다 모을 때까지 기다림 → 상품마다 별점 고르기 → [N개 올리기] */
async function pickAndGo(page, picks, { expectRows } = {}) {
  const pill = ui(page, '[data-act="list"]');
  await pill.waitFor({ timeout: 15000 });
  await pill.click();
  await ui(page, '.sheet').waitFor();
  await collected(page);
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

test('같은 탭 작성 화면: [더보기] 뒤 상품까지 저절로 모으고, 별점만 고르면 차례로 올린 뒤 요약을 보여 준다', T, async (t) => {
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
  await collected(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 3개', '[더보기]를 스스로 눌러 텀블러까지 모은다');
  assert.equal(await ui(page, '.row').count(), 3);
  await ui(page, '.row:has-text("고구마") [data-star="5"]').click();
  await ui(page, '.row:has-text("텀블러") [data-star="4"]').click();
  await shot(page, 'pick');
  const go = ui(page, '[data-act="go"]');
  assert.equal(await go.innerText(), '2개 올리기');
  await go.click();

  assert.match(await summary(page), /2개 중 2개/);
  // 고구마는 등록 완료 화면의 '50원이 적립될 예정', 텀블러는 금액도 적립 표시도 없어서 어림하지 않고 뺀다
  assert.match(await textOf(ui(page, '.sheet [data-points]')), /^텍스트 리뷰 적립 포인트: 총 50원\n리뷰 1개 합계 · 리뷰쓰기 버튼에 적립 금액\(\+N원\)이 없던 1개는 뺐어요/);
  await shot(page, 'summary');
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m4', 4, 'page']], '고른 상품만, 고른 별점으로');
  for (const r of env.demo.state.received) assert.ok(r.content.trim().length >= 10, r.content);
  const q = env.queue();
  assert.equal(q.active, false);
  assert.deepEqual(q.items.map((i) => i.status), ['done', 'done']);
  assert.match(page.url(), /\/m\/naver\/history\?mode=page$/, '끝나면 목록 화면 (등록 완료 화면의 "다른 상품 리뷰쓰기"를 목록으로 착각하지 않는다)');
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

test('추가 질문 자동 선택을 끄면, 필수 질문은 사용자가 고른 뒤 [등록]을 누르면 올린다', T, async (t) => {
  const env = await setup({ settings: { countdown: 0, autoSubmit: true, autoAnswer: false } });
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

test('실제 결제내역처럼 버튼 글자가 "리뷰쓰고 최대+150원"·"한달리뷰쓰고 최대 +300원"인 상품도 "리뷰쓰기"와 섞여 있어도 빠짐없이 올리고, 한달리뷰는 한 달 써 본 글로 쓴다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&label=mix`);
  const go = await pickAndGo(page, [['고구마', 5], ['이어폰', 5], ['텀블러', 4]], { expectRows: 3 });
  const names = await ui(page, '.row .nm').allInnerTexts();
  assert.ok(!names.some((n) => /담기|리뷰쓰고/.test(n)), `버튼 글자를 상품 이름으로 읽지 않는다 (${names})`);
  await ui(page, '.sheet .links button:has-text("진단 복사")').click();
  await until(() => env.clip.length === 1, 5000, '진단 복사');
  assert.match(env.clip[0], /리뷰쓰기 버튼: 3개 — .*\[리뷰쓰기\].*\[리뷰쓰기\].*\[한달리뷰쓰기\]/, '적립금 글자는 빼고 종류(리뷰쓰기·한달리뷰쓰기)만 본다');
  assert.match(await textOf(ui(page, '.row:has-text("텀블러") .meta')), /한달리뷰쓰기/, '한달 리뷰는 목록에 표시한다');
  await go.click();
  assert.match(await summary(page, 120000), /3개 중 3개/);
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m2', 5, 'page'], ['m4', 4, 'page']]);
  assert.deepEqual(env.demo.state.received[1].answers, ['편해요'], '추가 질문도 별점에 맞춰 고른다');
  const [r1, r2, r4] = env.demo.state.received.map((r) => r.content);
  assert.match(r4, /^(구매하고 )?한 달/, `한달리뷰는 한 달 써 본 글로 쓴다 (${r4})`);
  assert.ok(!/한 달/.test(r1) && !/한 달/.test(r2), `처음 리뷰에는 한 달 이야기를 쓰지 않는다 (${r1} / ${r2})`);
  // 텍스트 리뷰 적립 포인트: 고구마는 등록 완료 화면의 '50원이 적립될 예정', 이어폰은 작성 화면 안내 '텍스트 리뷰 50원',
  // 텀블러는 금액이 안 보여서 버튼에 적립 표시(+300원)가 있던 것만 보고 기본 50원으로 어림한다
  assert.deepEqual(env.queue().items.map((i) => [i.gotPts || 0, i.textPts || 0, i.maxPts || 0]), [[50, 0, 0], [0, 50, 150], [0, 0, 300]]);
  assert.match(await textOf(ui(page, '.sheet [data-points] b')), /^텍스트 리뷰 적립 포인트: 총 약 150원$/);
  assert.match(await textOf(ui(page, '.sheet [data-points] .muted')), /^리뷰 3개 합계 · 화면에 금액이 안 보인 1개는 네이버 기본 50원으로 셌어요/);
  const st = async (name) => textOf(ui(page, `.sheet .row:has-text("${name}") .st`));
  assert.match(await st('고구마'), /완료.* · \+50원$/);
  assert.match(await st('이어폰'), /완료.* · \+50원$/);
  assert.match(await st('텀블러'), /완료.* · 약 \+50원$/);
  assert.ok(!/약/.test(await st('고구마')) && !/약/.test(await st('이어폰')), '화면에서 읽은 금액에는 "약"을 안 붙인다');
  assert.deepEqual(env.errors, []);
});

test('목록을 늦게 그리는 화면: 돌아올 때마다 목록이 다 뜰 때까지 기다려 빠뜨리지 않고, 추가 질문은 별점에 맞춰 고른다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&slow=1`);
  const go = await pickAndGo(page, [['고구마', 5], ['이어폰', 3], ['텀블러', 4]], { expectRows: 3 });
  await go.click();
  assert.match(await summary(page, 120000), /3개 중 3개/);
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m2', 3, 'page'], ['m4', 4, 'page']]);
  assert.deepEqual(env.demo.state.received[1].answers, ['보통이에요'], '별점 3점이면 착용감은 "보통이에요"');
  assert.deepEqual(env.queue().items.map((i) => [i.status, Boolean(i.retried)]), [['done', false], ['done', false], ['done', false]], '다시 해 보기 없이 처음에 다 찾았다');
  assert.deepEqual(env.errors, []);
});

test('끝까지 내리면 더 나오는 목록: 내려 가며 모두 모으고, 별점이 낮아 답을 고를 수 없는 질문은 사용자에게 맡긴다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=scroll`);
  const pill = ui(page, '[data-act="list"]');
  await pill.waitFor({ timeout: 15000 });
  assert.match(await pill.innerText(), /리뷰 쓸 상품 3개/, '처음에는 화면에 나온 것만 센다');
  const go = await pickAndGo(page, [['고구마', 5], ['맨투맨', 2]], { expectRows: 6 });
  await go.click();

  await until(async () => /사이즈/.test(await textOf(ui(page, '.bar'))), 90000, '사이즈 질문 안내');
  assert.match(await textOf(ui(page, '.bar')), /고를 수 없는 질문/);
  assert.equal(env.demo.state.received.length, 1);
  assert.equal(await page.locator('input[name="q1"]:checked').count(), 0, '별점 2점이면 무엇이 아쉬웠는지 모르니 대신 고르지 않는다');
  await page.getByRole('radio', { name: '작아요', exact: true }).check();
  await ui(page, '.bar .acts button.primary').click();
  assert.match(await summary(page, 60000), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m6', 2, 'page']]);
  assert.deepEqual(env.demo.state.received[1].answers, ['작아요']);
  assert.ok(!env.queue().items.some((i) => i.retried), '내려서 처음에 찾았다');
  assert.deepEqual(env.errors, []);
});

test('페이지 번호가 있는 목록(주소가 바뀜): 다음 페이지까지 모으고, 상품마다 그 페이지로 가서 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  const start = `${env.demo.url}/m/naver/history?mode=page&list=pages`;
  await page.goto(start);
  const go = await pickAndGo(page, [['이어폰', 5], ['텀블러', 4], ['맨투맨', 5], ['원두커피', 3]], { expectRows: 6 });
  assert.equal(page.url(), start, '다 모으면 처음 페이지로 돌아온다');
  assert.match(await textOf(ui(page, '.row:has-text("원두커피") .meta')), /4페이지/);
  await shot(page, 'pages');
  await go.click();
  assert.match(await summary(page, 150000), /4개 중 4개/);
  assert.deepEqual(env.received(), [['m2', 5, 'page'], ['m4', 4, 'page'], ['m6', 5, 'page'], ['m7', 3, 'page']]);
  const answers = Object.fromEntries(env.demo.state.received.map((r) => [r.item, r.answers]));
  assert.deepEqual(answers.m2, ['편해요'], '별점 5점이면 가장 좋은 답');
  assert.deepEqual(answers.m6, ['잘 맞아요'], '사이즈는 "잘 맞아요"가 가장 좋은 답 (가운데에 있어도)');
  assert.ok(!env.queue().items.some((i) => i.retried), '페이지를 찾아가서 처음에 찾았다');
  assert.deepEqual(env.errors, []);
});

test('페이지 번호가 있는 목록(화면만 바뀜): 3페이지를 열어 두고 누르면 1페이지로 가지 않고 3페이지부터 뒤쪽을 모으고, 다 모으면 3페이지로 돌아와 번호를 눌러 가며 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=spapages`);
  const current = () => page.locator('.paging [aria-current="page"]').innerText().catch(() => '');
  await page.locator('.paging button[data-p="3"]').click(); // 3페이지를 보다가 누르는 경우
  await until(async () => (await current()) === '3', 5000, '3페이지');
  const go = await pickAndGo(page, [['바나나', 5], ['원두커피', 4]], { expectRows: 3 });
  assert.equal(await current(), '3', '열어 둔 3페이지부터 모으고, 다 모으면 3페이지로 돌아온다');
  const names = await ui(page, '.row .nm').allInnerTexts();
  assert.deepEqual(names.map((n) => n.slice(0, 12)), MOBILE_ORDER.slice(3), '1·2페이지는 다시 보지 않고, 3페이지부터 페이지 순서로');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '3~4페이지를 다 찾아봤어요.');
  await go.click();
  assert.match(await summary(page, 150000), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m5', 5, 'page'], ['m7', 4, 'page']], '올리는 차례도 페이지 순서');
  assert.ok(!env.queue().items.some((i) => i.retried), '페이지 번호를 눌러 처음에 찾았다');
  assert.deepEqual(env.errors, []);
});

test('페이지 번호가 늦게 뜨는 목록: 번호가 뜨기 전에 눌러도, 3페이지면 3페이지부터 겹치지 않게 모은다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=spapages&start=3&latepager=1`);
  const pill = ui(page, '[data-act="list"]');
  await pill.waitFor({ timeout: 15000 });
  assert.equal(await page.locator('.paging button').count(), 0, '페이지 번호가 아직 없을 때 누른다');
  await pill.click();
  await ui(page, '.sheet').waitFor();
  await collected(page);
  const names = await ui(page, '.row .nm').allInnerTexts();
  assert.deepEqual(names.map((n) => n.slice(0, 12)), MOBILE_ORDER.slice(3), '3페이지 상품이 두 번 들어가지 않고, 열어 둔 3페이지부터 차례로');
  assert.match(await textOf(ui(page, '.row:has-text("바나나") .meta')), /3페이지/, '처음에 못 읽은 페이지 번호도 채운다');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '3~4페이지를 다 찾아봤어요.');
  assert.equal(await page.locator('.paging [aria-current="page"]').innerText(), '3', '다 모으면 열어 둔 3페이지로 돌아온다');
  await ui(page, '.row:has-text("바나나") [data-star="5"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 90000), /1개 중 1개/);
  assert.deepEqual(env.received(), [['m5', 5, 'page']]);
  assert.deepEqual(env.errors, []);
});

/** 결제내역 첫 화면에 리뷰쓰기 버튼이 없을 때: [★ 리뷰 쓸 상품 찾기] → 페이지를 넘겨 가며 다 찾을 때까지 기다림 */
async function findAll(page, ms = 150000) {
  const find = ui(page, '[data-act="find"]');
  await find.waitFor({ timeout: 15000 });
  assert.match(await find.innerText(), /리뷰 쓸 상품 찾기/);
  assert.equal(await ui(page, '[data-act="list"]').count(), 0, '이 화면에는 리뷰쓰기 버튼이 없다');
  await find.click();
  await ui(page, '.sheet').waitFor();
  await collected(page, ms);
}

test('앞쪽 페이지는 다 써서 리뷰쓰기 버튼이 없어도 [리뷰 쓸 상품 찾기]로 페이지를 넘겨 가며 찾고(번호는 다섯 개씩, 글자 없는 화살표, 지금 페이지는 굵기로만), 어디까지 찾았는지 알려 준다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realpages&pre=m1,m2`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 4개');
  const names = await ui(page, '.row .nm').allInnerTexts();
  assert.deepEqual(names.map((n) => n.slice(0, 12)), MOBILE_ORDER.slice(2), '4~7페이지 상품을 페이지 순서로');
  assert.match(await textOf(ui(page, '.row:has-text("원두커피") .meta')), /7페이지/, '화살표로 넘어간 6·7페이지도 몇 페이지인지 안다');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '1~7페이지를 다 찾아봤어요.');
  assert.equal(await page.locator('#plist .pay_item').getAttribute('data-id'), 'm1', '다 찾으면 1페이지로 돌아온다');
  await shot(page, 'find');
  await ui(page, '.row:has-text("텀블러") [data-star="5"]').click();
  await ui(page, '.row:has-text("원두커피") [data-star="4"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 150000), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m4', 5, 'page'], ['m7', 4, 'page']], '번호와 화살표를 눌러 4·7페이지로 가서 올린다');
  assert.ok(!env.queue().items.some((i) => i.retried), '페이지를 찾아가서 처음에 찾았다');
  assert.deepEqual(env.errors, []);
});

test('지금 페이지가 화면에 전혀 표시되지 않는 목록도, 누른 번호로 페이지를 알아 끝까지 찾고 그 페이지로 가서 올린다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realpages&pre=m1,m2&curstyle=none`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 4개');
  assert.match(await textOf(ui(page, '.row:has-text("텀블러") .meta')), /4페이지/);
  assert.match(await textOf(ui(page, '.row:has-text("원두커피") .meta')), /7페이지/);
  assert.equal(await textOf(ui(page, '[data-coverage]')), '1~7페이지를 다 찾아봤어요.');
  assert.equal(await page.locator('#plist .pay_item').getAttribute('data-id'), 'm1');
  await ui(page, '.row:has-text("원두커피") [data-star="5"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 150000), /1개 중 1개/);
  assert.deepEqual(env.received(), [['m7', 5, 'page']]);
  assert.deepEqual(env.errors, []);
});

test('번호가 보통 click에는 반응하지 않고 손가락을 뗄 때만 넘어가는 목록도, 목록이 안 바뀌면 다른 방법으로 다시 눌러 끝까지 찾고, 통한 방법으로 그 페이지에 가서 올린다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realpages&pre=m1,m2&curstyle=none&clickmode=pointer&ticker=1`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 4개');
  assert.match(await textOf(ui(page, '.row:has-text("텀블러") .meta')), /4페이지/, '누른 번호로 알아낸 페이지가 실제 화면과 맞다');
  assert.match(await textOf(ui(page, '.row:has-text("원두커피") .meta')), /7페이지/);
  assert.equal(await textOf(ui(page, '[data-coverage]')), '1~7페이지를 다 찾아봤어요.');
  assert.equal(await page.locator('#plist .pay_item').getAttribute('data-id'), 'm1', '돌아갈 때도 통한 방법으로 눌러 1페이지로 온다');
  await ui(page, '.sheet .links button:has-text("진단 복사")').click();
  await until(() => env.clip.length === 1, 5000, '진단 복사');
  assert.match(env.clip[0], /넘기기: .*1→2 click X, 1→2 포인터 O/, env.clip[0]);
  assert.match(env.clip[0], /누르는 방법 포인터/);
  assert.match(env.clip[0], /목록 지문 상품 카드 1개/);
  await ui(page, '.row:has-text("원두커피") [data-star="5"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 150000), /1개 중 1개/);
  assert.deepEqual(env.received(), [['m7', 5, 'page']]);
  assert.deepEqual(env.errors, []);
});

test('4페이지를 보다가 찾기를 눌러도, 지금 페이지 표시가 없고 번호가 click에 반응하지 않는 목록에서 그 페이지를 1페이지로 알지 않고 1페이지부터 다 찾아 올린다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realpages&curstyle=none&clickmode=pointer&start=4`);
  const list = ui(page, '[data-act="list"]');
  await list.waitFor({ timeout: 15000 });
  await list.click();
  await ui(page, '.sheet').waitFor();
  await collected(page, 150000);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 6개', '4페이지 상품을 1페이지 것으로 한 번 더 넣지 않는다');
  const names = await ui(page, '.row .nm').allInnerTexts();
  assert.deepEqual(names.map((n) => n.slice(0, 12)), MOBILE_ORDER, '1페이지 상품부터 페이지 순서로 (1페이지를 빠뜨리지 않는다)');
  assert.match(await textOf(ui(page, '.row:has-text("고구마") .meta')), /1페이지/);
  assert.match(await textOf(ui(page, '.row:has-text("텀블러") .meta')), /4페이지/);
  assert.equal(await textOf(ui(page, '[data-coverage]')), '1~7페이지를 다 찾아봤어요.');
  await ui(page, '.row:has-text("고구마") [data-star="5"]').click();
  await ui(page, '.row:has-text("텀블러") [data-star="4"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 150000), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m4', 4, 'page']]);
  assert.deepEqual(env.errors, []);
});

test('번호를 눌러도 목록이 안 바뀌면(목록 밖 글자는 계속 바뀌어도) 다음 페이지를 봤다고 하지 않고, 어디까지만 찾았는지와 진단 방법을 알려 준다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realpages&pre=m1,m2&curstyle=none&clickmode=none&ticker=1`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 0개');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '1페이지까지만 찾아봤어요. 다음 페이지 번호를 눌러도 목록이 바뀌지 않았어요.', "'1~5페이지를 다 찾아봤어요'처럼 보지 않은 페이지를 봤다고 하지 않는다");
  assert.match(await textOf(ui(page, '[data-stuck]')), /진단 복사/);
  assert.equal(await page.locator('#plist .pay_item').getAttribute('data-id'), 'm1');
  await ui(page, '.sheet .links button:has-text("진단 복사")').click();
  await until(() => env.clip.length === 1, 5000, '진단 복사');
  assert.match(env.clip[0], /넘기기: 1→2 click X, 1→2 포인터 X, 1→2 터치 X/, env.clip[0]);
  assert.match(env.clip[0], /멈춘 까닭 stuck/);
  assert.deepEqual(env.errors, []);
});

test('실제 결제내역처럼 페이지 번호 없이 목록 아래 [더보기]로 더 불러오는 목록: 맨 위 메뉴·카드의 점 세 개(숨은 이름표가 더보기)·배너 화살표는 누르지 않고, [더보기]로 끝까지 찾아 올린다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realmore&pre=m1,m2`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 4개');
  const names = await ui(page, '.row .nm').allInnerTexts();
  assert.deepEqual(names.map((n) => n.slice(0, 12)), MOBILE_ORDER.slice(2), '[더보기]로 불러온 상품까지 순서대로');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '[더보기]로 2번 더 불러와 끝까지 찾아봤어요.');
  assert.ok(await page.locator('#hmenu').isHidden(), '맨 위 메뉴 단추(숨은 이름표가 더보기)는 누르지 않는다');
  assert.equal(await page.locator('#bt').innerText(), '연말 혜택 1/3', '배너 화살표를 다음 페이지로 알고 누르지 않는다');
  await ui(page, '.sheet .links button:has-text("진단 복사")').click();
  await until(() => env.clip.length === 1, 5000, '진단 복사');
  assert.match(env.clip[0], /더보기 후보: button\.Header_more__m2 \(이름표 "더보기"\) \[이름표만·머리글·메뉴\]/, env.clip[0]);
  assert.match(env.clip[0], /다음 단추 후보: button\.Banner_btn \(이름표 "다음"\) \(배너: 안 씀\)/);
  assert.match(env.clip[0], /더 불러오기\(마지막 페이지\): 누름 2번\(click\)/);
  await ui(page, '.row:has-text("원두커피") [data-star="5"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 150000), /1개 중 1개/);
  assert.deepEqual(env.received(), [['m7', 5, 'page']], '돌아온 목록에서 [더보기]를 다시 눌러 맨 끝 상품을 찾아 올린다');
  assert.deepEqual(env.errors, []);
});

test('[더보기]가 보통 click에는 반응하지 않는 목록도, 늘지 않으면 다른 방법으로 다시 눌러 끝까지 불러오고, 올릴 때도 통한 방법으로 누른다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realmore&pre=m1,m2&moreev=pointer`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 4개');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '[더보기]로 2번 더 불러와 끝까지 찾아봤어요.');
  await ui(page, '.sheet .links button:has-text("진단 복사")').click();
  await until(() => env.clip.length === 1, 5000, '진단 복사');
  assert.match(env.clip[0], /더 불러오기\(마지막 페이지\): 누름 3번\(포인터\) · 내리기 \d번 · 늘어남 2번/, env.clip[0]);
  await ui(page, '.row:has-text("원두커피") [data-star="4"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 150000), /1개 중 1개/);
  assert.deepEqual(env.received(), [['m7', 4, 'page']]);
  assert.equal(env.queue().moreHow, 1, '올릴 때도 포인터로 누른다');
  assert.deepEqual(env.errors, []);
});

test('[더보기] 없이 안쪽 칸을 끝까지 내리면 더 나오는 목록도, 숨은 이름표가 더보기인 단추는 누르지 않고 내려 가며 끝까지 찾는다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realmore&pre=m1,m2&inf=1`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 4개');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '끝까지 내려 2번 더 불러와 끝까지 찾아봤어요.');
  assert.ok(await page.locator('#hmenu').isHidden(), '맨 위 메뉴 단추는 누르지 않는다');
  await ui(page, '.row:has-text("바나나") [data-star="5"]').click();
  await ui(page, '[data-act="go"]').click();
  assert.match(await summary(page, 150000), /1개 중 1개/);
  assert.deepEqual(env.received(), [['m5', 5, 'page']]);
  assert.deepEqual(env.errors, []);
});

test('[더보기]를 어떻게 눌러도 목록이 늘지 않으면 끝까지 찾았다고 하지 않고, 더 불러오지 못했다고 진단 방법과 함께 알려 준다', { ...T, timeout: 300000 }, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=realmore&pre=m1,m2&moreev=none`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 0개');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '[더보기]를 눌러도 목록이 늘어나지 않아서 여기까지만 찾았어요.');
  assert.match(await textOf(ui(page, '[data-stuck]')), /진단 복사/);
  await ui(page, '.sheet .links button:has-text("진단 복사")').click();
  await until(() => env.clip.length === 1, 5000, '진단 복사');
  assert.match(env.clip[0], /더보기 후보: .*button\.List_more__lm "더보기" \[고름·목록 아래\]/, env.clip[0]);
  assert.match(env.clip[0], /목록 아래: button\.List_more__lm "더보기"/);
  assert.match(env.clip[0], /멈춘 까닭 nomore/);
  assert.deepEqual(env.errors, []);
});

test('모든 페이지에 리뷰 쓸 상품이 없으면, 끝까지 찾아본 뒤 못 찾았다고 어디까지 봤는지와 함께 알려 준다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&list=spapages&pre=m1,m2,m4,m5,m6,m7`);
  await findAll(page);
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 0개');
  assert.match(await textOf(ui(page, '[data-none]')), /리뷰 쓸 상품을 못 찾았어요/);
  assert.equal(await textOf(ui(page, '[data-coverage]')), '1~4페이지를 다 찾아봤어요.');
  assert.equal(await page.locator('.paging [aria-current="page"]').innerText(), '1', '다 보면 1페이지로 돌아온다');
  assert.equal(await ui(page, '[data-act="go"]').isDisabled(), true);
  assert.deepEqual(env.errors, []);
});

test('페이지 번호처럼 생긴 다른 번호(이벤트 배너)를 눌러도 목록이 그대로면, 같은 상품을 두 번 넣지 않고 거기서 멈춘다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&fakepager=1`);
  const go = await pickAndGo(page, [['고구마', 5], ['텀블러', 4]], { expectRows: 3 });
  assert.equal(await textOf(ui(page, '[data-head]')), '리뷰 쓸 상품 3개', '배너 번호를 다음 페이지로 알고 눌러도 같은 상품을 또 넣지 않는다');
  assert.equal(await textOf(ui(page, '[data-coverage]')), '1페이지까지만 찾아봤어요. 다음 페이지 번호를 눌러도 목록이 바뀌지 않았어요.', '없는 2페이지를 봤다고 하지 않는다');
  await go.click();
  assert.match(await summary(page, 120000), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m4', 4, 'page']]);
  assert.deepEqual(env.errors, []);
});

test('목록에서 잠깐 안 보인 상품은 끝에 목록을 새로 불러와 한 번 더 찾아서 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page&flaky=m4`);
  const go = await pickAndGo(page, [['고구마', 5], ['텀블러', 4]], { expectRows: 3 });
  await go.click();
  assert.match(await summary(page, 120000), /2개 중 2개/);
  assert.deepEqual(env.received(), [['m1', 5, 'page'], ['m4', 4, 'page']]);
  const q = env.queue();
  assert.deepEqual(q.items.map((i) => [i.status, Boolean(i.retried)]), [['done', false], ['done', true]], '텀블러는 다시 해 보기로 올렸다');
  assert.deepEqual(env.errors, []);
});

test('작성 화면을 직접 열어도, 별점을 누르면 추가 질문까지 별점에 맞춰 답하고 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/review/write?item=m6&mode=page`);
  const four = ui(page, '.bar [data-rate="4"]');
  await four.waitFor({ timeout: 15000 });
  await four.click();
  await until(() => env.demo.state.received.length === 1, 20000, '등록');
  const [r] = env.demo.state.received;
  assert.deepEqual([r.item, r.rating, r.answers], ['m6', 4, ['잘 맞아요']]);
  assert.deepEqual(env.errors, []);
});

test('실제 네이버처럼 동그라미 세 개로 고르는 질문이 여럿이고 다음 질문이 늦게 나와도, 모두 별점에 맞는 답(5점은 가장 좋은 답)을 고르고 (선택) 칸은 두고 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/review/write?item=m1&mode=page&form=scale`);
  const five = ui(page, '.bar [data-rate="5"]');
  await five.waitFor({ timeout: 15000 });
  await five.click();
  await until(() => env.demo.state.received.length === 1, 30000, '등록');
  const [r] = env.demo.state.received;
  assert.deepEqual([r.item, r.rating, r.answers], ['m1', 5, ['촉촉해요', '아주좋아요', '아주만족해요']]);
  assert.equal(r.extra, false, "'(선택)'인 피부 타입·관심사 칸은 누르지 않는다");
  assert.deepEqual(env.errors, []);
});

test('끝내 못 찾은 상품은 이유와 함께 요약에 남기고, [못 올린 N개 다시 하기]로 다시 해 볼 수 있다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const { page } = env;
  await page.goto(`${env.demo.url}/m/naver/history?mode=page`);
  const go = await pickAndGo(page, [['고구마', 5], ['이어폰', 4]], { expectRows: 3 });
  await go.click();
  env.demo.state.reviewed.add('m2'); // 그사이 다른 곳에서 이어폰 리뷰를 써 버림 → 목록에서 리뷰쓰기 버튼이 없어진다
  assert.match(await summary(page, 120000), /2개 중 1개/);
  assert.match(await textOf(ui(page, '.row:has-text("이어폰") .st')), /못 올림 · 목록에서 이 상품을 찾지 못했어요/);
  assert.equal(env.queue().items[1].retried, true, '끝나기 전에 한 번은 저절로 다시 찾아본다');
  const retry = ui(page, '[data-act="retry"]');
  assert.equal(await retry.innerText(), '못 올린 1개 다시 하기');
  await retry.click();
  await until(async () => (await ui(page, '[data-summary]').count()) === 0, 10000, '요약 창이 닫힘');
  assert.match(await summary(page, 90000), /2개 중 1개/);
  assert.deepEqual(env.received(), [['m1', 5, 'page']]);
  assert.deepEqual(env.errors, []);
});
