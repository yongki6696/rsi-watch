// 쿠팡 파트너스 Open API 클라이언트.
// 인증: HMAC-SHA256 서명 (Access Key / Secret Key). 키는 Cloudflare 비밀 변수에만 둔다.
import { enc, toInt, intEnv, hash32 } from './util.js';
import { getMeta, setMeta } from './db.js';

export const API_PATH = '/v2/providers/affiliate_open_api/apis/openapi/v1';
const DEFAULT_BASE = 'https://api-gateway.coupang.com';

// 카테고리별 베스트 상품 (파트너스 API 카테고리 번호)
export const CATEGORIES = [
  ['1012', '식품'],
  ['1014', '생활용품'],
  ['1016', '가전디지털'],
  ['1010', '뷰티'],
  ['1013', '주방용품'],
  ['1024', '헬스/건강식품'],
  ['1011', '출산/유아동'],
  ['1029', '반려동물용품'],
];

export class BudgetError extends Error {
  /**
   * @param {{resetAt?:number|null, paused?:boolean, reason?:string, limit?:number|null}} [o]
   * resetAt: 다시 부를 수 있게 되는 시각. reason: hour(이번 시간 수를 다 씀) | minute(1분 한도) | throttle(쿠팡이 빈 결과를 줌) | paused(경고 등으로 멈춤)
   */
  constructor(message = '지금은 가격 조회가 몰려 있어요. 잠시 후 다시 시도해 주세요.', { resetAt = null, paused = false, reason = paused ? 'paused' : 'hour', limit = null } = {}) {
    super(message); this.name = 'BudgetError'; this.budget = true; this.resetAt = resetAt; this.paused = paused; this.reason = reason; this.limit = limit;
  }
}
export class ApiError extends Error {
  constructor(message, status = 0) { super(message); this.name = 'ApiError'; this.status = status; }
}

export function partnersConfigured(env) {
  return Boolean(env.COUPANG_ACCESS_KEY && env.COUPANG_SECRET_KEY) && env.MOCK_COUPANG !== '1';
}

/** yyMMdd'T'HHmmss'Z' (GMT) */
export function signedDate(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getUTCFullYear() % 100)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

export async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** 서명 문자열 = 서명시각 + 메서드 + 경로 + 쿼리(물음표 없이) */
export async function authorization({ accessKey, secretKey, method, path, query = '', date = signedDate() }) {
  const signature = await hmacHex(secretKey, `${date}${method}${path}${query}`);
  return `CEA algorithm=HmacSHA256, access-key=${accessKey}, signed-date=${date}, signature=${signature}`;
}

export function buildQuery(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
    .join('&');
}

/** 같은 상품 번호라도 옵션(용량·수량)마다 가격이 다르므로, 옵션까지 포함한 키로 구분한다 */
export const itemKey = (i) => (i.vendorItemId ? `${i.productId}:${i.vendorItemId}` : String(i.productId));
const digitsOrNull = (v) => (v !== undefined && v !== null && /^\d{1,20}$/.test(String(v)) ? String(v) : null);

function normalizeItem(x) {
  if (!x) return null;
  const productId = x.productId !== undefined && x.productId !== null ? String(x.productId) : null;
  const price = toInt(x.productPrice);
  if (!productId || !price) return null;
  // 파트너스 링크 안에 옵션 번호(itemId, vendorItemId)가 들어 있다
  let itemId = digitsOrNull(x.itemId);
  let vendorItemId = digitsOrNull(x.vendorItemId);
  if (x.productUrl && (!itemId || !vendorItemId)) {
    try {
      const u = new URL(x.productUrl);
      itemId = itemId || digitsOrNull(u.searchParams.get('itemId'));
      vendorItemId = vendorItemId || digitsOrNull(u.searchParams.get('vendorItemId'));
    } catch { /* 링크 형식이 다르면 상품 번호만 쓴다 */ }
  }
  return {
    productId,
    itemId,
    vendorItemId,
    name: String(x.productName || '').slice(0, 200),
    price,
    image: x.productImage || null,
    url: x.productUrl || null,
    isRocket: Boolean(x.isRocket),
    isFreeShipping: Boolean(x.isFreeShipping),
    category: x.categoryName || null,
    rank: toInt(x.rank),
  };
}

