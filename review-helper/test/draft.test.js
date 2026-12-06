import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDraft, tidyMemo, tagLabels, TAGS, OPPOSITE, RATING_LABELS } from '../lib/draft.js';

test('별점·태그·메모로 글을 만든다', () => {
  const d = buildDraft({ rating: 5, tags: ['fast', 'tasty'], memo: '아이가 잘 먹어요', seed: 7 });
  assert.ok(d.text.length >= 20);
  assert.match(d.text, /아이가 잘 먹어요\./);
  assert.match(d.text, /(빨|금방|빨리)/);
  assert.match(d.text, /맛있/);
  assert.ok(d.summary.length > 0 && d.summary.length <= 25);
});

test('같은 시드면 같은 글, 다른 시드면 다른 글이 나올 수 있다', () => {
  const a = buildDraft({ rating: 4, tags: ['quality', 'value'], seed: 1 });
  const b = buildDraft({ rating: 4, tags: ['quality', 'value'], seed: 1 });
  assert.deepEqual(a, b);
  const texts = new Set(Array.from({ length: 20 }, (_, i) => buildDraft({ rating: 4, tags: ['quality', 'value'], seed: i + 1 }).text));
  assert.ok(texts.size > 1);
});

test('고른 것만 쓴다: 태그도 메모도 없으면 별점 문장만', () => {
  const d = buildDraft({ rating: 3, seed: 3 });
  for (const t of TAGS) for (const line of t.lines) assert.ok(!d.text.includes(line), `안 고른 태그 문장: ${line}`);
  assert.ok(d.text.length >= 20);
});

test('한 번에 여러 개를 올릴 때: 별점만 있어도 글이 여러 가지로 나온다', () => {
  const texts = Array.from({ length: 12 }, (_, i) => buildDraft({ rating: 5, seed: 1000 + i * 7919 }).text);
  assert.ok(new Set(texts).size >= 4, texts.join(' / '));
  for (const t of texts) {
    assert.ok(t.length >= 20, t);
    for (const tag of TAGS) for (const line of tag.lines) assert.ok(!t.includes(line), `안 고른 태그 문장: ${line}`);
  }
});

test('낮은 별점은 아쉬운 점부터, 좋은 점은 "그래도"로 잇는다', () => {
  const d = buildDraft({ rating: 2, tags: ['slow', 'design'], seed: 5 });
  const iBad = d.text.search(/(배송이 생각보다|배송이 조금 늦)/);
  const iGood = d.text.search(/디자인/);
  assert.ok(iBad >= 0 && iGood > iBad);
  assert.match(d.text, /그래도 디자인/);
});

test('높은 별점의 아쉬운 점은 "다만"으로 잇는다', () => {
  const d = buildDraft({ rating: 5, tags: ['quality', 'pricey'], seed: 9 });
  assert.match(d.text, /다만 가격/);
});

test('별점은 1~5로 맞추고, 재구매·추천은 끝에 온다', () => {
  const d = buildDraft({ rating: 9, tags: ['recommend', 'fast'], seed: 2 });
  assert.ok(/(추천)/.test(d.text.split(' ').slice(-3).join(' ')));
  const low = buildDraft({ rating: 0, seed: 2 });
  assert.ok(low.text.length >= 20);
});

test('한줄 요약: 별점과 같은 방향의 태그 두 개, 길면 별점 문구', () => {
  assert.equal(buildDraft({ rating: 5, tags: ['fast', 'tasty'], seed: 1 }).summary, '배송 빠르고 맛있어요');
  assert.equal(buildDraft({ rating: 2, tags: ['slow', 'design'], seed: 1 }).summary, '배송이 느려요');
  assert.equal(buildDraft({ rating: 4, memo: '생각보다 커요', seed: 1 }).summary, '생각보다 커요');
  assert.equal(buildDraft({ rating: 4, memo: '아주 길게 쓴 메모라서 한줄 요약으로 쓰기에는 너무 길어요 정말로', seed: 1 }).summary, '만족해요');
});

test('한달사용 리뷰: 한 달이 지난 지금의 느낌으로 시작하고, 처음 리뷰에는 한 달 이야기가 없다', () => {
  for (let rating = 1; rating <= 5; rating++) {
    for (let seed = 1; seed <= 40; seed++) {
      const m = buildDraft({ rating, month: true, seed });
      assert.match(m.text, /^(구매하고 )?한 달/, `${rating}점: ${m.text}`);
      assert.ok(m.text.length >= 20, m.text);
      assert.ok(!m.text.includes('잘 받았'), `한 달 뒤에 '잘 받았습니다'는 어색하다: ${m.text}`);
      const d = buildDraft({ rating, seed });
      assert.ok(!/한 달/.test(d.text), `${rating}점: ${d.text}`);
    }
  }
  // 나머지(태그·메모·요약)는 처음 리뷰와 같다
  const m = buildDraft({ rating: 5, tags: ['fast', 'tasty'], memo: '아이가 잘 먹어요', month: true, seed: 7 });
  assert.match(m.text, /아이가 잘 먹어요\./);
  assert.equal(m.summary, buildDraft({ rating: 5, tags: ['fast', 'tasty'], memo: '아이가 잘 먹어요', seed: 7 }).summary);
});

test('메모 다듬기와 태그 이름', () => {
  assert.equal(tidyMemo('  잘   쓰고 있어요 '), '잘 쓰고 있어요.');
  assert.equal(tidyMemo('좋아요!'), '좋아요!');
  assert.equal(tidyMemo(''), '');
  assert.deepEqual(tagLabels(['fast', 'slow', 'nope'], 'good'), ['배송이 빨라요']);
});

test('반대 태그 짝은 서로를 가리키고, 좋은 점과 아쉬운 점 사이에만 있다', () => {
  const byId = new Map(TAGS.map((t) => [t.id, t]));
  for (const [a, b] of OPPOSITE) {
    assert.equal(OPPOSITE.get(b), a);
    assert.notEqual(byId.get(a).group, byId.get(b).group);
  }
  assert.deepEqual(Object.keys(RATING_LABELS), ['1', '2', '3', '4', '5']);
});
