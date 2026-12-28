// 정기 가격 확인 (Cron 으로 5분마다 실행)
//  - 정각~정각 한 시간 호출 수 한도 안에서, 알림을 받을 사람이 있는 상품/키워드부터 (그다음 가장 오래 밀린 것부터) 확인
//  - 한 번의 검색 결과로 그 안에 들어 있는 "모든" 추적 상품 가격을 함께 갱신 (그 상품들은 따로 다시 검색하지 않음)
//  - 가격이 내리거나 목표가에 닿으면 푸시 알림 (밤 9시~아침 8시는 모아 두었다가 아침에)
//  - Cloudflare 무료 플랜 한도(요청당 D1 쿼리 50개, CPU 10ms)를 넘지 않도록 일을 나눠서 한다
import { ensureSchema, getMeta, setMeta, purgeMock, countingDb, priceChange, loadPoints, saveStats } from './db.js';
import { makeApi, partnersConfigured, CATEGORIES, itemKey, ApiError } from './coupang.js';
import { normalizeKeyword, keywordFromName } from './parse.js';
import { intEnv, isNight } from './util.js';
import { sendPush, vapidKeys } from './push.js';
import { priceStats, roundUsual, DAY, USUAL_DAYS, LOW_DAYS } from '../public/verdict.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
export const INTERACTIVE_SHARE = 0.3; // 한도의 30%는 사용자가 직접 찾는 검색용으로 남겨 둔다
export const RUNS_PER_HOUR = 12; // wrangler.jsonc 의 cron 주기(5분)와 맞춘다
// 무료 플랜은 실행 한 번에 D1 쿼리 50개까지라, 한 번에 확인하는 상품은 3개쯤이 최대다 (QUERY_STOP_TARGETS)
export const CHECKS_PER_RUN = 3;
const SWEEP_PER_RUN = 3; // 정각 직전 두 번의 실행에서 남은 호출을 쓸 때, 한 번에 쓰는 최대 수
const EMPTY_KEEP = 10 * 60 * 1000; // 결과가 0개였던 검색은 잠깐만 기억한다 (다시 찾으면 쿠팡에 다시 물어본다)
const LINK_TRIES = 4; // 딥링크로 수익 링크를 못 만든 상품은 이만큼만 다시 시도한다 (같은 실패로 매시간 호출을 버리지 않게)
export const DEFAULT_INTERVAL_MIN = 180; // 같은 상품을 다시 확인하기까지 최소 간격(분) — 3시간
const QUIET_CYCLE = 24 * HOUR; // 알림을 받을 사람이 없는 상품도 적어도 하루에 한 번쯤은 확인되게
const SLOT = HOUR; // 확인할 상품이 밀려 있어도 특가 목록 갱신·수익 링크 다시 만들기는 한 시간에 한 번씩 기회를 준다
const QUERY_STOP_TARGETS = 26; // 이만큼 쿼리를 썼으면 새 상품 확인은 다음 실행으로
const QUERY_STOP_FEED = 20; // 특가 목록 갱신은 여유가 많을 때만
const QUERY_STOP_STATS = 30; // 평소 가격 다시 계산은 그 실행에 쿼리 여유가 있을 때만
const STATS_BATCH = 40; // 한 번에 평소 가격을 다시 계산하는 상품 수
const STATS_MAX_AGE = 3 * HOUR; // 이보다 오래된 통계부터 다시 계산
const ALERT_KEEP = 30 * DAY; // 받은 알림 보관 기간
const CHAT_KEEP = 365 * DAY; // 대화방 글 보관 기간 (개인정보 처리방침과 같게)
// 사람 수와 상관없이 문장 하나로 처리하려고 목록을 JSON 하나로 넘긴다 (SQLite json_each)
const IN_JSON = "(SELECT value FROM json_each(?))";

/** 같은 상품을 다시 확인하기까지 최소 간격(분) */
export const checkIntervalMin = (env) => intEnv(env, 'CHECK_INTERVAL_MIN', DEFAULT_INTERVAL_MIN, 10, 24 * 60);

export async function syncMode(env) {
  const mode = partnersConfigured(env) ? 'live' : 'mock';
  const prev = await getMeta(env.DB, 'mode');
  if (prev !== mode) {
    if (prev === 'mock' && mode === 'live') await purgeMock(env.DB);
    await setMeta(env.DB, 'mode', mode);
  }
  return mode;
}

/**
 * 한 시간(정각~정각) 호출 한도를 정기 확인과 사용자 검색이 나눠 쓰는 계획.
 * reserve: 사용자 검색용으로 남겨 두는 수, perRun: 정기 확인 한 번에 쓰는 수,
 * cronPerHour: 정기 확인이 한 시간에 쓰는 수 (예상치 expectedPerHour 는 정각 직전에 남는 사용자 몫까지 쓴다고 보고 계산)
 */
export function budgetPlan(limit) {
  const reserve = Math.ceil(limit * INTERACTIVE_SHARE);
  const cronPerHour = Math.max(1, limit - reserve);
  return {
    reserve, perRun: Math.max(1, Math.ceil(cronPerHour / RUNS_PER_HOUR)), cronPerHour,
    expectedPerHour: Math.min(CHECKS_PER_RUN * RUNS_PER_HOUR, Math.max(1, limit - Math.ceil(reserve / 2))),
  };
}

/**
 * 이번 정기 확인이 쓸 수 있는 호출 수.
 * 평소에는 사용자 몫(reserve)을 남기고, 정각 직전(50분·55분 실행)에는 남은 사용자 몫도 쓴다
 * — 한도는 정각에 다시 채워지므로 남겨 둬도 사라진다. 50분에는 1번은 남겨 둔다.
 * @returns {{allowance:number, minRemaining:number}} minRemaining: 호출할 때 남아 있어야 하는 수 (남겨 둘 수 + 1)
 */
export function cronAllowance(plan, st, now) {
  const minute = Math.floor((now % (60 * MIN)) / MIN);
  const keep = minute >= 55 ? 0 : minute >= 50 ? Math.min(1, plan.reserve) : plan.reserve;
  const most = minute >= 50 ? Math.max(plan.perRun, SWEEP_PER_RUN) : plan.perRun;
  // 55분: 쿠팡이 실제로 받아 주는 수를 알아보려고 몇 번 더 불러 본다 (막혀도 몇 분 뒤 정각이면 다시 채워진다)
  const left = minute >= 55 && st.probeRemaining !== undefined ? st.probeRemaining : st.remaining;
  return { allowance: Math.max(0, Math.min(most, left - keep)), minRemaining: keep + 1, probe: minute >= 55 };
}

