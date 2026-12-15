// 끝에서 끝까지 테스트: 실제 Workers 런타임(wrangler dev, 로컬 D1) + 가짜 쿠팡 파트너스 API + 가짜 푸시 서버
// 실제 쿠팡에는 접속하지 않는다.   실행: npm run test:e2e
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startFakePartners, makeSubscriptionKeys, decryptPush, makeVapidKeys } from '../test/helpers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fake; let pushSrv; let dev; let base; let stateDir; let subKeys; let devLog = '';
const pushes = [];
const ADMIN = 'e2e-admin-token-0123456789';

function freePort() {
  return new Promise((r) => { const s = http.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => r(port)); }); });
}
async function waitFor(fn, ms, label) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(300); }
  throw new Error(`${label} 시간 초과\n${devLog.slice(-2000)}`);
}
async function call(method, p, { token, body, headers = {} } = {}) {
  const res = await fetch(base + p, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

before(async () => {
  fake = await startFakePartners({
    catalog: {
      7335597976: { name: '탐사 샘물 2L 12개', price: 9900, keywords: ['샘물', '생수'], itemId: '1', vid: '2' },
      7000000002: { name: '다른 생수 2L 6개', price: 5900, keywords: ['생수'] },
    },
  });
  subKeys = await makeSubscriptionKeys();
  pushSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      try { pushes.push({ path: req.url, auth: req.headers.authorization, payload: JSON.parse((await decryptPush(Buffer.concat(chunks), subKeys)).text) }); } catch (e) { pushes.push({ error: e.message }); }
      res.writeHead(201); res.end();
    });
  });
  await new Promise((r) => pushSrv.listen(0, '127.0.0.1', r));
  const vapid = await makeVapidKeys();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'radar-e2e-'));
  const vars = {
    COUPANG_ACCESS_KEY: fake.accessKey,
    COUPANG_SECRET_KEY: fake.secretKey,
    COUPANG_API_BASE: fake.base,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'mailto:e2e@example.com',
    ADMIN_TOKEN: ADMIN,
    ALLOW_INSECURE_PUSH: '1',
  };
  const bin = path.join(ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const args = [bin, 'dev', '--port', String(port), '--ip', '127.0.0.1', '--persist-to', stateDir, ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])];
  // 자식(workerd)까지 한 번에 끌 수 있게 별도 프로세스 그룹으로 띄운다
  dev = spawn(process.execPath, args, { cwd: ROOT, env: { ...process.env, WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  dev.stdout.on('data', (d) => { devLog += d; });
  dev.stderr.on('data', (d) => { devLog += d; });
  await waitFor(async () => (await fetch(`${base}/api/config`)).ok, 60000, 'wrangler dev 시작');
});

after(async () => {
  if (dev && dev.exitCode === null) {
    const exited = new Promise((r) => dev.once('exit', r));
    try { if (process.platform === 'win32') dev.kill(); else process.kill(-dev.pid, 'SIGTERM'); } catch { /* 이미 종료 */ }
    await Promise.race([exited, sleep(5000)]);
    try { if (process.platform !== 'win32') process.kill(-dev.pid, 'SIGKILL'); } catch { /* 종료됨 */ }
  }
  if (fake) fake.srv.close();
  if (pushSrv) pushSrv.close();
  if (stateDir) fs.rmSync(stateDir, { recursive: true, force: true });
});

let token; let watchId;

test('실제 런타임: 설정과 화면 파일', async () => {
  const cfg = await call('GET', '/api/config');
  assert.equal(cfg.data.mode, 'live');
  assert.equal(cfg.data.push, true);
  const page = await fetch(`${base}/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /쿠팡 가격추적/);
  const share = await fetch(`${base}/share?text=abc`);
  assert.equal(share.status, 200, '공유 받기 주소도 앱 화면으로');
  assert.match(share.headers.get('content-type'), /text\/html/);
  const sw = await fetch(`${base}/sw.js`);
  assert.match(sw.headers.get('content-type'), /javascript/);
  const missing = await call('GET', '/api/nope');
  assert.equal(missing.status, 404);
});

test('실제 런타임: 공유 문구로 찾기 → 서명된 쿠팡 API 호출 → 등록', async () => {
  token = (await call('POST', '/api/session', { body: {} })).data.token;
  assert.ok(token);
  const r = await call('POST', '/api/resolve', { token, body: { text: '[쿠팡] 탐사 샘물 2L 12개 https://www.coupang.com/vp/products/7335597976?itemId=1&vendorItemId=2' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.match.price, 9900);
  const searchCall = fake.calls.find((c) => c.path.endsWith('/products/search'));
  assert.ok(searchCall, '쿠팡 API 를 불렀다');
  assert.equal(searchCall.query.keyword, '탐사 샘물 2L 12개');
  const w = await call('POST', '/api/watches', { token, body: { kind: 'product', productId: '7335597976', keyword: r.data.keyword, targetPrice: 9000 } });
  assert.equal(w.status, 201, JSON.stringify(w.data));
  watchId = w.data.watch.id;
  assert.equal(w.data.watch.price, 9900);
  const sub = await call('POST', '/api/push/subscribe', { token, body: { endpoint: `http://127.0.0.1:${pushSrv.address().port}/push/e2e`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  await call('PATCH', '/api/me', { token, body: { nightOk: true } });
});

test('실제 런타임: 가격이 목표가 아래로 → 기록 + 암호화된 푸시 도착', async () => {
  fake.state.catalog[7335597976].price = 8800;
  const run = await call('POST', '/api/admin/run', { body: { force: true }, headers: { 'X-Admin-Token': ADMIN } });
  assert.equal(run.status, 200, JSON.stringify(run.data));
  assert.equal(run.data.changes, 1, JSON.stringify(run.data));
  assert.equal(run.data.sent, 1, JSON.stringify(run.data));
  const p = pushes.at(-1);
  assert.equal(p.path, '/push/e2e');
  assert.match(p.auth, /^vapid t=/);
  assert.equal(p.payload.title, '🎯 목표가 도달 · 8,800원');
  assert.equal(p.payload.url, `/#/w/${watchId}`);
  const d = await call('GET', `/api/watches/${watchId}`, { token });
  assert.deepEqual(d.data.watch.history.map((x) => x.p), [9900, 8800]);
  // 받은 알림 (실제 D1 에서 json_each 로 넣고 지금 가격과 함께 읽기)
  assert.equal((await call('GET', '/api/me', { token })).data.user.unread, 1);
  const box = await call('GET', '/api/alerts', { token });
  assert.equal(box.status, 200, JSON.stringify(box.data));
  assert.equal(box.data.alerts.length, 1);
  assert.equal(box.data.alerts[0].label, '🎯 목표가 도달');
  assert.equal(box.data.alerts[0].nowPrice, 8800);
  assert.equal(box.data.alerts[0].watchId, watchId);
  assert.equal((await call('GET', '/api/me', { token })).data.user.unread, 0);
  // 알림 규칙 바꾸기 (새로 더한 열)
  const rule = await call('PATCH', `/api/watches/${watchId}`, { token, body: { alertRule: 'pct10' } });
  assert.equal(rule.status, 200, JSON.stringify(rule.data));
  assert.equal(rule.data.watch.alertRule, 'pct10');
});

test('실제 런타임: 예약 실행(cron) 처리기와 관리자 현황', async () => {
  const before = (await call('GET', '/api/admin/stats', { headers: { 'X-Admin-Token': ADMIN } })).data;
  const res = await fetch(`${base}/cdn-cgi/local/scheduled?cron=*/10+*+*+*+*`);
  assert.equal(res.status, 200);
  const after = await waitFor(async () => {
    const s = (await call('GET', '/api/admin/stats', { headers: { 'X-Admin-Token': ADMIN } })).data;
    return s.lastRun && (!before.lastRun || s.lastRun.at > before.lastRun.at) ? s : null;
  }, 15000, 'cron 실행');
  assert.equal(after.mode, 'live');
  assert.equal(after.users, 1);
  assert.equal(after.watches, 1);
  assert.equal(after.devices, 1);
  assert.ok(after.apiCallsLastHour >= 2 && after.apiCallsLastHour <= after.apiHourlyLimit);
  // 정리하지 않는 실행에서 평소 가격을 계산해 둔다 (실제 D1 의 CROSS JOIN·UPSERT)
  assert.equal(after.lastRun.stats, 1, JSON.stringify(after.lastRun));
  const me = await call('GET', '/api/me', { token });
  assert.equal(me.data.watches[0].priceStats.low30, 8800, JSON.stringify(me.data.watches[0].priceStats));
  assert.equal(me.data.watches[0].priceStats.high30, 9900);
  const drops = await call('GET', '/api/feed?key=drops', { token });
  assert.equal(drops.status, 200, JSON.stringify(drops.data));
  assert.equal(drops.data.items.length, 1, '내가 추적하는 상품은 나에게 보인다');
  assert.equal(drops.data.items[0].mine, true);
  assert.equal(drops.data.items[0].recentDrop, 11);
  assert.equal((await call('GET', '/api/feed?key=drops')).data.items.length, 0, '한 명만 추적하는 상품은 남에게 보이지 않는다');
  const denied = await call('GET', '/api/admin/stats', { headers: { 'X-Admin-Token': 'nope' } });
  assert.equal(denied.status, 403);
});

test('실제 런타임: 특가 목록은 파트너스 링크', async () => {
  const f = await call('GET', '/api/feed?key=goldbox');
  assert.equal(f.status, 200, JSON.stringify(f.data));
  assert.ok(f.data.items.length > 0);
  assert.match(f.data.items[0].url, /link\.coupang\.com/);
});

test('실제 런타임: 문의·대화방 (실제 D1 의 UNIQUE·RETURNING·json_each, 운영자 답글 푸시)', async () => {
  const tk = async () => (await call('POST', '/api/session', { body: {} })).data.token;
  const [a, b, c] = [await tk(), await tk(), await tk()];
  // 같은 대화명을 동시에 정해도 한 사람만 (대소문자만 다른 이름도 같은 이름)
  const both = await Promise.all([
    call('POST', '/api/chat/profile', { token: a, body: { nick: 'Haru' } }),
    call('POST', '/api/chat/profile', { token: b, body: { nick: 'haru' } }),
  ]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], JSON.stringify(both.map((r) => r.data)));
  const [winner, loser] = both[0].status === 200 ? [a, b] : [b, a];
  assert.equal((await call('POST', '/api/chat/profile', { token: loser, body: { nick: '봄비' } })).status, 200);
  assert.equal((await call('POST', '/api/chat/profile', { token: c, body: { nick: '가게주인' } })).status, 200);
  // 운영자 지정 (관리자 토큰)
  const op = await call('POST', '/api/admin/chat', { body: { nick: '가게주인', role: 'admin' }, headers: { 'X-Admin-Token': ADMIN } });
  assert.equal(op.status, 200, JSON.stringify(op.data));
  // 글쓰기 → 다른 사람은 새 글만 받아 간다
  const m1 = await call('POST', '/api/chat', { token: winner, body: { text: '알림이 안 와요' } });
  assert.equal(m1.status, 201, JSON.stringify(m1.data));
  const first = await call('GET', '/api/chat', { token: c });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.deepEqual(first.data.messages.map((x) => [x.nick, x.body, x.mine]), [[both[0].status === 200 ? 'Haru' : 'haru', '알림이 안 와요', false]]);
  assert.equal(first.data.me.admin, true);
  // 운영자가 @대화명 으로 답하면 그 사람 기기로 푸시
  await call('POST', '/api/push/subscribe', { token: winner, body: { endpoint: `http://127.0.0.1:${pushSrv.address().port}/push/chat`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  await call('PATCH', '/api/me', { token: winner, body: { nightOk: true } });
  const nick = first.data.messages[0].nick;
  const reply = await call('POST', '/api/chat', { token: c, body: { text: `@${nick}님 설정에서 알림을 다시 켜 보세요` } });
  assert.equal(reply.status, 201, JSON.stringify(reply.data));
  const p = await waitFor(async () => pushes.find((x) => x.path === '/push/chat'), 10000, '답글 푸시');
  assert.equal(p.payload.title, '💬 운영자가 답했어요');
  assert.equal(p.payload.url, '/#/chat');
  const news = await call('GET', `/api/chat?after=${m1.data.message.id}&delv=${first.data.delv}`, { token: winner });
  assert.deepEqual(news.data.messages.map((x) => [x.nick, x.admin]), [['가게주인', true]]);
  assert.equal((await call('GET', '/api/me', { token: winner })).data.user.chatLast, reply.data.message.id);
  // 지우기·차단
  const m2 = await call('POST', '/api/chat', { token: loser, body: { text: '광고글' } });
  assert.equal((await call('DELETE', `/api/chat/${m2.data.message.id}`, { token: winner })).status, 403);
  const blk = await call('POST', `/api/chat/${m2.data.message.id}/block`, { token: c });
  assert.equal(blk.status, 200, JSON.stringify(blk.data));
  assert.equal(blk.data.removed, 1);
  assert.equal((await call('POST', '/api/chat', { token: loser, body: { text: '다시' } })).status, 403);
  const gone = await call('GET', `/api/chat?after=${reply.data.message.id}&delv=${news.data.delv}`, { token: winner });
  assert.deepEqual(gone.data.deleted, [m2.data.message.id]);
  // 탈퇴하면 대화명과 글이 지워진다
  assert.equal((await call('DELETE', '/api/me', { token: winner })).status, 200);
  const after = await call('GET', '/api/chat', { token: c });
  assert.deepEqual(after.data.messages.map((x) => x.nick), ['가게주인']);
  for (const t of [loser, c]) await call('DELETE', '/api/me', { token: t });
});
