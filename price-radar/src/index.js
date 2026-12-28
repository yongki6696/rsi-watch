// 쿠팡 가격추적 — Cloudflare Worker
//  - /api/* : 앱 API
//  - 그 밖의 주소 : public/ 폴더의 화면 파일
//  - 10분마다 : 가격 확인 (checker.js)
import { ensureSchema, getMeta, setMeta, hitLimit, refreshWatchers, history, countingDb, countVisit, countFirstVisit, visitorStats } from './db.js';
import { makeApi, partnersConfigured, Budget, ApiError, itemKey } from './coupang.js';
import { parseInput, parseProductUrl, isShortLink, idsFromLinkPage, normalizeKeyword, keywordFromName, cleanName } from './parse.js';
import { runChecks, searchCached, applyResults, refreshFeed, FEEDS, budgetPlan, testPush, ALERT_RULES, localSearch, bumpLinkTries, checkIntervalMin, checkCycles, quietWait, feedsPerHour } from './checker.js';
import { verdict, roundUsual } from '../public/verdict.js';
import { retryAt } from '../public/time-words.js';
import { vapidKeys, validEndpoint } from './push.js';
import { chatRoute, rememberDeleted } from './chat.js';
import { json, HttpError, randomToken, sha256Hex, intEnv, toInt, kstDayStart } from './util.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DISCLOSURE = '이 서비스는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.';
const DROPS_FEED = ['drops', '많이 내린 상품']; // 쿠팡 API 를 부르지 않고, 이 앱에서 추적 중인 상품의 가격 기록으로 만든다
const DROPS_TTL = 10 * MIN;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    // 요청마다 D1 쿼리 수를 센다 (무료 플랜: 요청당 50개)
    env = { ...env, DB: countingDb(env.DB) };
    try {
      await ensureSchema(env.DB);
      await rememberOrigin(env, url);
      return await route(request, env, url, ctx);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.message, ...e.extra }, e.status);
      if (e && e.budget) return json({ error: budgetMessage(e, Date.now()), budget: true, resetAt: e.resetAt || null }, 429);
      console.log('[api] 오류', (e && e.stack) || e);
      return json({ error: '서버 오류가 났어요. 잠시 후 다시 시도해 주세요.' }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(runChecks(env).then((s) => console.log('[cron]', JSON.stringify(s))));
  },
};

// 푸시 서명(VAPID)의 연락처로 쓸 서비스 주소를 기억해 둔다
let originSeen = null;
async function rememberOrigin(env, url) {
  const origin = url.origin;
  if (origin === originSeen) return;
  const ok = url.protocol === 'https:' || /^(localhost|127\.0\.0\.1)$/.test(url.hostname);
  if (ok && (await getMeta(env.DB, 'origin')) !== origin) await setMeta(env.DB, 'origin', origin);
  originSeen = origin;
}

async function readJson(request) {
  if (!/application\/json/i.test(request.headers.get('Content-Type') || '')) throw new HttpError(415, 'JSON 요청만 받아요.');
  const text = await request.text();
  if (text.length > 16 * 1024) throw new HttpError(413, '요청이 너무 커요.');
  try { return text ? JSON.parse(text) : {}; } catch { throw new HttpError(400, 'JSON 형식이 올바르지 않아요.'); }
}

async function auth(request, env) {
  const m = (request.headers.get('Authorization') || '').match(/^Bearer\s+([\w-]{20,100})$/);
  if (!m) throw new HttpError(401, '기기 정보가 없어요.', { relogin: true });
  const user = await env.DB.prepare('SELECT id, night_ok, last_seen_at, alerts_seen_at, alert_rule FROM users WHERE token_hash = ?').bind(await sha256Hex(m[1])).first();
  if (!user) throw new HttpError(401, '등록되지 않은 기기예요.', { relogin: true });
  // 마지막으로 온 시각은 1시간마다, 그리고 날짜가 바뀐 뒤 처음 왔을 때 고친다 (그때 오늘 방문자 +1)
  const now = Date.now();
  if (!user.last_seen_at || user.last_seen_at < kstDayStart(now) || now - user.last_seen_at > HOUR) {
    await env.DB.batch([
      countFirstVisit(env.DB, user.id, now),
      env.DB.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').bind(now, user.id),
    ]);
  }
  return user;
}

function adminAuth(request, env) {
  const given = request.headers.get('X-Admin-Token') || '';
  const want = env.ADMIN_TOKEN || '';
  if (!want || want.length < 16) throw new HttpError(403, '관리자 토큰(ADMIN_TOKEN)이 설정되지 않았어요.');
  let diff = given.length ^ want.length;
  for (let i = 0; i < Math.max(given.length, want.length); i++) diff |= (given.charCodeAt(i) || 0) ^ (want.charCodeAt(i) || 0);
  if (diff !== 0) throw new HttpError(403, '관리자 토큰이 맞지 않아요.');
}

const clientIp = (request) => request.headers.get('CF-Connecting-IP') || 'local';

// ---------------- 응답 모양 ----------------
const WATCH_SQL = `SELECT w.id, w.kind, w.ref, w.target_price, w.notify_drop, w.alert_rule, w.created_at,
    s.avg90 AS s_avg, s.low30 AS s_low30, s.high30 AS s_high30, s.since AS s_since, s.at AS s_at,
    p.name AS p_name, p.image AS p_image, p.partner_url AS p_url, p.source_url AS p_src, p.price AS p_price, p.is_rocket AS p_rocket,
    p.prev_price AS p_prev, p.min_price AS p_min, p.max_price AS p_max,
    p.status AS p_status, p.last_found_at AS p_found, p.last_checked_at AS p_checked, p.changed_at AS p_changed,
    k.label AS k_label, k.price AS k_price, k.results AS k_results, k.best_product_id AS k_best, k.last_checked_at AS k_checked, k.changed_at AS k_changed,
    k.prev_price AS k_prev, k.min_price AS k_min, k.max_price AS k_max
  FROM watches w
  LEFT JOIN products p ON w.kind = 'product' AND p.id = w.ref
  LEFT JOIN keywords k ON w.kind = 'keyword' AND k.id = w.ref
  LEFT JOIN price_stats s ON s.kind = w.kind AND s.ref = w.ref`;

