import crypto from 'node:crypto';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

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

/** 시드가 같으면 같은 순서를 내는 작은 난수 생성기 (mulberry32). */
export function seededRandom(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