const listOf = (data) => (Array.isArray(data) ? data : (data && (data.productData || data.products)) || []);

export const HOUR_MS = 3600 * 1000;
/** 이번 시간(정각부터)이 시작된 시각. 한국 시간은 UTC+9 라 정각이 같다 */
export const hourStart = (ms) => Math.floor(ms / HOUR_MS) * HOUR_MS;

const MINUTE_MS = 60 * 1000;

// 쿠팡 파트너스가 알려 준 공식 호출 한도 (2026-12 문의 답변): 검색 API 1분에 50번, 모든 API 합쳐 1분에 100번
// (리포트 API 1시간 500번, 파트너스 웹 링크 만들기 1분 50번 — 이 앱은 쓰지 않는다).
// 넘으면 경고가 오고 24시간 뒤에야 다시 쓸 수 있으며, 경고가 3번 쌓이면 이용이 제한된다.
// 그래서 공식 한도의 80%에서 멈춘다 (지난 60초 동안 부른 수로 센다)
export const SEARCH_PER_MIN = 40;
export const CALLS_PER_MIN = 80;
const WARNING_PAUSE = 24 * HOUR_MS;

// 한 시간에 부르는 수. 공식 한도와 별개로, 2026-12-20~21 기록에서는 정각부터 한 시간에 12번쯤 넘게 부르면
// 오류 없이 빈 결과(0개)가 왔다 (다음 정각까지. 쿠팡은 한도에 닿으면 오류 메시지를 준다고 답했다).
// 그래서 실제로 되는 만큼만 쓰고, 조금씩 늘려 본다:
//  - 처음에는 그때 실제로 된 12번(API_HOURLY_START)부터
//  - 매시 55분 실행 때 3번까지 더 불러 보고, 결과가 오면 그만큼 올린다 (API_HOURLY_LIMIT 까지)
//  - 검색이 0개로 오면 '생수'로 한 번 더 찾아 보고, 그것도 0개면 쿠팡이 막은 것으로 보고 다음 정각까지 멈춘다.
//    그때까지 된 수를 기억해 24시간 동안은 그만큼만 쓰고, 그 뒤에 다시 늘려 본다
export const DEFAULT_HOURLY_LIMIT = 100;
export const START_LEVEL = 12;
const PROBE_STEP = 3;
const LEVEL_HOLD = 24 * HOUR_MS;
const MIN_LEVEL = 5; // 정각 직후에 막혔다면 쿠팡 쪽 장애일 수 있어 이보다 낮추지는 않는다
export const CANARY = '생수'; // 언제 찾아도 결과가 있는 검색어
// 쿠팡의 호출 한도 경고로 보이는 응답 (이때는 24시간 멈춘다)
const LIMIT_WARNING = /too many|rate.?limit|exceed|한도|호출.{0,20}(초과|제한)|(초과|제한).{0,20}호출/i;