const shapeStats = (r) => (r.s_at ? { avg: r.s_avg, low30: r.s_low30, high30: r.s_high30, since: r.s_since, at: r.s_at } : null);

function shapeWatch(r) {
  const base = {
    id: r.id, kind: r.kind, ref: r.ref, targetPrice: r.target_price, notifyDrop: Boolean(r.notify_drop),
    alertRule: r.notify_drop ? r.alert_rule || 'any' : 'off', priceStats: shapeStats(r), createdAt: r.created_at,
  };
  if (r.kind === 'keyword') {
    let results = [];
    try { results = r.k_results ? JSON.parse(r.k_results) : []; } catch { /* 무시 */ }
    const best = results.find((x) => x.productId === r.k_best) || null;
    return {
      ...base, name: r.k_label, price: r.k_price, prevPrice: r.k_prev, minPrice: r.k_min, maxPrice: r.k_max,
      image: best ? best.image : null, url: best ? best.url : null,
      bestName: best ? best.name : null, status: r.k_price ? 'ok' : 'pending', lastFoundAt: r.k_checked, lastCheckedAt: r.k_checked, changedAt: r.k_changed, results,
    };
  }
  return {
    ...base, name: r.p_name, price: r.p_price, prevPrice: r.p_prev, minPrice: r.p_min, maxPrice: r.p_max,
    // 일반 쿠팡 링크로는 수익이 나지 않으므로, 파트너스 링크가 없으면 링크를 주지 않는다 (정기 확인 때 다시 만든다)
    image: r.p_image, url: r.p_url || null, partner: Boolean(r.p_url), isRocket: Boolean(r.p_rocket),
    status: r.p_status, lastFoundAt: r.p_found, lastCheckedAt: r.p_checked, changedAt: r.p_changed,
  };
}

async function statusInfo(env) {
  // 지금 쓰는 한 시간 수: 쿠팡이 실제로 결과를 준 만큼 (공식 한도 안에서 조금씩 늘려 간다)
  const st = await new Budget(env).state(Date.now());
  let last = null;
  try { last = JSON.parse((await getMeta(env.DB, 'last_run')) || 'null'); } catch { /* 무시 */ }
  const plan = budgetPlan(st.limit);
  const active = last && last.active ? last.active : 0;
  const alerted = Math.min(active, last && last.alerted ? last.alerted : 0);
  const interval = checkIntervalMin(env);
  // 알림을 받을 사람이 있는 상품을 먼저 확인하고, 나머지는 남는 횟수로 (특가 목록 갱신 몫은 뺀다)
  const c = checkCycles(alerted, active - alerted, plan.expectedPerHour - feedsPerHour(), interval / 60, quietWait(interval * MIN) / HOUR);
  return {
    mode: partnersConfigured(env) ? 'live' : 'mock',
    lastRunAt: last ? last.at : null,
    pausedUntil: st.pausedUntil,
    cycleMin: Math.ceil(c.alert * 60), // 알림을 켠 상품 하나를 다시 확인하기까지 걸리는 대략의 시간(분)
    quietCycleMin: Math.ceil(c.quiet * 60), // 알림을 받는 사람이 없는 상품
    intervalMin: interval,
  };
}

function itemCard(x) {
  return { productId: x.productId, vendorItemId: x.vendorItemId || null, name: x.name, price: x.price, image: x.image, url: x.url, isRocket: x.isRocket };
}
/** 최근에 확인해 둔 상품(쿠팡 검색 대신) — 그 가격을 확인한 시각을 함께 준다 */
const seenCard = (x) => ({ ...itemCard(x), seenAt: x.seenAt || null });

/** 언제 다시 하면 되는지: "오후 10시(12분 뒤) 이후에" (모르면 "잠시 후") */
const retryWhen = (resetAt, now) => (resetAt && resetAt > now ? `${retryAt(resetAt, now)} 이후에` : '잠시 후');

/**
 * 쿠팡 검색이 한도에 막혔을 때의 안내 (BudgetError): 1시간 몫을 다 썼을 때(다음 정각), 쿠팡이 빈 결과를 줄 때(다음 정각),
 * 1분 한도(1분쯤 뒤), 쿠팡의 한도 경고로 멈췄을 때(24시간 뒤) 모두 몇 시 이후에 다시 하면 되는지 알려 준다
 */
function budgetMessage(e, now) {
  return `쿠팡 검색 한도에 막혀서 지금은 찾을 수 없어요. ${retryWhen(e.resetAt, now)} 다시 시도해 주세요.`;
}

const productLink = (productId, itemId, vendorItemId) => {
  const q = [itemId ? `itemId=${itemId}` : null, vendorItemId ? `vendorItemId=${vendorItemId}` : null].filter(Boolean).join('&');
  return `https://www.coupang.com/vp/products/${productId}${q ? `?${q}` : ''}`;
};

/**
 * 공유 단축 링크 → 상품·옵션 번호. 쿠팡이 가끔 늦거나 다르게 답하므로 한 번 더 시도하고,
 * 끝내 못 읽으면 왜 못 읽었는지 diag 에 남긴다 (상태 코드, 넘어간 주소, 페이지 앞부분).
 */
async function resolveShortLink(shortUrl, diag = {}) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    diag.attempts = attempt;
    try {
      const p = await followShortLink(shortUrl, diag);
      if (p) return p;
    } catch (e) {
      diag.error = String((e && e.message) || e).slice(0, 120);
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 400));
  }
  return null;
}

