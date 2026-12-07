// 추가 질문 답 고르기 (lib/answers.js): 별점 4~5점은 가장 좋은 답, 3점 이하는 중간 답, 모르면 고르지 않는다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { optionTone, chooseAnswer } from '../lib/answers.js';

const pick = (labels, rating, q) => {
  const i = chooseAnswer(labels, rating, q);
  return i < 0 ? null : labels[i];
};

test('선택지 글자의 좋고 나쁨: 나쁜 말이 좋은 낱말을 품어도 헷갈리지 않는다', () => {
  const cases = {
    '편해요': 1, '불편해요': -1, '불편함 없어요': 1, '조금 불편해요': -1,
    '잘 맞아요': 1, '딱 맞아요': 1, '안 맞아요': -1, '잘 안 맞아요': -1, '작아요': -1, '생각보다 커요': -1,
    '화면과 같아요': 1, '화면보다 밝아요': -1, '화면보다 어두워요': -1,
    '적당해요': 1, '너무 달아요': -1, '덜 달아요': -1, '달아요': 1,
    '빨라요': 1, '느려요': -1, '보통이에요': 0, '나쁘지 않아요': 0, '그저 그래요': 0,
    '맛있어요': 1, '맛없어요': -1, '별로예요': -1, '좋아요': 1, '안 좋아요': -1, '좋지 않아요': -1,
    '아주 만족해요': 2, '만족해요': 1, '불만족해요': -1, '최고예요': 2,
    '비싸요': -1, '저렴해요': 1, '추천해요': 1, '비추천해요': -2,
    '냄새 없어요': 1, '꼼꼼해요': 1, '향이 은은해요': 1, '너무 좋아요': 2,
    'S': null, 'M': null, '본인 사용': null, '선물용': null, '': null,
  };
  for (const [label, want] of Object.entries(cases)) assert.equal(optionTone(label), want, label);
});

test('없을수록·셀수록 좋은 것을 묻는 질문은 질문 글자를 보고 판단한다', () => {
  assert.equal(optionTone('없어요', '자극은 어떤가요?'), 1);
  assert.equal(optionTone('있어요', '자극은 어떤가요?'), -1);
  assert.equal(optionTone('안 나요', '냄새는 어떤가요?'), 1);
  assert.equal(optionTone('많이 나요', '냄새는 어떤가요?'), -1);
  assert.equal(optionTone('강해요', '흡입력은 어떤가요?'), 1);
  assert.equal(optionTone('약해요', '흡입력은 어떤가요?'), -1);
  assert.equal(optionTone('오래가요', '지속력은 어떤가요?'), 1);
});

test('별점 5점: 가장 좋은 뜻의 답을 고른다 (자리가 가운데여도)', () => {
  assert.equal(pick(['편해요', '보통이에요', '불편해요'], 5), '편해요');
  assert.equal(pick(['작아요', '잘 맞아요', '커요'], 5), '잘 맞아요');
  assert.equal(pick(['화면보다 밝아요', '화면과 같아요', '화면보다 어두워요'], 5), '화면과 같아요');
  assert.equal(pick(['너무 달아요', '적당해요', '덜 달아요'], 5), '적당해요');
  assert.equal(pick(['느려요', '보통이에요', '빨라요'], 5), '빨라요');
  assert.equal(pick(['만족해요', '아주 만족해요', '보통이에요', '불만족해요'], 5), '아주 만족해요');
  assert.equal(pick(['있어요', '보통이에요', '없어요'], 5, '자극은 어떤가요?'), '없어요');
  assert.equal(pick(['강해요', '보통이에요', '약해요'], 5, '흡입력은 어떤가요?'), '강해요');
});

test('별점 4점: 좋은 답을 고르되, 아주 좋음과 좋음이 같이 있으면 좋음', () => {
  assert.equal(pick(['아주 만족해요', '만족해요', '보통이에요', '불만족해요'], 4), '만족해요');
  assert.equal(pick(['맛있어요', '보통이에요', '별로예요'], 4), '맛있어요');
  assert.equal(pick(['최고예요', '별로예요'], 4), '최고예요');
});

