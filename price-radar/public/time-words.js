// 한국 시각으로 "오후 9시 31분", "내일 오전 8시" 같은 말. 서버(안내 문구)와 앱(화면)이 함께 쓴다
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const KST = 9 * HOUR;

const kstDayNo = (ms) => Math.floor((ms + KST) / DAY);

/**
 * "오후 9시", "오후 9시 31분". 오늘이 아니면 "내일 오전 8시", "12월 30일 오후 2시".
 * 0시대(밤 12시 ~ 12시 59분)는 그 전날 밤으로 말한다: 밤 11시 30분에 보면 0시 5분은 "밤 12시 5분"
 */
export function clockText(ms, now = Date.now()) {
  const d = new Date(ms + KST);
  const h = d.getUTCHours();
  const m = d.getUTCMinutes();
  const hour = h === 0 ? '밤 12시' : h === 12 ? '낮 12시' : h < 12 ? `오전 ${h}시` : `오후 ${h - 12}시`;
  const ref = h === 0 ? ms - ((ms + KST) % HOUR) - 1 : ms; // 0시대 → 전날 밤
  const days = kstDayNo(ref) - kstDayNo(now);
  const shown = new Date(ref + KST);
  const day = days <= 0 ? '' : days === 1 ? '내일 ' : `${shown.getUTCMonth() + 1}월 ${shown.getUTCDate()}일 `;
  return `${day}${hour}${m ? ` ${m}분` : ''}`;
}

/** "12분 뒤", "약 3시간 뒤" */
export function afterText(ms, now = Date.now()) {
  const mins = Math.max(1, Math.ceil((ms - now) / MIN));
  return mins < 60 ? `${mins}분 뒤` : `약 ${Math.round(mins / 60)}시간 뒤`;
}

/** "오후 10시(12분 뒤)" — 한도에 막혔을 때 언제 다시 하면 되는지 */
export const retryAt = (ms, now = Date.now()) => `${clockText(ms, now)}(${afterText(ms, now)})`;