const cacheUpsert = (db, key, items, now) => db.prepare('INSERT INTO search_cache (keyword, results, fetched_at) VALUES (?, ?, ?) ON CONFLICT(keyword) DO UPDATE SET results = excluded.results, fetched_at = excluded.fetched_at')
  .bind(key, JSON.stringify(items), now);

/**
 * 검색 결과를 잠깐 저장해 같은 검색어는 다시 부르지 않는다.
 * @returns {{items:Array, cached:boolean, fetchedAt:number, write:object|null}} write: 캐시에 저장할 문장 (applyResults 와 한 번에 실행)
 */
export async function searchCached(env, api, keyword, { maxAgeMs = 15 * MIN, minRemaining = 1, hintProductId = null, hintVendorItemId = null, now = Date.now(), beforeCall = null, deferWrite = false } = {}) {
  const key = normalizeKeyword(keyword);
  if (!key) return { items: [], cached: true, fetchedAt: now, write: null };
  const row = await env.DB.prepare('SELECT results, fetched_at FROM search_cache WHERE keyword = ?').bind(key).first();
  if (row && !(api.mock && hintProductId)) {
    const items = JSON.parse(row.results);
    // 0개였던 결과는 잠깐만 믿는다 (쿠팡이 한도에 걸리면 오류 대신 빈 결과를 주기 때문)
    if (now - row.fetched_at < (items.length ? maxAgeMs : Math.min(maxAgeMs, EMPTY_KEEP))) return { items, cached: true, fetchedAt: row.fetched_at, write: null };
  }
  if (beforeCall) await beforeCall();
  const items = await api.search(keyword, { minRemaining, hintProductId, hintVendorItemId });
  const write = cacheUpsert(env.DB, key, items, now);
  if (!deferWrite) await env.DB.batch([write]);
  return { items, cached: false, fetchedAt: now, write: deferWrite ? write : null };
}