test('별점 3점 이하: 중간 답을 고르고, 중간 답이 없으면 3점만 무난하게 좋은 답', () => {
  assert.equal(pick(['편해요', '보통이에요', '불편해요'], 3), '보통이에요');
  assert.equal(pick(['맛있어요', '보통이에요', '별로예요'], 1), '보통이에요');
  assert.equal(pick(['좋아요', '나쁘지 않아요', '별로예요'], 2), '나쁘지 않아요');
  assert.equal(pick(['작아요', '잘 맞아요', '커요'], 3), '잘 맞아요');
  assert.equal(pick(['작아요', '잘 맞아요', '커요'], 2), null, '무엇이 나빴는지 모르니 고르지 않는다');
});

test('실제 네이버 화장품 리뷰의 세 칸 질문: 4~5점은 가장 좋은 답, 3점 이하는 "잘모르겠어요"', () => {
  const trouble = ['별로예요', '잘모르겠어요', '아주좋아요'];
  const irritation = ['조금있었어요', '잘모르겠어요', '아주만족해요'];
  for (const r of [5, 4]) {
    assert.equal(pick(trouble, r, '트러블케어가 되었나요?'), '아주좋아요', `${r}점`);
    assert.equal(pick(irritation, r, '피부자극이 있나요?'), '아주만족해요', `${r}점`);
    assert.equal(pick(['건조해요', '보통이에요', '촉촉해요'], r, '촉촉함은 어떤가요?'), '촉촉해요', `${r}점`);
  }
  for (const r of [3, 2, 1]) {
    assert.equal(pick(trouble, r, '트러블케어가 되었나요?'), '잘모르겠어요', `${r}점`);
    // '조금 있었어요'도 중간이지만, 겪지 않은 자극을 지어내지 않게 '잘모르겠어요'
    assert.equal(pick(irritation, r, '피부자극이 있나요?'), '잘모르겠어요', `${r}점`);
  }
});

test('좋은 답이 여럿이면 질문이 묻는 말이 든 답을 고른다 (촉촉함 → 적당해요보다 촉촉해요)', () => {
  assert.equal(pick(['건조해요', '적당해요', '촉촉해요'], 5, '촉촉함은 어떤가요?'), '촉촉해요');
  assert.equal(pick(['건조해요', '적당해요', '촉촉해요'], 5, '제품의 촉촉함은 어떤가요?'), '촉촉해요');
  assert.equal(pick(['화면과 같아요', '비슷해요', '달라요'], 5, '색상은 어떤가요?'), '화면과 같아요', '겹치는 말이 없으면 앞의 것');
});

test('"트러블케어"처럼 줄여 주는지 묻는 질문은 "없어요"를 좋은 답으로 보지 않는다', () => {
  assert.equal(optionTone('없어요', '피부자극이 있나요?'), 1);
  assert.equal(optionTone('없어요', '트러블케어가 되었나요?'), null);
  assert.equal(optionTone('아주좋아요', '트러블케어가 되었나요?'), 2);
});

test('좋고 나쁨을 알 수 없는 질문은 고르지 않는다', () => {
  assert.equal(pick(['S', 'M', 'L'], 5), null);
  assert.equal(pick(['본인 사용', '선물용'], 5), null);
  assert.equal(pick(['보통이에요'], 5), null, '좋은 답도 나쁜 답도 없으면 고르지 않는다');
  assert.equal(pick([], 5), null);
  assert.equal(pick(['좋아요'], 0), null, '별점이 없으면 고르지 않는다');
});

test('점수로 된 선택지(배송 별점 등)는 고른 별점과 같은 점수', () => {
  assert.equal(pick(['1점', '2점', '3점', '4점', '5점'], 4), '4점');
  assert.equal(pick(['별점 5점', '별점 4점', '별점 3점'], 2), '별점 3점', '없으면 가장 가까운 점수');
});
