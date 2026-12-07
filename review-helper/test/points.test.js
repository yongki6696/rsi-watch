// 적립 포인트 세기 (lib/points.js): 작성 화면 안내·등록 뒤 알림의 금액을 읽고, 못 읽으면 적립 표시가 있던 상품만 기본 50원으로 어림한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { textPointsFromGuide, earnedPointsFromText, itemPoints, pointsSummary, won, BASE_TEXT_POINTS } from '../lib/points.js';

test('작성 화면 안내에서 텍스트 리뷰 금액을 읽는다 (포토·동영상 금액과 헷갈리지 않는다)', () => {
  assert.equal(textPointsFromGuide('포토/동영상 리뷰 150원 · 텍스트 리뷰 50원 적립'), 50);
  assert.equal(textPointsFromGuide('텍스트 리뷰 작성 시 50P, 포토 리뷰 작성 시 150P'), 50);
  assert.equal(textPointsFromGuide('일반 리뷰(+50원) / 포토 리뷰(+150원)'), 50);
  assert.equal(textPointsFromGuide('텍스트 50원 | 포토·동영상 150원'), 50);
  assert.equal(textPointsFromGuide('텍스트리뷰\n1,000원\n적립'), 1000);
  assert.equal(textPointsFromGuide('텍스트 리뷰는 정성껏 써 주세요. 포토 리뷰 150원'), 0, '포토 리뷰 금액을 텍스트 금액으로 읽지 않는다');
  assert.equal(textPointsFromGuide('일반 배송 3,000원'), 0, "'일반'만으로는 리뷰 안내가 아니다");
  assert.equal(textPointsFromGuide('텍스트 리뷰는 최소 10자 이상'), 0);
  assert.equal(textPointsFromGuide('사진/동영상 첨부 시 최대 150원 적립'), 0);
  assert.equal(textPointsFromGuide(''), 0);
});

test('한달사용 리뷰는 한달 텍스트 리뷰 금액을 먼저 쓰고, 처음 리뷰는 한달 금액을 쓰지 않는다', () => {
  const guide = '텍스트 리뷰 50원 · 포토 리뷰 150원 · 한달사용 텍스트 리뷰 100원 · 한달사용 포토 리뷰 300원';
  assert.equal(textPointsFromGuide(guide, true), 100);
  assert.equal(textPointsFromGuide(guide, false), 50);
  assert.equal(textPointsFromGuide('텍스트 리뷰 50원', true), 50, '한달 금액이 따로 없으면 텍스트 리뷰 금액');
  assert.equal(textPointsFromGuide('한달사용 텍스트 리뷰 100원', false), 0);
});

test('등록 뒤 알림에서 받는 금액을 읽고, 권하는 말이나 등록 전부터 있던 안내는 세지 않는다', () => {
  assert.equal(earnedPointsFromText('리뷰가 등록되었습니다. 50원이 적립될 예정이에요.'), 50);
  assert.equal(earnedPointsFromText('네이버페이 포인트 50원 지급 예정'), 50);
  assert.equal(earnedPointsFromText('적립 예정 금액: 1,150원'), 1150);
  assert.equal(earnedPointsFromText('50P 적립 완료!'), 50);
  assert.equal(earnedPointsFromText('포토 리뷰로 바꾸면 최대 150원 적립'), 0);
  assert.equal(earnedPointsFromText('사진을 올리면 100원 더 받을 수 있어요'), 0);
  assert.equal(earnedPointsFromText('리뷰가 등록되었습니다.'), 0);
  const before = '포토/동영상 리뷰 150원 · 텍스트 리뷰 50원 적립';
  assert.equal(earnedPointsFromText(`${before} 리뷰가 등록되었습니다.`, before), 0, '작성 화면의 안내가 남아 있을 뿐');
  assert.equal(earnedPointsFromText(`${before} 등록 완료! 50원이 적립돼요`, before), 50);
});

test('상품마다: 등록 알림 → 작성 화면 안내 → (적립 표시가 있던 상품만) 기본 금액 어림', () => {
  assert.deepEqual(itemPoints({ gotPts: 70, textPts: 50, maxPts: 150 }), { amount: 70, how: 'site' });
  assert.deepEqual(itemPoints({ textPts: 50, maxPts: 150 }), { amount: 50, how: 'guide' });
  assert.deepEqual(itemPoints({ maxPts: 1150 }), { amount: BASE_TEXT_POINTS, how: 'guess' });
  assert.deepEqual(itemPoints({ maxPts: 30 }), { amount: 30, how: 'guess' }, '버튼의 최대 금액보다 많게 세지 않는다');
  assert.deepEqual(itemPoints({}), { amount: 0, how: 'none' }, '적립 표시가 없던 상품은 세지 않는다');
});

test('합계와 금액 쓰기', () => {
  const s = pointsSummary([{ gotPts: 50 }, { textPts: 50, maxPts: 150 }, { maxPts: 300 }, {}]);
  assert.deepEqual(s, { total: 150, read: 2, guessed: 1, unknown: 1 });
  assert.deepEqual(pointsSummary([]), { total: 0, read: 0, guessed: 0, unknown: 0 });
  assert.equal(won(550), '550원');
  assert.equal(won(1150), '1,150원');
  assert.equal(won(1234567), '1,234,567원');
});
