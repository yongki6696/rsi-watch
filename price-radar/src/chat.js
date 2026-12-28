// 문의·대화방
//  - 대화명: 사람마다 하나, 겹치지 않게 (영문 대소문자는 같은 이름으로 본다)
//  - 화면은 몇 초마다 "마지막으로 받은 글 다음부터"만 가져간다 (쿼리 몇 개로 끝남)
//  - 운영자(chat_profiles.role = 'admin')는 아무 글이나 지우고, 글쓴이를 차단할 수 있다
//  - 새 글은 운영자에게, 운영자가 @대화명 으로 부른 글은 그 사람에게 푸시로 알린다
import { getMeta, setMeta, hitLimit } from './db.js';
import { sendToUser } from './checker.js';
import { json, HttpError, toInt, isNight } from './util.js';
import { normalizeNick, nickKey, nickProblem, cleanMessage, mentionKeys, MSG_MAX } from '../public/chat-rules.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const PAGE = 50;
const DELETED_KEEP = 300; // 지운 글 번호를 이만큼 기억해 두었다가, 지금 보고 있는 사람 화면에서도 지운다
const ADMIN_PUSH_GAP = 10 * MIN; // 새 글 알림은 운영자에게 10분에 한 번까지
const RENAMES_PER_DAY = 3;
const PER_MINUTE = 10;
const PER_DAY = 200;
const TAKEN = '이미 다른 사람이 쓰고 있는 대화명이에요. 다른 이름을 골라 주세요.';

const MSG_SQL = 'SELECT m.id, m.body, m.created_at, m.user_id = ?1 AS mine, p.nick, p.role FROM chat_messages m JOIN chat_profiles p ON p.user_id = m.user_id';
const shapeMsg = (r) => ({ id: r.id, nick: r.nick, admin: r.role === 'admin', body: r.body, at: r.created_at, mine: Boolean(r.mine) });
const shapeMe = (p) => (p && p.nick ? { nick: p.nick, admin: p.role === 'admin', muted: Boolean(p.muted) } : null);

function readDeleted(raw) {
  try {
    const d = JSON.parse(raw || 'null');
    if (d && Array.isArray(d.ids)) return { v: Number(d.v) || 0, ids: d.ids };
  } catch { /* 처음부터 */ }
  return { v: 0, ids: [] };
}

/** 지운 글 번호를 기억한다 (보고 있던 화면이 다음에 새 글을 받을 때 함께 지우도록) */
export async function rememberDeleted(db, ids, now = Date.now()) {
  if (!ids.length) return;
  const cur = readDeleted(await getMeta(db, 'chat_deleted'));
  const next = [...new Set([...cur.ids, ...ids])].sort((a, b) => a - b).slice(-DELETED_KEEP);
  await setMeta(db, 'chat_deleted', JSON.stringify({ v: Math.max(now, cur.v + 1), ids: next }));
}

/** 글쓴이를 차단(글쓰기 막기)하고 그 사람의 글을 모두 지운다. 지운 글 수를 돌려준다 */
export async function blockUser(db, userId, now = Date.now()) {
  const { results } = await db.prepare('SELECT id FROM chat_messages WHERE user_id = ?').bind(userId).all();
  await db.batch([
    db.prepare('UPDATE chat_profiles SET muted = 1 WHERE user_id = ?').bind(userId),
    db.prepare('DELETE FROM chat_messages WHERE user_id = ?').bind(userId),
  ]);
  await rememberDeleted(db, results.map((r) => r.id), now);
  return results.length;
}

// 같은 종류(tag)의 대기 알림이 이미 있으면 더 넣지 않는다 (밤사이 글이 많아도 아침에 한 번)
function queueOnce(db, userId, payload, now) {
  return db.prepare(`INSERT INTO pending_alerts (user_id, payload, created_at) SELECT ?1, ?2, ?3
      WHERE NOT EXISTS (SELECT 1 FROM pending_alerts WHERE user_id = ?1 AND json_extract(payload, '$.tag') = ?4)`)
    .bind(userId, JSON.stringify(payload), now, payload.tag).run();
}

