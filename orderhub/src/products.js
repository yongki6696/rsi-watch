'use strict';
// 안 팔린 상품 정리: 마켓 상품 목록 + 판매 기록 비교 → 판매중지 / 삭제
const crypto = require('node:crypto');
const { getConnector } = require('./connectors');
const { nowIso, safeJson, str, sleep, rateLimiter, HttpError } = require('./util');
const { coverageStart } = require('./coverage');
const { troubleOf } = require('./connectors/http');

const DAY = 86400000;
const kstDay = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
// 기간(개월) → 일수 (6개월은 쿠팡이 주는 지난 주문 기간 180일에 맞춤)
const PERIOD_DAYS = { 6: 180, 12: 365 };
const MONTHS = Object.keys(PERIOD_DAYS).map(Number);
const DEFAULT_MONTHS = 12;
const periodDays = (months) => PERIOD_DAYS[months] || PERIOD_DAYS[DEFAULT_MONTHS];

// 맡긴 작업
const TASKS_KEY = 'product_tasks'; // DB 에 저장해 서버가 다시 시작돼도 이어서
const RECHECK_MS = 60 * 1000; // 작업 중에도 1분마다 판매 기록을 다시 확인 (그 사이 팔린 상품은 건너뜀)
const STALE_MS = 6 * 3600 * 1000; // 스토어를 통째로 맡길 때 상품 목록이 이보다 오래됐으면 새로 불러온 뒤 정리
const SYNC_MAX_AGE_MS = 6 * 3600 * 1000; // 주문 수집이 이보다 오래 멈춰 있으면 그 사이 팔렸는지 몰라서 정리하지 않고 기다림
const DONE_KEY = 'product_done'; // 끝난 작업 결과도 저장 (서버가 다시 시작돼도 돌아와서 볼 수 있게)
const KEEP_DONE_MS = 24 * 3600 * 1000; // 끝난 작업 결과를 화면에 남겨 두는 시간
const KEEP_DONE = 30;
// 마켓 문제(연결 끊김·시스템 점검·과부하)로 멈추면 남은 것부터 다시: 10분 → 20분 → 40분 → 1시간마다
const RETRY_MS = 10 * 60 * 1000;
const RETRY_STEPS = [1, 2, 4, 6];
const MAX_RETRIES = 75; // 한 개도 못 한 채 이만큼 다시 해도 안 되면 그만둠 (약 3일). 조금이라도 했으면 처음부터 다시 셈
const AUTH_RETRIES = 5; // 되다가 키·권한 오류가 나면 잠깐 그런 것일 수 있어 이만큼은 다시 (처음부터 안 되면 바로 그만둠)
const MAX_TRIES = 3; // 마켓은 되는데 이 상품만 이만큼 안 되면 실패로 남기고 넘어감
const MAX_FILLS = 3; // 지난 주문을 이만큼 불러와도 판매 기록이 모자라면 그만둠
const STREAK = 3; // 연달아 이만큼 연결이 안 되면 상품 탓이 아니라 마켓 문제로 봄
const STREAK_500 = 20; // 마켓 서버 오류(HTTP 500 등)는 그 상품 탓일 수도 있어 더 지켜봄
const ALIVE_MS = 15 * 60 * 1000; // 주문 수집이 이 안에 됐으면 마켓은 되고 있는 것
const MISMATCH_KINDS = 10; // 기간 안에 팔린 상품이 이만큼인데 상품 목록과 하나도 안 맞으면 상품번호가 어긋난 것
const KEEP_FAILED = 1000; // 실패·남긴 상품 이름은 이만큼까지만 저장 (개수는 다 셈)
const KEEP_KEPT = 200;
const MAX_IDS = 50000; // 고른 상품을 한 번에 맡길 수 있는 최대 개수 (스토어 통째로 맡기기는 제한 없음)
const ACT_LABEL = { suspend: '판매중지', delete: '삭제' };
const fmtTime = (iso) => {
  const d = new Date(Date.parse(iso) + 9 * 3600000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

function coverageError(connector, coverage) {
  if (coverage.limited) return `${connector.label}은(는) 마켓 API가 최근 ${coverage.limited.days}일 주문만 알려줘서 지금은 이 기간으로 정리할 수 없어요. 6개월로 바꿔서 해주세요`;
  if (coverage.incomplete) return '지난 주문 불러오기가 일부 실패해서 판매 기록을 믿을 수 없어요. 지난 주문을 다시 불러와주세요';
  return `판매 기록이 ${coverage.from || '없음'}부터만 있어요. 지난 주문을 먼저 불러와야 안 팔린 상품을 정확히 고를 수 있어요`;
}

// 이 스토어를 지금 정리하면 안 되는 이유 (없으면 null)
function blockReason(connector, r) {
  if (!r.coverage.ok) return coverageError(connector, r.coverage);
  if (r.mismatch) return `기간 안에 팔린 상품 ${r.mismatch.sold}종류가 상품 목록과 하나도 안 맞아요. 상품번호가 어긋난 채로 하면 팔린 상품까지 정리될 수 있어서 하지 않았어요. 상품 목록을 다시 불러와보고, 그래도 같으면 고쳐야 하니 알려주세요`;
  return null;
}

const laterError = (message) => Object.assign(new Error(message), { network: true }); // 잠시 뒤 남은 것부터 다시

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

  get(id) {
    return this.db.get('SELECT id, name, status FROM products WHERE id = ?', id);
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

  // 기간 안에 팔린 상품이 몇 종류인지 (주문 기록 기준)
  soldKinds(storeId, sinceIso) {
    return this.db.get(
      `SELECT COUNT(DISTINCT COALESCE(NULLIF(json_extract(i.extra, '$.sellerProductId'), ''), NULLIF(json_extract(i.extra, '$.originProductId'), ''), NULLIF(i.product_id, ''))) AS n
       FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE i.store_id = ? AND i.market_state NOT IN ('CANCELED', 'PENDING') AND COALESCE(o.paid_at, o.ordered_at, o.created_at) >= ?`,
      storeId,
      sinceIso
    ).n;
  }
}

class ProductService {
  constructor({ db, products, sync, notifier = null }) {
    this.db = db;
    this.products = products;
    this.sync = sync;
    this.notifier = notifier;
    this.running = new Map(); // 작업 줄 → 진행 중인 작업
    const finished = db.getSetting(DONE_KEY, []);
    this.done = Array.isArray(finished) ? finished.filter((j) => j && j.id && j.finishedAt) : []; // 끝난 작업 결과 (최근 것부터)
    this.latest = null; // 가장 최근에 시작한 작업
    this.limiters = new Map(); // 같은 마켓 스토어끼리 합쳐서 쓰는 속도 조절 (11번가·롯데ON)
    this.wakeTimer = null;
    this.closing = false;
    // 서버가 꺼지기 전에 맡겨 둔 작업 (진행 중이던 것 먼저): 서버가 다 뜬 뒤 resume() 에서 이어서 시작
    const saved = db.getSetting(TASKS_KEY, []);
    this.waiting = Array.isArray(saved) ? saved.filter((t) => t && t.id && t.storeId && ['fetch', 'suspend', 'delete'].includes(t.type)) : [];
    this.paused = this.waiting.length > 0;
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
    let matched = 0; // 기간 안에 팔린 기록과 맞는 상품 (최근에 올린 상품까지)
    let oldestReg = null;
    for (const p of all) {
      let lastAt = null;
      for (const k of p.match_keys) {
        const t = last.get(String(k));
        if (t && (!lastAt || t > lastAt)) lastAt = t;
      }
      if (lastAt && lastAt >= cutoffIso) matched++;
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
    // 팔린 상품이 여러 종류인데 목록과 하나도 안 맞으면 상품번호를 잘못 비교하고 있는 것 → 전부 '안 팔림'으로 보이니 정리 금지
    const kinds = list.length && !matched ? this.products.soldKinds(store.id, cutoffIso) : 0;
    const f = this.products.fetchedAt(store.id);
    return {
      store,
      connector,
      mismatch: kinds >= MISMATCH_KINDS ? { sold: kinds } : null,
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

  // ---------- 맡긴 작업 ----------
  // 스토어마다 작업 줄이 따로 있어서 다른 스토어 작업은 동시에 돌고, 같은 스토어는 맡긴 순서대로 하나씩 한다.
  // 맡긴 작업(진행 중·대기)은 DB 에 저장해서 서버가 다시 시작돼도(자동 업데이트 등) 이어서 한다 → 맡겨 두고 자리를 비워도 끝까지.

  backfillBusy(storeId) {
    const b = this.sync.backfillState;
    return !!(b && b.running && (!b.storeId || Number(b.storeId) === Number(storeId)));
  }

  // 마켓이 지금 되고 있는지: 같은 마켓 API 로 하는 주문 수집이 최근에 됐으면
  marketAlive(storeId, within = Math.max(ALIVE_MS, 2 * (this.sync.intervalMs?.() || 0))) {
    const at = this.db.get('SELECT last_success_at AS at FROM stores WHERE id = ?', storeId)?.at;
    return !!at && Date.now() - Date.parse(at) < within;
  }

  // 작업 줄: 보통 스토어마다 하나 (마켓 호출 한도가 스토어마다 따로라 동시에 해도 됨)
  laneOf(storeId) {
    const { store, connector } = this.storeOf(storeId);
    let key = null;
    try {
      key = connector.productLane ? connector.productLane(this.sync.ctxFor(store)) : null;
    } catch {}
    return key ? String(key) : `store:${store.id}`;
  }

  laneSafe(storeId) {
    try {
      return this.laneOf(storeId);
    } catch {
      return `store:${storeId}`;
    }
  }

  supportedStores() {
    return this.db.all('SELECT * FROM stores WHERE enabled = 1 ORDER BY id').filter((s) => {
      try {
        return !!getConnector(s.type).fetchProducts;
      } catch {
        return false;
      }
    });
  }

  jobView(j) {
    if (!j) return null;
    let etaSec = null;
    if (j.running && j.sendStartedAt && j.sent >= 3 && j.total > j.done && Date.now() - j.sendStartedAt > 8000) {
      const perSec = j.sent / ((Date.now() - j.sendStartedAt) / 1000);
      if (perSec > 0) etaSec = Math.round((j.total - j.done) / perSec);
    }
    return {
      id: j.id,
      storeId: j.storeId,
      storeName: j.storeName,
      storeType: j.storeType,
      type: j.type,
      label: j.label,
      all: j.type !== 'fetch' && !j.task.picked, // 스토어 통째로 맡긴 작업
      months: j.task.months || null,
      running: j.running,
      stopping: j.running && j.stopped,
      stopped: j.stopped,
      phase: j.phase,
      done: j.done,
      total: j.total,
      left: j.left ? j.left.size : null, // 아직 못 한 상품 수
      ok: j.ok,
      skipped: j.skipped,
      kept: j.kept.slice(0, 50),
      keptCount: j.keptCount,
      failed: j.failed.slice(0, 100),
      failedCount: j.failedCount,
      error: j.error,
      retryAt: j.retryAt || null,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      etaSec,
      resumed: j.resumed,
    };
  }

  // 화면용: 진행 중 · 기다리는 중 · 끝난 작업(하루 동안)
  work() {
    const lanes = this.waiting.map((t) => t.lane);
    const cutoff = Date.now() - KEEP_DONE_MS;
    return {
      running: [...this.running.values()].map((j) => this.jobView(j)),
      waiting: this.waiting.map((t, i) => {
        const s = this.db.get('SELECT name, type FROM stores WHERE id = ?', t.storeId);
        return {
          id: t.id,
          storeId: t.storeId,
          storeName: s?.name || '(지운 스토어)',
          storeType: s?.type || '',
          type: t.type,
          label: t.label,
          all: t.type !== 'fetch' && !t.picked,
          months: t.months || null,
          count: t.ids ? t.ids.length : t.count ?? null,
          done: t.ids && t.total ? t.total - t.ids.length : 0, // 멈추기 전까지 한 것
          total: t.total || null,
          addedAt: t.addedAt,
          retryAt: t.notBefore || null,
          reason: t.notBefore ? t.lastError || null : null,
          resumed: !!t.startedAt,
          // 같은 줄(스토어) 안에서만 순서를 바꿀 수 있음 (다른 스토어 작업은 어차피 동시에 함)
          up: lanes.slice(0, i).includes(t.lane),
          down: lanes.slice(i + 1).includes(t.lane),
          after: this.running.has(t.lane) || lanes.slice(0, i).includes(t.lane),
        };
      }),
      done: this.done.filter((j) => Date.parse(j.finishedAt) > cutoff),
      latest: this.jobView(this.latest),
      paused: this.paused,
    };
  }

  // 이 스토어에서 이미 맡긴 상품 (진행 중·대기). all: 스토어 통째로 맡긴 작업이 아직 시작 전
  queuedFor(storeId) {
    const sid = Number(storeId);
    const ids = new Set();
    let all = false;
    for (const t of this.tasks()) {
      if (t.storeId !== sid || t.type === 'fetch') continue;
      if (t.ids) for (const id of t.ids) ids.add(id);
      else all = true;
    }
    return { ids, all };
  }

  // 진행 중인 작업을 다시 이어서 할 수 있는 모양으로: 남은 상품 + 지금까지의 결과
  taskOf(job) {
    if (!job.left) return job.task;
    return { ...job.task, ids: [...job.left], total: job.total, ok: job.ok, skipped: job.skipped, kept: job.kept, keptCount: job.keptCount, failed: job.failed, failedCount: job.failedCount };
  }

  // 맡긴 작업 전부 (진행 중 먼저, 직접 멈춘 것은 빼고)
  tasks() {
    return [...[...this.running.values()].filter((j) => !j.stopped).map((j) => this.taskOf(j)), ...this.waiting];
  }

  save() {
    this.db.setSetting(TASKS_KEY, this.tasks());
  }

  enqueue(task) {
    task.id = crypto.randomBytes(6).toString('hex');
    task.addedAt = nowIso();
    task.lane = this.laneOf(task.storeId);
    this.waiting.push(task);
    this.save();
    this.pump();
    return { id: task.id, started: [...this.running.values()].some((j) => j.id === task.id) };
  }

  // 서버가 다 뜬 뒤: 꺼지기 전에 맡겨 둔 작업을 이어서
  resume() {
    if (!this.paused) return 0;
    this.paused = false;
    for (const t of this.waiting) t.lane = this.laneSafe(t.storeId);
    this.db.addEvent({ type: 'product', message: `서버가 다시 시작돼서 맡겨 둔 상품 작업 ${this.waiting.length}개를 이어서 해요` });
    this.save();
    this.pump();
    return this.waiting.length + this.running.size;
  }

  // 서버를 끌 때(업데이트 등): 새로 보내지 않고, 마켓에 보내 둔 것의 결과만 받아 적은 뒤 저장
  async close(ms = 3500) {
    this.closing = this.paused = true;
    clearTimeout(this.wakeTimer);
    for (const job of this.running.values()) job.stopping = true;
    const end = Date.now() + ms;
    while (this.running.size && Date.now() < end) await sleep(50);
    this.save(); // 그때까지 안 끝난 것도 남은 상품은 저장
  }

  // 비어 있는 줄마다 맨 앞 작업을 시작
  pump() {
    if (this.paused) return;
    const now = Date.now();
    const blocked = new Set();
    let wake = null;
    for (const task of [...this.waiting]) {
      if (this.running.has(task.lane) || blocked.has(task.lane)) continue;
      // 연결 문제로 잠시 뒤 다시 하기로 한 작업: 그때까지 같은 줄은 기다림 (순서 유지)
      if (task.notBefore && Date.parse(task.notBefore) > now) {
        blocked.add(task.lane);
        wake = Math.min(wake ?? Infinity, Date.parse(task.notBefore));
        continue;
      }
      delete task.notBefore;
      this.waiting.splice(this.waiting.indexOf(task), 1);
      this.start(task);
    }
    clearTimeout(this.wakeTimer);
    if (wake) {
      this.wakeTimer = setTimeout(() => this.pump(), Math.max(50, wake - now + 20));
      this.wakeTimer.unref?.();
    }
  }

  start(task) {
    const store = this.db.get('SELECT * FROM stores WHERE id = ?', task.storeId);
    const total = task.ids ? task.total || task.ids.length : 0;
    const before = task.ids ? total - task.ids.length : 0; // 멈추기 전에 이미 한 것
    const job = {
      id: task.id,
      task,
      lane: task.lane,
      storeId: task.storeId,
      storeName: store?.name || '(지운 스토어)',
      storeType: store?.type || '',
      type: task.type,
      label: task.label,
      running: true,
      stopping: false,
      stopped: false,
      phase: '시작하는 중',
      left: task.ids ? new Set(task.ids) : null, // 아직 안 한 상품 (스토어 통째로 맡긴 작업은 시작할 때 정함)
      before,
      done: before,
      total,
      ok: task.ok || 0,
      skipped: task.skipped || 0,
      kept: [...(task.kept || [])],
      keptCount: task.keptCount || 0,
      failed: [...(task.failed || [])],
      failedCount: task.failedCount || 0,
      error: null,
      retryAt: null,
      startedAt: nowIso(),
      finishedAt: null,
      resumed: !!task.startedAt,
      sent: 0,
      sendStartedAt: null,
    };
    task.startedAt = task.startedAt || job.startedAt;
    this.running.set(task.lane, job);
    this.latest = job;
    this.save();
    (async () => {
      if (!store) throw new Error('스토어를 찾을 수 없어요 (지워진 스토어)');
      if (!store.enabled) throw new Error('스토어가 꺼져 있어서 하지 않았어요');
      const { connector } = this.storeOf(store.id);
      if (task.type === 'fetch') await this.runFetch(job, store, connector);
      else await this.runAction(job, store, connector);
    })().then(
      () => this.finish(job, null),
      (e) => this.finish(job, e)
    );
  }

  finish(job, error) {
    job.running = false;
    // 서버를 끄는 중: 남은 것을 그대로 맡긴 작업에 되돌려 둠 (다시 켜지면 이어서)
    if (this.closing && !job.stopped && !job.complete) {
      if (this.running.get(job.lane) === job) this.running.delete(job.lane);
      this.waiting.unshift(this.taskOf(job));
      return this.save();
    }
    if (job.stopped) error = null; // 직접 멈춘 작업: 멈추는 사이 끊긴 것은 오류로 치지 않음
    job.error = error ? error.message || String(error) : null;
    job.finishedAt = nowIso();
    job.phase = job.error ? '중단됨' : job.stopped ? '멈춤' : '끝';
    if (this.running.get(job.lane) === job) this.running.delete(job.lane);
    // 마켓 문제(연결 끊김·점검 등)면 잠시 뒤 남은 것부터 다시 - 자리를 비운 사이 끊겨도 이어서
    //   키·권한 오류는 고쳐야 되는 것이라 바로 그만둠. 다만 이 작업에서 이미 된 상품이 있으면 잠깐 그런 것일 수 있어 몇 번은 다시
    const trouble = error ? troubleOf(error) : '';
    if (trouble) {
      const t = this.taskOf(job);
      const moved = !!job.left && job.done > job.before;
      const retries = moved ? 1 : (t.retries || 0) + 1;
      if (retries <= (trouble === 'later' ? MAX_RETRIES : job.ok ? AUTH_RETRIES : 0)) {
        const wait = (this.sync.config?.productRetryMs ?? RETRY_MS) * RETRY_STEPS[Math.min(retries, RETRY_STEPS.length) - 1];
        job.repeat = !moved && t.lastError === job.error; // 같은 이유로 계속 멈춰 있음 → 이력에는 처음 한 번만
        Object.assign(t, { retries, lastError: job.error, notBefore: new Date(Date.now() + wait).toISOString() });
        job.retryAt = t.notBefore;
        this.waiting.unshift(t);
      }
    }
    // 다시 할 작업은 '기다리는 작업'에 보이고, 결과는 다 끝났을 때 한 번에
    if (!job.retryAt) {
      const view = this.jobView(job);
      this.done = [view, ...this.done.filter((d) => !(job.type === 'fetch' && d.type === 'fetch' && d.storeId === job.storeId))].slice(0, KEEP_DONE);
      this.db.setSetting(DONE_KEY, this.done);
    }
    this.save();
    try {
      this.report(job);
    } catch {}
    this.pump();
  }

  // 끝나면 이력에 남기고, 판매중지·삭제는 휴대폰 알림 (맡겨 두고 자리를 비웠을 수 있으니)
  report(job) {
    if (job.type === 'fetch') {
      if (job.error && !job.retryAt) this.db.addEvent({ storeId: job.storeId, level: 'error', type: 'product', message: `상품 목록 불러오기 실패: ${job.error}` });
      return;
    }
    if (job.retryAt && job.repeat) return;
    const n = (v) => Number(v).toLocaleString('ko-KR');
    const left = job.left ? job.left.size : 0;
    const parts = [`성공 ${n(job.ok)}개`];
    if (job.failedCount) parts.push(`실패 ${n(job.failedCount)}개`);
    if (job.keptCount) parts.push(`그 사이 팔려서 남김 ${n(job.keptCount)}개`);
    if (left) parts.push(`${job.retryAt || job.stopped ? '남은 것' : '못 한 것'} ${n(left)}개`);
    const state = job.retryAt ? '잠시 멈춤' : job.error ? '중단' : job.stopped ? '멈춤' : '끝';
    const retry = job.retryAt ? ` → ${fmtTime(job.retryAt)}에 남은 것부터 다시 해요` : '';
    this.db.addEvent({
      storeId: job.storeId,
      level: job.error ? (job.retryAt ? 'warn' : 'error') : job.failedCount ? 'warn' : 'info',
      type: 'product',
      message: `안 팔린 상품 ${job.label} ${state}: ${parts.join(', ')}${job.error ? ` (${job.error})${retry}` : ''}`,
    });
    // 직접 멈춘 것 · 다시 할 것 · 한 것이 없는 건 알리지 않음
    if (!this.notifier || job.stopped || job.retryAt || (!job.error && !job.ok && !job.failedCount)) return;
    const more = this.running.size + this.waiting.length;
    this.notifier
      .send({
        type: 'product',
        title: `🧹 ${job.storeName} ${job.label} ${job.error ? '중단됐어요' : '끝났어요'}`,
        body: `${parts.join(' · ')}${job.error ? `\n${job.error}` : ''}\n${more ? `남은 작업 ${more}개는 계속하고 있어요` : '맡긴 작업을 모두 마쳤어요'}`,
        url: '/#/products',
        linkLabel: '결과 보기',
        tag: `product-${job.storeId}`,
      })
      .catch(() => {});
  }

  // 속도 조절: 마켓이 허용하는 만큼. 같은 IP 로 보는 마켓(11번가·롯데ON)은 스토어가 여러 개여도 합쳐서
  limiterFor(connector, config) {
    const speed = connector.productSpeed || {};
    const rate = config.productPerSec ?? speed.perSec;
    if (!rate) return undefined;
    if (!speed.shared) return rateLimiter(rate);
    if (!this.limiters.has(connector.type)) this.limiters.set(connector.type, rateLimiter(rate));
    return this.limiters.get(connector.type);
  }

  // 상품 목록 불러오기 (멈추면 목록은 그대로 두고 null)
  async fetchList(job, store, connector, phase) {
    job.phase = phase;
    const ctx = this.sync.ctxFor(store);
    if (connector.productSpeed?.shared) ctx.limiter = this.limiterFor(connector, ctx.config);
    let list;
    try {
      list = await connector.fetchProducts(ctx, {
        onProgress: (done, total) => {
          if (job.stopping) throw new Error('멈췄어요');
          job.phase = `${phase} (${Number(done).toLocaleString('ko-KR')}${total ? ` / ${Number(total).toLocaleString('ko-KR')}` : ''}개)`;
          if (job.type === 'fetch') {
            job.done = done;
            if (total) job.total = total;
          }
        },
      });
    } catch (e) {
      if (job.stopping) return null;
      throw e;
    }
    if (job.stopping) return null;
    this.products.replaceAll(store, list);
    this.db.addEvent({ storeId: store.id, type: 'product', message: `상품 목록 ${list.length}개 불러옴` });
    return list;
  }

  async runFetch(job, store, connector) {
    const list = await this.fetchList(job, store, connector, '상품 목록 불러오는 중');
    if (!list) return;
    job.done = job.total = job.ok = list.length;
    job.complete = true;
  }

  // 판매 기록이 모자라면 지난 주문을 불러와 채움 (스토어 통째로 맡긴 작업). 다른 스토어 것을 불러오는 중이면 끝날 때까지 기다림
  async ensureCoverage(job, store, connector, months) {
    const fresh = () => this.coverage(this.db.get('SELECT * FROM stores WHERE id = ?', store.id), months);
    let cov = fresh();
    if (cov.ok) return;
    if (cov.limited || (!cov.canBackfill && !cov.incomplete)) throw new Error(coverageError(connector, cov));
    const days = Math.min(cov.needDays, Math.max(31, connector.backfillMaxDays || 31));
    for (;;) {
      if (job.stopping) return;
      if (this.sync.backfillState?.running) {
        job.phase = '다른 스토어의 지난 주문 불러오기가 끝나길 기다리는 중';
        await Promise.race([Promise.resolve(this.sync.backfillRun).catch(() => {}), sleep(5000)]);
        continue;
      }
      // 마켓이 안 되고 있으면 지난 주문도 못 불러옴 → 주문 수집이 다시 될 때까지 기다림
      if (!this.marketAlive(store.id, Math.max(3600 * 1000, 2 * (this.sync.intervalMs?.() || 0)))) throw laterError('이 스토어의 주문 수집이 안 되고 있어서 지난 주문도 불러올 수 없어요. 주문 수집이 다시 되면 이어서 해요');
      job.phase = `판매 기록을 채우려고 지난 ${days}일 주문을 불러오는 중 (몇 분 걸릴 수 있어요)`;
      this.db.addEvent({ storeId: store.id, type: 'sync', message: `지난 ${days}일 주문 불러오기 시작 (안 팔린 상품 정리 전에)` });
      let over = false;
      const run = Promise.resolve(this.sync.backfill({ days, storeId: store.id }))
        .catch(() => {})
        .then(() => (over = true));
      while (!over && !job.stopping) await Promise.race([run, sleep(1000)]);
      break;
    }
    if (job.stopping) return;
    cov = fresh();
    if (cov.ok) return;
    // 마켓이 잠깐 안 됐던 것일 수 있어 몇 번은 다시 (불러오는 동안 다른 스토어 주문 수집이 늦어져서 계속 되풀이하지는 않음)
    job.task.fills = (job.task.fills || 0) + 1;
    const message = `지난 주문을 불러왔지만 판매 기록이 아직 모자라요. ${coverageError(connector, cov)}`;
    throw job.task.fills < MAX_FILLS ? laterError(message) : new Error(message);
  }

  // 판매중지 / 삭제: 오래 전에 등록한 상품부터, 마켓이 허용하는 빠르기로 (몇 개씩 동시에 / 한 번에 여러 개)
  async runAction(job, store, connector) {
    const task = job.task;
    const action = task.type;
    const fn = action === 'suspend' ? connector.suspendProducts : connector.deleteProducts;
    if (!fn) throw new Error(`${connector.label}은(는) 마켓 API로 ${ACT_LABEL[action]}할 수 없어요`);
    const months = task.months || DEFAULT_MONTHS;
    // 스토어 통째로 맡긴 작업(시작 전): 판매 기록이 모자라면 지난 주문부터, 상품 목록이 오래됐으면 새로 불러온 뒤 정리
    if (!task.picked && !task.ids) {
      if (task.auto) await this.ensureCoverage(job, store, connector, months);
      if (job.stopping) return;
      const f = this.products.fetchedAt(store.id);
      if (!f?.t || Date.now() - Date.parse(f.t) > STALE_MS) {
        let list;
        try {
          list = await this.fetchList(job, store, connector, '상품 목록 새로 불러오는 중');
        } catch (e) {
          throw Object.assign(new Error(`상품 목록 불러오기 실패: ${e.message}`), { network: troubleOf(e) === 'later' });
        }
        if (!list) return;
      }
    }
    // 판매 기록 다시 확인 (작업 중에도 1분마다) → 그 사이 팔린 상품은 건너뜀
    let pool = new Map();
    let poolAt = 0;
    let refreshing = null;
    const refresh = async () => {
      while (this.backfillBusy(store.id) && !job.stopping) {
        job.phase = '지난 주문을 불러오는 중이라 끝나길 기다리는 중';
        await sleep(2000);
      }
      const now = this.db.get('SELECT enabled, last_success_at AS at FROM stores WHERE id = ?', store.id);
      if (!now) throw new Error('스토어를 찾을 수 없어요 (지워진 스토어)');
      if (!now.enabled) throw new Error('스토어를 꺼서 멈췄어요. 다시 켠 뒤 맡겨주세요');
      // 주문 수집이 오래 멈춰 있으면 그 사이 팔린 상품을 몰라서 지우면 안 됨 → 수집이 다시 될 때까지 기다림
      if (!now.at || Date.now() - Date.parse(now.at) > SYNC_MAX_AGE_MS) {
        throw laterError(`이 스토어의 주문 수집이 ${now.at ? '6시간 넘게' : '아직'} 안 돼서 그 사이 팔린 상품인지 알 수 없어요. 주문 수집이 다시 되면 이어서 해요`);
      }
      const r = this.candidates(store.id, months);
      const block = blockReason(connector, r);
      if (block) throw new Error(block);
      pool = new Map(r.candidates.map((c) => [c.id, c]));
      poolAt = Date.now();
      job.phase = `${job.label} 중`;
      return r;
    };
    const first = await refresh();
    if (job.stopping) return;
    if (!job.left) {
      // 지금 안 팔린 상품 전부 (판매중지는 이미 판매중지된 것 빼고). 다시 시작해도 같은 범위로 하게 저장
      task.ids = first.candidates.filter((c) => !(action === 'suspend' && c.status === 'SUSPENSION')).map((c) => c.id);
      job.left = new Set(task.ids);
      job.total = job.left.size;
    }
    this.save();
    // 오래 전에 등록한 상품부터. 앞에서 못 했던 상품은 맨 뒤로 (그 상품 때문에 나머지가 막히지 않게)
    const stuck = (task.stuck = task.stuck || {}); // 못 했던 상품 → [모두 몇 번, 그중 마켓은 되고 있을 때 몇 번]
    const order = new Map(first.candidates.map((c, i) => [c.id, i]));
    const rank = (id) => (stuck[id] ? 1e9 * stuck[id][0] : 0) + (order.get(id) ?? 1e8);
    const ids = [...job.left].sort((x, y) => rank(x) - rank(y));

    const settle = (id) => {
      job.left.delete(id);
      delete stuck[id];
      job.done++;
    };
    const fail = (t, message) => {
      settle(t.id);
      job.failedCount++;
      if (job.failed.length < KEEP_FAILED) job.failed.push({ id: t.id, name: t.name, message });
    };
    const speed = { concurrency: 1, batch: 1, ...(connector.productSpeed || {}) };
    const ctx = this.sync.ctxFor(store);
    ctx.limiter = this.limiterFor(connector, ctx.config);
    let next = 0;
    const ensureFresh = async () => {
      if (Date.now() - poolAt < (this.sync.config?.productRecheckMs ?? RECHECK_MS)) return;
      if (!refreshing)
        refreshing = refresh()
          .then(() => this.save()) // 어디까지 했는지도 1분마다 저장
          .finally(() => (refreshing = null));
      await refreshing;
    };
    // 다음 묶음 (batch 개): 이미 정리된 상품·그 사이 팔린 상품·이미 판매중지된 상품은 마켓에 보내지 않음
    const take = async () => {
      const group = [];
      while (group.length < speed.batch && next < ids.length && !job.stopping) {
        await ensureFresh();
        if (job.stopping || next >= ids.length) break; // 기다리는 사이 다른 일꾼이 마지막 상품을 가져갔을 수 있음
        const id = ids[next++];
        const t = pool.get(id);
        if (!t) {
          const row = this.products.get(id);
          settle(id);
          if (row) {
            job.keptCount++;
            if (job.kept.length < KEEP_KEPT) job.kept.push({ id, name: row.name, message: '그 사이 팔렸거나 정리 기준에서 빠져서 남겼어요' });
          } else if (job.resumed && action === 'delete') job.ok++; // 서버가 꺼지기 직전에 지운 상품
          else job.skipped++; // 마켓에서 이미 없어진 상품
          continue;
        }
        if (action === 'suspend' && t.status === 'SUSPENSION') {
          settle(id);
          job.ok++;
          continue;
        }
        let both = false;
        if (action === 'delete') {
          const chk = this.linkedCheck(connector, t, months);
          if (!chk.ok) {
            fail(t, chk.message);
            continue;
          }
          both = chk.both;
        }
        group.push({ t, both });
      }
      return group;
    };
    // 이번에 못 한 상품 (마켓 문제일 수 있어 아직 실패가 아님). left 에 그대로 남아 다음에 다시
    const held = new Map();
    const hold = (t, message, auth = false) => held.set(t.id, { t, message, auth });
    // 한 묶음을 마켓에 보내고, 됐거나 그 상품 탓으로 안 된 것(settled)은 정리.
    //   rest: 연결·권한 문제로 못 보낸 것 / soft: 마켓 서버 오류(HTTP 500 등)가 난 것
    const send = async (group) => {
      let r;
      try {
        r = await fn.call(
          connector,
          ctx,
          group.map(({ t, both }) => ({ key: t.key, name: t.name, extra: t.extra, both, suspended: !!t.suspended_at || t.status === 'SUSPENSION' }))
        );
      } catch (e) {
        r = { error: e };
      }
      const ok = new Set((r?.ok || []).map(String));
      const gone = new Set((r?.gone || []).map(String));
      const failed = new Map((r?.failed || []).map((f) => [String(f.key), f]));
      const error = r?.error || null;
      const trouble = error ? troubleOf(error) : '';
      const out = { rest: [], error, trouble, settled: 0, soft: 0 };
      for (const g of group) {
        const key = String(g.t.key);
        const bad = failed.get(key);
        if (ok.has(key)) {
          settle(g.t.id);
          job.ok++;
          if (action === 'delete') {
            this.products.remove(g.t.id);
            pool.delete(g.t.id);
          } else {
            this.products.markSuspended(g.t.id);
            g.t.status = 'SUSPENSION';
          }
        } else if (gone.has(key)) {
          // 마켓에 이미 없음: 앞에서 보냈는데 답만 못 받은 것이면 우리가 지운 것, 아니면 다른 데서 지운 것
          settle(g.t.id);
          if (action === 'delete' && (g.resent || job.resumed)) job.ok++;
          else job.skipped++;
          this.products.remove(g.t.id);
          pool.delete(g.t.id);
        } else if (bad?.again) {
          hold(g.t, bad.message);
          out.soft++;
          out.error = out.error || laterError(bad.message);
          continue;
        } else if (bad) fail(g.t, bad.message);
        else if (trouble) {
          out.rest.push(g);
          continue;
        } else fail(g.t, error ? error.message : '마켓이 처리 결과를 알려주지 않았어요');
        out.settled++;
      }
      job.sent += out.settled;
      return out;
    };
    let halt = null; // 상품 탓이 아닌 문제로 작업을 멈춤
    let streak = 0;
    let soft = 0;
    const worker = async () => {
      while (!job.stopping) {
        const group = await take();
        if (!group.length || job.stopping) return; // 골라만 두고 안 보낸 상품은 left 에 그대로 남음
        let r = await send(group);
        let { settled } = r;
        soft += r.soft;
        if (r.rest.length && r.trouble === 'later' && !job.stopping) {
          // 잠깐 끊긴 것일 수 있어 조금 뒤 한 번 더
          job.phase = '마켓이 응답하지 않아 잠시 뒤 다시 보내는 중';
          await sleep(Math.min(5000, this.sync.config?.productRetryMs ?? 5000));
          if (job.stopping) return;
          job.phase = `${job.label} 중`;
          r = await send(r.rest.map((g) => ({ ...g, resent: true })));
          settled += r.settled;
          soft += r.soft;
        }
        if (settled) streak = soft = 0;
        if (r.rest.length) streak++;
        for (const { t } of r.rest) hold(t, r.error.message, r.trouble === 'auth');
        // 연달아 안 되면 마켓(또는 키·권한) 문제 → 나머지도 안 될 테니 멈춤
        if (!halt && (streak >= STREAK || soft >= STREAK_500)) {
          halt = r.error;
          job.stopping = true;
        }
      }
    };
    job.sendStartedAt = Date.now();
    const results = await Promise.allSettled(
      Array.from({ length: Math.max(1, speed.concurrency | 0) }, () =>
        worker().catch((e) => {
          job.stopping = true; // 다른 일꾼도 보내 둔 것만 끝내고 멈춤
          throw e;
        })
      )
    );
    if (job.stopped || this.closing) return; // 직접 멈춤 / 서버를 끄는 중
    // 못 한 상품: 다음엔 맨 뒤로. 마켓은 되고 있는데(다른 상품은 됐거나 주문 수집은 되는데) 이 상품만 세 번 안 되면 실패로.
    //   마켓 전체가 안 되는 동안은 세지 않아서, 점검이 길어져도 실패로 쌓이지 않음
    const alive = job.sent > 0 || this.marketAlive(store.id);
    for (const { t, message, auth } of held.values()) {
      if (auth || !job.left.has(t.id)) continue;
      const n = stuck[t.id] || [0, 0];
      stuck[t.id] = [n[0] + 1, n[1] + (alive ? 1 : 0)];
      if (stuck[t.id][1] >= MAX_TRIES) fail(t, message);
    }
    if (job.left.size) {
      const bad = results.find((x) => x.status === 'rejected');
      if (bad) throw bad.reason;
      if (halt) throw halt;
      // 다른 상품은 됐는데 이 상품만 권한 오류 → 그 상품 문제. 하나도 안 됐으면 키·권한 문제
      const denied = [...held.values()].filter((x) => x.auth && job.left.has(x.t.id));
      if (denied.length && !job.sent) throw Object.assign(new Error(denied[0].message), { auth: true });
      for (const { t, message } of denied) fail(t, message);
    }
    if (job.left.size) throw laterError(`상품 ${job.left.size.toLocaleString('ko-KR')}개는 마켓이 제대로 응답하지 않아 아직 못 했어요`);
    job.complete = true;
  }

  // ---------- 맡기기 · 멈추기 · 순서 ----------

  // 마켓 상품 목록 불러오기
  startFetch(storeId) {
    const { store } = this.storeOf(storeId);
    const busy = this.tasks().some((t) => t.storeId === store.id && t.type === 'fetch');
    if (busy) throw new HttpError(409, '이미 상품 목록 불러오기를 맡겨 뒀어요');
    return this.enqueue({ storeId: store.id, type: 'fetch', label: '상품 목록 불러오기' });
  }

  // 고른 상품 판매중지 / 삭제 - 지금 기준 안 팔린 상품만. 개수 제한 없이 맡기면 차례로 (그 스토어가 작업 중이면 끝난 뒤)
  startAction(storeId, action, ids, months) {
    if (!['suspend', 'delete'].includes(action)) throw new HttpError(400, '판매중지 또는 삭제를 골라주세요');
    const list = Array.isArray(ids) ? [...new Set(ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
    if (!list.length) throw new HttpError(400, '정리할 상품을 골라주세요');
    if (list.length > MAX_IDS) throw new HttpError(400, `한 번에 ${MAX_IDS.toLocaleString('ko-KR')}개까지 맡길 수 있어요`);
    const r0 = this.candidates(storeId, months);
    const { store, connector, candidates } = r0;
    const label = this.actionsOf(connector)[action];
    if (!label) throw new HttpError(400, action === 'delete' ? `${connector.label}은(는) 마켓 API로 상품을 삭제할 수 없어요. 판매중지만 할 수 있어요` : `${connector.label}은(는) 판매중지를 지원하지 않습니다`);
    const block = blockReason(connector, r0);
    if (block) throw new HttpError(400, block);
    if (this.backfillBusy(store.id)) throw new HttpError(409, '지난 주문을 불러오는 중이에요. 끝난 뒤 다시 해주세요');
    const known = new Set(candidates.map((c) => c.id));
    if (list.some((id) => !known.has(id))) throw new HttpError(400, '기간 안에 팔린 상품이나 목록에 없는 상품은 정리할 수 없어요. 목록을 새로 고쳐주세요');
    const q = this.queuedFor(store.id);
    if (q.all) throw new HttpError(409, '이 스토어는 통째로 맡긴 작업이 기다리고 있어요. 그 작업이 끝난 뒤 해주세요');
    const fresh = list.filter((id) => !q.ids.has(id));
    if (!fresh.length) throw new HttpError(409, '고른 상품은 이미 맡긴 작업에 들어 있어요');
    const r = this.enqueue({ storeId: store.id, type: action, label, months: PERIOD_DAYS[months] ? Number(months) : DEFAULT_MONTHS, picked: true, ids: fresh });
    return { ...r, count: fresh.length, dup: list.length - fresh.length };
  }

  // 여러 스토어 한 번에 맡기기: 스토어마다 지금 상태 (안 팔린 상품 수, 맡길 수 있는지)
  overview(months) {
    return this.supportedStores().map((s) => {
      const r = this.candidates(s.id, months);
      const count = (list) => ({ unsold: list.length, active: list.filter((c) => c.status !== 'SUSPENSION').length });
      const job = [...this.running.values()].find((j) => j.storeId === s.id);
      const alt = months !== 6 && r.coverage.limited ? this.candidates(s.id, 6) : null;
      return {
        id: s.id,
        name: s.name,
        type: s.type,
        actions: this.actionsOf(r.connector),
        fetchedAt: r.fetchedAt,
        total: r.total,
        ...count(r.candidates),
        coverage: { ok: r.coverage.ok, from: r.coverage.from, limited: r.coverage.limited, incomplete: !!r.coverage.incomplete, canBackfill: r.coverage.canBackfill },
        // 1년 기록이 없는 스토어(쿠팡): 6개월 기준이면 어떤지
        six: alt ? { ok: alt.coverage.ok, canBackfill: alt.coverage.canBackfill, ...count(alt.candidates) } : null,
        running: job ? this.jobView(job) : null,
        waiting: this.waiting.filter((t) => t.storeId === s.id).length,
      };
    });
  }

  // 스토어를 통째로 맡김: 그때 안 팔린 상품 전부 (판매 기록이 모자라면 지난 주문부터, 목록이 오래됐으면 새로 불러온 뒤)
  bulk({ action, storeIds, months, fallback6 = false }) {
    if (!['suspend', 'delete'].includes(action)) throw new HttpError(400, '판매중지 또는 삭제를 골라주세요');
    const want = [...new Set((Array.isArray(storeIds) ? storeIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!want.length) throw new HttpError(400, '스토어를 골라주세요');
    const m0 = PERIOD_DAYS[months] ? Number(months) : DEFAULT_MONTHS;
    const added = [];
    const skipped = [];
    for (const sid of want) {
      const row = this.db.get('SELECT id, name FROM stores WHERE id = ?', sid);
      try {
        const { store, connector } = this.storeOf(sid);
        if (!store.enabled) throw new Error('꺼진 스토어예요');
        const label = this.actionsOf(connector)[action];
        if (!label) throw new Error(action === 'delete' ? `${connector.label}은(는) 마켓 API로 삭제할 수 없어요 (판매중지만 돼요)` : `${connector.label}은(는) 판매중지를 지원하지 않아요`);
        let m = m0;
        let cov = this.coverage(store, m);
        if (!cov.ok && cov.limited && fallback6 && m !== 6) {
          m = 6;
          cov = this.coverage(store, m);
        }
        if (!cov.ok && (cov.limited || (!cov.canBackfill && !cov.incomplete))) throw new Error(coverageError(connector, cov));
        const dup = this.tasks().some((t) => t.storeId === store.id && t.type === action && !t.picked);
        if (dup) throw new Error(`이미 통째로 맡겨 둔 ${label} 작업이 있어요`);
        const fetched = this.products.fetchedAt(store.id)?.t;
        const now = cov.ok && fetched ? this.candidates(store.id, m) : null;
        if (now?.mismatch) throw new Error(blockReason(connector, now));
        const count = now ? now.candidates.filter((c) => !(action === 'suspend' && c.status === 'SUSPENSION')).length : null;
        this.enqueue({ storeId: store.id, type: action, label, months: m, picked: false, ids: null, auto: true, count });
        added.push({ storeId: store.id, name: store.name, months: m, count, backfill: !cov.ok, refresh: !fetched });
      } catch (e) {
        skipped.push({ storeId: sid, name: row?.name || `스토어 ${sid}`, reason: e.message });
      }
    }
    if (added.length) this.db.addEvent({ type: 'product', message: `안 팔린 상품 ${ACT_LABEL[action]} 맡김: ${added.map((a) => a.name).join(', ')}` });
    return { added, skipped };
  }

  // 진행 중인 작업 멈추기 (마켓에 보내 둔 것만 마저 끝냄). 기다리는 작업은 그대로
  stop(storeId) {
    const job = [...this.running.values()].find((j) => j.storeId === Number(storeId));
    if (!job) throw new HttpError(404, '진행 중인 작업이 없어요');
    job.stopping = job.stopped = true;
    job.phase = '멈추는 중 (보내 둔 것만 마저 끝내요)';
    this.save();
    return this.work();
  }

  // 전부 멈추기: 기다리는 작업은 취소, 진행 중인 작업은 멈춤
  stopAll() {
    this.waiting = [];
    for (const job of this.running.values()) {
      job.stopping = job.stopped = true;
      job.phase = '멈추는 중 (보내 둔 것만 마저 끝내요)';
    }
    this.save();
    this.pump();
    return this.work();
  }

  // 스토어를 지웠을 때: 하던 작업은 바로 멈추고 기다리던 작업은 취소
  dropStore(storeId) {
    const sid = Number(storeId);
    this.waiting = this.waiting.filter((t) => t.storeId !== sid);
    for (const job of this.running.values()) if (job.storeId === sid) job.stopping = job.stopped = true;
    this.save();
    this.pump();
  }

  cancel(id) {
    const i = this.waiting.findIndex((t) => t.id === id);
    if (i < 0) throw new HttpError(404, '기다리는 작업이 아니에요 (이미 시작했거나 끝났어요)');
    this.waiting.splice(i, 1);
    this.save();
    this.pump();
    return this.work();
  }

  // 같은 스토어(작업 줄)의 기다리는 작업끼리 순서 바꾸기
  move(id, dir) {
    const i = this.waiting.findIndex((t) => t.id === id);
    if (i < 0) throw new HttpError(404, '기다리는 작업이 아니에요 (이미 시작했거나 끝났어요)');
    const lane = this.waiting[i].lane;
    const step = Number(dir) < 0 ? -1 : 1;
    for (let j = i + step; j >= 0 && j < this.waiting.length; j += step) {
      if (this.waiting[j].lane !== lane) continue;
      [this.waiting[i], this.waiting[j]] = [this.waiting[j], this.waiting[i]];
      this.save();
      this.pump();
      break;
    }
    return this.work();
  }

  // 마켓 문제로 잠시 멈춘 작업을 기다리지 않고 지금 다시
  retryNow(id) {
    const t = this.waiting.find((x) => x.id === id);
    if (!t) throw new HttpError(404, '기다리는 작업이 아니에요 (이미 시작했거나 끝났어요)');
    delete t.notBefore;
    this.save();
    this.pump();
    return this.work();
  }

  clearDone() {
    this.done = [];
    this.db.setSetting(DONE_KEY, this.done);
    return this.work();
  }
}

module.exports = { ProductStore, ProductService, PERIOD_DAYS, MONTHS, DEFAULT_MONTHS, MAX_IDS };
