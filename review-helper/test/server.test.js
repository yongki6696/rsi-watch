// 서버 보안·API 검사 (브라우저는 띄우지 않는다)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createApp } from '../lib/app.js';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'rh-app-'));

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