const squash = (v) => String(v || '').toLowerCase().replace(/\s+/g, '');
const likeText = (v) => `%${String(v).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * 쿠팡 검색을 지금 부를 수 없을 때(한도·오류) 또는 빈 결과가 왔을 때,
 * 최근에 받아 둔 검색 결과와 추적 중인 상품에서 이름(과 분류)으로 찾는다. API 호출 없이 쿼리 2개.
 * @returns {Promise<Array<object>>} 상품 목록 (seenAt: 그 가격을 확인한 시각, 최근 것부터)
 */
export async function localSearch(db, keyword, { limit = 10 } = {}) {
  const tokens = normalizeKeyword(keyword).split(' ').map(squash).filter(Boolean);
  if (!tokens.length) return [];
  const like = likeText(tokens.reduce((a, b) => (b.length > a.length ? b : a)));
  const { results: tracked } = await db.prepare(`SELECT id, name, image, partner_url, is_rocket, price, last_found_at FROM products
      WHERE status = 'ok' AND price IS NOT NULL AND partner_url IS NOT NULL AND name LIKE ? ESCAPE '\\' ORDER BY watchers DESC, last_found_at DESC LIMIT 30`).bind(like).all();
  const { results: cached } = await db.prepare("SELECT results, fetched_at FROM search_cache WHERE results LIKE ? ESCAPE '\\' ORDER BY fetched_at DESC LIMIT 20").bind(like).all();
  const found = new Map();
  const put = (it, seenAt) => {
    if (!it || !it.productId || !it.price || !it.url) return;
    const hay = squash(`${it.name} ${it.category || ''}`);
    if (!tokens.every((t) => hay.includes(t))) return;
    const k = itemKey(it);
    const old = found.get(k);
    if (!old || old.seenAt < seenAt) found.set(k, { ...it, seenAt });
  };
  for (const r of tracked) {
    const [productId, vendorItemId = null] = String(r.id).split(':');
    put({ productId, vendorItemId, name: r.name, price: r.price, image: r.image, url: r.partner_url, isRocket: Boolean(r.is_rocket) }, r.last_found_at || 0);
  }
  for (const r of cached) {
    let list = [];
    try { list = JSON.parse(r.results); } catch { /* 무시 */ }
    for (const it of list) put(it, r.fetched_at);
  }
  return [...found.values()].sort((a, b) => b.seenAt - a.seenAt).slice(0, limit);
}

/**
 * 검색/특가 결과에 들어 있는 추적 상품과, 같은 검색어의 키워드 알림을 갱신한다.
 * 쿼리 수를 아끼려고 읽기 2번 + 쓰기는 한 번의 batch 로 묶는다.
 * @param {Set<string>} [found] 옵션까지 똑같은 결과로 가격을 확인한 상품 번호를 여기에 더한다 (같은 실행에서 다시 검색하지 않게)
 * @returns {Promise<Array<{kind:string, ref:string, prev:number|null, price:number, name:string}>>}
 */
export async function applyResults(env, keyword, items, now = Date.now(), extra = [], found = null) {
  const db = env.DB;
  const changes = [];
  const stmts = [...extra.filter(Boolean)];
  if (items.length) {
    // 추적 키: "상품번호:옵션번호" (옵션을 모를 때는 상품번호만 — 그때는 그 상품의 첫 결과를 쓴다)
    const byKey = new Map();
    const firstByPid = new Map();
    for (const it of items) {
      const k = itemKey(it);
      if (!byKey.has(k)) byKey.set(k, it);
      if (!firstByPid.has(it.productId)) firstByPid.set(it.productId, it);
    }
    const ids = [...new Set([...byKey.keys(), ...firstByPid.keys()])].slice(0, 90);
    // 아무도 안 보는 상품은 건너뛴다 (다시 누가 등록하면 그때 갱신)
    const { results: rows } = await db.prepare(`SELECT id, name, image, partner_url, is_rocket, status, price, min_price, max_price FROM products WHERE id IN ${IN_JSON} AND watchers > 0`).bind(JSON.stringify(ids)).all();
    const seen = [];
    const exact = []; // 옵션까지 똑같은 결과를 찾은 상품 (다른 검색어·특가 목록에서 찾았어도 이번 확인을 한 셈)
    for (const row of rows) {
      const it = byKey.get(row.id) || (!row.id.includes(':') ? firstByPid.get(row.id) : undefined);
      if (!it) continue;
      seen.push(row.id);
      if (byKey.has(row.id)) { exact.push(row.id); if (found) found.add(row.id); }
      const priceChanged = row.price !== it.price;
      if (priceChanged) {
        stmts.push(...priceChange(db, 'product', row.id, row, it.price, now));
        if (row.price !== null) changes.push({ kind: 'product', ref: row.id, prev: row.price, price: it.price, name: it.name });
      }
      // 링크에는 검색할 때마다 바뀌는 추적값이 붙어 있어서, 링크는 비어 있거나 가격이 바뀔 때만 새로 저장한다 (쿼리 절약)
      if (priceChanged || !row.partner_url || row.name !== it.name || (it.image && row.image !== it.image) || Boolean(row.is_rocket) !== it.isRocket) {
        stmts.push(db.prepare('UPDATE products SET name = ?, image = COALESCE(?, image), partner_url = COALESCE(?, partner_url), is_rocket = ? WHERE id = ?')
          .bind(it.name || null, it.image || null, it.url || null, it.isRocket ? 1 : 0, row.id));
      }
    }
    if (seen.length) {
      // 가격을 확인한 상품은 다음 확인을 최소 간격 뒤로 미룬다 — 같은 상품을 따로 또 검색하지 않아 호출을 아낀다
      const next = now + checkIntervalMin(env) * MIN + Math.floor(Math.random() * 10 * MIN);
      stmts.push(db.prepare(`UPDATE products SET status = 'ok', miss_count = 0, last_checked_at = ?1, last_found_at = ?1,
          next_check_at = CASE WHEN id IN (SELECT value FROM json_each(?2)) THEN ?3 ELSE next_check_at END
        WHERE id IN (SELECT value FROM json_each(?4))`).bind(now, JSON.stringify(exact), next, JSON.stringify(seen)));
    }
  }
  if (keyword && items.length) {
    const kw = normalizeKeyword(keyword);
    const krow = await db.prepare('SELECT id, label, price, min_price, max_price FROM keywords WHERE id = ?').bind(kw).first();
    if (krow) {
      const best = items.reduce((b, i) => (!b || i.price < b.price ? i : b), null);
      stmts.push(db.prepare('UPDATE keywords SET best_product_id = ?, results = ?, last_checked_at = ? WHERE id = ?').bind(best.productId, JSON.stringify(items.slice(0, 10)), now, kw));
      if (krow.price !== best.price) {
        stmts.push(...priceChange(db, 'keyword', kw, krow, best.price, now));
        if (krow.price !== null) changes.push({ kind: 'keyword', ref: kw, prev: krow.price, price: best.price, name: krow.label });
      }
    }
  }
  if (stmts.length) await db.batch(stmts);
  return changes;
}

// 알림을 받을 사람이 있는 상품: 그 상품을 지켜보는 사람 중 누군가 푸시 알림을 켰고, 그 상품의 알림(또는 목표가)을 끄지 않았다
const ALERTED_SQL = (kind, ref) => `EXISTS (SELECT 1 FROM watches w JOIN subscriptions s ON s.user_id = w.user_id
    WHERE w.kind = ${kind} AND w.ref = ${ref} AND (w.notify_drop = 1 OR w.target_price IS NOT NULL))`;

// 확인할 때가 된 상품·검색어. 알림을 받을 사람이 있는 것부터 확인하고, 아무도 알림을 받지 않는 것은
// 순서를 정할 때 ?3 만큼 늦게 확인해도 되는 것으로 본다 (그보다 오래 밀리면 앞으로 온다 — 아무것도 계속 밀리지는 않는다).
// 확인할 때가 된 것은 모두 후보라서, 호출에 여유가 있으면 알림을 받지 않는 것도 바로 확인한다
const DUE_SQL = `
  SELECT t.*, CASE WHEN ${ALERTED_SQL('t.kind', 't.ref')} THEN 1 ELSE 0 END AS alerted FROM (
    SELECT 'product' AS kind, id AS ref, search_keyword AS keyword, name, miss_count, status, next_check_at FROM products
      WHERE next_check_at <= ?1 AND watchers > 0 AND search_keyword IS NOT NULL
    UNION ALL
    SELECT 'keyword' AS kind, id AS ref, label AS keyword, NULL AS name, 0 AS miss_count, 'ok' AS status, next_check_at FROM keywords
      WHERE next_check_at <= ?1 AND watchers > 0
  ) t
  ORDER BY t.next_check_at + (1 - alerted) * ?3 ASC
  LIMIT ?2`;

/**
 * 알림 켠 상품을 먼저 확인할 때, 한 상품을 다시 확인하기까지 걸리는 대략의 시간(시간 단위).
 * @param {number} alerted 알림을 받을 사람이 있는 상품·검색어 수
 * @param {number} quiet 나머지 수
 * @param {number} perHour 정기 확인이 한 시간에 확인하는 수
 * @param {number} intervalH 최소 간격
 * @param {number} waitH 알림을 받지 않는 것을 순서에서 늦춰 주는 시간 (DUE_SQL 의 ?3)
 * @returns {{alert:number, quiet:number}}
 */
export function checkCycles(alerted, quiet, perHour, intervalH, waitH) {
  const I = intervalH; const E = Math.max(0.1, perHour);
  if ((alerted + quiet) / I <= E) return { alert: I, quiet: I }; // 모두 최소 간격마다
  if (alerted / I < E) {
    const q = quiet / (E - alerted / I); // 알림 켠 상품을 확인하고 남는 횟수로 나머지를 한 바퀴
    if (q - I <= waitH) return { alert: I, quiet: Math.max(I, q) };
  }
  // 둘 다 밀릴 때: 알림 켠 상품이 L 시간 늦어지면 나머지는 L + waitH 늦어진다 → alerted/(I+L) + quiet/(I+L+waitH) = E
  let lo = 0; let hi = 24 * 365;
  for (let k = 0; k < 50; k++) {
    const L = (lo + hi) / 2;
    if (alerted / (I + L) + quiet / (I + L + waitH) > E) lo = L; else hi = L;
  }
  return { alert: I + hi, quiet: I + hi + waitH };
}

/** 알림을 받지 않는 상품을 순서에서 늦춰 주는 시간(ms) — 최소 간격과 합쳐 하루쯤 */
export const quietWait = (intervalMs) => Math.max(0, QUIET_CYCLE - intervalMs);

/** 특가·베스트 목록을 갱신하느라 한 시간에 쓰는 호출 수 (목록마다 유효 시간에 한 번) */
export const feedsPerHour = () => FEEDS.reduce((n, [, , ttl]) => n + HOUR / ttl, 0);

async function checkTarget(env, api, target, now, { interval, minRemaining, fresh = false, found = null }) {
  const db = env.DB;
  const [pid, vid] = String(target.ref).split(':');
  const r = await searchCached(env, api, target.keyword, {
    maxAgeMs: fresh ? 0 : 10 * MIN, minRemaining, now, deferWrite: true,
    hintProductId: target.kind === 'product' ? pid : null, hintVendorItemId: target.kind === 'product' ? vid || null : null,
  });
  const jitter = Math.floor(Math.random() * 10 * MIN);
  const extra = [r.write];
  if (target.kind === 'product') {
    if (r.items.some((i) => (vid ? itemKey(i) === target.ref : i.productId === pid))) {
      extra.push(db.prepare('UPDATE products SET next_check_at = ? WHERE id = ?').bind(now + interval + jitter, target.ref));
    } else {
      const miss = (target.miss_count || 0) + 1;
      // 한 번 못 찾으면, 쿠팡에 기록된 상품명으로 검색어를 바꿔 다시 시도
      let nextKeyword = null;
      if (target.name) {
        const alt = keywordFromName(target.name);
        if (alt && normalizeKeyword(alt) !== normalizeKeyword(target.keyword)) nextKeyword = alt;
      }
      extra.push(db.prepare('UPDATE products SET miss_count = ?, status = ?, last_checked_at = ?, next_check_at = ?, search_keyword = COALESCE(?, search_keyword) WHERE id = ?')
        .bind(miss, miss >= 3 ? 'not_found' : target.status || 'pending', now, now + (miss >= 3 ? 24 * HOUR : interval) + jitter, nextKeyword, target.ref));
    }
  } else {
    extra.push(db.prepare('UPDATE keywords SET next_check_at = ?, last_checked_at = ? WHERE id = ?').bind(now + interval + jitter, now, target.ref));
  }
  const changes = await applyResults(env, target.keyword, r.items, now, extra, found);
  return { changes, called: !r.cached };
}

function won(n) { return `${Math.round(n).toLocaleString('ko-KR')}원`; }

// every: 가격이 바뀔 때마다 (오를 때도, 6시간 제한 없이). 나머지는 내릴 때만
export const ALERT_RULES = ['every', 'any', 'pct5', 'pct10', 'low30'];

/**
 * 가격이 내렸을 때 이 사람의 알림 규칙에 맞는지 본다.
 * @param {string} rule any | pct5 | pct10 | low30
 * @param {{prev:number, price:number}} ch
 * @param {{avg:number|null, low30:number|null, since:number|null}|undefined} before 이번 변동 전까지의 기록으로 낸 통계
 * @returns {null | {reason:'drop'} | {reason:'pct', pct:number, usual:number} | {reason:'low30', full:boolean}}
 */
export function ruleHit(rule, ch, before, now) {
  if (rule === 'pct5' || rule === 'pct10') {
    // 평소 가격(최근 90일 평균)보다 N% 이상 쌀 때. 기록이 아예 없으면 직전 가격과 견준다
    const usual = before && before.avg ? before.avg : ch.prev;
    const pct = ((usual - ch.price) / usual) * 100;
    return pct >= (rule === 'pct5' ? 5 : 10) ? { reason: 'pct', pct: Math.round(pct), usual } : null;
  }
  if (rule === 'low30') {
    // 최근 30일(기록이 더 짧으면 추적한 동안) 중 가장 쌀 때만 — 같은 최저가로 돌아온 것은 알리지 않는다
    const low = before && before.low30 !== null && before.low30 !== undefined ? before.low30 : ch.prev;
    if (ch.price >= low) return null;
    return { reason: 'low30', full: Boolean(before && before.since && now - before.since >= LOW_DAYS * DAY) };
  }
  return { reason: 'drop' };
}

/** 받은 알림 모아보기에 남기는 짧은 이유 */
export function alertLabel(ch, hit) {
  if (hit.reason === 'target') return '🎯 목표가 도달';
  if (hit.reason === 'pct') return `📉 평소보다 ${hit.pct}% 저렴`;
  if (hit.reason === 'low30') return hit.full ? '⭐ 30일 최저가' : '⭐ 추적 이후 최저가';
  if (hit.reason === 'rise') return `▲ ${won(ch.price - ch.prev)} 오름`;
  return `▼ ${won(ch.prev - ch.price)} 내림`;
}

export function alertPayload(ch, watchId, hit) {
  if (typeof hit === 'boolean') hit = { reason: hit ? 'target' : 'drop' };
  const name = String(ch.name || '상품').replace(/^\[데모\]\s*/, '').slice(0, 60);
  const diff = ch.prev - ch.price;
  const title = hit.reason === 'target' ? `🎯 목표가 도달 · ${won(ch.price)}`
    : hit.reason === 'drop' ? `▼ ${won(diff)} 내렸어요 · ${won(ch.price)}`
      : hit.reason === 'rise' ? `▲ ${won(-diff)} 올랐어요 · ${won(ch.price)}`
        : `${alertLabel(ch, hit)} · ${won(ch.price)}`;
  const usual = hit.reason === 'pct' ? ` (평소 ${won(roundUsual(hit.usual))})` : '';
  return {
    title,
    body: ch.kind === 'keyword' ? `'${name}' 최저 판매가 ${won(ch.prev)} → ${won(ch.price)}${usual}` : `${name}\n판매가 ${won(ch.prev)} → ${won(ch.price)}${usual}`,
    url: `/#/w/${watchId}`,
    tag: `w${watchId}`,
    ...(hit.reason === 'rise' ? { rise: true } : {}),
  };
}

