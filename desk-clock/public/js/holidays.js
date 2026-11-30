// 대한민국 관공서 공휴일 계산
//  · 양력 공휴일 + 음력 공휴일(설날·부처님오신날·추석, 음력은 astro.js에서 계산)
//  · 대체공휴일 규칙(관공서의 공휴일에 관한 규정 제3조)
//      - 설날·추석 연휴: 일요일 또는 다른 공휴일과 겹치면
//      - 국경일·어린이날·부처님오신날·성탄절·노동절: 토·일요일 또는 다른 공휴일과 겹치면
//      → 그다음 첫 번째 비공휴일(평일)
//  · 2026년부터 노동절(5/1)·제헌절(7/17) 공휴일
//  · 선거일·임시공휴일은 아래 EXTRA 표에 직접 기록 (새로 지정되면 여기에 추가)

import { lunarToSolar, ymdToJdn, jdnToYmd } from './astro.js';

// [월, 일, 이름, 대체공휴일 적용 시작 연도(없으면 null), 공휴일 시작 연도]
var FIXED = [
  [1, 1, '신정', null, 0],
  [3, 1, '삼일절', 2021, 0],
  [5, 1, '노동절', 2026, 2026],
  [5, 5, '어린이날', 2014, 0],
  [6, 6, '현충일', null, 0],
  [7, 17, '제헌절', 2026, 2026],
  [8, 15, '광복절', 2021, 0],
  [10, 3, '개천절', 2021, 0],
  [10, 9, '한글날', 2021, 2013],
  [12, 25, '성탄절', 2023, 0]
];

var EXTRA = {
  '2024-04-10': '국회의원 선거일',
  '2024-10-01': '임시공휴일',
  '2025-01-27': '임시공휴일',
  '2025-06-03': '대통령 선거일',
  '2026-06-03': '지방선거일',
  '2028-04-12': '국회의원 선거일'
};

export function dateKey(y, m, d) {
  return y + '-' + (m < 10 ? '0' : '') + m + '-' + (d < 10 ? '0' : '') + d;
}

function keyFromJdn(j) {
  var t = jdnToYmd(j);
  return dateKey(t.y, t.m, t.d);
}

function weekday(j) {
  return (j + 1) % 7; // 0=일요일
}

var cache = {};

// 연도의 공휴일: { 'YYYY-MM-DD': ['이름', ...] }
export function holidaysOf(year) {
  if (cache[year]) return cache[year];
  var entries = {}; // jdn -> [{ name, type }]  type: 'A'(토·일 대체), 'B'(설·추석), null

  function add(j, name, type) {
    if (!entries[j]) entries[j] = [];
    entries[j].push({ name: name, type: type });
  }

  FIXED.forEach(function (f) {
    if (year < f[4]) return;
    add(ymdToJdn(year, f[0], f[1]), f[2], f[3] !== null && year >= f[3] ? 'A' : null);
  });

  var seol = lunarToSolar(year, 1, 1, false);
  if (seol) {
    var s = ymdToJdn(seol.y, seol.m, seol.d);
    var tB = year >= 2014 ? 'B' : null;
    add(s - 1, '설날 연휴', tB);
    add(s, '설날', tB);
    add(s + 1, '설날 연휴', tB);
  }
  var buddha = lunarToSolar(year, 4, 8, false);
  if (buddha) add(ymdToJdn(buddha.y, buddha.m, buddha.d), '부처님오신날', year >= 2023 ? 'A' : null);
  var chuseok = lunarToSolar(year, 8, 15, false);
  if (chuseok) {
    var c = ymdToJdn(chuseok.y, chuseok.m, chuseok.d);
    var tC = year >= 2014 ? 'B' : null;
    add(c - 1, '추석 연휴', tC);
    add(c, '추석', tC);
    add(c + 1, '추석 연휴', tC);
  }

  Object.keys(EXTRA).forEach(function (k) {
    if (+k.slice(0, 4) !== year) return;
    add(ymdToJdn(+k.slice(0, 4), +k.slice(5, 7), +k.slice(8, 10)), EXTRA[k], null);
  });

  // 대체공휴일: 겹쳐서 "잃어버린" 공휴일 수만큼 다음 평일 비공휴일에 배정
  var days = Object.keys(entries).map(Number).sort(function (a, b) { return a - b; });
  var subs = [];
  var taken = {};
  days.forEach(function (j) {
    var list = entries[j];
    var nA = 0, nB = 0;
    list.forEach(function (e) { if (e.type === 'A') nA++; else if (e.type === 'B') nB++; });
    var wd = weekday(j);
    var lost;
    if (wd === 0) lost = nA + nB; // 일요일
    else if (wd === 6) lost = nA + Math.min(nB, Math.max(0, list.length - nA - 1)); // 토요일: 설·추석은 겹칠 때만
    else lost = Math.min(nA + nB, list.length - 1); // 평일: 하루는 그날이 흡수
    for (var i = 0; i < lost; i++) {
      var t = j + 1;
      while (weekday(t) === 0 || weekday(t) === 6 || entries[t] || taken[t]) t++;
      taken[t] = true;
      subs.push(t);
    }
  });
  subs.forEach(function (t) { add(t, '대체공휴일', null); });

  var out = {};
  Object.keys(entries).forEach(function (j) {
    var names = [];
    entries[j].forEach(function (e) { if (names.indexOf(e.name) < 0) names.push(e.name); });
    var key = keyFromJdn(+j);
    if (+key.slice(0, 4) === year) out[key] = names;
  });
  // 설 연휴가 전년도 12월 말에 걸치는 경우는 없음(설날은 1/21 이후)
  cache[year] = out;
  return out;
}

export function holidayNames(y, m, d) {
  return holidaysOf(y)[dateKey(y, m, d)] || null;
}

// 오늘(포함) 이후 가장 가까운 공휴일: { y, m, d, names, days }
export function nextHoliday(y, m, d) {
  var start = ymdToJdn(y, m, d);
  for (var yr = y; yr <= y + 1; yr++) {
    var h = holidaysOf(yr);
    var keys = Object.keys(h).sort();
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var j = ymdToJdn(+k.slice(0, 4), +k.slice(5, 7), +k.slice(8, 10));
      if (j >= start) {
        return { y: +k.slice(0, 4), m: +k.slice(5, 7), d: +k.slice(8, 10), names: h[k], days: j - start };
      }
    }
  }
  return null;
}
