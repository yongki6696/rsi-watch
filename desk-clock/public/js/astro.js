// 천문 계산 모듈 — 외부 라이브러리 없이 동작
//  · 태양/달의 고도·방위, 일출·일몰·박명 시각, 태양 바로 아래 지점(지구본용)
//  · 달의 위상(밝은 면 비율·방향)
//  · 삭(합삭) 시각(Meeus, Astronomical Algorithms 49장)과 태양 황경(25장)
//  · 한국 음력(KST 기준)과 24절기
// 구형 iPad(iOS 12 Safari)에서도 돌아가도록 ES2017 문법만 사용합니다.

var RAD = Math.PI / 180;
var DEG = 180 / Math.PI;
var DAY_MS = 86400000;
var J2000 = 2451545.0;
var KST_OFFSET_DAYS = 9 / 24;

export function julian(date) {
  return date.getTime() / DAY_MS + 2440587.5;
}

export function fromJulian(jd) {
  return new Date((jd - 2440587.5) * DAY_MS);
}

function norm360(x) {
  x = x % 360;
  return x < 0 ? x + 360 : x;
}

function norm180(x) {
  x = norm360(x);
  return x > 180 ? x - 360 : x;
}

// ───────────────────────── 태양 ─────────────────────────

// 태양의 적도 좌표 (정밀도 약 0.01°, 1950~2050년)
export function sunEquatorial(date) {
  var d = julian(date) - J2000;
  var g = norm360(357.529 + 0.98560028 * d) * RAD;
  var q = norm360(280.459 + 0.98564736 * d);
  var L = norm360(q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD;
  var e = (23.439 - 0.00000036 * d) * RAD;
  return {
    ra: Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)),
    dec: Math.asin(Math.sin(e) * Math.sin(L)),
    dist: 1.00014 - 0.01671 * Math.cos(g) - 0.00014 * Math.cos(2 * g) // AU
  };
}

// 그리니치 평균 항성시 (도)
export function gmstDeg(date) {
  var d = julian(date) - J2000;
  return norm360(280.46061837 + 360.98564736629 * d);
}

function horizontal(ra, dec, date, lat, lon) {
  var H = (gmstDeg(date) + lon) * RAD - ra;
  var phi = lat * RAD;
  var sinAlt = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H);
  var alt = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  var az = Math.atan2(
    -Math.cos(dec) * Math.sin(H),
    Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.sin(phi) * Math.cos(H)
  );
  var q = Math.atan2(Math.sin(H), Math.tan(phi) * Math.cos(dec) - Math.sin(dec) * Math.cos(H));
  return {
    altitude: alt * DEG,
    azimuth: norm360(az * DEG),
    hourAngle: norm180(H * DEG),
    parallacticAngle: q
  };
}

// 대기 굴절(도) — 지평선 근처에서 해가 실제보다 약 0.5° 높아 보이는 효과
export function refraction(altDeg) {
  var h = Math.max(altDeg, -1.5);
  return 1.02 / Math.tan((h + 10.3 / (h + 5.11)) * RAD) / 60;
}

// 태양의 고도·방위 (방위: 북=0°, 동=90°, 남=180°, 서=270°)
export function sunPosition(date, lat, lon) {
  var s = sunEquatorial(date);
  var h = horizontal(s.ra, s.dec, date, lat, lon);
  return {
    altitude: h.altitude,
    apparentAltitude: h.altitude + (h.altitude > -2 ? refraction(h.altitude) : 0),
    azimuth: h.azimuth,
    hourAngle: h.hourAngle,
    declination: s.dec * DEG
  };
}

// 태양이 머리 바로 위에 있는 지점 (위도 = 적위)
export function subsolarPoint(date) {
  var s = sunEquatorial(date);
  return { lat: s.dec * DEG, lon: norm180(s.ra * DEG - gmstDeg(date)) };
}

