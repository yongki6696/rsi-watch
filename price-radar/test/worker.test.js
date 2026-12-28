// Worker 를 Node 에서 직접 실행해 보는 통합 테스트
// (가짜 쿠팡 파트너스 API + 가짜 푸시 서버, DB 는 메모리 SQLite)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import worker from '../src/index.js';
import { runChecks, flushPending, budgetPlan, cronAllowance, checkCycles, quietWait, FEEDS } from '../src/checker.js';
import { Budget, makeApi } from '../src/coupang.js';
import { notifyAdmins, notifyMentioned } from '../src/chat.js';
import { countFirstVisit, ensureSchema } from '../src/db.js';
import { createD1, startFakePartners, makeSubscriptionKeys, decryptPush, makeVapidKeys, LINK_PAGE } from './helpers.js';
import { sha256Hex, kstDay, kstDayStart } from '../src/util.js';
import { clockText, retryAt } from '../public/time-words.js';

const HOUR = 3600 * 1000;
// 응답 뒤에 이어지는 일(ctx.waitUntil)을 모아 두었다가 settle() 로 끝날 때까지 기다린다
const waiting = [];
const ctx = { waitUntil: (p) => { waiting.push(p); } };
const settle = () => Promise.all(waiting.splice(0));
let fake; let pushSrv; const pushes = []; let pushBase; let vapid; let subKeys;

function nextKstHour(after, hour) {
  const kstNow = new Date(after + 9 * HOUR);
  let t = Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate(), hour) - 9 * HOUR;
  while (t <= after) t += 24 * HOUR;
  return t;
}

function makeEnv(extra = {}) {
  return {
    DB: createD1(),
    APP_NAME: '테스트 레이더',
    API_HOURLY_LIMIT: '20',
    CHECK_INTERVAL_MIN: '60',
    MAX_WATCHES_PER_USER: '5',
    COUPANG_ACCESS_KEY: fake.accessKey,
    COUPANG_SECRET_KEY: fake.secretKey,
    COUPANG_API_BASE: fake.base,
    VAPID_PUBLIC_KEY: vapid.publicKey,
    VAPID_PRIVATE_KEY: vapid.privateKey,
    VAPID_SUBJECT: 'https://radar.example',
    ALLOW_INSECURE_PUSH: '1',
    ADMIN_TOKEN: 'admin-token-for-tests-1234',
    ...extra,
    // 따로 정하지 않으면 처음부터 한도만큼 쓴다 (쿠팡이 받아 주는 수를 알아 가는 동작은 따로 시험한다)
    API_HOURLY_START: extra.API_HOURLY_START || extra.API_HOURLY_LIMIT || '20',
  };
}

async function call(env, method, path, { token, body, headers = {} } = {}) {
  const req = new Request(`https://radar.example${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const res = await worker.fetch(req, env, ctx);
  return { status: res.status, data: await res.json() };
}

async function newUser(env) {
  const r = await call(env, 'POST', '/api/session');
  assert.equal(r.status, 201);
  return r.data.token;
}

before(async () => {
  fake = await startFakePartners({
    catalog: {
      111: { name: '테스트 샘물 2L 12개', price: 9900, keywords: ['샘물', '생수'], itemId: '1', vid: '2' },
      112: { name: '다른 생수 2L 6개', price: 5900, keywords: ['생수'] },
      222: { name: '무선 이어폰 프로', price: 129000, keywords: ['이어폰'] },
    },
  });
  vapid = await makeVapidKeys();
  subKeys = await makeSubscriptionKeys();
  pushSrv = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', async () => {
      const body = Buffer.concat(chunks);
      try {
        const { text } = await decryptPush(body, subKeys);
        pushes.push({ path: req.url, auth: req.headers.authorization, encoding: req.headers['content-encoding'], ttl: req.headers.ttl, payload: JSON.parse(text) });
      } catch (e) { pushes.push({ error: e.message }); }
      res.writeHead(req.url.includes('gone') ? 410 : 201); res.end();
    });
  });
  await new Promise((r) => pushSrv.listen(0, '127.0.0.1', r));
  pushBase = `http://127.0.0.1:${pushSrv.address().port}`;
});

after(() => { fake.srv.close(); pushSrv.close(); });

test('공유 문구 → 상품 찾기 → 알림 등록 → 가격이 내리면 푸시', async () => {
  const env = makeEnv();
  const token = await newUser(env);

  const cfg = await call(env, 'GET', '/api/config');
  assert.equal(cfg.data.mode, 'live');
  assert.equal(cfg.data.push, true);
  assert.match(cfg.data.disclosure, /쿠팡 파트너스 활동의 일환/);

  const res = await call(env, 'POST', '/api/resolve', { token, body: { text: '[쿠팡] 테스트 샘물 2L 12개 https://www.coupang.com/vp/products/111?itemId=1&vendorItemId=2' } });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  assert.equal(res.data.productId, '111');
  assert.equal(res.data.match.price, 9900);
  assert.match(res.data.match.url, /link\.coupang\.com/);

  const w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '111', keyword: res.data.keyword, targetPrice: 8000 } });
  assert.equal(w.status, 201, JSON.stringify(w.data));
  assert.equal(w.data.watch.price, 9900);
  assert.equal(w.data.watch.partner, true);
  assert.equal(w.data.watch.targetPrice, 8000);

  // 푸시 구독 + 밤에도 받기
  const sub = await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/dev1`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  await call(env, 'PATCH', '/api/me', { token, body: { nightOk: true } });

  // 2시간 뒤: 가격이 내림
  fake.state.catalog[111].price = 8900;
  const t1 = Date.now() + 2 * HOUR;
  const s1 = await runChecks(env, { now: t1 });
  assert.equal(s1.mode, 'live');
  assert.ok(s1.calls >= 1);
  assert.equal(s1.changes, 1);
  assert.equal(s1.sent, 1);
  const p1 = pushes.at(-1);
  assert.equal(p1.encoding, 'aes128gcm');
  assert.match(p1.auth, /^vapid t=.+, k=/);
  assert.equal(p1.payload.title, '▼ 1,000원 내렸어요 · 8,900원');
  assert.match(p1.payload.body, /테스트 샘물 2L 12개\n판매가 9,900원 → 8,900원/);
  assert.equal(p1.payload.url, `/#/w/${w.data.watch.id}`);

  // 4시간 뒤: 또 내렸고 목표가 아래 → 6시간 이내라도 목표가 알림은 보냄
  fake.state.catalog[111].price = 7900;
  const s2 = await runChecks(env, { now: t1 + 2 * HOUR });
  assert.equal(s2.sent, 1);
  assert.match(pushes.at(-1).payload.title, /목표가 도달 · 7,900원/);

  // 6시간 안에 또 조금 내리면 (목표가 이미 지남) 조용히
  fake.state.catalog[111].price = 7800;
  const s3 = await runChecks(env, { now: t1 + 4 * HOUR });
  assert.equal(s3.changes, 1);
  assert.equal(s3.sent, 0);

  // 목록에 기록과 상태가 보인다
  const me = await call(env, 'GET', '/api/me', { token });
  const mine = me.data.watches[0];
  assert.equal(mine.price, 7800);
  assert.equal(mine.prevPrice, 7900);
  assert.equal(mine.minPrice, 7800);
  assert.equal(mine.maxPrice, 9900);
  assert.equal(mine.history, undefined, '목록에는 기록을 싣지 않는다');
  assert.equal(mine.changedAt, t1 + 4 * HOUR);
  assert.equal(me.data.user.devices, 1);
  assert.equal(me.data.status.mode, 'live');
  const detail = await call(env, 'GET', `/api/watches/${mine.id}`, { token });
  assert.deepEqual(detail.data.watch.history.map((h) => h.p), [9900, 8900, 7900, 7800]);
});

test('키워드 최저가 알림과 한 번의 검색으로 여러 상품 갱신', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100' }); // 한 번 실행에 여러 번 부를 수 있게
  const token = await newUser(env);
  const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '생수' } });
  assert.equal(r.data.results.length, 2);
  const kw = await call(env, 'POST', '/api/watches', { token, body: { kind: 'keyword', keyword: '생수' } });
  assert.equal(kw.status, 201);
  assert.equal(kw.data.watch.price, 5900); // 캐시된 검색 결과로 바로 최저가
  assert.equal(kw.data.watch.bestName, '다른 생수 2L 6개');
  const prod = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '111', keyword: '생수' } });
  assert.equal(prod.data.watch.price, fake.state.catalog[111].price);

  fake.state.catalog[112].price = 5500;
  fake.state.catalog[111].price = 7500;
  const before = fake.calls.length;
  const t1 = Date.now() + 2 * HOUR;
  const s = await runChecks(env, { now: t1 });
  const searches = fake.calls.slice(before).filter((c) => c.path.endsWith('/products/search')).map((c) => c.query.keyword);
  // '생수' 검색 결과에 그 상품(옵션)도 들어 있으니 상품은 따로 검색하지 않는다 (같은 가격을 쿠팡에 두 번 묻지 않음)
  assert.deepEqual(searches, ['생수'], JSON.stringify(searches));
  assert.equal(s.changes, 2);
  const p111 = env.DB._sqlite.prepare("SELECT id, next_check_at FROM products WHERE id LIKE '111%'").get();
  assert.ok(p111.next_check_at >= t1 + HOUR, '다른 검색어로 확인한 상품도 다음 확인은 최소 간격 뒤');
  const me = await call(env, 'GET', '/api/me', { token });
  const byKind = Object.fromEntries(me.data.watches.map((w) => [w.kind, w]));
  assert.equal(byKind.keyword.price, 5500);
  assert.equal(byKind.product.price, 7500);
  const kwDetail = await call(env, 'GET', `/api/watches/${byKind.keyword.id}`, { token });
  assert.equal(kwDetail.data.watch.results.length, 2);

  // 상품만 확인할 때가 되면 그 옵션의 정확한 이름으로 검색한다 (특가 목록은 막 받아 온 것으로 — 목록에 든 상품이 먼저 확인되지 않게)
  for (const [key] of FEEDS) env.DB._sqlite.prepare('INSERT OR REPLACE INTO feed_cache (key, data, fetched_at) VALUES (?, ?, ?)').run(key, '[]', t1 + 2 * HOUR);
  env.DB._sqlite.exec(`UPDATE products SET next_check_at = 0; UPDATE keywords SET next_check_at = ${t1 + 24 * HOUR}`);
  const before2 = fake.calls.length;
  await runChecks(env, { now: t1 + 2 * HOUR });
  const searches2 = fake.calls.slice(before2).filter((c) => c.path.endsWith('/products/search')).map((c) => c.query.keyword);
  assert.deepEqual(searches2, ['테스트 샘물 2L 12개'], JSON.stringify(searches2));
});

test('검색 결과에 없는 상품은 3번 못 찾으면 "찾을 수 없음"', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  const w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '999999', keyword: '이어폰' } });
  assert.equal(w.data.watch.status, 'pending');
  assert.ok(w.data.watch.partner, '못 찾아도 딥링크로 수익 링크는 만든다');
  let t = Date.now();
  for (let i = 0; i < 3; i++) { t += 2 * HOUR; await runChecks(env, { now: t }); }
  const me = await call(env, 'GET', '/api/me', { token });
  assert.equal(me.data.watches[0].status, 'not_found');
});

test('파트너스 링크를 못 만들면 일반 쿠팡 링크로 대신하지 않고, 정기 확인 때 다시 만든다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  fake.state.failWith = { status: 500, body: { rCode: '500', rMessage: '일시 오류' } };
  let w;
  try {
    w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '777777', vendorItemId: '7771', keyword: '없는 상품' } });
  } finally { fake.state.failWith = null; }
  assert.equal(w.status, 201);
  assert.equal(w.data.watch.partner, false);
  assert.equal(w.data.watch.url, null, '수익이 안 나는 일반 쿠팡 링크(www.coupang.com)를 주지 않는다');
  assert.equal(env.DB._sqlite.prepare("SELECT link_tries FROM products WHERE id = '777777:7771'").get().link_tries, 1, '정기 확인 때는 이 상품만 따로 다시 시도');
  const s1 = await runChecks(env, { now: Date.now() + 60 * 1000 });
  assert.equal(s1.linksFixed, 1);
  const me = await call(env, 'GET', '/api/me', { token });
  assert.match(me.data.watches[0].url, /^https:\/\/link\.coupang\.com\/a\//);
  assert.equal(me.data.watches[0].partner, true);
  // 한 시간 안에는 다시 찾지 않는다 (쿼리·호출 절약)
  const s2 = await runChecks(env, { now: Date.now() + 2 * 60 * 1000 });
  assert.equal(s2.linksFixed, undefined);
});

test('검색 한도(1시간 20번)를 넘겨도 막지 않고, 링크의 상품을 먼저 등록하면 정기 확인 때 가격을 찾는다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100' });
  const token = await newUser(env);
  for (let i = 0; i < 20; i++) {
    const r = await call(env, 'POST', '/api/resolve', { token, body: { text: `없는물건${i} 상품` } });
    assert.equal(r.status, 200);
    assert.ok(!r.data.limited);
  }
  const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '[쿠팡] 테스트 샘물 2L 12개 https://www.coupang.com/vp/products/111?itemId=1&vendorItemId=2' } });
  assert.equal(r.status, 200, '오류(429)로 막지 않는다');
  assert.equal(r.data.limited, true);
  assert.equal(r.data.unavailable, true);
  assert.equal(r.data.productId, '111');
  assert.equal(r.data.vendorItemId, '2');
  assert.ok(r.data.keyword);
  const w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '111', vendorItemId: '2', keyword: r.data.keyword } });
  assert.equal(w.status, 201);
  assert.equal(w.data.watch.status, 'pending');
  await runChecks(env, { now: Date.now() + 60 * 1000 });
  const me = await call(env, 'GET', '/api/me', { token });
  assert.equal(me.data.watches[0].price, fake.state.catalog[111].price); // 앞 테스트가 바꿔 둔 현재 가격
  assert.equal(me.data.watches[0].status, 'ok');
});

