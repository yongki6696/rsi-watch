'use strict';
// 관리자 로그인 / 세션 (단일 사용자)
const { hashPassword, verifyPassword, randomToken, sha256 } = require('./secrets');
const { nowIso, HttpError } = require('./util');

// 로그인하면 1년 유지 → 1년에 한 번 비밀번호를 다시 물어봄 (써도 연장하지 않음, 브라우저 쿠키 최대 400일 안쪽)
const SESSION_DAYS = 365;
const COOKIE = 'oh_session';
// 비밀번호를 잊었을 때 휴대폰 알림으로 보내는 재설정 링크: 15분, 한 번만. 요청은 2분에 한 번·하루 10번까지
const RESET_MINUTES = 15;

class Auth {
  constructor(db, config) {
    this.db = db;
    this.config = config;
    this.attempts = new Map(); // ip -> { count, resetAt }
    if (!this.hasPassword() && config.adminPassword) {
      this.db.setSetting('admin_password', hashPassword(config.adminPassword));
    }
  }

  hasPassword() {
    return !!this.db.getSetting('admin_password');
  }

  setPassword(password) {
    if (!password || String(password).length < 8) throw new HttpError(400, '비밀번호는 8자 이상으로 정해주세요');
    this.db.setSetting('admin_password', hashPassword(password));
  }

  checkRateLimit(ip) {
    const now = Date.now();
    const a = this.attempts.get(ip);
    if (a && a.resetAt > now && a.count >= 10) {
      const min = Math.ceil((a.resetAt - now) / 60000);
      throw new HttpError(429, `로그인 시도가 너무 많습니다. ${min}분 후 다시 시도해주세요`);
    }
  }

  recordFailure(ip) {
    const now = Date.now();
    const a = this.attempts.get(ip);
    if (!a || a.resetAt <= now) this.attempts.set(ip, { count: 1, resetAt: now + 15 * 60000 });
    else a.count += 1;
  }

  login(password, { ip, userAgent }) {
    this.checkRateLimit(ip);
    const stored = this.db.getSetting('admin_password');
    if (!verifyPassword(password, stored)) {
      this.recordFailure(ip);
      throw new HttpError(401, '비밀번호가 올바르지 않습니다');
    }
    this.attempts.delete(ip);
    return this.createSession({ ip, userAgent });
  }

  createResetToken() {
    const prev = this.db.getSetting('password_reset') || {};
    const now = Date.now();
    if (prev.requestedAt && now - Date.parse(prev.requestedAt) < 2 * 60000) {
      throw new HttpError(429, '방금 보냈어요. 휴대폰 알림을 확인해주세요. 안 왔으면 2분 뒤에 다시 눌러주세요');
    }
    const day = nowIso().slice(0, 10);
    const count = prev.day === day ? prev.count || 0 : 0;
    if (count >= 10) throw new HttpError(429, '오늘은 재설정 링크를 더 보낼 수 없어요. 내일 다시 해주세요');
    const token = randomToken();
    this.db.setSetting('password_reset', { hash: sha256(token), requestedAt: nowIso(), expiresAt: new Date(now + RESET_MINUTES * 60000).toISOString(), day, count: count + 1 });
    return token;
  }

  // 링크를 무효로 (하루 요청 횟수는 남김). 알림을 하나도 못 보냈으면(unsent) 2분 기다리지 않고 바로 다시 요청 가능
  dropResetToken({ unsent = false } = {}) {
    const prev = this.db.getSetting('password_reset') || {};
    this.db.setSetting('password_reset', { ...prev, hash: null, expiresAt: null, ...(unsent ? { requestedAt: null } : {}) });
  }

  // 링크가 맞고 15분 안이면 새 비밀번호로 바꾸고, 다른 기기 로그인은 모두 풀고, 이 기기는 로그인
  resetPassword(token, password, { ip, userAgent }) {
    this.checkRateLimit(ip);
    const r = this.db.getSetting('password_reset') || {};
    if (!token || !r.hash || r.hash !== sha256(String(token)) || !r.expiresAt || r.expiresAt < nowIso()) {
      this.recordFailure(ip);
      throw new HttpError(400, '재설정 링크가 맞지 않거나 15분이 지났어요. 로그인 화면에서 [비밀번호를 모르겠어요]를 다시 눌러주세요');
    }
    this.setPassword(password); // 8자 미만이면 여기서 거절 (링크는 그대로라 다시 시도 가능)
    this.dropResetToken();
    this.attempts.delete(ip);
    this.logoutAll();
    return this.createSession({ ip, userAgent });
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

  logout(token) {
    if (token) this.db.run('DELETE FROM sessions WHERE token_hash = ?', sha256(token));
  }

  logoutAll() {
    this.db.run('DELETE FROM sessions');
  }

  cookie(token, secure) {
    const parts = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${SESSION_DAYS * 86400}`];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }

  clearCookie(secure) {
    const parts = [`${COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0'];
    if (secure) parts.push('Secure');
    return parts.join('; ');
  }
}

module.exports = { Auth, COOKIE };
