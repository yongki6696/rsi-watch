'use strict';
// 판매 기록(오더허브가 가진 주문)이 언제부터 빠짐없이 있는지
//   마켓 API 가 최근 N일 주문만 주면(쿠팡 약 180일, 그보다 오래된 주문은 오류 없이 0건),
//   지난 주문 불러오기로 채울 수 있는 건 '불러온 때 - N일'부터다.
const { kstDate } = require('./util');

const DAY = 86400000;

// 예전(1.10.0)에 쿠팡을 372일 불러왔을 때 실제보다 길게 저장된 시작일의 바닥
//   = 불러온 때 - N일. 단 스토어를 연결한 뒤로는 오더허브가 계속 모았으니 연결한 날까지는 인정
function historyFloor(state, connector, store) {
  const days = connector?.orderHistoryDays;
  if (!days || !state?.backfilledAt) return null;
  const cap = kstDate(new Date(Date.parse(state.backfilledAt) - days * DAY));
  const live = store?.created_at ? kstDate(new Date(Date.parse(store.created_at))) : cap;
  return cap < live ? cap : live;
}

// 판매 기록 시작일 (YYYY-MM-DD) - state.coverageCapped 면 이미 바로잡힌 값
function coverageStart(state, connector, store) {
  const from = state?.coverageFrom || null;
  if (!from || state.coverageCapped) return from;
  const floor = historyFloor(state, connector, store);
  return floor && from < floor ? floor : from;
}

module.exports = { coverageStart, historyFloor };
