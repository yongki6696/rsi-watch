// 사용자가 고른 별점·태그·메모로 리뷰 문장을 만든다 (인터넷 연결 없이 동작).
// 원칙: 사용자가 고르거나 쓴 내용만 문장으로 옮긴다. 써 보지 않은 기능이나 경험은 지어내지 않는다.
import { seededRandom, norm } from './pure.js';

export const TAGS = [
  // 좋았던 점
  { id: 'fast', group: 'good', label: '배송이 빨라요', short: '배송 빠르고', lines: ['배송이 정말 빨라서 좋았어요.', '주문하고 금방 받아볼 수 있었어요.', '생각보다 빨리 도착했어요.'] },
  { id: 'pack', group: 'good', label: '포장이 꼼꼼해요', short: '포장 꼼꼼하고', lines: ['포장이 꼼꼼하게 되어 있어서 안심됐어요.', '꼼꼼하게 포장돼서 깨끗한 상태로 받았어요.'] },
  { id: 'value', group: 'good', label: '가성비 좋아요', short: '가성비 좋고', lines: ['가격 대비 만족도가 높아요.', '이 가격이면 충분히 만족스러워요.'] },
  { id: 'quality', group: 'good', label: '품질이 좋아요', short: '품질 좋고', lines: ['품질이 생각보다 좋아요.', '품질이 기대 이상이에요.'] },
  { id: 'asdesc', group: 'good', label: '설명과 같아요', short: '설명과 같고', lines: ['상품 설명과 똑같이 왔어요.', '설명에 나온 그대로라 만족해요.'] },
  { id: 'design', group: 'good', label: '디자인이 예뻐요', short: '디자인 예쁘고', lines: ['디자인이 예뻐서 마음에 들어요.', '디자인이 정말 예뻐요.'] },
  { id: 'size', group: 'good', label: '사이즈가 잘 맞아요', short: '사이즈 잘 맞고', lines: ['사이즈가 딱 잘 맞아요.', '사이즈가 잘 맞아서 좋아요.'] },
  { id: 'tasty', group: 'good', label: '맛있어요', short: '맛있고', lines: ['맛있어요.', '정말 맛있게 먹었어요.'] },
  { id: 'fresh', group: 'good', label: '신선해요', short: '신선하고', lines: ['신선한 상태로 받았어요.', '받아 보니 신선해요.'] },
  { id: 'easy', group: 'good', label: '사용이 편해요', short: '쓰기 편하고', lines: ['사용하기 편해요.', '쓰기 편해서 좋아요.'] },
  { id: 'rebuy', group: 'good', label: '재구매할게요', short: '재구매 의사 있고', lines: ['다음에 또 구매할게요.', '재구매 의사 있어요.'], closing: true },
  { id: 'recommend', group: 'good', label: '추천해요', short: '추천하고 싶고', lines: ['주변에도 추천하고 싶어요.', '고민하시는 분들께 추천드려요.'], closing: true },
  // 아쉬운 점
  { id: 'slow', group: 'bad', label: '배송이 느려요', short: '배송이 늦었고', lines: ['배송이 생각보다 오래 걸렸어요.', '배송이 조금 늦었어요.'] },
  { id: 'packbad', group: 'bad', label: '포장이 아쉬워요', short: '포장이 아쉽고', lines: ['포장이 조금 아쉬웠어요.', '포장 상태가 아쉬웠어요.'] },
  { id: 'qualitybad', group: 'bad', label: '품질이 아쉬워요', short: '품질이 아쉽고', lines: ['품질은 조금 아쉬워요.', '품질이 기대보다 아쉬웠어요.'] },
  { id: 'diff', group: 'bad', label: '설명과 달라요', short: '설명과 다르고', lines: ['상품 설명과 조금 달랐어요.', '설명과 다른 부분이 있었어요.'] },
  { id: 'sizebad', group: 'bad', label: '사이즈가 안 맞아요', short: '사이즈가 안 맞고', lines: ['사이즈가 잘 안 맞았어요.', '사이즈가 생각과 달랐어요.'] },
  { id: 'smell', group: 'bad', label: '냄새가 나요', short: '냄새가 나고', lines: ['냄새가 조금 나요.', '냄새가 좀 나는 편이에요.'] },
  { id: 'pricey', group: 'bad', label: '가격이 비싸요', short: '가격이 비싸고', lines: ['가격이 조금 비싼 편이에요.', '가격이 아쉬워요.'] },
  { id: 'norebuy', group: 'bad', label: '재구매는 글쎄요', short: '재구매는 글쎄요', lines: ['재구매는 고민해 볼 것 같아요.', '재구매는 잘 모르겠어요.'], closing: true },
];

const TAG_BY_ID = new Map(TAGS.map((t) => [t.id, t]));

// 함께 고르면 서로 말이 안 맞는 짝 (화면에서 하나를 고르면 다른 하나는 풀린다)
export const OPPOSITE = new Map([
  ['fast', 'slow'], ['pack', 'packbad'], ['value', 'pricey'], ['quality', 'qualitybad'],
  ['asdesc', 'diff'], ['size', 'sizebad'], ['rebuy', 'norebuy'],
].flatMap(([a, b]) => [[a, b], [b, a]]));

export const RATING_LABELS = { 1: '별로예요', 2: '그저 그래요', 3: '보통이에요', 4: '좋아요', 5: '최고예요' };