// 그날(기기 시간대 기준)의 남중·일출·일몰·박명 시각
export function sunTimes(date, lat, lon) {
  var base = new Date(date.getFullYear(), date.getMonth(), date.getDate(), 12, 0, 0, 0).getTime();
  var transit = base;
  for (var i = 0; i < 4; i++) {
    transit -= (sunPosition(new Date(transit), lat, lon).hourAngle / 15) * 3600000;
  }
  var phi = lat * RAD;

  function event(h0, rising) {
    var t = transit + (rising ? -6 : 6) * 3600000;
    for (var k = 0; k < 8; k++) {
      var s = sunEquatorial(new Date(t));
      var cosH0 = (Math.sin(h0 * RAD) - Math.sin(phi) * Math.sin(s.dec)) / (Math.cos(phi) * Math.cos(s.dec));
      if (cosH0 < -1 || cosH0 > 1) return null;
      var target = Math.acos(cosH0) * DEG * (rising ? -1 : 1);
      var diff = norm180(sunPosition(new Date(t), lat, lon).hourAngle - target);
      t -= (diff / 15) * 3600000;
      if (Math.abs(diff) < 0.0005) break;
    }
    return new Date(t);
  }

  var noon = new Date(transit);
  return {
    solarNoon: noon,
    noonAltitude: sunPosition(noon, lat, lon).altitude,
    sunrise: event(-0.833, true),
    sunset: event(-0.833, false),
    civilDawn: event(-6, true),
    civilDusk: event(-6, false),
    nauticalDawn: event(-12, true),
    nauticalDusk: event(-12, false),
    astroDawn: event(-18, true),
    astroDusk: event(-18, false),
    goldenMorningEnd: event(6, true),
    goldenEveningStart: event(6, false)
  };
}

// ───────────────────────── 달 ─────────────────────────

var OBLIQ = RAD * 23.4397;

function moonEcliptic(d) {
  var L = 218.316 + 13.176396 * d; // 평균 황경
  var M = RAD * norm360(134.963 + 13.064993 * d); // 평균 근점이각
  var F = RAD * norm360(93.272 + 13.22935 * d); // 승교점 이각
  var D = RAD * norm360(297.850 + 12.190749 * d); // 평균 이각
  var Ms = RAD * norm360(357.529 + 0.98560028 * d); // 태양 평균 근점이각
  var lon = L + 6.289 * Math.sin(M) + 1.274 * Math.sin(2 * D - M) + 0.658 * Math.sin(2 * D) +
    0.214 * Math.sin(2 * M) - 0.186 * Math.sin(Ms) - 0.114 * Math.sin(2 * F);
  var lat = 5.128 * Math.sin(F) + 0.281 * Math.sin(M + F) + 0.278 * Math.sin(M - F) + 0.173 * Math.sin(2 * D - F);
  var dist = 385001 - 20905 * Math.cos(M) - 3699 * Math.cos(2 * D - M) - 2956 * Math.cos(2 * D);
  return { lon: RAD * norm360(lon), lat: RAD * lat, dist: dist };
}

function moonEquatorial(date) {
  var m = moonEcliptic(julian(date) - J2000);
  var ra = Math.atan2(Math.sin(m.lon) * Math.cos(OBLIQ) - Math.tan(m.lat) * Math.sin(OBLIQ), Math.cos(m.lon));
  var dec = Math.asin(Math.sin(m.lat) * Math.cos(OBLIQ) + Math.cos(m.lat) * Math.sin(OBLIQ) * Math.sin(m.lon));
  return { ra: ra, dec: dec, dist: m.dist };
}

export function moonPosition(date, lat, lon) {
  var m = moonEquatorial(date);
  var h = horizontal(m.ra, m.dec, date, lat, lon);
  var parallax = Math.asin(6378.14 / m.dist) * DEG;
  var alt = h.altitude - parallax * Math.cos(h.altitude * RAD);
  return {
    altitude: alt,
    apparentAltitude: alt + (alt > -2 ? refraction(alt) : 0),
    azimuth: h.azimuth,
    distance: m.dist,
    parallacticAngle: h.parallacticAngle
  };
}

