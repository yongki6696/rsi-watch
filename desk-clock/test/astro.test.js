import test from 'node:test';
import assert from 'node:assert/strict';
import {
  newMoonJDE, solarToLunar, lunarToSolar, sunTimes, sunPosition, subsolarPoint,
  solarTerms, moonIllumination, ymdToJdn, jdnToYmd
} from '../public/js/astro.js';

process.env.TZ = 'Asia/Seoul';

const SEOUL = { lat: 37.5665, lon: 126.978 };

function hm(date) {
  const d = new Date(date.getTime() + 9 * 3600000); // KST
  return d.getUTCHours() * 60 + d.getUTCMinutes() + d.getUTCSeconds() / 60;
}

function ymd(o) {
  return `${o.y}-${String(o.m).padStart(2, '0')}-${String(o.d).padStart(2, '0')}`;
}

test('Meeus 예제 49.a: 1977년 2월 합삭', () => {
  assert.ok(Math.abs(newMoonJDE(-283) - 2443192.65118) < 0.0002);
});

test('율리우스일 수 변환 왕복', () => {
  assert.equal(ymdToJdn(2000, 1, 1), 2451545);
  for (const j of [2451545, 2461375, 2470000]) {
    const t = jdnToYmd(j);
    assert.equal(ymdToJdn(t.y, t.m, t.d), j);
  }
});

test('설날 2020~2035 (한국 기준, 2027·2028은 중국과 하루 다름)', () => {
  const seollal = {
    2020: '2020-01-25', 2021: '2021-02-12', 2022: '2022-02-01', 2023: '2023-01-22',
    2024: '2024-02-10', 2025: '2025-01-29', 2026: '2026-02-17', 2027: '2027-02-07',
    2028: '2028-01-27', 2029: '2029-02-13', 2030: '2030-02-03', 2031: '2031-01-23',
    2032: '2032-02-11', 2033: '2033-01-31', 2034: '2034-02-19', 2035: '2035-02-08'
  };
  for (const [y, want] of Object.entries(seollal)) {
    assert.equal(ymd(lunarToSolar(+y, 1, 1, false)), want, `설날 ${y}`);
  }
});

test('추석 2020~2030', () => {
  const chuseok = {
    2020: '2020-10-01', 2021: '2021-09-21', 2022: '2022-09-10', 2023: '2023-09-29',
    2024: '2024-09-17', 2025: '2025-10-06', 2026: '2026-09-25', 2027: '2027-09-15',
    2028: '2028-10-03', 2029: '2029-09-22', 2030: '2030-09-12'
  };
  for (const [y, want] of Object.entries(chuseok)) {
    assert.equal(ymd(lunarToSolar(+y, 8, 15, false)), want, `추석 ${y}`);
  }
});

test('부처님오신날 2020~2028', () => {
  const buddha = {
    2020: '2020-04-30', 2021: '2021-05-19', 2022: '2022-05-08', 2023: '2023-05-27',
    2024: '2024-05-15', 2025: '2025-05-05', 2026: '2026-05-24', 2027: '2027-05-13',
    2028: '2028-05-02'
  };
  for (const [y, want] of Object.entries(buddha)) {
    assert.equal(ymd(lunarToSolar(+y, 4, 8, false)), want, `부처님오신날 ${y}`);
  }
});

test('윤달 (2020 윤4월, 2023 윤2월, 2025 윤6월)', () => {
  assert.deepEqual(solarToLunar(2020, 5, 23), { year: 2020, month: 4, day: 1, leap: true });
  assert.deepEqual(solarToLunar(2023, 3, 22), { year: 2023, month: 2, day: 1, leap: true });
  assert.deepEqual(solarToLunar(2025, 7, 25), { year: 2025, month: 6, day: 1, leap: true });
  assert.deepEqual(solarToLunar(2025, 8, 23), { year: 2025, month: 7, day: 1, leap: false });
});