async function followShortLink(shortUrl, diag) {
  let current = shortUrl;
  for (let hop = 0; hop < 4; hop++) {
    let host;
    try { host = new URL(current).hostname; } catch { return null; }
    if (!isShortLink(current) && !/(^|\.)coupang\.com$/i.test(host)) return null;
    const res = await fetch(current, {
      redirect: 'manual',
      headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' },
      signal: AbortSignal.timeout(5000),
    });
    const type = res.headers.get('content-type') || '';
    const loc = res.headers.get('location');
    Object.assign(diag, { hop, status: res.status, type: type.slice(0, 60), location: loc ? loc.slice(0, 200) : null, snippet: null });
    if (!loc) {
      // 요즘 공유 링크는 302 대신 앱/웹으로 보내는 페이지를 준다 → 그 안의 상품 번호를 읽는다
      if (!res.ok || !/text\/html/i.test(type)) return null;
      const html = await res.text();
      const ids = idsFromLinkPage(html);
      if (!ids) diag.snippet = html.replace(/\s+/g, ' ').slice(0, 300);
      return ids;
    }
    // 넘어가는 주소가 앱 주소(coupang://…)나 파트너스 링크여도 그 안의 번호를 읽는다
    const p = parseProductUrl(new URL(loc, current).href) || idsFromLinkPage(loc);
    if (p) return p;
    current = new URL(loc, current).href;
  }
  return null;
}

