'use strict';
// 안 팔린 상품 정리: 마켓 상품 목록 + 판매 기록 비교 → 판매중지 / 삭제
const { getConnector } = require('./connectors');
const { nowIso, safeJson, str, HttpError } = require('./util');

const DAY = 86400000;
const kstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);

class ProductStore {
  constructor(db) {
    this.db = db;
  }

  // 마켓에서 받은 상품 목록으로 바꿔치기 (마켓에서 사라진 상품은 지움)
  //   suspended_at(오더허브에서 판매중지한 때)은 남김 - 쿠팡 목록에는 판매중지 여부가 안 나와서. 다시 판매중이면 지움
  replaceAll(store, list) {
    const ts = nowIso();
    this.db.tx(() => {
      const keep = new Set();
      for (const p of list) {
        if (!p?.key) continue;
        keep.add(String(p.key));
        this.db.run(
          `INSERT INTO products(store_id, product_key, name, status, status_label, code, reg_at, match_keys, extra, fetched_at)
           VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(store_id, product_key) DO UPDATE SET name = excluded.name, status = excluded.status, status_label = excluded.status_label,
             code = excluded.code, reg_at = excluded.reg_at, match_keys = excluded.match_keys, extra = excluded.extra, fetched_at = excluded.fetched_at,
             suspended_at = CASE WHEN excluded.status = 'SALE' THEN NULL ELSE products.suspended_at END`,
          store.id,
          String(p.key),
          str(p.name),
          str(p.status),
          str(p.statusLabel || p.status),
          str(p.code),
          p.regAt || null,
          JSON.stringify((p.matchKeys || [p.key]).map(String).filter(Boolean)),
          JSON.stringify(p.extra || {}),
          ts
        );
      }
      for (const r of this.db.all('SELECT id, product_key FROM products WHERE store_id = ?', store.id)) {
        if (!keep.has(r.product_key)) this.db.run('DELETE FROM products WHERE id = ?', r.id);
      }
    });
    return list.length;
  }

  list(storeId) {
    return this.db.all('SELECT * FROM products WHERE store_id = ? ORDER BY reg_at, id', storeId).map((p) => ({ ...p, match_keys: safeJson(p.match_keys, []), extra: safeJson(p.extra, {}) }));
  }

  fetchedAt(storeId) {
    return this.db.get('SELECT MAX(fetched_at) AS t, COUNT(*) AS n FROM products WHERE store_id = ?', storeId);
  }

  markSuspended(id) {
    this.db.run("UPDATE products SET status = 'SUSPENSION', status_label = '판매중지', suspended_at = ? WHERE id = ?", nowIso(), id);
  }

  remove(id) {
    this.db.run('DELETE FROM products WHERE id = ?', id);
  }

  // 상품별 마지막 판매일 (취소·미입금 제외). 상품번호·옵션번호·쿠팡 등록상품ID 모두로 맞춰봄
  lastSold(storeId) {
    const rows = this.db.all(
      `SELECT i.product_id AS pid,
              json_extract(i.extra, '$.sellerProductId') AS spid,
              json_extract(i.extra, '$.originProductId') AS onp,
              CASE WHEN json_valid(i.raw) THEN json_extract(i.raw, '$.orderItems[0].sellerProductId') END AS rspid,
              CASE WHEN json_valid(i.raw) THEN json_extract(i.raw, '$.productOrder.originalProductId') END AS ronp,
              COALESCE(o.paid_at, o.ordered_at, o.created_at) AS at
       FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE i.store_id = ? AND i.market_state NOT IN ('CANCELED', 'PENDING')`,
      storeId
    );
    const last = new Map();
    for (const r of rows) {
      for (const k of [r.pid, r.spid, r.onp, r.rspid, r.ronp]) {
        const key = str(k);
        if (!key) continue;
        if (!last.has(key) || last.get(key) < r.at) last.set(key, r.at);
      }
    }
    return last;
  }
}

class ProductService {
  constructor({ db, products, sync }) {
    this.db = db;
    this.products = products;
    this.sync = sync;
    this.job = null;
  }

  storeOf(storeId) {
    const s = this.db.get('SELECT * FROM stores WHERE id = ?', Number(storeId));
    if (!s) throw new HttpError(404, '스토어를 찾을 수 없습니다');
    const c = getConnector(s.type);
    if (!c.fetchProducts) throw new HttpError(400, `${c.label}은(는) 아직 상품 정리를 지원하지 않습니다 (스마트스토어·쿠팡 먼저 지원)`);
    return { store: s, connector: c };
  }

  // 판매 기록이 그 기간을 다 덮는지 (모자라면 안 팔린 것처럼 보일 수 있어 정리 금지)
  coverage(store, months) {
    const state = safeJson(store.state, {}) || {};
    const cutoff = kstDay(Date.now() - months * 30 * DAY);
    const from = state.coverageFrom || null;
    return { from, cutoff, ok: !!from && from <= cutoff, needDays: Math.min(186, months * 30 + 6) };
  }