/** 한 사람에게 여러 알림이 몰리면 하나로 묶는다 */
function combine(payloads) {
  if (payloads.length === 1) return payloads[0];
  const n = payloads.length;
  const ups = payloads.filter((p) => p.rise).length;
  const title = ups === 0 ? `📉 ${n}개 알림의 가격이 내렸어요` : ups === n ? `📈 ${n}개 알림의 가격이 올랐어요` : `🔔 ${n}개 알림의 가격이 바뀌었어요`;
  return { title, body: payloads.slice(0, 3).map((p) => p.title).join('\n'), url: '/#/', tag: 'multi' };
}

/**
 * 여러 사람에게 한 번에 보낸다 (구독 조회 1번, 만료 정리 1번).
 * @param {Map<string, object>} perUser 사람 → 보낼 내용
 * @returns {Promise<{sent:number, done:Set<string>, skipped:string[], tried:Array<[string, number]>}>} skipped: 이번 실행 한도 때문에 못 보낸 사람, tried: [기기, 응답 코드]
 */
export async function sendMany(env, perUser, { maxPush = 8 } = {}) {
  const done = new Set(); const skipped = [];
  if (!perUser.size) return { sent: 0, done, skipped, tried: [] };
  const keys = await vapidKeys(env);
  if (!keys) { for (const u of perUser.keys()) done.add(u); return { sent: 0, done, skipped, tried: [] }; }
  const db = env.DB;
  const users = [...perUser.keys()];
  const { results: subs } = await db.prepare(`SELECT endpoint, user_id, p256dh, auth FROM subscriptions WHERE user_id IN ${IN_JSON}`).bind(JSON.stringify(users)).all();
  const subject = env.VAPID_SUBJECT || (await getMeta(db, 'origin')) || 'mailto:admin@example.com';
  const vapidCache = new Map();
  const expired = [];
  const tried = []; // [기기 주소, 응답 코드(실패하면 0)] — 알림이 안 온다고 할 때 원인을 보려고 남긴다
  let sent = 0; let attempts = 0;
  for (const u of users) {
    const mine = subs.filter((s) => s.user_id === u);
    if (mine.length && attempts + mine.length > maxPush) { skipped.push(u); continue; }
    for (const s of mine) {
      attempts++;
      try {
        const status = await sendPush(keys, s, perUser.get(u), subject, vapidCache);
        tried.push([s.endpoint, status]);
        if (status === 404 || status === 410) expired.push(s.endpoint);
        else if (status >= 200 && status < 300) sent++;
        else console.log(`[push] 응답 ${status}`);
      } catch (e) {
        tried.push([s.endpoint, 0]);
        console.log('[push] 발송 실패:', e.message);
      }
    }
    done.add(u);
  }
  const stmts = [];
  if (tried.length) {
    const now = Date.now();
    const code = "(SELECT json_extract(value, '$[1]') FROM json_each(?2) WHERE json_extract(value, '$[0]') = subscriptions.endpoint)";
    stmts.push(db.prepare(`UPDATE subscriptions SET last_try_at = ?1, last_status = ${code},
        last_ok_at = CASE WHEN ${code} BETWEEN 200 AND 299 THEN ?1 ELSE last_ok_at END
      WHERE endpoint IN (SELECT json_extract(value, '$[0]') FROM json_each(?2))`).bind(now, JSON.stringify(tried)));
  }
  if (expired.length) stmts.push(db.prepare(`DELETE FROM subscriptions WHERE endpoint IN ${IN_JSON}`).bind(JSON.stringify(expired)));
  if (stmts.length === 1) await stmts[0].run();
  else if (stmts.length) await db.batch(stmts);
  return { sent, done, skipped, tried };
}