test('쿠팡 앱 공유 링크가 페이지로 와도 상품 번호를 알아낸다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (input, init) => {
    const u = typeof input === 'string' ? input : input.url;
    if (u.startsWith('https://link.coupang.com/')) { seen.push(u); return new Response(LINK_PAGE, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } }); }
    return realFetch(input, init);
  };
  try {
    const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '쿠팡을 추천합니다!\nhttps://link.coupang.com/a/abcDEF12' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.productId, '4760504199');
    assert.equal(r.data.needName, true, '이름이 없으면 이름만 물어본다 (검색 호출 없이)');
    assert.deepEqual(seen, ['https://link.coupang.com/a/abcDEF12']);
  } finally { globalThis.fetch = realFetch; }
});

/** link.coupang.com 요청만 가로채 차례대로 답한다 (답이 함수면 매번 그 함수로) */
async function withLinkResponses(replies, fn) {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (input, init) => {
    const u = typeof input === 'string' ? input : input.url;
    if (u.startsWith('https://link.coupang.com/')) {
      seen.push(u);
      const reply = typeof replies === 'function' ? replies : replies[Math.min(seen.length, replies.length) - 1];
      return reply();
    }
    return realFetch(input, init);
  };
  try { return await fn(seen); } finally { globalThis.fetch = realFetch; }
}
const linkPage = () => new Response(LINK_PAGE, { status: 200, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const busy = () => new Response('busy', { status: 503, headers: { 'Content-Type': 'text/plain' } });

test('공유 링크를 처음에 못 읽으면 한 번 더 시도한다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  await withLinkResponses([busy, linkPage], async (seen) => {
    const r = await call(env, 'POST', '/api/resolve', { token, body: { text: 'https://link.coupang.com/a/retry1' } });
    assert.equal(r.data.productId, '4760504199');
    assert.equal(seen.length, 2);
  });
});

test('공유 링크가 앱 주소로 넘어가도 상품 번호를 읽는다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  const toApp = () => new Response(null, { status: 302, headers: { Location: 'coupang://product?pId=7657945479&itemId=11&vendorItemId=22' } });
  await withLinkResponses([toApp], async () => {
    const r = await call(env, 'POST', '/api/resolve', { token, body: { text: 'https://link.coupang.com/a/app1' } });
    assert.equal(r.data.productId, '7657945479');
  });
});

test('공유 링크를 끝내 못 읽으면 이유를 남기고, 검색 한도에 걸렸을 때 다시 해 보라고 알려 준다', async () => {
  const env = makeEnv({ SEARCHES_PER_HOUR: '1', API_HOURLY_LIMIT: '100' });
  const token = await newUser(env);
  await call(env, 'POST', '/api/resolve', { token, body: { text: '한도 채우기용 물건' } });
  await withLinkResponses(busy, async (seen) => {
    const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '쿠팡을 추천합니다!\n메종 향수 100ml\nhttps://link.coupang.com/a/fail1' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.limited, true);
    assert.ok(!r.data.productId);
    assert.equal(r.data.shortLink, true, '화면에서 "잠시 후 다시 찾기" 안내를 띄울 수 있게');
    assert.match(r.data.message, /검색을 많이 해서 한도에 막혔어요 \(한 사람당 1시간에 1번\)\. (오전|오후|낮|밤) \d+시( \d+분)?\((\d+분|약 1시간) 뒤\) 이후에 다시 시도해 주세요\./);
    assert.ok(r.data.resetAt > Date.now(), '언제 다시 되는지 함께 준다');
    assert.equal(seen.length, 2, '한 번 더 시도한다');
  });
  const row = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_link_error'").first();
  const err = JSON.parse(row.value);
  assert.equal(err.status, 503);
  assert.equal(err.attempts, 2);
  assert.equal(err.link, 'https://link.coupang.com/a/fail1');
});

test('호출 한도: 정기 확인은 사용자 몫(30%)을 남기고, 다 쓰면 멈춘다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '4' }); // 예비 2회, 정기 확인은 1회씩
  const token = await newUser(env);
  for (const id of ['111', '112', '222']) {
    await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: id, keyword: id === '222' ? '이어폰' : id === '111' ? '샘물' : '다른 생수' } });
  }
  const used0 = (await call(env, 'GET', '/api/admin/stats', { headers: { 'X-Admin-Token': 'admin-token-for-tests-1234' } })).data.apiCallsLastHour;
  const s1 = await runChecks(env, { now: Date.now() + 2 * HOUR });
  assert.ok(s1.calls <= 1, JSON.stringify(s1));
  const stats = (await call(env, 'GET', '/api/admin/stats', { headers: { 'X-Admin-Token': 'admin-token-for-tests-1234' } })).data;
  assert.ok(stats.apiCallsLastHour <= 4);
  assert.ok(stats.apiCallsLastHour >= used0);
  // 남은 호출이 예비분뿐이면 정기 확인은 쉬고, 사용자 검색은 된다
  const s2 = await runChecks(env, { now: Date.now() + 4 * HOUR });
  assert.equal(s2.calls, 0);
  const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '이어폰 새로 찾기' } });
  assert.ok(r.data.budget || r.data.results, JSON.stringify(r.data));
  const bad = await call(env, 'GET', '/api/admin/stats', { headers: { 'X-Admin-Token': 'wrong' } });
  assert.equal(bad.status, 403);
});

const MIN_MS = 60 * 1000;
const hourOf = (ms) => Math.floor(ms / HOUR) * HOUR;
const userIdOf = (env) => env.DB._sqlite.prepare('SELECT id FROM users ORDER BY rowid DESC LIMIT 1').get().id;
const addSub = (env, userId) => env.DB._sqlite.prepare("INSERT INTO subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, 'p', 'a', 0)").run(`https://push.test/${userId}`, userId);
const searchesSince = (n) => fake.calls.slice(n).filter((c) => c.path.endsWith('/products/search')).map((c) => c.query.keyword);

test('호출 한도는 정각~정각 한 시간 단위: 정기 확인은 사용자 몫(3번)을 남기고, 정각 직전에는 남은 몫까지 쓴다', async () => {
  const plan = budgetPlan(10);
  assert.deepEqual(plan, { reserve: 3, perRun: 1, cronPerHour: 7, expectedPerHour: 8 });
  const at = (m) => Date.UTC(2026, 11, 21, 3, m, 13); // 한국 시각 낮 12시 m분 13초 (cron 이 도는 때)
  assert.deepEqual(cronAllowance(plan, { remaining: 10 }, at(0)), { allowance: 1, minRemaining: 4, probe: false });
  assert.deepEqual(cronAllowance(plan, { remaining: 3 }, at(40)), { allowance: 0, minRemaining: 4, probe: false }, '사용자 몫만 남으면 쉰다');
  assert.deepEqual(cronAllowance(plan, { remaining: 3 }, at(50)), { allowance: 2, minRemaining: 2, probe: false }, '50분: 1번만 남기고 쓴다');
  assert.deepEqual(cronAllowance(plan, { remaining: 3 }, at(55)), { allowance: 3, minRemaining: 1, probe: true }, '55분: 정각에 다시 채워지니 남은 것을 쓴다');
  assert.deepEqual(cronAllowance(plan, { remaining: 0 }, at(55)), { allowance: 0, minRemaining: 1, probe: true });
  // 55분에는 쿠팡이 더 받아 주는지 3번까지 더 불러 본다 (그 전에는 넘지 않는다)
  assert.equal(cronAllowance(plan, { remaining: 0, probeRemaining: 3 }, at(55)).allowance, 3);
  assert.equal(cronAllowance(plan, { remaining: 0, probeRemaining: 3 }, at(50)).allowance, 0);
  // 무료 플랜에서 한 번 실행에 확인할 수 있는 수(3개 × 12번)보다 많이 확인한다고 안내하지 않는다
  assert.equal(budgetPlan(100).expectedPerHour, 36);
  // 한 시간에 10번을 넘지 않는다: 매 실행(5분)마다 계획대로 쓰면 정확히 10번
  let used = 0;
  for (let m = 0; m < 60; m += 5) used += cronAllowance(plan, { remaining: 10 - used }, at(m)).allowance;
  assert.equal(used, 10);

  const env = makeEnv({ API_HOURLY_LIMIT: '10' });
  await ensureSchema(env.DB);
  const start = Date.UTC(2026, 11, 21, 3);
  for (const t of [start - 1000, start - 1, start, start + 30 * MIN_MS]) env.DB._sqlite.prepare("INSERT INTO api_log (t, kind, ok) VALUES (?, 'search', 1)").run(t);
  const st = await new Budget(env).state(start + 40 * MIN_MS);
  assert.deepEqual({ used: st.used, remaining: st.remaining, resetAt: st.resetAt }, { used: 2, remaining: 8, resetAt: start + HOUR }, '지난 시간(11시대)에 부른 것은 세지 않는다');
  const dflt = new Budget({ DB: env.DB });
  assert.equal(dflt.limit, 100, '최대 100번');
  assert.equal((await dflt.state(start + 40 * MIN_MS)).limit, 12, '처음에는 실제로 됐던 12번부터 쓴다');
});

test('한도를 다 쓰면 다음 정각 시각을 알려 주고, 그동안은 최근에 확인한 상품에서 찾아 보여 준다 (고르면 API 호출 없이 그대로 등록)', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '4' }); // 사용자 몫 2번, 정기 확인 2번
  const token = await newUser(env);
  const r1 = await call(env, 'POST', '/api/resolve', { token, body: { text: '생수' } });
  assert.equal(r1.data.results.length, 2);
  const r2 = await call(env, 'POST', '/api/resolve', { token, body: { text: '이어폰' } });
  assert.equal(r2.data.results.length, 1);
  for (const it of [...r1.data.results.map((x) => [x, '생수']), [r2.data.results[0], '이어폰']]) {
    const w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: it[0].productId, vendorItemId: it[0].vendorItemId, keyword: it[1] } });
    assert.equal(w.status, 201);
  }
  // 정기 확인: 20분에는 사용자 몫(2번)만 남아 있어 쉬고, 55분에는 남은 2번을 쓴다
  env.DB._sqlite.exec('UPDATE products SET next_check_at = 0');
  const start = hourOf(Date.now());
  const s1 = await runChecks(env, { now: start + 20 * MIN_MS });
  assert.equal(s1.calls, 0, JSON.stringify(s1));
  const s2 = await runChecks(env, { now: start + 55 * MIN_MS });
  assert.equal(s2.calls, 2, JSON.stringify(s2));
  // 이제 이번 시간 한도를 다 썼다
  const r3 = await call(env, 'POST', '/api/resolve', { token, body: { text: '생수 6개' } });
  assert.equal(r3.status, 200);
  assert.equal(r3.data.budget, true);
  assert.equal(r3.data.unavailable, true);
  assert.equal(r3.data.resetAt, start + HOUR);
  assert.match(r3.data.message, /쿠팡 검색 한도에 막혀서 지금은 찾을 수 없어요\. (오전|오후|낮|밤) \d+시\(\d+분 뒤\) 이후에 다시 시도해 주세요\./);
  assert.equal(r3.data.fallback, true);
  assert.deepEqual(r3.data.results.map((x) => x.name), ['다른 생수 2L 6개']);
  assert.ok(r3.data.results[0].seenAt > 0, '언제 확인한 가격인지 함께 준다');
  // 다른 사용자가 고르면: 받아 둔 결과에서 찾아 가격·수익 링크와 함께 바로 등록 (쿠팡 호출 없음)
  const other = await newUser(env);
  const r4 = await call(env, 'POST', '/api/resolve', { token: other, body: { text: '샘물 12개' } });
  assert.equal(r4.data.fallback, true);
  const pick = r4.data.results[0];
  assert.equal(pick.name, '테스트 샘물 2L 12개');
  const n0 = fake.calls.length;
  const w = await call(env, 'POST', '/api/watches', { token: other, body: { kind: 'product', productId: pick.productId, vendorItemId: pick.vendorItemId, keyword: r4.data.keyword } });
  assert.equal(w.status, 201);
  assert.equal(w.data.watch.status, 'ok');
  assert.ok(w.data.watch.price > 0);
  assert.equal(w.data.watch.partner, true);
  assert.equal(fake.calls.length, n0);
  // 다음 정각에 한도가 다시 채워진다
  assert.equal((await new Budget(env).state(start + HOUR + 1000)).remaining, 4);
});