  // 기간 동안 한 번도 안 팔렸고, 그 전부터 올라와 있던 상품
  candidates(storeId, months) {
    const { store, connector } = this.storeOf(storeId);
    const cutoffMs = Date.now() - months * 30 * DAY;
    const cutoffIso = new Date(cutoffMs).toISOString();
    const last = this.products.lastSold(store.id);
    const all = this.products.list(store.id);
    const list = [];
    for (const p of all) {
      if (p.reg_at && p.reg_at > cutoffIso) continue; // 최근에 올린 상품은 아직 판단 이르니 제외
      let lastAt = null;
      for (const k of p.match_keys) {
        const t = last.get(String(k));
        if (t && (!lastAt || t > lastAt)) lastAt = t;
      }
      if (lastAt && lastAt >= cutoffIso) continue; // 기간 안에 팔림
      list.push({
        id: p.id,
        key: p.product_key,
        name: p.name,
        code: p.code,
        status: p.status,
        status_label: p.status_label,
        reg_at: p.reg_at,
        suspended_at: p.suspended_at || null,
        last_sold_at: lastAt,
        url: connector.productPageUrl ? connector.productPageUrl(p) : '',
      });
    }
    const f = this.products.fetchedAt(store.id);
    return { store, connector, candidates: list, total: all.length, fetchedAt: f?.t || null, coverage: this.coverage(store, months) };
  }

  jobView() {
    if (!this.job) return null;
    const { type, storeId, running, done, total, phase, error, results, startedAt, finishedAt } = this.job;
    return { type, storeId, running, done, total, phase, error, startedAt, finishedAt, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok) };
  }

  begin(type, storeId, total = 0) {
    if (this.job?.running) throw new HttpError(409, '다른 상품 작업이 진행 중입니다. 끝난 뒤 다시 시도해주세요');
    this.job = { type, storeId: Number(storeId), running: true, done: 0, total, phase: '', error: null, results: [], startedAt: nowIso(), finishedAt: null };
    return this.job;
  }

  finish(job, error = null) {
    job.running = false;
    job.error = error ? error.message || String(error) : null;
    job.finishedAt = nowIso();
  }

  // 마켓 상품 목록 불러오기 (백그라운드)
  startFetch(storeId) {
    const { store, connector } = this.storeOf(storeId);
    const job = this.begin('fetch', store.id);
    job.phase = '상품 목록 불러오는 중';
    const ctx = this.sync.ctxFor(store);
    connector
      .fetchProducts(ctx, {
        onProgress: (done, total) => {
          job.done = done;
          if (total) job.total = total;
        },
      })
      .then((list) => {
        this.products.replaceAll(store, list);
        job.done = list.length;
        job.total = list.length;
        this.db.addEvent({ storeId: store.id, type: 'product', message: `상품 목록 ${list.length}개 불러옴` });
        this.finish(job);
      })
      .catch((e) => {
        this.db.addEvent({ storeId: store.id, level: 'error', type: 'product', message: `상품 목록 불러오기 실패: ${e.message}` });
        this.finish(job, e);
      });
    return this.jobView();
  }

  // 판매중지 / 삭제 (백그라운드, 한 개씩) - 지금 기준 안 팔린 상품만
  startAction(storeId, action, ids, months) {
    if (!['suspend', 'delete'].includes(action)) throw new HttpError(400, '판매중지 또는 삭제를 골라주세요');
    const list = Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
    if (!list.length) throw new HttpError(400, '정리할 상품을 골라주세요');
    if (list.length > 1000) throw new HttpError(400, '한 번에 1000개까지 처리할 수 있습니다');
    const { store, connector, candidates, coverage } = this.candidates(storeId, months);
    if (!coverage.ok) throw new HttpError(400, `판매 기록이 ${coverage.from || '없음'}부터만 있어요. 지난 주문을 먼저 불러와야 안 팔린 상품을 정확히 고를 수 있어요`);
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const targets = list.map((id) => byId.get(id));
    if (targets.some((t) => !t)) throw new HttpError(400, '기간 안에 팔린 상품이나 목록에 없는 상품은 정리할 수 없어요. 목록을 새로 고쳐주세요');
    const fn = action === 'suspend' ? connector.suspendProducts : connector.deleteProducts;
    if (!fn) throw new HttpError(400, `${connector.label}은(는) ${action === 'suspend' ? '판매중지' : '삭제'}를 지원하지 않습니다`);
    const job = this.begin(action, store.id, targets.length);
    job.phase = action === 'suspend' ? '판매중지 중' : '삭제 중';
    const ctx = this.sync.ctxFor(store);
    (async () => {
      for (const t of targets) {
        try {
          const r = await fn.call(connector, ctx, [{ key: t.key, name: t.name }]);
          const fail = r?.failed?.find((f) => String(f.key) === String(t.key));
          if (fail) job.results.push({ id: t.id, name: t.name, ok: false, message: fail.message });
          else {
            job.results.push({ id: t.id, name: t.name, ok: true });
            if (action === 'delete') this.products.remove(t.id);
            else this.products.markSuspended(t.id);
          }
        } catch (e) {
          if (e.network) throw e;
          job.results.push({ id: t.id, name: t.name, ok: false, message: e.message });
        }
        job.done++;
      }
      const ok = job.results.filter((r) => r.ok).length;
      this.db.addEvent({ storeId: store.id, type: 'product', message: `안 팔린 상품 ${action === 'suspend' ? '판매중지' : '삭제'}: 성공 ${ok}개${ok < targets.length ? `, 실패 ${targets.length - ok}개` : ''}` });
      this.finish(job);
    })().catch((e) => {
      this.db.addEvent({ storeId: store.id, level: 'error', type: 'product', message: `상품 ${action === 'suspend' ? '판매중지' : '삭제'} 중단: ${e.message}` });
      this.finish(job, e);
    });
    return this.jobView();
  }
}

module.exports = { ProductStore, ProductService };