/** 사용자가 쓴 새 글 → 운영자에게 알림 (10분에 한 번까지, 밤에는 '밤에도 받기'를 켠 경우만 바로) */
export async function notifyAdmins(env, nick, text, now = Date.now()) {
  const db = env.DB;
  const { results } = await db.prepare("SELECT p.user_id, u.night_ok FROM chat_profiles p JOIN users u ON u.id = p.user_id WHERE p.role = 'admin'").all();
  if (!results.length) return 0;
  const payload = { title: '💬 대화방에 새 글이 왔어요', body: `${nick}: ${text}`.slice(0, 120), url: '/#/chat', tag: 'chat-new' };
  const night = isNight(now);
  for (const r of results) if (night && !r.night_ok) await queueOnce(db, r.user_id, payload, now);
  const targets = results.filter((r) => !night || r.night_ok);
  if (!targets.length) return 0;
  const last = Number(await getMeta(db, 'chat_push_at')) || 0;
  if (now - last < ADMIN_PUSH_GAP) return 0;
  await setMeta(db, 'chat_push_at', now);
  let sent = 0;
  for (const r of targets) sent += await sendToUser(env, r.user_id, payload);
  return sent;
}

/** 운영자에게 바로 알린다 (밤에 알림을 끈 운영자에게는 아침에). 쿠팡 호출 한도 경고 같은 일에 쓴다 */
export async function alertAdmins(env, payload, now = Date.now()) {
  const db = env.DB;
  const { results } = await db.prepare("SELECT p.user_id, u.night_ok FROM chat_profiles p JOIN users u ON u.id = p.user_id WHERE p.role = 'admin'").all();
  const night = isNight(now);
  let sent = 0;
  for (const r of results) {
    if (night && !r.night_ok) await queueOnce(db, r.user_id, payload, now);
    else sent += await sendToUser(env, r.user_id, payload);
  }
  return sent;
}

/** 운영자가 @대화명 으로 부른 사람에게 알림 (최대 5명) */
export async function notifyMentioned(env, fromId, text, now = Date.now()) {
  const keys = mentionKeys(text);
  if (!keys.length) return 0;
  const db = env.DB;
  const { results } = await db.prepare(`SELECT p.user_id, u.night_ok FROM chat_profiles p JOIN users u ON u.id = p.user_id
      WHERE p.nick_key IN (SELECT value FROM json_each(?1)) AND p.user_id != ?2 LIMIT 5`).bind(JSON.stringify(keys), fromId).all();
  const payload = { title: '💬 운영자가 답했어요', body: text.slice(0, 120), url: '/#/chat', tag: 'chat-reply' };
  let sent = 0;
  for (const r of results) {
    if (isNight(now) && !r.night_ok) await queueOnce(db, r.user_id, payload, now);
    else sent += await sendToUser(env, r.user_id, payload);
  }
  return sent;
}