test('쿠팡이 빈 결과를 주면 생수로 한 번 더 찾아 보고, 그것도 0개면 이번 시간은 멈추고 최근에 확인한 상품에서 찾아 보여 준다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  await call(env, 'POST', '/api/resolve', { token, body: { text: '생수' } }); // 생수 결과 2개를 받아 둔다
  fake.state.emptySearch = true;
  let r; let n0;
  try {
    n0 = fake.calls.length;
    r = await call(env, 'POST', '/api/resolve', { token, body: { text: '샘물 12개' } });
    assert.deepEqual(searchesSince(n0), ['샘물 12개', '생수'], '0개가 오면 생수로 한 번 더 찾아 본다');
    // 이번 시간에는 다시 부르지 않는다 (사용자 검색도, 정기 확인도)
    n0 = fake.calls.length;
    const again = await call(env, 'POST', '/api/resolve', { token, body: { text: '샘물 12개' } });
    assert.equal(again.data.budget, true);
    const s = await runChecks(env, { now: Date.now() });
    assert.equal(s.stopped, 'throttled', JSON.stringify(s));
    assert.equal(fake.calls.length, n0, '쿠팡을 부르지 않는다');
  } finally { fake.state.emptySearch = false; }
  assert.equal(r.status, 200);
  assert.equal(r.data.budget, true, '결과 없음이 아니라 지금 못 찾는 것');
  assert.equal(r.data.unavailable, true);
  assert.match(r.data.message, /쿠팡 검색 한도에 막혀서 지금은 찾을 수 없어요\. (오전|오후|낮|밤) \d+시\(\d+분 뒤\) 이후에 다시 시도해 주세요\./);
  assert.equal(r.data.fallback, true);
  assert.deepEqual(r.data.results.map((x) => x.name), ['테스트 샘물 2L 12개']);
  assert.equal(env.DB._sqlite.prepare("SELECT COUNT(*) AS n FROM search_cache WHERE keyword = '샘물 12개'").get().n, 0, '빈 결과를 기억하지 않는다');
  const note = JSON.parse(env.DB._sqlite.prepare("SELECT value FROM meta WHERE key = 'last_empty_api'").get().value);
  assert.equal(note.kind, 'search');
  assert.equal(note.what, '샘물 12개');
  assert.equal(note.rCode, '0');
  assert.equal(note.status, 200);
  assert.match(note.raw, /"productData":\[\]/);
  // 정각이 지나면(다음 시간) 다시 찾는다
  env.DB._sqlite.prepare("UPDATE meta SET value = json_set(value, '$.fullHour', json_extract(value, '$.fullHour') - ?) WHERE key = 'api_level'").run(HOUR);
  n0 = fake.calls.length;
  const later = await call(env, 'POST', '/api/resolve', { token, body: { text: '샘물 12개' } });
  assert.deepEqual(searchesSince(n0), ['샘물 12개']);
  assert.equal(later.data.results[0].name, '테스트 샘물 2L 12개');
  assert.ok(!later.data.fallback && !later.data.empty && !later.data.budget);
});

test('정말 결과가 없는 검색어는 생수 검색이 되므로 "결과 없음"으로 10분 동안 기억한다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  let n0 = fake.calls.length;
  const none = await call(env, 'POST', '/api/resolve', { token, body: { text: '없는물건 상품' } });
  assert.deepEqual(searchesSince(n0), ['없는물건 상품', '생수']);
  assert.equal(none.data.empty, true);
  assert.equal(none.data.fallback, false);
  assert.ok(!none.data.budget);
  assert.deepEqual(none.data.results, []);
  // 10분 안에는 쿠팡에 다시 묻지 않는다
  n0 = fake.calls.length;
  const again = await call(env, 'POST', '/api/resolve', { token, body: { text: '없는물건 상품' } });
  assert.equal(fake.calls.length, n0);
  assert.equal(again.data.empty, true);
  // 10분이 지나면 다시 묻는다
  env.DB._sqlite.prepare('UPDATE search_cache SET fetched_at = fetched_at - ? WHERE keyword = ?').run(11 * MIN_MS, '없는물건 상품');
  await call(env, 'POST', '/api/resolve', { token, body: { text: '없는물건 상품' } });
  assert.deepEqual(searchesSince(n0), ['없는물건 상품', '생수']);
  // 결과가 있는 검색은 30분 동안 다시 묻지 않는다
  await call(env, 'POST', '/api/resolve', { token, body: { text: '샘물 12개' } });
  n0 = fake.calls.length;
  await call(env, 'POST', '/api/resolve', { token, body: { text: '샘물 12개' } });
  assert.equal(fake.calls.length, n0);
});

test('수익 링크로 못 바꾸는 상품 주소가 있어도 다른 상품 링크는 만들어지고, 그 주소는 4번까지만 시도한다', async () => {
  const env = makeEnv();
  await ensureSchema(env.DB);
  const db = env.DB._sqlite;
  const add = db.prepare("INSERT INTO products (id, name, source_url, status, created_at, watchers) VALUES (?, ?, ?, 'pending', ?, 1)");
  add.run('555:5', '못 바꾸는 상품', 'https://www.coupang.com/vp/products/555?vendorItemId=5', 1);
  add.run('666:6', '좋은 상품', 'https://www.coupang.com/vp/products/666?vendorItemId=6', 2);
  const rows = () => db.prepare('SELECT id, link_tries, partner_url FROM products ORDER BY id').all().map((x) => ({ ...x }));
  const deeplinks = () => fake.calls.filter((c) => c.path.endsWith('/deeplink'));
  const base = nextKstHour(Date.now(), 14) + 10 * MIN_MS; // 오후 2시 10분
  fake.state.badLinks = ['555'];
  try {
    const n0 = deeplinks().length;
    await runChecks(env, { now: base }); // 처음에는 둘을 한 번에 → 555 때문에 묶음 전체가 실패
    assert.equal(deeplinks().length, n0 + 1);
    assert.deepEqual(deeplinks().at(-1).urls.length, 2);
    assert.deepEqual(rows().map((x) => x.link_tries), [1, 1]);
    for (let i = 1; i <= 6; i++) await runChecks(env, { now: base + i * HOUR }); // 그 뒤로는 하나씩
    const [bad, good] = rows();
    assert.match(good.partner_url, /^https:\/\/link\.coupang\.com\/a\//, '좋은 상품은 링크가 만들어진다');
    assert.equal(bad.partner_url, null);
    assert.equal(bad.link_tries, 4);
    assert.equal(deeplinks().length, n0 + 5, '묶음 1번 + 하나씩 4번(555 실패·666 성공·555 실패 2번), 그 뒤로는 부르지 않는다');
    assert.ok(deeplinks().slice(n0 + 1).every((c) => c.urls.length === 1));
  } finally { fake.state.badLinks = []; }
});

test('키가 틀리면 API 사용을 잠시 멈추고 사용자에게 알려준다', async () => {
  const env = makeEnv({ COUPANG_SECRET_KEY: 'wrong-secret' });
  const token = await newUser(env);
  const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '샘물' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.unavailable, true);
  const again = await call(env, 'POST', '/api/resolve', { token, body: { text: '이어폰' } });
  assert.equal(again.data.budget, true);
  const stats = (await call(env, 'GET', '/api/admin/stats', { headers: { 'X-Admin-Token': 'admin-token-for-tests-1234' } })).data;
  assert.ok(stats.apiPausedUntil > Date.now());
  assert.match(stats.lastApiError.message, /인증 실패/);
});

test('밤(21시~8시)에는 알림을 모아 두었다가 아침에 보낸다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  await call(env, 'POST', '/api/resolve', { token, body: { text: '이어폰' } });
  await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '222', keyword: '이어폰' } });
  await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/night`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  const night = nextKstHour(Date.now() + HOUR, 23);
  fake.state.catalog[222].price = 119000;
  const before = pushes.length;
  const s1 = await runChecks(env, { now: night });
  assert.equal(s1.deferred, 1);
  assert.equal(pushes.length, before);
  const morning = nextKstHour(night, 9);
  const s2 = await runChecks(env, { now: morning });
  assert.equal(s2.sent >= 1, true);
  assert.equal(pushes.at(-1).path, '/push/night');
  assert.match(pushes.at(-1).payload.title, /10,000원 내렸어요/);
});

test('만료된 푸시 구독(410)은 지운다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/gone`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  const r = await call(env, 'POST', '/api/push/test', { token, body: {} });
  assert.deepEqual(r.data, { devices: 1, sent: 0, codes: [410] }, '알림 서비스가 받지 않은 이유(코드)를 돌려준다');
  const me = await call(env, 'GET', '/api/me', { token });
  assert.equal(me.data.user.devices, 0);
});

test('특가 목록, 등록 수 제한, 권한, 데이터 삭제', async () => {
  const env = makeEnv({ MAX_WATCHES_PER_USER: '1' });
  const token = await newUser(env);
  const feed = await call(env, 'GET', '/api/feed?key=goldbox');
  assert.equal(feed.status, 200);
  assert.ok(feed.data.items.length >= 1);
  assert.match(feed.data.items[0].url, /link\.coupang\.com/);
  await call(env, 'POST', '/api/watches', { token, body: { kind: 'keyword', keyword: '생수' } });
  const over = await call(env, 'POST', '/api/watches', { token, body: { kind: 'keyword', keyword: '이어폰' } });
  assert.equal(over.status, 400);
  const other = await newUser(env);
  const mine = (await call(env, 'GET', '/api/me', { token })).data.watches[0];
  const steal = await call(env, 'DELETE', `/api/watches/${mine.id}`, { token: other });
  assert.equal(steal.status, 404);
  const noAuth = await call(env, 'GET', '/api/me');
  assert.equal(noAuth.status, 401);
  assert.equal(noAuth.data.relogin, true);
  const del = await call(env, 'DELETE', '/api/me', { token });
  assert.equal(del.status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { token })).status, 401);
  const row = await env.DB.prepare("SELECT watchers FROM keywords WHERE id = '생수'").first();
  assert.equal(row.watchers, 0);
});

test('키가 없으면 데모 모드, 키를 넣으면 데모 데이터를 지운다', async () => {
  const env = makeEnv({ COUPANG_ACCESS_KEY: '', COUPANG_SECRET_KEY: '' });
  const token = await newUser(env);
  const cfg = await call(env, 'GET', '/api/config');
  assert.equal(cfg.data.mode, 'mock');
  const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '[쿠팡] 데모 상품 https://www.coupang.com/vp/products/5555555' } });
  assert.equal(r.data.mock, true);
  assert.equal(r.data.match.productId, '5555555');
  const w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '5555555', keyword: r.data.keyword } });
  assert.equal(w.status, 201);
  const s = await runChecks(env, { now: Date.now() + 3 * HOUR });
  assert.equal(s.mode, 'mock');
  // 실제 키 설정
  env.COUPANG_ACCESS_KEY = fake.accessKey;
  env.COUPANG_SECRET_KEY = fake.secretKey;
  const s2 = await runChecks(env, { now: Date.now() + 4 * HOUR });
  assert.equal(s2.mode, 'live');
  assert.equal((await call(env, 'GET', '/api/me', { token })).data.watches.length, 0);
});

test('무료 플랜 한도: 요청 한 번에 D1 쿼리 50개를 넘지 않고, 푸시 한도 초과분은 다음 실행에 간다', async (t) => {
  const env = makeEnv({ MAX_WATCHES_PER_USER: '30', MAX_PUSH_PER_RUN: '8' });
  // 알림 30개짜리 사용자
  const heavy = await newUser(env);
  await call(env, 'POST', '/api/resolve', { token: heavy, body: { text: '생수' } });
  await call(env, 'POST', '/api/watches', { token: heavy, body: { kind: 'product', productId: '111', keyword: '생수' } });
  await call(env, 'POST', '/api/watches', { token: heavy, body: { kind: 'product', productId: '112', keyword: '생수' } });
  for (let i = 0; i < 28; i++) await call(env, 'POST', '/api/watches', { token: heavy, body: { kind: 'keyword', keyword: `키워드 ${i}` } });
  let before = env.DB.count;
  const me = await call(env, 'GET', '/api/me', { token: heavy });
  assert.equal(me.data.watches.length, 30);
  assert.ok(env.DB.count - before <= 10, `/api/me 쿼리 ${env.DB.count - before}개`);
  t.diagnostic(`/api/me (알림 30개): 쿼리 ${env.DB.count - before}개`);
  before = env.DB.count;
  await call(env, 'DELETE', '/api/me', { token: heavy }); // 알림 30개 한꺼번에 정리
  assert.ok(env.DB.count - before <= 12, `삭제 쿼리 ${env.DB.count - before}개`);

  // 같은 상품을 지켜보는 12명 (각자 푸시 구독)
  for (let i = 0; i < 12; i++) {
    const t = await newUser(env);
    await call(env, 'POST', '/api/watches', { token: t, body: { kind: 'product', productId: '111', keyword: '생수' } });
    await call(env, 'POST', '/api/watches', { token: t, body: { kind: 'keyword', keyword: '생수' } });
    await call(env, 'POST', '/api/push/subscribe', { token: t, body: { endpoint: `${pushBase}/push/many${i}`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  }
  const day = nextKstHour(Date.now() + HOUR, 14); // 낮 시간 (밤 보류 없음)
  fake.state.catalog[111].price -= 700;
  fake.state.catalog[112].price -= 300;
  const pushesBefore = pushes.length;
  before = env.DB.count;
  const s1 = await runChecks(env, { now: day });
  const used = env.DB.count - before;
  assert.ok(used <= 45, `cron 쿼리 ${used}개 ${JSON.stringify(s1)}`);
  t.diagnostic(`cron 1회차 (12명 알림, 8건 발송): 쿼리 ${used}개`);
  assert.equal(s1.sent, 8, JSON.stringify(s1));
  assert.ok(s1.queued >= 1, JSON.stringify(s1));
  // 5분 뒤 실행에서 나머지를 보낸다
  before = env.DB.count;
  const s2 = await runChecks(env, { now: day + 5 * 60 * 1000 });
  assert.ok(env.DB.count - before <= 45, `cron 쿼리 ${env.DB.count - before}개`);
  t.diagnostic(`cron 2회차 (대기열 발송): 쿼리 ${env.DB.count - before}개`);
  const got = pushes.slice(pushesBefore).filter((p) => p.path && p.path.startsWith('/push/many'));
  assert.equal(new Set(got.map((p) => p.path)).size, 12, '12명 모두 알림을 받는다');
  assert.ok(s2.sent >= 4, JSON.stringify(s2));
});

test('알림 키를 안 넣어도 서버가 한 번 만들어 계속 쓰고, 그 키로 보낸 푸시가 도착한다', async () => {
  const env = makeEnv({ VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '' });
  const c1 = await call(env, 'GET', '/api/config');
  assert.equal(c1.data.push, true);
  assert.equal(c1.data.pushKeys, 'auto');
  assert.match(c1.data.vapidPublicKey, /^[\w-]{86,88}$/);
  const c2 = await call(env, 'GET', '/api/config');
  assert.equal(c2.data.vapidPublicKey, c1.data.vapidPublicKey, '같은 키를 계속 쓴다');
  const token = await newUser(env);
  const sub = await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/auto`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  assert.equal(sub.status, 201, JSON.stringify(sub.data));
  const r = await call(env, 'POST', '/api/push/test', { token, body: {} });
  assert.deepEqual(r.data, { devices: 1, sent: 1, codes: [201] });
  // 기기마다 마지막 푸시 결과를 남긴다
  const row = env.DB._sqlite.prepare('SELECT last_status, last_try_at, last_ok_at FROM subscriptions').get();
  assert.equal(row.last_status, 201);
  assert.ok(row.last_try_at > 0 && row.last_ok_at === row.last_try_at);
  const p = pushes.at(-1);
  assert.equal(p.path, '/push/auto');
  assert.equal(p.payload.title, '🔔 알림이 잘 와요');
  assert.ok(p.auth.endsWith(`k=${c1.data.vapidPublicKey}`), '자동으로 만든 공개키로 서명');
});

test('같은 상품 번호의 다른 옵션(용량·수량)은 따로 추적해서 잘못된 알림이 가지 않는다', async () => {
  fake.state.catalog['333:31'] = { name: '순창샘물 생수 무라벨, 24개, 1L', price: 9960, keywords: ['순창'], itemId: '30' };
  fake.state.catalog['333:32'] = { name: '순창샘물 무라벨, 60개, 330ml', price: 12800, keywords: ['순창'], itemId: '30' };
  const env = makeEnv();
  const token = await newUser(env);
  await call(env, 'PATCH', '/api/me', { token, body: { nightOk: true } });
  await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/options`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  // 공유 링크에 옵션 번호가 있으면 정확히 그 옵션을 찾는다
  const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '순창샘물 https://www.coupang.com/vp/products/333?itemId=30&vendorItemId=31' } });
  assert.equal(r.data.match.vendorItemId, '31');
  assert.equal(r.data.match.price, 9960);
  const w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '333', vendorItemId: '31', keyword: r.data.keyword } });
  assert.equal(w.status, 201, JSON.stringify(w.data));
  assert.equal(w.data.watch.ref, '333:31');
  assert.equal(w.data.watch.price, 9960);
  // 다른 옵션 가격만 바뀌면: 내 알림 가격은 그대로, 알림도 없음
  fake.state.catalog['333:32'].price = 9000;
  const before = pushes.length;
  let t = Date.now() + 2 * HOUR;
  const s1 = await runChecks(env, { now: t });
  assert.equal(s1.changes, 0, JSON.stringify(s1));
  assert.equal(pushes.filter((p, i) => i >= before && p.path === '/push/options').length, 0);
  // 내 옵션 가격이 내리면 알림
  fake.state.catalog['333:31'].price = 8960;
  t += 2 * HOUR;
  const s2 = await runChecks(env, { now: t });
  assert.equal(s2.changes, 1, JSON.stringify(s2));
  assert.match(pushes.at(-1).payload.body, /순창샘물 생수 무라벨, 24개, 1L\n판매가 9,960원 → 8,960원/);
  const me = await call(env, 'GET', '/api/me', { token });
  assert.equal(me.data.watches[0].price, 8960);
});