export async function sendToUser(env, userId, payload) {
  return (await sendMany(env, new Map([[userId, payload]]), { maxPush: 5 })).sent;
}

/** 시험 알림: 기기마다 알림 서비스(애플·구글 등)가 받았는지까지 돌려준다 */
export async function testPush(env, userId, payload) {
  const r = await sendMany(env, new Map([[userId, payload]]), { maxPush: 5 });
  return { devices: r.tried.length, sent: r.sent, codes: r.tried.map(([, code]) => code) };
}

async function queuePending(env, rows, now) {
  await env.DB.prepare("INSERT INTO pending_alerts (user_id, payload, created_at) SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), ? FROM json_each(?)")
    .bind(now, JSON.stringify(rows.map(([u, p]) => [u, JSON.stringify(p)]))).run();
}

/**
 * 가격 변동 → 알림. 목표가 도달은 항상, 그 밖에는 사람마다 고른 규칙에 맞을 때:
 *  - 가격이 바뀔 때마다(every): 오를 때도 내릴 때도, 바뀔 때마다 (6시간 제한 없음)
 *  - 조금이라도/평소보다 5%·10%/30일 최저: 내릴 때만, 같은 상품은 6시간에 한 번까지
 * 보낸 알림은 "받은 알림"에 남긴다 (푸시를 안 켠 사람도 볼 수 있게).
 */
export async function notifyChanges(env, changes, now = Date.now(), { maxPush = 8 } = {}) {
  const db = env.DB;
  const moved = changes.filter((c) => c.prev !== null && c.price !== c.prev);
  if (!moved.length) return { sent: 0, deferred: 0, queued: 0, recorded: 0 };
  const key = (c) => `${c.kind}:${c.ref}`;
  const byRef = new Map(moved.map((c) => [key(c), c]));
  const watches = [];
  for (const kind of ['product', 'keyword']) {
    const refs = moved.filter((c) => c.kind === kind).map((c) => c.ref);
    if (!refs.length) continue;
    const { results } = await db.prepare(`SELECT w.id, w.kind, w.ref, w.user_id, w.target_price, w.notify_drop, w.alert_rule, w.last_notified_at, u.night_ok
        FROM watches w JOIN users u ON u.id = w.user_id WHERE w.kind = '${kind}' AND w.ref IN ${IN_JSON}`).bind(JSON.stringify(refs)).all();
    watches.push(...results);
  }
  const cooled = (w) => !w.last_notified_at || now - w.last_notified_at > 6 * HOUR;
  // 평소 가격·30일 최저가가 필요한 규칙이 있을 때만 기록을 읽는다 (쿼리 1번). 이번 변동(지금 시각의 점)은 빼고 계산
  const before = new Map();
  const isDrop = (w) => { const ch = byRef.get(key(w)); return ch.price < ch.prev; };
  const needStats = watches.filter((w) => isDrop(w) && w.notify_drop && cooled(w) && w.alert_rule && !['any', 'every'].includes(w.alert_rule));
  if (needStats.length) {
    const points = await loadPoints(db, needStats.map((w) => byRef.get(key(w))), now - USUAL_DAYS * DAY);
    for (const [k, pts] of points) before.set(k, priceStats(pts.filter((x) => x.t < now), now));
  }
  const nowList = new Map(); const later = []; const notified = []; const inbox = [];
  for (const w of watches) {
    const ch = byRef.get(key(w));
    const hitTarget = Boolean(w.target_price && ch.price <= w.target_price && ch.prev > w.target_price);
    let hit = hitTarget ? { reason: 'target' } : null;
    if (!hit && w.notify_drop) {
      if (w.alert_rule === 'every') hit = { reason: ch.price > ch.prev ? 'rise' : 'drop' };
      else if (ch.price < ch.prev && cooled(w)) hit = ruleHit(w.alert_rule || 'any', ch, before.get(key(w)), now);
    }
    if (!hit) continue;
    const payload = alertPayload(ch, w.id, hit);
    notified.push(w.id);
    inbox.push([w.user_id, w.id, w.kind, w.ref, String(ch.name || '').slice(0, 120) || null, hit.reason, alertLabel(ch, hit), ch.prev, ch.price]);
    if (isNight(now) && !w.night_ok) later.push([w.user_id, payload]);
    else { if (!nowList.has(w.user_id)) nowList.set(w.user_id, []); nowList.get(w.user_id).push(payload); }
  }
  const nightCount = later.length;
  const perUser = new Map([...nowList].map(([u, list]) => [u, combine(list)]));
  const res = await sendMany(env, perUser, { maxPush });
  // 한도 때문에 못 보낸 것은 대기열로 → 다음 실행(5분 뒤)에 보낸다
  for (const u of res.skipped) for (const p of nowList.get(u)) later.push([u, p]);
  if (later.length) await queuePending(env, later, now);
  if (notified.length) {
    await db.batch([
      db.prepare(`UPDATE watches SET last_notified_at = ? WHERE id IN ${IN_JSON}`).bind(now, JSON.stringify(notified)),
      db.prepare(`INSERT INTO alerts (user_id, watch_id, kind, ref, name, reason, label, prev_price, price, created_at)
          SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'),
            json_extract(value, '$[5]'), json_extract(value, '$[6]'), json_extract(value, '$[7]'), json_extract(value, '$[8]'), ? FROM json_each(?)`)
        .bind(now, JSON.stringify(inbox)),
    ]);
  }
  return { sent: res.sent, deferred: nightCount, queued: later.length - nightCount, recorded: inbox.length };
}