test('음력 왕복 변환 (2024~2030 매일)', () => {
  let j = ymdToJdn(2024, 1, 1);
  const end = ymdToJdn(2030, 12, 31);
  for (; j <= end; j++) {
    const s = jdnToYmd(j);
    const l = solarToLunar(s.y, s.m, s.d);
    assert.ok(l && l.day >= 1 && l.day <= 30, `음력 일자 ${ymd(s)}`);
    assert.equal(ymd(lunarToSolar(l.year, l.month, l.day, l.leap)), ymd(s));
  }
});

test('설날 전날은 음력 12월 말일', () => {
  const l = solarToLunar(2026, 2, 16);
  assert.equal(l.month, 12);
  assert.ok(l.day === 29 || l.day === 30);
  assert.equal(l.year, 2025);
});

test('서울 일출·일몰 (한국천문연구원 값과 ±2분)', () => {
  const cases = [
    // [날짜, 일출, 일몰]
    [new Date(2026, 5, 21), 5 * 60 + 11, 19 * 60 + 57],
    [new Date(2026, 11, 22), 7 * 60 + 43, 17 * 60 + 17],
    [new Date(2026, 10, 30), 7 * 60 + 25, 17 * 60 + 14]
  ];
  for (const [d, rise, set] of cases) {
    const t = sunTimes(d, SEOUL.lat, SEOUL.lon);
    assert.ok(Math.abs(hm(t.sunrise) - rise) <= 2, `일출 ${d.toDateString()}: ${hm(t.sunrise).toFixed(1)}`);
    assert.ok(Math.abs(hm(t.sunset) - set) <= 2, `일몰 ${d.toDateString()}: ${hm(t.sunset).toFixed(1)}`);
    assert.ok(t.civilDawn < t.sunrise && t.sunset < t.civilDusk);
  }
});

test('태양 위치: 남중 시 남쪽, 아침엔 동쪽, 저녁엔 서쪽', () => {
  const t = sunTimes(new Date(2026, 10, 30), SEOUL.lat, SEOUL.lon);
  const noon = sunPosition(t.solarNoon, SEOUL.lat, SEOUL.lon);
  assert.ok(Math.abs(noon.azimuth - 180) < 0.5);
  assert.ok(noon.altitude > 29 && noon.altitude < 31); // 90 - 37.57 - 21.7
  const morning = sunPosition(new Date(t.sunrise.getTime() + 3600000), SEOUL.lat, SEOUL.lon);
  assert.ok(morning.azimuth > 100 && morning.azimuth < 140);
  const rise = sunPosition(t.sunrise, SEOUL.lat, SEOUL.lon);
  assert.ok(Math.abs(rise.apparentAltitude + 0.27) < 0.15); // 윗가장자리가 지평선(중심은 반지름만큼 아래)
});

test('태양 바로 아래 지점: 한국 정오엔 경도 약 127°', () => {
  const t = sunTimes(new Date(2026, 10, 30), SEOUL.lat, SEOUL.lon);
  const p = subsolarPoint(t.solarNoon);
  assert.ok(Math.abs(p.lon - SEOUL.lon) < 0.3);
  assert.ok(p.lat < -21 && p.lat > -22.5);
});

test('24절기 2026', () => {
  const terms = Object.fromEntries(solarTerms(2026).map((t) => [t.name, ymd(t)]));
  assert.equal(Object.keys(terms).length, 24);
  assert.equal(terms['입춘'], '2026-02-04');
  assert.equal(terms['하지'], '2026-06-21');
  assert.equal(terms['추분'], '2026-09-23');
  assert.equal(terms['소설'], '2026-11-22');
  assert.equal(terms['대설'], '2026-12-07');
  assert.equal(terms['동지'], '2026-12-22');
});

test('달 위상: 2026-11-24 보름 근처, 2026-11-09 삭 근처', () => {
  const full = moonIllumination(new Date('2026-11-24T14:53:00Z'));
  assert.ok(full.fraction > 0.98, `full ${full.fraction}`);
  const nm = moonIllumination(new Date('2026-11-09T07:02:00Z'));
  assert.ok(nm.fraction < 0.02, `new ${nm.fraction}`);
});