test('알림 규칙: 평소보다 10% 이상 쌀 때·30일 최저가일 때만 알리고, 보낸 알림은 받은 알림에 모인다', async () => {
  fake.state.catalog[444] = { name: '규칙 테스트 세제 3L', price: 10000, keywords: ['세제'] };
  fake.state.catalog[445] = { name: '규칙 테스트 세제 리필 2L', price: 20000, keywords: ['세제'] };
  const env = makeEnv();
  const token = await newUser(env);
  await call(env, 'PATCH', '/api/me', { token, body: { nightOk: true } });
  await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/rules`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  await call(env, 'POST', '/api/resolve', { token, body: { text: '세제' } });
  const a = (await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '444', keyword: '세제' } })).data.watch;
  const b = (await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '445', keyword: '세제' } })).data.watch;
  assert.equal(a.alertRule, 'any', '처음에는 조금이라도 내리면 알림');
  // 푸시를 안 켠 두 번째 사람도 받은 알림에서 볼 수 있다
  const other = await newUser(env);
  await call(env, 'POST', '/api/watches', { token: other, body: { kind: 'product', productId: '444', keyword: '세제' } });

  assert.equal((await call(env, 'PATCH', `/api/watches/${a.id}`, { token, body: { alertRule: 'pct50' } })).status, 400);
  assert.equal((await call(env, 'PATCH', `/api/watches/${a.id}`, { token, body: { alertRule: 'pct10' } })).data.watch.alertRule, 'pct10');
  assert.equal((await call(env, 'PATCH', `/api/watches/${b.id}`, { token, body: { alertRule: 'low30' } })).data.watch.alertRule, 'low30');
  const off = await call(env, 'PATCH', `/api/watches/${b.id}`, { token, body: { alertRule: 'off' } });
  assert.equal(off.data.watch.alertRule, 'off');
  assert.equal(off.data.watch.notifyDrop, false);
  assert.equal((await call(env, 'PATCH', `/api/watches/${b.id}`, { token, body: { alertRule: 'low30' } })).data.watch.alertRule, 'low30', '다시 켜면 고른 규칙으로');

  const mine = () => pushes.filter((p) => p.path === '/push/rules').map((p) => p.payload);
  const run = async (t, prices) => { Object.assign(fake.state.catalog[444], { price: prices[0] }); Object.assign(fake.state.catalog[445], { price: prices[1] }); return runChecks(env, { now: t }); };
  const t0 = Date.now();
  // 5일 뒤: 세제 -5%(10% 규칙이라 조용히), 리필 -10%(추적한 뒤로 가장 쌈 → 알림)
  await run(t0 + 5 * 24 * HOUR, [9500, 18000]);
  assert.deepEqual(mine().map((p) => p.title), ['⭐ 추적 이후 최저가 · 18,000원']);
  // 하루 더: 세제가 평소(약 9,917원)보다 11% 싸짐 → 알림, 리필은 오름
  await run(t0 + 6 * 24 * HOUR, [8800, 19000]);
  assert.equal(mine().at(-1).title, '📉 평소보다 11% 저렴 · 8,800원');
  assert.match(mine().at(-1).body, /판매가 9,500원 → 8,800원 \(평소 9,920원\)/);
  // 리필이 예전 최저가(18,000원)로 돌아온 것은 알리지 않고, 그보다 내려가면 알린다
  await run(t0 + 7 * 24 * HOUR, [8800, 18000]);
  assert.equal(mine().length, 2);
  await run(t0 + 8 * 24 * HOUR, [8800, 17000]);
  assert.equal(mine().at(-1).title, '⭐ 추적 이후 최저가 · 17,000원');

  // 받은 알림: 안 읽은 수 → 목록(지금 가격과 함께) → 읽음
  assert.equal((await call(env, 'GET', '/api/me', { token })).data.user.unread, 3);
  const box = await call(env, 'GET', '/api/alerts', { token });
  assert.equal(box.status, 200);
  assert.deepEqual(box.data.alerts.map((x) => x.label), ['⭐ 추적 이후 최저가', '📉 평소보다 11% 저렴', '⭐ 추적 이후 최저가']);
  const first = box.data.alerts.at(-1);
  assert.equal(first.price, 18000);
  assert.equal(first.prevPrice, 20000);
  assert.equal(first.nowPrice, 17000, '알림을 받은 뒤 바뀐 지금 가격');
  assert.equal(first.watchId, b.id);
  assert.match(first.url, /link\.coupang\.com/);
  assert.equal((await call(env, 'GET', '/api/me', { token })).data.user.unread, 0, '열어 보면 읽은 것으로');
  // 푸시를 안 켠 사람: 조금이라도 내리면 → 9,500원이 됐을 때 받은 알림에 남는다
  const otherBox = (await call(env, 'GET', '/api/alerts', { token: other })).data.alerts;
  assert.equal(otherBox.at(-1).label, '▼ 500원 내림');
  assert.equal(otherBox.at(-1).name, '규칙 테스트 세제 3L');
  // 내 데이터 삭제 → 받은 알림도 지운다
  await call(env, 'DELETE', '/api/me', { token: other });
  const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM alerts WHERE user_id NOT IN (SELECT id FROM users)').first();
  assert.equal(left.n, 0);
});

test('평소 가격은 정기 확인과 다른 실행에서 계산해 두고, 많이 내린 상품은 여러 명이 추적하는 것과 내 상품만 보여 준다', async () => {
  fake.state.catalog[446] = { name: '드롭 테스트 원두 1kg', price: 30000, keywords: ['원두'] };
  fake.state.catalog[447] = { name: '드롭 테스트 원두 2kg', price: 50000, keywords: ['원두'] };
  const env = makeEnv();
  const a = await newUser(env);
  const b = await newUser(env);
  await call(env, 'POST', '/api/resolve', { token: a, body: { text: '원두' } });
  for (const pid of ['446', '447']) await call(env, 'POST', '/api/watches', { token: a, body: { kind: 'product', productId: pid, keyword: '원두' } });
  await call(env, 'POST', '/api/watches', { token: b, body: { kind: 'product', productId: '446', keyword: '원두' } });
  fake.state.catalog[446].price = 25000;
  fake.state.catalog[447].price = 40000;
  const t1 = Date.now() + 5 * 24 * HOUR;
  const s1 = await runChecks(env, { now: t1 });
  assert.equal(s1.stats, undefined, '정리하는 실행에서는 계산하지 않는다');
  const s2 = await runChecks(env, { now: t1 + 5 * 60 * 1000 });
  assert.equal(s2.stats, 2);
  const w = (await call(env, 'GET', '/api/me', { token: a })).data.watches.find((x) => x.ref.startsWith('446'));
  assert.equal(w.priceStats.low30, 25000);
  assert.equal(w.priceStats.high30, 30000);
  assert.ok(w.priceStats.avg > 29900 && w.priceStats.avg < 30000, JSON.stringify(w.priceStats));
  const s3 = await runChecks(env, { now: t1 + 10 * 60 * 1000 });
  assert.equal(s3.stats, undefined, '한 시간에 한 번');

  const callsBefore = fake.calls.length;
  const anon = await call(env, 'GET', '/api/feed?key=drops');
  assert.equal(anon.status, 200);
  assert.deepEqual(anon.data.items.map((x) => x.productId), ['446'], '한 명만 추적하는 상품은 남에게 보여 주지 않는다');
  assert.equal(anon.data.items[0].belowUsual, 17);
  assert.equal(anon.data.items[0].mine, undefined);
  assert.match(anon.data.items[0].url, /link\.coupang\.com/);
  const forA = (await call(env, 'GET', '/api/feed?key=drops', { token: a })).data.items;
  assert.deepEqual(forA.map((x) => x.productId), ['447', '446'], '내 상품은 나에게만, 많이 내린 순으로');
  assert.ok(forA.every((x) => x.mine));
  const forB = (await call(env, 'GET', '/api/feed?key=drops', { token: b })).data.items;
  assert.deepEqual(forB.map((x) => x.productId), ['446']);
  assert.equal(fake.calls.length, callsBefore, '쿠팡 API 를 부르지 않는다');
  const cfg = await call(env, 'GET', '/api/config');
  assert.equal(cfg.data.feeds[0].key, 'drops');
});

test('예전(v1) 데이터베이스는 데이터를 그대로 두고 새 열과 표만 더한다 (v3 대화방 표, v4 알림 규칙·푸시 결과 열, v5 방문자 표, v6 링크 시도 횟수 열 포함)', async () => {
  const v1 = `CREATE TABLE users (id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, last_seen_at INTEGER, night_ok INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE watches (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, kind TEXT NOT NULL, ref TEXT NOT NULL, target_price INTEGER,
      notify_drop INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, last_notified_at INTEGER, UNIQUE (user_id, kind, ref));
    CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO meta VALUES ('schema_version', '1');`;
  const token = 'v1-device-token-abcdefghijklmnop';
  const env = makeEnv();
  env.DB._sqlite.exec(v1);
  env.DB._sqlite.prepare('INSERT INTO users (id, token_hash, created_at) VALUES (?, ?, ?)').run('old1', await sha256Hex(token), 1);
  // 방문자를 세기 전에 왔던 사람: 처음 온 날(11/26 0시 30분)과 마지막으로 온 날(12/14 23시 59분, 한국 시간)로 어림한다
  env.DB._sqlite.prepare('INSERT INTO users (id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)')
    .run('old2', 'hash-old2', Date.UTC(2026, 10, 25, 15, 30), Date.UTC(2026, 11, 14, 14, 59));
  env.DB._sqlite.prepare("INSERT INTO watches (user_id, kind, ref, target_price, notify_drop, created_at) VALUES ('old1', 'keyword', '생수', 5000, 0, 1)").run();
  const me = await call(env, 'GET', '/api/me', { token });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.equal(me.data.watches.length, 1);
  assert.equal(me.data.watches[0].targetPrice, 5000);
  assert.equal(me.data.watches[0].alertRule, 'off', '꺼 둔 알림은 꺼진 채로');
  assert.equal(me.data.user.unread, 0);
  const cols = env.DB._sqlite.prepare("SELECT name FROM pragma_table_info('watches')").all().map((r) => r.name);
  assert.ok(cols.includes('alert_rule'));
  assert.equal(env.DB._sqlite.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, '6');
  const pcols = env.DB._sqlite.prepare("SELECT name FROM pragma_table_info('products')").all().map((r) => r.name);
  assert.ok(pcols.includes('link_tries'));
  const visits = Object.fromEntries(env.DB._sqlite.prepare('SELECT day, n FROM visits').all().map((x) => [x.day, x.n]));
  assert.deepEqual(visits, { '1970-01-01': 1, '2026-11-26': 1, '2026-12-14': 1, [kstDay(Date.now())]: 1 }, '지난 날짜는 기록으로 채우고, 오늘 온 old1 은 오늘 +1');
  assert.ok(Number(env.DB._sqlite.prepare("SELECT value FROM meta WHERE key = 'visits_from'").get().value) > 0);
  const ucols = env.DB._sqlite.prepare("SELECT name FROM pragma_table_info('users')").all().map((r) => r.name);
  assert.ok(ucols.includes('alert_rule'));
  const scols = env.DB._sqlite.prepare("SELECT name FROM pragma_table_info('subscriptions')").all().map((r) => r.name);
  for (const c of ['last_try_at', 'last_status', 'last_ok_at']) assert.ok(scols.includes(c), c);
  assert.equal(me.data.user.alertRule, 'any');
  const tables = env.DB._sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  for (const t of ['alerts', 'price_stats', 'chat_profiles', 'chat_messages']) assert.ok(tables.includes(t), t);
  assert.equal(me.data.user.chatLast, 0);

  // 다른 요청이 열을 먼저 더한 뒤라도(중복 오류) 그대로 이어 간다
  const env2 = makeEnv();
  env2.DB._sqlite.exec(v1);
  env2.DB._sqlite.exec("ALTER TABLE watches ADD COLUMN alert_rule TEXT NOT NULL DEFAULT 'any'");
  const r = await call(env2, 'GET', '/api/config');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const cols2 = env2.DB._sqlite.prepare("SELECT name FROM pragma_table_info('users')").all().map((x) => x.name);
  assert.ok(cols2.includes('alerts_seen_at'));
});

test('v4 → v6 업데이트는 쿼리를 적게 써서, 배포 뒤 첫 요청(내 알림 열기)도 무료 플랜 한도(50개) 안에 끝난다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  // 업데이트 전(v4) 상태로 되돌린다: 방문자 표가 없고, 사람은 어제 마지막으로 왔다
  const db = env.DB._sqlite;
  db.exec("DROP TABLE visits; DELETE FROM meta WHERE key = 'visits_from'; UPDATE meta SET value = '4' WHERE key = 'schema_version'; ALTER TABLE products DROP COLUMN link_tries");
  db.prepare('UPDATE users SET created_at = ?, last_seen_at = ?').run(Date.UTC(2026, 11, 14, 1), Date.UTC(2026, 11, 14, 2));
  // 운영자 계정은 지난 날짜를 채울 때도 빼고 센다
  db.prepare('INSERT INTO users (id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)').run('op1', 'hash-op1', Date.UTC(2026, 11, 12, 1), Date.UTC(2026, 11, 13, 1));
  db.prepare("INSERT INTO chat_profiles (user_id, nick, nick_key, role, created_at, updated_at) VALUES ('op1', '운영', '운영', 'admin', 0, 0)").run();
  const env2 = { ...env, DB: createD1(db) };
  const me = await call(env2, 'GET', '/api/me', { token });
  assert.equal(me.status, 200, JSON.stringify(me.data));
  assert.ok(env2.DB.count <= 40, `쿼리 ${env2.DB.count}개`);
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get().value, '6');
  assert.ok(db.prepare("SELECT name FROM pragma_table_info('products')").all().some((r) => r.name === 'link_tries'));
  const visits = Object.fromEntries(db.prepare('SELECT day, n FROM visits').all().map((x) => [x.day, x.n]));
  assert.deepEqual(visits, { '2026-12-14': 1, [kstDay(Date.now())]: 1 });
});

// ---------- 문의·대화방 ----------
const ADMIN_HDR = { 'X-Admin-Token': 'admin-token-for-tests-1234' };
const say = (env, token, text) => call(env, 'POST', '/api/chat', { token, body: { text } });
const nick = (env, token, n) => call(env, 'POST', '/api/chat/profile', { token, body: { nick: n } });
const pushesTo = (name) => pushes.filter((p) => p.path === `/push/${name}`);

test('대화방: 대화명은 겹치지 않고, 새 글만 받아 가고, 내 글만 지운다', async () => {
  const env = makeEnv();
  const a = await newUser(env);
  const b = await newUser(env);

  let r = await call(env, 'GET', '/api/chat', { token: a });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.me, null);
  assert.deepEqual(r.data.messages, []);
  r = await call(env, 'GET', '/api/chat');
  assert.equal(r.status, 401, '기기 정보 없이는 못 읽는다');

  // 대화명 없이 글쓰기 → 먼저 정하라고
  r = await say(env, a, '안녕하세요');
  assert.equal(r.status, 400);
  assert.equal(r.data.needNick, true);

  // 규칙에 안 맞는 대화명: 길이, 띄어쓰기·기호, 운영자·쿠팡 사칭, 욕설
  for (const bad of ['가', '띄어 쓰기', '특수!', '운영자', '관리인', '관리인2', '쿠팡맨', 'Admin1', '가격추적팀', '열한글자를넘는대화명들', '개새끼']) {
    r = await nick(env, a, bad);
    assert.equal(r.status, 400, bad);
  }
  r = await nick(env, a, 'Saver');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.me, { nick: 'Saver', admin: false, muted: false });

  // 겹치는 대화명 (영문 대소문자만 다른 것도 같은 이름)
  r = await nick(env, b, 'saver');
  assert.equal(r.status, 409);
  assert.match(r.data.error, /이미 다른 사람이 쓰고 있는/);
  r = await nick(env, b, '알뜰쇼퍼');
  assert.equal(r.status, 200);

  // 글쓰기: 앞뒤 공백·빈 줄 정리, 빈 글과 너무 긴 글은 거절
  r = await say(env, a, '  알림이 늦게 와요\r\n\n\n\n언제 오나요?‮  ');
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.message.body, '알림이 늦게 와요\n\n언제 오나요?');
  assert.equal(r.data.message.mine, true);
  const id1 = r.data.message.id;
  assert.equal((await say(env, a, '   \n ')).status, 400);
  assert.equal((await say(env, a, 'x'.repeat(501))).status, 400);

  // 다른 사람이 읽기
  r = await call(env, 'GET', '/api/chat', { token: b });
  assert.equal(r.data.me.nick, '알뜰쇼퍼');
  assert.equal(r.data.more, false);
  assert.deepEqual({ ...r.data.messages[0], at: 0 }, { id: id1, nick: 'Saver', admin: false, body: '알림이 늦게 와요\n\n언제 오나요?', at: 0, mine: false });
  const delv = r.data.delv;

  // 새 글만 받아 간다
  const b1 = await say(env, b, '저도요 @Saver');
  assert.equal(b1.status, 201);
  r = await call(env, 'GET', `/api/chat?after=${id1}&delv=${delv}`, { token: a });
  assert.deepEqual(r.data.messages.map((x) => [x.nick, x.body, x.mine]), [['알뜰쇼퍼', '저도요 @Saver', false]]);
  assert.deepEqual(r.data.deleted, []);
  const me = await call(env, 'GET', '/api/me', { token: a });
  assert.equal(me.data.user.chatLast, b1.data.message.id, '새 글 표시용 마지막 번호');

  // 대화명을 바꾸면 예전 글에도 새 이름, 원래 이름은 다른 사람이 쓸 수 있다. 하루 3번까지
  assert.equal((await nick(env, a, '절약왕')).status, 200);
  r = await call(env, 'GET', '/api/chat', { token: b });
  assert.equal(r.data.messages[0].nick, '절약왕');
  assert.equal((await nick(env, a, '절약왕')).status, 200, '같은 이름은 바꾼 횟수에 안 들어감');
  assert.equal((await nick(env, a, '절약왕2')).status, 200);
  assert.equal((await nick(env, a, '절약왕3')).status, 200);
  r = await nick(env, a, '절약왕4');
  assert.equal(r.status, 429);
  assert.match(r.data.error, /하루에 3번/);
  assert.equal((await nick(env, b, 'SAVER')).status, 200, '놓아준 이름은 다른 사람이 쓸 수 있다');

  // 지우기: 남의 글은 안 되고 내 글은 된다. 보고 있던 사람은 지운 번호를 받는다
  r = await call(env, 'DELETE', `/api/chat/${b1.data.message.id}`, { token: a });
  assert.equal(r.status, 403);
  r = await call(env, 'DELETE', `/api/chat/${b1.data.message.id}`, { token: b });
  assert.equal(r.status, 200);
  r = await call(env, 'GET', `/api/chat?after=${b1.data.message.id}&delv=${delv}`, { token: a });
  assert.deepEqual(r.data.deleted, [b1.data.message.id]);
  assert.notEqual(r.data.delv, delv);
  r = await call(env, 'GET', `/api/chat?after=${b1.data.message.id}&delv=${r.data.delv}`, { token: a });
  assert.deepEqual(r.data.deleted, [], '이미 받은 지운 목록은 다시 안 보낸다');
  assert.equal((await call(env, 'DELETE', `/api/chat/${b1.data.message.id}`, { token: b })).status, 404);

  // 1분에 10개까지 (A 는 이미 1개 씀)
  let ok = 0; let last = null;
  for (let i = 0; i < 12; i++) { last = await say(env, a, `글 ${i}`); if (last.status === 201) ok++; else break; }
  assert.equal(ok, 9);
  assert.equal(last.status, 429);

  // 이전 글 더 보기
  r = await call(env, 'GET', '/api/chat?limit=3', { token: b });
  assert.deepEqual(r.data.messages.map((x) => x.body), ['글 6', '글 7', '글 8']);
  assert.equal(r.data.more, true);
  r = await call(env, 'GET', `/api/chat?limit=3&before=${r.data.messages[0].id}`, { token: b });
  assert.deepEqual(r.data.messages.map((x) => x.body), ['글 3', '글 4', '글 5']);
  r = await call(env, 'GET', `/api/chat?limit=4&after=${id1}`, { token: b });
  assert.deepEqual(r.data.messages.map((x) => x.body), ['글 0', '글 1', '글 2', '글 3']);
  assert.equal(r.data.more, true, '새 글이 더 있으면 이어서 받도록');
});

test('대화방 운영자: 새 글 알림, @대화명 답글 알림, 지우기·차단, 탈퇴하면 글과 대화명 삭제', async () => {
  const env = makeEnv();
  const op = await newUser(env);
  const u = await newUser(env);
  const v = await newUser(env);
  for (const [t, n] of [[op, '용기'], [u, '철수'], [v, '영희']]) assert.equal((await nick(env, t, n)).status, 200);

  // 관리자 토큰으로 운영자 지정
  let r = await call(env, 'POST', '/api/admin/chat', { body: { nick: '용기', role: 'admin' } });
  assert.equal(r.status, 403);
  r = await call(env, 'POST', '/api/admin/chat', { body: { nick: '용기', role: 'admin' }, headers: ADMIN_HDR });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.profile, { nick: '용기', admin: true, muted: false });
  assert.equal((await call(env, 'POST', '/api/admin/chat', { body: { nick: '없는이름' }, headers: ADMIN_HDR })).status, 404);

  // 운영자처럼 보이는 이름은 운영자 본인만 쓸 수 있고, 쿠팡처럼 보이는 이름은 운영자도 못 쓴다
  assert.equal((await nick(env, u, '관리인')).status, 400);
  r = await nick(env, op, '관리인');
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.me, { nick: '관리인', admin: true, muted: false });
  assert.equal((await nick(env, op, '쿠팡관리인')).status, 400);
  assert.equal((await nick(env, op, '용기')).status, 200);

  // 운영자·철수 기기에 알림 켜기 (시간대와 상관없이 바로 받게 밤에도 받기)
  for (const [t, name] of [[op, 'chat-op'], [u, 'chat-u']]) {
    await call(env, 'POST', '/api/push/subscribe', { token: t, body: { endpoint: `${pushBase}/push/${name}`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
    await call(env, 'PATCH', '/api/me', { token: t, body: { nightOk: true } });
  }

  // 사용자가 글을 쓰면 운영자에게 알림 (10분에 한 번까지)
  const q1 = await say(env, u, '앱이 멈춰요');
  assert.equal(q1.status, 201);
  await settle();
  assert.deepEqual(pushesTo('chat-op').map((p) => [p.payload.title, p.payload.body, p.payload.url]), [['💬 대화방에 새 글이 왔어요', '철수: 앱이 멈춰요', '/#/chat']]);
  const q2 = await say(env, v, '저도 그래요');
  await settle();
  assert.equal(pushesTo('chat-op').length, 1, '10분 안의 새 글은 다시 알리지 않는다');
  assert.equal(pushesTo('chat-u').length, 0, '운영자가 아닌 사람에게는 새 글 알림이 안 간다');

  // 운영자가 @철수님 으로 답하면 철수에게만 알림, 운영자 글에는 운영자 표시
  const a1 = await say(env, op, '@철수님 확인해 볼게요');
  assert.equal(a1.status, 201);
  assert.equal(a1.data.message.admin, true);
  await settle();
  assert.deepEqual(pushesTo('chat-u').map((p) => [p.payload.title, p.payload.body, p.payload.url]), [['💬 운영자가 답했어요', '@철수님 확인해 볼게요', '/#/chat']]);
  assert.equal(pushesTo('chat-op').length, 1, '운영자 자신의 글은 알리지 않는다');
  r = await call(env, 'GET', '/api/chat', { token: v });
  assert.deepEqual(r.data.messages.map((x) => [x.nick, x.admin]), [['철수', false], ['영희', false], ['용기', true]]);

  // 운영자는 남의 글을 지울 수 있다
  assert.equal((await call(env, 'DELETE', `/api/chat/${q2.data.message.id}`, { token: op })).status, 200);

  // 차단: 운영자만, 자기 자신은 안 됨. 차단하면 그 사람 글이 모두 지워지고 더 못 쓴다
  const q3 = await say(env, u, '두 번째 글');
  assert.equal((await call(env, 'POST', `/api/chat/${q3.data.message.id}/block`, { token: v })).status, 403);
  assert.equal((await call(env, 'POST', `/api/chat/${a1.data.message.id}/block`, { token: op })).status, 400);
  r = await call(env, 'POST', `/api/chat/${q3.data.message.id}/block`, { token: op });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.removed, 2);
  r = await say(env, u, '왜 막혔죠');
  assert.equal(r.status, 403);
  assert.equal(r.data.muted, true);
  r = await call(env, 'GET', '/api/chat', { token: u });
  assert.equal(r.data.me.muted, true);
  assert.deepEqual(r.data.messages.map((x) => x.nick), ['용기']);
  assert.equal((await nick(env, u, '철수2')).status, 403, '차단되면 대화명도 못 바꾼다');
  r = await call(env, 'GET', '/api/chat?after=0&delv=0', { token: v });
  assert.deepEqual(r.data.deleted.sort((x, y) => x - y), [q1.data.message.id, q2.data.message.id, q3.data.message.id].sort((x, y) => x - y));

  // 관리자 토큰으로 차단 풀기
  assert.equal((await call(env, 'POST', '/api/admin/chat', { body: { nick: '철수', muted: false }, headers: ADMIN_HDR })).status, 200);
  assert.equal((await say(env, u, '다시 쓸 수 있네요')).status, 201);

  // 탈퇴(내 데이터 모두 삭제)하면 그 사람 글과 대화명이 지워지고, 대화명은 다른 사람이 쓸 수 있다
  const v1 = await say(env, v, '곧 지울게요');
  const delvBefore = (await call(env, 'GET', '/api/chat', { token: op })).data.delv;
  assert.equal((await call(env, 'DELETE', '/api/me', { token: v })).status, 200);
  assert.equal(env.DB._sqlite.prepare("SELECT COUNT(*) AS n FROM chat_profiles WHERE nick = '영희'").get().n, 0);
  r = await call(env, 'GET', `/api/chat?after=0&delv=${delvBefore}`, { token: op });
  assert.ok(r.data.deleted.includes(v1.data.message.id));
  assert.ok(!r.data.messages.some((x) => x.nick === '영희'));
  const w = await newUser(env);
  assert.equal((await nick(env, w, '영희')).status, 200);
});

test('대화방 알림: 밤에는 아침에 한 번에, 대화방 소식만 모이면 대화방으로', async () => {
  const env = makeEnv();
  const op = await newUser(env);
  const u = await newUser(env);
  await nick(env, op, '운영하는사람');
  await nick(env, u, '민수');
  await call(env, 'POST', '/api/admin/chat', { body: { nick: '운영하는사람', role: 'admin' }, headers: ADMIN_HDR });
  const opId = (await call(env, 'GET', '/api/me', { token: op })).data.user.id;
  const uId = (await call(env, 'GET', '/api/me', { token: u })).data.user.id;
  await call(env, 'POST', '/api/push/subscribe', { token: op, body: { endpoint: `${pushBase}/push/night-op`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  await call(env, 'POST', '/api/push/subscribe', { token: u, body: { endpoint: `${pushBase}/push/night-u`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });

  const night = nextKstHour(Date.now(), 23);
  assert.equal(await notifyAdmins(env, '민수', '첫 글', night), 0);
  assert.equal(await notifyAdmins(env, '민수', '둘째 글', night + HOUR), 0);
  const pend = (id) => env.DB._sqlite.prepare('SELECT payload FROM pending_alerts WHERE user_id = ? ORDER BY id').all(id).map((r) => JSON.parse(r.payload));
  assert.deepEqual(pend(opId).map((p) => p.body), ['민수: 첫 글'], '밤사이 새 글은 한 번만 모아 둔다');
  assert.equal(await notifyMentioned(env, opId, '@민수 답이에요', night), 0);
  assert.deepEqual(pend(uId).map((p) => p.tag), ['chat-reply']);
  assert.equal(pushesTo('night-op').length + pushesTo('night-u').length, 0);

  // 가격 알림도 하나 쌓인 사람은 '밤사이 알림'으로, 대화방 소식만 둘이면 대화방으로 묶는다
  env.DB._sqlite.prepare('INSERT INTO pending_alerts (user_id, payload, created_at) VALUES (?, ?, ?)').run(uId, JSON.stringify({ title: '▼ 500원 내렸어요', body: 'x', url: '/#/', tag: 'w1' }), night);
  env.DB._sqlite.prepare('INSERT INTO pending_alerts (user_id, payload, created_at) VALUES (?, ?, ?)').run(opId, JSON.stringify({ title: '💬 운영자가 답했어요', body: 'y', url: '/#/chat', tag: 'chat-reply' }), night);
  const sent = await flushPending(env, nextKstHour(night, 9));
  assert.equal(sent, 2);
  assert.deepEqual(pushesTo('night-op').map((p) => [p.payload.title, p.payload.url]), [['💬 대화방 새 소식 2건', '/#/chat']]);
  assert.deepEqual(pushesTo('night-u').map((p) => [p.payload.title, p.payload.url]), [['🌙 밤사이 알림 2건', '/#/']]);
  assert.equal(env.DB._sqlite.prepare('SELECT COUNT(*) AS n FROM pending_alerts').get().n, 0);
});

test('대화방 글은 1년이 지나면 정리된다', async () => {
  const env = makeEnv();
  const a = await newUser(env);
  await nick(env, a, '오래된사람');
  const t0 = Date.now();
  await say(env, a, '최근 글');
  const aId = (await call(env, 'GET', '/api/me', { token: a })).data.user.id;
  env.DB._sqlite.prepare('INSERT INTO chat_messages (user_id, body, created_at) VALUES (?, ?, ?)').run(aId, '1년 넘은 글', t0 - 366 * 24 * HOUR);
  await runChecks(env, { now: t0 }); // 한 시간에 한 번 하는 정리 실행
  await runChecks(env, { now: t0 + 5 * 60 * 1000 }); // 그다음 실행에서 통계·오래된 글 정리
  const left = env.DB._sqlite.prepare('SELECT body FROM chat_messages').all().map((r) => r.body);
  assert.deepEqual(left, ['최근 글']);
});

test('가격이 바뀔 때마다 알림: 오를 때도, 6시간 제한 없이 / 설정에서 모든 상품에 한 번에 적용·끄기', async () => {
  fake.state.catalog[446] = { name: '변동알림 샴푸 1L', price: 10000, keywords: ['변동알림'] };
  fake.state.catalog[447] = { name: '변동알림 린스 1L', price: 8000, keywords: ['변동알림'] };
  const env = makeEnv();
  const token = await newUser(env);
  await call(env, 'PATCH', '/api/me', { token, body: { nightOk: true } });
  await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/every`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  await call(env, 'POST', '/api/resolve', { token, body: { text: '변동알림' } });
  const a = (await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '446', keyword: '변동알림' } })).data.watch;
  assert.equal(a.alertRule, 'any', '처음에는 조금이라도 내리면');
  // 내릴 때만 받는 다른 사람 (같은 상품)
  const other = await newUser(env);
  await call(env, 'POST', '/api/watches', { token: other, body: { kind: 'product', productId: '446', keyword: '변동알림' } });

  // 설정에서 모든 상품을 '가격이 바뀔 때마다'로 → 앞으로 추가하는 상품도
  assert.equal((await call(env, 'PATCH', '/api/me', { token, body: { alertRule: 'often' } })).status, 400);
  const all = await call(env, 'PATCH', '/api/me', { token, body: { alertRule: 'every' } });
  assert.deepEqual(all.data, { ok: true, alertRule: 'every', updated: 1 });
  let me = (await call(env, 'GET', '/api/me', { token })).data;
  assert.equal(me.user.alertRule, 'every');
  assert.deepEqual(me.watches.map((w) => w.alertRule), ['every']);
  const b = (await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '447', keyword: '변동알림' } })).data.watch;
  assert.equal(b.alertRule, 'every');
  assert.equal((await call(env, 'GET', '/api/me', { token: other })).data.watches[0].alertRule, 'any', '다른 사람 설정은 그대로');

  const mine = () => pushes.filter((p) => p.path === '/push/every').map((p) => p.payload);
  const run = (t, prices) => { fake.state.catalog[446].price = prices[0]; fake.state.catalog[447].price = prices[1]; return runChecks(env, { now: t }); };
  const t0 = Date.now();
  // 오를 때도 알림
  const s1 = await run(t0 + 2 * HOUR, [10500, 8000]);
  assert.equal(s1.changes, 1, JSON.stringify(s1));
  assert.deepEqual(mine().map((p) => p.title), ['▲ 500원 올랐어요 · 10,500원']);
  assert.match(mine()[0].body, /판매가 10,000원 → 10,500원/);
  // 2시간 뒤 내림 → 6시간 안이어도 알림
  await run(t0 + 4 * HOUR, [9900, 8000]);
  assert.equal(mine().at(-1).title, '▼ 600원 내렸어요 · 9,900원');
  // 한 번에 하나는 오르고 하나는 내리면 하나로 묶는다
  await run(t0 + 6 * HOUR, [10200, 7500]);
  assert.equal(mine().length, 3);
  assert.equal(mine().at(-1).title, '🔔 2개 알림의 가격이 바뀌었어요');

  // 받은 알림에도 오름·내림이 모두 남는다. 내릴 때만 받는 사람에게는 내림만
  const labels = (await call(env, 'GET', '/api/alerts', { token })).data.alerts.map((x) => x.label);
  assert.deepEqual(labels.sort(), ['▲ 300원 오름', '▲ 500원 오름', '▼ 500원 내림', '▼ 600원 내림']);
  assert.deepEqual((await call(env, 'GET', '/api/alerts', { token: other })).data.alerts.map((x) => x.label), ['▼ 600원 내림']);

  // 모든 상품 알림 끄기 → 가격이 바뀌어도 조용히, 새 상품도 꺼진 채로
  const off = await call(env, 'PATCH', '/api/me', { token, body: { alertRule: 'off' } });
  assert.equal(off.data.updated, 2);
  me = (await call(env, 'GET', '/api/me', { token })).data;
  assert.deepEqual(me.watches.map((w) => w.alertRule), ['off', 'off']);
  assert.equal(me.user.alertRule, 'off');
  await run(t0 + 8 * HOUR, [9000, 7000]);
  assert.equal(mine().length, 3, '끄면 가격 알림이 오지 않는다');
});

