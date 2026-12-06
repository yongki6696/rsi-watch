import crypto from 'node:crypto';

export { norm, seededRandom } from './pure.js';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 에러 메시지 첫 줄만 (Playwright 에러는 아주 길다). */
export const firstLine = (e) => String((e && e.message) || e || '').split('\n')[0].slice(0, 300);

/** 짧고 안정적인 문자열 해시 (FNV-1a 32bit, base36). */
export function hash(str) {
  let h = 0x811c9dc5;
  for (const ch of String(str)) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function randomName(len = 16) {
  return crypto.randomBytes(len).toString('hex').slice(0, len);
}

export function stripHash(url) {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.toString();
  } catch {
    return String(url || '');
  }
}

/** Promise에 시간 제한을 건다. 시간이 지나면 fallback 값을 돌려준다. */
export function withTimeout(promise, ms, fallback = undefined) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((resolve) => { timer = setTimeout(() => resolve(fallback), ms); }),
  ]);
}

export class AppError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}