/**
 * 추적 중인 상품·검색어의 평소 가격(최근 90일 시간 가중 평균)과 30일 최저·최고가를 다시 계산해 둔다.
 * 오래된 것부터 STATS_BATCH 개씩 (쿼리 3번). 목록·많이 내린 상품은 이 값을 읽기만 한다.
 * @returns {Promise<number>} 계산한 수
 */
export async function refreshStats(env, now = Date.now(), { limit = STATS_BATCH, maxAge = STATS_MAX_AGE } = {}) {
  const db = env.DB;
  const { results: due } = await db.prepare(`
    SELECT 'product' AS kind, p.id AS ref, COALESCE(s.at, 0) AS sat FROM products p
      LEFT JOIN price_stats s ON s.kind = 'product' AND s.ref = p.id
      WHERE p.watchers > 0 AND p.price IS NOT NULL AND (s.at IS NULL OR s.at < ?1)
    UNION ALL
    SELECT 'keyword', k.id, COALESCE(s.at, 0) FROM keywords k
      LEFT JOIN price_stats s ON s.kind = 'keyword' AND s.ref = k.id
      WHERE k.watchers > 0 AND k.price IS NOT NULL AND (s.at IS NULL OR s.at < ?1)
    ORDER BY sat ASC LIMIT ?2`).bind(now - maxAge, limit).all();
  if (!due.length) return 0;
  const points = await loadPoints(db, due, now - USUAL_DAYS * DAY);
  const rows = [];
  for (const d of due) {
    const st = priceStats(points.get(`${d.kind}:${d.ref}`) || [], now);
    if (st.since !== null) rows.push([d.kind, d.ref, st.avg, st.low30, st.high30, st.since]);
  }
  if (rows.length) await saveStats(db, rows, now).run();
  return rows.length;
}