test('방문자 수: 한 사람(기기)은 하루에 한 번만 세고, 누적은 날마다 센 수를 더하며, 운영자만 본다', async () => {
  const env = makeEnv();
  const visits = () => Object.fromEntries(env.DB._sqlite.prepare('SELECT day, n FROM visits ORDER BY day').all().map((x) => [x.day, x.n]));
  const today = kstDay(Date.now());
  const yesterday = kstDay(Date.now() - 24 * HOUR);

  // 처음 온 두 사람 (앱을 여러 번 열어도 하루에 한 번)
  const a = await newUser(env);
  const b = await newUser(env);
  for (let i = 0; i < 3; i++) assert.equal((await call(env, 'GET', '/api/me', { token: a })).status, 200);
  assert.deepEqual(visits(), { [today]: 2 });

  // 이 일이 어제였던 것으로 돌려 놓고, 오늘 a 가 다시 오면 오늘 +1
  env.DB._sqlite.prepare('UPDATE visits SET day = ?').run(yesterday);
  env.DB._sqlite.prepare('UPDATE users SET created_at = created_at - ?, last_seen_at = last_seen_at - ?').run(24 * HOUR, 24 * HOUR);
  await call(env, 'GET', '/api/me', { token: a });
  await call(env, 'GET', '/api/me', { token: a });
  assert.deepEqual(visits(), { [yesterday]: 2, [today]: 1 });

  // 어젯밤 늦게 왔던 사람도 날짜가 바뀌었으니 오늘 +1
  env.DB._sqlite.prepare('UPDATE users SET last_seen_at = ? WHERE token_hash = ?').run(kstDayStart(Date.now()) - 1, await sha256Hex(b));
  const me = await call(env, 'GET', '/api/me', { token: b });
  assert.equal(me.data.user.admin, false);
  assert.deepEqual(visits(), { [yesterday]: 2, [today]: 2 });

  // 운영자만 볼 수 있다
  assert.equal((await call(env, 'GET', '/api/visitors')).status, 401);
  const no = await call(env, 'GET', '/api/visitors', { token: b });
  assert.equal(no.status, 403);
  assert.equal(no.data.error, '운영자만 볼 수 있어요.');
  assert.equal((await nick(env, a, '방문운영')).status, 200);
  assert.equal((await call(env, 'GET', '/api/visitors', { token: a })).status, 403, '대화명만으로는 운영자가 아니다');
  assert.equal((await call(env, 'POST', '/api/admin/chat', { body: { nick: '방문운영', role: 'admin' }, headers: ADMIN_HDR })).status, 200);
  assert.equal((await call(env, 'GET', '/api/me', { token: a })).data.user.admin, true);

  // 운영자는 세지 않는다: 어제 왔던 것으로 돌려 놓고 다시 와도 오늘 수는 그대로
  env.DB._sqlite.prepare('UPDATE users SET last_seen_at = ? WHERE token_hash = ?').run(kstDayStart(Date.now()) - HOUR, await sha256Hex(a));
  await call(env, 'GET', '/api/me', { token: a });
  assert.deepEqual(visits(), { [yesterday]: 2, [today]: 2 }, '운영자는 세지 않는다');
  assert.ok(env.DB._sqlite.prepare('SELECT last_seen_at FROM users WHERE token_hash = ?').get(await sha256Hex(a)).last_seen_at >= kstDayStart(Date.now()), '마지막으로 온 시각은 고친다');

  // 새로 온 사람 +1, 그 사람이 데이터를 지워도 센 수는 그대로
  const c = await newUser(env);
  assert.equal((await call(env, 'DELETE', '/api/me', { token: c })).status, 200);
  const r = await call(env, 'GET', '/api/visitors', { token: a });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.today, 3);
  assert.equal(r.data.yesterday, 2);
  assert.equal(r.data.total, 5);
  assert.equal(r.data.since, yesterday);
  assert.equal(r.data.days.length, 7);
  assert.deepEqual(r.data.days.slice(-2), [{ day: yesterday, n: 2 }, { day: today, n: 3 }]);
  assert.ok(r.data.days.slice(0, 5).every((x) => x.n === 0));
  assert.ok(r.data.exactFrom > 0);
  assert.equal((await call(env, 'GET', '/api/admin/stats', { headers: ADMIN_HDR })).data.visitors.total, 5);
  // 누가 왔는지는 남기지 않고 날짜별 합계만 둔다
  assert.deepEqual(env.DB._sqlite.prepare("SELECT name FROM pragma_table_info('visits')").all().map((x) => x.name), ['day', 'n']);
});

