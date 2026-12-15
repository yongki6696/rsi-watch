// 내 알림 목록 묶기 (public/lib.js 의 groupByChange)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groupByChange } from '../public/lib.js';

const w = (id, price, prevPrice, changedAt) => ({ id, price, prevPrice, changedAt });

test('내 알림: 가격이 바뀐 상품은 위로 (최근에 바뀐 순), 나머지는 추가한 순서 그대로', () => {
  const items = [
    w(1, 10000, null, null),   // 변동 없음
    w(2, 9000, 10000, 300),    // 내림, 조금 전에 바뀜
    w(3, null, null, null),    // 아직 가격 확인 전
    w(4, 12000, 11000, 100),   // 오름, 오래전에 바뀜
    w(5, 5000, null, null),    // 변동 없음
    w(6, 7000, 8000, 500),     // 내림, 가장 최근에 바뀜
    w(7, null, 8000, 900),     // 지금 가격을 모르면 변동으로 치지 않는다
  ];
  const { moved, still } = groupByChange(items);
  assert.deepEqual(moved.map((x) => x.id), [6, 2, 4]);
  assert.deepEqual(still.map((x) => x.id), [1, 3, 5, 7]);
  assert.deepEqual(items.map((x) => x.id), [1, 2, 3, 4, 5, 6, 7], '받은 목록 순서는 건드리지 않는다');
});

test('내 알림: 바뀐 상품이 없거나 목록이 비어 있어도 그대로', () => {
  assert.deepEqual(groupByChange([]), { moved: [], still: [] });
  const { moved, still } = groupByChange([w(1, 100, null, null), w(2, 200, null, null)]);
  assert.deepEqual(moved, []);
  assert.deepEqual(still.map((x) => x.id), [1, 2]);
});