// 한 번에 여러 개를 올릴 때 글이 똑같아 보이지 않도록 별점 문장을 여러 가지로 둔다.
// (어떤 상품에도 맞는 말만: 기능·맛·사용 경험처럼 사용자가 고르지 않은 내용은 넣지 않는다)
const OPENERS = {
  5: ['아주 만족스러운 구매였어요.', '정말 마음에 들어요.', '구매하길 잘했어요.', '받아 보고 아주 만족했어요.', '기대한 만큼 좋아요.'],
  4: ['전반적으로 만족해요.', '대체로 마음에 들어요.', '괜찮은 구매였어요.', '만족스러운 편이에요.'],
  3: ['무난한 편이에요.', '보통이에요.', '그럭저럭 괜찮아요.'],
  2: ['조금 아쉬운 구매였어요.', '기대보다는 아쉬웠어요.'],
  1: ['많이 아쉬운 구매였어요.', '기대와 달라서 실망했어요.'],
};

// 한달사용 리뷰: 처음 리뷰와 겹치지 않게, 한 달이 지난 지금의 느낌으로 시작한다 (이것도 어떤 상품에도 맞는 말만)
const MONTH_OPENERS = {
  5: ['구매하고 한 달이 지났는데 여전히 아주 만족해요.', '한 달이 지난 지금도 정말 마음에 들어요.', '한 달 지나서 봐도 구매하길 잘했어요.'],
  4: ['한 달이 지났는데 대체로 만족해요.', '한 달 지나서 봐도 괜찮은 구매였어요.', '한 달이 지난 지금도 만족스러운 편이에요.'],
  3: ['한 달이 지났는데 무난한 편이에요.', '한 달 지나서 보니 그럭저럭 괜찮아요.'],
  2: ['한 달이 지나고 보니 조금 아쉬워요.', '한 달 지나서 보니 기대보다는 아쉬웠어요.'],
  1: ['한 달이 지나고 보니 많이 아쉬워요.', '한 달 지나서 보니 기대와 달라서 실망했어요.'],
};

const CLOSERS = {
  5: ['만족합니다!', '잘 받았습니다. 감사합니다.', '좋은 상품 감사합니다.'],
  4: ['잘 받았습니다.', '만족합니다.', '좋은 상품 감사합니다.'],
  3: ['잘 받았습니다.', '참고가 되면 좋겠어요.'],
  2: ['구매에 참고하세요.'],
  1: ['구매하실 때 참고하세요.'],
};

const SUMMARY_BY_RATING = { 5: '아주 만족해요', 4: '만족해요', 3: '무난해요', 2: '조금 아쉬워요', 1: '아쉬워요' };

/** 메모를 문장으로 다듬는다: 공백 정리, 끝에 마침표. */
export function tidyMemo(memo) {
  let m = norm(memo).slice(0, 300);
  if (!m) return '';
  if (/[가-힣a-zA-Z0-9)\]]$/.test(m)) m += '.';
  return m;
}

/**
 * @param {{rating:number, tags?:string[], memo?:string, seed?:number, month?:boolean}} input
 *   month: 한달사용 리뷰 (산 지 한 달 뒤에 쓰는 리뷰)
 * @returns {{text:string, summary:string}}
 */
export function buildDraft({ rating, tags = [], memo = '', seed = 1, month = false }) {
  const r = Math.min(5, Math.max(1, Math.round(Number(rating) || 0)));
  const rand = seededRandom(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length) % arr.length];

  const chosen = [...new Set(tags)].map((id) => TAG_BY_ID.get(id)).filter(Boolean);
  const good = chosen.filter((t) => t.group === 'good' && !t.closing);
  const bad = chosen.filter((t) => t.group === 'bad' && !t.closing);
  const closingTags = chosen.filter((t) => t.closing);

  const goodLines = good.map((t) => pick(t.lines));
  const badLines = bad.map((t) => pick(t.lines));
  const parts = [pick((month ? MONTH_OPENERS : OPENERS)[r])];

  if (r >= 3) {
    parts.push(...goodLines);
    if (badLines.length) {
      if (goodLines.length || r >= 4) badLines[0] = `다만 ${badLines[0]}`;
      parts.push(...badLines);
    }
  } else {
    parts.push(...badLines);
    if (goodLines.length) {
      if (badLines.length) goodLines[0] = `그래도 ${goodLines[0]}`;
      parts.push(...goodLines);
    }
  }

  const memoLine = tidyMemo(memo);
  if (memoLine) parts.push(memoLine);

  if (closingTags.length) parts.push(...closingTags.map((t) => pick(t.lines)));
  else parts.push(pick(month ? CLOSERS[r].filter((c) => !c.startsWith('잘 받았')) : CLOSERS[r])); // 한 달 뒤에 '잘 받았습니다'는 어색하다

  let text = parts.join(' ');
  if (text.length < 20) text += ' 잘 받았습니다.';
  return { text, summary: buildSummary(r, chosen, memoLine) };
}

function buildSummary(r, chosen, memoLine) {
  // 별점과 같은 방향의 태그를 먼저 쓴다.
  const sameWay = chosen.filter((t) => (r >= 3 ? t.group === 'good' : t.group === 'bad'));
  const list = sameWay.length ? sameWay : chosen;
  let s;
  if (list.length >= 2) s = `${list[0].short} ${list[1].label}`;
  else if (list.length === 1) s = list[0].label;
  else if (memoLine && memoLine.length <= 25) s = memoLine.replace(/\.$/, '');
  else s = SUMMARY_BY_RATING[r];
  return s.length > 25 ? SUMMARY_BY_RATING[r] : s;
}

export function tagLabels(ids, group) {
  return ids.map((id) => TAG_BY_ID.get(id)).filter((t) => t && (!group || t.group === group)).map((t) => t.label);
}