// 위상: fraction(밝은 면 비율 0~1), phase(0 삭 → 0.25 상현 → 0.5 보름 → 0.75 하현),
// angle(밝은 쪽 가장자리의 위치각, 라디안)
export function moonIllumination(date) {
  var s = sunEquatorial(date);
  var m = moonEquatorial(date);
  var sdist = 149598000 * s.dist;
  var phi = Math.acos(Math.max(-1, Math.min(1,
    Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra))));
  var inc = Math.atan2(sdist * Math.sin(phi), m.dist - sdist * Math.cos(phi));
  var angle = Math.atan2(
    Math.cos(s.dec) * Math.sin(s.ra - m.ra),
    Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra)
  );
  return {
    fraction: (1 + Math.cos(inc)) / 2,
    phase: 0.5 + (0.5 * inc * (angle < 0 ? -1 : 1)) / Math.PI,
    angle: angle
  };
}

export function moonPhaseName(phase) {
  if (phase < 0.03 || phase > 0.97) return '삭';
  if (phase < 0.22) return '초승달';
  if (phase < 0.28) return '상현달';
  if (phase < 0.47) return '차오르는 달';
  if (phase < 0.53) return '보름달';
  if (phase < 0.72) return '기우는 달';
  if (phase < 0.78) return '하현달';
  return '그믐달';
}

// ───────────────────── 합삭 · 태양 황경 ─────────────────────

// k번째 합삭의 JDE(역학시). k=0 → 2000년 1월 6일
export function newMoonJDE(k) {
  var T = k / 1236.85;
  var T2 = T * T, T3 = T2 * T, T4 = T3 * T;
  var jde = 2451550.09766 + 29.530588861 * k + 0.00015437 * T2 - 0.00000015 * T3 + 0.00000000073 * T4;
  var E = 1 - 0.002516 * T - 0.0000074 * T2;
  var M = RAD * norm360(2.5534 + 29.1053567 * k - 0.0000014 * T2 - 0.00000011 * T3);
  var Mp = RAD * norm360(201.5643 + 385.81693528 * k + 0.0107582 * T2 + 0.00001238 * T3 - 0.000000058 * T4);
  var F = RAD * norm360(160.7108 + 390.67050284 * k - 0.0016118 * T2 - 0.00000227 * T3 + 0.000000011 * T4);
  var Om = RAD * norm360(124.7746 - 1.56375588 * k + 0.0020672 * T2 + 0.00000215 * T3);
  var s = Math.sin;
  jde += -0.4072 * s(Mp) + 0.17241 * E * s(M) + 0.01608 * s(2 * Mp) + 0.01039 * s(2 * F) +
    0.00739 * E * s(Mp - M) - 0.00514 * E * s(Mp + M) + 0.00208 * E * E * s(2 * M) -
    0.00111 * s(Mp - 2 * F) - 0.00057 * s(Mp + 2 * F) + 0.00056 * E * s(2 * Mp + M) -
    0.00042 * s(3 * Mp) + 0.00042 * E * s(M + 2 * F) + 0.00038 * E * s(M - 2 * F) -
    0.00024 * E * s(2 * Mp - M) - 0.00017 * s(Om) - 0.00007 * s(Mp + 2 * M) +
    0.00004 * s(2 * Mp - 2 * F) + 0.00004 * s(3 * M) + 0.00003 * s(Mp + M - 2 * F) +
    0.00003 * s(2 * Mp + 2 * F) - 0.00003 * s(Mp + M + 2 * F) + 0.00003 * s(Mp - M + 2 * F) -
    0.00002 * s(Mp - M - 2 * F) - 0.00002 * s(3 * Mp + M) + 0.00002 * s(4 * Mp);
  var A = [
    299.77 + 0.107408 * k - 0.009173 * T2, 251.88 + 0.016321 * k, 251.83 + 26.651886 * k,
    349.42 + 36.412478 * k, 84.66 + 18.206239 * k, 141.74 + 53.303771 * k, 207.14 + 2.453732 * k,
    154.84 + 7.30686 * k, 34.52 + 27.261239 * k, 207.19 + 0.121824 * k, 291.34 + 1.844379 * k,
    161.72 + 24.198154 * k, 239.56 + 25.513099 * k, 331.55 + 3.592518 * k
  ];
  var C = [0.000325, 0.000165, 0.000164, 0.000126, 0.00011, 0.000062, 0.00006, 0.000056,
    0.000047, 0.000042, 0.00004, 0.000037, 0.000035, 0.000023];
  for (var i = 0; i < 14; i++) jde += C[i] * s(RAD * norm360(A[i]));
  return jde;
}

