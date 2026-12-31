'use strict';
// 안 팔린 상품 정리: 마켓 상품 목록 + 판매 기록 비교 → 판매중지 / 삭제
const { getConnector } = require('./connectors');
const { nowIso, safeJson, str, HttpError } = require('./util');
const { coverageStart } = require('./coverage');

const DAY = 86400000;
const kstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
// 기간(개월) → 일수 (6개월은 쿠팡이 주는 지난 주문 기간 180일에 맞춤)
const PERIOD_DAYS = { 6: 180, 12: 365 };
const MONTHS = Object.keys(PERIOD_DAYS).map(Number);
const DEFAULT_MONTHS = 12;
// 판매중지·삭제를 한 번에 처리하는 최대 개수 (마켓 API 를 한 개씩 부르므로 너무 오래 걸리지 않게)
const MAX_BATCH = 1000;
const periodDays = (months) => PERIOD_DAYS[months] || PERIOD_DAYS[DEFAULT_MONTHS];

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
    if (!c.fetchProducts) throw new HttpError(400, `${c.label}은(는) 상품 정리를 지원하지 않습니다`);
    return { store: s, connector: c };
  }

  // 판매 기록이 그 기간을 다 덮는지 (모자라면 안 팔린 것처럼 보일 수 있어 정리 금지)
  coverage(store, months) {
    const state = safeJson(store.state, {}) || {};
    let connector = null;
    try {
      connector = getConnector(store.type);
    } catch {}
    const days = periodDays(months);
    const cutoff = kstDay(Date.now() - days * DAY);
    const from = coverageStart(state, connector, store);
    // 마켓이 최근 N일 주문만 줌(쿠팡 180일): 그보다 긴 기준은 지난 주문을 불러와도 못 채움
    const limitDays = connector?.orderHistoryDays || null;
    const reachable = kstDay(Date.now() - Math.min(days + 7, limitDays || Infinity) * DAY);
    // 지난 주문 불러오기가 일부 실패했으면(마켓이 오래된 주문 일부를 안 줌 등) 다시 불러올 때까지 정리 금지
    const warn = state.coverageWarn || null;
    const oldest = this.db.get('SELECT MIN(COALESCE(paid_at, ordered_at, created_at)) AS t FROM orders WHERE store_id = ?', store.id)?.t || null;
    const oldestDay = oldest ? kstDay(Date.parse(oldest)) : null;
    // 판매 기록 시작일보다 한참 뒤에야 첫 주문이 있음: 새 스토어면 정상, 아니면 마켓이 오래된 주문을 안 줬을 수 있음
    const gap = !!(from && oldestDay && Date.parse(oldestDay) - Date.parse(from) > 45 * DAY);
    const ok = !!from && from <= cutoff && !warn;
    // 오더허브가 주문을 계속 모으면 이 기준을 쓸 수 있게 되는 날 (지금 불러올 수 있는 만큼 불러왔다고 치고)
    const best = from && from < reachable ? from : reachable;
    return {
      from,
      cutoff,
      days,
      ok,
      incomplete: warn ? { at: warn.at || null, warnings: warn.warnings || [] } : null,
      oldest: oldestDay,
      gap,
      needDays: days + 7,
      canBackfill: !from || from > reachable, // 지난 주문 불러오기로 더 채울 수 있음
      limited: !ok && limitDays && days > limitDays ? { days: limitDays, readyOn: kstDay(Date.parse(best) + days * DAY) } : null,
    };
  }

  // 기간 동안 한 번도 안 팔렸고, 그 전부터 올라와 있던 상품
  candidates(storeId, months) {
    const { store, connector } = this.storeOf(storeId);
    const cutoffIso = new Date(Date.now() - periodDays(months) * DAY).toISOString();
    const last = this.products.lastSold(store.id);
    const all = this.products.list(store.id);
    const list = [];
    let unknownReg = 0;
    let recent = 0;
    let sold = 0;
    let oldestReg = null;
    for (const p of all) {
      // 등록일을 모르면 새 상품일 수도 있어 뺌, 최근에 올린 상품도 아직 판단 이르니 제외
      if (!p.reg_at) {
        unknownReg++;
        continue;
      }
      if (!oldestReg || p.reg_at < oldestReg) oldestReg = p.reg_at;
      if (p.reg_at > cutoffIso) {
        recent++;
        continue;
      }
      let lastAt = null;
      for (const k of p.match_keys) {
        const t = last.get(String(k));
        if (t && (!lastAt || t > lastAt)) lastAt = t;
      }
      if (lastAt && lastAt >= cutoffIso) {
        sold++; // 기간 안에 팔림
        continue;
      }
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
        other: p.extra?.other || null, // G마켓·옥션: 다른 사이트에도 같이 등록된 상품
        extra: p.extra || {},
        url: connector.productPageUrl ? connector.productPageUrl(p) : '',
      });
    }
    const f = this.products.fetchedAt(store.id);
    return {
      store,
      connector,
      candidates: list,
      total: all.length,
      unknownReg,
      breakdown: { total: all.length, recent, sold, unknownReg, unsold: list.length, oldestReg },
      fetchedAt: f?.t || null,
      coverage: this.coverage(store, months),
    };
  }

  // 화면에 보여줄 버튼 이름 (없으면 그 작업은 마켓 API 가 지원하지 않음)
  actionsOf(connector) {
    return {
      suspend: connector.suspendProducts ? connector.suspendLabel || '판매중지' : null,
      delete: connector.deleteProducts ? connector.deleteLabel || '삭제' : null,
    };
  }

  // G마켓·옥션: 한 상품이 두 사이트에 같이 올라가 있으면 삭제할 때 둘 다 지워짐
  //   → 다른 사이트 스토어도 오더허브에 연결돼 있고, 거기서도 기간 안에 안 팔렸을 때만 삭제
  linkedCheck(connector, target, months) {
    const o = target.other;
    if (!connector.linkedType || !o?.siteGoodsNo) return { ok: true, both: false };
    const label = o.label || getConnector(connector.linkedType).label;
    const sellerId = str(o.sellerId);
    const lead = `${label}에도 같이 등록된 상품이라 삭제하면 ${label} 상품도 함께 지워져요.`;
    const linked = this.db.all('SELECT * FROM stores WHERE type = ?', connector.linkedType).find((s) => {
      try {
        return !sellerId || str(this.sync.ctxFor(s).creds?.sellerId) === sellerId;
      } catch {
        return false;
      }
    });
    if (!linked) return { ok: false, message: `${lead} 오더허브에 ${label} 스토어${sellerId ? `(${sellerId})` : ''}가 연결돼 있지 않아 ${label}에서 팔렸는지 확인할 수 없어 삭제하지 않았어요. 판매중지를 쓰거나 ESM PLUS에서 지워주세요` };
    if (!this.coverage(linked, months).ok) return { ok: false, message: `${lead} ${label} 스토어의 판매 기록이 모자라 삭제하지 않았어요. 이 화면에서 ${label} 스토어를 골라 지난 주문을 먼저 불러와주세요` };
    const cutoffIso = new Date(Date.now() - periodDays(months) * DAY).toISOString();
    const last = this.products.lastSold(linked.id);
    for (const k of [target.key, o.siteGoodsNo]) {
      const t = last.get(String(k));
      if (t && t >= cutoffIso) return { ok: false, message: `${lead} ${label}에서는 ${kstDay(Date.parse(t))}에 팔린 상품이라 삭제하지 않았어요` };
    }
    return { ok: true, both: true };
  }

  jobView() {
    if (!this.job) return null;
    const { type, label, storeId, running, done, total, phase, error, results, startedAt, finishedAt } = this.job;
    return { type, label, storeId, running, done, total, phase, error, startedAt, finishedAt, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok) };
  }

  begin(type, storeId, total = 0) {
    if (this.job?.running) throw new HttpError(409, '다른 상품 작업이 진행 중입니다. 끝난 뒤 다시 시도해주세요');
    this.job = { type, label: '', storeId: Number(storeId), running: true, done: 0, total, phase: '', error: null, results: [], startedAt: nowIso(), finishedAt: null };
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

  // 판매중지 / 삭제 (백그라운드, 한 개씩) - 지금 기준 안 팔린 상품만. 한 번에 MAX_BATCH 개까지 (화면은 오래된 순서로 나눠 고름)
  startAction(storeId, action, ids, months) {
    if (!['suspend', 'delete'].includes(action)) throw new HttpError(400, '판매중지 또는 삭제를 골라주세요');
    const list = Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
    if (!list.length) throw new HttpError(400, '정리할 상품을 골라주세요');
    if (list.length > MAX_BATCH) throw new HttpError(400, `한 번에 ${MAX_BATCH}개까지 처리할 수 있습니다`);
    const { store, connector, candidates, coverage } = this.candidates(storeId, months);
    const label = this.actionsOf(connector)[action];
    if (!label) throw new HttpError(400, action === 'delete' ? `${connector.label}은(는) 마켓 API로 상품을 삭제할 수 없어요. 판매중지만 할 수 있어요` : `${connector.label}은(는) 판매중지를 지원하지 않습니다`);
    if (!coverage.ok) {
      throw new HttpError(
        400,
        coverage.limited
          ? `${connector.label}은(는) 마켓 API가 최근 ${coverage.limited.days}일 주문만 알려줘서 지금은 이 기간으로 정리할 수 없어요. 6개월로 바꿔서 해주세요`
          : coverage.incomplete
          ? '지난 주문 불러오기가 일부 실패해서 판매 기록을 믿을 수 없어요. 지난 주문을 다시 불러와주세요'
          : `판매 기록이 ${coverage.from || '없음'}부터만 있어요. 지난 주문을 먼저 불러와야 안 팔린 상품을 정확히 고를 수 있어요`
      );
    }
    const byId = new Map(candidates.map((c) => [c.id, c]));
    const targets = list.map((id) => byId.get(id));
    if (targets.some((t) => !t)) throw new HttpError(400, '기간 안에 팔린 상품이나 목록에 없는 상품은 정리할 수 없어요. 목록을 새로 고쳐주세요');
    const fn = action === 'suspend' ? connector.suspendProducts : connector.deleteProducts;
    const job = this.begin(action, store.id, targets.length);
    job.label = label;
    job.phase = `${label} 중`;
    const ctx = this.sync.ctxFor(store);
    (async () => {
      for (const t of targets) {
        try {
          // 이미 판매중지된 상품은 마켓에 다시 요청하지 않음
          if (action === 'suspend' && t.status === 'SUSPENSION') {
            job.results.push({ id: t.id, name: t.name, ok: true });
            job.done++;
            continue;
          }
          let both = false;
          if (action === 'delete') {
            const chk = this.linkedCheck(connector, t, months);
            if (!chk.ok) {
              job.results.push({ id: t.id, name: t.name, ok: false, message: chk.message });
              job.done++;
              continue;
            }
            both = chk.both;
          }
          const r = await fn.call(connector, ctx, [{ key: t.key, name: t.name, extra: t.extra, both }]);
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
      this.db.addEvent({ storeId: store.id, type: 'product', message: `안 팔린 상품 ${label}: 성공 ${ok}개${ok < targets.length ? `, 실패 ${targets.length - ok}개` : ''}` });
      this.finish(job);
    })().catch((e) => {
      this.db.addEvent({ storeId: store.id, level: 'error', type: 'product', message: `상품 ${label} 중단: ${e.message}` });
      this.finish(job, e);
    });
    return this.jobView();
  }
}

module.exports = { ProductStore, ProductService, PERIOD_DAYS, MONTHS, DEFAULT_MONTHS, MAX_BATCH };
