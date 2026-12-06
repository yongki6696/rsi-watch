// 끝에서 끝까지 테스트: 이 PC 안에 "가짜 네이버"를 띄우고, 실제 서버 + 실제 브라우저(크롬)로 확인한다.
// 실제 네이버에는 접속하지 않는다.
//   실행: npm run test:e2e
//   크롬 경로를 직접 줄 때: RH_BROWSER_PATH=/path/to/chrome npm run test:e2e
//   화면이 보이게 하려면: RH_BROWSER_ARGS=" " (기본은 창 없이 실행)
//   README용 화면 사진을 새로 찍으려면: RH_SHOTS=1
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createApp } from '../lib/app.js';
import { startDemoSites } from '../lib/demo-sites.js';
import { demoPlatforms } from '../lib/platforms.js';
import { findBrowser } from '../lib/browser.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BROWSER = process.env.RH_BROWSER_PATH || findBrowser('');
const ARGS = process.env.RH_BROWSER_ARGS !== undefined
  ? process.env.RH_BROWSER_ARGS.split(/\s+/).filter(Boolean)
  : ['--headless=new'];
const SKIP = BROWSER ? false : '크롬이나 엣지를 찾지 못해서 건너뜀 (RH_BROWSER_PATH로 경로를 줄 수 있어요)';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rh-e2e-'));
const T = { timeout: 180000, skip: SKIP };
// 링크로 된 [리뷰 작성하기] → 같은 탭 작성 화면, 필수 설문, 한줄 요약이 있는 가짜 스토어 화면
const STORE = (base) => demoPlatforms(base, { naverCandidates: [`${base}/naver/store/orders`] });

