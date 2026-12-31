'use strict';
// 상품 작업(판매중지·삭제)을 맡겨 두고 자리를 비웠을 때 생길 수 있는 일들 - 마켓만 흉내 내고 작업 엔진은 실제 것
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Db } = require('../src/db');
const { ProductStore, ProductService } = require('../src/products');
const { getConnector } = require('../src/connectors');
const { troubleOf, itemFailure } = require('../src/connectors/http');

const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const httpError = (status, message = `HTTP ${status}`) => Object.assign(new Error(message), { status });

async function until(fn, what = '조건', ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(3);
  }
  throw new Error(`시간 초과: ${what}`);
}

// 스마트스토어 하나 + 1년 넘게 안 팔린 상품 n개. handle(key) 가 상품마다 마켓이 하는 일 (오류를 던지면 그 오류가 남)
function setup(t, n, { concurrency = 3 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orderhub-jobs-'));
  const db = new Db(path.join(dir, 't.db'));
  const now = Date.now();
  db.run(
    "INSERT INTO stores(type, name, enabled, credentials, state, last_success_at, created_at) VALUES('naver', '스토어', 1, '', ?, ?, ?)",
    JSON.stringify({ coverageFrom: iso(now - 400 * DAY).slice(0, 10) }),
    iso(now),
    iso(now - 400 * DAY)
  );
  const store = db.get('SELECT * FROM stores');
  const products = new ProductStore(db);
  const list = Array.from({ length: n }, (_, i) => ({ key: String(i + 1), name: `상품 ${i + 1}`, status: 'SALE', regAt: iso(now - (900 - i) * DAY), matchKeys: [String(i + 1)] }));
  products.replaceAll(store, list);
  const connector = getConnector('naver');
  const orig = { deleteProducts: connector.deleteProducts, fetchProducts: connector.fetchProducts, productSpeed: connector.productSpeed };
  const market = { calls: [], deleted: new Set(), handle: () => {}, list };
  connector.productSpeed = { perSec: 1000, concurrency };
  connector.deleteProducts = async (ctx, items) => {
    const out = { ok: [], failed: [], gone: [] };
    for (const p of items) {
      market.calls.push(p.key);
      await sleep(1);
      try {
        await market.handle(p.key);
        if (market.deleted.has(p.key)) out.gone.push(p.key);
        else {
          market.deleted.add(p.key);
          out.ok.push(p.key);
        }
      } catch (e) {
        if (troubleOf(e)) return { ...out, error: e };
        out.failed.push(itemFailure(p.key, e));
      }
    }
    return out;
  };
  connector.fetchProducts = async () => market.list;
  const sync = { config: { productRetryMs: 2, productPerSec: 0 }, ctxFor: (s) => ({ store: s, creds: {}, config: sync.config }), backfillState: null, intervalMs: () => 300000, backfill: async () => {} };
  const sent = [];
  const make = () => new ProductService({ db, products, sync, notifier: { send: async (m) => sent.push(m) } });
  const svc = make();
  t.after(() => {
    svc.paused = true;
    clearTimeout(svc.wakeTimer);
    Object.assign(connector, orig);
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    db,
    store,
    products,
    market,
    sync,
    sent,
    svc,
    make,
    ids: () => products.list(store.id).map((p) => p.id),
    idle: () => until(() => (!svc.running.size && !svc.waiting.length ? svc.work() : null), '작업이 다 끝남'),
    setSynced: (msAgo) => db.run('UPDATE stores SET last_success_at = ? WHERE id = ?', msAgo === null ? null : iso(Date.now() - msAgo), store.id),
    events: (like) => db.all('SELECT message FROM events WHERE message LIKE ?', like).map((e) => e.message),
  };
}

const counts = (j) => [j.total, j.ok, j.failedCount, j.skipped, j.left, j.error];

test('답을 못 받고 끊겼지만 실제로는 지워진 상품: 다시 보내서 없다고 하면 성공으로', async (t) => {
  const x = setup(t, 10);
  let drops = 2;
  x.market.handle = (key) => {
    if (drops > 0 && !x.market.deleted.has(key)) {
      drops--;
      x.market.deleted.add(key); // 마켓은 지웠는데
      throw Object.assign(new Error('연결 끊김'), { network: true }); // 답은 못 받음
    }
  };
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  const w = await x.idle();
  assert.deepEqual(counts(w.done[0]), [10, 10, 0, 0, 0, null]);
  assert.equal(x.products.list(x.store.id).length, 0);
});

test('다른 데서 이미 지운 상품은 실패가 아니라 "이미 없어짐"으로', async (t) => {
  const x = setup(t, 6);
  x.market.deleted.add('2').add('5');
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  const w = await x.idle();
  assert.deepEqual(counts(w.done[0]), [6, 4, 0, 2, 0, null]);
});

test('마켓 서버 오류(HTTP 500)가 잠깐 나면: 실패로 쌓지 않고 멈췄다가 남은 것부터', async (t) => {
  const x = setup(t, 200);
  x.sync.config.productRetryMs = 3000;
  let broken = false;
  x.market.handle = () => {
    if (broken) throw httpError(500, 'Internal Server Error');
  };
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  await until(() => x.market.deleted.size >= 20, '20개 삭제');
  broken = true;
  const before = x.market.calls.length;
  const w = await until(() => (x.svc.work().waiting[0]?.retryAt ? x.svc.work() : null), '잠시 멈춤');
  assert.ok(x.market.calls.length - before <= 30, `오류가 이어지면 ${x.market.calls.length - before}번만 보내고 멈춤 (200개를 다 보내 보지 않음)`);
  assert.equal(w.waiting[0].done, x.market.deleted.size);
  assert.match(w.waiting[0].reason, /Internal Server Error/);
  broken = false;
  x.svc.retryNow(w.waiting[0].id);
  assert.deepEqual(counts((await x.idle()).done[0]), [200, 200, 0, 0, 0, null]);
});

test('한 상품만 계속 서버 오류면: 나머지는 다 하고 그 상품은 세 번 해 본 뒤 실패로', async (t) => {
  const x = setup(t, 30);
  x.market.handle = (key) => {
    if (key === '3') throw httpError(500, '이 상품만 오류');
  };
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  const w = await x.idle();
  assert.deepEqual(counts(w.done[0]), [30, 29, 1, 0, 0, null]);
  assert.deepEqual(w.done[0].failed.map((f) => [f.name, f.message]), [['상품 3', '이 상품만 오류']]);
  assert.equal(x.market.calls.filter((k) => k === '3').length, 3);
});

test('마켓 전체가 오래 안 되면(주문 수집도 안 됨): 상품이 몇 개뿐이어도 실패로 치지 않고 될 때까지 기다림', async (t) => {
  const x = setup(t, 2);
  x.setSynced(3600 * 1000); // 1시간째 주문 수집이 안 되는 중
  let down = true;
  x.market.handle = () => {
    if (down) throw httpError(503, '시스템 점검 중');
  };
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  await until(() => (x.db.getSetting('product_tasks', [])[0]?.retries || 0) >= 7, '일곱 번 다시');
  let w = x.svc.work();
  assert.equal(w.done.length, 0, '아직 끝난 게 아님');
  assert.equal(x.sent.length, 0);
  assert.equal(x.events('%잠시 멈춤%').length, 1, '같은 이유로 다시 멈춘 것은 이력에 한 번만');
  down = false;
  w = await x.idle();
  assert.deepEqual(counts(w.done[0]), [2, 2, 0, 0, 0, null]);
  assert.equal(x.sent.length, 1);
});

test('되다가 권한 오류가 나면: 바로 버리지 않고 몇 번 다시 / 계속 안 되면 중단하고 알림', async (t) => {
  const x = setup(t, 40);
  let denied = false;
  x.market.handle = () => {
    if (denied) throw httpError(403, '권한이 없습니다');
  };
  x.sync.config.productRetryMs = 3000;
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  await until(() => x.market.deleted.size >= 10, '10개 삭제');
  denied = true;
  let w = await until(() => (x.svc.work().waiting[0]?.retryAt ? x.svc.work() : null), '잠시 멈춤');
  assert.match(w.waiting[0].reason, /권한이 없습니다/);
  const did = x.market.deleted.size;
  // 계속 안 되면 다섯 번 더 해 보고 중단
  x.sync.config.productRetryMs = 2;
  x.svc.retryNow(w.waiting[0].id);
  w = await x.idle();
  assert.deepEqual(counts(w.done[0]), [40, did, 0, 0, 40 - did, '권한이 없습니다']);
  assert.match(x.sent[0].title, /중단됐어요/);
  // 고친 뒤 다시 맡기면 남은 것부터
  denied = false;
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  assert.deepEqual(counts((await x.idle()).done[0]), [40 - did, 40 - did, 0, 0, 0, null]);
});

test('팔린 상품이 여러 종류인데 상품 목록과 하나도 안 맞으면: 상품번호가 어긋난 것이라 정리하지 않음', async (t) => {
  const x = setup(t, 5);
  const sell = (key, i) => {
    const at = iso(Date.now() - 5 * DAY);
    x.db.run("INSERT INTO orders(store_id, group_key, order_no, status, paid_at, created_at, updated_at) VALUES(?, ?, ?, 'DONE', ?, ?, ?)", x.store.id, `g${i}`, `o${i}`, at, at, at);
    const id = x.db.get('SELECT MAX(id) AS id FROM orders').id;
    x.db.run("INSERT INTO order_items(order_id, store_id, item_key, order_no, product_id, market_state, updated_at) VALUES(?, ?, ?, ?, ?, 'DONE', ?)", id, x.store.id, `k${i}`, `o${i}`, key, at);
  };
  for (let i = 0; i < 9; i++) sell(`other-${i}`, i);
  assert.equal(x.svc.candidates(x.store.id, 12).mismatch, null, '몇 종류뿐이면 그 상품들을 내렸을 수 있음');
  sell('other-9', 9);
  assert.throws(() => x.svc.startAction(x.store.id, 'delete', x.ids(), 12), /하나도 안 맞아요/);
  const b = x.svc.bulk({ action: 'delete', storeIds: [x.store.id], months: 12 });
  assert.equal(b.added.length, 0);
  assert.match(b.skipped[0].reason, /하나도 안 맞아요/);
  // 하나라도 맞으면 번호 비교는 되는 것 (나머지는 내린 상품)
  sell('1', 10);
  assert.equal(x.svc.candidates(x.store.id, 12).mismatch, null);
  x.svc.bulk({ action: 'delete', storeIds: [x.store.id], months: 12 });
  const w = await x.idle();
  assert.deepEqual(counts(w.done[0]), [4, 4, 0, 0, 0, null]);
  assert.ok(!x.market.deleted.has('1'), '팔린 상품은 남김');
});

test('작업 중에 팔린 상품은 남김 · 스토어를 끄면 멈춤 · 지우면 바로 멈추고 기다리던 작업도 취소', async (t) => {
  const x = setup(t, 60, { concurrency: 1 });
  x.sync.config.productRecheckMs = 0; // 상품마다 판매 기록 다시 확인
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  await until(() => x.market.deleted.size >= 5, '5개 삭제');
  const at = iso(Date.now());
  x.db.run("INSERT INTO orders(store_id, group_key, order_no, status, paid_at, created_at, updated_at) VALUES(?, 'g', 'o', 'NEW', ?, ?, ?)", x.store.id, at, at, at);
  x.db.run("INSERT INTO order_items(order_id, store_id, item_key, order_no, product_id, market_state, updated_at) VALUES(1, ?, 'k', 'o', '50', 'NEW', ?)", x.store.id, at);
  let w = await x.idle();
  assert.deepEqual([w.done[0].ok, w.done[0].keptCount, w.done[0].kept[0].name], [59, 1, '상품 50']);
  assert.ok(!x.market.deleted.has('50'));

  // 끄면 다음 확인 때 멈추고 이유를 남김
  x.products.replaceAll(x.store, Array.from({ length: 60 }, (_, i) => ({ key: `b${i}`, name: `두번째 ${i}`, status: 'SALE', regAt: iso(Date.now() - 800 * DAY), matchKeys: [`b${i}`] })));
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  await until(() => x.svc.work().running[0]?.done >= 5, '5개 삭제');
  x.db.run('UPDATE stores SET enabled = 0');
  w = await x.idle();
  assert.match(w.done[0].error, /스토어를 꺼서 멈췄어요/);
  assert.ok(w.done[0].left > 0);
  x.db.run('UPDATE stores SET enabled = 1');

  // 지우면 바로
  x.svc.startAction(x.store.id, 'delete', x.ids().slice(0, 40), 12);
  x.svc.startAction(x.store.id, 'delete', x.ids().slice(40), 12);
  await until(() => x.svc.work().running[0]?.done >= 3, '3개 삭제');
  x.svc.dropStore(x.store.id);
  const n = x.market.calls.length;
  await x.idle();
  assert.ok(x.market.calls.length - n <= 1, '보내 둔 것 말고는 더 안 보냄');
  assert.deepEqual(x.db.getSetting('product_tasks', []), []);
});

test('판매 기록이 모자란 스토어를 통째로 맡기면: 마켓이 안 되는 동안은 기다리고, 세 번 불러와도 모자라면 중단', async (t) => {
  const x = setup(t, 3);
  x.db.run('UPDATE stores SET state = ?', JSON.stringify({ coverageFrom: iso(Date.now() - 10 * DAY).slice(0, 10) }));
  let fills = 0;
  x.sync.backfill = async () => {
    fills++;
  };
  x.setSynced(2 * 3600 * 1000); // 주문 수집이 2시간째 안 됨
  x.svc.bulk({ action: 'delete', storeIds: [x.store.id], months: 12 });
  await until(() => (x.db.getSetting('product_tasks', [])[0]?.retries || 0) >= 4, '네 번 다시');
  assert.equal(fills, 0, '마켓이 안 되는 동안은 지난 주문을 불러오지 않음');
  x.setSynced(0);
  let w = await x.idle();
  assert.equal(fills, 3);
  assert.match(w.done[0].error, /판매 기록이 아직 모자라요/);
  assert.equal(x.market.calls.length, 0);
  // 제대로 불러와지면 끝까지
  x.sync.backfill = async () => {
    x.db.run('UPDATE stores SET state = ?', JSON.stringify({ coverageFrom: iso(Date.now() - 372 * DAY).slice(0, 10) }));
  };
  x.svc.bulk({ action: 'delete', storeIds: [x.store.id], months: 12 });
  w = await x.idle();
  assert.deepEqual(counts(w.done[0]), [3, 3, 0, 0, 0, null]);
});

test('서버를 끌 때: 보내 둔 것까지 적고 저장 → 새로 켜면 남은 것부터, 같은 상품을 두 번 보내지 않음', async (t) => {
  const x = setup(t, 100);
  x.svc.startAction(x.store.id, 'delete', x.ids(), 12);
  await until(() => x.market.deleted.size >= 15, '15개 삭제');
  await x.svc.close();
  const did = x.market.deleted.size;
  assert.ok(did < 100);
  assert.equal(x.db.getSetting('product_tasks', [])[0].ids.length, 100 - did);
  const next = x.make();
  assert.equal(next.work().waiting[0].done, did, '켜자마자 어디까지 했는지 보임');
  assert.equal(next.resume(), 1);
  const w = await until(() => (!next.running.size && !next.waiting.length ? next.work() : null), '이어서 끝냄');
  assert.deepEqual(counts(w.done[0]), [100, 100, 0, 0, 0, null]);
  assert.equal(new Set(x.market.calls).size, x.market.calls.length);
  assert.equal(x.make().work().done[0].ok, 100, '결과는 다시 켜도 남아 있음');
});

test('오류 구분: 잠시 뒤 다시 / 키·권한 / 그 상품만의 문제', () => {
  assert.equal(troubleOf(Object.assign(new Error('x'), { network: true })), 'later');
  assert.equal(troubleOf(Object.assign(new Error('x'), { maintenance: true })), 'later');
  for (const s of [429, 502, 503, 504]) assert.equal(troubleOf(httpError(s)), 'later');
  for (const s of [401, 403]) assert.equal(troubleOf(httpError(s)), 'auth');
  for (const s of [200, 400, 404, 409, 500]) assert.equal(troubleOf(httpError(s)), '');
  assert.equal(troubleOf(null), '');
  assert.deepEqual(itemFailure('1', httpError(500, '서버 오류')), { key: '1', message: '서버 오류', again: true });
  assert.deepEqual(itemFailure('1', httpError(400, '삭제 불가')), { key: '1', message: '삭제 불가' });
  assert.deepEqual(itemFailure('1', Object.assign(httpError(500, '이미 판매종료'), { answered: true })), { key: '1', message: '이미 판매종료' });
});
