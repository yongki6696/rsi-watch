// D1(SQLite) 스키마. 배포 후 첫 요청 때 스스로 테이블을 만든다 (따로 명령어를 칠 필요 없음).
// 버전이 오르면 새 테이블은 CREATE TABLE IF NOT EXISTS 로, 새 열은 COLUMNS 의 ALTER TABLE 로 더한다 (기존 데이터는 그대로).

import { kstDay, kstDayStart } from './util.js';

const SCHEMA_VERSION = '6';

const DDL = [
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER,
    night_ok INTEGER NOT NULL DEFAULT 0
  )`,
  // 추적하는 상품 (여러 사용자가 같은 상품을 등록해도 한 줄)
  `CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    name TEXT,
    image TEXT,
    partner_url TEXT,
    source_url TEXT,
    search_keyword TEXT,
    price INTEGER,
    prev_price INTEGER,
    min_price INTEGER,
    max_price INTEGER,
    is_rocket INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    miss_count INTEGER NOT NULL DEFAULT 0,
    watchers INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_checked_at INTEGER,
    last_found_at INTEGER,
    changed_at INTEGER,
    next_check_at INTEGER NOT NULL DEFAULT 0,
    mock INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS products_due ON products (next_check_at)',
  'CREATE INDEX IF NOT EXISTS products_watchers ON products (watchers)',
  // 키워드 최저가 알림 (id = 정규화한 검색어)
  `CREATE TABLE IF NOT EXISTS keywords (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    price INTEGER,
    prev_price INTEGER,
    min_price INTEGER,
    max_price INTEGER,
    best_product_id TEXT,
    results TEXT,
    watchers INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_checked_at INTEGER,
    changed_at INTEGER,
    next_check_at INTEGER NOT NULL DEFAULT 0,
    mock INTEGER NOT NULL DEFAULT 0
  )`,
  'CREATE INDEX IF NOT EXISTS keywords_due ON keywords (next_check_at)',
  'CREATE INDEX IF NOT EXISTS keywords_watchers ON keywords (watchers)',
  // 가격이 바뀐 순간만 기록
  `CREATE TABLE IF NOT EXISTS prices (
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    t INTEGER NOT NULL,
    price INTEGER NOT NULL,
    PRIMARY KEY (kind, ref, t)
  )`,
  `CREATE TABLE IF NOT EXISTS watches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    target_price INTEGER,
    notify_drop INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_notified_at INTEGER,
    UNIQUE (user_id, kind, ref)
  )`,
  'CREATE INDEX IF NOT EXISTS watches_ref ON watches (kind, ref)',
  `CREATE TABLE IF NOT EXISTS subscriptions (
    endpoint TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS subs_user ON subscriptions (user_id)',
  `CREATE TABLE IF NOT EXISTS pending_alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS search_cache (
    keyword TEXT PRIMARY KEY,
    results TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS feed_cache (
    key TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS api_log (
    t INTEGER NOT NULL,
    kind TEXT NOT NULL,
    ok INTEGER NOT NULL DEFAULT 1
  )`,
  'CREATE INDEX IF NOT EXISTS api_log_t ON api_log (t)',
  `CREATE TABLE IF NOT EXISTS limits (
    key TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    reset_at INTEGER NOT NULL
  )`,
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)',
  // (v5) 날마다 앱을 연 사람 수 (한국 날짜, 한 사람은 하루에 한 번만)
  'CREATE TABLE IF NOT EXISTS visits (day TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)',
  // (v2) 상품·검색어마다 계산해 둔 평소 가격(최근 90일 시간 가중 평균)과 30일 최저·최고가 — 목록에서 기록을 읽지 않으려고
  `CREATE TABLE IF NOT EXISTS price_stats (
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    avg90 INTEGER,
    low30 INTEGER,
    high30 INTEGER,
    since INTEGER,
    at INTEGER NOT NULL,
    PRIMARY KEY (kind, ref)
  )`,
  // (v2) 받은 알림 모아보기 (30일 보관)
  `CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    watch_id INTEGER NOT NULL,
    kind TEXT NOT NULL,
    ref TEXT NOT NULL,
    name TEXT,
    reason TEXT NOT NULL,
    label TEXT NOT NULL,
    prev_price INTEGER,
    price INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS alerts_user ON alerts (user_id, created_at)',
  // (v3) 문의·대화방 대화명 — 사람마다 하나, nick_key(소문자로 바꾼 대화명)가 겹치지 않게. role: user | admin(운영자)
  `CREATE TABLE IF NOT EXISTS chat_profiles (
    user_id TEXT PRIMARY KEY,
    nick TEXT NOT NULL,
    nick_key TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'user',
    muted INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  // (v3) 대화방 글 (1년 보관)
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  'CREATE INDEX IF NOT EXISTS chat_messages_user ON chat_messages (user_id)',
  'CREATE INDEX IF NOT EXISTS chat_messages_t ON chat_messages (created_at)',
];

// 이미 있는 테이블에 더하는 열 [더한 버전, 표, 열, 정의]. 그 버전보다 예전 데이터베이스에만 더한다
// (무료 플랜은 요청 한 번에 쿼리 50개까지라, 이미 있는 열을 매번 확인하지 않는다)
const COLUMNS = [
  // (v2) 알림 규칙: every(가격이 바뀔 때마다, 오를 때도) | any(조금이라도 내리면) | pct5 | pct10(평소보다 5%·10% 이상 쌀 때) | low30(30일 중 가장 쌀 때). 끄기는 notify_drop = 0
  [2, 'watches', 'alert_rule', "TEXT NOT NULL DEFAULT 'any'"],
  // (v2) 받은 알림을 마지막으로 본 시각 (안 읽은 알림 표시용)
  [2, 'users', 'alerts_seen_at', 'INTEGER NOT NULL DEFAULT 0'],
  // (v4) 이 사람이 새로 추가하는 상품에 쓸 알림 규칙 (설정에서 모든 상품에 한 번에 적용). off = 가격 알림 끔
  [4, 'users', 'alert_rule', "TEXT NOT NULL DEFAULT 'any'"],
  // (v4) 기기마다 마지막 푸시 결과 (알림이 안 온다고 할 때 원인을 보려고)
  [4, 'subscriptions', 'last_try_at', 'INTEGER'],
  [4, 'subscriptions', 'last_status', 'INTEGER'],
  [4, 'subscriptions', 'last_ok_at', 'INTEGER'],
  // (v6) 딥링크로 수익 링크를 만들지 못한 횟수 (바꿀 수 없는 주소를 매시간 다시 시도하지 않게)
  [6, 'products', 'link_tries', 'INTEGER NOT NULL DEFAULT 0'],
];

// 방문자: 한 사람(기기)을 한국 날짜로 하루에 한 번만 센다. 누가 왔는지는 남기지 않고 날짜별 합계만 둔다.
// 운영자(대화방 운영자) 계정은 세지 않는다
const NOT_OPERATOR = "id NOT IN (SELECT user_id FROM chat_profiles WHERE role = 'admin')";

// (v5) 방문자 수를 세기 전의 날짜는 남아 있는 기록(처음 온 날, 마지막으로 온 날)으로 채운다. v5 로 올릴 때 한 번만 실행한다
const VISITS_BACKFILL = `INSERT INTO visits (day, n)
  SELECT day, COUNT(*) FROM (
    SELECT id, strftime('%Y-%m-%d', created_at / 1000, 'unixepoch', '+9 hours') AS day FROM users
    UNION
    SELECT id, strftime('%Y-%m-%d', last_seen_at / 1000, 'unixepoch', '+9 hours') FROM users WHERE last_seen_at IS NOT NULL
  ) WHERE ${NOT_OPERATOR} GROUP BY day
  ON CONFLICT(day) DO UPDATE SET n = MAX(visits.n, excluded.n)`;

const PLUS_ONE = 'ON CONFLICT(day) DO UPDATE SET n = n + 1';
/** 오늘 방문자 +1 (새 기기. 이때는 아직 운영자일 수 없다) */
export const countVisit = (db, now) => db.prepare(`INSERT INTO visits (day, n) VALUES (?, 1) ${PLUS_ONE}`).bind(kstDay(now));
// 세기 시작한 시각(meta.visits_from). 누적을 0부터 다시 시작할 때 이 값을 지금으로 바꾼다
const COUNT_FROM = "COALESCE((SELECT CAST(value AS INTEGER) FROM meta WHERE key = 'visits_from'), 0)";
/**
 * 이 사람이 오늘(또는 세기 시작한 뒤) 처음 왔으면 +1 (운영자는 빼고).
 * last_seen_at 을 바꾸는 문장과 같은 batch 에서, 그보다 먼저 실행한다 (동시에 와도 한 번만 센다)
 */
export const countFirstVisit = (db, userId, now) => db.prepare(`INSERT INTO visits (day, n)
  SELECT ?, 1 FROM users WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < MAX(?, ${COUNT_FROM})) AND ${NOT_OPERATOR}
  ${PLUS_ONE}`).bind(kstDay(now), userId, kstDayStart(now));

const DAY = 24 * 3600 * 1000;
/** 오늘·어제·누적 방문자와 최근 며칠 (없는 날은 0) */
export async function visitorStats(db, now, days = 7) {
  const sum = await db.prepare(`SELECT COALESCE(SUM(n), 0) AS total, MIN(day) AS since,
      (SELECT value FROM meta WHERE key = 'visits_from') AS exact_from FROM visits`).first();
  const { results } = await db.prepare('SELECT day, n FROM visits WHERE day >= ?').bind(kstDay(now - (days - 1) * DAY)).all();
  const byDay = new Map(results.map((r) => [r.day, r.n]));
  const list = [];
  for (let i = days - 1; i >= 0; i--) { const day = kstDay(now - i * DAY); list.push({ day, n: byDay.get(day) || 0 }); }
  return {
    today: list[days - 1].n, yesterday: days > 1 ? list[days - 2].n : 0,
    total: sum.total, since: sum.since, exactFrom: Number(sum.exact_from) || null, days: list,
  };
}

const ready = new WeakMap();

/** @returns {Promise<boolean>} 이번에 테이블을 새로 만들었으면 true */
export async function ensureSchema(db) {
  const key = db._raw || db;
  if (ready.get(key)) return false;
  let from = 0; // 지금 데이터베이스의 버전 (처음이면 0)
  try {
    const row = await db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").first();
    if (row && row.value === SCHEMA_VERSION) { ready.set(key, true); return false; }
    from = (row && Number(row.value)) || 0;
  } catch { /* 테이블이 아직 없음 */ }
  await db.batch(DDL.map((sql) => db.prepare(sql)));
  for (const [since, table, column, def] of COLUMNS) if (since > from) await addColumn(db, table, column, def);
  if (from < 5) await db.prepare(VISITS_BACKFILL).run();
  // 방문자를 정확히 세기 시작한 시각 (그 전은 어림값). 처음 한 번만 남긴다
  await db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('visits_from', ?)").bind(String(Date.now())).run();
  await setMeta(db, 'schema_version', SCHEMA_VERSION);
  ready.set(key, true);
  return true;
}

// 열을 더한다. 동시에 실행된 다른 요청이 먼저 더했으면(중복 오류) 열이 있는지만 확인하고 넘어간다.
async function addColumn(db, table, column, def) {
  try {
    await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`).run();
  } catch (e) {
    try { await db.prepare(`SELECT ${column} FROM ${table} LIMIT 0`).all(); } catch { throw e; }
  }
}

