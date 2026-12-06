// 서버 보안·API 검사 (브라우저는 띄우지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../lib/app.js';
import { demoPlatforms } from '../lib/platforms.js';
import { itemIdFor } from '../lib/store.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rh-app-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitIdle(app, ms = 10000) {
  const end = Date.now() + ms;
  while (app.jobs.hasActive()) {
    if (Date.now() > end) throw new Error('작업이 끝나지 않았어요');
    await sleep(50);
  }
}

/** fetch는 Host 머리글을 못 바꿔서 http로 직접 보낸다. */
function raw(app, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: app.port, method, path: p, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* 글자 응답 */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const J = (obj, extra = {}) => ({
  headers: { 'Content-Type': 'application/json', 'x-rh': '1', ...extra },
  body: JSON.stringify(obj),
});

test('다른 기기(PIN 필요)로 접속하는 경우', async (t) => {
  const app = await createApp({ dataDir: tmpDir(), port: 0, host: '127.0.0.1', trustLoopback: false, log: () => {} });
  t.after(() => app.close());

  await t.test('화면 파일은 PIN 없이, 데이터는 PIN이 있어야', async () => {
    const page = await raw(app, { path: '/' });
    assert.equal(page.status, 200);
    assert.match(page.text, /리뷰 도우미/);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.equal(page.headers['x-frame-options'], 'DENY');
    const st = await raw(app, { path: '/api/state' });
    assert.equal(st.status, 401);
    assert.equal(st.json.needPin, true);
    const ev = await raw(app, { path: '/api/events' });
    assert.equal(ev.status, 401);
  });

  await t.test('PIN이 맞으면 쿠키를 받고 그다음부터 쓸 수 있다', async () => {
    const r = await raw(app, { method: 'POST', path: '/api/auth', ...J({ pin: app.store.pin }) });
    assert.equal(r.status, 200);
    const cookie = r.headers['set-cookie'][0];
    assert.match(cookie, /rh_token=[\w-]+;.*HttpOnly;.*SameSite=Strict/);
    const token = cookie.split(';')[0];
    const st = await raw(app, { path: '/api/state', headers: { Cookie: token } });
    assert.equal(st.status, 200);
    assert.equal(st.json.local, false);
    assert.equal(st.json.phone, null, '다른 기기에는 PIN을 보여 주지 않는다');
    const reset = await raw(app, { method: 'POST', path: '/api/pin/reset', headers: { 'x-rh': '1', Cookie: token } });
    assert.equal(reset.status, 403, 'PIN 바꾸기는 PC에서만');
  });

  await t.test('틀린 PIN을 계속 넣으면 잠시 막는다', async () => {
    const wrong = app.store.pin === '000000' ? '111111' : '000000';
    for (let i = 0; i < 5; i++) {
      const r = await raw(app, { method: 'POST', path: '/api/auth', ...J({ pin: wrong }) });
      assert.equal(r.status, 401);
    }
    const blocked = await raw(app, { method: 'POST', path: '/api/auth', ...J({ pin: app.store.pin }) });
    assert.equal(blocked.status, 429);
  });
});

test('이 PC에서 접속하는 경우와 요청 검사', async (t) => {
  const app = await createApp({ dataDir: tmpDir(), port: 0, host: '127.0.0.1', log: () => {} });
  t.after(() => app.close());

  await t.test('PIN 없이 상태를 받고, 휴대폰 접속 정보도 받는다', async () => {
    const st = await raw(app, { path: '/api/state' });
    assert.equal(st.status, 200);
    assert.equal(st.json.local, true);
    assert.equal(st.json.phone.pin, app.store.pin);
    assert.equal(st.json.tags.find((x) => x.id === 'fast').opp, 'slow');
  });

  await t.test('localhost·IP가 아닌 주소(DNS 바꿔치기)는 거절', async () => {
    const r = await raw(app, { path: '/api/state', headers: { Host: 'evil.example.com' } });
    assert.equal(r.status, 421);
    const ok = await raw(app, { path: '/api/state', headers: { Host: `localhost:${app.port}` } });
    assert.equal(ok.status, 200);
  });

  await t.test('바꾸는 요청은 화면 머리글·같은 출처·JSON이어야', async () => {
    const noHeader = await raw(app, { method: 'PUT', path: '/api/settings', headers: { 'Content-Type': 'application/json' }, body: '{"autoSubmit":false}' });
    assert.equal(noHeader.status, 403);
    const crossOrigin = await raw(app, { method: 'PUT', path: '/api/settings', ...J({ autoSubmit: false }, { Origin: 'http://evil.example.com' }) });
    assert.equal(crossOrigin.status, 403);
    const form = await raw(app, { method: 'PUT', path: '/api/settings', headers: { 'Content-Type': 'text/plain', 'x-rh': '1' }, body: '{"autoSubmit":false}' });
    assert.equal(form.status, 415);
    const good = await raw(app, { method: 'PUT', path: '/api/settings', ...J({ autoSubmit: false }, { Origin: `http://127.0.0.1:${app.port}` }) });
    assert.equal(good.status, 200);
    assert.equal(good.json.settings.autoSubmit, false);
  });

  await t.test('폴더 밖 파일은 못 읽는다', async () => {
    const r = await raw(app, { path: '/..%2f..%2fpackage.json' });
    assert.ok([403, 404].includes(r.status));
    const r2 = await raw(app, { path: '/api/photos/naver-abc/..%2f..%2fdb.json' });
    assert.equal(r2.status, 404);
  });

  await t.test('항목 API: 글 만들기, 사진 올리기·빼기, 건너뛰기', async () => {
    app.store.applyScan('naver', [{ key: 'k1', name: '테스트 상품', option: '', date: '', image: '', href: '', kind: '리뷰쓰기' }], 'http://127.0.0.1/list');
    const id = app.store.items()[0].id;

    const noRating = await raw(app, { method: 'POST', path: `/api/items/${id}/draft`, ...J({ tags: ['fast'] }) });
    assert.equal(noRating.status, 400);
    const d = await raw(app, { method: 'POST', path: `/api/items/${id}/draft`, ...J({ rating: 4, tags: ['fast', 'bogus'], memo: '튼튼해요' }) });
    assert.equal(d.status, 200);
    assert.equal(d.json.source, 'template');
    assert.match(d.json.text, /튼튼해요/);
    assert.deepEqual(app.store.getItem(id).draft.tags, ['fast']);

    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.from([0xff, 0xe1, 0x00, 0x10]), Buffer.from('Exif\0\0GPS-HOME'), Buffer.from([0xff, 0xda, 0x00, 0x04, 0x01, 0x02]), Buffer.from('DATA'), Buffer.from([0xff, 0xd9])]);
    const up = await raw(app, { method: 'POST', path: `/api/items/${id}/photos`, headers: { 'Content-Type': 'image/jpeg', 'x-rh': '1' }, body: jpeg });
    assert.equal(up.status, 201);
    const name = up.json.name;
    const saved = fs.readFileSync(path.join(app.dirs.photos, id, name));
    assert.ok(!saved.toString('latin1').includes('GPS-HOME'), '저장된 사진에 위치 정보가 없어야');
    const got = await raw(app, { path: `/api/photos/${id}/${name}` });
    assert.equal(got.status, 200);
    assert.equal(got.headers['content-type'], 'image/jpeg');

    const notImage = await raw(app, { method: 'POST', path: `/api/items/${id}/photos`, headers: { 'Content-Type': 'image/jpeg', 'x-rh': '1' }, body: Buffer.from('hello') });
    assert.equal(notImage.status, 400);

    const del = await raw(app, { method: 'DELETE', path: `/api/items/${id}/photos/${name}`, headers: { 'x-rh': '1' } });
    assert.equal(del.status, 200);
    assert.deepEqual(app.store.getItem(id).draft.photos, []);
    assert.ok(!fs.existsSync(path.join(app.dirs.photos, id, name)));

    const short = await raw(app, { method: 'POST', path: `/api/items/${id}/post`, ...J({ rating: 4, text: '짧아요' }) });
    assert.equal(short.status, 400);

    const skip = await raw(app, { method: 'PUT', path: `/api/items/${id}`, ...J({ status: 'skipped' }) });
    assert.equal(skip.json.item.status, 'skipped');
    const back = await raw(app, { method: 'PUT', path: `/api/items/${id}`, ...J({ status: 'done' }) });
    assert.equal(back.json.item.status, 'skipped', '화면에서는 skipped/pending만 바꿀 수 있다');
  });
});