// ---------------- 라우터 ----------------
async function route(request, env, url, ctx) {
  const db = env.DB;
  const { pathname } = url;
  const m = request.method;
  const now = Date.now();

  // 문의·대화방 (src/chat.js)
  if (pathname.startsWith('/api/chat') || pathname === '/api/admin/chat') {
    const res = await chatRoute({ request, env, url, ctx, auth, adminAuth, readJson });
    if (res) return res;
  }

  if (m === 'GET' && pathname === '/api/config') {
    const keys = await vapidKeys(env);
    return json({
      appName: env.APP_NAME || '쿠팡 가격추적',
      mode: partnersConfigured(env) ? 'live' : 'mock',
      push: Boolean(keys),
      pushKeys: keys ? keys.source : null,
      vapidPublicKey: keys ? keys.publicKey : null,
      disclosure: DISCLOSURE,
      maxWatches: intEnv(env, 'MAX_WATCHES_PER_USER', 30, 1, 500),
      feeds: [DROPS_FEED, ...FEEDS].map(([key, label]) => ({ key, label })),
    });
  }

  if (m === 'POST' && pathname === '/api/session') {
    if (!(await hitLimit(db, `sess:${clientIp(request)}`, 20, 24 * HOUR, now))) throw new HttpError(429, '이 네트워크에서 너무 많이 만들었어요. 내일 다시 시도해 주세요.');
    const id = randomToken(9);
    const token = randomToken(24);
    await db.batch([
      db.prepare('INSERT INTO users (id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)').bind(id, await sha256Hex(token), now, now),
      countVisit(db, now),
    ]);
    return json({ token, userId: id }, 201);
  }

  if (pathname === '/api/me') {
    const user = await auth(request, env);
    if (m === 'GET') {
      const { results } = await db.prepare(`${WATCH_SQL} WHERE w.user_id = ? ORDER BY w.created_at DESC`).bind(user.id).all();
      // 목록에는 기록 대신 직전/최저/최고가만 (알림이 많아도 쿼리 1번)
      const watches = results.map(shapeWatch);
      for (const w of watches) delete w.results;
      const counts = await db.prepare(`SELECT (SELECT COUNT(*) FROM subscriptions WHERE user_id = ?1) AS devices,
          (SELECT COUNT(*) FROM alerts WHERE user_id = ?1 AND created_at > ?2) AS unread,
          (SELECT MAX(id) FROM chat_messages) AS chat_last,
          (SELECT role FROM chat_profiles WHERE user_id = ?1) AS role`).bind(user.id, user.alerts_seen_at || 0).first();
      return json({
        user: {
          id: user.id, nightOk: Boolean(user.night_ok), alertRule: user.alert_rule || 'any', devices: counts.devices, unread: counts.unread, chatLast: counts.chat_last || 0,
          admin: counts.role === 'admin', // 운영자(대화방 운영자): 설정에 방문자 수가 보인다
        },
        watches, status: await statusInfo(env), serverTime: now,
      });
    }
    if (m === 'PATCH') {
      const body = await readJson(request);
      if (body.nightOk !== undefined) await db.prepare('UPDATE users SET night_ok = ? WHERE id = ?').bind(body.nightOk ? 1 : 0, user.id).run();
      if (body.alertRule !== undefined) {
        // 모든 상품의 알림 규칙을 한 번에 바꾸고, 앞으로 추가하는 상품에도 쓴다
        const rule = String(body.alertRule);
        if (rule !== 'off' && !ALERT_RULES.includes(rule)) throw new HttpError(400, '알림 규칙이 올바르지 않아요.');
        const res = await db.batch([
          db.prepare('UPDATE users SET alert_rule = ? WHERE id = ?').bind(rule, user.id),
          rule === 'off'
            ? db.prepare('UPDATE watches SET notify_drop = 0 WHERE user_id = ?').bind(user.id)
            : db.prepare('UPDATE watches SET notify_drop = 1, alert_rule = ? WHERE user_id = ?').bind(rule, user.id),
        ]);
        return json({ ok: true, alertRule: rule, updated: res[1].meta.changes });
      }
      return json({ ok: true });
    }
    if (m === 'DELETE') {
      const { results: refs } = await db.prepare('SELECT kind, ref FROM watches WHERE user_id = ?').bind(user.id).all();
      const { results: said } = await db.prepare('SELECT id FROM chat_messages WHERE user_id = ?').bind(user.id).all();
      await db.batch([
        db.prepare('DELETE FROM watches WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM subscriptions WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM pending_alerts WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM alerts WHERE user_id = ?').bind(user.id),
        // 대화방: 내가 쓴 글과 대화명도 지운다 (대화명은 다른 사람이 다시 쓸 수 있게 됨)
        db.prepare('DELETE FROM chat_messages WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM chat_profiles WHERE user_id = ?').bind(user.id),
        db.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
      ]);
      await refreshWatchers(db, refs);
      await rememberDeleted(db, said.map((r) => r.id), now);
      return json({ ok: true });
    }
  }

  // 붙여넣은 글 → 상품 찾기
  if (m === 'POST' && pathname === '/api/resolve') {
    const user = await auth(request, env);
    const body = await readJson(request);
    const parsed = parseInput(body.text);
    let productId = parsed.productId;
    let vendorItemId = parsed.vendorItemId;
    let name = cleanName(body.name) || parsed.name;
    const shortLink = Boolean(parsed.shortUrl);
    if (!productId && parsed.shortUrl) {
      const diag = {};
      const p = await resolveShortLink(parsed.shortUrl, diag);
      if (p) { productId = p.productId; vendorItemId = p.vendorItemId; } else {
        // 못 읽은 이유를 남겨 둔다 (운영자가 원인을 볼 수 있게). 이름이 있으면 이름 검색으로 진행
        await setMeta(db, 'last_link_error', JSON.stringify({ t: now, colo: (request.cf && request.cf.colo) || null, link: parsed.shortUrl.slice(0, 120), ...diag }));
      }
    }
    const key = productId ? (vendorItemId ? `${productId}:${vendorItemId}` : productId) : null;
    const known = key ? await db.prepare('SELECT * FROM products WHERE id = ?').bind(key).first() : null;
    if (known && known.price && known.status === 'ok' && now - (known.last_found_at || 0) < 6 * HOUR) {
      return json({ productId, vendorItemId, keyword: known.search_keyword, match: itemCard({ productId, vendorItemId, name: known.name, price: known.price, image: known.image, url: known.partner_url, isRocket: Boolean(known.is_rocket) }), results: [] });
    }
    if (!name && known && known.name) name = known.name;
    if (!name) return json({ productId, needName: true, shortLink });
    const keyword = keywordFromName(name) || name;
    const api = makeApi(env);
    // 한 사람이 1시간에 쿠팡 검색을 부를 수 있는 횟수 (전체 호출 한도를 여러 사람이 나눠 쓰도록)
    const perHour = intEnv(env, 'SEARCHES_PER_HOUR', 20, 1, 1000);
    let res;
    let trouble = null; // 쿠팡 검색을 지금 부를 수 없는 이유
    try {
      res = await searchCached(env, api, keyword, {
        maxAgeMs: 30 * MIN,
        now,
        hintProductId: productId,
        hintVendorItemId: vendorItemId,
        beforeCall: async () => {
          if (!(await hitLimit(db, `search:${user.id}`, perHour, HOUR, now))) {
            const row = await db.prepare('SELECT reset_at FROM limits WHERE key = ?').bind(`search:${user.id}`).first();
            throw Object.assign(new Error('limited'), { limited: true, resetAt: row ? row.reset_at : null });
          }
        },
      });
    } catch (e) {
      if (e && e.limited) trouble = { limited: true, resetAt: e.resetAt, message: `검색을 많이 해서 한도에 막혔어요 (한 사람당 1시간에 ${perHour}번). ${retryWhen(e.resetAt, now)} 다시 시도해 주세요.` };
      else if (e && e.budget) trouble = { budget: true, resetAt: e.resetAt || null, message: budgetMessage(e, now) };
      else if (e instanceof ApiError) trouble = { message: '지금은 쿠팡에서 가격을 가져오지 못했어요. 잠시 후 다시 시도해 주세요.' };
      else throw e;
    }
    if (trouble) {
      // 검색 한도에 걸려도 막지 않는다: 링크의 상품은 먼저 등록해 두고(가격은 정기 확인 때 찾는다),
      // 그동안은 최근에 확인해 둔 상품 중에서 이름이 맞는 것을 보여 준다
      const seen = await localSearch(db, keyword);
      return json({ productId, vendorItemId, keyword, shortLink, unavailable: true, ...trouble, results: seen.map(seenCard), fallback: seen.length > 0 });
    }
    await applyResults(env, keyword, res.items, now);
    if (!res.items.length) {
      // 쿠팡이 0개를 줬을 때: 최근에 확인해 둔 상품 중에서라도 찾아 보여 준다
      const seen = await localSearch(db, keyword);
      return json({ productId, vendorItemId, keyword, shortLink, match: null, empty: true, results: seen.map(seenCard), fallback: seen.length > 0, mock: Boolean(api.mock) });
    }
    // 링크에 옵션이 있으면 정확히 그 옵션만, 없으면 같은 상품의 첫 결과를 맞는 상품으로 본다
    const optionInfo = res.items.some((i) => i.vendorItemId); // 결과에 옵션 번호가 아예 없으면 상품 번호로 맞춘다
    const match = productId ? res.items.find((i) => (vendorItemId && optionInfo ? itemKey(i) === key : i.productId === productId)) : null;
    return json({ productId, vendorItemId, keyword, match: match ? itemCard(match) : null, results: res.items.slice(0, 10).map(itemCard), mock: Boolean(api.mock) });
  }

  if (m === 'POST' && pathname === '/api/watches') {
    const user = await auth(request, env);
    const body = await readJson(request);
    const max = intEnv(env, 'MAX_WATCHES_PER_USER', 30, 1, 500);
    const cnt = await db.prepare('SELECT COUNT(*) AS n FROM watches WHERE user_id = ?').bind(user.id).first();
    if (cnt.n >= max) throw new HttpError(400, `알림은 ${max}개까지 등록할 수 있어요. 안 쓰는 알림을 지워 주세요.`);
    const target = toInt(body.targetPrice);
    const mock = partnersConfigured(env) ? 0 : 1;
    let kind; let ref;
    if (body.kind === 'keyword') {
      const label = cleanName(body.keyword);
      const id = normalizeKeyword(label);
      if (!id || id.length < 2) throw new HttpError(400, '검색어를 두 글자 이상 입력해 주세요.');
      kind = 'keyword'; ref = id;
      await db.prepare('INSERT OR IGNORE INTO keywords (id, label, created_at, next_check_at, mock) VALUES (?, ?, ?, 0, ?)').bind(id, label.slice(0, 40), now, mock).run();
      const cached = await db.prepare('SELECT results FROM search_cache WHERE keyword = ?').bind(id).first();
      if (cached) {
        await applyResults(env, label, JSON.parse(cached.results), now,
          [db.prepare('UPDATE keywords SET next_check_at = ? WHERE id = ?').bind(now + checkIntervalMin(env) * MIN, id)]);
      }
    } else {
      const productId = String(body.productId || '');
      if (!/^\d{1,20}$/.test(productId)) throw new HttpError(400, '상품 번호가 올바르지 않아요.');
      const vendorItemId = body.vendorItemId === undefined || body.vendorItemId === null || body.vendorItemId === '' ? null : String(body.vendorItemId);
      if (vendorItemId !== null && !/^\d{1,20}$/.test(vendorItemId)) throw new HttpError(400, '옵션 번호가 올바르지 않아요.');
      kind = 'product';
      const keyword = body.keyword ? keywordFromName(cleanName(body.keyword)) : null;
      // 서버가 받아 둔 검색/특가 결과에서 그 상품(옵션)을 찾는다 (사용자가 보낸 가격·이름은 믿지 않음)
      const pick = (list) => {
        const exact = vendorItemId && list.some((i) => i.vendorItemId);
        return list.find((i) => i.productId === productId && (!exact || i.vendorItemId === vendorItemId)) || null;
      };
      let item = null;
      if (keyword) {
        const cached = await db.prepare('SELECT results FROM search_cache WHERE keyword = ?').bind(normalizeKeyword(keyword)).first();
        if (cached) item = pick(JSON.parse(cached.results));
      }
      if (!item && body.feedKey && FEEDS.some(([k]) => k === body.feedKey)) {
        const feed = await db.prepare('SELECT data FROM feed_cache WHERE key = ?').bind(body.feedKey).first();
        if (feed) item = pick(JSON.parse(feed.data));
      }
      if (!item) {
        // 다른 검색어로 받아 둔 결과에서도 찾는다 (최근에 확인한 상품 목록에서 고른 경우 등). productId 는 숫자만이라 LIKE 에 그대로 넣어도 된다
        const { results: rows } = await db.prepare('SELECT results FROM search_cache WHERE results LIKE ? ORDER BY fetched_at DESC LIMIT 5').bind(`%"productId":"${productId}"%`).all();
        for (const r of rows) { item = pick(JSON.parse(r.results)); if (item) break; }
      }
      ref = item ? itemKey(item) : vendorItemId ? `${productId}:${vendorItemId}` : productId;
      // 앞으로의 확인은 그 옵션의 정확한 이름으로 검색해야 같은 옵션이 잘 잡힌다
      const searchKeyword = item ? keywordFromName(item.name) || keyword : keyword;
      const existing = await db.prepare('SELECT id, search_keyword, partner_url FROM products WHERE id = ?').bind(ref).first();
      if (!searchKeyword && !(existing && existing.search_keyword)) throw new HttpError(400, '상품 이름을 함께 알려주세요. 이름으로 쿠팡에서 가격을 찾아요.');
      const link = productLink(productId, item ? item.itemId : null, item ? item.vendorItemId : vendorItemId);
      if (!existing) {
        const interval = checkIntervalMin(env) * MIN;
        const stmts = [db.prepare(`INSERT INTO products (id, name, image, partner_url, source_url, search_keyword, price, min_price, max_price, changed_at,
            is_rocket, status, created_at, last_found_at, last_checked_at, next_check_at, mock) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
          .bind(ref, item ? item.name : (keyword || null), item ? item.image : null, item ? item.url : null,
            link, searchKeyword, item ? item.price : null, item ? item.price : null, item ? item.price : null, item ? now : null,
            item && item.isRocket ? 1 : 0, item ? 'ok' : 'pending', now, item ? now : null, item ? now : null, item ? now + interval : 0, mock)];
        if (item) stmts.push(db.prepare('INSERT OR REPLACE INTO prices (kind, ref, t, price) VALUES (?, ?, ?, ?)').bind('product', ref, now, item.price));
        await db.batch(stmts);
      } else if (searchKeyword && !existing.search_keyword) {
        await db.prepare('UPDATE products SET search_keyword = ?, next_check_at = 0 WHERE id = ?').bind(searchKeyword, ref).run();
      }
      // 수익 링크가 없으면 일반 링크를 파트너스 링크로 바꿔 둔다 (가능할 때만)
      if (!mock && !(item && item.url) && !(existing && existing.partner_url)) {
        let made = false;
        try {
          const [d] = await makeApi(env).deeplink([link]);
          if (d && d.shortenUrl) { await db.prepare('UPDATE products SET partner_url = ? WHERE id = ?').bind(d.shortenUrl, ref).run(); made = true; }
        } catch (e) {
          if (e && e.budget) made = null; // 한도 때문이면 주소 탓이 아니다 — 다음 정기 확인 때 다른 상품과 함께 다시
        }
        // 링크를 못 만들었으면 정기 확인 때는 이 상품만 따로 다시 시도한다 (다른 상품 링크까지 함께 실패하지 않게)
        if (made === false) await bumpLinkTries(db, [ref]).run();
      }
    }
    // 새 상품은 설정에서 고른 알림 규칙으로 (이미 있던 상품을 다시 추가하면 규칙은 그대로)
    const rule = user.alert_rule || 'any';
    const row = await db.prepare(`INSERT INTO watches (user_id, kind, ref, target_price, created_at, notify_drop, alert_rule) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, kind, ref) DO UPDATE SET target_price = COALESCE(excluded.target_price, watches.target_price) RETURNING id`)
      .bind(user.id, kind, ref, target, now, rule === 'off' ? 0 : 1, rule === 'off' ? 'any' : rule).first();
    await refreshWatchers(db, [{ kind, ref }]);
    const w = await db.prepare(`${WATCH_SQL} WHERE w.id = ?`).bind(row.id).first();
    return json({ watch: shapeWatch(w) }, 201);
  }

  const wm = pathname.match(/^\/api\/watches\/(\d+)$/);
  if (wm) {
    const user = await auth(request, env);
    const row = await db.prepare(`${WATCH_SQL} WHERE w.id = ? AND w.user_id = ?`).bind(Number(wm[1]), user.id).first();
    if (!row) throw new HttpError(404, '없는 알림이에요.');
    if (m === 'GET') {
      const w = shapeWatch(row);
      w.history = await history(db, w.kind, w.ref, 2000);
      if (w.kind === 'keyword') w.results = w.results.slice(0, 10).map(itemCard);
      return json({ watch: w, status: await statusInfo(env) });
    }
    if (m === 'PATCH') {
      const body = await readJson(request);
      if (body.targetPrice !== undefined) {
        const t = body.targetPrice === null || body.targetPrice === '' ? null : toInt(body.targetPrice);
        if (t !== null && t <= 0) throw new HttpError(400, '목표가는 0보다 커야 해요.');
        await db.prepare('UPDATE watches SET target_price = ? WHERE id = ?').bind(t, row.id).run();
      }
      if (body.alertRule !== undefined) {
        // 가격이 내릴 때 알림 규칙 (off = 끄기, 목표가 알림은 그대로)
        if (body.alertRule !== 'off' && !ALERT_RULES.includes(body.alertRule)) throw new HttpError(400, '알림 규칙이 올바르지 않아요.');
        if (body.alertRule === 'off') await db.prepare('UPDATE watches SET notify_drop = 0 WHERE id = ?').bind(row.id).run();
        else await db.prepare('UPDATE watches SET notify_drop = 1, alert_rule = ? WHERE id = ?').bind(body.alertRule, row.id).run();
      } else if (body.notifyDrop !== undefined) await db.prepare('UPDATE watches SET notify_drop = ? WHERE id = ?').bind(body.notifyDrop ? 1 : 0, row.id).run();
      const w = await db.prepare(`${WATCH_SQL} WHERE w.id = ?`).bind(row.id).first();
      return json({ watch: shapeWatch(w) });
    }
    if (m === 'DELETE') {
      await db.prepare('DELETE FROM watches WHERE id = ?').bind(row.id).run();
      await refreshWatchers(db, [{ kind: row.kind, ref: row.ref }]);
      return json({ ok: true });
    }
  }

  if (m === 'GET' && pathname === '/api/feed') {
    const key = url.searchParams.get('key') || 'goldbox';
    if (key === DROPS_FEED[0]) {
      let user = null;
      if (request.headers.get('Authorization')) { try { user = await auth(request, env); } catch { /* 로그인 없이도 볼 수 있다 */ } }
      const { items, fetchedAt } = await dropsFeed(env, now, user ? user.id : null);
      return json({ key, label: DROPS_FEED[1], items, fetchedAt, note: items.length ? null : '아직 많이 내린 상품이 없어요. 추적하는 상품의 가격이 평소보다 많이 내리면 여기에 모여요.', mock: !partnersConfigured(env) });
    }
    const feed = FEEDS.find(([k]) => k === key);
    if (!feed) throw new HttpError(404, '없는 목록이에요.');
    let row = await db.prepare('SELECT data, fetched_at FROM feed_cache WHERE key = ?').bind(key).first();
    let note = null;
    if (!row) {
      // 아직 한 번도 안 받아 온 목록이면, 한도에 여유가 있을 때만 바로 받아 온다
      try {
        const api = makeApi(env);
        const minRemaining = api.mock ? 0 : budgetPlan((await api.budget.state(now)).limit).reserve;
        const { items, write } = await refreshFeed(env, api, key, { minRemaining, now });
        await applyResults(env, null, items, now, [write]);
        row = { data: JSON.stringify(items), fetched_at: now };
      } catch (e) {
        if (!(e && e.budget) && !(e instanceof ApiError)) throw e;
        note = e && e.budget ? `쿠팡 조회 한도에 막혀서 목록을 아직 받지 못했어요. ${retryWhen(e.resetAt, now)} 다시 확인해 주세요.`
          : '목록을 준비하고 있어요. 잠시 후 다시 확인해 주세요.';
      }
    }
    const items = row ? JSON.parse(row.data).map(itemCard) : [];
    return json({ key, label: feed[1], items, fetchedAt: row ? row.fetched_at : null, note, mock: !partnersConfigured(env) });
  }

  // 받은 알림 모아보기 (최근 50개 + 지금 가격). 열어 보면 읽은 것으로 표시한다
  if (m === 'GET' && pathname === '/api/alerts') {
    const user = await auth(request, env);
    const { results } = await db.prepare(`SELECT a.id, a.watch_id, a.kind, a.ref, a.name, a.reason, a.label, a.prev_price, a.price, a.created_at,
        w.id AS w_id, COALESCE(p.price, k.price) AS now_price, p.status AS p_status, p.image AS p_image, p.partner_url AS p_url,
        (SELECT json_extract(j.value, '$.url') FROM json_each(k.results) j WHERE json_extract(j.value, '$.productId') = k.best_product_id) AS k_url,
        (SELECT json_extract(j.value, '$.image') FROM json_each(k.results) j WHERE json_extract(j.value, '$.productId') = k.best_product_id) AS k_image
      FROM alerts a
      LEFT JOIN watches w ON w.id = a.watch_id AND w.user_id = a.user_id
      LEFT JOIN products p ON a.kind = 'product' AND p.id = a.ref
      LEFT JOIN keywords k ON a.kind = 'keyword' AND k.id = a.ref
      WHERE a.user_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT 50`).bind(user.id).all();
    const seenAt = user.alerts_seen_at || 0;
    // 보여 준 가장 새 알림까지 읽은 것으로 (서버 시각이 조금 어긋나도 다시 '새 알림'이 되지 않게)
    if (results.length && results[0].created_at > seenAt) await db.prepare('UPDATE users SET alerts_seen_at = ? WHERE id = ?').bind(Math.max(now, results[0].created_at), user.id).run();
    return json({
      seenAt,
      alerts: results.map((r) => ({
        id: r.id, watchId: r.w_id || null, kind: r.kind, name: r.name, reason: r.reason, label: r.label,
        prevPrice: r.prev_price, price: r.price, createdAt: r.created_at, nowPrice: r.now_price ?? null,
        status: r.kind === 'product' ? r.p_status || null : 'ok',
        url: (r.kind === 'product' ? r.p_url : r.k_url) || null, image: (r.kind === 'product' ? r.p_image : r.k_image) || null,
      })),
    });
  }

  if (m === 'POST' && pathname === '/api/push/subscribe') {
    const user = await auth(request, env);
    if (!(await vapidKeys(env))) throw new HttpError(503, '알림 키를 준비하지 못했어요.');
    const body = await readJson(request);
    const endpoint = String(body.endpoint || '');
    const p256dh = String((body.keys && body.keys.p256dh) || '');
    const authKey = String((body.keys && body.keys.auth) || '');
    if (!validEndpoint(env, endpoint) || endpoint.length > 800) throw new HttpError(400, '알림 주소가 올바르지 않아요.');
    if (!/^[\w-]{80,100}$/.test(p256dh) || !/^[\w-]{16,32}$/.test(authKey)) throw new HttpError(400, '알림 키가 올바르지 않아요.');
    await db.prepare(`INSERT INTO subscriptions (endpoint, user_id, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`)
      .bind(endpoint, user.id, p256dh, authKey, now).run();
    // 기기는 사람당 5대까지 (오래된 것부터 정리)
    await db.prepare(`DELETE FROM subscriptions WHERE user_id = ? AND endpoint NOT IN
        (SELECT endpoint FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC LIMIT 5)`).bind(user.id, user.id).run();
    return json({ ok: true }, 201);
  }

  if (m === 'POST' && pathname === '/api/push/unsubscribe') {
    const user = await auth(request, env);
    const body = await readJson(request);
    await db.prepare('DELETE FROM subscriptions WHERE endpoint = ? AND user_id = ?').bind(String(body.endpoint || ''), user.id).run();
    return json({ ok: true });
  }

  if (m === 'POST' && pathname === '/api/push/test') {
    const user = await auth(request, env);
    if (!(await hitLimit(db, `pushtest:${user.id}`, 5, HOUR, now))) throw new HttpError(429, '테스트 알림은 1시간에 5번까지예요.');
    const r = await testPush(env, user.id, { title: '🔔 알림이 잘 와요', body: '가격이 바뀌면 이렇게 알려드릴게요.', url: '/#/', tag: 'test' });
    return json(r);
  }

  // 방문자 수 (운영자만): 오늘·어제·누적·최근 7일
  if (m === 'GET' && pathname === '/api/visitors') {
    const user = await auth(request, env);
    const prof = await db.prepare('SELECT role FROM chat_profiles WHERE user_id = ?').bind(user.id).first();
    if (!prof || prof.role !== 'admin') throw new HttpError(403, '운영자만 볼 수 있어요.');
    return json(await visitorStats(db, now));
  }

  if (pathname === '/api/admin/stats' && m === 'GET') {
    adminAuth(request, env);
    const q = async (sql, ...b) => (await db.prepare(sql).bind(...b).first()).n;
    const st = await new Budget(env).state(now);
    let last = null; let lastErr = null;
    try { last = JSON.parse((await getMeta(db, 'last_run')) || 'null'); } catch { /* 무시 */ }
    try { lastErr = JSON.parse((await getMeta(db, 'last_api_error')) || 'null'); } catch { /* 무시 */ }
    return json({
      mode: partnersConfigured(env) ? 'live' : 'mock',
      users: await q('SELECT COUNT(*) AS n FROM users'),
      activeUsers7d: await q('SELECT COUNT(*) AS n FROM users WHERE last_seen_at > ?', now - 7 * 24 * HOUR),
      visitors: await visitorStats(db, now),
      watches: await q('SELECT COUNT(*) AS n FROM watches'),
      products: await q('SELECT COUNT(*) AS n FROM products WHERE watchers > 0'),
      keywords: await q('SELECT COUNT(*) AS n FROM keywords WHERE watchers > 0'),
      notFound: await q("SELECT COUNT(*) AS n FROM products WHERE watchers > 0 AND status = 'not_found'"),
      dueNow: (await q('SELECT COUNT(*) AS n FROM products WHERE watchers > 0 AND next_check_at <= ?', now)) + (await q('SELECT COUNT(*) AS n FROM keywords WHERE watchers > 0 AND next_check_at <= ?', now)),
      devices: await q('SELECT COUNT(*) AS n FROM subscriptions'),
      apiCallsLastHour: st.used,
      apiCallsLastMinute: st.minuteAll,
      apiCalls24h: await q('SELECT COUNT(*) AS n FROM api_log WHERE t > ?', now - 24 * HOUR),
      apiHourlyLimit: st.limit, // 지금 쓰는 한 시간 수 (쿠팡이 실제로 받아 준 만큼)
      apiHourlyMax: st.max, // 설정한 최대 (API_HOURLY_LIMIT)
      apiLevel: st.stored, // 언제 늘렸는지, 언제 쿠팡이 빈 결과를 주기 시작했는지
      apiPausedUntil: st.pausedUntil,
      lastApiError: lastErr,
      lastRun: last,
    });
  }

  if (pathname === '/api/admin/run' && m === 'POST') {
    adminAuth(request, env);
    let body = {};
    try { body = await readJson(request); } catch { /* 본문 없이 불러도 됨 */ }
    if (body.force) {
      // 모든 알림을 "지금 확인 대상"으로 돌리고 저장된 검색 결과도 새로 받는다 (호출 한도는 그대로 지킴)
      await db.batch([
        db.prepare('UPDATE products SET next_check_at = 0 WHERE watchers > 0'),
        db.prepare('UPDATE keywords SET next_check_at = 0 WHERE watchers > 0'),
      ]);
    }
    return json(await runChecks(env, { fresh: Boolean(body.force) }));
  }

  throw new HttpError(404, '없는 API예요.');
}

const DROPS_SQL = `SELECT p.id, p.name, p.image, p.partner_url, p.price, p.prev_price, p.min_price, p.max_price, p.is_rocket, p.changed_at,
    s.avg90 AS s_avg, s.low30 AS s_low30, s.high30 AS s_high30, s.since AS s_since, s.at AS s_at
  FROM products p LEFT JOIN price_stats s ON s.kind = 'product' AND s.ref = p.id`;
const DROPS_WHERE = "p.status = 'ok' AND p.mock = ? AND p.partner_url IS NOT NULL AND p.price > 0 AND p.max_price > p.price";

/** 많이 내린 상품 한 줄. 평소보다 3% 이상 싸거나, 최근 사흘 안에 3% 이상 내렸거나, 역대 최저가일 때만 */
function dropItem(r, now) {
  const v = verdict(r.price, shapeStats(r));
  const belowUsual = v && v.level === 'cheap' ? -v.pct : 0;
  const recent = r.prev_price > r.price && r.changed_at > now - 3 * 24 * HOUR ? Math.round(((r.prev_price - r.price) / r.prev_price) * 100) : 0;
  const atLow = r.price <= r.min_price && r.min_price < r.max_price;
  const offMax = Math.round(((r.max_price - r.price) / r.max_price) * 100);
  if (belowUsual < 3 && recent < 3 && !(atLow && offMax >= 3)) return null;
  const [productId, vendorItemId = null] = String(r.id).split(':');
  return {
    productId, vendorItemId, name: r.name, price: r.price, image: r.image, url: r.partner_url, isRocket: Boolean(r.is_rocket),
    belowUsual, usual: belowUsual ? roundUsual(r.s_avg) : null, recentDrop: recent, prevPrice: recent ? r.prev_price : null, atLow, atLow30: Boolean(v && v.atLow30),
    changedAt: r.changed_at, score: Math.max(belowUsual, recent, atLow ? Math.min(offMax, 5) : 0),
  };
}

/**
 * 많이 내린 상품: 이 앱에서 추적 중인 상품 중 지금 평소(최근 90일 평균)보다 많이 싸거나, 최근에 크게 내렸거나, 역대 최저가인 것.
 * 쿠팡 API 는 부르지 않는다. 개인정보 보호: 다른 사람의 상품은 여러 명(DROPS_MIN_WATCHERS, 기본 2명)이 추적하는 것만,
 * 누가 추적하는지 없이 보여주고(10분 저장), 내가 추적하는 상품은 나에게만 함께 보여준다.
 */
async function dropsFeed(env, now, userId) {
  const db = env.DB;
  const mock = partnersConfigured(env) ? 0 : 1;
  let shared; let fetchedAt;
  const cached = await db.prepare('SELECT data, fetched_at FROM feed_cache WHERE key = ?').bind(DROPS_FEED[0]).first();
  if (cached && now - cached.fetched_at < DROPS_TTL) { shared = JSON.parse(cached.data); fetchedAt = cached.fetched_at; } else {
    const minWatchers = intEnv(env, 'DROPS_MIN_WATCHERS', 2, 1, 1000);
    const { results } = await db.prepare(`${DROPS_SQL} WHERE p.watchers >= ? AND ${DROPS_WHERE} ORDER BY p.changed_at DESC LIMIT 400`).bind(minWatchers, mock).all();
    shared = results.map((r) => dropItem(r, now)).filter(Boolean).sort((a, b) => b.score - a.score || b.changedAt - a.changedAt).slice(0, 30);
    fetchedAt = now;
    await db.prepare('INSERT INTO feed_cache (key, data, fetched_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET data = excluded.data, fetched_at = excluded.fetched_at')
      .bind(DROPS_FEED[0], JSON.stringify(shared), now).run();
  }
  if (!userId) return { items: shared, fetchedAt };
  const { results: mineRows } = await db.prepare(`${DROPS_SQL} JOIN watches w ON w.kind = 'product' AND w.ref = p.id AND w.user_id = ? WHERE ${DROPS_WHERE}`).bind(userId, mock).all();
  const byId = new Map(shared.map((it) => [`${it.productId}:${it.vendorItemId}`, it]));
  for (const r of mineRows) {
    const it = dropItem(r, now);
    if (it) byId.set(`${it.productId}:${it.vendorItemId}`, { ...it, mine: true });
  }
  return { items: [...byId.values()].sort((a, b) => b.score - a.score || b.changedAt - a.changedAt).slice(0, 40), fetchedAt: now };
}