test('방문자 누적을 0부터 다시 시작하면(visits_from) 그 뒤에 처음 온 기기부터 센다 — 그날 먼저 왔던 기기도 다시 오면 센다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  const db = env.DB._sqlite;
  const id = db.prepare('SELECT id FROM users WHERE token_hash = ?').get(await sha256Hex(token)).id;
  const visits = () => Object.fromEntries(db.prepare('SELECT day, n FROM visits ORDER BY day').all().map((x) => [x.day, x.n]));
  const come = (t) => env.DB.batch([countFirstVisit(env.DB, id, t), env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(t, id)]);
  const noon = Date.UTC(2026, 11, 20, 3); // 12월 20일 낮 12시 (한국 시간)

  // 10시에 왔고, 11시에 누적을 0부터 다시 시작
  db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(noon - 2 * HOUR, id);
  db.exec('DELETE FROM visits');
  db.prepare("UPDATE meta SET value = ? WHERE key = 'visits_from'").run(String(noon - HOUR));
  await come(noon); // 다시 시작한 뒤 처음 → +1
  await come(noon + 2 * HOUR); // 같은 날 또 → 그대로
  assert.deepEqual(visits(), { '2026-12-20': 1 });
  await come(noon + 22 * HOUR); // 다음 날 → +1
  assert.deepEqual(visits(), { '2026-12-20': 1, '2026-12-21': 1 });
});

