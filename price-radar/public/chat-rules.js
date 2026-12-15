// 문의·대화방 규칙 — 화면(app.js)과 서버(src/chat.js)가 함께 쓴다

export const NICK_MIN = 2;
export const NICK_MAX = 10;
export const MSG_MAX = 500;

// 대화명: 한글·영문·숫자만 (띄어쓰기·기호가 없어야 겹치는지 확실히 가릴 수 있다)
const NICK_CHARS = '가-힣ㄱ-ㅎㅏ-ㅣa-zA-Z0-9';
const NICK_RE = new RegExp(`^[${NICK_CHARS}]+$`);
// 오해할 수 있는 이름 (들어 있기만 해도 안 됨, 소문자로 비교)
// STAFF: 운영자처럼 보이는 이름 — 운영자 본인은 써도 된다
const STAFF = ['운영자', '운영진', '운영팀', '관리자', '관리인', '개발자', '매니저', '공식', '고객센터', '상담원', '공지', '시스템',
  'admin', 'operator', 'official', 'manager', 'staff', 'system'];
// BRAND: 쿠팡이나 이 앱으로 보이는 이름 — 아무도 못 쓴다
const BRAND = ['쿠팡', '가격추적', 'coupang'];
const BAD = ['시발', '씨발', '씨빨', '병신', '븅신', '개새', '좆', '존나', '섹스', '창녀', 'ㅅㅂ', 'ㅄ', 'ㅂㅅ', 'ㅈㄴ', 'fuck', 'shit', 'bitch', 'sex'];

export const normalizeNick = (s) => String(s ?? '').normalize('NFC').trim();
/** 겹치는지 비교하는 값: 영문 대소문자는 같은 이름으로 본다 (Kim = kim) */
export const nickKey = (s) => normalizeNick(s).toLowerCase();

/** 쓸 수 없는 대화명이면 그 이유, 괜찮으면 null. admin: 운영자 본인이 바꾸는 경우 */
export function nickProblem(s, { admin = false } = {}) {
  const n = normalizeNick(s);
  if (n.length < NICK_MIN || n.length > NICK_MAX) return `대화명은 ${NICK_MIN}~${NICK_MAX}자로 정해 주세요.`;
  if (!NICK_RE.test(n)) return '대화명은 한글·영문·숫자만 쓸 수 있어요 (띄어쓰기·기호 없이).';
  const k = n.toLowerCase();
  if (BRAND.some((w) => k.includes(w))) return '쿠팡이나 이 앱으로 오해할 수 있는 이름은 쓸 수 없어요.';
  if (!admin && STAFF.some((w) => k.includes(w))) return '운영자로 오해할 수 있는 이름은 쓸 수 없어요.';
  if (BAD.some((w) => k.includes(w))) return '쓸 수 없는 말이 들어 있어요.';
  return null;
}

/** 보낼 글 정리: 줄바꿈 통일, 보이지 않는 제어·방향 문자 제거, 빈 줄은 2개까지 */
export function cleanMessage(s) {
  return String(s ?? '')
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000B-\u001F\u007F​-‏‪-‮⁠-⁩﻿]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// @대화명 — 운영자가 이렇게 부르면 그 사람에게 알림이 간다
export const MENTION_RE = new RegExp(`@([${NICK_CHARS}]{${NICK_MIN},${NICK_MAX + 1}})`, 'g');

/** 글에 들어 있는 @대화명 (비교값, 최대 5명). "@철수님" 처럼 '님'을 붙여도 찾는다 */
export function mentionKeys(text) {
  const out = new Set();
  for (const m of String(text ?? '').matchAll(MENTION_RE)) {
    const k = m[1].toLowerCase();
    if (k.length <= NICK_MAX) out.add(k);
    if (k.endsWith('님') && k.length - 1 >= NICK_MIN) out.add(k.slice(0, -1));
  }
  return [...out].slice(0, 10);
}