// 역학시(TT)와 세계시(UT)의 차이(초) — 날짜 경계 판정에는 1분 오차도 충분
function deltaT(jde) {
  var y = 2000 + (jde - J2000) / 365.25;
  if (y >= 1990 && y <= 2040) {
    if (y < 2000) return 56.9 + (y - 1990) * 0.69;
    if (y < 2010) return 63.8 + (y - 2000) * 0.23;
    if (y < 2020) return 66.1 + (y - 2010) * 0.33;
    return 69.4 + (y - 2020) * 0.05;
  }
  var t = y - 2000;
  return 62.92 + 0.32217 * t + 0.005589 * t * t;
}

function jdeToJdUT(jde) {
  return jde - deltaT(jde) / 86400;
}

// 태양의 겉보기 황경(도), Meeus 25장 저정밀 공식(약 0.01°)
export function sunApparentLongitude(jde) {
  var T = (jde - J2000) / 36525;
  var L0 = 280.46646 + 36000.76983 * T + 0.0003032 * T * T;
  var M = RAD * norm360(357.52911 + 35999.05029 * T - 0.0001537 * T * T);
  var C = (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(M) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * M) + 0.000289 * Math.sin(3 * M);
  var omega = RAD * (125.04 - 1934.136 * T);
  return norm360(L0 + C - 0.00569 - 0.00478 * Math.sin(omega));
}

// ───────────────────── 날짜 ↔ 율리우스일 수 ─────────────────────

export function ymdToJdn(y, m, d) {
  var a = Math.floor((14 - m) / 12);
  var yy = y + 4800 - a;
  var mm = m + 12 * a - 3;
  return d + Math.floor((153 * mm + 2) / 5) + 365 * yy + Math.floor(yy / 4) - Math.floor(yy / 100) +
    Math.floor(yy / 400) - 32045;
}

export function jdnToYmd(J) {
  var a = J + 32044;
  var b = Math.floor((4 * a + 3) / 146097);
  var c = a - Math.floor((146097 * b) / 4);
  var d = Math.floor((4 * c + 3) / 1461);
  var e = c - Math.floor((1461 * d) / 4);
  var m = Math.floor((5 * e + 2) / 153);
  return {
    y: 100 * b + d - 4800 + Math.floor(m / 10),
    m: m + 3 - 12 * Math.floor(m / 10),
    d: e - Math.floor((153 * m + 2) / 5) + 1
  };
}

// 세계시 율리우스일 → 한국 표준시 날짜의 율리우스일 수
function kstDay(jdUT) {
  return Math.floor(jdUT + 0.5 + KST_OFFSET_DAYS);
}

// 한국 날짜(율리우스일 수)의 0시(KST)를 세계시 율리우스일로
function kstMidnightJd(day) {
  return day - 0.5 - KST_OFFSET_DAYS;
}

var newMoonCache = {};
function newMoonDay(k) {
  if (newMoonCache[k] === undefined) newMoonCache[k] = kstDay(jdeToJdUT(newMoonJDE(k)));
  return newMoonCache[k];
}

// day(KST 율리우스일 수) 이전 또는 당일의 합삭: { k, day }
function newMoonOnOrBefore(day) {
  var k = Math.floor((kstMidnightJd(day) - 2451550.09766) / 29.530588861) + 1;
  while (newMoonDay(k) > day) k--;
  while (newMoonDay(k + 1) <= day) k++;
  return { k: k, day: newMoonDay(k) };
}

// 해당 연도에 태양 황경이 angle(도)이 되는 순간(세계시 율리우스일)
export function solarTermJd(year, angle) {
  var jde = ymdToJdn(year, 1, 1) - 0.5 + (norm360(angle - 280) * 365.2422) / 360;
  for (var i = 0; i < 12; i++) {
    var diff = norm180(angle - sunApparentLongitude(jde));
    jde += (diff * 365.2422) / 360;
    if (Math.abs(diff) < 1e-7) break;
  }
  return jdeToJdUT(jde);
}

function sunLongitudeAtKstMidnight(day) {
  var jd = kstMidnightJd(day);
  return sunApparentLongitude(jd + deltaT(jd) / 86400);
}