/** /api/chat 아래 요청을 처리한다. 해당하지 않으면 null */
export async function chatRoute({ request, env, url, ctx, auth, adminAuth, readJson }) {
  const db = env.DB;
  const { pathname } = url;
  const m = request.method;
  const now = Date.now();

  // 대화 읽기: 처음엔 최근 50개, after=마지막 번호 면 그 뒤 새 글만, before=첫 번호 면 그 앞 50개
  if (pathname === '/api/chat' && m === 'GET') {
    const user = await auth(request, env);
    const q = url.searchParams;
    const after = toInt(q.get('after'));
    const before = toInt(q.get('before'));
    const limit = Math.min(PAGE, Math.max(1, toInt(q.get('limit')) || PAGE));
    const info = await db.prepare(`SELECT c.nick, c.role, c.muted, (SELECT value FROM meta WHERE key = 'chat_deleted') AS deleted
        FROM (SELECT 1) LEFT JOIN chat_profiles c ON c.user_id = ?`).bind(user.id).first();
    let rows;
    if (after !== null) rows = (await db.prepare(`${MSG_SQL} WHERE m.id > ?2 ORDER BY m.id LIMIT ?3`).bind(user.id, after, limit + 1).all()).results;
    else if (before !== null) rows = (await db.prepare(`${MSG_SQL} WHERE m.id < ?2 ORDER BY m.id DESC LIMIT ?3`).bind(user.id, before, limit + 1).all()).results.reverse();
    else rows = (await db.prepare(`${MSG_SQL} ORDER BY m.id DESC LIMIT ?2`).bind(user.id, limit + 1).all()).results.reverse();
    const more = rows.length > limit; // after: 아직 더 받을 새 글이 있음 / 그 밖: 더 오래된 글이 있음
    if (more) rows = after !== null ? rows.slice(0, limit) : rows.slice(rows.length - limit);
    const del = readDeleted(info.deleted);
    return json({
      me: shapeMe(info),
      messages: rows.map(shapeMsg),
      more,
      delv: del.v,
      // 보고 있는 동안 지워진 글 (지운 목록이 바뀌었을 때만)
      deleted: after !== null && String(del.v) !== String(q.get('delv') || '') ? del.ids : [],
    });
  }

  // 대화명 정하기·바꾸기
  if (pathname === '/api/chat/profile' && m === 'POST') {
    const user = await auth(request, env);
    const body = await readJson(request);
    const nick = normalizeNick(body.nick);
    const key = nickKey(nick);
    const cur = await db.prepare(`SELECT c.nick, c.role, c.muted, (SELECT user_id FROM chat_profiles WHERE nick_key = ?2) AS owner
        FROM (SELECT 1) LEFT JOIN chat_profiles c ON c.user_id = ?1`).bind(user.id, key).first();
    // 운영자처럼 보이는 이름은 운영자 본인만 쓸 수 있다
    const problem = nickProblem(nick, { admin: cur.role === 'admin' });
    if (problem) throw new HttpError(400, problem);
    if (cur.owner && cur.owner !== user.id) throw new HttpError(409, TAKEN);
    if (cur.nick === nick) return json({ me: shapeMe(cur) });
    if (cur.nick) {
      if (cur.muted) throw new HttpError(403, '운영자가 글쓰기를 막아서 대화명을 바꿀 수 없어요.');
      if (!(await hitLimit(db, `nick:${user.id}`, RENAMES_PER_DAY, DAY, now))) throw new HttpError(429, `대화명은 하루에 ${RENAMES_PER_DAY}번까지 바꿀 수 있어요.`);
    }
    try {
      await db.prepare(`INSERT INTO chat_profiles (user_id, nick, nick_key, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4)
          ON CONFLICT(user_id) DO UPDATE SET nick = excluded.nick, nick_key = excluded.nick_key, updated_at = excluded.updated_at`)
        .bind(user.id, nick, key, now).run();
    } catch (e) {
      // 같은 순간 다른 사람이 먼저 정한 경우 (nick_key 는 UNIQUE)
      if (/UNIQUE/i.test(String(e && e.message))) throw new HttpError(409, TAKEN);
      throw e;
    }
    return json({ me: { nick, admin: cur.role === 'admin', muted: false } });
  }

  // 글 올리기
  if (pathname === '/api/chat' && m === 'POST') {
    const user = await auth(request, env);
    const body = await readJson(request);
    const text = cleanMessage(body.text);
    if (!text) throw new HttpError(400, '보낼 내용을 입력해 주세요.');
    if (text.length > MSG_MAX) throw new HttpError(400, `한 번에 ${MSG_MAX}자까지 보낼 수 있어요.`);
    const me = await db.prepare('SELECT nick, role, muted FROM chat_profiles WHERE user_id = ?').bind(user.id).first();
    if (!me) throw new HttpError(400, '먼저 대화명을 정해 주세요.', { needNick: true });
    if (me.muted) throw new HttpError(403, '운영자가 이 대화방에서 글쓰기를 막았어요.', { muted: true });
    const admin = me.role === 'admin';
    if (!admin) {
      if (!(await hitLimit(db, `chat:${user.id}`, PER_MINUTE, MIN, now))) throw new HttpError(429, `조금 천천히 보내 주세요 (1분에 ${PER_MINUTE}개까지).`);
      if (!(await hitLimit(db, `chatday:${user.id}`, PER_DAY, DAY, now))) throw new HttpError(429, '오늘은 글을 많이 써서 더 보낼 수 없어요. 내일 다시 이야기해 주세요.');
    }
    const row = await db.prepare('INSERT INTO chat_messages (user_id, body, created_at) VALUES (?, ?, ?) RETURNING id').bind(user.id, text, now).first();
    // 알림은 응답을 보낸 뒤에 (푸시 서버가 느려도 글 올리기는 바로 끝나게)
    const task = admin ? notifyMentioned(env, user.id, text, now) : notifyAdmins(env, me.nick, text, now);
    ctx.waitUntil(task.catch((e) => console.log('[chat] 알림 실패:', e && e.message)));
    return json({ message: { id: row.id, nick: me.nick, admin, body: text, at: now, mine: true } }, 201);
  }

  // 글 지우기 (내 글, 운영자는 아무 글이나)
  const dm = pathname.match(/^\/api\/chat\/(\d+)$/);
  if (dm && m === 'DELETE') {
    const user = await auth(request, env);
    const id = Number(dm[1]);
    const row = await db.prepare('SELECT m.user_id, (SELECT role FROM chat_profiles WHERE user_id = ?2) AS my_role FROM chat_messages m WHERE m.id = ?1').bind(id, user.id).first();
    if (!row) throw new HttpError(404, '이미 지워진 글이에요.');
    if (row.user_id !== user.id && row.my_role !== 'admin') throw new HttpError(403, '내가 쓴 글만 지울 수 있어요.');
    await db.prepare('DELETE FROM chat_messages WHERE id = ?').bind(id).run();
    await rememberDeleted(db, [id], now);
    return json({ ok: true });
  }

  // 운영자: 이 글을 쓴 사람을 차단하고 그 사람의 글을 모두 지운다
  const bm = pathname.match(/^\/api\/chat\/(\d+)\/block$/);
  if (bm && m === 'POST') {
    const user = await auth(request, env);
    const row = await db.prepare('SELECT m.user_id, (SELECT role FROM chat_profiles WHERE user_id = ?2) AS my_role FROM chat_messages m WHERE m.id = ?1').bind(Number(bm[1]), user.id).first();
    if (!row) throw new HttpError(404, '이미 지워진 글이에요.');
    if (row.my_role !== 'admin') throw new HttpError(403, '운영자만 차단할 수 있어요.');
    if (row.user_id === user.id) throw new HttpError(400, '내 글은 차단할 수 없어요.');
    return json({ ok: true, removed: await blockUser(db, row.user_id, now) });
  }

  // 관리자 토큰으로: 대화명으로 찾아 운영자 지정/해제, 차단/해제
  if (pathname === '/api/admin/chat' && m === 'POST') {
    adminAuth(request, env);
    const body = await readJson(request);
    const p = await db.prepare('SELECT user_id, nick, role, muted FROM chat_profiles WHERE nick_key = ?').bind(nickKey(body.nick)).first();
    if (!p) throw new HttpError(404, '그런 대화명이 없어요.');
    if (body.role !== undefined) {
      if (body.role !== 'admin' && body.role !== 'user') throw new HttpError(400, "role 은 'admin' 또는 'user' 예요.");
      await db.prepare('UPDATE chat_profiles SET role = ? WHERE user_id = ?').bind(body.role, p.user_id).run();
      p.role = body.role;
    }
    if (body.muted !== undefined) {
      await db.prepare('UPDATE chat_profiles SET muted = ? WHERE user_id = ?').bind(body.muted ? 1 : 0, p.user_id).run();
      p.muted = body.muted ? 1 : 0;
    }
    return json({ profile: { nick: p.nick, admin: p.role === 'admin', muted: Boolean(p.muted) } });
  }

  return null;
}
