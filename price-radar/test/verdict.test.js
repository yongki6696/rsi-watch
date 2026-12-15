// 평소 가격·30일 최저가 계산 (서버와 화면이 같이 쓰는 public/verdict.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { priceStats, verdict, verdictText, DAY } from '../public/verdict.js';

const NOW = Date.UTC(2026, 11, 15, 3, 0, 0);
const ago = (d) => NOW - d * DAY;

test('평소 가격은 머문 시간만큼 무게를 준 평균이다', () => {
  // 10일 동안 10,000원, 마지막 하루만 8,000원 → 평균은 8,000원이 아니라 10,000원에 가깝다
  const st = priceStats([{ t: ago(11), p: 10000 }, { t: ago(1), p: 8000 }], NOW);
  assert.equal(st.avg, Math.round((10000 * 10 + 8000 * 1) / 11));
  assert.equal(st.since, ago(11));
  assert.equal(st.low30, 8000);
  assert.equal(st.high30, 10000);
});

test('90일보다 오래된 기록은 기간을 시작할 때의 가격으로만 쓴다', () => {
  const st = priceStats([{ t: ago(200), p: 50000 }, { t: ago(45), p: 10000 }], NOW);
  // 90일 전부터 45일 전까지 50,000원, 그 뒤 10,000원
  assert.equal(st.since, ago(90));
  assert.equal(st.avg, 30000);
  // 30일 최저·최고에는 30일 전에 이미 바뀐 50,000원이 들어가지 않는다
  assert.equal(st.low30, 10000);
  assert.equal(st.high30, 10000);
});

test('30일 전에 시작된 가격은 30일 최저·최고에 들어간다', () => {
  const st = priceStats([{ t: ago(40), p: 9000 }, { t: ago(20), p: 12000 }, { t: ago(5), p: 11000 }], NOW);
  assert.equal(st.low30, 9000, '30일 전 그날의 가격(9,000원)도 30일 안의 가격');
  assert.equal(st.high30, 12000);
});

test('지금 시각의 새 가격은 최저가에는 들어가고 평균에는 들어가지 않는다', () => {
  const pts = [{ t: ago(10), p: 10000 }, { t: NOW, p: 7000 }];
  const after = priceStats(pts, NOW);
  assert.equal(after.avg, 10000);
  assert.equal(after.low30, 7000);
  const before = priceStats(pts.filter((x) => x.t < NOW), NOW);
  assert.equal(before.low30, 10000);
  assert.deepEqual(priceStats([], NOW), { avg: null, low30: null, high30: null, since: null });
});

test('지금 사도 될까: 기록이 짧으면 판단하지 않고, 평소와 견줘 싸다/평소/비싸다', () => {
  const ps = (days, extra = {}) => ({ avg: 10000, low30: 9000, high30: 11000, since: NOW - days * DAY, at: NOW, ...extra });
  assert.deepEqual(verdict(9000, ps(2)), { level: 'young', days: 2 });
  assert.equal(verdict(null, ps(10)), null);
  assert.equal(verdict(9000, null), null);
  const cheap = verdict(8800, ps(10));
  assert.equal(cheap.level, 'cheap');
  assert.equal(cheap.pct, -12);
  assert.equal(verdictText(cheap), '평소보다 12% 저렴');
  assert.equal(cheap.atLow30, false, '기록이 30일이 안 되면 30일 최저라고 하지 않는다');
  assert.equal(verdictText(verdict(10150, ps(10))), '평소 가격');
  assert.equal(verdictText(verdict(10800, ps(10))), '평소보다 8% 비쌈');
  const low = verdict(8900, ps(40));
  assert.equal(low.atLow30, true);
  assert.equal(verdict(9000, ps(40, { low30: 9000, high30: 9000 })).atLow30, false, '30일 동안 가격이 그대로면 최저가 알림이 아니다');
});