async function setup({ requireLogin, platforms, appOpts = {} } = {}) {
  const demo = await startDemoSites({ requireLogin });
  const app = await createApp({
    dataDir: tmp(),
    port: 0,
    host: '127.0.0.1',
    browserPath: BROWSER,
    browserArgs: ARGS,
    demoSites: demo,
    platforms: platforms ? platforms(demo.url) : undefined,
    batchGapMs: [100, 300],
    log: () => {},
    ...appOpts,
  });
  const api = async (method, p, body, type) => {
    const headers = { 'x-rh': '1' };
    let payload;
    if (Buffer.isBuffer(body)) { payload = body; headers['Content-Type'] = type || 'image/jpeg'; } else if (body !== undefined) { payload = JSON.stringify(body); headers['Content-Type'] = 'application/json'; }
    const res = await fetch(app.url + p, { method, headers, body: payload });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${method} ${p} → ${res.status} ${data.error || ''}`);
    return data;
  };
  return { demo, app, api, close: async () => { await app.close(); await demo.close(); } };
}

/** 작업이 끝날 때까지 기다린다. 기다리는 단계가 오면 handlers[종류](job)를 부른다. */
async function finish(api, jobId, handlers = {}, timeoutMs = 120000) {
  const seen = new Set();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { jobs } = await api('GET', '/api/state');
    const j = jobs.find((x) => x.id === jobId);
    if (!j) throw new Error('작업이 없어요');
    if (['done', 'failed', 'canceled'].includes(j.state)) return j;
    if (j.state === 'waiting' && j.wait && !seen.has(j.wait.since)) {
      seen.add(j.wait.since);
      const h = handlers[j.wait.kind];
      if (!h) throw new Error(`예상하지 못한 확인 단계: ${j.wait.kind} ${JSON.stringify(j.wait)}`);
      await h(j);
    }
    await sleep(250);
  }
  throw new Error('작업이 제때 끝나지 않았어요');
}

async function scan(api, platform, mode = 'auto') {
  const { jobs } = await api('POST', '/api/scan', { platform, mode });
  const out = [];
  for (const j of jobs) out.push(await finish(api, j.id));
  return out;
}

const itemNamed = async (api, re) => (await api('GET', '/api/state')).items.find((i) => re.test(i.name));

/** 브라우저의 탭 목록 (자동 조작 연결이 끊겨 있어도 볼 수 있다) */
const tabs = async (app, part = '') => (await app.browser.listTabs()).filter((p) => p.url.includes(part));

async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error('기다리던 상태가 되지 않았어요');
    await sleep(100);
  }
}

/** 진짜 JPEG를 만들고, 위치 정보처럼 보이는 EXIF 조각을 끼워 넣는다. */
async function makeJpeg(app, label) {
  const ctx = await app.browser.ensure();
  const p = await ctx.newPage();
  const dataUrl = await p.evaluate((text) => {
    const c = document.createElement('canvas');
    c.width = 480;
    c.height = 360;
    const g = c.getContext('2d');
    g.fillStyle = '#6a9f58';
    g.fillRect(0, 0, 480, 360);
    g.fillStyle = '#fff';
    g.font = 'bold 64px sans-serif';
    g.fillText(text, 60, 200);
    return c.toDataURL('image/jpeg', 0.9);
  }, label);
  await p.close();
  const jpg = Buffer.from(dataUrl.split(',')[1], 'base64');
  const exif = Buffer.from('Exif\0\0GPS-SECRET-37.5665N-126.9780E', 'latin1');
  const app1 = Buffer.alloc(4);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(exif.length + 2, 2);
  return Buffer.concat([jpg.subarray(0, 2), app1, exif, jpg.subarray(2)]);
}

test('목록 찾기: 첫 후보 주소가 없으면 다음 후보로, 찾은 주소는 기억한다', T, async (t) => {
  const env = await setup({ platforms: (base) => demoPlatforms(base, { naverCandidates: [`${base}/naver/missing`, `${base}/naver/orders`] }) });
  t.after(env.close);
  const [job] = await scan(env.api, 'naver');
  assert.equal(job.state, 'done', job.message);
  const st = await env.api('GET', '/api/state');
  const names = st.items.map((i) => i.name);
  assert.equal(st.items.length, 3, names.join(' / '));
  assert.ok(names.some((n) => /고구마/.test(n)));
  assert.ok(names.some((n) => /텀블러/.test(n)), '[더보기] 뒤에 숨은 상품도 찾아야');
  assert.ok(!names.some((n) => /이불/.test(n)), '이미 리뷰를 쓴 상품은 빼야');
  const tumbler = st.items.find((i) => /텀블러/.test(i.name));
  assert.equal(tumbler.kind, '한달사용 리뷰쓰기');
  assert.equal(st.items.find((i) => /고구마/.test(i.name)).option, '중량: 3kg / 1개');
  assert.equal(env.app.store.data.learned.naver, `${env.demo.url}/naver/orders`);

  const [again] = await scan(env.api, 'naver');
  assert.match(again.message, /3개/);
  assert.equal((await env.api('GET', '/api/state')).items.length, 3, '다시 찾아도 같은 상품이 두 번 생기면 안 된다');
});

test('로그인이 필요하면 알려 주고, 로그인한 뒤에는 찾는다', T, async (t) => {
  const env = await setup({ requireLogin: { naver: true } });
  t.after(env.close);
  const [job] = await scan(env.api, 'naver');
  assert.equal(job.state, 'failed');
  assert.deepEqual(job.error, { code: 'need_login', platform: 'naver' });
  assert.match(job.message, /로그인/);

  const login = await env.api('POST', '/api/login', { platform: 'naver' });
  assert.match(login.message, /로그인/, '화면에 띄울 안내 문구를 돌려준다');
  await sleep(500);
  assert.equal((await tabs(env.app, '/naver/login')).length, 1, '로그인 화면 탭은 하나만 (이미 열린 로그인 탭이 있으면 그걸 보여 준다)');
  assert.equal(env.app.browser.connected, false, '사용자가 로그인하는 동안에는 자동 조작 연결을 붙여 두지 않는다');

  env.demo.setLoggedIn('naver', true);
  const [ok] = await scan(env.api, 'naver');
  assert.equal(ok.state, 'done', ok.message);
  assert.equal((await env.api('GET', '/api/state')).items.length, 3);
});

test('네이버: 새 창(팝업) 작성 화면에 별점·글·사진 2장을 넣고 등록한다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  await scan(env.api, 'naver');
  const item = await itemNamed(env.api, /고구마/);

  const photo1 = await makeJpeg(env.app, 'PHOTO 1');
  const photo2 = await makeJpeg(env.app, 'PHOTO 2');
  const up1 = await env.api('POST', `/api/items/${item.id}/photos`, photo1);
  await env.api('POST', `/api/items/${item.id}/photos`, photo2);
  const saved = fs.readFileSync(path.join(env.app.dirs.photos, item.id, up1.name));
  assert.ok(!saved.toString('latin1').includes('GPS-SECRET'), '올린 사진에서 위치 정보를 지워야');

  const d = await env.api('POST', `/api/items/${item.id}/draft`, { rating: 4, tags: ['fresh', 'tasty', 'pack'], memo: '한입 크기라 먹기 편해요' });
  const { job } = await env.api('POST', `/api/items/${item.id}/post`, { rating: 4, text: d.text, summary: d.summary });
  const done = await finish(env.api, job.id);
  assert.equal(done.state, 'done', done.message);

  const got = env.demo.state.received;
  assert.equal(got.length, 1);
  assert.equal(got[0].site, 'naver');
  assert.equal(got[0].item, 'n1');
  assert.equal(got[0].rating, 4);
  assert.equal(got[0].content, d.text);
  assert.equal(got[0].photos.length, 2);
  assert.ok(got[0].photos.every((p) => p.type === 'image/jpeg' && p.size > 1000));

  const st = await env.api('GET', '/api/state');
  const after = st.items.find((i) => i.id === item.id);
  assert.equal(after.status, 'done');
  assert.equal(after.how, 'auto');
  assert.equal(st.historyCount, 1);
  assert.equal((await tabs(env.app, '/review/write')).length, 0, '작성 창은 닫혀야');

  await scan(env.api, 'naver');
  const st2 = await env.api('GET', '/api/state');
  assert.equal(st2.items.find((i) => i.id === item.id).status, 'done', '다시 찾아도 완료 상태는 그대로');
  assert.equal(st2.items.filter((i) => i.status === 'pending').length, 2);
});

test('스토어형 화면: 같은 탭 작성 화면, 필수 질문은 물어보고, 한줄 요약·사진은 한 장씩 올린다', T, async (t) => {
  const env = await setup({ platforms: STORE });
  t.after(env.close);
  await scan(env.api, 'naver');
  const item = await itemNamed(env.api, /양배추/);
  assert.ok(item.href, '링크로 된 리뷰 버튼은 주소를 기억해야');
  await env.api('POST', `/api/items/${item.id}/photos`, await makeJpeg(env.app, 'A'));
  await env.api('POST', `/api/items/${item.id}/photos`, await makeJpeg(env.app, 'B'));
  const d = await env.api('POST', `/api/items/${item.id}/draft`, { rating: 5, tags: ['fresh', 'value'], memo: '' });
  const { job } = await env.api('POST', `/api/items/${item.id}/post`, { rating: 5, text: d.text, summary: d.summary });

  let asked = null;
  const done = await finish(env.api, job.id, {
    questions: async (j) => {
      asked = j.wait.questions;
      const q = asked[0];
      await env.api('POST', `/api/jobs/${j.id}/respond`, { action: 'answer', answers: { [q.id]: q.options[1].id } });
    },
  });
  assert.equal(done.state, 'done', done.message);
  assert.equal(asked.length, 1, '같은 질문을 두 번 물으면 안 된다');
  assert.equal(asked[0].text, '맛은 어떤가요?');
  assert.equal(asked[0].required, true);
  assert.deepEqual(asked[0].options.map((o) => o.label), ['생각보다 맛있어요', '적당해요', '생각보다 별로예요']);

  const [got] = env.demo.state.received;
  assert.equal(got.site, 'store');
  assert.equal(got.rating, 5, '글자 없는 별(색만 바뀜)도 5점을 눌러야');
  assert.deepEqual(got.answers, ['적당해요']);
  assert.equal(got.summary, d.summary.slice(0, 30));
  assert.equal(got.content, d.text);
  assert.equal(got.photos.length, 2, '한 장씩 받는 사진 칸에도 두 장을 올려야');
});

test('자동으로 못 누르는 별점이면 PC에서 마무리하도록 넘기고, 등록되면 알아챈다', T, async (t) => {
  const env = await setup({ platforms: (base) => demoPlatforms(base, { naverCandidates: [`${base}/odd/orders`] }) });
  t.after(env.close);
  await scan(env.api, 'naver');
  const item = await itemNamed(env.api, /장바구니/);
  assert.ok(item, '역할(role=button)만 있는 리뷰 버튼도 찾아야');
  const text = '튼튼하고 많이 들어가서 장 볼 때 잘 쓰고 있어요.';
  const { job } = await env.api('POST', `/api/items/${item.id}/post`, { rating: 5, text, summary: '' });

  const done = await finish(env.api, job.id, {
    manual: async (j) => {
      assert.match(j.wait.reason, /별점/);
      assert.ok(j.wait.shot, '마무리할 화면 사진이 있어야');
      const shot = await fetch(`${env.app.url}/api/shots/${j.wait.shot}`);
      assert.equal(shot.status, 200);
      // 사용자가 PC 브라우저에서 직접 별점을 누르고 등록하는 흉내
      const page = env.app.browser.context.pages().find((p) => p.url().includes('/odd/orders'));
      page.on('dialog', (dlg) => dlg.accept().catch(() => {}));
      const box = await page.locator('#stars').boundingBox();
      await page.mouse.click(box.x + 34 * 4 + 17, box.y + 17);
      assert.equal(await page.locator('#t').inputValue(), text, '글은 미리 넣어 둬야');
      await page.locator('#go').click();
    },
  });
  assert.equal(done.state, 'done', done.message);
  const st = await env.api('GET', '/api/state');
  assert.equal(st.items.find((i) => i.id === item.id).how, 'manual');
  assert.equal(env.demo.state.received[0].rating, 5);
});

test('등록 전 확인에서 취소하면 올리지 않고, 자동 등록을 끄면 채우기만 한다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  await scan(env.api, 'naver');
  const item = await itemNamed(env.api, /이어폰/);
  await env.api('PUT', '/api/settings', { preview: 'always' });
  const text = '음질이 좋고 연결이 잘 돼요. 잘 쓰고 있어요.';

  const first = await env.api('POST', `/api/items/${item.id}/post`, { rating: 4, text, summary: '' });
  const canceled = await finish(env.api, first.job.id, {
    preview: async (j) => {
      assert.ok(j.wait.shot);
      const img = await fetch(`${env.app.url}/api/shots/${j.wait.shot}`);
      assert.equal(img.headers.get('content-type'), 'image/jpeg');
      await env.api('POST', `/api/jobs/${j.id}/respond`, { action: 'cancel' });
    },
  });
  assert.equal(canceled.state, 'canceled');
  assert.equal(env.demo.state.received.length, 0);
  assert.equal((await env.api('GET', '/api/state')).items.find((i) => i.id === item.id).status, 'pending');
  assert.equal((await tabs(env.app, '/review/write')).length, 0, '취소하면 작성 창도 닫아야');

  await env.api('PUT', '/api/settings', { preview: 'uncertain', autoSubmit: false });
  const second = await env.api('POST', `/api/items/${item.id}/post`, { rating: 4, text, summary: '' });
  const manual = await finish(env.api, second.job.id, {
    manual: async (j) => {
      assert.match(j.wait.reason, /직접|확인/);
      const popup = env.app.browser.context.pages().find((p) => p.url().includes('/naver/review/write'));
      assert.ok(popup, '작성 창이 열려 있어야');
      assert.equal(await popup.locator('#content').inputValue(), text);
      assert.equal(await popup.locator('.star_btn.on').count(), 4);
      await env.api('POST', `/api/jobs/${j.id}/respond`, { action: 'done' });
    },
  });
  assert.equal(manual.state, 'done');
  assert.equal((await env.api('GET', '/api/state')).items.find((i) => i.id === item.id).how, 'manual');
});

test('화면: 리뷰 쓰기 창에서 별점·느낌을 고르고 사진을 올려 등록한다', T, async (t) => {
  const env = await setup({ platforms: STORE });
  t.after(env.close);
  const ui = await chromium.launch({ executablePath: BROWSER, args: ['--no-sandbox'] });
  t.after(() => ui.close());
  const scale = process.env.RH_SHOTS ? 2 : 1;
  const page = await ui.newPage({ viewport: { width: 1000, height: 860 }, deviceScaleFactor: scale });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(env.app.url);
  await page.locator('#btnScan').click();
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 2, null, { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelector('#btnScan').disabled);

  const card = page.locator('.item', { hasText: '물티슈' });
  await card.locator('button', { hasText: '리뷰 쓰기' }).click();
  await page.locator('#editor[open]').waitFor();
  await page.locator('#edStars [data-star="4"]').click();
  await page.locator('#edGood .chip', { hasText: '가성비 좋아요' }).click();
  await page.locator('#edGood .chip', { hasText: '배송이 빨라요' }).click();
  await page.locator('#edBad .chip', { hasText: '배송이 느려요' }).click();
  assert.equal(await page.locator('#edGood .chip', { hasText: '배송이 빨라요' }).getAttribute('aria-pressed'), 'false', '반대 태그는 같이 못 고른다');
  await page.locator('#edMemo').fill('두께가 적당해서 아이 손 닦기 좋아요');
  await page.locator('#edGen').click();
  await page.waitForFunction(() => document.querySelector('#edText').value.length > 20);
  const text = await page.locator('#edText').inputValue();
  assert.match(text, /두께가 적당해서 아이 손 닦기 좋아요\./);

  const photoPath = path.join(tmp(), 'my-photo.jpg');
  fs.writeFileSync(photoPath, await makeJpeg(env.app, 'MINE'));
  await page.locator('#edFile').setInputFiles(photoPath);
  await page.waitForFunction(() => document.querySelectorAll('#edPhotos .ph img').length === 1);
  if (process.env.RH_SHOTS) await page.locator('#editor .sheet-inner').screenshot({ path: path.join(ROOT, 'docs', 'editor.png') });

  await page.locator('#edPost').click();
  await page.locator('#ask[open]').waitFor({ timeout: 60000 });
  assert.match(await page.locator('#askTitle').textContent(), /질문/);
  await page.locator('#ask .chip', { hasText: '적당해요' }).click();
  await page.locator('#askFoot button', { hasText: '다 골랐어요' }).click();
  await page.waitForFunction(() => document.querySelector('#cntDone').textContent === '1', null, { timeout: 60000 });
  await page.locator('.tabs [data-filter="done"]').click();
  await page.locator('.item', { hasText: '물티슈' }).waitFor();

  const [got] = env.demo.state.received;
  assert.equal(got.rating, 4);
  assert.equal(got.content, text);
  assert.deepEqual(got.answers, ['적당해요']);
  assert.equal(got.photos.length, 1);
  assert.deepEqual(errors, []);

  if (process.env.RH_SHOTS) {
    // 목록 사진(list.png)은 '한 번에 등록' 화면 테스트에서 찍는다.
    const phone = await ui.newPage({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await phone.goto(env.app.url);
    await phone.locator('.item').first().waitFor();
    await phone.locator('.item', { hasText: '양배추' }).locator('button', { hasText: '리뷰 쓰기' }).click();
    await phone.locator('#edStars [data-star="5"]').click();
    await phone.locator('#edGood .chip', { hasText: '맛있어요' }).click();
    await phone.locator('#edGood .chip', { hasText: '신선해요' }).click();
    await phone.waitForTimeout(300);
    await phone.screenshot({ path: path.join(ROOT, 'docs', 'phone.png') });
  }
});

test('목록을 못 찾으면, 무엇을 봤는지 진단 문구를 붙여 알려 준다', T, async (t) => {
  const env = await setup({ platforms: (base) => demoPlatforms(base, { naverCandidates: [`${base}/naver/plain`] }) });
  t.after(env.close);
  const [job] = await scan(env.api, 'naver');
  assert.equal(job.state, 'failed');
  assert.deepEqual(job.error, { code: 'list_not_found', platform: 'naver' });
  assert.match(job.message, /진단: 127\.0\.0\.1:\d+\/naver\/plain "구매내역/);
  assert.match(job.message, /'리뷰' 3곳/);
  assert.match(job.message, /리뷰쓰기\[버튼 아님\]/);
  assert.match(job.message, /리뷰작성 기간이 지났어요\[다른 버튼\]/);
  assert.match(job.message, /리뷰 관리\[다른 글\]/);
});

test('한 번에 등록: 별점만 골라 네이버 상품 여러 개를 차례로 올리고, 끝나면 연결을 끊는다', T, async (t) => {
  const env = await setup({ appOpts: { idleDetachMs: 300 } });
  t.after(env.close);
  await scan(env.api, 'naver');
  const items = (await env.api('GET', '/api/state')).items.filter((i) => i.status === 'pending');
  assert.equal(items.length, 3);
  // 고구마는 리뷰 쓰기 창에서 같은 별점(4점)으로 글을 써 뒀다 → 그 글을 그대로 쓴다
  const sweet = items.find((i) => /고구마/.test(i.name));
  const mine = '한입 크기라 아이 간식으로 좋아요. 잘 먹었어요.';
  await env.api('PUT', `/api/items/${sweet.id}`, { draft: { rating: 4, text: mine } });

  const { jobs, skipped } = await env.api('POST', '/api/batch-post', { items: items.map((i) => ({ id: i.id, rating: i.id === sweet.id ? 4 : 5 })) });
  assert.equal(jobs.length, 3);
  assert.equal(skipped, 0);
  for (const j of jobs) {
    const done = await finish(env.api, j.id); // 확인 단계가 오면 실패한다 (한 번에 등록은 기다리지 않아야)
    assert.equal(done.state, 'done', done.message);
  }

  const got = env.demo.state.received;
  assert.equal(got.length, 3);
  const n1 = got.find((r) => r.item === 'n1');
  assert.equal(n1.rating, 4);
  assert.equal(n1.content, mine, '써 둔 글은 그대로 올린다');
  const others = got.filter((r) => r.item !== 'n1');
  assert.deepEqual(others.map((r) => r.item).sort(), ['n2', 'n4'], '[더보기] 뒤에 있던 상품도 올린다');
  for (const r of others) {
    assert.equal(r.rating, 5);
    assert.ok(r.content.length >= 20, r.content);
  }
  const st = await env.api('GET', '/api/state');
  assert.ok(st.items.every((i) => i.status === 'done'));
  assert.equal(st.items.find((i) => i.id === sweet.id).draft.text, mine);
  assert.ok(st.items.filter((i) => i.id !== sweet.id).every((i) => i.draft.rating === 5 && i.draft.text.length >= 20), '만든 글은 기록해 둔다');

  // 목록 탭을 다시 쓰고(상품마다 새 탭을 열지 않음), 작성 창은 닫는다
  assert.equal((await tabs(env.app, '/naver/orders')).length, 1);
  assert.equal((await tabs(env.app, '/review/write')).length, 0);
  // 다 끝나면 잠시 뒤 자동 조작 연결을 끊는다 (크롬 창은 그대로)
  await waitFor(() => !env.app.browser.connected, 5000);
  assert.ok((await tabs(env.app)).length >= 1);
  assert.equal(env.app.browser.status().running, true);
});

test('한 번에 등록: 사이트가 묻는 필수 질문이 있으면 대신 답하지 않고 남겨 둔 채 다음 상품으로 넘어간다', T, async (t) => {
  const env = await setup({ platforms: STORE });
  t.after(env.close);
  await scan(env.api, 'naver');
  const items = (await env.api('GET', '/api/state')).items;
  assert.equal(items.length, 2);
  const { jobs } = await env.api('POST', '/api/batch-post', { items: items.map((i) => ({ id: i.id, rating: 5 })) });
  for (const j of jobs) {
    const done = await finish(env.api, j.id);
    assert.equal(done.state, 'failed');
    assert.equal(done.error.code, 'needs_user');
    assert.match(done.message, /필수 질문\("(맛은|두께는) 어떤가요\?"\)/);
  }
  assert.equal(env.demo.state.received.length, 0);
  for (const it of (await env.api('GET', '/api/state')).items) {
    assert.equal(it.status, 'error');
    assert.match(it.error, /\[다시 하기\]/);
  }
});

test('화면: 한 번에 등록 창에서 별점을 바꾸고 고른 상품만 올린다', T, async (t) => {
  const env = await setup();
  t.after(env.close);
  const ui = await chromium.launch({ executablePath: BROWSER, args: ['--no-sandbox'] });
  t.after(() => ui.close());
  const scale = process.env.RH_SHOTS ? 2 : 1;
  const page = await ui.newPage({ viewport: { width: 1000, height: 860 }, deviceScaleFactor: scale });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept().catch(() => {}));
  await page.goto(env.app.url);
  assert.equal(await page.locator('[data-login="coupang"]').count(), 0, '쿠팡 버튼은 없다');
  assert.equal(await page.locator('[data-login="naver"]').isVisible(), true);

  await page.locator('#btnScan').click();
  await page.waitForFunction(() => document.querySelectorAll('.item').length === 3, null, { timeout: 90000 });
  await page.waitForFunction(() => !document.querySelector('#btnScan').disabled);
  assert.equal(await page.locator('#btnBatch').textContent(), '한 번에 등록 (3개)');
  if (process.env.RH_SHOTS) {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(400); // 버튼 색이 바뀌는 효과가 끝난 뒤에 찍는다
    await page.screenshot({ path: path.join(ROOT, 'docs', 'list.png') });
  }

  await page.locator('#btnBatch').click();
  await page.locator('#batch[open]').waitFor();
  assert.equal(await page.locator('#batchList .batch-row').count(), 3);
  assert.equal(await page.locator('#batchList .mini-stars button.on').count(), 15, '처음에는 모두 5점');
  assert.equal(await page.locator('#batchGo').textContent(), '3개 등록하기');
  await page.locator('.batch-row', { hasText: '이어폰' }).locator('[data-star="4"]').click();
  assert.equal(await page.locator('.batch-row', { hasText: '이어폰' }).locator('.mini-stars button.on').count(), 4);
  await page.locator('.batch-row', { hasText: '텀블러' }).locator('input[type="checkbox"]').click();
  assert.equal(await page.locator('#batchGo').textContent(), '2개 등록하기');
  assert.equal(await page.locator('#batchAll').evaluate((el) => el.indeterminate), true);
  if (process.env.RH_SHOTS) await page.locator('#batch .sheet-inner').screenshot({ path: path.join(ROOT, 'docs', 'batch.png') });

  await page.locator('#batchGo').click();
  await page.locator('#batch').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.querySelector('#cntDone').textContent === '2', null, { timeout: 90000 });
  const got = env.demo.state.received.map((r) => [r.item, r.rating]).sort();
  assert.deepEqual(got, [['n1', 5], ['n2', 4]]);
  assert.equal(await page.locator('#btnBatch').textContent(), '한 번에 등록 (1개)', '뺀 상품은 남아 있다');
  assert.deepEqual(errors, []);
});