/** 대기열(밤사이 알림, 한도 초과분)을 보낸다 */
export async function flushPending(env, now = Date.now(), { maxPush = 8 } = {}) {
  if (isNight(now)) return 0;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT user_id, COUNT(*) AS n, MAX(id) AS last_id, SUM(json_extract(payload, '$.tag') LIKE 'chat%') AS chats
      FROM pending_alerts GROUP BY user_id ORDER BY MIN(id) LIMIT 20`).all();
  if (!results.length) return 0;
  const singles = results.filter((r) => r.n === 1).map((r) => r.last_id);
  const single = new Map();
  if (singles.length) {
    const { results: rows } = await db.prepare(`SELECT id, payload FROM pending_alerts WHERE id IN ${IN_JSON}`).bind(JSON.stringify(singles)).all();
    for (const r of rows) single.set(r.id, JSON.parse(r.payload));
  }
  // 여러 건이면 하나로 묶는다: 가격 알림만 / 대화방 소식만 / 둘 다
  const digest = (r) => {
    const chats = r.chats || 0;
    if (chats >= r.n) return { title: `💬 대화방 새 소식 ${r.n}건`, body: '앱에서 확인해 보세요.', url: '/#/chat', tag: 'chat-digest' };
    if (chats > 0) return { title: `🌙 밤사이 알림 ${r.n}건`, body: '가격 알림과 대화방 소식을 확인해 보세요.', url: '/#/', tag: 'digest' };
    return { title: `🌙 가격 알림 ${r.n}건`, body: '가격이 바뀐 상품을 확인해 보세요.', url: '/#/', tag: 'digest' };
  };
  const perUser = new Map(results.map((r) => [r.user_id, r.n === 1 && single.has(r.last_id) ? single.get(r.last_id) : digest(r)]));
  const res = await sendMany(env, perUser, { maxPush });
  const done = results.filter((r) => res.done.has(r.user_id));
  if (done.length) {
    const maxId = Math.max(...done.map((r) => r.last_id));
    await db.prepare(`DELETE FROM pending_alerts WHERE id <= ? AND user_id IN ${IN_JSON}`).bind(maxId, JSON.stringify(done.map((r) => r.user_id))).run();
  }
  return res.sent;
}

// 목록마다 다시 받아 오는 주기. 상품 가격 확인과 같은 한도를 나눠 쓰므로 하루 12번(시간당 0.5번)만 쓴다
export const FEEDS = [['goldbox', '오늘의 특가', 6 * HOUR], ...CATEGORIES.map(([id, label]) => [`best:${id}`, label, 24 * HOUR])];

export async function refreshFeed(env, api, key, { minRemaining = 1, now = Date.now() } = {}) {
  const items = key === 'goldbox' ? await api.goldbox({ minRemaining }) : await api.best(key.slice(5), { minRemaining });
  // 빈 목록으로는 덮어쓰지 않는다 (쿠팡이 막았을 때 특가 탭이 비지 않게) — 한 시간 뒤 다시 받아 온다
  if (!items.length) throw Object.assign(new ApiError(`쿠팡 API: 빈 목록 (${key})`), { emptyFeed: key });
  const write = env.DB.prepare('INSERT INTO feed_cache (key, data, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at')
    .bind(key, JSON.stringify(items), now);
  return { items, write };
}

/** skip: 최근에 빈 목록이 와서 잠시 건너뛸 목록 { key: 시각 } */
async function refreshStaleFeed(env, api, now, minRemaining, found = null, skip = null) {
  const { results } = await env.DB.prepare('SELECT key, fetched_at FROM feed_cache').all();
  const age = new Map(results.map((r) => [r.key, r.fetched_at]));
  for (const [key, , ttl] of FEEDS) {
    if (now - (age.get(key) || 0) < ttl || (skip && skip[key])) continue;
    const { items, write } = await refreshFeed(env, api, key, { minRemaining, now });
    return { key, changes: await applyResults(env, null, items, now, [write], found) };
  }
  return null;
}

export async function runChecks(rawEnv, { now = Date.now(), api = makeApi(rawEnv), fresh = false } = {}) {
  const env = { ...rawEnv, DB: countingDb(rawEnv.DB) };
  const db = env.DB;
  const summary = { at: now, mode: null, checked: 0, calls: 0, changes: 0, sent: 0, deferred: 0, queued: 0, errors: 0, stopped: null, queries: 0 };
  if (await ensureSchema(db)) { summary.stopped = 'schema-created'; return summary; } // 막 만든 DB 에는 확인할 것이 없다
  summary.mode = await syncMode(env);
  const maxPush = intEnv(env, 'MAX_PUSH_PER_RUN', 8, 1, 45);
  summary.sent += await flushPending(env, now, { maxPush });
  const interval = checkIntervalMin(env) * MIN;

  let last = null;
  try { last = JSON.parse((await getMeta(db, 'last_run')) || 'null'); } catch { /* 무시 */ }
  const hourly = !last || !last.hourlyAt || now - last.hourlyAt >= HOUR;
  // 수익 링크 다시 만들기·특가 목록 갱신은 각자 마지막으로 한 때부터 한 시간마다 (호출 여유가 없던 실행이면 다음 실행에 다시)
  const slotDue = (k) => !last || !last[k] || now - last[k] >= SLOT;
  // 빈 목록이 온 특가·베스트 목록은 한 시간 동안 다시 받지 않는다 (예전 목록은 그대로 둔다)
  const feedFails = {};
  if (last && last.feedFails) for (const [k, t] of Object.entries(last.feedFails)) if (now - t < SLOT) feedFails[k] = t;
  const feedFailed = (e) => { if (e && e.emptyFeed) feedFails[e.emptyFeed] = now; };
  const budgetStop = (e) => (e.reason === 'throttle' ? 'throttled' : 'budget');

  let allowance = 2; let minRemaining = 0;
  if (!api.mock) {
    const st = await api.budget.state(now);
    let probe;
    ({ allowance, minRemaining, probe } = cronAllowance(budgetPlan(st.limit), st, now));
    api.probe = probe;
    summary.level = st.limit; // 지금 쓰는 한 시간 수 (쿠팡이 실제로 받아 준 만큼)
    if (st.pausedUntil > now) { allowance = 0; summary.stopped = 'paused'; }
    else if (st.full) { allowance = 0; summary.stopped = 'throttled'; }
  }
  if (fresh) api = withRunCache(api);

  const changes = [];
  const found = new Set(); // 이번 실행에서 다른 검색어·특가 목록으로 이미 가격을 확인한 상품
  // 등록할 때 파트너스 링크 변환이 실패한 상품은 한 시간에 한 번 다시 만든다 (할 일이 없으면 API 호출 없음)
  if (slotDue('linkAt') && allowance > 0 && !api.mock) {
    try {
      const fixed = await repairPartnerLinks(env, api, minRemaining);
      if (fixed !== null) { summary.calls++; summary.linksFixed = fixed; }
      summary.linkAt = now;
    } catch (e) {
      if (e.budget) summary.stopped = budgetStop(e);
      else { summary.calls++; summary.linkAt = now; console.log('[link] 실패:', e.message); }
    }
  }
  // 오래된 특가·베스트 목록은 확인할 상품이 밀려 있어도 한 시간에 하나씩 갱신한다 (특가 탭이 며칠씩 그대로 있지 않게)
  if (slotDue('feedAt') && summary.calls < allowance && !summary.stopped) {
    try {
      const r = await refreshStaleFeed(env, api, now, minRemaining, found, feedFails);
      if (r) { summary.calls++; summary.feed = r.key; changes.push(...r.changes); }
      summary.feedAt = now;
    } catch (e) {
      if (e.budget) summary.stopped = budgetStop(e);
      else { summary.calls++; summary.feedAt = now; feedFailed(e); console.log('[feed] 실패:', e.message); }
    }
  }
  if (summary.calls < allowance && !summary.stopped) {
    const { results: due } = await db.prepare(DUE_SQL).bind(now, Math.max(allowance * 4, 8), quietWait(interval)).all();
    for (const target of due) {
      if (summary.calls >= allowance) break;
      if (db.used >= QUERY_STOP_TARGETS) { summary.stopped = 'query-budget'; break; }
      if (target.kind === 'product' && found.has(target.ref)) { summary.skipped = (summary.skipped || 0) + 1; continue; } // 앞의 검색 결과로 이미 확인
      try {
        const r = await checkTarget(env, api, target, now, { interval, minRemaining, fresh, found });
        summary.checked++;
        if (r.called) summary.calls++;
        changes.push(...r.changes);
      } catch (e) {
        summary.errors++;
        if (e.budget) { summary.stopped = budgetStop(e); break; }
        summary.calls++;
        const table = target.kind === 'keyword' ? 'keywords' : 'products';
        await db.prepare(`UPDATE ${table} SET next_check_at = ? WHERE id = ?`).bind(now + 15 * MIN, target.ref).run();
        console.log('[check] 실패:', target.kind, target.ref, e.message);
      }
    }
    // 남는 호출이 있으면 특가/베스트 목록을 하나 갱신
    if (!summary.stopped && summary.calls < allowance && db.used < QUERY_STOP_FEED) {
      try {
        const r = await refreshStaleFeed(env, api, now, minRemaining, null, feedFails);
        if (r) { summary.calls++; summary.feed = r.key; changes.push(...r.changes); }
      } catch (e) {
        if (e.budget) summary.stopped = budgetStop(e);
        else { summary.calls++; feedFailed(e); console.log('[feed] 실패:', e.message); }
      }
    }
  }

  summary.changes = changes.length;
  const n = await notifyChanges(env, changes, now, { maxPush });
  summary.sent += n.sent;
  summary.deferred = n.deferred;
  summary.queued = n.queued;

  // 한 시간에 한 번, 정리와 다른 실행에서: 평소 가격·30일 최저가 다시 계산, 오래된 받은 알림·대화 정리
  const statsDue = !hourly && (!last || !last.statsAt || now - last.statsAt >= HOUR);
  if (statsDue && db.used <= QUERY_STOP_STATS) {
    try {
      summary.stats = await refreshStats(env, now);
      await db.batch([
        db.prepare('DELETE FROM alerts WHERE created_at < ?').bind(now - ALERT_KEEP),
        db.prepare('DELETE FROM price_stats WHERE at < ?').bind(now - 30 * DAY), // 아무도 안 보게 된 상품의 통계
        db.prepare('DELETE FROM chat_messages WHERE created_at < ?').bind(now - CHAT_KEEP),
      ]);
      summary.statsAt = now;
    } catch (e) {
      console.log('[stats] 실패:', e.message);
    }
  }
  if (!summary.statsAt) summary.statsAt = last ? last.statsAt : undefined;
  for (const k of ['linkAt', 'feedAt']) if (!summary[k] && last && last[k]) summary[k] = last[k];
  if (Object.keys(feedFails).length) summary.feedFails = feedFails;

  // 한 시간에 한 번: 오래된 기록 정리, 추적 수 집계
  if (hourly) {
    await db.batch([
      db.prepare('DELETE FROM api_log WHERE t < ?').bind(now - 2 * 24 * HOUR),
      db.prepare('DELETE FROM search_cache WHERE fetched_at < ?').bind(now - 2 * 24 * HOUR),
      db.prepare('DELETE FROM limits WHERE reset_at < ?').bind(now),
      db.prepare('DELETE FROM pending_alerts WHERE created_at < ?').bind(now - 3 * 24 * HOUR),
    ]);
    const act = await db.prepare(`SELECT (SELECT COUNT(*) FROM products WHERE watchers > 0) + (SELECT COUNT(*) FROM keywords WHERE watchers > 0) AS n,
        (SELECT COUNT(*) FROM (SELECT DISTINCT w.kind, w.ref FROM watches w JOIN subscriptions s ON s.user_id = w.user_id
          WHERE w.notify_drop = 1 OR w.target_price IS NOT NULL)) AS alerted`).first();
    summary.active = act ? act.n : 0;
    summary.alerted = act ? Math.min(act.alerted, act.n) : 0; // 알림을 받을 사람이 있는 것 (먼저 확인한다)
    summary.hourlyAt = now;
  } else {
    summary.active = last.active || 0;
    summary.alerted = last.alerted || 0;
    summary.hourlyAt = last.hourlyAt;
  }
  summary.queries = db.used + 1;
  await setMeta(db, 'last_run', JSON.stringify(summary));
  return summary;
}

/** 딥링크로 수익 링크를 못 만든 상품에 시도 횟수를 더한다 */
export const bumpLinkTries = (db, ids) => db.prepare(`UPDATE products SET link_tries = link_tries + 1 WHERE id IN ${IN_JSON}`).bind(JSON.stringify(ids));

/**
 * 파트너스 링크가 없는 상품의 링크를 딥링크 API 로 다시 만든다. 할 일이 없으면 null.
 * 처음 시도하는 상품끼리는 한 번에 최대 20개, 한 번이라도 실패한 상품은 하나씩
 * (바꿀 수 없는 주소 하나 때문에 묶음 전체가 매시간 실패하지 않게). LINK_TRIES 번 실패하면 그만둔다
 * — 그 상품이 검색 결과에 나오면 검색 결과의 파트너스 링크가 대신 저장된다.
 */
async function repairPartnerLinks(env, api, minRemaining) {
  const db = env.DB;
  const { results } = await db.prepare(`SELECT id, source_url, link_tries FROM products WHERE partner_url IS NULL AND source_url IS NOT NULL AND watchers > 0 AND mock = 0
      AND link_tries < ${LINK_TRIES} ORDER BY link_tries, created_at LIMIT 20`).all();
  if (!results.length) return null;
  const batch = results[0].link_tries === 0 ? results.filter((r) => r.link_tries === 0) : results.slice(0, 1);
  let links;
  try {
    links = await api.deeplink(batch.map((r) => r.source_url), { minRemaining });
  } catch (e) {
    if (!e.budget) await bumpLinkTries(db, batch.map((r) => r.id)).run();
    throw e;
  }
  const pairs = []; const failed = [];
  batch.forEach((r, i) => {
    const hit = links.find((d) => d.originalUrl === r.source_url) || (links.length === batch.length ? links[i] : null);
    if (hit && hit.shortenUrl) pairs.push([r.id, hit.shortenUrl]); else failed.push(r.id);
  });
  const stmts = [];
  if (pairs.length) {
    stmts.push(db.prepare(`UPDATE products SET partner_url = (SELECT json_extract(value, '$[1]') FROM json_each(?1) WHERE json_extract(value, '$[0]') = products.id)
      WHERE partner_url IS NULL AND id IN (SELECT json_extract(value, '$[0]') FROM json_each(?1))`).bind(JSON.stringify(pairs)));
  }
  if (failed.length) stmts.push(bumpLinkTries(db, failed));
  if (stmts.length) await db.batch(stmts);
  return pairs.length;
}

/** 강제 확인 때도 같은 검색어는 한 번만 부르도록, 한 번의 실행 동안 결과를 기억한다 */
function withRunCache(api) {
  const seen = new Map();
  return new Proxy(api, {
    get(t, prop) {
      if (prop !== 'search') return Reflect.get(t, prop);
      return async (keyword, opts) => {
        const k = `${normalizeKeyword(keyword)}|${t.mock && opts && opts.hintProductId ? opts.hintProductId : ''}`;
        if (!seen.has(k)) seen.set(k, await t.search(keyword, opts));
        return seen.get(k);
      };
    },
  });
}