/** 이번 시간(정각~정각)에 부른 횟수, 지난 1분 동안 부른 횟수, 지금 쓸 수 있는 한 시간 수로 한도를 지킨다 */
export class Budget {
  constructor(env) {
    this.db = env.DB;
    this.max = intEnv(env, 'API_HOURLY_LIMIT', DEFAULT_HOURLY_LIMIT, 1, 3000);
    this.start = Math.min(this.max, intEnv(env, 'API_HOURLY_START', START_LEVEL, 1, 3000));
  }
  /** 설정한 한 시간 최대 수 */
  get limit() { return this.max; }
  /**
   * 쿼리 한 번으로: 멈춤, 이번 시간 사용량, 지금 쓸 수 있는 한 시간 수(limit), 1분 사용량.
   * remaining: 평소 남은 수. probeRemaining: 55분 실행이 더 불러 볼 수 있는 수. resetAt: 다음 정각
   */
  async state(now = Date.now()) {
    const start = hourStart(now);
    const row = (await this.db.prepare(`SELECT (SELECT value FROM meta WHERE key = 'api_paused_until') AS paused,
        (SELECT value FROM meta WHERE key = 'api_level') AS level,
        (SELECT COUNT(*) FROM api_log WHERE t >= ?1) AS used,
        (SELECT COUNT(*) FROM api_log WHERE t > ?2) AS min_all,
        (SELECT COUNT(*) FROM api_log WHERE t > ?2 AND kind = 'search') AS min_search,
        (SELECT MIN(t) FROM api_log WHERE t > ?2) AS min_first`).bind(start, now - MINUTE_MS).first()) || {};
    let lv = null;
    try { lv = JSON.parse(row.level || 'null'); } catch { /* 무시 */ }
    const used = row.used || 0;
    const limit = Math.min(this.max, (lv && lv.level) || this.start);
    const held = Boolean(lv && lv.throttledAt && now - lv.throttledAt < LEVEL_HOLD); // 최근에 막혔으면 더 불러 보지 않는다
    const full = Boolean(lv && lv.fullHour === start); // 이번 시간에 쿠팡이 빈 결과를 주기 시작했다
    const probeLimit = held ? limit : Math.min(this.max, limit + PROBE_STEP);
    return {
      pausedUntil: Number(row.paused) || 0, used, limit, max: this.max, probeLimit, full, held, stored: lv,
      remaining: full ? 0 : Math.max(0, limit - used),
      probeRemaining: full ? 0 : Math.max(0, probeLimit - used),
      minuteAll: row.min_all || 0, minuteSearch: row.min_search || 0, minuteResetAt: (row.min_first || now) + MINUTE_MS,
      resetAt: start + HOUR_MS,
    };
  }
  async used(now = Date.now()) { return (await this.state(now)).used; }
  async remaining(now = Date.now()) { return (await this.state(now)).remaining; }
  async pausedUntil() { return (await this.state()).pausedUntil; }
  async pause(ms, reason) {
    await setMeta(this.db, 'api_paused_until', Date.now() + ms);
    await setMeta(this.db, 'last_api_error', JSON.stringify({ t: Date.now(), message: String(reason).slice(0, 300) }));
  }
  async record(kind, ok) {
    await this.db.prepare('INSERT INTO api_log (t, kind, ok) VALUES (?, ?, ?)').bind(Date.now(), kind, ok ? 1 : 0).run();
  }
  /** 이번 시간에 쓸 수 있는 수보다 많이 불렀는데 결과가 왔다 → 쿠팡이 그만큼은 받아 준다 */
  async raise(st, worked) {
    if (worked <= st.limit) return;
    const lv = st.stored || {};
    await setMeta(this.db, 'api_level', JSON.stringify({ ...lv, level: Math.min(this.max, worked), raisedAt: Date.now() }));
  }
  /** 쿠팡이 빈 결과를 주기 시작했다: 그 전까지 된 수(worked)를 기억하고, 이번 시간은 더 부르지 않는다 */
  async throttled(st, worked, now = Date.now()) {
    const lv = st.stored || {};
    const level = worked >= MIN_LEVEL ? worked : st.limit;
    await setMeta(this.db, 'api_level', JSON.stringify({ ...lv, level, throttledAt: now, fullHour: hourStart(now), worked }));
  }
}

export class PartnersApi {
  constructor(env) {
    this.env = env;
    this.base = (env.COUPANG_API_BASE || DEFAULT_BASE).replace(/\/$/, '');
    this.subId = env.COUPANG_SUB_ID || null;
    this.budget = new Budget(env);
    this.mock = false;
  }