// ───────────────────── 한국 음력 (KST 기준) ─────────────────────

var winterSolsticeCache = {};
function month11Start(year) {
  // 동지가 들어 있는 달(11월)의 시작일
  if (winterSolsticeCache[year] === undefined) {
    var ws = kstDay(solarTermJd(year, 270));
    winterSolsticeCache[year] = newMoonOnOrBefore(ws).k;
  }
  return winterSolsticeCache[year];
}

var lunarYearCache = {};
// year-1년 11월 ~ year년 11월 직전까지의 달 목록
function lunarMonths(year) {
  if (lunarYearCache[year]) return lunarYearCache[year];
  var kA = month11Start(year - 1);
  var kB = month11Start(year);
  var count = kB - kA; // 12 또는 13
  var leapIndex = -1;
  if (count === 13) {
    for (var i = 1; i < count; i++) {
      var a = Math.floor(sunLongitudeAtKstMidnight(newMoonDay(kA + i)) / 30);
      var b = Math.floor(sunLongitudeAtKstMidnight(newMoonDay(kA + i + 1)) / 30);
      if (a === b) { leapIndex = i; break; } // 중기가 없는 첫 달 = 윤달
    }
  }
  var months = [];
  var num = 11;
  for (var j = 0; j < count; j++) {
    var leap = j === leapIndex;
    if (j > 0 && !leap) num = num === 12 ? 1 : num + 1;
    months.push({
      start: newMoonDay(kA + j),
      end: newMoonDay(kA + j + 1), // 다음 달 시작일(미포함)
      month: num,
      leap: leap,
      // 1월이 나오기 전의 11·12월은 전년도
      lunarYear: year - (num >= 11 && !passedFirst(months, num) ? 1 : 0)
    });
  }
  lunarYearCache[year] = months;
  return months;
}

function passedFirst(months, num) {
  for (var i = 0; i < months.length; i++) if (months[i].month === 1) return true;
  return false;
}

// 양력(기기 날짜 성분 y, m, d) → 음력 { year, month, day, leap }
export function solarToLunar(y, m, d) {
  var day = ymdToJdn(y, m, d);
  var year = y + 1;
  // day가 속한 [year-1년 11월, year년 11월) 구간을 찾음
  while (newMoonDay(month11Start(year - 1)) > day) year--;
  while (newMoonDay(month11Start(year)) <= day) year++;
  var months = lunarMonths(year);
  for (var i = 0; i < months.length; i++) {
    var mo = months[i];
    if (day >= mo.start && day < mo.end) {
      return { year: mo.lunarYear, month: mo.month, day: day - mo.start + 1, leap: mo.leap };
    }
  }
  return null;
}

// 음력 → 양력 { y, m, d }
export function lunarToSolar(lunarYear, month, day, leap) {
  // 1~10월은 lunarMonths(lunarYear), 11·12월은 lunarMonths(lunarYear + 1)에 들어 있음
  var months = lunarMonths(month >= 11 ? lunarYear + 1 : lunarYear);
  for (var i = 0; i < months.length; i++) {
    var mo = months[i];
    if (mo.month === month && !!mo.leap === !!leap && mo.lunarYear === lunarYear) {
      return jdnToYmd(mo.start + day - 1);
    }
  }
  return null;
}

// ───────────────────── 24절기 ─────────────────────

var TERM_NAMES = ['춘분', '청명', '곡우', '입하', '소만', '망종', '하지', '소서', '대서', '입추', '처서', '백로',
  '추분', '한로', '상강', '입동', '소설', '대설', '동지', '소한', '대한', '입춘', '우수', '경칩'];

// 해당 연도(양력)의 24절기: [{ y, m, d, name, angle }]
export function solarTerms(year) {
  var out = [];
  for (var i = 0; i < 24; i++) {
    var angle = i * 15;
    var date = jdnToYmd(kstDay(solarTermJd(year, angle)));
    if (date.y === year) out.push({ y: date.y, m: date.m, d: date.d, name: TERM_NAMES[i], angle: angle });
  }
  out.sort(function (a, b) { return a.m - b.m || a.d - b.d; });
  return out;
}