/**
 * Cloudflare 무료 플랜은 요청 한 번에 D1 쿼리를 50개까지만 허용한다.
 * 실행한 쿼리 수를 세어, 한도에 가까워지면 할 일을 다음 실행으로 미룬다.
 */
export function countingDb(db) {
  if (db._raw) return db;
  const state = { used: 0 };
  const wrap = (stmt) => ({
    bind: (...a) => wrap(stmt.bind(...a)),
    first: (...a) => { state.used++; return stmt.first(...a); },
    all: (...a) => { state.used++; return stmt.all(...a); },
    run: (...a) => { state.used++; return stmt.run(...a); },
    raw: (...a) => { state.used++; return stmt.raw(...a); },
    _inner: stmt,
  });
  return {
    prepare: (sql) => wrap(db.prepare(sql)),
    batch: (stmts) => { state.used += stmts.length; return db.batch(stmts.map((x) => x._inner || x)); },
    get used() { return state.used; },
    _raw: db,
  };
}

export const NEVER = 9000000000000000; // 아무도 안 보는 항목은 확인 일정에서 뺀다

export function chunks(list, size = 90) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/** 가격이 바뀌었을 때 실행할 문장들 (기록 추가 + 직전/최저/최고가 갱신) */
export function priceChange(db, kind, ref, row, price, now) {
  const table = kind === 'keyword' ? 'keywords' : 'products';
  const min = row.min_price === null || row.min_price === undefined ? price : Math.min(row.min_price, price);
  const max = row.max_price === null || row.max_price === undefined ? price : Math.max(row.max_price, price);
  return [
    db.prepare('INSERT OR REPLACE INTO prices (kind, ref, t, price) VALUES (?, ?, ?, ?)').bind(kind, ref, now, price),
    db.prepare(`UPDATE ${table} SET prev_price = price, price = ?, min_price = ?, max_price = ?, changed_at = ? WHERE id = ?`).bind(price, min, max, now, ref),
  ];
}