  /**
   * @param {object} o
   * @param {number} [o.minRemaining=1] 남은 호출 수가 이보다 적으면 부르지 않는다 (정기 확인은 사용자 몫을 남겨 둔다)
   */
  async call(method, sub, { query = {}, body, kind = 'other', minRemaining = 1, canary = false } = {}) {
    const now = Date.now();
    const st = await this.budget.state(now);
    if (st.pausedUntil > now) throw new BudgetError('쿠팡 API 사용을 잠시 멈춘 상태예요. 조금 뒤 자동으로 다시 시도해요.', { resetAt: st.pausedUntil, paused: true });
    // 쿠팡 공식 한도(1분)의 80%를 넘기지 않는다 — 넘으면 경고가 쌓여 이용이 제한될 수 있다
    if (st.minuteAll >= CALLS_PER_MIN || (kind === 'search' && st.minuteSearch >= SEARCH_PER_MIN)) {
      throw new BudgetError(undefined, { resetAt: st.minuteResetAt, reason: 'minute', limit: st.limit });
    }
    if (!canary) { // 빈 결과가 쿠팡이 막은 것인지 확인하는 검색 한 번은 이번 시간 수와 상관없이 부른다
      if (st.full) throw new BudgetError(undefined, { resetAt: st.resetAt, reason: 'throttle', limit: st.limit });
      if ((this.probe ? st.probeRemaining : st.remaining) < minRemaining) throw new BudgetError(undefined, { resetAt: st.resetAt, reason: 'hour', limit: st.limit });
    }
    this.lastState = st; // 이 호출 전의 사용량 (빈 결과가 오면 몇 번째였는지 본다)
    const path = `${API_PATH}${sub}`;
    const qs = buildQuery(query);
    const headers = {
      Authorization: await authorization({ accessKey: this.env.COUPANG_ACCESS_KEY, secretKey: this.env.COUPANG_SECRET_KEY, method, path, query: qs }),
      'Content-Type': 'application/json;charset=UTF-8',
    };
    await this.budget.record(kind, true); // 시도 자체를 센다 (실패해도 한도에 포함)
    let res;
    let data = null;
    try {
      res = await fetch(`${this.base}${path}${qs ? `?${qs}` : ''}`, {
        method, headers, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(12000),
      });
      data = await res.json().catch(() => null);
    } catch (e) {
      throw new ApiError(`쿠팡 API에 연결하지 못했어요 (${e.message})`);
    }
    const rCode = data && data.rCode !== undefined ? String(data.rCode) : null;
    const msg = (data && (data.rMessage || data.message)) || '';
    this.last = { status: res.status, rCode, msg: String(msg).slice(0, 120), body: data }; // 빈 결과가 오면 원인을 남기려고
    if (!res.ok || (rCode !== null && rCode !== '0')) {
      const text = `${res.status} ${rCode || ''} ${msg}`.trim();
      // 쿠팡: 한도를 넘으면 경고가 오고 24시간 뒤에 다시 쓸 수 있다 (그사이 부르지 않는다. 메시지에 시간당 가능 횟수가 온다)
      if (res.status === 429 || LIMIT_WARNING.test(msg)) {
        await this.budget.pause(WARNING_PAUSE, `호출 한도 경고: ${text}`);
        await this.warnOperator(text);
      }
      else if (res.status === 401 || res.status === 403 || /signature|auth|access.?key|권한|인증/i.test(msg)) await this.budget.pause(30 * 60 * 1000, `인증 실패(키 확인 필요): ${text}`);
      else await setMeta(this.env.DB, 'last_api_error', JSON.stringify({ t: now, message: text.slice(0, 300) }));
      throw new ApiError(`쿠팡 API 오류: ${text}`, res.status);
    }
    if (data === null) {
      // 오류 표시 없이 읽을 수 없는 응답(빈 본문 등)이 왔다 — "결과 0개"로 보지 않는다 (추적 상품을 '못 찾음'으로 세지 않고 조금 뒤 다시 확인)
      await setMeta(this.env.DB, 'last_api_error', JSON.stringify({ t: now, message: `${res.status} 읽을 수 없는 응답 (${kind})` }));
      throw new ApiError(`쿠팡 API 오류: ${res.status} 읽을 수 없는 응답`, res.status);
    }
    return data.data;
  }

