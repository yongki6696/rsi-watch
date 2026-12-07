// 리뷰 적립 포인트 세기. 아이폰 스크립트에도 그대로 묶인다: import 없이 이 파일만으로 동작해야 한다.
//   작성 화면 안내: '텍스트 리뷰 50원 · 포토/동영상 리뷰 150원' → 글만 쓴 리뷰가 받는 금액 (50원)
//   등록 뒤 알림:   '50원이 적립될 예정이에요' → 네이버가 준다고 알려 준 금액
//   목록 버튼:      '리뷰쓰고 최대+150원' → 사진까지 올렸을 때의 최대 금액 (lib/agent.js가 읽어 maxPts로 넘긴다)
// 화면에서 금액을 못 읽으면, 목록 버튼에 적립 표시가 있던 상품만 네이버 기본 텍스트 리뷰 금액(50원)으로 어림한다
// (버튼의 최대 금액보다 많게 세지는 않는다). 적립 표시도 없던 상품은 세지 않는다.

/** 네이버페이 기본 텍스트 리뷰 적립금 (포토·동영상 리뷰는 150원) */
export const BASE_TEXT_POINTS = 50;

const PT_AMOUNT = '([\\d,]{1,7})\\s*(?:원|P|포인트)';
const ptSpaces = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ');
const ptNumber = (s) => {
  const n = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : 0;
};
const PT_PHOTO = /(포토|사진|동영상|영상|이미지)/;

/**
 * 작성 화면 안내에서 텍스트(글) 리뷰 적립금. 못 찾으면 0.
 * 예) '텍스트 리뷰 50원', '텍스트 리뷰 작성 시 50P', '일반 리뷰(+50원)', '텍스트 50원 / 포토 150원'
 * @param {boolean} month 한달사용 리뷰면 '한달사용 텍스트 리뷰 …' 금액을 먼저 쓴다
 */
export function textPointsFromGuide(text, month = false) {
  const t = ptSpaces(text);
  const re = new RegExp('(?:텍스트\\s*(?:리뷰|후기)?|일반\\s*(?:리뷰|후기))([^\\d]{0,16}?)' + PT_AMOUNT, 'g');
  let monthHit = 0;
  let plainHit = 0;
  for (const m of t.matchAll(re)) {
    if (PT_PHOTO.test(m[1])) continue; // '텍스트 리뷰는 … 포토 리뷰 150원'처럼 다른 리뷰의 금액
    const n = ptNumber(m[2]);
    if (!n) continue;
    const isMonth = /한\s*달/.test(t.slice(Math.max(0, m.index - 8), m.index));
    if (isMonth && !monthHit) monthHit = n;
    if (!isMonth && !plainHit) plainHit = n;
  }
  return month ? monthHit || plainHit : plainHit;
}

/**
 * 등록 뒤 알림에서 받는 적립금. 못 찾으면 0.
 * 예) '50원이 적립될 예정이에요', '포인트 50원 지급', '적립 예정 금액: 50원'
 * '포토 리뷰로 바꾸면 최대 150원'처럼 권하는 말은 세지 않는다. before를 주면 그때도 있던 글은 뺀다 (등록 전부터 있던 안내).
 */
export function earnedPointsFromText(text, before = '') {
  const t = ptSpaces(text);
  const old = ptSpaces(before);
  const res = [
    new RegExp(PT_AMOUNT + '\\s*(?:이|가|을|를|은|는)?\\s*(?:적립|지급|받|드려|드립|쌓)', 'g'),
    new RegExp('(?:적립|지급)\\s*(?:예정)?\\s*(?:금액|포인트|액)?\\s*[:：]?\\s*' + PT_AMOUNT, 'g'),
  ];
  for (const re of res) {
    for (const m of t.matchAll(re)) {
      if (old && old.includes(m[0])) continue;
      const lead = t.slice(Math.max(0, m.index - 14), m.index);
      if (/최대\s*\+?\s*$|더\s*$/.test(lead) || PT_PHOTO.test(lead)) continue;
      const n = ptNumber(m[1]);
      if (n) return n;
    }
  }
  return 0;
}

/**
 * 상품 하나의 적립금. how: 'site' 등록 알림 · 'guide' 작성 화면 안내 · 'guess' 기본 금액으로 어림 · 'none' 모름
 * @param {{gotPts?:number, textPts?:number, maxPts?:number}} it
 */
export function itemPoints(it) {
  if (it && it.gotPts > 0) return { amount: it.gotPts, how: 'site' };
  if (it && it.textPts > 0) return { amount: it.textPts, how: 'guide' };
  if (it && it.maxPts > 0) return { amount: Math.min(BASE_TEXT_POINTS, it.maxPts), how: 'guess' };
  return { amount: 0, how: 'none' };
}

/** 올린 리뷰들의 적립금 합계: total 원, read 화면에서 읽은 개수, guessed 어림한 개수, unknown 모르는 개수 */
export function pointsSummary(items) {
  const out = { total: 0, read: 0, guessed: 0, unknown: 0 };
  for (const it of items || []) {
    const p = itemPoints(it);
    if (p.how === 'none') { out.unknown++; continue; }
    out.total += p.amount;
    if (p.how === 'guess') out.guessed++;
    else out.read++;
  }
  return out;
}

/** 1150 → '1,150원' */
export const won = (n) => `${String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}원`;