export async function getMeta(db, key) {
  const row = await db.prepare('SELECT value FROM meta WHERE key = ?').bind(key).first();
  return row ? row.value : null;
}

export async function setMeta(db, key, value) {
  await db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, value === null || value === undefined ? null : String(value)).run();
}

/** 고정 창 방식의 간단한 횟수 제한. 허용되면 true. */
export async function hitLimit(db, key, max, windowMs, now = Date.now()) {
  const row = await db.prepare('SELECT count, reset_at FROM limits WHERE key = ?').bind(key).first();
  if (!row || row.reset_at <= now) {
    await db.prepare('INSERT INTO limits (key, count, reset_at) VALUES (?, 1, ?) ON CONFLICT(key) DO UPDATE SET count = 1, reset_at = excluded.reset_at')
      .bind(key, now + windowMs).run();
    return true;
  }
  if (row.count >= max) return false;
  await db.prepare('UPDATE limits SET count = count + 1 WHERE key = ?').bind(key).run();
  return true;
}

/** 알림 수를 다시 세고, 아무도 안 보면 확인 일정에서 빼고, 다시 보면 바로 확인 대상으로 */
export async function refreshWatchers(db, refs) {
  const stmts = [];
  for (const kind of ['product', 'keyword']) {
    const table = kind === 'keyword' ? 'keywords' : 'products';
    const ids = [...new Set(refs.filter((r) => r.kind === kind).map((r) => r.ref))];
    if (!ids.length) continue;
    const cnt = `(SELECT COUNT(*) FROM watches w WHERE w.kind = '${kind}' AND w.ref = ${table}.id)`;
    stmts.push(db.prepare(`UPDATE ${table} SET watchers = ${cnt},
        next_check_at = CASE WHEN ${cnt} = 0 THEN ${NEVER} WHEN next_check_at >= ${NEVER} THEN 0 ELSE next_check_at END
        WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(ids)));
  }
  if (stmts.length) await db.batch(stmts);
}

/**
 * 여러 상품·검색어의 가격 기록을 쿼리 한 번으로 읽는다: since 이후 기록 + 그 직전 가격(기간을 시작할 때의 가격).
 * 직전 가격은 since - 1 시각의 점으로 돌려준다.
 * @param {Array<{kind:string, ref:string}>} refs
 * @returns {Promise<Map<string, Array<{t:number, p:number}>>>} 키: "kind:ref", 값은 시간순
 */
export async function loadPoints(db, refs, since) {
  const out = new Map();
  const list = [...new Map(refs.map((r) => [`${r.kind}:${r.ref}`, [r.kind, String(r.ref)]])).values()];
  if (!list.length) return out;
  // CROSS JOIN: 목록(json_each)을 바깥으로 두어 prices 의 기본 키(kind, ref, t) 색인으로 상품마다 바로 찾게 한다
  const { results } = await db.prepare(`
    SELECT json_extract(j.value, '$[0]') AS kind, json_extract(j.value, '$[1]') AS ref, p.t AS t, p.price AS p
      FROM json_each(?1) j CROSS JOIN prices p
      WHERE p.kind = json_extract(j.value, '$[0]') AND p.ref = json_extract(j.value, '$[1]') AND p.t >= ?2
    UNION ALL
    SELECT json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), ?2 - 1,
      (SELECT q.price FROM prices q WHERE q.kind = json_extract(j.value, '$[0]') AND q.ref = json_extract(j.value, '$[1]') AND q.t < ?2 ORDER BY q.t DESC LIMIT 1)
      FROM json_each(?1) j`).bind(JSON.stringify(list), since).all();
  for (const r of results) {
    if (r.p === null || r.p === undefined) continue;
    const k = `${r.kind}:${r.ref}`;
    if (!out.has(k)) out.set(k, []);
    out.get(k).push({ t: Number(r.t), p: Number(r.p) });
  }
  for (const pts of out.values()) pts.sort((a, b) => a.t - b.t);
  return out;
}

/** 계산한 통계를 한 문장으로 저장한다. rows: [[kind, ref, avg90, low30, high30, since]] */
export function saveStats(db, rows, now) {
  // SELECT 로 넣으면서 ON CONFLICT 를 쓰려면 WHERE 가 있어야 한다 (SQLite 문법)
  return db.prepare(`INSERT INTO price_stats (kind, ref, avg90, low30, high30, since, at)
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]'), json_extract(value, '$[2]'), json_extract(value, '$[3]'), json_extract(value, '$[4]'), json_extract(value, '$[5]'), ?2
      FROM json_each(?1) WHERE 1
      ON CONFLICT(kind, ref) DO UPDATE SET avg90 = excluded.avg90, low30 = excluded.low30, high30 = excluded.high30, since = excluded.since, at = excluded.at`)
    .bind(JSON.stringify(rows), now);
}

export async function history(db, kind, ref, limit = 400) {
  const { results } = await db.prepare('SELECT t, price AS p FROM prices WHERE kind = ? AND ref = ? ORDER BY t DESC LIMIT ?')
    .bind(kind, ref, limit).all();
  return results.reverse();
}

/** 데모 데이터에서 실제 모드로 바뀌면 데모로 만든 것들을 지운다 */
export async function purgeMock(db) {
  const mockRef = "(kind = 'product' AND ref IN (SELECT id FROM products WHERE mock = 1)) OR (kind = 'keyword' AND ref IN (SELECT id FROM keywords WHERE mock = 1))";
  await db.batch([
    db.prepare(`DELETE FROM alerts WHERE ${mockRef}`),
    db.prepare(`DELETE FROM price_stats WHERE ${mockRef}`),
    db.prepare("DELETE FROM prices WHERE (kind = 'product' AND ref IN (SELECT id FROM products WHERE mock = 1)) OR (kind = 'keyword' AND ref IN (SELECT id FROM keywords WHERE mock = 1))"),
    db.prepare("DELETE FROM watches WHERE (kind = 'product' AND ref IN (SELECT id FROM products WHERE mock = 1)) OR (kind = 'keyword' AND ref IN (SELECT id FROM keywords WHERE mock = 1))"),
    db.prepare('DELETE FROM products WHERE mock = 1'),
    db.prepare('DELETE FROM keywords WHERE mock = 1'),
    db.prepare('DELETE FROM search_cache'),
    db.prepare('DELETE FROM feed_cache'),
  ]);
}