  /** 경고가 3번 쌓이면 쿠팡 이용이 제한되므로 운영자에게 바로 알린다 (실패해도 조회는 이미 멈춰 있다) */
  async warnOperator(text) {
    try {
      const { alertAdmins } = await import('./chat.js'); // chat.js → checker.js → coupang.js 순환을 피해 쓸 때 불러온다
      await alertAdmins(this.env, {
        title: '⚠️ 쿠팡 API 호출 한도 경고', tag: 'api-warning', url: '/#/settings',
        body: `쿠팡이 호출 한도 경고를 보냈어요. 24시간 동안 쿠팡 조회를 멈춰요. (${text})`.slice(0, 150),
      });
    } catch (e) {
      console.log('[api] 운영자 알림 실패:', e.message);
    }
  }

  async search(keyword, { limit = 10, minRemaining = 1 } = {}) {
    const data = await this.call('GET', '/products/search', { query: { keyword, limit, subId: this.subId }, kind: 'search', minRemaining });
    const st = this.lastState;
    const items = listOf(data).map(normalizeItem).filter(Boolean);
    if (items.length) {
      await this.budget.raise(st, st.used + 1); // 더 불러 본 것(55분)에도 결과가 왔다
      return items;
    }
    await this.noteEmpty('search', keyword);
    // 0개: 정말 결과가 없는 검색어인지, 쿠팡이 이번 시간 검색을 막은 것인지 '생수' 검색으로 확인한다
    const blocked = String(keyword).trim() === CANARY ? true : !(await this.canaryHasResults(st));
    if (blocked) {
      await this.budget.throttled(st, st.used);
      throw new BudgetError(undefined, { resetAt: hourStart(Date.now()) + HOUR_MS, reason: 'throttle', limit: st.limit });
    }
    return items;
  }

  /** '생수'를 찾아 결과가 오는지 (오류는 그대로 던진다 — 그때는 빈 결과로 보지 않는다) */
  async canaryHasResults(st) {
    const data = await this.call('GET', '/products/search', { query: { keyword: CANARY, limit: 10, subId: this.subId }, kind: 'search', canary: true });
    const ok = listOf(data).length > 0;
    if (ok) await this.budget.raise(st, st.used + 2); // 앞의 0개 검색과 이 검색까지 받아 줬다
    return ok;
  }

  /** 쿠팡이 오류 없이 빈 결과를 줬을 때 받은 응답을 남겨 둔다 (운영자가 원인을 볼 수 있게, meta.last_empty_api) */
  async noteEmpty(kind, what) {
    const l = this.last || {};
    let raw = '';
    try { raw = JSON.stringify(l.body === undefined ? null : l.body).slice(0, 400); } catch { /* 무시 */ }
    try {
      await setMeta(this.env.DB, 'last_empty_api', JSON.stringify({ t: Date.now(), kind, what: String(what || '').slice(0, 60), status: l.status || null, rCode: l.rCode || null, msg: l.msg || '', raw }));
    } catch { /* 기록 실패는 무시 */ }
  }

  async goldbox({ minRemaining = 1 } = {}) {
    const data = await this.call('GET', '/products/goldbox', { query: { subId: this.subId }, kind: 'goldbox', minRemaining });
    return listOf(data).map(normalizeItem).filter(Boolean);
  }