// 브라우저가 없는 경로를 줘서 작업은 바로 실패하게 하고(실제 사이트에 접속하지 않음), 고르는 규칙만 본다.
test('한 번에 등록과 "쿠팡도 찾기" (브라우저 없이)', async (t) => {
  const app = await createApp({
    dataDir: tmpDir(),
    port: 0,
    host: '127.0.0.1',
    browserPath: path.join(tmpDir(), 'no-such-chrome'),
    platforms: demoPlatforms('http://127.0.0.1:9'),
    batchGapMs: [0, 0],
    log: () => {},
  });
  t.after(() => app.close());

  await t.test('[작성할 리뷰 찾기]는 기본으로 네이버만, 설정을 켜면 쿠팡도 찾는다', async () => {
    assert.equal(app.store.settings.scanCoupang, false);
    const a = await raw(app, { method: 'POST', path: '/api/scan', ...J({ platform: 'all' }) });
    assert.equal(a.status, 202);
    assert.deepEqual(a.json.jobs.map((j) => j.platform), ['naver']);
    const one = await raw(app, { method: 'POST', path: '/api/scan', ...J({ platform: 'coupang' }) });
    assert.deepEqual(one.json.jobs.map((j) => j.platform), ['coupang'], '쿠팡만 콕 집어 찾는 건 된다');
    await raw(app, { method: 'PUT', path: '/api/settings', ...J({ scanCoupang: true }) });
    const b = await raw(app, { method: 'POST', path: '/api/scan', ...J({ platform: 'all' }) });
    assert.deepEqual(b.json.jobs.map((j) => j.platform), ['naver', 'coupang']);
    await waitIdle(app);
  });

  await t.test('올릴 수 없는 상품은 빼고, 하나도 없으면 아무것도 바꾸지 않는다', async () => {
    app.store.applyScan('naver', ['a', 'b', 'c'].map((k) => ({ key: k, name: `상품 ${k}`, option: '', date: '', image: '', href: '', kind: '리뷰쓰기' })), 'http://127.0.0.1:9/naver/orders');
    const [a, b, c] = ['a', 'b', 'c'].map((k) => itemIdFor('naver', k));
    app.store.updateItem(c, { status: 'skipped' });
    app.store.updateItem(b, { draft: { rating: 3, text: '리뷰 쓰기 창에서 직접 고쳐 쓴 글이에요.' } });

    const none = await raw(app, {
      method: 'POST',
      path: '/api/batch-post',
      ...J({ items: [{ id: a, rating: 0 }, { id: a, rating: 9 }, { id: c, rating: 5 }, { id: 'naver-zzz', rating: 5 }, { id: '../db', rating: 5 }] }),
    });
    assert.equal(none.status, 400);
    assert.equal(app.store.getItem(a).draft.rating, 0, '거절하면 별점도 그대로');
    const bad = await raw(app, { method: 'POST', path: '/api/batch-post', ...J({ items: 'all' }) });
    assert.equal(bad.status, 400);

    // 앞에 끝나지 않는 작업을 하나 두어, 한 번에 등록한 상품들이 차례를 기다리게 한다.
    let release;
    const holding = new Promise((r) => { release = r; });
    app.jobs.add('scan', { title: '앞 작업' }, () => holding);

    const ok = await raw(app, { method: 'POST', path: '/api/batch-post', ...J({ items: [{ id: a, rating: 5 }, { id: b, rating: 3 }, { id: c, rating: 5 }] }) });
    assert.equal(ok.status, 202);
    assert.deepEqual(ok.json.jobs.map((j) => j.itemId), [a, b]);
    assert.equal(ok.json.skipped, 1);
    assert.equal(app.store.getItem(a).draft.rating, 5);
    const again = await raw(app, { method: 'POST', path: '/api/batch-post', ...J({ items: [{ id: a, rating: 5 }] }) });
    assert.equal(again.status, 400, '이미 차례를 기다리는 상품은 또 넣지 않는다');
    const edit = await raw(app, { method: 'PUT', path: `/api/items/${b}`, ...J({ draft: { text: '바꾸려는 글' } }) });
    assert.equal(edit.status, 409, '차례를 기다리는 동안에는 글을 못 바꾼다');

    release();
    await waitIdle(app);
    const ja = app.jobs.list().find((j) => j.id === ok.json.jobs[0].id);
    const jb = app.jobs.list().find((j) => j.id === ok.json.jobs[1].id);
    assert.equal(ja.state, 'failed');
    assert.equal(ja.error.code, 'browser');
    assert.equal(app.store.getItem(a).status, 'error');
    const textA = app.store.getItem(a).draft.text;
    assert.ok(textA.length >= 20, '별점에 맞춰 글을 만들어 둔다');
    assert.equal(jb.state, 'canceled', '브라우저를 못 열면 남은 상품은 멈춘다');
    assert.match(jb.message, /멈췄어요/);
    assert.equal(app.store.getItem(b).status, 'pending');
    assert.equal(app.store.getItem(b).draft.text, '리뷰 쓰기 창에서 직접 고쳐 쓴 글이에요.', '써 둔 글은 그대로 둔다');
  });

  await t.test('남은 등록 모두 취소', async () => {
    const r = await raw(app, { method: 'POST', path: '/api/jobs/cancel-posts', headers: { 'x-rh': '1' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.canceled, 0);
  });
});
