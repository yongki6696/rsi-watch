// "평소 가격"과 "지금 사도 될까?" 계산
// 서버(알림 규칙·많이 내린 상품)와 화면이 같은 파일을 쓴다 — 화면 코드가 없는 순수 계산만 둔다.
export const DAY = 86400000;
export const USUAL_DAYS = 90; // 평소 가격 = 최근 90일(기록이 더 짧으면 그 기간)의 시간 가중 평균
export const LOW_DAYS = 30; // 30일 최저가·최고가
export const MIN_DAYS = 3; // 기록이 3일보다 짧으면 평소 가격과 견주지 않는다
export const USUAL_BAND = 2; // 평소 가격과 2% 안쪽이면 "평소 가격"

/**
 * 가격 기록(가격이 바뀐 순간만, 시간순)으로 평소 가격과 30일 최저·최고가를 낸다.
 * 첫 점이 기간 시작보다 앞이면, 그 가격이 기간을 시작할 때의 가격이다.
 * now 와 같은 시각의 점은 최저·최고가에는 들어가고 평균에는 들어가지 않는다(머문 시간이 0).
 * @param {Array<{t:number, p:number}>} points
 * @param {number} now
 * @returns {{avg:number|null, low30:number|null, high30:number|null, since:number|null}} since: 평균을 낸 기간의 시작
 */
export function priceStats(points, now) {
  const pts = points.filter((x) => x && x.t <= now && Number.isFinite(x.p));
  if (!pts.length) return { avg: null, low30: null, high30: null, since: null };
  const since = Math.max(now - USUAL_DAYS * DAY, pts[0].t);
  let area = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = Math.max(pts[i].t, since);
    const b = i + 1 < pts.length ? pts[i + 1].t : now;
    if (b > a) area += pts[i].p * (b - a);
  }
  const from = Math.max(now - LOW_DAYS * DAY, pts[0].t);
  let low = null; let high = null;
  pts.forEach((x, i) => {
    if (i + 1 < pts.length && pts[i + 1].t <= from) return; // 30일 전에 이미 다른 가격으로 바뀐 기록
    low = low === null ? x.p : Math.min(low, x.p);
    high = high === null ? x.p : Math.max(high, x.p);
  });
  return { avg: now > since ? Math.round(area / (now - since)) : null, low30: low, high30: high, since };
}

/**
 * 지금 가격을 평소 가격·30일 최저가와 견준다.
 * @param {number|null} price 지금 가격
 * @param {{avg:number|null, low30:number|null, high30:number|null, since:number|null, at:number}|null} ps 계산해 둔 통계 (at: 계산한 시각)
 * @returns {null | {level:'young', days:number} | {level:'cheap'|'usual'|'pricey', pct:number, days:number, atLow30:boolean}}
 *   pct: 평소 가격보다 몇 % 비싼지 (음수면 그만큼 쌈, 반올림한 정수)
 */
export function verdict(price, ps) {
  if (!price || !ps || !ps.since || !ps.at) return null;
  const days = Math.floor((ps.at - ps.since) / DAY);
  if (days < MIN_DAYS || !ps.avg) return { level: 'young', days };
  const raw = ((price - ps.avg) / ps.avg) * 100; // 판단은 반올림 전 값으로, 보여 줄 때만 반올림
  const pct = Math.round(raw);
  const atLow30 = days >= LOW_DAYS && ps.low30 !== null && ps.high30 !== null && price <= ps.low30 && ps.high30 > price;
  const level = raw <= -USUAL_BAND ? 'cheap' : raw >= USUAL_BAND ? 'pricey' : 'usual';
  return { level, pct, days, atLow30 };
}

/** 평소 가격처럼 평균으로 낸 금액은 끝자리를 다듬어 보여 준다 (20,903원 → 20,900원) */
export function roundUsual(x) {
  if (!x) return x;
  const unit = x >= 100000 ? 100 : x >= 1000 ? 10 : 1;
  return Math.round(x / unit) * unit;
}

/** 목록에 붙는 짧은 말: "평소보다 12% 저렴" / "평소 가격" / "평소보다 8% 비쌈" */
export function verdictText(v) {
  if (!v || v.level === 'young') return '';
  if (v.level === 'usual') return '평소 가격';
  return `평소보다 ${Math.abs(v.pct)}% ${v.level === 'cheap' ? '저렴' : '비쌈'}`;
}