// 이 시각부터: 분이 50 미만이라 정기 확인이 사용자 몫을 남기고 계획대로 쓴다
const quarterPast = (ms) => Math.ceil(ms / HOUR) * HOUR + 10 * MIN_MS;

test('알림을 켠 사람이 있는 상품부터 확인하고, 아무도 알림을 받지 않는 상품도 하루 넘게 밀리지는 않는다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '40', CHECK_INTERVAL_MIN: '180' }); // 한 번 실행에 3번
  const tokenA = await newUser(env);
  await call(env, 'POST', '/api/watches', { token: tokenA, body: { kind: 'product', productId: '222', keyword: '이어폰' } });
  addSub(env, userIdOf(env)); // A 는 이 기기에서 푸시 알림을 켰다
  const tokenB = await newUser(env);
  await call(env, 'POST', '/api/watches', { token: tokenB, body: { kind: 'product', productId: '111', keyword: '샘물' } });
  const t0 = quarterPast(Date.now() + 2 * HOUR);
  // B 의 상품이 더 오래 밀려 있어도, 알림을 받을 사람이 있는 A 의 상품을 먼저 확인한다
  env.DB._sqlite.exec(`UPDATE products SET next_check_at = ${t0 - 2 * HOUR} WHERE id = '111'; UPDATE products SET next_check_at = ${t0 - HOUR} WHERE id = '222'`);
  let n = fake.calls.length;
  const s1 = await runChecks(env, { now: t0 });
  assert.deepEqual(searchesSince(n), ['이어폰', '샘물'], JSON.stringify(s1));
  assert.equal(s1.alerted, 1, '알림을 받을 사람이 있는 것 1개');
  assert.equal(s1.active, 2);
  // 알림을 받지 않는 상품이 하루쯤(간격 3시간 + 21시간) 넘게 밀리면 먼저 확인한다
  assert.equal(quietWait(3 * HOUR), 21 * HOUR);
  env.DB._sqlite.exec(`UPDATE products SET next_check_at = ${t0 - 23 * HOUR} WHERE id = '111'; UPDATE products SET next_check_at = ${t0 - HOUR} WHERE id = '222'`);
  n = fake.calls.length;
  await runChecks(env, { now: t0 + 15 * MIN_MS }); // 같은 검색어는 10분 동안 저장해 둔 결과를 쓰므로 그 뒤에
  assert.deepEqual(searchesSince(n), ['샘물', '이어폰']);
  // 알림을 꺼 둔 상품은 푸시를 켜 둔 사람이라도 먼저 확인할 까닭이 없다
  env.DB._sqlite.exec(`UPDATE watches SET notify_drop = 0; UPDATE products SET next_check_at = ${t0 - 2 * HOUR} WHERE id = '111'; UPDATE products SET next_check_at = ${t0 - HOUR} WHERE id = '222'`);
  n = fake.calls.length;
  await runChecks(env, { now: t0 + 30 * MIN_MS });
  assert.deepEqual(searchesSince(n), ['샘물', '이어폰']);
  // 앱에는 알림 켠 상품·나머지 상품의 확인 간격을 따로 알려 준다 (여유가 많으면 둘 다 3시간)
  const me = await call(env, 'GET', '/api/me', { token: tokenA });
  assert.equal(me.data.status.cycleMin, 180);
  assert.equal(me.data.status.quietCycleMin, 180);
});

test('확인 간격 어림: 알림 켠 상품이 먼저, 나머지는 남는 횟수로 (밀려도 하루쯤에서 멈춘다)', () => {
  assert.deepEqual(checkCycles(5, 5, 8, 3, 21), { alert: 3, quiet: 3 }, '여유가 있으면 모두 3시간마다');
  const roomy = checkCycles(18, 47, 9, 3, 21); // 알림 켠 상품 18개는 시간당 6번이면 되고, 남는 3번으로 나머지 47개를
  assert.equal(roomy.alert, 3);
  assert.ok(Math.abs(roomy.quiet - 47 / 3) < 0.01, JSON.stringify(roomy));
  const tight = checkCycles(18, 47, 7.5, 3, 21); // 남는 횟수가 적으면 나머지는 하루쯤, 알림 켠 상품은 조금 늦어진다
  assert.ok(tight.alert > 3 && tight.alert < 3.5, JSON.stringify(tight));
  assert.ok(Math.abs(tight.quiet - (tight.alert + 21)) < 0.01);
  assert.ok(Math.abs(18 / tight.alert + 47 / tight.quiet - 7.5) < 0.01, '한 시간에 확인하는 수가 맞는다');
  const crowded = checkCycles(40, 40, 8, 3, 21); // 알림 켠 상품만으로도 넘치면 둘 다 늦어진다
  assert.ok(crowded.alert > 5.5 && crowded.alert < 7, JSON.stringify(crowded));
});

test('쿠팡이 읽을 수 없는 응답을 주면 "못 찾음"으로 세지 않고 15분 뒤 다시 확인한다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100' });
  const token = await newUser(env);
  await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '222', keyword: '이어폰' } });
  const t0 = quarterPast(Date.now() + 2 * HOUR);
  env.DB._sqlite.exec('UPDATE products SET next_check_at = 0');
  fake.state.garbled = true;
  let s;
  try { s = await runChecks(env, { now: t0 }); } finally { fake.state.garbled = false; }
  assert.equal(s.errors, 1, JSON.stringify(s));
  const p = env.DB._sqlite.prepare("SELECT miss_count, status, next_check_at FROM products WHERE id = '222'").get();
  assert.equal(p.miss_count, 0);
  assert.equal(p.status, 'pending');
  assert.equal(p.next_check_at, t0 + 15 * MIN_MS);
  const err = JSON.parse(env.DB._sqlite.prepare("SELECT value FROM meta WHERE key = 'last_api_error'").get().value);
  assert.match(err.message, /읽을 수 없는 응답/);
  // 사용자 검색도 '결과 없음'이 아니라 '잠시 후 다시'로 알려 준다
  fake.state.garbled = true;
  let r;
  try { r = await call(env, 'POST', '/api/resolve', { token, body: { text: '새 이어폰 찾기' } }); } finally { fake.state.garbled = false; }
  assert.equal(r.data.unavailable, true, JSON.stringify(r.data));
  assert.ok(!r.data.empty);
});

test('확인할 상품이 밀려 있어도 오래된 특가 목록은 한 시간에 하나씩 갱신한다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '4' }); // 사용자 몫 2번, 정기 확인은 한 번에 1번
  const token = await newUser(env);
  await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '222', keyword: '이어폰' } });
  env.DB._sqlite.exec('DELETE FROM api_log; UPDATE products SET next_check_at = 0'); // 이번 시간에 아직 안 부른 것으로
  const t0 = quarterPast(Date.now() + 2 * HOUR);
  const s1 = await runChecks(env, { now: t0 });
  assert.equal(s1.feed, 'goldbox', JSON.stringify(s1));
  assert.equal(s1.checked, 0, '이번 실행의 1번은 특가 목록에');
  env.DB._sqlite.exec('DELETE FROM api_log');
  const s2 = await runChecks(env, { now: t0 + 5 * MIN_MS });
  assert.equal(s2.feed, undefined, '한 시간이 지나야 다음 목록');
  assert.equal(s2.checked, 1);
  env.DB._sqlite.exec('DELETE FROM api_log; UPDATE products SET next_check_at = 0');
  const s3 = await runChecks(env, { now: t0 + 65 * MIN_MS });
  assert.equal(s3.feed, FEEDS[1][0], '오늘의 특가는 6시간 동안 그대로 쓰고, 다음 오래된 목록을');
  assert.equal(FEEDS.find(([k]) => k === 'goldbox')[2], 6 * HOUR);
  assert.ok(FEEDS.filter(([k]) => k.startsWith('best:')).every(([, , ttl]) => ttl === 24 * HOUR), '분야별 베스트는 하루에 한 번');
});

test('한 번의 실행에서 앞의 검색 결과로 이미 가격을 확인한 상품은 따로 검색하지 않는다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100' });
  const token = await newUser(env);
  await call(env, 'POST', '/api/resolve', { token, body: { text: '생수' } });
  await call(env, 'POST', '/api/watches', { token, body: { kind: 'keyword', keyword: '생수' } });
  const prod = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId: '111', vendorItemId: '2', keyword: '생수' } });
  assert.equal(prod.data.watch.ref, '111:2');
  const t0 = quarterPast(Date.now() + 2 * HOUR);
  // 특가 목록은 모두 막 받아 온 것으로 (이번 실행에서 특가 목록이 상품을 먼저 확인하지 않게)
  for (const [key] of FEEDS) env.DB._sqlite.prepare('INSERT OR REPLACE INTO feed_cache (key, data, fetched_at) VALUES (?, ?, ?)').run(key, '[]', t0);
  env.DB._sqlite.exec(`UPDATE keywords SET next_check_at = ${t0 - 2 * HOUR}; UPDATE products SET next_check_at = ${t0 - HOUR}`);
  fake.state.catalog[111].price = 8800;
  const n = fake.calls.length;
  const s = await runChecks(env, { now: t0 });
  assert.deepEqual(searchesSince(n), ['생수'], JSON.stringify(s));
  assert.equal(s.skipped, 1, JSON.stringify(s));
  assert.equal(s.calls, 1);
  const p = env.DB._sqlite.prepare("SELECT price, next_check_at FROM products WHERE id = '111:2'").get();
  assert.equal(p.price, 8800);
  assert.ok(p.next_check_at >= t0 + HOUR);
  fake.state.catalog[111].price = 9900;
});

// ---------- 쿠팡 호출 한도 (공식: 검색 1분 50번, 모든 API 1분 100번 / 실제로 받아 주는 한 시간 수는 알아 가며) ----------
const logCalls = (env, n, t, kind = 'search') => { const ins = env.DB._sqlite.prepare('INSERT INTO api_log (t, kind, ok) VALUES (?, ?, 1)'); for (let i = 0; i < n; i++) ins.run(t, kind); };
const apiLevel = (env) => JSON.parse(env.DB._sqlite.prepare("SELECT value FROM meta WHERE key = 'api_level'").get()?.value || 'null');
const shiftLevel = (env, field, ms) => env.DB._sqlite.prepare(`UPDATE meta SET value = json_set(value, '$.${field}', json_extract(value, '$.${field}') - ?) WHERE key = 'api_level'`).run(ms);

test('한 시간 수는 12번부터: 평소에는 넘지 않고, 55분 실행이 더 불러 봐서 결과가 오면 그만큼 늘린다 (최대 API_HOURLY_LIMIT)', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '16', API_HOURLY_START: '12' });
  await ensureSchema(env.DB);
  const hs = hourOf(Date.now());
  logCalls(env, 12, hs);
  const api = makeApi(env);
  let st = await api.budget.state(Date.now());
  assert.deepEqual({ limit: st.limit, remaining: st.remaining, probeRemaining: st.probeRemaining }, { limit: 12, remaining: 0, probeRemaining: 3 });
  const n0 = fake.calls.length;
  await assert.rejects(api.search('생수'), (e) => e.budget && e.reason === 'hour' && e.limit === 12 && e.resetAt === hs + HOUR);
  assert.equal(fake.calls.length, n0, '평소에는 12번을 넘겨 부르지 않는다');
  api.probe = true; // 55분 실행
  assert.equal((await api.search('생수')).length, 2);
  assert.equal(apiLevel(env).level, 13, '13번째에도 결과가 왔다');
  await api.search('이어폰');
  await api.search('샘물');
  st = await api.budget.state(Date.now());
  assert.deepEqual({ limit: st.limit, probeLimit: st.probeLimit }, { limit: 15, probeLimit: 16 }, '최대 16번까지만 늘려 본다');
  await api.search('생수 2L');
  await assert.rejects(api.search('생수 6개'), (e) => e.budget && e.reason === 'hour');
  assert.equal((await api.budget.state(Date.now())).limit, 16);
});

