'use strict';
// 기기 로그인 (단일 사용자, 비밀번호 없음)
//   - 오더허브 알림이 등록된 기기(웹앱 푸시 구독 정보가 서버와 같음)는 로그인이 풀려도 앱을 열면 바로 다시 들어감
//   - 그 밖의 새 기기는 "새 기기 등록"이 열려 있을 때 처음 온 기기만 등록
//       · 서버가 이 방식으로 처음 켜졌을 때 24시간, 두 대까지 (아이폰은 Safari 와 홈 화면 앱이 따로라서)
//         알림이 등록된 기기가 들어오거나 어느 기기든 알림을 켜면 바로 닫힘
//       · 등록된 기기의 [설정 → 기기 → 새 기기 등록 열기] 에서 10분, 한 대
//   - 로그인은 1년, 쓰는 동안 하루 한 번 다시 1년으로 연장 → 쓰는 기기는 다시 묻지 않음
//   주소만 아는 다른 사람은 들어올 수 없음 (주문자 개인정보 보호)
const crypto = require('node:crypto');
const { randomToken, sha256 } = require('./secrets');
const { nowIso, HttpError } = require('./util');

const SESSION_DAYS = 365;
const COOKIE = 'oh_session';
// 이 이름을 바꿔 배포하면 서버가 새 기기 등록을 다시 24시간(첫 기기까지) 엶 → 등록된 기기를 모두 잃었을 때 복구용
const BOOTSTRAP = 'device_bootstrap_1';
const BOOTSTRAP_HOURS = 24;
const OPEN_MINUTES = 10;

// 길이가 달라도 시간 차이가 나지 않게 비교
const same = (a, b) => crypto.timingSafeEqual(crypto.createHash('sha256').update(String(a)).digest(), crypto.createHash('sha256').update(String(b)).digest());

// 기기 이름: "iPhone · 홈 화면 앱", "Windows PC · Chrome" …
function deviceName(ua) {
  const s = String(ua || '');
  const os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows PC' : /Macintosh|Mac OS X/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : '알 수 없는 기기';
  const app =
    /iPhone|iPad/.test(s) && !/Safari\//.test(s) ? '홈 화면 앱'
    : /SamsungBrowser/.test(s) ? '삼성 인터넷'
    : /EdgA?\/|Edg\//.test(s) ? 'Edge'
    : /CriOS|Chrome\//.test(s) ? 'Chrome'
    : /FxiOS|Firefox\//.test(s) ? 'Firefox'
    : /Safari\//.test(s) ? 'Safari'
    : '';
  return app ? `${os} · ${app}` : os;
}

class Auth {
  constructor(db, config) {
    this.db = db;
    this.config = config;
    this.attempts = new Map(); // ip -> { count, resetAt }
    // 비밀번호는 더 이상 쓰지 않음 (1.10.14): 남아 있던 비밀번호·재설정 링크는 지움
    this.db.run("DELETE FROM settings WHERE key IN ('admin_password', 'password_reset')");
    if (!this.db.getSetting(BOOTSTRAP)) {
      this.db.setSetting(BOOTSTRAP, { at: nowIso() });
      this.openEnrollment(BOOTSTRAP_HOURS * 60, 'server', 2);
    }
  }

  // ---- 새 기기 등록 (열려 있을 때 처음 온 한 대) ----
  openEnrollment(minutes = OPEN_MINUTES, by = 'device', slots = 1) {
    const openUntil = new Date(Date.now() + minutes * 60000).toISOString();
    this.db.setSetting('device_enroll', { openUntil, by, slots });
    return openUntil;
  }

  // 새 기기 한 대 받음 → 남은 자리가 없으면 닫음
  takeSlot() {
    const e = this.db.getSetting('device_enroll') || {};
    const left = (Number(e.slots) || 1) - 1;
    if (left > 0) this.db.setSetting('device_enroll', { ...e, slots: left });
    else this.closeEnrollment();
  }

  closeEnrollment() {
    this.db.setSetting('device_enroll', { openUntil: null });
  }

  enrollOpenUntil() {
    const e = this.db.getSetting('device_enroll');
    return e?.openUntil && e.openUntil > nowIso() ? e.openUntil : null;
  }

  // 서버가 처음 열어 둔 24시간 등록은 알림이 등록된 내 기기가 들어오거나 알림을 켜면 닫음
  closeBootstrap() {
    const e = this.db.getSetting('device_enroll');
    if (e?.openUntil && e.by === 'server') this.closeEnrollment();
  }