  async best(categoryId, { limit = 20, minRemaining = 1 } = {}) {
    const data = await this.call('GET', `/products/bestcategories/${encodeURIComponent(categoryId)}`, { query: { limit, subId: this.subId }, kind: 'best', minRemaining });
    return listOf(data).map(normalizeItem).filter(Boolean);
  }

  /** 일반 쿠팡 링크 → 수익이 나는 파트너스 링크 */
  async deeplink(urls, { minRemaining = 1 } = {}) {
    const list = urls.slice(0, 20);
    const data = await this.call('POST', '/deeplink', { body: { coupangUrls: list, subId: this.subId || undefined }, kind: 'deeplink', minRemaining });
    const links = listOf(data).map((x) => ({ originalUrl: x.originalUrl, shortenUrl: x.shortenUrl, landingUrl: x.landingUrl }));
    const made = links.filter((x) => x.shortenUrl).length;
    if (made < list.length) await this.noteEmpty('deeplink', `${made}/${list.length}`);
    return links;
  }
}

// ---------------- 데모(키가 없을 때) ----------------
const VARIANTS = ['베스트', '대용량', '실속형', '프리미엄', '1+1 기획', '무료배송', '로켓 특가', '세트', '리필', '미니'];
const GOLDBOX = ['무선 이어폰', '전동 칫솔', '에어프라이어', '캠핑 의자', '텀블러 600ml', '물티슈 100매 x 10팩', '고구마 3kg', '노트북 거치대', '수건 10장', '세탁세제 3L', '단백질 쉐이크', '보조배터리 20000mAh'];

function mockPrice(productId, base, t) {
  // 3시간마다 바뀌는 계단식 가격 + 가끔 특가
  const bucket = Math.floor(t / (3 * 3600 * 1000));
  const r = hash32(`${productId}:${bucket}`) / 0xffffffff;
  const wave = (r - 0.5) * 0.18 + (r > 0.93 ? -0.18 : 0);
  return Math.max(100, Math.round((base * (1 + wave)) / 10) * 10);
}

function mockItem(seed, name, t, idOverride = null) {
  const productId = idOverride || String(9000000000 + (hash32(seed) % 899999999));
  const base = 3000 + (hash32(`b:${seed}`) % 120) * 900;
  return {
    productId,
    name: `[데모] ${name}`,
    price: mockPrice(productId, base, t),
    image: null,
    url: idOverride ? `https://www.coupang.com/vp/products/${idOverride}` : `https://www.coupang.com/np/search?q=${encodeURIComponent(name)}`,
    isRocket: hash32(`r:${seed}`) % 3 !== 0,
    isFreeShipping: true,
    category: null,
    rank: null,
  };
}

export class MockPartners {
  constructor() { this.mock = true; this.budget = null; }
  async search(keyword, { hintProductId = null, hintVendorItemId = null } = {}) {
    const t = Date.now();
    const label = String(keyword).trim() || '상품';
    return VARIANTS.map((v, i) => ({
      ...mockItem(`${label}:${i}`, `${label} ${v}`, t, i === 0 ? hintProductId : null),
      ...(i === 0 && hintProductId && hintVendorItemId ? { vendorItemId: hintVendorItemId } : {}),
      rank: i + 1,
    }));
  }
  async goldbox() { const t = Date.now(); return GOLDBOX.map((n, i) => ({ ...mockItem(`gold:${n}`, n, t), rank: i + 1 })); }
  async best(categoryId) {
    const t = Date.now();
    const cat = (CATEGORIES.find(([id]) => id === String(categoryId)) || [null, '상품'])[1];
    return VARIANTS.map((v, i) => ({ ...mockItem(`best:${categoryId}:${i}`, `${cat} ${v}`, t), rank: i + 1 }));
  }
  async deeplink(urls) { return urls.map((u) => ({ originalUrl: u, shortenUrl: u, landingUrl: u })); }
}

export function makeApi(env) {
  return partnersConfigured(env) ? new PartnersApi(env) : new MockPartners();
}