test('정기 확인은 55분에만 지금 수보다 더 불러 본다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100', API_HOURLY_START: '12' });
  const token = await newUser(env);
  for (const [productId, keyword] of [['222', '이어폰'], ['111', '샘물']]) {
    const w = await call(env, 'POST', '/api/watches', { token, body: { kind: 'product', productId, keyword } });
    assert.equal(w.status, 201);
  }
  const db = env.DB._sqlite;
  const hs = hourOf(Date.now());
  db.exec('DELETE FROM api_log; DELETE FROM search_cache; UPDATE products SET next_check_at = 0');
  for (const [k] of FEEDS) db.prepare('INSERT OR REPLACE INTO feed_cache (key, data, fetched_at) VALUES (?, ?, ?)').run(k, '[]', hs + HOUR);
  logCalls(env, 12, hs);
  const s1 = await runChecks(env, { now: hs + 50 * MIN_MS });
  assert.equal(s1.calls, 0, `50분: 12번을 다 썼으니 쉰다 ${JSON.stringify(s1)}`);
  assert.equal(s1.level, 12);
  const s2 = await runChecks(env, { now: hs + 55 * MIN_MS + 13000 });
  assert.equal(s2.calls, 2, JSON.stringify(s2));
  assert.equal(apiLevel(env).level, 14);
  assert.equal((await new Budget(env).state(Date.now())).limit, 14, '다음 시간부터 한 시간에 14번');
});

test('쿠팡이 빈 결과를 주기 시작하면 그때까지 된 수로 낮추고, 하루 동안은 더 늘려 보지 않는다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100', API_HOURLY_START: '15' });
  await ensureSchema(env.DB);
  const hs = hourOf(Date.now());
  logCalls(env, 13, hs);
  const api = makeApi(env);
  fake.state.emptySearch = true;
  try {
    const n0 = fake.calls.length;
    await assert.rejects(api.search('샘물'), (e) => e.budget && e.reason === 'throttle' && e.resetAt === hs + HOUR);
    assert.deepEqual(searchesSince(n0), ['샘물', '생수']);
    assert.equal(apiLevel(env).level, 13, '13번까지는 결과가 왔다');
    const st = await api.budget.state(Date.now());
    assert.deepEqual({ limit: st.limit, remaining: st.remaining, full: st.full, held: st.held }, { limit: 13, remaining: 0, full: true, held: true });
    const n1 = fake.calls.length;
    await assert.rejects(api.goldbox(), (e) => e.budget && e.reason === 'throttle');
    assert.equal(fake.calls.length, n1, '이번 시간에는 다른 API 도 부르지 않는다');
  } finally { fake.state.emptySearch = false; }
  // 다음 시간: 13번까지 쓰고, 하루 동안은 더 불러 보지 않는다
  shiftLevel(env, 'fullHour', HOUR);
  let st = await api.budget.state(Date.now());
  assert.deepEqual({ limit: st.limit, full: st.full, probeLimit: st.probeLimit }, { limit: 13, full: false, probeLimit: 13 });
  // 하루가 지나면 다시 늘려 본다
  shiftLevel(env, 'throttledAt', 25 * HOUR);
  st = await api.budget.state(Date.now());
  assert.equal(st.probeLimit, 16);
  // 정각 직후(5번 미만)에 막히면 쿠팡 쪽 문제일 수 있어 수는 낮추지 않고, 이번 시간만 쉰다
  env.DB._sqlite.exec("DELETE FROM api_log; DELETE FROM meta WHERE key = 'api_level'");
  logCalls(env, 2, hs);
  fake.state.emptySearch = true;
  try { await assert.rejects(api.search('샘물'), (e) => e.reason === 'throttle'); } finally { fake.state.emptySearch = false; }
  assert.equal(apiLevel(env).level, 15);
  assert.equal((await api.budget.state(Date.now())).full, true);
});

test('쿠팡 공식 한도(검색 1분 50번, 모든 API 1분 100번)의 80%에서 멈춘다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '1000' });
  await ensureSchema(env.DB);
  const now = Date.now();
  logCalls(env, 40, now - 30 * 1000, 'search');
  const api = makeApi(env);
  const n0 = fake.calls.length;
  await assert.rejects(api.search('생수'), (e) => e.budget && e.reason === 'minute' && e.resetAt === now + 30 * 1000);
  assert.ok((await api.goldbox()).length > 0, '검색이 아닌 API 는 더 부를 수 있다');
  logCalls(env, 39, now - 20 * 1000, 'best'); // 지난 1분에 모두 80번
  await assert.rejects(api.goldbox(), (e) => e.budget && e.reason === 'minute');
  assert.equal(fake.calls.length, n0 + 1);
  // 사용자에게는 몇 시 몇 분 이후에 다시 하면 되는지 알려 준다
  const token = await newUser(env);
  const r = await call(env, 'POST', '/api/resolve', { token, body: { text: '이어폰' } });
  assert.equal(r.data.budget, true);
  assert.match(r.data.message, /쿠팡 검색 한도에 막혀서 지금은 찾을 수 없어요\. (오전|오후|낮|밤) \d+시( \d+분)?\(1분 뒤\) 이후에 다시 시도해 주세요\./);
  // 1분이 지난 호출은 세지 않는다
  env.DB._sqlite.prepare('UPDATE api_log SET t = t - ?').run(MIN_MS);
  assert.equal((await api.search('생수')).length, 2);
});

test('쿠팡이 호출 한도 경고를 보내면 24시간 동안 부르지 않고 운영자에게 바로 알린다', async () => {
  const env = makeEnv();
  const token = await newUser(env);
  const opId = userIdOf(env);
  const db = env.DB._sqlite;
  db.prepare("INSERT INTO chat_profiles (user_id, nick, nick_key, role, created_at, updated_at) VALUES (?, '관리', '관리', 'admin', 0, 0)").run(opId);
  db.prepare('UPDATE users SET night_ok = 1 WHERE id = ?').run(opId); // 밤에 시험해도 바로 보낸다
  await call(env, 'POST', '/api/push/subscribe', { token, body: { endpoint: `${pushBase}/push/op-warn`, keys: { p256dh: subKeys.p256dh, auth: subKeys.auth } } });
  const t0 = Date.now();
  fake.state.failWith = { status: 200, body: { rCode: '400', rMessage: 'API 호출 한도를 초과했습니다. 시간당 호출 가능 횟수: 10회' } };
  let r;
  try { r = await call(env, 'POST', '/api/resolve', { token, body: { text: '생수' } }); } finally { fake.state.failWith = null; }
  assert.equal(r.status, 200);
  assert.equal(r.data.unavailable, true);
  const paused = Number(db.prepare("SELECT value FROM meta WHERE key = 'api_paused_until'").get().value);
  assert.ok(paused >= t0 + 24 * HOUR && paused <= Date.now() + 24 * HOUR, '24시간 동안 멈춘다');
  assert.match(JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'last_api_error'").get().value).message, /호출 한도 경고: 200 400 API 호출 한도를 초과했습니다\. 시간당 호출 가능 횟수: 10회/);
  const p = pushesTo('op-warn').at(-1);
  assert.ok(p, '운영자에게 알림이 간다');
  assert.equal(p.payload.title, '⚠️ 쿠팡 API 호출 한도 경고');
  assert.match(p.payload.body, /24시간 동안 쿠팡 조회를 멈춰요/);
  const n0 = fake.calls.length;
  const r2 = await call(env, 'POST', '/api/resolve', { token, body: { text: '이어폰' } });
  assert.equal(r2.data.budget, true);
  assert.match(r2.data.message, /쿠팡 검색 한도에 막혀서 지금은 찾을 수 없어요\. (내일 )?(오전|오후|낮|밤) \d+시( \d+분)?\(약 24시간 뒤\) 이후에 다시 시도해 주세요\./);
  const s = await runChecks(env, { now: Date.now() + HOUR });
  assert.equal(s.stopped, 'paused');
  assert.equal(fake.calls.length, n0, '그동안 쿠팡을 부르지 않는다');
});

test('특가·베스트 목록이 빈 채로 오면 예전 목록을 지우지 않고, 그 목록은 한 시간 뒤에 다시 받아 온다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100' });
  await ensureSchema(env.DB);
  const db = env.DB._sqlite;
  const t0 = quarterPast(Date.now());
  const old = [{ productId: '111', vendorItemId: '2', name: '예전 특가', price: 1000, url: 'https://link.coupang.com/a/old' }];
  db.prepare("INSERT INTO feed_cache (key, data, fetched_at) VALUES ('goldbox', ?, ?)").run(JSON.stringify(old), t0 - 7 * HOUR);
  for (const [k] of FEEDS) if (k !== 'goldbox') db.prepare('INSERT INTO feed_cache (key, data, fetched_at) VALUES (?, ?, ?)').run(k, '[]', t0);
  const goldboxCalls = (n) => fake.calls.slice(n).filter((c) => c.path.endsWith('/products/goldbox')).length;
  let n0 = fake.calls.length;
  fake.state.emptyFeeds = true;
  let s1;
  try { s1 = await runChecks(env, { now: t0 }); } finally { fake.state.emptyFeeds = false; }
  assert.equal(goldboxCalls(n0), 1);
  const row = db.prepare("SELECT data, fetched_at FROM feed_cache WHERE key = 'goldbox'").get();
  assert.equal(row.fetched_at, t0 - 7 * HOUR, '받은 시각을 바꾸지 않는다');
  assert.match(row.data, /예전 특가/);
  assert.equal(s1.feedFails.goldbox, t0);
  n0 = fake.calls.length;
  await runChecks(env, { now: t0 + 10 * MIN_MS });
  assert.equal(goldboxCalls(n0), 0, '한 시간 안에는 다시 받지 않는다');
  const s3 = await runChecks(env, { now: t0 + HOUR + MIN_MS });
  assert.equal(goldboxCalls(n0), 1);
  assert.equal(s3.feed, 'goldbox');
  assert.equal(s3.feedFails, undefined);
  assert.ok(!db.prepare("SELECT data FROM feed_cache WHERE key = 'goldbox'").get().data.includes('예전 특가'));
});

test('앱 상태와 운영 통계는 지금 쓰는 한 시간 수(쿠팡이 받아 준 만큼)로 계산한다', async () => {
  const env = makeEnv({ API_HOURLY_LIMIT: '100', API_HOURLY_START: '12', CHECK_INTERVAL_MIN: '180' });
  const token = await newUser(env);
  const db = env.DB._sqlite;
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_run', ?)").run(JSON.stringify({ at: Date.now(), active: 100, alerted: 50 }));
  let st = await call(env, 'GET', '/api/admin/stats', { headers: ADMIN_HDR });
  assert.deepEqual({ limit: st.data.apiHourlyLimit, max: st.data.apiHourlyMax }, { limit: 12, max: 100 });
  const slow = (await call(env, 'GET', '/api/me', { token })).data.status;
  assert.ok(slow.cycleMin > 180, `한 시간 12번으로는 알림 켠 50개도 3시간 안에 다 못 본다 (${slow.cycleMin}분)`);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('api_level', ?)").run(JSON.stringify({ level: 30, raisedAt: Date.now() }));
  st = await call(env, 'GET', '/api/admin/stats', { headers: ADMIN_HDR });
  assert.equal(st.data.apiHourlyLimit, 30);
  const fast = (await call(env, 'GET', '/api/me', { token })).data.status;
  assert.equal(fast.cycleMin, 180);
  assert.ok(fast.quietCycleMin < slow.quietCycleMin);
});

test('다시 시도할 시각은 한국 시각으로: 오늘은 시각만, 다른 날은 "내일"·날짜, 0시대는 그 전날 밤 12시로', () => {
  const K = (d, h, m = 0) => Date.UTC(2026, 11, d, h - 9, m); // 2026-12-d h:m (한국 시각)
  const cases = [
    [K(28, 22), K(28, 21, 31), '오후 10시(29분 뒤)'],
    [K(28, 21, 32), K(28, 21, 31), '오후 9시 32분(1분 뒤)'],
    [K(29, 21, 31), K(28, 21, 31), '내일 오후 9시 31분(약 24시간 뒤)'],
    [K(29, 0), K(28, 23, 30), '밤 12시(30분 뒤)'],
    [K(29, 0, 5), K(28, 23, 30), '밤 12시 5분(35분 뒤)'],
    [K(29, 0, 30), K(28, 8), '밤 12시 30분(약 17시간 뒤)'],
    [K(30, 0, 30), K(28, 8), '내일 밤 12시 30분(약 41시간 뒤)'],
    [K(29, 12), K(28, 21, 31), '내일 낮 12시(약 14시간 뒤)'],
    [K(30, 10, 5), K(28, 21, 31), '12월 30일 오전 10시 5분(약 37시간 뒤)'],
    [K(29, 1), K(29, 0, 20), '오전 1시(40분 뒤)'],
  ];
  for (const [t, now, want] of cases) assert.equal(retryAt(t, now), want);
  assert.equal(clockText(K(28, 9, 5), K(28, 8)), '오전 9시 5분');
});