  checkRateLimit(ip) {
    const now = Date.now();
    const a = this.attempts.get(ip);
    if (a && a.resetAt > now && a.count >= 10) {
      const min = Math.ceil((a.resetAt - now) / 60000);
      throw new HttpError(429, `시도가 너무 많습니다. ${min}분 후 다시 시도해주세요`);
    }
  }

  recordFailure(ip) {
    const now = Date.now();
    const a = this.attempts.get(ip);
    if (!a || a.resetAt <= now) this.attempts.set(ip, { count: 1, resetAt: now + 15 * 60000 });
    else a.count += 1;
  }

  // 이 기기의 웹앱 푸시 구독 정보(주소 + auth 비밀값)가 서버에 등록된 것과 같은지
  pushMatches(push) {
    const endpoint = typeof push?.endpoint === 'string' ? push.endpoint : '';
    const key = typeof push?.keys?.auth === 'string' ? push.keys.auth : '';
    if (!endpoint || !key) return false;
    const row = this.db.get('SELECT auth FROM push_subscriptions WHERE endpoint = ?', endpoint);
    return !!row && same(row.auth, key);
  }

  // 비밀번호 없이 이 기기로 들어가기 → { token, via: 'push' | 'new' }
  enter(push, { ip, userAgent }) {
    this.checkRateLimit(ip);
    let via = null;
    if (this.pushMatches(push)) {
      via = 'push';
      this.closeBootstrap();
    } else if (this.enrollOpenUntil()) {
      via = 'new';
      this.takeSlot();
    }
    if (!via) {
      this.recordFailure(ip);
      throw new HttpError(401, '등록되지 않은 기기예요');
    }
    this.attempts.delete(ip);
    return { token: this.createSession({ ip, userAgent }), via };
  }

  createSession({ ip, userAgent }) {
    const token = randomToken();
    const expires = new Date(Date.now() + SESSION_DAYS * 86400000).toISOString();
    this.db.run(
      'INSERT INTO sessions(token_hash, created_at, expires_at, user_agent, ip) VALUES(?, ?, ?, ?, ?)',
      sha256(token),
      nowIso(),
      expires,
      String(userAgent || '').slice(0, 300),
      ip || ''
    );
    this.db.run('DELETE FROM sessions WHERE expires_at < ?', nowIso());
    return token;
  }

  validate(token) {
    if (!token) return false;
    const row = this.db.get('SELECT expires_at FROM sessions WHERE token_hash = ?', sha256(token));
    if (!row) return false;
    if (row.expires_at < nowIso()) {
      this.db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
      return false;
    }
    return true;
  }

  // 쓰는 동안에는 로그인 유지: 남은 기간이 하루 넘게 줄었으면 다시 1년으로 (하루 한 번만 저장). 늘렸으면 true
  renew(token) {
    if (!token) return false;
    const row = this.db.get('SELECT expires_at FROM sessions WHERE token_hash = ?', sha256(token));
    if (!row || row.expires_at < nowIso()) return false;
    const now = Date.now();
    if (Date.parse(row.expires_at) - now > (SESSION_DAYS - 1) * 86400000) return false;
    this.db.run('UPDATE sessions SET expires_at = ? WHERE token_hash = ?', new Date(now + SESSION_DAYS * 86400000).toISOString(), sha256(token));
    return true;
  }

  // 로그인된 기기 목록 (마지막 사용일은 하루 단위)
  devices(token) {
    const cur = token ? sha256(token) : '';
    return this.db
      .all('SELECT rowid AS id, token_hash, created_at, expires_at, user_agent, ip FROM sessions WHERE expires_at > ? ORDER BY expires_at DESC', nowIso())
      .map((r) => ({
        id: r.id,
        current: r.token_hash === cur,
        device: deviceName(r.user_agent),
        createdAt: r.created_at,
        usedAt: new Date(Math.max(Date.parse(r.created_at), Date.parse(r.expires_at) - SESSION_DAYS * 86400000)).toISOString(),
        ip: r.ip || '',
      }));
  }

  // 이 기기만 남기고 모두 내보냄: 다른 기기 로그인 + 다른 기기의 알림 등록(→ 알림으로 다시 들어오는 것도 막음)
  removeOthers(token, keepEndpoint) {
    const cur = token ? sha256(token) : '';
    const sessions = Number(this.db.run('DELETE FROM sessions WHERE token_hash != ?', cur).changes || 0);
    const push = Number(
      (keepEndpoint ? this.db.run('DELETE FROM push_subscriptions WHERE endpoint != ?', String(keepEndpoint)) : this.db.run('DELETE FROM push_subscriptions')).changes || 0
    );
    this.closeEnrollment();
    return { sessions, push };
  }

  cookie(token, secure) {
    const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86400}`];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }
}

module.exports = { Auth, COOKIE, deviceName };
