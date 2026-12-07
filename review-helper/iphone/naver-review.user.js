// ==UserScript==
// @name         네이버 리뷰 도우미
// @namespace    https://github.com/yongki6696/rsi-watch
// @version      1.3.7
// @description  네이버페이 결제내역에서 상품마다 별점만 고르면, 별점에 맞는 글을 써서 리뷰를 차례로 올려요.
// @match        *://*.naver.com/*
// @exclude      *://nid.naver.com/*
// @run-at       document-end
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.deleteValue
// @grant        GM.setClipboard
// @downloadURL  https://raw.githubusercontent.com/yongki6696/rsi-watch/claude/loving-archimedes-5z10qm/review-helper/iphone/naver-review.user.js
// @updateURL    https://raw.githubusercontent.com/yongki6696/rsi-watch/claude/loving-archimedes-5z10qm/review-helper/iphone/naver-review.user.js
// ==/UserScript==

// 이 파일은 iphone/build.mjs가 만든다. 고칠 때는 lib/·iphone/main.js를 고치고 다시 만든다.
(function () {
'use strict';

// ---------------------------------------------------------------- lib/pure.js
// 브라우저(아이폰 스크립트)에서도 그대로 쓰는 순수 함수들. import 없이 이 파일만으로 동작해야 한다.

const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 시드가 같으면 같은 순서를 내는 작은 난수 생성기 (mulberry32). */
function seededRandom(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------- lib/answers.js
// 리뷰 작성 화면의 추가 질문(예: "사이즈는 어떤가요?")에, 사용자가 고른 별점에 맞는 답을 고른다.
// 아이폰 스크립트에도 그대로 묶인다: import 없이 이 파일만으로 동작해야 한다.
//   별점 5점: 가장 좋은 뜻의 답 (예: 잘 맞아요, 화면과 같아요, 맛있어요)
//   별점 4점: 좋은 뜻의 답 ('아주 만족해요'와 '만족해요'가 같이 있으면 '만족해요')
//   별점 3점: '보통이에요' 같은 중간 답 (없으면 무난하게 좋은 답)
//   별점 1~2점: 중간 답만 (없으면 고르지 않는다: 무엇이 나빴는지는 사용자만 안다)
//   좋고 나쁨을 알 수 없는 질문(구매 목적, S·M·L 고르기 등)은 고르지 않는다 → 사용자가 직접 고른다.

const toneText = (s) => String(s == null ? '' : s).replace(/[\s.,!~·:;()[\]{}'"?…]/g, '').toLowerCase();

// 앞에서부터 차례로 보고, 먼저 맞는 것을 쓴다. 나쁜 말이 좋은 낱말을 품는 경우가 많아서 순서가 중요하다
// (불편 ⊃ 편, 안 맞아요 ⊃ 맞아요, 비싸요 ⊃ 싸요).
const TONE_RULES = [
  // '~없어요·~않아요'로 좋은 뜻이 되는 말
  [1, /(불편(함|한점|한곳)?(이|은|도)?(전혀|하나도)?없|불편하지않|아쉬(운점|움)(이|은|도)?(전혀|하나도)?없|부족(함|한점)?(이|은|도)?없|부족하지않|흠잡을데없|나무랄데없|문제(가|는|도)?없|이상(이|은|도)?없|불만(이|은|도)?없|단점(이|은|도)?없|(냄새|소음|자극|트러블|하자|흠집|얼룩|불량|파손|끈적임|보풀)(이|가|은|는|도)?(전혀|하나도|거의)?(없|안나|안남))/],
  // 중간
  [0, /(나쁘지않|그럭저럭|그저그래|그냥그래|그냥저냥|보통|무난|평범|중간|모르겠|해당없|상관없|애매|쏘쏘)/],
  // 아주 나쁨
  [-2, /(최악|매우불만|아주불만|너무불만|매우불편|아주불편|너무불편|매우별로|너무별로|불량|파손|엉망|비추|다시는|형편없)/],
  // 나쁨
  [-1, /(불편|불만|실망|별로|아쉬|안좋|좋지않|그다지|안맞|맞지않|안돼|안되|못하|못해|나빠|나쁨|나쁜|느려|느림|느린|늦어|늦음|늦게|늦은|지연|부족|모자라|비싸|냄새|흠집|얼룩|찢어|구겨|녹았|상했|맛없|불친절|부정확|흐려|흐릿|거칠|뻣뻣|추워|안달|덜|싱거|짜요|짜다|써요|떫|질겨|딱딱|시끄|무거워|건조해|불만족)/],
  // '너무 ~해요'는 좋은 말(너무 좋아요 등)이 아니면 지나치다는 뜻
  [-1, /너무(?!좋|맛있|예뻐|예쁘|이뻐|이쁘|편해|편하|편리|만족|부드러|촉촉|따뜻|신선|깔끔|빨라|빠르|저렴|귀여|든든|푸짐|알차|향긋|고소|달콤|시원|가벼|튼튼|선명|친절)/],
  // 아주 좋음
  [2, /(최고|매우만족|아주만족|정말만족|완전만족|너무만족|대만족|강력추천|적극추천|아주좋|매우좋|정말좋|너무좋|완전좋|완벽|훌륭|최상|굉장히좋|엄청좋)/],
  // 좋음
  [1, /(만족|좋아|좋음|좋습|좋은편|좋았|좋네|괜찮|편해|편함|편안|편하|편리|잘맞|딱맞|맞아요|맞음|정사이즈|적당|알맞|같아|같음|동일|똑같|일치|비슷|빨라|빠름|빠른|빠르|신속|꼼꼼|안전|튼튼|견고|맛있|신선|깔끔|깨끗|예뻐|예쁨|예쁘|이뻐|이쁘|추천|넉넉|충분|부드러|촉촉|시원|따뜻|포근|저렴|싸요|가성비|친절|정확|선명|조용|가벼|달아요|달달|달콤|고소|향긋|은은|든든|푸짐|알차|실용|유용|간편|쉬워|쉬움|쉽|귀여|탄탄|짱짱|오래)/],
  // 지나치거나 다름 (사이즈·색·두께·양 같은 질문에서 '딱 맞음'이 아닌 답)
  [-1, /(작아|작음|작은편|커요|큼|큰편|크게|길어|긴편|짧아|짧은편|끼어|낀다|헐렁|달라|다름|다른편|차이|밝아|어두워|진해|연해|옅|두꺼워|두꺼운편|얇아|얇은편|많아|적어|적음|적은편|무른|물러|뜨거|차가워|미지근)/],
];

// '자극·소음·냄새'처럼 없을수록 좋은 것을 묻는 질문: 없어요·적어요·약해요가 좋은 답이다
const LESS_IS_BETTER = /(자극|소음|냄새|끈적|부작용|트러블|이염|보풀|털빠짐|변색|누수|발열|흔들림|번짐|뭉침|당김|흡착자국|잔여감)/;
// 다만 '트러블케어가 되었나요?'처럼 그것을 줄여 주는지 묻는 질문은 아니다
const CARE_FOR = /(케어|개선|완화|진정|예방|방지|커버|잡아)/;
// 중간 답 중에서도 '보통이에요·잘 모르겠어요'처럼 겪은 일을 지어내지 않는 답을 먼저 (예: '조금 있었어요'보다 '잘모르겠어요')
const PURE_NEUTRAL = /(보통|무난|중간|모르겠|평범|그저그래|그럭저럭|해당없|상관없|애매|쏘쏘)/;
// '보습력·흡입력'처럼 셀수록 좋은 것을 묻는 질문: 강해요·오래가요가 좋은 답이다
const MORE_IS_BETTER = /(력|성능|파워|효과|내구|지속|세기|출력)/;

/**
 * 선택지 글자가 좋은 뜻인지: 2 아주 좋음, 1 좋음, 0 중간, -1 아쉬움, -2 나쁨, null 모름.
 * @param {string} label 선택지 글자 (예: '잘 맞아요')
 * @param {string} [question] 질문 글자 (예: '사이즈는 어떤가요?')
 */
function optionTone(label, question = '') {
  const t = toneText(label);
  if (!t) return null;
  const q = toneText(question);
  if (q && LESS_IS_BETTER.test(q) && !CARE_FOR.test(q)) {
    if (/(전혀없|하나도없|없어|없음|없는편|없다|안나|안남|적어|적음|약해|약함|조용|덜)/.test(t)) return 1;
    if (/(보통|중간|조금|약간|살짝)/.test(t)) return 0;
    if (/(있어|있음|있다|많아|많음|심해|심함|강해|강함|나요|남|커요)/.test(t)) return -1;
  }
  if (q && MORE_IS_BETTER.test(q)) {
    if (/(강해|강함|강력|세요|셉|높아|높음|오래|좋아|좋음|뛰어나)/.test(t)) return 1;
    if (/(약해|약함|낮아|낮음|짧아|금방|별로)/.test(t)) return -1;
  }
  for (const [tone, re] of TONE_RULES) if (re.test(t)) return tone;
  return null;
}

/**
 * 별점에 맞는 선택지 고르기. 고를 수 없으면 -1.
 * @param {string[]} labels 선택지 글자들 (화면 순서)
 * @param {number} rating 사용자가 고른 별점 1~5
 * @param {string} [question] 질문 글자
 */
function chooseAnswer(labels, rating, question = '') {
  const list = (labels || []).map((l) => String(l == null ? '' : l));
  const r = Number(rating) || 0;
  if (!list.length || r < 1) return -1;
  // '5점·4점…' 같은 점수 선택지(배송 별점 등)는 고른 별점과 같은 점수
  const pts = list.map((l) => { const m = l.match(/(\d)\s*점/); return m ? +m[1] : 0; });
  if (pts.every((p) => p >= 1 && p <= 5)) {
    let best = -1;
    for (let i = 0; i < pts.length; i++) if (best < 0 || Math.abs(pts[i] - r) < Math.abs(pts[best] - r)) best = i;
    return best;
  }
  const tones = list.map((l) => optionTone(l, question));
  const all = (v) => tones.map((t, i) => (t === v ? i : -1)).filter((i) => i >= 0);
  const has = (v) => all(v).length > 0;
  // 좋은 답이 여럿이면 질문이 묻는 말이 든 답 (촉촉함은 어떤가요? → 적당해요보다 촉촉해요). 없으면 앞의 것
  const grams = subjectGrams(question);
  const good = (v) => {
    const ids = all(v);
    const hit = ids.length > 1 ? ids.find((i) => grams.some((g) => toneText(list[i]).includes(g))) : undefined;
    return hit !== undefined ? hit : ids[0];
  };
  const neutral = () => {
    const ids = all(0);
    const pure = ids.find((i) => PURE_NEUTRAL.test(toneText(list[i])));
    return pure !== undefined ? pure : ids[0];
  };
  if (r >= 4) {
    if (r === 4 && has(2) && has(1)) return good(1);
    const known = tones.filter((t) => t !== null);
    if (!known.length) return -1;
    const top = Math.max(...known);
    if (top > 0) return good(top);
    // 좋은 답이 없는 질문(예: 강해요·보통이에요·약해요)은, 나쁜 답이 있을 때만 중간 답을 고른다
    if (top === 0 && known.some((t) => t < 0)) return neutral();
    return -1;
  }
  if (has(0)) return neutral();
  if (r === 3 && has(1)) return good(1);
  return -1;
}

/** 질문이 묻는 말의 두 글자 조각들 ('촉촉함은 어떤가요?' → 촉촉·촉함·함은) */
function subjectGrams(question) {
  const s = toneText(question).replace(/(어떠|어떤|어때|있나|없나|되었|되나|됐나|나요|인가|할까).*$/, '');
  const out = [];
  for (let i = 0; i + 2 <= s.length; i++) out.push(s.slice(i, i + 2));
  return out;
}

// ---------------------------------------------------------------- lib/points.js
// 리뷰 적립 포인트 세기. 아이폰 스크립트에도 그대로 묶인다: import 없이 이 파일만으로 동작해야 한다.
//   작성 화면 안내: '텍스트 리뷰 50원 · 포토/동영상 리뷰 150원' → 글만 쓴 리뷰가 받는 금액 (50원)
//   등록 뒤 알림:   '50원이 적립될 예정이에요' → 네이버가 준다고 알려 준 금액
//   목록 버튼:      '리뷰쓰고 최대+150원' → 사진까지 올렸을 때의 최대 금액 (lib/agent.js가 읽어 maxPts로 넘긴다)
// 화면에서 금액을 못 읽으면, 목록 버튼에 적립 표시가 있던 상품만 네이버 기본 텍스트 리뷰 금액(50원)으로 어림한다
// (버튼의 최대 금액보다 많게 세지는 않는다). 적립 표시도 없던 상품은 세지 않는다.

/** 네이버페이 기본 텍스트 리뷰 적립금 (포토·동영상 리뷰는 150원) */
const BASE_TEXT_POINTS = 50;

const PT_AMOUNT = '([\\d,]{1,7})\\s*(?:원|P|포인트)';
const ptSpaces = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ');
const ptNumber = (s) => {
  const n = Number(String(s).replace(/,/g, ''));
  return Number.isFinite(n) && n > 0 && n < 100000 ? n : 0;
};
const PT_PHOTO = /(포토|사진|동영상|영상|이미지)/;

/**
 * 작성 화면 안내에서 텍스트(글) 리뷰 적립금. 못 찾으면 0.
 * 예) '텍스트 리뷰 50원', '텍스트 리뷰 작성 시 50P', '일반 리뷰(+50원)', '텍스트 50원 / 포토 150원'
 * @param {boolean} month 한달사용 리뷰면 '한달사용 텍스트 리뷰 …' 금액을 먼저 쓴다
 */
function textPointsFromGuide(text, month = false) {
  const t = ptSpaces(text);
  const re = new RegExp('(?:텍스트\\s*(?:리뷰|후기)?|일반\\s*(?:리뷰|후기))([^\\d]{0,16}?)' + PT_AMOUNT, 'g');
  let monthHit = 0;
  let plainHit = 0;
  for (const m of t.matchAll(re)) {
    if (PT_PHOTO.test(m[1])) continue; // '텍스트 리뷰는 … 포토 리뷰 150원'처럼 다른 리뷰의 금액
    const n = ptNumber(m[2]);
    if (!n) continue;
    const isMonth = /한\s*달/.test(t.slice(Math.max(0, m.index - 8), m.index));
    if (isMonth && !monthHit) monthHit = n;
    if (!isMonth && !plainHit) plainHit = n;
  }
  return month ? monthHit || plainHit : plainHit;
}

/**
 * 등록 뒤 알림에서 받는 적립금. 못 찾으면 0.
 * 예) '50원이 적립될 예정이에요', '포인트 50원 지급', '적립 예정 금액: 50원'
 * '포토 리뷰로 바꾸면 최대 150원'처럼 권하는 말은 세지 않는다. before를 주면 그때도 있던 글은 뺀다 (등록 전부터 있던 안내).
 */
function earnedPointsFromText(text, before = '') {
  const t = ptSpaces(text);
  const old = ptSpaces(before);
  const res = [
    new RegExp(PT_AMOUNT + '\\s*(?:이|가|을|를|은|는)?\\s*(?:적립|지급|받|드려|드립|쌓)', 'g'),
    new RegExp('(?:적립|지급)\\s*(?:예정)?\\s*(?:금액|포인트|액)?\\s*[:：]?\\s*' + PT_AMOUNT, 'g'),
  ];
  for (const re of res) {
    for (const m of t.matchAll(re)) {
      if (old && old.includes(m[0])) continue;
      const lead = t.slice(Math.max(0, m.index - 14), m.index);
      if (/최대\s*\+?\s*$|더\s*$/.test(lead) || PT_PHOTO.test(lead)) continue;
      const n = ptNumber(m[1]);
      if (n) return n;
    }
  }
  return 0;
}

/**
 * 상품 하나의 적립금. how: 'site' 등록 알림 · 'guide' 작성 화면 안내 · 'guess' 기본 금액으로 어림 · 'none' 모름
 * @param {{gotPts?:number, textPts?:number, maxPts?:number}} it
 */
function itemPoints(it) {
  if (it && it.gotPts > 0) return { amount: it.gotPts, how: 'site' };
  if (it && it.textPts > 0) return { amount: it.textPts, how: 'guide' };
  if (it && it.maxPts > 0) return { amount: Math.min(BASE_TEXT_POINTS, it.maxPts), how: 'guess' };
  return { amount: 0, how: 'none' };
}

/** 올린 리뷰들의 적립금 합계: total 원, read 화면에서 읽은 개수, guessed 어림한 개수, unknown 모르는 개수 */
function pointsSummary(items) {
  const out = { total: 0, read: 0, guessed: 0, unknown: 0 };
  for (const it of items || []) {
    const p = itemPoints(it);
    if (p.how === 'none') { out.unknown++; continue; }
    out.total += p.amount;
    if (p.how === 'guess') out.guessed++;
    else out.read++;
  }
  return out;
}

/** 1150 → '1,150원' */
const won = (n) => `${String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}원`;

// ---------------------------------------------------------------- lib/draft.js
// 사용자가 고른 별점·태그·메모로 리뷰 문장을 만든다 (인터넷 연결 없이 동작).
// 원칙: 사용자가 고르거나 쓴 내용만 문장으로 옮긴다. 써 보지 않은 기능이나 경험은 지어내지 않는다.

const TAGS = [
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
const OPPOSITE = new Map([
  ['fast', 'slow'], ['pack', 'packbad'], ['value', 'pricey'], ['quality', 'qualitybad'],
  ['asdesc', 'diff'], ['size', 'sizebad'], ['rebuy', 'norebuy'],
].flatMap(([a, b]) => [[a, b], [b, a]]));

const RATING_LABELS = { 1: '별로예요', 2: '그저 그래요', 3: '보통이에요', 4: '좋아요', 5: '최고예요' };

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
function tidyMemo(memo) {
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
function buildDraft({ rating, tags = [], memo = '', seed = 1, month = false }) {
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

function tagLabels(ids, group) {
  return ids.map((id) => TAG_BY_ID.get(id)).filter((t) => t && (!group || t.group === group)).map((t) => t.label);
}

// ---------------------------------------------------------------- lib/agent.js
// 네이버 페이지 "안에서" 실행되는 코드 (PC 프로그램과 아이폰 스크립트가 같이 쓴다).
// Playwright가 이 함수 본문을 문자열로 페이지에 보내므로, 바깥 변수나 import를 쓰면 안 된다.
// 사이트 구조는 예고 없이 바뀌므로 정해진 선택자 대신 "보이는 글자"와 "모양"으로 찾는다.
//
// 한 번 설치하면 window.__rh 에 함수들이 생긴다:
//   scanTargets()   목록 화면에서 "리뷰 쓰기" 버튼과 상품 정보 찾기
//   markTarget()    클릭할 버튼에 data-rh-click 표시
//   markMore() · scrollEnd() · findPager()   목록 더 불러오기: [더보기], 끝까지 내리기, 페이지 번호(1 2 3 다음)
//   moreOutline() · belowList() · arrowNote()   원인 찾기용: [더보기] 후보, 목록 아래 단추들, 다음 단추로 안 쓴 화살표
//   contentSig()    화면 글자의 지문 (다 그려졌는지)
//   listPrint()     주문 목록(상품 그림이 있는 카드)의 지문: 페이지가 정말 넘어갔는지 볼 때
//   analyzeForm()   리뷰 작성 화면에서 별점·글칸·한줄요약·사진칸·질문·등록 버튼 찾고 data-rh-* 표시
//   starsOnly()     글칸 없이 별점부터 고르는 작성 화면: 별점만 찾아 표시
//   readStars()     지금 선택된 별점 읽기 (모르면 known:false)
//   pageOutcome()   등록 뒤 성공/실패 신호 읽기
//   outline()       원인 찾기용: '리뷰'·별점·글칸 근처 요소를 짧게 요약
function installAgent() {
  const VERSION = 19;
  if (window.__rh && window.__rh.version === VERSION) return VERSION;

  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const clsOf = (el) => (el && el.getAttribute ? (el.getAttribute('class') || '') : '');
  const isVisible = (el) => {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none') return false;
    return true;
  };
  const textOf = (el) => {
    if (!el) return '';
    if (el.tagName === 'INPUT') return norm(el.value || el.getAttribute('aria-label') || '');
    return norm(el.innerText != null ? el.innerText : el.textContent);
  };
  const attrBlob = (el) => {
    if (!el || !el.getAttribute) return '';
    return norm(['aria-label', 'title', 'alt', 'placeholder', 'name', 'id', 'class', 'data-testid'].map((a) => el.getAttribute(a) || '').join(' '));
  };
  const labelText = (el) => {
    let t = '';
    if (el.labels && el.labels.length) t = textOf(el.labels[0]);
    if (!t && el.id) {
      try { const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (l) t = textOf(l); } catch (e) { /* 무시 */ }
    }
    if (!t) { const l = el.closest('label'); if (l) t = textOf(l); }
    const by = el.getAttribute && el.getAttribute('aria-labelledby');
    if (!t && by) t = by.split(/\s+/).map((id) => textOf(document.getElementById(id))).join(' ');
    return norm(t);
  };
  const CLICKABLE_SEL = 'a[href],a[onclick],a[role],button,[role="button"],[role="link"],[role="tab"],[role="radio"],input[type="button"],input[type="submit"],input[type="image"],label,[onclick],summary';
  const isClickable = (el) => {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches(CLICKABLE_SEL) || el.tagName === 'A') return true;
    try { return getComputedStyle(el).cursor === 'pointer'; } catch (e) { return false; }
  };
  const docOrder = (a, b) => {
    if (a === b) return 0;
    return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) ? -1 : 1;
  };
  const absUrl = (u) => { try { return new URL(u, location.href).href; } catch (e) { return ''; } };
  const clearMarks = (attrs) => { for (const a of attrs) for (const el of document.querySelectorAll('[' + a + ']')) el.removeAttribute(a); };
  const commonAncestor = (els) => {
    if (!els.length) return null;
    let a = els[0];
    while (a && !els.every((e) => a.contains(e))) a = a.parentElement;
    return a;
  };
  const activeState = (e) => {
    if (!e || !e.getAttribute) return null;
    for (const a of ['aria-checked', 'aria-pressed', 'aria-selected']) {
      const v = e.getAttribute(a);
      if (v === 'true') return true;
      if (v === 'false') return false;
    }
    if (e.matches && e.matches('input[type="radio"],input[type="checkbox"]')) return e.checked;
    const c = clsOf(e) + ' ' + clsOf(e.firstElementChild);
    if (/(^|[\s_-])(on|active|selected|checked|fill|filled|full|is-on|is-active|is-selected|is-checked)($|[\s_-])/i.test(c)) return true;
    const ds = (e.getAttribute('data-state') || e.getAttribute('data-selected') || '').toLowerCase();
    if (/^(on|active|checked|selected|true)$/.test(ds)) return true;
    return null;
  };

  // ------------------------------------------------------------------ 목록 화면
  // 리뷰쓰기 · 리뷰 작성 · 한달사용 리뷰쓰기 · 리뷰쓰고 최대+150원 (네이버페이 결제내역) · 리뷰 남기고 포인트 받기 …
  const WRITE_RE = /(리뷰|후기|상품평|구매평)\s*(쓰기|쓰고|쓰러|작성|남기기|남기고|등록)/;
  const WRITE_EXCLUDE_RE = /(보기|수정|삭제|완료|기간|만료|마감|불가|내역|관리|작성한|작성된|확인하기|목록|안내|받은|이벤트)/;
  // 목록 아래의 [더보기] (예: 더보기, 주문 더보기, 결제내역 더보기, 이전 주문 더보기)
  const MORE_RE = /^((주문|결제|구매|이용)\s*(내역\s*)?|이전\s*(주문|내역|결제)\s*|지난\s*(주문|내역)\s*|목록\s*)?(더\s*보기|더\s*불러오기)\s*[+∨⌄▼↓]?$/;

  /**
   * @param {object[]} [diag] 주면 '리뷰' 글자를 하나씩 보며 왜 버튼으로 보지 않았는지 적는다 (원인 찾기용)
   *   why: ok(찾음) | exclude(보기·수정 같은 다른 버튼) | long(글이 길어 버튼이 아님) | noclick(누를 수 없는 글자) | hidden(안 보임) | other(리뷰 쓰기 글자가 아님)
   */
  function findWriteButtons(diag) {
    const found = new Set();
    const note = (t, why) => { if (diag && diag.length < 200) diag.push({ t: norm(t).slice(0, 24), why }); };
    const consider = (start) => {
      let cur = start;
      let lastT = '';
      let matched = false;
      for (let i = 0; cur && cur !== document.body && i < 6; i++, cur = cur.parentElement) {
        const t = textOf(cur);
        // 긴 글에 닿을 때까지 버튼을 못 찾음: 리뷰 쓰기 글자였으면 누를 수 없는 글자, 아니면 다른 글 (처음부터 긴 글이면 긴 글)
        if (t.length > 40) { note(lastT || t, matched ? 'noclick' : lastT ? 'other' : 'long'); return; }
        lastT = t;
        if (!WRITE_RE.test(t)) continue;
        matched = true;
        if (WRITE_EXCLUDE_RE.test(t)) { note(t, 'exclude'); return; }
        if (isClickable(cur) && isVisible(cur)) {
          let best = cur;
          let up = cur.parentElement;
          for (let j = 0; up && j < 3; j++, up = up.parentElement) {
            if (textOf(up).length > 40) break;
            if (up.matches(CLICKABLE_SEL)) { best = up; break; }
          }
          found.add(best);
          note(t, 'ok');
          return;
        }
      }
      if (lastT) note(lastT, !matched ? 'other' : isVisible(start) ? 'noclick' : 'hidden');
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (/(리뷰|후기|상품평|구매평)/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) consider(n.parentElement);
    for (const inp of document.querySelectorAll('input[type="button"],input[type="submit"],[aria-label]')) {
      const v = inp.tagName === 'INPUT' ? norm(inp.value) : norm(inp.getAttribute('aria-label'));
      if (v.length <= 40 && WRITE_RE.test(v) && !WRITE_EXCLUDE_RE.test(v) && isClickable(inp) && isVisible(inp)) {
        found.add(inp);
        note(v, 'ok');
      }
    }
    const arr = [...found];
    return arr.filter((el) => !arr.some((o) => o !== el && o.contains(el))).sort(docOrder);
  }

  /** 원인 찾기용 요약: 이유별 개수와, 중복을 뺀 예시 몇 개 (찾은 것·애매한 것 먼저) */
  const DIAG_ORDER = ['ok', 'noclick', 'hidden', 'exclude', 'long', 'other'];
  function summarizeDiag(diag) {
    const counts = {};
    const seen = new Set();
    const samples = [];
    for (const d of diag) counts[d.why] = (counts[d.why] || 0) + 1;
    for (const why of DIAG_ORDER) {
      for (const d of diag) {
        if (d.why !== why || samples.length >= 6) continue;
        const k = d.why + '|' + d.t;
        if (seen.has(k)) continue;
        seen.add(k);
        samples.push(d);
      }
    }
    return { total: diag.length, counts, samples };
  }

  const bigImages = (root) => [...root.querySelectorAll('img')].filter((i) => {
    const r = i.getBoundingClientRect();
    return r.width >= 36 && r.height >= 36;
  });

  function cardFor(btn, all) {
    let card = btn;
    let cur = btn.parentElement;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      let count = 0;
      for (const b of all) if (cur.contains(b)) count++;
      if (count > 1) break;
      if (/^(HEADER|NAV|FOOTER|ASIDE)$/.test(cur.tagName)) break;
      if (textOf(cur).length > 1500) break;
      const imgsCard = bigImages(card).length;
      if (imgsCard >= 1 && bigImages(cur).length > imgsCard) break;
      card = cur;
      cur = cur.parentElement;
    }
    return card;
  }

  const NOISE_LINE = /^(배송\s*완료|구매\s*확정|구매확정\s*완료|배송\s*중|배송\s*준비|상품\s*준비|결제\s*완료|주문\s*완료|주문\s*취소|취소|반품|교환|환불|도착|로켓|판매자|스토어|문의|장바구니|재구매|다시\s*구매|다시\s*담기|담기|배송\s*조회|상세\s*보기|주문\s*상세|쿠폰|적립|포인트|최대\s*\d|더\s*보기|접기|선물|톡톡|고객센터|영수증|배송지|수령|일반\s*배송|무료\s*배송|오늘\s*출발|도착\s*보장|함께\s*구매|리뷰)/;
  const PRICE_LINE = /^([\d,]+\s*원|\d+\s*개\s*[·|/]?\s*[\d,]*\s*원?|총\s|합계)/;
  const DATE_LINE = /^(\d{2,4}[.\-/]\s?\d{1,2}[.\-/]\s?\d{1,2}|\d{1,2}[./]\d{1,2}\s*\(?[월화수목금토일]?\)?)/;
  const DATE_ANY = /(20\d{2}|\d{2})\s?[.\-/]\s?\d{1,2}\s?[.\-/]\s?\d{1,2}|\d{1,2}\/\d{1,2}\s*\([월화수목금토일]\)|\d{1,2}\.\s?\d{1,2}\.?\s*\([월화수목금토일]\)/;
  const OPTION_LINE = /옵션|^\[?(색상|사이즈|용량|수량|구성|중량|선택)\s*[:：]|[:：]\s*\S.*\/|\/\s*\d+\s*개$|^\d+\s*개$/;

  function extractInfo(card, btn) {
    const lines = String(card.innerText || '').split('\n').map(norm).filter(Boolean);
    const btnText = textOf(btn);
    const imgs = bigImages(card);
    const alts = imgs.map((i) => norm(i.alt)).filter((a) => a.length >= 4 && !/로고|logo|아이콘|icon|배지|badge|^(상품\s*)?(이미지|사진|썸네일)$/i.test(a));
    const nameLike = new Set();
    for (const el of card.querySelectorAll('[class*="name" i],[class*="title" i],[class*="prod" i],[class*="goods" i],[class*="prd" i],a[href*="product" i],a[href*="/vp/" i],a[href*="smartstore" i],a[href*="catalog" i]')) {
      if (el.contains(btn)) continue;
      const t = textOf(el);
      if (t.length >= 4 && t.length <= 200) nameLike.add(t);
    }
    let best = '';
    let bestScore = -1e9;
    for (const l of lines) {
      if (l.length < 4 || l.length > 200) continue;
      if (l === btnText || WRITE_RE.test(l) || NOISE_LINE.test(l) || PRICE_LINE.test(l) || DATE_LINE.test(l)) continue;
      if (/^[\d\s,.:\-/()]+$/.test(l)) continue;
      if (/주문\s*번호|주문일|결제일|배송비|수량\s*\d|님\s*$/.test(l)) continue;
      let s = Math.min(l.length, 80) / 10;
      if (nameLike.has(l)) s += 6;
      if ([...nameLike].some((n) => n !== l && n.includes(l) && n.length - l.length < 10)) s += 2;
      if (alts.some((a) => a === l || a.includes(l) || l.includes(a))) s += 5;
      if (OPTION_LINE.test(l)) s -= 6;
      if (/원$/.test(l)) s -= 4;
      if (s > bestScore) { bestScore = s; best = l; }
    }
    if (!best && alts.length) best = alts[0];
    let option = '';
    for (const l of lines) {
      if (l !== best && OPTION_LINE.test(l) && l.length <= 120 && !PRICE_LINE.test(l)) { option = l; break; }
    }
    const dm = lines.join(' ').match(DATE_ANY);
    let orderNo = '';
    let a = card;
    for (let i = 0; a && i < 5 && !orderNo; i++, a = a.parentElement) {
      const t = String(a.innerText || '');
      if (t.length > 5000) break;
      const m = t.match(/주문\s*번호\s*[:：]?\s*([0-9A-Za-z-]{6,})/);
      if (m) orderNo = m[1];
    }
    const img = imgs[0];
    const image = img ? absUrl(img.currentSrc || img.src || img.getAttribute('data-src') || '') : '';
    let href = '';
    const link = btn.closest('a[href]');
    if (link) {
      const h = (link.getAttribute('href') || '').trim();
      if (h && !/^(#|javascript:)/i.test(h)) href = absUrl(h);
    }
    // 버튼 글자에서 "최대 150원" 같은 덧붙은 말은 빼고 종류만 남긴다 (예: '리뷰쓰기', '한달사용 리뷰쓰기').
    // '리뷰쓰고 최대+150원'도 '리뷰쓰기'로 (적립금 글자가 바뀌어도 같은 상품으로 알아보게)
    const km = btnText.match(/(한\s*달\s*(사용\s*)?|재구매\s*|포토\s*|동영상\s*)?(리뷰|후기|상품평|구매평)\s*(쓰기|쓰고|쓰러|작성(\s*하기)?|남기기|남기고|등록(\s*하기)?)/);
    const kind = km ? norm(km[0]).replace(/(쓰고|쓰러)$/, '쓰기').replace(/남기고$/, '남기기') : btnText.slice(0, 20);
    // 버튼의 적립금 표시 ('최대+150원'): 사진까지 올렸을 때의 최대 금액 (적립 포인트를 셀 때 쓴다, lib/points.js)
    const pm = btnText.match(/(?:최대\s*\+?|\+)\s*([\d,]{1,7})\s*(?:원|P|포인트)/);
    const maxPts = pm ? Number(pm[1].replace(/,/g, '')) || 0 : 0;
    return { name: best, option, date: dm ? norm(dm[0]) : '', orderNo, image, href, kind, maxPts };
  }

  function scanTargets() {
    const diag = [];
    const btns = findWriteButtons(diag);
    const targets = [];
    const last = [];
    for (const btn of btns) {
      const card = cardFor(btn, btns);
      const info = extractInfo(card, btn);
      const base = [info.name || info.image, info.option, info.kind, info.orderNo || info.date].join('|');
      let key = base;
      let n = 2;
      while (last.some((x) => x.key === key)) key = base + '#' + n++;
      last.push({ key, el: btn, name: info.name, kind: info.kind });
      targets.push(Object.assign({ key }, info));
    }
    window.__rh._last = last;
    const bodyText = textOf(document.body).slice(0, 30000);
    const emptyHint = /(작성\s*(가능한|할\s*수\s*있는)|작성할|남길\s*수\s*있는|쓸\s*수\s*있는)\s*(리뷰|후기|상품평)[가이은는]?\s*(없|존재하지)/.test(bodyText)
      || /(주문|구매)\s*(내역|목록)[이가은는]?\s*없/.test(bodyText);
    const loginHint = !!document.querySelector('input[type="password"]');
    return { targets, emptyHint, loginHint, hasMore: !!findMore(), url: location.href, title: document.title, diag: summarizeDiag(diag) };
  }

  function markTarget(key, name, kind) {
    clearMarks(['data-rh-click']);
    scanTargets();
    const list = window.__rh._last || [];
    const hit = list.find((x) => x.key === key)
      || (name ? list.find((x) => x.name === name && x.kind === kind) : null)
      || (name ? list.find((x) => x.name === name) : null);
    if (!hit) return false;
    hit.el.setAttribute('data-rh-click', '1');
    hit.el.scrollIntoView({ block: 'center' });
    return true;
  }

  /** 다른 화면으로 가는 링크 ('더보기'라고 적힌 메뉴 링크 등): 목록 [더보기]로 누르지 않는다 */
  const leavesPage = (el) => {
    if (el.tagName !== 'A') return false;
    const href = el.getAttribute('href') || '';
    if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return false;
    try { const u = new URL(href, location.href); return u.origin + u.pathname !== location.origin + location.pathname; } catch (e) { return false; }
  };

  /**
   * [더보기]로 볼 만한 단추들과 그 자리. 맨 위 메뉴 단추나 카드마다 있는 점 세 개 단추처럼 글자 없이 '더보기'라는
   * 숨은 이름표만 있는 단추가 많아서, 보이는 글자가 '더보기'이고 주문 목록 아래에 있는 것을 가장 먼저 고른다.
   * tier 3 목록 아래·보이는 글자 · 2 그 밖의 보이는 글자 · 1 카드 안의 보이는 글자, 또는 목록 아래의 이름표만 있는 단추 · 0 안 씀
   * (머리글·메뉴·떠 있는 막대·배너 안, 카드 안의 이름표만 있는 단추)
   */
  function moreCandidates() {
    const out = [];
    let last;
    for (const el of document.querySelectorAll('a,button,[role="button"]')) {
      const t = textOf(el);
      if (t.length > 24 || !MORE_RE.test(t) || !isVisible(el) || leavesPage(el)) continue;
      if (last === undefined) last = lastCardImg();
      const c = { el, chrome: Boolean(el.closest('header,nav,footer,aside,[role="banner"],[role="navigation"],[role="dialog"],[aria-modal="true"]')), floating: inFloating(el), slider: inSlider(el, 5) };
      c.card = inCardBox(el);
      c.below = afterList(last, el);
      c.shown = MORE_RE.test(shownText(el));
      c.wide = el.getBoundingClientRect().width;
      c.tier = c.chrome || c.floating || c.slider ? 0 : c.shown ? (c.card ? 1 : c.below ? 3 : 2) : !c.card && c.below ? 1 : 0;
      out.push(c);
    }
    return out;
  }
  const pickMore = (cands) => {
    let best = null;
    for (const c of cands) {
      if (c.tier && (!best || c.tier > best.tier || (c.tier === best.tier && c.wide > best.wide))) best = c;
    }
    return best;
  };
  function findMore() {
    const best = pickMore(moreCandidates());
    return best ? best.el : null;
  }

  /** 원인 찾기용: [더보기]로 볼 만한 단추들 (같은 모양은 묶어서 ×N). [고름]이 누르는 것 */
  function moreOutline() {
    const cands = moreCandidates();
    const best = pickMore(cands);
    const groups = new Map();
    for (const c of cands) {
      const tags = [c === best ? '고름' : '', c.shown ? '' : '이름표만', c.chrome ? '머리글·메뉴' : '', c.floating ? '떠 있음' : '', c.slider ? '배너' : '', c.card ? '카드 안' : '', c.below ? '목록 아래' : ''].filter(Boolean).join('·');
      const k = `${sketchEl(c.el)}${tags ? ` [${tags}]` : ''}`;
      groups.set(k, (groups.get(k) || 0) + 1);
    }
    return [...groups].map(([k, n]) => (n > 1 ? `${k} ×${n}` : k)).slice(0, 6);
  }

  function markMore() {
    clearMarks(['data-rh-more']);
    const el = findMore();
    if (!el) return false;
    el.setAttribute('data-rh-more', '1');
    return true;
  }

  // ------------------------------------------------------------------ 목록 더 불러오기 · 페이지 번호
  /** 목록이 늘어났는지 볼 때 쓰는 크기 (화면 높이, 안쪽 스크롤 칸 높이, li 개수) */
  function listSize() {
    const sc = window.__rh && window.__rh._scroller;
    const doc = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    return `${doc}:${sc && sc.isConnected ? sc.scrollHeight : 0}:${document.getElementsByTagName('li').length}`;
  }

  /**
   * 목록을 끝까지 내린다 (내리면 더 나오는 목록). 화면 전체가 아니라 안쪽 칸에서 스크롤되면 그 칸을 내린다.
   * @returns {'inner'|'page'|'none'} none: 내릴 곳이 없다 (목록이 한 화면에 다 들어간다)
   */
  function scrollEnd() {
    const scrollable = (el) => {
      if (el.scrollHeight <= el.clientHeight + 20) return false;
      const oy = getComputedStyle(el).overflowY;
      return oy === 'auto' || oy === 'scroll';
    };
    const btns = (window.__rh._last || []).map((x) => x.el).filter((e) => e && e.isConnected);
    let sc = null;
    for (let el = btns.length ? btns[btns.length - 1].parentElement : null; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (scrollable(el)) { sc = el; break; }
    }
    if (!sc) {
      let most = 50;
      for (const el of document.querySelectorAll('main,section,div,ul,ol')) {
        const extra = el.scrollHeight - el.clientHeight;
        if (extra > most && el.clientHeight >= 200 && scrollable(el)) { sc = el; most = extra; }
      }
    }
    window.__rh._scroller = sc;
    if (sc) {
      sc.scrollTop = sc.scrollHeight;
      try { sc.dispatchEvent(new Event('scroll')); } catch (e) { /* 무시 */ }
    }
    const docH = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    window.scrollTo(0, docH);
    try { window.dispatchEvent(new Event('scroll')); } catch (e) { /* 무시 */ }
    return sc ? 'inner' : docH > window.innerHeight + 20 ? 'page' : 'none';
  }

  const PAGE_NEXT_RE = /^(다음|다음\s*페이지|next|›|»|>|〉|▶|→|＞)$/i;
  const PAGE_PREV_RE = /^(이전|이전\s*페이지|prev|previous|‹|«|<|〈|◀|←|＜)$/i;
  const PAGER_HINT_RE = /(pag|paging|pager|pagination|page[-_]?nav|pg[-_])/i;
  const CLICK_SEL = 'a,button,[role="button"],[role="link"]';
  // 글자 없는 화살표 단추: class·aria-label·title로 (예: Pagination_next__a1b2, btn_next, arrowRight, '다음 페이지')
  const NEXT_HINT_RE = /(^|[\s_-])(next|nxt|arrow[-_]?right|right[-_]?arrow|forward)($|[\s_-])|[a-z0-9](Next|ArrowRight|Forward)(?=$|[\s_-]|[A-Z0-9])|다음/;
  const PREV_HINT_RE = /(^|[\s_-])(prev|previous|arrow[-_]?left|left[-_]?arrow|backward)($|[\s_-])|[a-z0-9](Prev|Previous|ArrowLeft|Backward)(?=$|[\s_-]|[A-Z0-9])|이전/;
  // 맨 처음·맨 끝으로 가는 단추는 [다음]·[이전]으로 쓰지 않는다
  const EDGE_HINT_RE = /(^|[\s_-])(first|last|end|start)($|[\s_-])|[a-z0-9](First|Last|End)(?=$|[\s_-]|[A-Z0-9])|처음|마지막|맨\s*(앞|뒤|끝)/;
  // 지금 페이지 표시 (class·data-state): on, active, is-current, Pagination_isActive__x1, pageSelected …
  const CUR_CLS_RE = /(^|[\s_-])(on|active|current|selected|is-active|is-current|is-selected|now|cur|checked)($|[\s_-])/i;
  const CUR_CAMEL_RE = /[a-z0-9](Active|Selected|Current|Checked|On)(?=$|[\s_-]|[A-Z0-9])/;
  // 페이지 번호 글자: '3', '3페이지', '페이지 3', 가려진 글자까지 읽힌 '현재 페이지 3' · '3 선택됨'
  const PAGE_NUM_RE = /^(현재\s*(페이지)?\s*|선택\s*됨\s*|페이지\s*|page\s*)?(\d{1,3})(\s*페이지|\s*page)?(\s*(현재\s*(페이지)?|선택\s*됨|current|selected))?$/i;
  const pageNumOf = (t) => { const m = PAGE_NUM_RE.exec(t); return m ? +m[3] : 0; };
  const NOW_WORD_RE = /현재|선택\s*됨|current|selected/i;
  const offEl = (el) => !!(el.disabled || el.getAttribute('aria-disabled') === 'true' || /(^|[\s_-])(disabled?|dim|dimmed|inactive)($|[\s_-])/i.test(clsOf(el)));
  const pagerish = (el) => !!el && (PAGER_HINT_RE.test(clsOf(el)) || PAGER_HINT_RE.test(el.id || '') || /페이지|page/i.test(el.getAttribute('aria-label') || '') || el.getAttribute('role') === 'navigation' || el.tagName === 'NAV');
  const curMarked = (e) => {
    if (!e || !e.getAttribute) return false;
    const ac = e.getAttribute('aria-current');
    if (ac && ac !== 'false') return true;
    if (['aria-selected', 'aria-pressed', 'aria-checked'].some((a) => e.getAttribute(a) === 'true')) return true;
    const ds = (e.getAttribute('data-state') || e.getAttribute('data-active') || e.getAttribute('data-selected') || e.getAttribute('data-current') || '').toLowerCase();
    if (/^(on|active|current|selected|checked|true)$/.test(ds)) return true;
    const c = clsOf(e);
    return CUR_CLS_RE.test(c) || CUR_CAMEL_RE.test(c);
  };
  /** 페이지 번호 요소와, 같은 번호만 품은 바깥 요소들 (li.on > a > span 이면 span·a·li) */
  const pageChain = (el, box) => {
    const t = textOf(el);
    const chain = [el];
    for (let p = el.parentElement; p && p !== box && box.contains(p) && chain.length < 5; p = p.parentElement) {
      if (textOf(p) !== t) break;
      chain.push(p);
    }
    const c = el.closest(CLICK_SEL);
    if (c && !chain.includes(c) && box.contains(c)) chain.push(c);
    return chain;
  };
  /** 번호의 모양 (글자 굵기·색·배경·밑줄·테두리·앞뒤 장식) */
  const pageLook = (el, box) => {
    const chain = pageChain(el, box);
    const parts = [chain.length];
    for (const e of [chain[0], chain[chain.length - 1]]) {
      const s = getComputedStyle(e);
      parts.push(s.fontWeight, s.color, s.backgroundColor, s.textDecorationLine, s.borderBottomStyle === 'none' ? '-' : s.borderBottomColor + s.borderBottomWidth, s.opacity, s.boxShadow);
      for (const pe of ['::before', '::after']) {
        try {
          const ps = getComputedStyle(e, pe);
          if (ps.content && ps.content !== 'none' && ps.content !== 'normal') parts.push(pe, ps.content, ps.backgroundColor, ps.width, ps.height);
        } catch (err) { /* 무시 */ }
      }
    }
    return parts.join(',');
  };
  /** 번호의 글자 굵기 (번호와 그것을 품은 단추 중 굵은 쪽) */
  const pageWeight = (el, box) => {
    const chain = pageChain(el, box);
    return Math.max(...[chain[0], chain[chain.length - 1]].map((e) => parseInt(getComputedStyle(e).fontWeight, 10) || 400));
  };
  /**
   * 번호들 중 혼자 모양이 다른 것 = 지금 페이지 (class 없이 굵기·색으로만 보여 주는 화면).
   * 혼자만 굵은 번호가 있으면 그것 (번호가 둘뿐인 마지막 묶음도), 아니면 셋 이상 중 혼자 다른 모양.
   */
  const lookOdd = (els, box) => {
    if (els.length < 2) return null;
    const bold = els.filter((e) => pageWeight(e, box) >= 600);
    if (bold.length === 1) return bold[0];
    if (els.length < 3) return null;
    const looks = els.map((e) => pageLook(e, box));
    const count = new Map();
    for (const l of looks) count.set(l, (count.get(l) || 0) + 1);
    if (count.size !== 2) return null;
    const i = looks.findIndex((l) => count.get(l) === 1);
    return i >= 0 ? els[i] : null;
  };
  /** 주소에 적힌 페이지 (?page=3, ?p=3 …) */
  const urlPage = () => {
    try {
      const u = new URL(location.href);
      for (const k of ['page', 'pageNo', 'pageNum', 'pageIndex', 'currentPage', 'curPage', 'p', 'pg', 'pn']) {
        const v = Number(u.searchParams.get(k));
        if (Number.isInteger(v) && v > 0 && v < 1000) return v;
      }
    } catch (e) { /* 무시 */ }
    return 0;
  };
  // 페이지 번호를 누르면(사용자가 눌렀든 우리가 눌렀든) 그 번호를 '지금 페이지'로 기억해 둔다.
  // 화면 모양으로 지금 페이지를 알 수 없을 때만 쓴다. 화면을 새로 불러오면 잊는다 (그때는 주소의 페이지나 1페이지).
  const guess = { n: 0, url: '' };
  const numGroupOf = (el) => {
    for (let box = el.parentElement, i = 0; box && i < 3 && box !== document.body; i++, box = box.parentElement) {
      const n = [...box.querySelectorAll(CLICK_SEL)].filter((x) => pageNumOf(textOf(x))).length;
      if (n >= 2) return box;
    }
    return null;
  };
  const onPagerClick = (e) => {
    try {
      const el = e.target && e.target.closest ? e.target.closest(CLICK_SEL) : null;
      if (!el) return;
      const n = pageNumOf(textOf(el));
      if (n && numGroupOf(el)) { guess.n = n; guess.url = location.href; return; }
      if (!guess.n || guess.url !== location.href) return;
      if (el.getAttribute('data-rh-pnext') === '1') guess.n += 1; // 보이는 번호의 끝에서만 화살표를 누른다 (그러면 어느 화면이든 다음 번호)
      else if (el.getAttribute('data-rh-pprev') === '1') guess.n = guess.n > 1 ? guess.n - 1 : 0;
    } catch (err) { /* 무시 */ }
  };
  document.addEventListener('click', onPagerClick, true);

  /** 원인 찾기용: 페이지 번호 칸의 생김새 (태그.class[표시] "글자") */
  const pagerSketch = (box) => {
    const out = [];
    const walk = (el, depth) => {
      if (out.length >= 24 || depth > 4) return;
      for (const c of el.children) {
        if (out.length >= 24) break;
        if (!isVisible(c) && !c.children.length) continue;
        const own = [...c.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
        const marks = ['aria-current', 'aria-selected', 'aria-pressed', 'aria-label', 'disabled', 'aria-disabled'].filter((a) => c.hasAttribute(a)).map((a) => `${a}=${(c.getAttribute(a) || '').slice(0, 10)}`);
        const cls = clsOf(c).split(/\s+/).filter(Boolean).map((x) => x.slice(0, 22)).join('.');
        if (c.matches(CLICK_SEL) || own || marks.length || c.children.length === 0) {
          // {굵게} 글자가 굵다 · {다음}·{이전} 우리가 다음·이전 단추로 본 것
          let tags = '';
          try { if (own && (parseInt(getComputedStyle(c).fontWeight, 10) || 400) >= 600) tags += '{굵게}'; } catch (e) { /* 무시 */ }
          if (c.getAttribute('data-rh-pnext') === '1') tags += '{다음}';
          if (c.getAttribute('data-rh-pprev') === '1') tags += '{이전}';
          out.push(`${c.tagName.toLowerCase()}${cls ? '.' + cls : ''}${marks.length ? `[${marks.join(',')}]` : ''}${own ? ` "${own.slice(0, 12)}"` : ''}${tags}`);
        }
        walk(c, depth + 1);
      }
    };
    walk(box, 0);
    return out;
  };

  /**
   * 목록 아래의 페이지 번호(1 2 3 … 다음) 찾기. 페이지 번호 링크에 data-rh-page="n",
   * [다음]·[이전]에 data-rh-pnext·data-rh-pprev를 표시한다. 없으면 null.
   * 지금 페이지는 표시(aria-current·class)·누를 수 없는 번호·혼자 다른 모양·주소·누른 번호 순서로 알아본다 (curHow).
   * @returns {{cur:number, max:number, nums:number[], hasNext:boolean, hasPrev:boolean, where:string, curHow:string, nextHow:string}|null}
   */
  function findPager() {
    clearMarks(['data-rh-page', 'data-rh-pnext', 'data-rh-pprev']);
    window.__rh._arrowNote = [];
    const nums = [];
    for (const el of document.querySelectorAll('a,button,[role="button"],[role="link"],strong,em,span,b,li')) {
      const t = textOf(el);
      const n = pageNumOf(t);
      if (!n) continue;
      if ([...el.children].some((c) => textOf(c) === t)) continue; // 같은 번호를 품은 안쪽 요소를 쓴다
      if (isVisible(el)) nums.push(el);
    }
    const groups = new Map();
    for (const el of nums) {
      let box = el.parentElement;
      for (let i = 0; box && i < 4 && box !== document.body; i++, box = box.parentElement) {
        const inside = nums.filter((n) => box.contains(n));
        if (inside.length >= 2) { if (!groups.has(box)) groups.set(box, inside); break; }
      }
    }
    let best = null;
    for (const [box, els] of groups) {
      const vals = els.map((e) => pageNumOf(textOf(e)));
      if (vals.length > 12 || textOf(box).length > 200) continue;
      if (vals.some((v, i) => i > 0 && v <= vals[i - 1])) continue; // 커지는 순서만 (사이에 … 은 괜찮다)
      const consecutive = vals.every((v, i) => i === 0 || v === vals[i - 1] + 1);
      if (!(pagerish(box) || pagerish(box.parentElement)) && !(consecutive && vals.length >= 3)) continue;
      if (!best || els.length > best.els.length) best = { box, els, vals };
    }
    window.__rh._pagerBox = best ? best.box : null;
    let nextEl = null;
    let prevEl = null;
    let nextHow = '';
    const label = (el) => norm(textOf(el) || el.getAttribute('aria-label') || el.getAttribute('title') || '');
    const hints = (el) => norm(`${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''} ${clsOf(el)} ${[...el.querySelectorAll('[class]')].slice(0, 3).map(clsOf).join(' ')}`);
    const look = (root) => {
      for (const el of root.querySelectorAll(CLICK_SEL)) {
        if (!isVisible(el) || offEl(el) || pageNumOf(textOf(el))) continue;
        const lab = label(el);
        const hint = hints(el);
        if (EDGE_HINT_RE.test(lab) || EDGE_HINT_RE.test(hint)) continue;
        if (!nextEl && (PAGE_NEXT_RE.test(lab) || /다음\s*페이지|next\s*page/i.test(hint) || (!/[\p{L}\d]/u.test(textOf(el)) && NEXT_HINT_RE.test(hint)))) { nextEl = el; nextHow = 'arrow'; }
        if (!prevEl && (PAGE_PREV_RE.test(lab) || /이전\s*페이지|prev(ious)?\s*page/i.test(hint) || (!/[\p{L}\d]/u.test(textOf(el)) && PREV_HINT_RE.test(hint)))) prevEl = el;
      }
    };
    if (best) {
      look(best.box);
      if (!nextEl && !prevEl && best.box.parentElement) look(best.box.parentElement);
      // 이름표도 없는 화살표: 번호들 바로 뒤(앞)에 있는, 글자 없는 단추
      if (!nextEl || !prevEl) {
        const root = best.box.parentElement && best.box.parentElement !== document.body ? best.box.parentElement : best.box;
        const first = best.els[0];
        const last = best.els[best.els.length - 1];
        const bare = [...root.querySelectorAll(CLICK_SEL)].filter((el) => isVisible(el) && !/[\p{L}\d]/u.test(textOf(el)) && !EDGE_HINT_RE.test(hints(el)) && !el.contains(first) && !el.contains(last));
        const after = bare.filter((el) => docOrder(last, el) < 0);
        const before = bare.filter((el) => docOrder(el, first) < 0);
        if (!nextEl && after.length && after.length <= 2 && !offEl(after[0])) { nextEl = after[0]; nextHow = 'arrow'; }
        if (!prevEl && before.length && before.length <= 2 && !offEl(before[before.length - 1])) prevEl = before[before.length - 1];
      }
    } else {
      // 번호 없이 [이전]·[다음]만 있는 페이지 넘기기: 페이지 넘기기다운 칸 안에 있고, 주문 목록 아래에 있을 때만.
      // 배너·슬라이드의 화살표, 머리글·떠 있는 막대 안의 화살표, 목록 위의 화살표는 아니다 (원인 찾기용으로 적어 둔다)
      const notes = [];
      let last;
      for (const el of document.querySelectorAll(CLICK_SEL)) {
        if (!isVisible(el) || offEl(el) || !PAGE_NEXT_RE.test(norm(textOf(el) || el.getAttribute('aria-label') || ''))) continue;
        let box = el.parentElement;
        for (let i = 0; box && i < 3 && !pagerish(box); i++) box = box.parentElement;
        if (!box || !pagerish(box)) continue;
        if (last === undefined) last = lastCardImg();
        const why = el.closest('header,aside,[role="banner"],[role="dialog"],[aria-modal="true"]') ? '머리글' : inSlider(el) ? '배너' : inFloating(el) ? '떠 있음' : last && docOrder(last, el) > 0 ? '목록 위' : '';
        if (notes.length < 4) notes.push(`${sketchEl(el)}${why ? ` (${why}: 안 씀)` : ''}`);
        if (why) continue;
        look(box);
        if (nextEl) break;
      }
      window.__rh._arrowNote = notes;
      if (!nextEl) return null;
    }
    let cur = 0;
    let curHow = '';
    if (best) {
      const { box, els, vals } = best;
      const pick = (el, how) => { if (!cur && el) { cur = pageNumOf(textOf(el)); curHow = how; } };
      pick(els.find((e) => NOW_WORD_RE.test(textOf(e))), 'word');
      pick(els.find((e) => pageChain(e, box).some(curMarked)), 'mark');
      const off = els.filter((e) => pageChain(e, box).some(offEl));
      if (off.length === 1 && els.length >= 2) pick(off[0], 'off');
      const unclickable = els.filter((e) => !e.closest(CLICK_SEL) && !isClickable(e));
      if (unclickable.length === 1 && els.length >= 2) pick(unclickable[0], 'plain');
      if (!cur) pick(lookOdd(els, box), 'look');
      if (!cur) { const u = urlPage(); if (vals.includes(u)) { cur = u; curHow = 'url'; } }
      if (!cur && guess.n && guess.url === location.href && vals.includes(guess.n)) { cur = guess.n; curHow = 'guess'; }
      for (const e of els) {
        const c = e.closest(CLICK_SEL) || (isClickable(e) ? e : null);
        if (c) c.setAttribute('data-rh-page', String(pageNumOf(textOf(e))));
      }
      const link = (n) => { const e = els.find((x) => pageNumOf(textOf(x)) === n); return e ? (e.closest(CLICK_SEL) || e) : null; };
      // 다음 번호가 보이면 번호를 누른다 (화살표는 '다음 묶음'으로 건너뛰는 화면도 있어서)
      if (cur && link(cur + 1)) { nextEl = link(cur + 1); nextHow = 'number'; }
      if (cur > 1 && link(cur - 1)) prevEl = link(cur - 1);
      // 지금 페이지가 보이는 번호의 끝이 아니면 화살표는 쓰지 않는다 (몇 페이지로 갈지 모른다)
      if (cur && nextHow === 'arrow' && cur < Math.max(...vals)) { nextEl = null; nextHow = ''; }
      if (!cur && nextHow === 'arrow') { nextEl = null; nextHow = ''; }
    }
    if (nextEl) nextEl.setAttribute('data-rh-pnext', '1');
    if (prevEl) prevEl.setAttribute('data-rh-pprev', '1');
    const vals = best ? best.vals : [];
    // 원인 찾기용: 페이지 번호로 본 칸 (예: div.Pagination_box) — 페이지 번호가 아닌 것을 잘못 잡았는지 볼 때
    const boxCls = best ? clsOf(best.box).split(/\s+/).filter(Boolean)[0] || '' : '';
    const where = best ? best.box.tagName.toLowerCase() + (boxCls ? '.' + boxCls.slice(0, 28) : '') : '';
    return { cur, max: vals.length ? Math.max(...vals) : 0, nums: vals, hasNext: !!nextEl, hasPrev: !!prevEl, where, curHow, nextHow };
  }

  /** 지금 페이지로 기억해 둔 번호를 바꾼다 (누른 번호로 넘어가지 않았을 때 되돌리기). 0이면 잊는다 */
  function pageGuess(n) {
    guess.n = Number(n) || 0;
    guess.url = location.href;
  }

  /** n페이지 링크에 data-rh-page 표시가 있으면 true */
  function markPage(n) {
    findPager();
    return !!document.querySelector(`[data-rh-page="${Number(n)}"]`);
  }

  /** 원인 찾기용: 페이지 번호 칸의 생김새 (못 찾았으면 빈 목록) */
  function pagerOutline() {
    findPager();
    const box = window.__rh._pagerBox;
    if (!box || !box.isConnected) return [];
    // 번호만 감싼 칸이면 한 칸 바깥까지 (앞뒤 화살표도 보이게)
    const up = box.parentElement;
    return pagerSketch(up && up !== document.body && textOf(up).length <= 200 ? up : box);
  }

  /**
   * 화면 글자의 짧은 지문. 페이지를 넘겼는지(리뷰쓰기 버튼이 없는 페이지끼리도), 목록이 다 그려졌는지 볼 때 쓴다.
   * (우리 화면은 body 밖에 있어서 들어가지 않는다)
   */
  function contentSig() {
    const t = (document.body && document.body.innerText) || '';
    let h = 5381;
    for (let i = 0; i < t.length && i < 80000; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
    return `${t.length}:${h >>> 0}`;
  }

  // ------------------------------------------------------------------ 목록 지문 (페이지가 정말 넘어갔는지) · 목록의 자리
  // 배너·슬라이드·광고 칸: 그림이 저절로 바뀌기도 하고, 화살표·번호가 페이지 넘기기처럼 생겼다
  const SKIP_BOX_RE = /(banner|bnr|carousel|swiper|slick|slide|flicking|rolling|promotion|advert|(^|[\s_-])ad([\s_-]|$))/i;
  const inSlider = (el, levels = 8) => {
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < levels; i++, p = p.parentElement) {
      if (SKIP_BOX_RE.test(clsOf(p)) || SKIP_BOX_RE.test(p.id || '')) return true;
    }
    return false;
  };
  /** 화면에 떠 있는 작은 칸(위·아래 막대, 떠 있는 단추, 팝업) 안인지. 화면 전체를 덮는 앱 틀(position:fixed)은 아니다 */
  const inFloating = (el, levels = 8) => {
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < levels; i++, p = p.parentElement) {
      const pos = getComputedStyle(p).position;
      if ((pos === 'fixed' || pos === 'sticky') && p.getBoundingClientRect().height < window.innerHeight * 0.6) return true;
    }
    return false;
  };
  /**
   * 상품 그림이 있는 카드 안인지 (카드마다 있는 점 세 개 단추 등): 위로 올라가다 처음 만난, 상품 그림을 품은 칸이
   * 그림 3개 이하·글자 600자 이하이고 머리글을 품지 않으면 카드로 본다 (목록 전체나 화면 틀은 아니다)
   */
  const inCardBox = (el) => {
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 6; i++, p = p.parentElement) {
      if (!p.getElementsByTagName('img').length) continue;
      const n = bigImages(p).length;
      if (!n) continue;
      return n <= 3 && textOf(p).length <= 600 && !p.querySelector('header,nav,h1');
    }
    return false;
  };
  // 화면에 보이지 않는 이름표 (blind·sr-only 등): 글자 없는 단추에 붙는 '더보기'·'다음' 같은 글
  const BLIND_RE = /(^|[\s_-])(blind|sr[-_]?only|screen[-_]?out|visually[-_]?hidden|a11y[-_]?hidden|offscreen|ir)($|[\s_-])/i;
  const hiddenLabel = (node, root) => {
    for (let p = node.parentElement; p; p = p.parentElement) {
      if (BLIND_RE.test(clsOf(p))) return true;
      const st = getComputedStyle(p);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0' || st.fontSize === '0px') return true;
      if (/^rect\(0/.test(st.clip || '') || /inset\((50|100)%/.test(st.clipPath || '')) return true;
      const r = p.getBoundingClientRect();
      if ((r.width <= 2 || r.height <= 2) && st.overflow !== 'visible') return true;
      if (p === root) break;
    }
    return false;
  };
  /** 화면에 실제로 보이는 글자 (숨은 이름표는 뺀다) */
  const shownText = (el) => {
    let t = '';
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.textContent.trim() && !hiddenLabel(n, el)) t += ` ${n.textContent}`;
    }
    return norm(t);
  };
  /** 원인 찾기용: 요소 한 줄 요약 — 태그.class "보이는 글자" 또는 (이름표 "숨은 글") */
  const sketchEl = (el) => {
    const cls = clsOf(el).split(/\s+/).filter(Boolean)[0] || '';
    const shown = shownText(el);
    const label = shown ? `"${shown.slice(0, 14)}"` : `(이름표 "${textOf(el).slice(0, 10)}")`;
    return `${el.tagName.toLowerCase()}${cls ? `.${cls.slice(0, 24)}` : ''} ${label}`;
  };
  // 주문 카드다운 글자 (추천 상품 칸 같은 것과 가르려고)
  const ORDERISH_RE = /(구매\s*확정|배송\s*(완료|중|준비)|결제|주문|취소|반품|교환|환불)/;
  const hashStr = (t) => {
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  };
  /** 상품 그림 하나가 속한 카드의 짧은 글: 그림 설명·상품 이름 줄·날짜 (그림 주소는 늦게 바뀌기도 해서 글이 없을 때만) */
  const cardKey = (img) => {
    let block = null;
    for (let p = img.parentElement, i = 0; p && i < 5 && p !== document.body; i++, p = p.parentElement) {
      const n = textOf(p).length;
      if (n > 300) break;
      if (n >= 8) { block = p; break; }
    }
    const up = block && block.parentElement;
    const wide = up && up !== document.body && textOf(up).length <= 400 ? up : block;
    const lines = block ? String(block.innerText || '').split('\n').map(norm).filter(Boolean) : [];
    const name = lines.find((l) => l.length >= 4 && l.length <= 80 && !NOISE_LINE.test(l) && !PRICE_LINE.test(l) && !DATE_LINE.test(l) && !WRITE_RE.test(l) && !/^[\d\s,.:\-/()]+$/.test(l)) || '';
    const dm = wide ? String(wide.innerText || '').match(DATE_ANY) : null;
    const key = `${norm(img.alt || '').slice(0, 40)}|${name.slice(0, 40)}|${dm ? norm(dm[0]) : ''}`;
    if (key !== '||') return { key, orderish: Boolean(dm) || Boolean(wide && ORDERISH_RE.test(textOf(wide))) };
    const src = String(img.currentSrc || img.src || '').split('?')[0];
    return src ? { key: 'src:' + src.slice(-60), orderish: false } : null;
  };

  /**
   * 지금 화면에 보이는 주문 목록의 지문: 상품 그림이 있는 카드마다 짧은 글의 해시 ('I…', 최대 400개).
   * 주문 카드다운 것(날짜·구매확정 등)이 있으면 그것만 쓴다. 페이지 번호·배너·머리글·떠 있는 칸 안은 뺀다.
   * 그림이 없으면 화면의 날짜들('D…'), 그것도 없으면 화면 글자('T…') 하나.
   * 페이지를 넘긴 뒤 이것이 바뀌어야 정말 넘어간 것으로 본다 (화면 어딘가의 글자나 페이지 번호 표시만 바뀐 것은 아니다).
   */
  /** 주문 카드의 상품 그림들 (문서 순서, 최대 400개). 페이지 번호·머리글·배너·떠 있는 칸 안은 뺀다 */
  function cardImages() {
    const box = window.__rh && window.__rh._pagerBox;
    const out = [];
    for (const img of bigImages(document.body || document.documentElement)) {
      if (out.length >= 400) break;
      if (box && box.isConnected && box.contains(img)) continue;
      if (img.closest('header,nav,footer,aside')) continue;
      if (inSlider(img, 6) || inFloating(img, 6)) continue;
      out.push(img);
    }
    return out;
  }

  /** 주문 목록의 마지막 카드 그림 (주문 카드다운 것을 뒤에서부터 찾고, 없으면 마지막 그림). [더보기]·화살표가 목록 아래인지 볼 때 */
  function lastCardImg() {
    const imgs = cardImages();
    for (let i = imgs.length - 1; i >= 0 && i >= imgs.length - 30; i--) {
      const c = cardKey(imgs[i]);
      if (c && c.orderish) return imgs[i];
    }
    return imgs.length ? imgs[imgs.length - 1] : null;
  }

  /**
   * el이 주문 목록 아래(마지막 카드 뒤)에 있고, 그 마지막 카드 안의 단추(점 세 개 등)는 아닌지:
   * 둘을 함께 품은 가장 가까운 칸에 상품 그림이 둘 이상 있어야 카드 밖이다
   */
  function afterList(last, el) {
    if (!last || docOrder(last, el) >= 0) return false;
    let p = el.parentElement;
    while (p && !p.contains(last)) p = p.parentElement;
    return Boolean(p) && bigImages(p).length >= 2;
  }

  /** 원인 찾기용: 마지막 주문 카드 아래(뒤)에 있는 누를 수 있는 것들 (목록을 더 불러오는 단추를 못 알아볼 때 보려고) */
  function belowList() {
    const last = lastCardImg();
    if (!last) return [];
    const out = [];
    for (const el of document.querySelectorAll(CLICK_SEL)) {
      if (out.length >= 8) break;
      if (!afterList(last, el) || !isVisible(el) || inCardBox(el)) continue;
      out.push(sketchEl(el));
    }
    return out;
  }

  function listPrint() {
    const cards = [];
    for (const img of cardImages()) {
      const c = cardKey(img);
      if (c) cards.push(c);
    }
    const orders = cards.filter((c) => c.orderish);
    const out = [...new Set((orders.length ? orders : cards).map((c) => 'I' + hashStr(c.key)))];
    if (out.length) return out;
    const text = String((document.body && document.body.innerText) || '').slice(0, 60000);
    const dates = text.match(new RegExp(DATE_ANY.source, 'g')) || [];
    if (dates.length >= 2) return ['D' + hashStr(dates.slice(0, 60).map(norm).join(','))];
    return ['T' + hashStr(text)];
  }

  // ------------------------------------------------------------------ 작성 화면
  const SUBMIT_PRIMARY = /^(리뷰\s*|후기\s*|상품평\s*)?(등록|등록\s*하기|작성\s*완료|작성\s*하기|올리기|제출(\s*하기)?)(\s*[(+].*)?$/;
  const SUBMIT_SECONDARY = /^(완료|저장|저장\s*하기|확인)$/;
  const CANCEL_RE = /(취소|닫기|임시\s*저장|이전|삭제|나가기|돌아가기)/;
  const TEXT_HINT = /(리뷰|후기|상품평|내용|평가|솔직|의견|상세|느낌|경험|review|content|comment|opinion)/i;
  const TEXT_BAD = /(문의|신고|배송\s*요청|메모|요청\s*사항|검색|search)/i;

  function textAreas() {
    const list = [...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable=""]')]
      .filter((el) => isVisible(el) && !el.disabled && !el.readOnly);
    return list.map((el) => {
      const r = el.getBoundingClientRect();
      const hint = attrBlob(el) + ' ' + labelText(el);
      let score = r.width * r.height;
      if (TEXT_HINT.test(hint)) score += 50000;
      if (TEXT_BAD.test(hint)) score -= 80000;
      if (r.width < 120 || r.height < 24) score -= 60000;
      return { el, score };
    }).sort((a, b) => b.score - a.score);
  }

  function hasForm() {
    const t = textAreas();
    return t.length > 0 && t[0].score > 0;
  }

  function submitCandidates(root) {
    const out = [];
    for (const el of root.querySelectorAll('button,a,[role="button"],input[type="submit"],input[type="button"]')) {
      if (!isVisible(el)) continue;
      const t = textOf(el);
      if (!t || t.length > 25 || CANCEL_RE.test(t)) continue;
      let p = 0;
      if (SUBMIT_PRIMARY.test(t)) p = 3;
      else if (/^(리뷰\s*)?등록/.test(t)) p = 2;
      else if (SUBMIT_SECONDARY.test(t)) p = 1;
      if (p) out.push({ el, p, t });
    }
    out.sort((a, b) => b.p - a.p || docOrder(b.el, a.el));
    return out;
  }

  function findRoot(textEl) {
    const form = textEl.closest('form');
    if (form && submitCandidates(form).length) return form;
    let cur = textEl.parentElement;
    while (cur && cur !== document.documentElement) {
      if (submitCandidates(cur).some((s) => s.p >= 2)) return cur;
      cur = cur.parentElement;
    }
    return document.body;
  }

  // 별점: 여러 방법을 차례로 시도한다.
  function starsFromRadios(root) {
    const groups = new Map();
    for (const r of root.querySelectorAll('input[type="radio"]')) {
      const k = r.name || '__';
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    for (const [name, list] of groups) {
      const byVal = new Map();
      for (const r of list) {
        const m = norm(r.value).match(/^([1-5])(\.0+)?$/);
        if (m && !byVal.has(+m[1])) byVal.set(+m[1], r);
      }
      if (byVal.size < 5) continue;
      const ctx = name + ' ' + list.map((r) => attrBlob(r) + ' ' + attrBlob(r.parentElement) + ' ' + labelText(r)).join(' ');
      let near = false;
      for (let c = list[0].parentElement, i = 0; c && i < 3; i++, c = c.parentElement) {
        if (/(별점|평점|만족|star|rating|score|grade|point)/i.test(attrBlob(c) + ' ' + textOf(c).slice(0, 60))) { near = true; break; }
      }
      if (!/(star|rating|score|grade|point|별|평점|만족)/i.test(ctx) && !near && list.length !== 5) continue;
      const inputs = [1, 2, 3, 4, 5].map((n) => byVal.get(n));
      const els = inputs.map((r) => {
        if (isVisible(r)) return r;
        const lab = (r.labels && r.labels[0]) || r.closest('label');
        if (lab && isVisible(lab)) return lab;
        return r.parentElement && isVisible(r.parentElement) ? r.parentElement : r;
      });
      return { strategy: 'radio', els, inputs };
    }
    return null;
  }

  function starsFromLabels(root) {
    const hits = [];
    const ATTRS = ['aria-label', 'title', 'alt', 'data-value', 'data-score', 'data-rating', 'data-star', 'data-rate', 'data-point', 'value'];
    for (const el of root.querySelectorAll('*')) {
      if (el.matches('textarea,input[type="text"],input[type="file"],option,select')) continue;
      let n = 0;
      for (const a of ATTRS) {
        const v = el.getAttribute(a);
        if (!v) continue;
        let m = null;
        if (a.indexOf('data-') === 0 || a === 'value') {
          if (/^[1-5]$/.test(v.trim()) && /(star|rating|score|rate|point|별|평점)/i.test(a + ' ' + attrBlob(el) + ' ' + attrBlob(el.parentElement))) m = [v, v.trim()];
        } else {
          m = v.match(/(?:별점|평점|star|rating|score)\s*([1-5])\s*(?:점|개|stars?)?|([1-5])\s*(?:점|개|stars?)(?!\s*만점)/i);
        }
        if (m) { n = +(m[1] || m[2]); break; }
      }
      if (n && isVisible(el)) hits.push({ el, n });
    }
    for (const depth of [1, 2, 3]) {
      const groups = new Map();
      for (const h of hits) {
        let p = h.el;
        for (let i = 0; i < depth && p; i++) p = p.parentElement;
        if (!p) continue;
        if (!groups.has(p)) groups.set(p, new Map());
        const g = groups.get(p);
        if (!g.has(h.n)) g.set(h.n, h.el);
      }
      for (const g of groups.values()) {
        if ([1, 2, 3, 4, 5].every((n) => g.has(n))) return { strategy: 'label', els: [1, 2, 3, 4, 5].map((n) => g.get(n)) };
      }
    }
    return null;
  }

  function starsFromStructure(root, textEl) {
    const conts = new Set();
    for (const el of root.querySelectorAll('[class*="star" i],[class*="rating" i],[class*="score" i],[class*="grade" i],[id*="star" i],[id*="rating" i],[class*="rate" i]')) conts.add(el);
    for (const el of root.querySelectorAll('h1,h2,h3,h4,h5,p,span,strong,legend,dt,label,div')) {
      if (el.children.length > 1) continue;
      if (/^(별점|평점|만족도|상품은\s*(어떠셨나요|만족하셨나요|어떠셨어요)\??|상품에\s*만족하셨나요\??)/.test(textOf(el))) {
        if (el.parentElement) conts.add(el.parentElement);
        if (el.parentElement && el.parentElement.parentElement) conts.add(el.parentElement.parentElement);
      }
    }
    const cands = [];
    for (const c of conts) {
      const parents = [c, ...c.querySelectorAll('*')].slice(0, 300);
      for (const p of parents) {
        const kids = [...p.children].filter(isVisible);
        if (kids.length !== 5 && kids.length !== 10) continue;
        if (!kids.every((k) => k.tagName === kids[0].tagName)) continue;
        if (!kids.every((k) => { const r = k.getBoundingClientRect(); return r.width <= 90 && r.height <= 90; })) continue;
        if (kids.some((k) => textOf(k).length > 6)) continue;
        if (kids.some((k) => k.matches('textarea,input[type="text"],input[type="file"]'))) continue;
        cands.push({ p, els: kids.length === 10 ? kids.filter((_, i) => i % 2 === 1) : kids });
      }
    }
    if (!cands.length) return null;
    cands.sort((a, b) => {
      const ab = docOrder(a.p, textEl) < 0 ? 0 : 1;
      const bb = docOrder(b.p, textEl) < 0 ? 0 : 1;
      return ab - bb || docOrder(b.p, a.p);
    });
    return { strategy: 'structure', els: cands[0].els };
  }

  const STAR_WORDS = [
    [1, /^(별로예요|별로에요|매우\s*불만족|불만족|최악이에요)$/],
    [2, /^(그냥\s*그래요|그저\s*그래요|조금\s*아쉬워요|아쉬워요)$/],
    [3, /^(보통이에요|보통)$/],
    [4, /^(좋아요|만족해요|만족)$/],
    [5, /^(최고예요|최고에요|아주\s*좋아요|매우\s*만족)$/],
  ];
  function starsFromWords(root) {
    const map = new Map();
    for (const el of root.querySelectorAll('button,label,a,[role="radio"],[role="button"],li')) {
      if (!isVisible(el)) continue;
      const t = textOf(el);
      for (const [n, re] of STAR_WORDS) if (re.test(t) && !map.has(n)) map.set(n, el);
    }
    if (map.size !== 5) return null;
    const els = [1, 2, 3, 4, 5].map((n) => map.get(n));
    const box = commonAncestor(els);
    if (!box || textOf(box).length > 200) return null;
    return { strategy: 'words', els };
  }

  function findStars(root, textEl) {
    return starsFromRadios(root) || starsFromLabels(root) || starsFromStructure(root, textEl) || starsFromWords(root);
  }

  function markStars(stars) {
    clearMarks(['data-rh-star', 'data-rh-star-input']);
    if (!stars) return;
    stars.els.forEach((el, i) => el.setAttribute('data-rh-star', String(i + 1)));
    if (stars.inputs) stars.inputs.forEach((el, i) => el && el.setAttribute('data-rh-star-input', String(i + 1)));
    window.__rh._starStrategy = stars.strategy;
  }

  function colorSig(el) {
    const parts = [];
    const add = (e) => {
      if (!e) return;
      const s = getComputedStyle(e);
      parts.push(s.color, s.fill, s.backgroundColor, s.backgroundImage, s.opacity, s.stroke);
    };
    add(el);
    add(el.querySelector('svg,path,i,span,img,em'));
    const img = el.tagName === 'IMG' ? el : el.querySelector('img');
    if (img) parts.push(img.currentSrc || img.src);
    return parts.join('|');
  }

  function starEls() {
    let els = [...document.querySelectorAll('[data-rh-star]')].sort((a, b) => +a.getAttribute('data-rh-star') - +b.getAttribute('data-rh-star'));
    if (els.length !== 5 || els.some((e) => !e.isConnected)) {
      const t = textAreas()[0];
      const root = document.querySelector('[data-rh-root]') || (t ? findRoot(t.el) : document.body);
      const s = findStars(root, t ? t.el : document.body);
      markStars(s);
      els = s ? s.els : [];
    }
    return els;
  }

  /** 누르기 전 별 모양(색)을 기억해 둔다: 5점처럼 모든 별이 같은 색이 되는 경우를 확인할 때 쓴다. */
  function starSigs() {
    const els = starEls();
    return els.length === 5 ? els.map(colorSig) : null;
  }

  function readStars(before) {
    const els = starEls();
    if (els.length !== 5) return { known: false, reason: 'no-stars' };
    const inputs = [...document.querySelectorAll('[data-rh-star-input]')].sort((a, b) => +a.getAttribute('data-rh-star-input') - +b.getAttribute('data-rh-star-input'));
    if (inputs.length === 5) {
      const idx = inputs.findIndex((r) => r.checked);
      return { known: true, value: idx + 1, how: 'radio' };
    }
    const states = els.map(activeState);
    if (states.some((s) => s !== null)) {
      const flags = states.map((s) => s === true);
      const count = flags.filter(Boolean).length;
      const lastOn = flags.lastIndexOf(true) + 1;
      if (count === lastOn) return { known: true, value: count, how: 'state' };
      if (count === 1) return { known: true, value: flags.indexOf(true) + 1, how: 'state-single' };
    }
    const box = commonAncestor(els);
    if (box) {
      const v = box.getAttribute('aria-valuenow') || box.getAttribute('data-value') || box.getAttribute('data-rating') || box.getAttribute('data-score');
      if (v && /^[0-5]$/.test(v.trim())) return { known: true, value: +v.trim(), how: 'container' };
    }
    const sigs = els.map(colorSig);
    const changes = [];
    for (let i = 1; i < 5; i++) if (sigs[i] !== sigs[i - 1]) changes.push(i);
    if (changes.length === 1) return { known: true, value: changes[0], how: 'color' };
    if (changes.length === 0) {
      // 다섯 개가 다 같은 색: 누르기 전과 다섯 개 모두 달라졌으면 5점이 켜진 것
      if (Array.isArray(before) && before.length === 5 && sigs.every((s, i) => s !== before[i])) return { known: true, value: 5, how: 'color-all' };
      return { known: false, reason: 'all-same' };
    }
    return { known: false, reason: 'mixed' };
  }

  // 별점 말고 고르는 질문들 (예: "맛은 어떤가요?")
  // 질문처럼 생긴 글: 선택지 바로 앞에 있는 것을 먼저 쓴다. 질문 여럿이 한 칸 안에 이어 있으면
  // 점수가 가장 높은 글이 앞 질문의 것일 수 있다 ('촉촉함은 어떤가요?' 아래 '트러블케어가 되었나요?').
  const NEAR_Q = /(\?|어떠|어떤|어때|나요|까요|정도|느낌|평가)/;
  function questionTextFor(container, firstOpt) {
    let best = '';
    let bestScore = -1;
    let near = '';
    // 앞 질문의 선택지(단추·입력칸)보다 앞에 있는 글은 앞 질문의 것이다
    let prevCtl = null;
    for (const c of container.querySelectorAll('input,button,select,textarea,[role="radio"],[role="button"]')) {
      if (c !== firstOpt && !c.contains(firstOpt) && !firstOpt.contains(c) && docOrder(c, firstOpt) < 0) prevCtl = c;
    }
    for (const el of container.querySelectorAll('legend,h1,h2,h3,h4,h5,h6,dt,strong,b,p,label,span,div,em')) {
      if (el.contains(firstOpt) || el.querySelector('input,button,textarea,select')) continue;
      if (docOrder(el, firstOpt) > 0) continue;
      if (prevCtl && (el.contains(prevCtl) || docOrder(el, prevCtl) < 0)) continue;
      const t = textOf(el);
      if (t.length < 2 || t.length > 80 || /^[\s*()]*(필수|선택)?[\s*()]*$/.test(t)) continue;
      let s = 1;
      if (/\?$/.test(t)) s += 2;
      if (/(어떠|어떤|어때|만족|정도|느낌|평가)/.test(t)) s += 1;
      if (t.length >= 4) s += 1;
      if (s >= bestScore) { bestScore = s; best = t; }
      if (NEAR_Q.test(t)) near = t; // 문서 차례로 보므로 마지막 것이 선택지에 가장 가깝다
    }
    if (near || best) return (near || best).replace(/\s*\(?필수\)?\s*$/, '').replace(/\s*\*\s*$/, '');
    let prev = container.previousElementSibling;
    for (let i = 0; prev && i < 2; i++, prev = prev.previousElementSibling) {
      const t = textOf(prev);
      if (t.length >= 2 && t.length <= 80) return t;
    }
    return norm(container.getAttribute('aria-label') || '');
  }

  /**
   * 선택지에 글자가 없을 때 (예: 동그라미 ○─○─○ 만 있고 글자는 아랫줄 '별로예요 잘모르겠어요 아주좋아요'):
   * 선택지 묶음 바로 아래·위 줄에서 선택지 수와 같은 개수의 짧은 글자를 찾아 차례로 맞춘다. 못 찾으면 null.
   */
  function rowLabels(group, n) {
    const tryRow = (row) => {
      if (!row || row.nodeType !== 1 || !isVisible(row) || row.querySelector('input,button,textarea,select,[role="radio"],[role="button"]')) return null;
      let items = [...row.children].filter(isVisible);
      if (items.length === 1 && items[0].children.length) items = [...items[0].children].filter(isVisible); // 한 겹 더 싸인 줄
      if (items.length !== n) return null;
      const texts = items.map(textOf);
      return texts.every((t) => t && t.length <= 15) ? texts : null;
    };
    for (let el = group, depth = 0; el && depth < 2; el = el.parentElement, depth++) {
      const got = tryRow(el.nextElementSibling) || tryRow(el.previousElementSibling);
      if (got) return got;
    }
    return null;
  }

  /** 선택지 글자: 보이는 글자 → aria-label·title (글자 없는 동그라미 단추) */
  const optLabel = (el) => textOf(el) || norm((el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title'))) || '');

  function findQuestions(root, stars, textEl) {
    const starEls = stars ? stars.els : [];
    const starInputs = stars && stars.inputs ? stars.inputs : [];
    const starBox = starEls.length ? commonAncestor(starEls) : null;
    const inStars = (el) => !!(starBox && starBox.contains(el)) || starInputs.includes(el);
    const out = [];
    const used = new Set();
    // 같은 선택지를 두 번 질문으로 잡지 않도록: 이미 쓴 요소를 품거나 그 안에 있으면 쓴 것으로 본다.
    const isUsed = (el) => { for (const u of used) if (u === el || u.contains(el) || el.contains(u)) return true; return false; };

    const groups = new Map();
    for (const r of root.querySelectorAll('input[type="radio"]')) {
      if (inStars(r)) continue;
      const k = r.name || ('__' + groups.size);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(r);
    }
    for (const list of groups.values()) {
      if (list.length < 2 || list.length > 8) continue;
      const box = commonAncestor(list);
      const opts = list.map((r) => {
        const lab = (r.labels && r.labels[0]) || r.closest('label');
        const el = isVisible(r) ? r : (lab && isVisible(lab) ? lab : (r.parentElement || r));
        used.add(el);
        used.add(r);
        if (lab) used.add(lab);
        return { el, label: labelText(r) || norm(r.getAttribute('aria-label') || r.getAttribute('title') || '') };
      });
      if (opts.some((o) => !o.label)) {
        const row = box && rowLabels(box, opts.length);
        opts.forEach((o, j) => { o.label = (row && row[j]) || o.label || norm(list[j].value); });
      }
      const container = (box && box.parentElement) || box || root;
      out.push({
        text: questionTextFor(container, list[0]) || '선택 항목',
        required: list.some((r) => r.required) || /필수|\*/.test(textOf(container).slice(0, 120)),
        options: opts,
        selected: list.findIndex((r) => r.checked),
      });
    }

    for (const g of root.querySelectorAll('[role="radiogroup"]')) {
      if (inStars(g) || (starBox && g.contains(starBox))) continue;
      const radios = [...g.querySelectorAll('[role="radio"]')].filter(isVisible);
      if (radios.length < 2 || radios.length > 8 || radios.some(isUsed)) continue;
      radios.forEach((r) => used.add(r));
      const by = g.getAttribute('aria-labelledby');
      const labelled = by ? by.split(/\s+/).map((id) => textOf(document.getElementById(id))).join(' ') : '';
      let labels = radios.map(optLabel);
      if (labels.some((l) => !l)) { const row = rowLabels(g, radios.length); if (row) labels = row; }
      out.push({
        text: norm(g.getAttribute('aria-label')) || labelled || questionTextFor(g.parentElement || g, radios[0]) || '선택 항목',
        required: g.getAttribute('aria-required') === 'true',
        options: radios.map((r, j) => ({ el: r, label: labels[j] || '' })),
        selected: radios.findIndex((r) => r.getAttribute('aria-checked') === 'true'),
      });
    }

    // 단추 묶음 (예: [편해요] [보통이에요] [불편해요], 또는 선을 잇는 동그라미 ○─○─○ 와 아랫줄 글자)
    const QUESTION_LIKE = /(\?|어떠|어떤|어때|만족|느낌|정도|맞나요|괜찮|평가)/;
    const OPT_SEL = 'button,[role="button"],[role="radio"],[role="option"],label,a';
    for (const p of root.querySelectorAll('ul,ol,div,fieldset,span')) {
      if (textEl && p.contains(textEl)) continue;
      const kids = [...p.children].filter(isVisible);
      if (kids.length < 2 || kids.length > 9) continue;
      const pairs = kids.map((k) => [k, k.matches(OPT_SEL) ? k : k.querySelector(OPT_SEL)]);
      const btns = pairs.map((x) => x[1]).filter(Boolean);
      if (btns.length < 2 || btns.length > 7) continue;
      if (pairs.some(([k, b]) => !b && textOf(k))) continue; // 단추가 아닌 칸은 글자 없는 장식(동그라미를 잇는 선 등)만
      if (btns.some((b) => isUsed(b) || inStars(b) || starEls.includes(b))) continue;
      let labels = btns.map(optLabel);
      if (labels.some((l) => !l)) {
        const row = rowLabels(p, btns.length);
        if (!row) continue;
        labels = row;
      }
      if (labels.some((l) => !l || l.length > 15)) continue;
      if (labels.some((l) => SUBMIT_PRIMARY.test(l) || SUBMIT_SECONDARY.test(l) || CANCEL_RE.test(l) || /사진|첨부|파일|이미지|동영상/.test(l))) continue;
      const q = questionTextFor(p.parentElement || p, btns[0]);
      if (!q || !QUESTION_LIKE.test(q)) continue;
      btns.forEach((b) => used.add(b));
      const on = pairs.filter((x) => x[1]).map(([k, b]) => activeState(b) === true || (k !== b && activeState(k) === true));
      out.push({ text: q, required: /필수|\*/.test(q), options: btns.map((b, j) => ({ el: b, label: labels[j] })), selected: on.indexOf(true) });
    }

    clearMarks(['data-rh-opt']);
    return out.slice(0, 10).map((q, i) => {
      const options = q.options.map((o, j) => {
        const id = 'q' + i + 'o' + j;
        o.el.setAttribute('data-rh-opt', id);
        return { id, label: o.label.slice(0, 40) };
      });
      const text = q.text.slice(0, 80);
      return {
        id: 'q' + i, text, required: q.required,
        optional: /\(\s*선택\s*\)|선택\s*사항/.test(text), // '(선택)'이라고 적힌 질문(피부 타입 등)은 사용자 몫
        options, selected: q.selected >= 0 ? options[q.selected].id : null,
      };
    });
  }

  function countPreviews(root) {
    let n = 0;
    for (const img of root.querySelectorAll('img')) {
      if (!isVisible(img) || img.closest('[data-rh-star]')) continue;
      const src = img.currentSrc || img.src || '';
      const around = clsOf(img) + ' ' + clsOf(img.parentElement) + ' ' + clsOf(img.parentElement && img.parentElement.parentElement);
      if (/^(blob:|data:image)/.test(src) || /(thumb|preview|photo|upload|attach)/i.test(around)) n++;
    }
    for (const el of root.querySelectorAll('[style*="background-image"]')) {
      if (/url\((['"]?)(blob:|data:image)/.test(el.getAttribute('style') || '')) n++;
    }
    return n;
  }

  function analyzeForm() {
    clearMarks(['data-rh', 'data-rh-root']);
    const ta = textAreas();
    if (!ta.length || ta[0].score <= 0) return { ok: false };
    const textEl = ta[0].el;
    textEl.setAttribute('data-rh', 'text');
    const root = findRoot(textEl);
    root.setAttribute('data-rh-root', '1');

    const subs = submitCandidates(root);
    if (subs.length) subs[0].el.setAttribute('data-rh', 'submit');

    let summary = null;
    for (const inp of root.querySelectorAll('input[type="text"],input:not([type]),input[type="search"]')) {
      if (!isVisible(inp) || inp.disabled || inp.readOnly) continue;
      const hint = attrBlob(inp) + ' ' + labelText(inp) + ' ' + textOf(inp.parentElement && inp.parentElement.previousElementSibling);
      if (/(한\s*줄|요약|제목|headline|summary|title|한마디)/i.test(hint)) {
        inp.setAttribute('data-rh', 'summary');
        summary = { max: inp.maxLength > 0 ? inp.maxLength : 0 };
        break;
      }
    }

    let file = null;
    let photoButton = false;
    const fileInputs = [...root.querySelectorAll('input[type="file"]')];
    const allFiles = fileInputs.length ? fileInputs : [...document.querySelectorAll('input[type="file"]')];
    const imgFile = allFiles.find((f) => !f.disabled && (!f.accept || /image|jpe?g|png|\*/i.test(f.accept)));
    if (imgFile) {
      imgFile.setAttribute('data-rh', 'file');
      file = { multiple: !!imgFile.multiple, accept: imgFile.accept || '' };
    } else {
      for (const el of root.querySelectorAll('button,a,[role="button"],label')) {
        const t = textOf(el);
        if (t.length <= 20 && /(사진|이미지|포토|카메라|첨부)/.test(t) && isVisible(el)) {
          el.setAttribute('data-rh', 'photo-btn');
          photoButton = true;
          break;
        }
      }
    }

    const stars = findStars(root, textEl);
    markStars(stars);
    const questions = findQuestions(root, stars, textEl);

    const rootText = textOf(root);
    // 리뷰 작성 화면다운지 (문의하기·댓글 글칸과 구분할 때 쓴다)
    const reviewish = /(리뷰|후기|상품평|구매평)/.test(rootText + ' ' + document.title) && /(만족|별점|평점|어떠|어땠|평가|솔직)/.test(rootText);
    const minM = rootText.match(/(?:최소|적어도)\s*(\d{1,3})\s*자|(\d{1,3})\s*자\s*이상/);
    const maxM = rootText.match(/사진[^.\n]{0,30}?최대\s*(\d{1,2})\s*(?:장|개)|최대\s*(\d{1,2})\s*(?:장|개)[^.\n]{0,12}(?:사진|이미지|첨부)/);
    const tr = textEl.getBoundingClientRect();
    return {
      ok: true,
      url: location.href,
      inFrame: window.top !== window,
      textKind: textEl.tagName === 'TEXTAREA' ? 'textarea' : 'editable',
      textSize: [Math.round(tr.width), Math.round(tr.height)],
      submit: subs.length ? subs[0].t : '',
      submitDisabled: subs.length ? !!(subs[0].el.disabled || subs[0].el.getAttribute('aria-disabled') === 'true') : false,
      summary,
      file,
      photoButton,
      stars: stars ? { strategy: stars.strategy, count: stars.els.length } : null,
      questions,
      minChars: minM ? +(minM[1] || minM[2]) : 0,
      maxPhotos: maxM ? +(maxM[1] || maxM[2]) : 0,
      previews: countPreviews(root),
      rootIsBody: root === document.body,
      reviewish,
    };
  }

  /** 글칸 없이 별점부터 고르게 하는 작성 화면용: 리뷰 작성 문구가 있는 화면에서만 별점을 찾아 표시한다. */
  function starsOnly() {
    const body = textOf(document.body).slice(0, 20000);
    if (!/(별점|평점|만족하셨|어떠셨|어땠나요|(리뷰|후기)\s*(쓰기|작성))/.test(body)) return { ok: false };
    clearMarks(['data-rh-root']);
    const stars = findStars(document.body, document.body);
    markStars(stars);
    return stars ? { ok: true, strategy: stars.strategy } : { ok: false };
  }

  /**
   * 원인 찾기용 요약 (사용자가 복사해서 보내 준다): '리뷰'·별점 글자 근처 요소, 글칸, 별처럼 생긴 묶음.
   * 개인정보가 섞이지 않도록 글자는 짧게 자르고, 숫자가 길게 이어지면 가린다.
   */
  function outline() {
    const out = [];
    const mask = (t) => norm(t).replace(/\d{4,}/g, '#').slice(0, 22);
    const desc = (el) => {
      if (!el || el.nodeType !== 1) return '?';
      const cls = (clsOf(el).split(/\s+/).filter(Boolean).slice(0, 2).join('.') || '').slice(0, 28);
      const role = el.getAttribute('role');
      return el.tagName.toLowerCase() + (cls ? '.' + cls : '') + (role ? '[' + role + ']' : '') + (el.getAttribute('aria-label') ? '{' + mask(el.getAttribute('aria-label')) + '}' : '');
    };
    const seen = new Set();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (/(리뷰|후기|별점|평점|등록|만족)/.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP),
    });
    for (let n = walker.nextNode(); n && out.length < 24; n = walker.nextNode()) {
      const el = n.parentElement;
      if (!el || seen.has(el)) continue;
      seen.add(el);
      let click = el;
      for (let i = 0; click && i < 4 && !isClickable(click); i++) click = click.parentElement;
      out.push((isVisible(el) ? '' : '(숨김) ') + desc(el) + ' "' + mask(n.nodeValue) + '"' + (click && isClickable(click) ? ' ← ' + desc(click) : ''));
    }
    for (const el of document.querySelectorAll('textarea,[contenteditable="true"],input[type="radio"],input[type="file"]')) {
      if (out.length >= 34) break;
      out.push('입력칸 ' + desc(el) + (el.getAttribute('placeholder') ? ' "' + mask(el.getAttribute('placeholder')) + '"' : '') + (el.name ? ' name=' + mask(el.name) : '') + (isVisible(el) ? '' : ' (숨김)'));
    }
    for (const el of document.querySelectorAll('[class*="star" i],[class*="rating" i],[class*="score" i]')) {
      if (out.length >= 40) break;
      const kids = [...el.children];
      if (kids.length >= 5 && kids.length <= 10) out.push('별 후보 ' + desc(el) + ' 자식 ' + kids.length + '개 ' + desc(kids[0]));
    }
    const frames = document.querySelectorAll('iframe').length;
    if (frames) out.push('iframe ' + frames + '개');
    return out;
  }

  // ------------------------------------------------------------------ 등록 결과
  const SUCCESS_RE = /((리뷰|후기|상품평)[이가을를]?\s*(정상적으로\s*)?(등록|작성)\s*(되었|됐|완료|했)|등록\s*(이\s*)?완료|작성\s*(이\s*)?완료|등록되었습니다|소중한\s*(리뷰|후기)\s*감사)/g;
  const ERROR_RE = /(선택해\s*주세요|입력해\s*주세요|필수\s*(항목|입력|선택)|최소\s*\d+\s*자|\d+\s*자\s*이상\s*(입력|작성)|등록할\s*수\s*없|실패|오류가|다시\s*시도|잠시\s*후|금지어|부적절)/;

  function visibleErrorTexts() {
    const out = new Set();
    const root = document.querySelector('[data-rh-root]') || document.body;
    for (const el of root.querySelectorAll('p,span,div,em,strong,li,small')) {
      if (el.children.length > 2) continue;
      const t = textOf(el);
      if (t.length < 4 || t.length > 80) continue;
      if (ERROR_RE.test(t) && isVisible(el)) out.add(t);
    }
    return [...out].slice(0, 10);
  }

  function outcomeSnapshot() {
    const body = textOf(document.body).slice(0, 30000);
    return { success: [...new Set(body.match(SUCCESS_RE) || [])], errors: visibleErrorTexts(), url: location.href };
  }

  function pageOutcome(baseline) {
    const b = baseline || { success: [], errors: [] };
    const now = outcomeSnapshot();
    const textEl = document.querySelector('[data-rh="text"]');
    return {
      newSuccess: now.success.filter((s) => !(b.success || []).includes(s)),
      newErrors: now.errors.filter((s) => !(b.errors || []).includes(s)),
      formGone: !textEl || !isVisible(textEl),
      url: location.href,
    };
  }

  window.__rh = {
    version: VERSION,
    scanTargets,
    markTarget,
    markMore,
    listSize,
    scrollEnd,
    findPager,
    markPage,
    pagerOutline,
    pageGuess,
    contentSig,
    listPrint,
    moreOutline,
    belowList,
    arrowNote: () => (window.__rh && window.__rh._arrowNote) || [],
    hasForm,
    analyzeForm,
    starsOnly,
    outline,
    starSigs,
    readStars,
    outcomeSnapshot,
    pageOutcome,
    _last: [],
    _scroller: null,
    _pagerBox: null,
    _arrowNote: [],
  };
  return VERSION;
}

// ---------------------------------------------------------------- iphone/main.js
/* global GM, norm, buildDraft, RATING_LABELS, installAgent, chooseAnswer, textPointsFromGuide, earnedPointsFromText, itemPoints, pointsSummary, won, BASE_TEXT_POINTS */
// 아이폰 사파리(Userscripts 앱)에서 네이버 화면 위에 도는 리뷰 도우미.
// build.mjs가 이 파일을 lib/pure.js·lib/answers.js·lib/points.js·lib/draft.js·lib/agent.js와 하나로 묶어 naver-review.user.js를 만든다.
// (그래서 여기서는 norm, buildDraft, RATING_LABELS, installAgent, chooseAnswer, 적립 포인트 함수들을 그냥 쓴다)
//
// 하는 일
//  - 리뷰쓰기 버튼이 있는 화면(네이버페이 결제내역 등): 아래에 [★ 리뷰 쓸 상품 N개]를 띄운다.
//    누르면 [더보기]·끝까지 내리기·다음 페이지까지 따라가며 리뷰 쓸 상품을 모두 모으고, 상품마다 별점을 고르게 한다.
//    [N개 올리기] → 상품마다 (그 상품이 있는 페이지에서) 리뷰쓰기를 열고, 고른 별점을 누르고,
//    별점에 맞는 글을 넣고, 추가 질문에 답하고, 잠깐 기다렸다가 등록하고, 목록으로 돌아와 다음 상품을 한다.
//    작성 화면이 같은 탭이든, 새 창이든, 화면 위 창(안쪽 창 포함)이든 따라간다.
//    여러 화면을 오가므로 진행 상황은 GM 저장소(+같은 탭이면 sessionStorage)에 둔다.
//    목록으로 돌아오면 목록이 다 그려질 때까지 기다렸다가 다음 상품을 찾고, 못 올린 상품은 끝에 한 번 더 해 본다.
//  - 리뷰 작성 화면을 직접 열었을 때: 위에 별점 막대를 띄운다. 별점을 누르면 글을 넣고 등록한다.
// 원칙
//  - 별점은 사용자가 고른 것만 쓴다. 글은 별점에 맞는 무난한 문장만 쓰고, 써 보지 않은 경험은 지어내지 않는다.
//  - 사이트가 묻는 추가 질문(사이즈·맛 등)은 고른 별점에 맞춰 답한다 (4~5점: 가장 좋은 답, 3점 이하: '보통').
//    좋고 나쁨을 알 수 없는 질문은 사용자가 직접 고른다. 설정에서 끌 수 있다.
//  - 별점이 제대로 눌렸는지 확인할 수 없으면 등록하지 않고 사용자에게 확인을 맡긴다.

const RH_VERSION = "1.3.7";
const IS_TOP = window.top === window;
const KEYS = { queue: 'rh.queue', history: 'rh.history', settings: 'rh.settings', collect: 'rh.collect' };
const OPEN_WAIT = 12000; // 리뷰쓰기를 누른 뒤 작성 화면을 기다리는 시간 (넘으면 직접 눌러 달라고 한다: 새 창이 막혔을 때)
const OPEN_GIVEUP = 30000; // 목록이 아닌 화면에서 끝내 작성 화면이 안 뜨면 그 상품은 건너뛴다
const FILL_GIVEUP = 180000; // 작성 화면에서 이만큼 끝나지 않으면 그 상품은 실패로 친다
const SENT_WAIT = 20000; // 등록 버튼을 누른 뒤 결과를 기다리는 시간
const LIST_QUIET = 1500; // 리뷰쓰기 버튼 목록이 이만큼 그대로면 목록이 다 그려진 것으로 본다
const LIST_EMPTY_WAIT = 6000; // 버튼이 하나도 안 보이면 목록을 불러오는 중일 수 있어서 더 기다린다
const LIST_EMPTY_QUICK = 2500; // 모으는 중: 화면 글자까지 이만큼 그대로면 버튼이 없는 페이지도 다 그려진 것으로 본다
const LOAD_WAIT = 3500; // [더보기]·끝까지 내리기 뒤에 목록이 늘어나기를 기다리는 시간
const MAX_MORE = 40; // 한 화면에서 [더보기]·내리기를 하는 최대 횟수
// 리뷰 쓸 상품을 하나라도 찾기 전에는 (아래 최대까지) 끝까지 찾는다. 찾은 뒤에는 오래된 주문만 한참 이어지면 그만 찾는다.
const COLLECT_NO_NEW = 12; // (찾은 뒤) 새 상품 없이 이만큼 더 불러오면 이 페이지는 그만 불러온다
const COLLECT_MAX_PAGES = 30;
const COLLECT_EMPTY_PAGES = 8; // (찾은 뒤) 리뷰 쓸 상품이 없는 페이지가 이만큼 이어지면 그만 넘긴다
const COLLECT_MAX_ITEMS = 300;
const JOB_FRESH = 30 * 60e3; // 모아 둔 목록을 다시 쓰는 시간
const PAY_HISTORY = 'https://pay.naver.com/history';
const PAD_LINES = ['잘 받았습니다.', '감사합니다.', '참고가 되면 좋겠어요.'];
const DEFAULTS = { countdown: 3, autoSubmit: true, autoAnswer: true };
const SHOP_HOST = /(^|\.)(pay|shopping|smartstore|brand|order|shopsquare)\.naver\.com$|(^|\.)(m\.)?(pay|shopping)\.naver\.com$/i;
// 쇼핑과 상관없는 네이버 화면(첫 화면·검색·뉴스·블로그·카페·지도 등)에서는 아무것도 하지 않는다 (느려지지 않게).
const SKIP_HOST = /^(www\.|m\.)?naver\.com$|^(m\.)?(search|news|n\.news|blog|cafe|comic|map|mail|calendar|papago|dict|sports|entertain|kin|tv|chzzk|weather|finance|stock|land|memo|contact|post|vibe|series|nid)\.naver\.com$/i;
const PAGE_LOADED_AT = Date.now();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const stripHash = (u) => String(u || '').split('#')[0];
const here = () => stripHash(location.href);
const pathOf = (u) => { try { const x = new URL(u, location.href); return x.origin + x.pathname; } catch (e) { return ''; } };
const squash = (s) => norm(s).toLowerCase().replace(/[\s[\](){}<>.,·•\-_/|:;'"!?~+*&%#@^=]/g, '');
const short = (s, n = 18) => { const t = norm(s); return t.length > n ? t.slice(0, n - 1) + '…' : t; };

// ------------------------------------------------------------------ 저장소
const hasGM = () => typeof GM !== 'undefined' && GM && typeof GM.getValue === 'function';

/** 저장소 응답을 너무 오래 기다리지 않는다 (새 창이 뜨는 순간 등에 응답이 늦거나 안 올 수 있다). 늦으면 이번 바퀴는 건너뛰고 다시 본다. */
function gmCall(fn, ms = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { const e = new Error('저장소가 응답하지 않아요'); e.rhRetry = true; reject(e); }, ms);
    let p;
    try { p = Promise.resolve(fn()); } catch (e) { p = Promise.reject(e); }
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

async function gmGet(key) {
  if (hasGM()) {
    let v = null;
    try { v = await gmCall(() => GM.getValue(key)); } catch (e) { if (e && e.rhRetry) throw e; v = null; }
    if (v === undefined || v === null || v === '') return null;
    try { return typeof v === 'string' ? JSON.parse(v) : v; } catch (e) { return null; }
  }
  try { const v = localStorage.getItem('rh:' + key); return v ? JSON.parse(v) : null; } catch (e) { return null; }
}
function gmSet(key, val) {
  const s = JSON.stringify(val);
  if (hasGM()) return gmCall(() => GM.setValue(key, s)).catch(() => {});
  try { localStorage.setItem('rh:' + key, s); } catch (e) { /* 무시 */ }
  return Promise.resolve();
}
function ssGet(key) { try { const v = sessionStorage.getItem('rh:' + key); return v ? JSON.parse(v) : null; } catch (e) { return null; } }
function ssSet(key, val) { try { sessionStorage.setItem('rh:' + key, JSON.stringify(val)); } catch (e) { /* 무시 */ } }

/** 여러 화면이 같이 보는 기록(진행 목록·모은 목록): GM 저장소와 이 탭의 sessionStorage 중 더 새것. (같은 탭에서 바로 화면이 넘어가면 GM 저장이 늦을 수 있어서 둘 다 둔다) */
async function loadShared(key) {
  const a = await gmGet(key);
  const b = ssGet(key);
  if (b && (!a || (b.id === a.id ? (b.rev || 0) > (a.rev || 0) : (b.createdAt || 0) > (a.createdAt || 0)))) return b;
  return a;
}
function saveShared(key, v) {
  v.rev = (v.rev || 0) + 1;
  ssSet(key, v);
  return gmSet(key, v);
}

async function loadQueue() {
  const q = await loadShared(KEYS.queue);
  state.queue = q && Array.isArray(q.items) ? q : null;
  return state.queue;
}
/** 화면을 누른 뒤처럼 기다릴 수 없을 때: 저장소가 늦으면 이 창이 아는 진행 목록을 쓴다. */
async function queueNow() {
  try { return await loadQueue(); } catch (e) { return state.queue; }
}
function saveQueue(q) { state.queue = q; return saveShared(KEYS.queue, q); }

async function loadJob() {
  try {
    const j = await loadShared(KEYS.collect);
    state.job = j && Array.isArray(j.items) ? j : null;
  } catch (e) { /* 저장소가 늦으면 이 창이 아는 것을 쓴다 */ }
  return state.job;
}
function saveJob(j) {
  j.at = now();
  if (state.picksFor === j.id) j.picks = Object.fromEntries(state.picks); // 고른 별점도 같이 (페이지가 바뀌어도 남게)
  state.job = j;
  return saveShared(KEYS.collect, j);
}
/** 모은 목록에 저장해 둔 별점을 이 화면으로 가져온다 (다른 페이지를 돌고 온 뒤) */
function restorePicks(job) {
  if (!job || state.picksFor === job.id) return;
  state.picks = new Map(Object.entries(job.picks || {}).map(([k, v]) => [k, Number(v)]));
  state.picksFor = job.id;
}

let settings = { ...DEFAULTS };
async function loadSettings() {
  try { settings = { ...DEFAULTS, ...((await gmGet(KEYS.settings)) || {}) }; } catch (e) { settings = { ...DEFAULTS }; }
}
function saveSettings(patch) { settings = { ...settings, ...patch }; return gmSet(KEYS.settings, settings); }

async function addHistory(entry) {
  try {
    const h = (await gmGet(KEYS.history)) || [];
    h.push({ ...entry, at: now() });
    await gmSet(KEYS.history, h.slice(-100));
  } catch (e) { /* 기록은 못 남겨도 괜찮다 */ }
}

// ------------------------------------------------------------------ 상태
const state = {
  queue: null,
  job: null, // 리뷰 쓸 상품 모으기 (여러 페이지)
  busy: false, // 작성 화면에서 채우기·등록하는 중
  picks: new Map(), // 목록 창에서 고른 별점 (상품 key → 1~5)
  picksFor: 0, // picks가 어느 모은 목록(job.id)의 것인지
  barHidden: false, // 사용자가 별점 막대를 닫음 (이 화면에서만)
  scan: null,
  scanAt: 0,
  lastNav: 0,
  waiting: false, // 작성 화면에서 사용자 확인을 기다리는 중 ([등록]/[건너뛰기])
  watch: null, // 확인을 기다리는 동안 화면을 지켜보는 것
  preStars: null, // 리뷰쓰기를 누르기 전에 화면에 있던 별 모양들 (새로 뜬 별점인지 가릴 때)
  preTexts: null, // 리뷰쓰기를 누르기 전에 있던 글칸들
  summaryFor: 0,
  settling: false, // 등록·건너뛰기 직후, 다음으로 넘어가기 전 잠깐
  listSig: '', // 목록이 다 그려졌는지 볼 때: 마지막으로 본 리뷰쓰기 버튼 목록과 그때 시각
  listSigAt: 0,
  baseSig: '', // 화면 글자는 빼고 본 것 (글자가 쉬지 않고 바뀌는 화면에서 너무 오래 기다리지 않게)
  baseAt: 0,
  hist: null, // 결제내역 같은 목록 화면인지 (잠깐 기억)
  pageMoved: 0, // 올리는 중에 상품을 찾아 페이지를 넘긴 시각
  more: null, // 이 화면에서 목록을 더 불러온 기록
  sheetSig: '',
};

function agent() { installAgent(); return window.__rh; }

function scanList(fresh = false) {
  if (!fresh && state.scan && now() - state.scanAt < 1000) return state.scan;
  let r;
  try { r = agent().scanTargets(); } catch (e) { r = { targets: [], diag: { total: 0, counts: {}, samples: [] } }; }
  state.scan = r;
  state.scanAt = now();
  return r;
}

const looksLikeShop = () => SHOP_HOST.test(location.hostname) || /(주문|구매|결제)\s*(내역|목록)|리뷰/.test(document.title);

// ------------------------------------------------------------------ 화면 조작
function fire(el, type, Ctor, extra) {
  try { el.dispatchEvent(new Ctor(type, Object.assign({ bubbles: true, cancelable: true, composed: true }, extra))); } catch (e) { /* 이 브라우저에 없는 이벤트 */ }
}

/**
 * 요소 누르기. how 0: 평범한 click, 1: 포인터·마우스 이벤트 차례로, 2: 터치 이벤트.
 * (한 번에 다 보내면 두 번 눌린 것처럼 동작하는 별점이 있어서, 확인하면서 하나씩 쓴다)
 */
function press(el, how = 0) {
  if (!el) return false;
  try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* 무시 */ }
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const hit = document.elementFromPoint(x, y);
  const target = hit && (hit === el || el.contains(hit)) ? hit : el;
  const m = { clientX: x, clientY: y, view: window, button: 0 };
  if (how === 0) {
    if (typeof target.click === 'function') target.click();
    else fire(target, 'click', MouseEvent, m);
    return true;
  }
  if (how === 1) {
    const P = window.PointerEvent || MouseEvent;
    fire(target, 'pointerover', P, { ...m, pointerType: 'mouse' });
    fire(target, 'mouseover', MouseEvent, m);
    fire(target, 'pointerdown', P, { ...m, pointerType: 'mouse' });
    fire(target, 'mousedown', MouseEvent, m);
    fire(target, 'pointerup', P, { ...m, pointerType: 'mouse' });
    fire(target, 'mouseup', MouseEvent, m);
    fire(target, 'click', MouseEvent, m);
    return true;
  }
  try {
    const t = new Touch({ identifier: now() % 100000, target, clientX: x, clientY: y, pageX: x + window.scrollX, pageY: y + window.scrollY, radiusX: 2, radiusY: 2, force: 0.5 });
    fire(target, 'touchstart', TouchEvent, { touches: [t], targetTouches: [t], changedTouches: [t] });
    fire(target, 'touchend', TouchEvent, { touches: [], targetTouches: [], changedTouches: [t] });
  } catch (e) { /* 터치 이벤트를 만들 수 없는 브라우저 */ }
  fire(target, 'click', MouseEvent, m);
  return true;
}

/** 별점 누르기: 'yes' 눌린 것 확인, 'unsure' 눌렀지만 확인할 방법이 없음, 'no' 못 누름 */
async function pressStars(n) {
  const a = agent();
  const before = a.starSigs();
  for (const how of [0, 1, 2]) {
    const el = document.querySelector(`[data-rh-star="${n}"]`);
    if (!el) return 'no';
    press(el, how);
    await sleep(350);
    const st = a.readStars(before);
    if (st && st.known && st.value === n) return 'yes';
    // 눌렸는지 알 수 없는 모양이면 더 누르지 않는다 (같은 별을 또 누르면 꺼지는 별점도 있다)
    if (!st || !st.known) return 'unsure';
  }
  return 'no';
}

function fieldValue(el) {
  if (!el) return '';
  return el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : el.innerText;
}

/** 글 넣기: 사람이 붙여 넣은 것처럼(insertText) 먼저 해 보고, 안 되면 값을 직접 넣고 input 이벤트를 보낸다. */
function fillText(el, text) {
  if (!el) return false;
  try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* 무시 */ }
  try { el.focus(); } catch (e) { /* 무시 */ }
  const isField = el.tagName === 'TEXTAREA' || el.tagName === 'INPUT';
  let ok = false;
  try {
    if (isField) el.select();
    else { const rg = document.createRange(); rg.selectNodeContents(el); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(rg); }
    ok = document.execCommand('insertText', false, text) && norm(fieldValue(el)) === norm(text);
  } catch (e) { ok = false; }
  if (!ok) {
    if (isField) {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(el, text); else el.value = text;
    } else {
      el.textContent = text;
    }
    fire(el, 'input', window.InputEvent || Event, { inputType: 'insertText', data: text });
    fire(el, 'change', Event, {});
  }
  fire(el, 'keyup', KeyboardEvent, { key: ' ' });
  try { el.blur(); } catch (e) { /* 무시 */ }
  return norm(fieldValue(el)) === norm(text);
}

/**
 * 한달사용 리뷰인지: 목록에서 누른 버튼이 '한달리뷰쓰고 …'였으면. 작성 화면을 바로 열었으면 제목이 '한달(사용) 리뷰…'일 때만
 * (상품 이름에 '한달'이 들어 있어도 처음 리뷰에 '한 달 지나서…'라고 쓰지 않게)
 */
const isMonthReview = (task) => (task ? /한\s*달/.test(task.kind || '') : /한\s*달\s*(사용\s*)?(리뷰|후기)/.test(document.title || ''));

function makeText(rating, minChars, month = false) {
  const d = buildDraft({ rating, month, seed: (now() ^ Math.floor(Math.random() * 1e9)) >>> 0 });
  let text = d.text;
  const pads = month ? PAD_LINES.slice(1) : PAD_LINES; // 한 달 뒤에 '잘 받았습니다'는 빼고
  for (let i = 0; minChars && text.length < minChars && i < 6; i++) text += ' ' + pads[i % pads.length];
  return { text, summary: d.summary };
}

/** 작성 화면에 상품 이름이 보이면, 진행 목록의 어느 상품인지 맞춰 본다. */
function nameOnPage(name) {
  const n = squash(name);
  if (n.length < 4) return false;
  const body = squash(String(document.body ? document.body.innerText : '').slice(0, 20000));
  const L = Math.min(10, n.length);
  for (let i = 0; i + L <= n.length; i += 2) if (body.includes(n.slice(i, i + L))) return true;
  return false;
}

// ------------------------------------------------------------------ 작성 화면 찾기
const TEXT_SEL = 'textarea,[contenteditable="true"],[contenteditable=""]';
const isNew = (el, pre) => Boolean(el) && (!pre || !pre.has(el));

function detectForm(expecting) {
  const a = agent();
  if (document.querySelector(TEXT_SEL)) {
    let info = null;
    try { info = a.analyzeForm(); } catch (e) { info = null; }
    if (info && info.ok) {
      const textEl = document.querySelector('[data-rh="text"]');
      // 별점이 있거나 리뷰 작성 문구가 있는 글칸만 리뷰 작성 화면으로 본다 (문의·메모 글칸과 구분).
      // 방금 리뷰쓰기를 눌렀다면, 그 뒤에 새로 나타난 글칸도 인정한다.
      if (info.stars || info.reviewish || (expecting && isNew(textEl, state.preTexts))) return { info, starsFirst: false };
    }
  }
  // 별점을 먼저 고르면 글칸이 나오는 화면: 방금 리뷰쓰기를 눌렀거나(그 뒤에 새로 뜬 별점만), 목록이 아닌 리뷰 작성 화면일 때만 본다.
  const headText = () => document.title + ' ' + pageText().slice(0, 3000);
  if (expecting || (!scanList().targets.length && /만족하셨나요|별점을\s*(선택|눌러|매겨)|평가해\s*주세요|어떠셨나요/.test(headText()))) {
    let r = null;
    try { r = a.starsOnly(); } catch (e) { r = null; }
    if (r && r.ok) {
      const els = [...document.querySelectorAll('[data-rh-star]')];
      if (!state.preStars || !els.some((e) => state.preStars.has(e))) {
        return { info: { ok: true, stars: { strategy: r.strategy, count: 5 }, questions: [], reviewish: true }, starsFirst: true };
      }
    }
  }
  return null;
}

/** 리뷰쓰기를 누르기 직전의 별 모양·글칸을 기억해 둔다 (누른 뒤 '새로 뜬' 작성 화면만 인정하려고). */
function rememberBefore() {
  state.preTexts = new Set(document.querySelectorAll(TEXT_SEL));
  let stars = [];
  try { if (agent().starsOnly().ok) stars = [...document.querySelectorAll('[data-rh-star]')]; } catch (e) { stars = []; }
  state.preStars = new Set(stars);
}

async function waitTextForm(ms) {
  const end = now() + ms;
  while (now() < end) {
    await sleep(300);
    if (document.querySelector(TEXT_SEL)) {
      const info = agent().analyzeForm();
      if (info && info.ok) return info;
    }
  }
  return null;
}

/** 표시해 둔 글칸이 사라졌을 때, 작성 화면이 정말 닫혔는지 한 번 더 본다 (화면이 다시 그려져 글칸이 바뀌었을 수 있다). */
function formStillThere(o) {
  if (!o.formGone) return true;
  try {
    if (document.querySelector(TEXT_SEL)) {
      const info = agent().analyzeForm();
      if (info && info.ok && (info.stars || info.reviewish)) return true;
    }
  } catch (e) { /* 무시 */ }
  return false;
}

function reanalyze(prev) {
  try { const info = agent().analyzeForm(); if (info && info.ok) return info; } catch (e) { /* 무시 */ }
  return prev;
}

// ------------------------------------------------------------------ 추가 질문 (사이즈·맛 등)
const optSig = (el) => (el ? [el.className, el.getAttribute('aria-checked'), el.getAttribute('aria-pressed'), el.getAttribute('aria-selected'),
  el.getAttribute('data-state'), el.checked, el.firstElementChild ? el.firstElementChild.className : ''].join('|') : '');

/**
 * 같은 질문을 다시 찾을 때 쓰는 열쇠: 질문 글자 + 선택지 글자 (+ 똑같은 것이 여럿이면 몇 번째인지).
 * 질문 글자만으로 찾으면, 글자가 같게 읽힌 질문 여럿 중 첫 번째만 계속 누르게 된다.
 */
function questionKeys(qs) {
  const seen = new Map();
  return qs.map((q) => {
    const base = q.text + '|' + q.options.map((o) => o.label).join('/');
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    return base + '#' + n;
  });
}

/** 방금 누른 선택지가 든 질문 (화면이 다시 그려지지 않았으면 같은 요소로 찾는다) */
function questionOf(info, el) {
  const id = el && el.isConnected ? el.getAttribute('data-rh-opt') : '';
  return (id && info && (info.questions || []).find((q) => q.options.some((o) => o.id === id))) || null;
}

/**
 * 고른 별점에 맞춰 추가 질문에 답한다 (lib/answers.js의 chooseAnswer). 고른 답 목록을 돌려준다.
 * 하나 답할 때마다 화면을 다시 읽는다: 답을 골라야 다음 질문이 나오는 화면도 있다.
 * 좋고 나쁨을 알 수 없는 질문과 '(선택)'이라고 적힌 질문(피부 타입 등)은 건드리지 않는다.
 * @param {boolean} includeOptional 꼭 답하라는 표시가 없는 질문도 답한다 (등록 버튼이 안 눌리거나, 골라 달라는 오류가 났을 때)
 */
async function answerQuestions(rating, { includeOptional = false } = {}) {
  const picked = [];
  const tried = new Set();
  let info = reanalyze(null);
  let waitedNew = false;
  for (let round = 0; info && round < 20; round++) {
    const qs = info.questions || [];
    const keys = questionKeys(qs);
    const i = qs.findIndex((q, j) => !q.selected && !q.optional && !tried.has(keys[j]) && (q.required || includeOptional));
    if (i < 0) {
      // 답을 고르자마자 다음 질문이 늦게 나오는 화면: 한 번만 조금 더 기다려 본다
      if (picked.length && !waitedNew) { waitedNew = true; await sleep(700); info = reanalyze(info); continue; }
      break;
    }
    const q0 = qs[i];
    tried.add(keys[i]);
    const labels = q0.options.map((o) => o.label);
    const idx = chooseAnswer(labels, rating, q0.text);
    if (idx < 0) continue;
    const label = labels[idx];
    const el = document.querySelector(`[data-rh-opt="${q0.options[idx].id}"]`);
    for (const how of [0, 1, 2]) {
      if (!el || !el.isConnected) break;
      const before = optSig(el);
      press(el, how);
      await sleep(300);
      info = reanalyze(info);
      const after = questionOf(info, el) || (() => { const n = info ? info.questions || [] : []; const k = questionKeys(n).indexOf(keys[i]); return k >= 0 ? n[k] : null; })();
      if (after && after.selected) {
        const got = (after.options.find((o) => o.id === after.selected) || {}).label || label;
        picked.push({ question: q0.text, label: got, unsure: got !== label });
        waitedNew = false;
        break;
      }
      // 모양이 바뀌었거나 화면이 다시 그려졌는데 골라졌는지 읽을 수 없으면 더 누르지 않는다 (또 누르면 풀릴 수 있다)
      if (!el.isConnected || optSig(el) !== before || !after) { picked.push({ question: q0.text, label, unsure: true }); waitedNew = false; break; }
    }
  }
  return picked;
}

const pickedNote = (picked) => (picked.length ? ` 질문에는 ${picked.map((p) => `"${p.label}"`).join(', ')}를 골랐어요.` : '');

// ------------------------------------------------------------------ 작성 화면에서 하는 일
/**
 * @param {number} rating 사용자가 고른 별점
 * @param {object|null} task 진행 목록의 상품 (직접 연 작성 화면이면 null)
 */
async function runForm(rating, task, form) {
  state.busy = true;
  const title = task ? `${short(task.name, 22) || '이 상품'} · 별점 ${rating}점` : `별점 ${rating}점`;
  UI.bar({ title, msg: '별점을 누르는 중…' });
  try {
    let info = form.info;
    if (task) {
      // 작성 화면의 적립 안내('텍스트 리뷰 50원')를 기억해 둔다: 끝난 뒤 요약에 적립 포인트 합계를 보여 줄 때 쓴다
      const guide = textPointsFromGuide(pageText(), isMonthReview(task));
      if (guide && guide !== task.textPts) await updateTask(task, { textPts: guide });
    }
    let star = await pressStars(rating);
    if (form.starsFirst) {
      UI.bar({ title, msg: '글 쓰는 칸을 기다리는 중…' });
      const next = await waitTextForm(6000);
      if (!next) {
        return ask(task, rating, title, '글 쓰는 칸이 안 보여요. 화면에서 직접 마무리해 주세요.', { submit: false });
      }
      info = next;
      // 별점 칸이 새로 그려졌을 수 있다: 이미 맞게 눌려 있으면 그대로 둔다.
      const st = agent().readStars();
      if (st && st.known && st.value === rating) star = 'yes';
      else if (info.stars && st && st.known && st.value !== rating) star = await pressStars(rating);
    } else {
      info = reanalyze(info);
    }

    UI.bar({ title, msg: '글을 넣는 중…' });
    const { text, summary } = makeText(rating, info.minChars, isMonthReview(task));
    const textOk = fillText(document.querySelector('[data-rh="text"]'), text);
    if (info.summary && summary) fillText(document.querySelector('[data-rh="summary"]'), info.summary.max ? summary.slice(0, info.summary.max) : summary);
    await sleep(200);
    info = reanalyze(info);

    const problems = [];
    if (star === 'no') problems.push('별점');
    if (!textOk) problems.push('리뷰 글');
    if (problems.length) {
      return ask(task, rating, title, `자동으로 못 한 부분이 있어요: ${problems.join(', ')}. 화면에서 직접 고친 뒤 [등록]을 눌러 주세요.`);
    }
    let picked = [];
    if (settings.autoAnswer && (info.questions || []).some((q) => q.required && !q.selected)) {
      UI.bar({ title, msg: '질문에 답하는 중…' });
      picked = await answerQuestions(rating);
      info = reanalyze(info);
    }
    if (settings.autoAnswer && info.submitDisabled && (info.questions || []).some((q) => !q.selected)) {
      // 꼭 답하라는 표시는 없지만, 답해야 등록 버튼이 눌리는 화면
      picked = picked.concat(await answerQuestions(rating, { includeOptional: true }));
      info = reanalyze(info);
    }
    const req = (info.questions || []).filter((q) => q.required && !q.selected && !picked.some((p) => p.unsure && p.question === q.text));
    if (req.length) {
      scrollToQuestion(req[0]);
      const why = settings.autoAnswer ? '별점에 맞는 답을 고를 수 없는 질문이에요. ' : '';
      return ask(task, rating, title, `${why}"${req[0].text}"는 직접 골라 주세요. 고른 뒤 [등록]을 누르면 올려요.`, { needAnswers: true });
    }
    if (!info.submit) {
      return ask(task, rating, title, '등록 버튼을 찾지 못했어요. 화면의 등록 버튼을 직접 눌러 주세요.', { submit: false });
    }
    if (star === 'unsure') {
      return ask(task, rating, title, `별이 ${rating}개 채워졌는지 확인하고 [등록]을 눌러 주세요. (다르면 화면의 별을 직접 눌러 고쳐 주세요)`);
    }
    if (info.submitDisabled) {
      const left = (info.questions || []).filter((q) => !q.selected && !q.optional);
      if (left.length) {
        scrollToQuestion(left[0]);
        const why = settings.autoAnswer ? '별점에 맞는 답을 고를 수 없는 질문이에요. ' : '';
        return ask(task, rating, title, `${why}"${left[0].text}"는 직접 골라 주세요. 고른 뒤 [등록]을 누르면 올려요.`);
      }
      return ask(task, rating, title, '등록 버튼이 아직 눌리지 않아요. 빠진 칸이 있는지 확인하고 [등록]을 눌러 주세요.');
    }
    if (!settings.autoSubmit) {
      return ask(task, rating, title, `다 채웠어요.${pickedNote(picked)} 확인하고 [등록]을 눌러 주세요. (설정에서 "자동 등록"을 켜면 바로 올려요)`);
    }
    const go = await countdown(title, settings.countdown, pickedNote(picked));
    if (!go) return ask(task, rating, title, '등록을 멈췄어요. 글을 고친 뒤 [등록]을 누르거나, 이 상품은 [건너뛰기] 하세요.');
    return await submit(task, rating, title);
  } catch (e) {
    console.warn('[리뷰 도우미]', e);
    return ask(task, rating, title, '알 수 없는 문제가 생겼어요. 화면에서 직접 마무리해 주세요.', { submit: false });
  } finally {
    state.busy = false;
  }
}

function scrollToQuestion(q) {
  const el = document.querySelector(`[data-rh-opt="${q.options[0] && q.options[0].id}"]`);
  if (el) { try { el.scrollIntoView({ block: 'center' }); } catch (e) { /* 무시 */ } }
}

/** n초 기다렸다가 등록. [지금 등록]·[취소]를 누를 수 있다. */
function countdown(title, secs, note = '') {
  if (!secs || secs <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    let left = secs;
    let timer = null;
    const done = (v) => { clearInterval(timer); resolve(v); };
    const draw = () => UI.bar({
      title,
      msg: `별점과 글을 넣었어요.${note} ${left}초 뒤에 등록해요.`,
      actions: [{ label: '지금 등록', primary: true, onTap: () => done(true) }, { label: '취소', onTap: () => done(false) }],
    });
    draw();
    timer = setInterval(() => { left -= 1; if (left <= 0) done(true); else draw(); }, 1000);
  });
}

/** 사용자 확인을 기다린다: [등록]을 누르면 다시 확인하고 올린다. 사용자가 화면의 등록 버튼을 직접 눌러도 알아챈다. */
function ask(task, rating, title, msg, { submit: canSubmit = true, needAnswers = false } = {}) {
  state.waiting = true;
  startPassiveWatch(task, rating, title);
  const release = () => { state.waiting = false; stopWatch(); };
  const actions = [];
  let nudged = false;
  if (canSubmit) {
    actions.push({
      label: '등록',
      primary: true,
      onTap: async () => {
        const info = reanalyze(null);
        if (needAnswers && info && !nudged) {
          const req = (info.questions || []).filter((q) => q.required && !q.selected);
          // 골랐는데도 못 읽는 화면일 수 있으니, 한 번 더 누르면 그대로 올린다
          if (req.length) { nudged = true; scrollToQuestion(req[0]); UI.toast(`"${req[0].text}"를 먼저 골라 주세요. 골랐다면 [등록]을 한 번 더 눌러 주세요.`, 3500); return; }
        }
        if (!info || !info.submit) { UI.toast('등록 버튼을 찾지 못했어요. 화면의 등록 버튼을 직접 눌러 주세요.'); return; }
        release();
        await submit(task, rating, title);
      },
    });
  } else {
    actions.push({ label: '다 했어요', primary: true, onTap: async () => { release(); await finishTask(task, 'done', { rating, note: '직접 마무리', unsure: true }); UI.bar({ title, msg: '알겠어요. 다음으로 넘어갈게요.' }); afterSuccess(task); } });
  }
  actions.push({ label: '건너뛰기', onTap: async () => { release(); await cancelForm(task, title); } });
  UI.bar({ title, msg, actions, warn: true });
}

function stopWatch() { if (state.watch) { state.watch.stopped = true; state.watch = null; } }

/** 확인을 기다리는 동안 화면을 지켜본다: 사용자가 화면에서 직접 등록했거나 작성 창을 닫으면 알아챈다. */
function startPassiveWatch(task, rating, title) {
  stopWatch();
  const a = agent();
  const base = a.outcomeSnapshot();
  const baseText = pageText();
  let hadForm = false;
  try { hadForm = !a.pageOutcome(base).formGone; } catch (e) { hadForm = false; }
  const w = { stopped: false };
  state.watch = w;
  (async () => {
    let goneAt = 0;
    while (!w.stopped) {
      await sleep(800);
      if (w.stopped || state.busy) continue;
      let o = null;
      try { o = a.pageOutcome(base); } catch (e) { o = null; }
      if (!o) continue;
      const closed = hadForm && !formStillThere(o);
      const gone = closed && goneAt && now() - goneAt > 1500;
      if (closed) { if (!goneAt) goneAt = now(); } else goneAt = 0;
      if (o.newSuccess.length || gone) {
        // 작성 창이 닫혔으면 등록됐는지 확실하지 않다: 목록으로 돌아가 리뷰쓰기 버튼이 남았는지 한 번 더 본다.
        const sure = o.newSuccess.length > 0;
        w.stopped = true;
        state.waiting = false;
        await finishTask(task, 'done', { rating, unsure: !sure, note: sure ? '' : '직접 마무리', gotPts: earnedPointsFromText(pageText(), baseText) });
        UI.bar({ title, msg: sure ? '등록됐어요 ✓' : '작성 창이 닫혔어요.', ok: sure });
        afterSuccess(task);
      }
    }
  })();
}

/** 작성 창의 취소·닫기 버튼 누르기 (목록 위 창으로 뜬 작성 화면을 건너뛸 때) */
function closeFormWindow() {
  const root = document.querySelector('[data-rh-root]') || document.body;
  let box = root;
  for (let i = 0; box && i < 3; i++, box = box.parentElement) {
    for (const el of box.querySelectorAll('button,a,[role="button"]')) {
      const t = norm(el.innerText || el.getAttribute('aria-label') || '');
      if (t.length <= 8 && /^(취소|닫기|취소하기|close|x|×)$/i.test(t)) { press(el, 0); return true; }
    }
  }
  return false;
}

async function cancelForm(task, title) {
  if (task) {
    if (IS_TOP && !window.opener && state.queue && atList(state.queue)) closeFormWindow();
    await finishTask(task, 'skip', { note: '건너뜀' });
    UI.bar({ title, msg: '이 상품은 건너뛰었어요.' });
    afterSuccess(task, { skipped: true });
  } else {
    UI.bar({ title, msg: '취소했어요. 다시 쓰려면 별점을 누르세요.' });
    setTimeout(() => { if (!state.busy && !state.waiting) { UI.clearBar(); schedule(100); } }, 1500);
  }
}

async function submit(task, rating, title) {
  state.busy = true;
  try {
    const a = agent();
    let baseline = a.outcomeSnapshot();
    let baseText = pageText(); // 등록 전부터 있던 적립 안내는 '받은 금액'으로 치지 않게
    if (task) await updateTask(task, { status: 'sent', at: now() });
    UI.bar({ title, msg: '등록하는 중… (네이버가 등록할지 물으면 [확인]을 눌러 주세요)' });
    let btn = document.querySelector('[data-rh="submit"]');
    if (!btn) { ask(task, rating, title, '등록 버튼을 찾지 못했어요. 화면의 등록 버튼을 직접 눌러 주세요.', { submit: false }); return; }
    press(btn, 0);
    let end = now() + SENT_WAIT;
    let goneAt = 0;
    let fixed = false;
    while (now() < end) {
      await sleep(400);
      let o = null;
      try { o = a.pageOutcome(baseline); } catch (e) { o = null; }
      if (!o) continue;
      const closed = !formStillThere(o);
      if (o.newSuccess.length || (closed && goneAt && now() - goneAt > 1500)) {
        const sure = o.newSuccess.length > 0;
        await finishTask(task, 'done', { rating, unsure: !sure, note: sure ? '' : '등록된 것 같아요', gotPts: earnedPointsFromText(pageText(), baseText) });
        UI.bar({ title, msg: '등록됐어요 ✓', ok: true });
        afterSuccess(task);
        return;
      }
      if (closed) { if (!goneAt) goneAt = now(); } else goneAt = 0;
      if (o.newErrors.length) {
        // "필수 항목을 선택해 주세요" 같은 오류: 별점에 맞춰 남은 질문에 답하고 한 번 더 등록해 본다
        if (!fixed && settings.autoAnswer && rating && /선택|골라/.test(o.newErrors.join(' '))) {
          fixed = true;
          const picked = await answerQuestions(rating, { includeOptional: true });
          reanalyze(null);
          btn = document.querySelector('[data-rh="submit"]');
          if (picked.length && btn) {
            baseline = a.outcomeSnapshot();
            baseText = pageText();
            UI.bar({ title, msg: `${pickedNote(picked).trim()} 다시 등록하는 중…` });
            press(btn, 0);
            end = now() + SENT_WAIT;
            goneAt = 0;
            continue;
          }
        }
        if (task) await updateTask(task, { status: 'fill', at: now() });
        ask(task, rating, title, `등록되지 않았어요: "${o.newErrors[0]}". 고친 뒤 [등록]을 눌러 주세요.`);
        return;
      }
    }
    if (task) await updateTask(task, { status: 'fill', at: now() });
    ask(task, rating, title, '등록됐는지 확인하지 못했어요. 화면을 확인하고, 아직이면 [등록]을 다시 눌러 주세요.', {});
  } finally {
    state.busy = false;
  }
}

/** 등록이 끝난 뒤: 새 창이면 닫고, 다른 화면이면 목록으로 돌아가고, 목록 위 창이면 그대로 이어서 한다. */
function afterSuccess(task, { skipped = false } = {}) {
  state.settling = true; // 이 1초 동안은 다음 상품을 열지 않는다 (막대가 엉키지 않게)
  setTimeout(() => {
    state.settling = false;
    if (!task) {
      if (window.opener && !skipped) { try { window.close(); } catch (e) { /* 무시 */ } }
      setTimeout(() => { if (!state.busy && !state.waiting) UI.clearBar(); }, 2500);
      return;
    }
    const q = state.queue;
    if (!IS_TOP) { UI.clearBar(); return; } // 안쪽 창: 바깥 화면이 이어서 한다
    if (window.opener) {
      try { window.close(); } catch (e) { /* 무시 */ }
      setTimeout(() => { if (!window.closed) UI.bar({ title: '', msg: `${skipped ? '건너뛰었어요.' : '등록됐어요 ✓'} 이 탭을 닫고 결제내역으로 돌아가 주세요.`, ok: !skipped }); }, 800);
      return;
    }
    UI.clearBar();
    if (q && !atList(q)) goList(q);
    else schedule(300);
  }, 1100);
}

// ------------------------------------------------------------------ 목록 (페이지·더 불러오기)
/**
 * 목록 화면인지: 처음 연 목록과 같은 주소(쿼리만 다른 다른 페이지 포함), 상품을 모은 페이지 주소,
 * 또는 목록으로 가다가 다른 주소로 넘겨진 곳. (등록 완료 화면에 '다른 상품 리뷰쓰기'가 있어도 목록으로 치지 않는다)
 */
function atList(q) {
  const h = here();
  return h === q.listUrl || q.items.some((it) => it.pageUrl === h) || pathOf(h) === pathOf(q.listUrl) || (q.alias || []).includes(h);
}

/** 목록으로 가던 중이면: 도착한 곳이 목록 주소가 아니어도 리뷰쓰기 버튼이 있으면 목록으로 친다 (주소가 넘겨진 경우) */
async function arrived(q, scan) {
  const g = q.going;
  if (!g || PAGE_LOADED_AT < g.at) return; // 아직 떠나기 전 화면
  if (atList(q) || now() - g.at > 30000) { q.going = null; await saveQueue(q); return; }
  if (scan.targets.length) {
    q.alias = [...(q.alias || []), here()].slice(-5);
    q.going = null;
    await saveQueue(q);
  }
}

/** 다음에 할 상품이 있는 페이지 주소 (없으면 처음 연 목록) */
function listUrlFor(q) {
  const next = q.items.find((it) => it.status === 'todo');
  return (next && next.pageUrl) || q.listUrl;
}

/** 목록으로 가기 (같은 주소면 새로 고침). 간 경우에만 true. */
function goList(q, url) {
  const to = url || (q && listUrlFor(q));
  if (!q || !to || now() - state.lastNav < 4000) return false;
  if (window.opener) return false; // 새 창은 목록으로 가지 않고 닫는다
  state.lastNav = now();
  q.going = { from: here(), at: now() };
  saveQueue(q); // 기다리지 않는다: 같은 탭이라 sessionStorage에는 바로 남는다
  if (stripHash(to) === here()) location.reload();
  else location.href = to;
  return true;
}

/** 주문 목록의 지문 (lib/agent.js listPrint): 상품 카드마다 짧은 해시 */
const printNow = () => { try { return agent().listPrint(); } catch (e) { return []; } };

/**
 * 목록이 정말 바뀌었는지 (a 전 → b 지금): 전에 있던 카드가 절반 넘게 없어졌거나, 새 카드가 더해져 늘었다.
 * 불러오는 중이라 목록이 비었으면 아직 아니다. 화면 어딘가의 글자(시계·광고)나 페이지 번호 표시만 바뀐 것은 넘어간 것이 아니다.
 */
function listMoved(a, b) {
  if (!b || !b.length) return false;
  if (!a || !a.length) return true;
  const A = new Set(a);
  const B = new Set(b);
  const gone = a.filter((x) => !B.has(x)).length;
  const fresh = b.filter((x) => !A.has(x)).length;
  return gone >= Math.ceil(a.length / 2) || (fresh > 0 && b.length > a.length);
}

/** 무엇을 누른 뒤: 목록이 새로 다 그려질 때까지 다시 기다린다 */
function relist() { state.listSigAt = now(); state.baseAt = now(); }

/**
 * 목록이 다 그려졌는지: 화면이 뜬 지 2.5초가 지났고, 리뷰쓰기 버튼 목록이 1.5초(버튼이 하나도 없으면 6초) 동안 그대로이면
 * 다 그려진 것으로 본다. (목록으로 돌아오자마자, 아직 안 그려진 상품을 '없다'고 치지 않으려고)
 * quick (모으는 중): 주문 목록의 지문까지 같이 보고, 1.5초(버튼이 없으면 2.5초) 그대로이면 다 그려진 것으로 본다 (버튼 없는 페이지를 빨리 넘긴다).
 * 시계·광고처럼 목록 밖의 글자가 바뀌는 것은 보지 않는다.
 */
function listSettled(scan, quick = false) {
  const base = `${here()}|${scan.targets.map((t) => t.key).join('\n')}|${scan.hasMore ? 1 : 0}`;
  if (base !== state.baseSig) { state.baseSig = base; state.baseAt = now(); }
  const sig = quick ? `${base}|${printNow().join(',')}` : base;
  if (sig !== state.listSig) { state.listSig = sig; state.listSigAt = now(); }
  if (now() - PAGE_LOADED_AT < 2500) return false;
  if (!quick) return now() - state.listSigAt >= (scan.targets.length ? LIST_QUIET : LIST_EMPTY_WAIT);
  return now() - state.listSigAt >= (scan.targets.length ? LIST_QUIET : LIST_EMPTY_QUICK) || now() - state.baseAt >= LIST_EMPTY_WAIT;
}

/**
 * 목록을 더 불러온다: [더보기]가 있으면 누르고, 없으면 끝까지 내린다 (내리면 더 나오는 목록).
 * [더보기]를 눌러도 안 늘면 다른 방법으로 다시 누르고 (click → 포인터 → 터치), 그래도 안 늘면 끝까지 내려 본다. 통한 방법은 기억한다.
 * 늘었는지는 리뷰쓰기 버튼 수·화면 높이·li 수와 함께 상품 카드 수로 본다 (안쪽 칸에서 스크롤되고 카드가 li가 아닌 목록도 있어서).
 * @returns {'loading'|'none'} loading: 불러오는 중이니 다음 바퀴에 다시 본다 · none: 더 나올 것이 없다 (m.why: end · max · nomore)
 */
function loadMore(scan) {
  if (!state.more || state.more.url !== here()) {
    const pg = pagerNow();
    const first = typeof state.moreHow === 'number' ? state.moreHow : 0;
    state.more = { url: here(), n: 0, idle: 0, grew: 0, grewScroll: 0, sig: '', until: 0, paged: Boolean(pg && pg.nums.length), plan: [...new Set([first, 0, 1, 2])], k: 0, act: '', how: 0, presses: 0, scrolls: 0, scrollIdle: 0 };
  }
  const m = state.more;
  const a = agent();
  const sig = `${scan.targets.length}|${a.listSize()}|${printNow().length}`;
  if (m.until) {
    if (sig === m.sig && now() < m.until) return 'loading'; // 늘어나기를 기다린다
    m.until = 0;
    if (sig !== m.sig) {
      m.idle = 0;
      m.grew += 1;
      if (m.act === 'press') state.moreHow = m.how; // 통한 방법은 다음에도 먼저 쓴다
      else { m.scrollIdle = 0; m.grewScroll += 1; }
    } else {
      m.idle += 1;
      if (m.act === 'press') m.k += 1; // 이 방법으로 눌러서는 안 는다
      else m.scrollIdle += 1;
    }
  }
  // [더보기]를 눌렀는데 한 번도 안 늘었으면 nomore (단추는 있는데 더 불러오지 못했다).
  // 페이지 번호가 있는 목록은 번호로 넘기므로, 안 느는 [더보기]는 목록을 불러오는 단추가 아닌 것으로 본다
  const end = () => { m.why = m.grew || !m.presses || m.paged ? 'end' : 'nomore'; return 'none'; };
  // 페이지 번호가 있는 목록은 내려도 잘 안 늘어나니 한 번만 더 본다
  if (m.paged && m.idle >= 1) return end();
  if (m.n >= MAX_MORE) { m.why = 'max'; return 'none'; }
  const btn = m.k < m.plan.length && a.markMore() ? document.querySelector('[data-rh-more="1"]') : null;
  if (btn) {
    m.act = 'press';
    m.how = m.plan[m.k];
    m.presses += 1;
    press(btn, m.how);
  } else {
    if (m.scrollIdle >= 2) return end(); // 내려도 두 번 안 늘었다
    if (a.scrollEnd() === 'none') return end(); // [더보기]도 없고 내릴 곳도 없다
    m.act = 'scroll';
    m.scrolls += 1;
  }
  m.n += 1;
  // 내린 뒤에는 그 자리에서 다시 잰다 (안쪽 스크롤 칸을 처음 찾으면 크기에 그 칸이 더해져서, 늘어난 것으로 잘못 보지 않게).
  // 누른 뒤에는 누르기 전 것으로 둔다 (누르자마자 숨은 상품이 나타나는 목록도 있어서)
  if (m.act === 'scroll') m.sig = `${scan.targets.length}|${a.listSize()}|${printNow().length}`;
  else m.sig = sig;
  m.until = now() + LOAD_WAIT;
  return 'loading';
}

/**
 * 지금 화면에서 진행 목록의 상품 찾기: 모을 때의 key → (같은 목록의 같은 페이지면) 이름·종류가 하나뿐인 것.
 * 다른 화면(등록 완료 화면의 '다른 상품 리뷰쓰기' 등)이나 다른 페이지에서는 key가 같을 때만 쓴다 (이름이 같은 다른 주문을 누르지 않게).
 */
function findOnPage(it, scan) {
  const pk = it.pk || it.key;
  const hit = scan.targets.find((x) => x.key === pk);
  if (hit || !it.name) return hit || null;
  if (it.pageUrl && it.pageUrl !== here() && pathOf(it.pageUrl) !== pathOf(here())) return null;
  if (it.pageNo) { const pg = pagerNow(); if (pg && pg.cur && pg.cur !== it.pageNo) return null; }
  const same = scan.targets.filter((x) => x.name === it.name && x.kind === it.kind);
  if (same.length === 1) return same[0];
  const byName = scan.targets.filter((x) => x.name === it.name);
  return byName.length === 1 ? byName[0] : null;
}

// 페이지 번호를 누르는 방법: 0 보통 click · 1 포인터·마우스 이벤트 · 2 터치 · 3 링크 주소로 바로 가기
const PRESS_NAME = ['click', '포인터', '터치', '주소'];
const PAGE_TRY_WAIT = 4500; // 페이지 번호를 누르고 목록이 바뀌기를 기다리는 시간 (안 바뀌면 다른 방법으로 다시 누른다)

/** 페이지 번호·화살표 누르기. how 3은 그 단추의 링크 주소로 바로 간다 (주소가 없으면 false) */
function pressPager(el, how = 0) {
  if (!el) return false;
  if (how !== 3) return press(el, how);
  const a = el.closest('a[href]');
  const href = a ? (a.getAttribute('href') || '').trim() : '';
  if (!href || /^(#|javascript:)/i.test(href)) return false;
  let to = '';
  try { to = new URL(href, location.href).href; } catch (e) { return false; }
  if (stripHash(to) === here()) return false;
  location.href = to;
  return true;
}

/**
 * 페이지를 옮기는 단추를 누르고, 정말 넘어갔는지 확인할 거리를 남긴다 (누르기 전 목록의 지문).
 * from: 누르기 전 페이지 번호 (안 넘어가면 '누른 번호로 기억한 페이지'를 이것으로 되돌린다)
 */
function startMove(el, how, from) {
  const mv = { url: here(), print: printNow(), at: now(), how, first: how, tries: 1, from: from || 0 };
  if (!pressPager(el, how)) { mv.how = 0; mv.first = 0; press(el, 0); }
  return mv;
}

/**
 * 누른 뒤 정말 넘어갔는지: 'moved' 주소나 주문 목록이 바뀌었다 · 'wait' 아직 기다린다 ·
 * 'retry' 안 바뀌어서 다른 방법으로 다시 눌렀다 (click → 포인터 → 터치 → 링크 주소) · 'fail' 어떤 방법으로도 안 바뀐다.
 * find: 다시 누를 단추를 찾는 함수 (기억한 페이지를 되돌린 뒤에 찾는다)
 */
function checkMove(mv, find) {
  if (here() !== mv.url || listMoved(mv.print, printNow())) return 'moved';
  if (now() - mv.at < (mv.wait || PAGE_TRY_WAIT)) return 'wait';
  // 안 넘어갔다: 누른 번호로 기억해 둔 페이지를 되돌린다 (그대로 두면 '2페이지'라고 믿고 1페이지를 또 본다)
  try { agent().pageGuess(mv.from || 0); } catch (e) { /* 무시 */ }
  const order = [...new Set([mv.first, 0, 1, 2, 3])];
  for (let i = mv.tries || 1; i < order.length; i++) {
    const el = find();
    if (!el) break;
    Object.assign(mv, { tries: i + 1, how: order[i], at: now() });
    if (pressPager(el, order[i])) return 'retry';
  }
  return 'fail';
}

/** 페이지 넘기기 기록 (진단용): '1→2 click X', '1→2 포인터 O' */
function logMove(job, w, ok) {
  const to = w.pageNo ? w.pageNo + 1 : '?';
  job.moves = [...(job.moves || []), `${w.pageNo || '?'}→${to} ${PRESS_NAME[w.how] || w.how} ${ok ? 'O' : 'X'}`].slice(-8);
}

/**
 * n페이지 쪽으로 한 걸음 갈 때 누를 것: 그 번호가 보이면 그 번호, 안 보이면 보이는 번호 중 그쪽 끝 번호,
 * 이미 그 끝이면 다음·이전 화살표 (번호가 다섯 개씩만 보이는 목록). 지금 몇 페이지인지 모르면 그쪽 끝 번호. 없으면 null.
 */
function pageStep(n, pg) {
  const a = agent();
  if (a.markPage(n)) return document.querySelector(`[data-rh-page="${n}"]`);
  if (!pg || !pg.nums.length) return null;
  const hi = Math.max(...pg.nums);
  const lo = Math.min(...pg.nums);
  const up = n > (pg.cur || hi);
  const edge = up ? hi : lo;
  if (pg.cur && edge === pg.cur) return document.querySelector(up ? '[data-rh-pnext="1"]' : '[data-rh-pprev="1"]');
  return a.markPage(edge) ? document.querySelector(`[data-rh-page="${edge}"]`) : null;
}

/** 상품이 다른 페이지에 있으면 그 페이지로 간다. 'moving' 가는 중 · 'here' 이 페이지에서 찾으면 된다 */
function movePageFor(q, it) {
  if (it.pageUrl && it.pageUrl !== here() && (it.navTries || 0) < 3 && !window.opener) {
    if (goList(q, it.pageUrl)) { it.navTries = (it.navTries || 0) + 1; saveQueue(q); }
    return 'moving';
  }
  if (it.pageNo && q.move) {
    // 페이지 번호를 눌러 두었다: 정말 넘어갔는지 보고, 안 넘어갔으면 다른 방법으로 다시 누른다
    const r = checkMove(q.move, () => pageStep(it.pageNo, pagerNow()));
    if (r === 'moved') { q.pressHow = q.move.how; q.move = null; relist(); }
    else if (r === 'fail') { q.move = null; it.pageStuck = true; } // 이 상품의 페이지로는 못 간다
    saveQueue(q);
    if (r !== 'fail') { state.pageMoved = now(); return 'moving'; }
  }
  if (it.pageNo && !it.pageStuck) {
    const pg = pagerNow();
    // 그 번호가 보이면 바로 누르고, 안 보이면 그쪽 끝 번호·화살표로 한 걸음씩 간다 (몇 페이지인지 몰라도). 모을 때 통한 방법으로 누른다
    if (pg && pg.cur !== it.pageNo && (pg.cur || pg.nums.length) && (it.pageTries || 0) < 20) {
      const el = pageStep(it.pageNo, pg);
      if (el) {
        it.pageTries = (it.pageTries || 0) + 1;
        q.move = startMove(el, q.pressHow || 0, pg.cur);
        saveQueue(q);
        relist();
        state.pageMoved = now();
        return 'moving';
      }
    }
  }
  return 'here';
}

// ------------------------------------------------------------------ 진행 목록
async function updateTask(task, patch) {
  const q = await queueNow();
  if (!q) return;
  const it = q.items.find((x) => x.key === task.key);
  if (!it) return;
  Object.assign(it, patch);
  Object.assign(task, patch);
  await saveQueue(q);
}

/** 화면 글자 (적립 포인트 안내·알림을 읽을 때) */
const pageText = () => String((document.body && document.body.innerText) || '').slice(0, 40000);

/** @param {number} gotPts 등록 뒤 알림에서 읽은 적립금 (lib/points.js) */
async function finishTask(task, status, { rating, note = '', unsure = false, gotPts = 0 } = {}) {
  if (status === 'done') await addHistory({ name: task ? task.name : short(document.title, 40), rating: task ? task.rating : rating, unsure, pts: gotPts || (task && task.textPts) || 0 });
  if (task) await updateTask(task, Object.assign({ status, note, unsure, at: now() }, gotPts > 0 ? { gotPts } : {}));
}

/** 못 올린 것으로 친다. retry: 끝에 한 번 더 해 볼 만한 이유 (목록에서 못 찾음 등) */
function failItem(it, note, retry = false) {
  it.status = 'fail';
  it.note = note;
  it.retry = retry;
  it.at = now();
}

/** 작성 화면이 뜨면: 진행 목록에서 방금 연 상품을 찾는다 (없으면 상품 이름으로 맞춰 본다). */
async function claimTask(q) {
  if (!q || !q.active) return null;
  const cur = q.items[q.cur];
  const fresh = (it) => it && now() - (it.at || 0) < 90000;
  let hit = null;
  if (cur && fresh(cur)) {
    if (cur.status === 'open') hit = cur;
    else if (cur.status === 'fill' && ssGet('claimed') === cur.key) hit = cur; // 같은 탭에서 작성 화면이 다시 그려진 경우
    else if (cur.status === 'fill' || cur.status === 'sent') return null; // 다른 창에서 쓰는 중
  }
  // 연 상품 기록이 늦게 저장됐을 수 있다: 목록이 아닌 작성 화면이면 화면에 보이는 상품 이름으로 맞춰 본다.
  if (!hit && !scanList().targets.length) {
    const named = q.items.filter((it) => (it.status === 'todo' || it.status === 'open') && nameOnPage(it.name));
    if (named.length === 1) hit = named[0];
  }
  if (!hit) return null;
  q.cur = q.items.indexOf(hit);
  q.going = null;
  hit.status = 'fill';
  hit.at = now();
  hit.where = window.opener ? 'popup' : !IS_TOP ? 'frame' : here() === q.listUrl || atList(q) ? 'modal' : 'page';
  if (hit.where === 'popup') q.popup = true;
  ssSet('claimed', hit.key);
  await saveQueue(q);
  return hit;
}

/** 목록에서 상품의 리뷰쓰기 버튼을 누른다. 사용자가 누른 순간(첫 상품)에 부르면 새 창도 막히지 않는다. */
function openItem(q, it, hit) {
  const a = agent();
  const t = hit || findOnPage(it, scanList(true));
  if (!t || !a.markTarget(t.key, t.name, t.kind)) return false;
  const el = document.querySelector('[data-rh-click="1"]');
  if (!el) return false;
  rememberBefore();
  it.status = 'open';
  it.at = now();
  q.cur = q.items.indexOf(it);
  q.needTap = false;
  q.going = null; // 여기서부터의 화면 이동은 목록으로 가는 것이 아니다
  saveQueue(q); // 기다리지 않는다: 지금 눌러야 새 창이 막히지 않는다 (같은 탭이면 sessionStorage에 먼저 들어가 있다)
  press(el, 0);
  return true;
}

async function driveQueue(q, scan) {
  await arrived(q, scan);
  const cur = q.items[q.cur];
  const t = now();
  if (cur && cur.status === 'open') {
    if (t - (cur.at || 0) < OPEN_WAIT) return UI.progress(q);
    if (!atList(q)) {
      if (t - (cur.at || 0) > OPEN_GIVEUP) {
        failItem(cur, '작성 화면을 찾지 못했어요', true);
        await saveQueue(q);
        goList(q);
      }
      return UI.progress(q);
    }
    if (!q.needTap) { q.needTap = true; await saveQueue(q); }
    return UI.progress(q);
  }
  if (cur && cur.status === 'fill') {
    // 이 탭(같은 탭 이동·목록 위 창)에서 쓰던 작성 화면이 안 보이면: 사용자가 닫았거나 뒤로 간 것이다.
    const inTab = cur.where === 'page' || cur.where === 'modal';
    if (t - (cur.at || 0) > FILL_GIVEUP) {
      failItem(cur, '작성 화면에서 끝나지 않았어요');
      await saveQueue(q);
    } else if (inTab && atList(q) && t - (cur.at || 0) > 5000) {
      failItem(cur, '작성 화면이 닫혔어요'); // 사용자가 닫았을 수 있으니 저절로 다시 하지는 않는다
      await saveQueue(q);
    } else {
      return UI.progress(q);
    }
  }
  if (cur && cur.status === 'sent') {
    // 등록을 누른 뒤 화면이 넘어갔다 (작성 화면이 다시 안 보임).
    // 넘어간 화면에 '등록되었습니다' 같은 글이 있으면 완료, 없으면 등록된 것으로 보고 목록에서 한 번 더 확인한다.
    // (목록 화면의 글은 믿지 않는다: 이미 쓴 상품의 '작성 완료' 표시일 수 있다)
    let sure = false;
    let got = 0;
    if (!atList(q)) {
      try { sure = agent().outcomeSnapshot().success.length > 0; } catch (e) { sure = false; }
      got = earnedPointsFromText(pageText()); // 등록 완료 화면의 '50원이 적립될 예정이에요'
    }
    if (!sure && t - (cur.at || 0) < 2500) return UI.progress(q);
    cur.status = 'done';
    cur.unsure = !sure;
    cur.note = sure ? '' : '등록된 것 같아요';
    if (got > 0) cur.gotPts = got;
    await saveQueue(q);
    await addHistory({ name: cur.name, rating: cur.rating, unsure: !sure, pts: got || cur.textPts || 0 });
  }
  if (!atList(q)) {
    // 등록 완료 화면 등: 목록으로 돌아가서 다음 상품을 찾는다
    goList(q);
    return UI.progress(q);
  }
  // 확실하지 않게 '완료'로 친 상품: 새로 불러온 목록에 리뷰쓰기 버튼이 그대로 있으면 실패로 바꾼다.
  // (작성 화면이 새 창이나 목록 위 창이었으면 목록이 예전 그대로일 수 있어서, 한 번 새로 불러온 뒤에 본다)
  const unsure = q.items.filter((it) => it.status === 'done' && it.unsure && !it.checked);
  if (unsure.length) {
    const stale = unsure.some((it) => (it.at || 0) > PAGE_LOADED_AT && !it.reloaded);
    if (stale) {
      for (const it of unsure) it.reloaded = true;
      await saveQueue(q);
      location.reload();
      return UI.progress(q);
    }
    if (!listSettled(scan)) return UI.progress(q);
    for (const it of unsure) {
      it.checked = true; // 다른 페이지의 상품은 확인하지 않고 둔다
      if ((!it.pageUrl || it.pageUrl === here()) && findOnPage(it, scan)) failItem(it, '등록이 안 된 것 같아요 (목록에 리뷰쓰기 버튼이 그대로 있어요)', true);
    }
    await saveQueue(q);
  }
  const next = q.items.find((it) => it.status === 'todo');
  if (!next) {
    // 못 올린 상품 중 다시 해 볼 만한 것은 목록을 새로 불러와 한 번 더 해 본다
    const again = q.items.filter((it) => it.status === 'fail' && it.retry && !it.retried);
    if (again.length) {
      for (const it of again) Object.assign(it, { status: 'todo', retried: true, firstNote: it.note, note: '', navTries: 0, pageTries: 0, pageStuck: false });
      q.retrying = true;
      q.needTap = false;
      q.cur = q.items.indexOf(again[0]);
      await saveQueue(q);
      state.more = null;
      goList(q);
      return UI.progress(q);
    }
    for (const it of q.items) if (!['done', 'fail', 'skip'].includes(it.status)) failItem(it, it.note || '끝까지 확인하지 못했어요');
    q.active = false;
    q.finishedAt = now();
    await saveQueue(q);
    try { window.scrollTo(0, 0); } catch (e) { /* 무시 */ }
    return UI.summary(q);
  }
  const hit = findOnPage(next, scan);
  if (!hit) {
    // 목록이 아직 다 안 그려졌으면 기다린다 (돌아오자마자 '없다'고 치지 않는다). 방금 페이지를 넘겼으면 화면 글자까지 보고 빨리 판단한다.
    if (!listSettled(scan, now() - (state.pageMoved || 0) < 60000)) return UI.progress(q);
    if (movePageFor(q, next) === 'moving') return UI.progress(q);
    // [더보기]·끝까지 내리기로 더 불러와 본다 (모을 때 통한 누르는 방법으로)
    if (typeof q.moreHow === 'number' && typeof state.moreHow !== 'number') state.moreHow = q.moreHow;
    const lm = loadMore(scan);
    if (typeof state.moreHow === 'number') q.moreHow = state.moreHow;
    if (lm === 'loading') return UI.progress(q);
    failItem(next, next.pageStuck ? `${next.pageNo}페이지로 넘어가지 못했어요 (페이지 번호를 눌러도 목록이 안 바뀌어요)` : '목록에서 이 상품을 찾지 못했어요 (이미 썼거나 기간이 지났을 수 있어요)', true);
    await saveQueue(q);
    schedule(300);
    return UI.progress(q);
  }
  if (q.move) { q.move = null; await saveQueue(q); } // 찾아간 페이지에서 찾았다
  if (q.popup) {
    // 작성 화면이 새 창으로 뜨는 목록: 화면을 누른 순간이 아니면 새 창이 막히므로 [다음 상품 열기]를 바로 보여 준다.
    const idx = q.items.indexOf(next);
    if (q.cur !== idx || !q.needTap) { q.cur = idx; q.needTap = true; await saveQueue(q); }
    return UI.progress(q);
  }
  if (!openItem(q, next, hit)) {
    failItem(next, '리뷰쓰기 버튼을 누르지 못했어요', true);
    await saveQueue(q);
    schedule(300);
  }
  return UI.progress(q);
}

/** [N개 올리기]: 사용자가 누른 그 순간에 첫 상품을 연다 (지금 화면에 있으면). */
function startQueue(targets) {
  const items = targets
    .filter((t) => state.picks.get(t.key) > 0)
    .map((t) => ({
      key: t.key, pk: t.pk || t.key, name: t.name || '', kind: t.kind || '', image: t.image || '', maxPts: t.maxPts || 0,
      pageUrl: t.pageUrl || '', pageNo: t.pageNo || 0,
      rating: state.picks.get(t.key), status: 'todo', note: '', at: 0,
    }));
  if (!items.length) { UI.toast('별점을 먼저 골라 주세요.'); return; }
  const job = state.job;
  const listUrl = job && !job.used ? job.startUrl : here();
  const q = { id: now(), createdAt: now(), active: true, listUrl, items, cur: 0, rev: 0, pressHow: job && !job.used ? job.pressHow || 0 : 0, moreHow: job && !job.used ? job.moreHow : undefined };
  state.picks.clear();
  if (job && !job.used) { job.used = true; job.sheet = false; saveJob(job); }
  UI.closeSheet();
  state.sheetSig = '';
  const first = items[0];
  const hit = findOnPage(first, scanList(true));
  if (!hit || !openItem(q, first, hit)) saveQueue(q).then(() => schedule(200)); // 다른 페이지에 있으면 찾아간다
  UI.progress(q);
  schedule(1500); // 작성 화면이 새 창에 뜨면 이 화면은 그대로라서, 스스로 다시 보러 와야 한다
}

async function stopQueue() {
  const q = await queueNow();
  if (!q) return;
  q.active = false;
  for (const it of q.items) if (it.status === 'open' || it.status === 'todo') { it.status = 'skip'; it.note = '그만함'; }
  q.finishedAt = now();
  await saveQueue(q);
  UI.summary(q);
}

/** 요약 창의 [못 올린 N개 다시 하기] */
async function restartFailed(id) {
  const q = await queueNow();
  if (!q || q.id !== id) return;
  const items = q.items.filter((it) => it.status === 'fail');
  if (!items.length) return;
  for (const it of items) Object.assign(it, { status: 'todo', note: '', retried: true, navTries: 0, pageTries: 0, unsure: false, checked: false });
  Object.assign(q, { active: true, finishedAt: 0, dismissed: false, needTap: false, cur: q.items.indexOf(items[0]) });
  UI.closeSheet();
  state.summaryFor = 0;
  state.more = null;
  const hit = findOnPage(items[0], scanList(true));
  if (!hit || !openItem(q, items[0], hit)) await saveQueue(q);
  UI.progress(q);
  schedule(1500);
}

// ------------------------------------------------------------------ 리뷰 쓸 상품 모으기 ([더보기]·내리기·다음 페이지)
const pagerNow = () => { try { return agent().findPager(); } catch (e) { return null; } };

/** 지금 화면의 리뷰쓰기 상품을 모은 목록에 더한다 (페이지 순서대로 놓는다). 더한 개수를 돌려준다. */
function addFound(job, scan, pageNo) {
  const url = here();
  let added = 0;
  for (const t of scan.targets) {
    // 이미 모은 상품. 페이지 번호가 늦게 떠서 처음에 못 읽었으면(0) 같은 상품으로 보고 번호를 채운다
    const old = job.items.find((x) => x.pk === t.key && x.pageUrl === url && (!x.pageNo || !pageNo || x.pageNo === pageNo));
    if (old) { if (!old.pageNo && pageNo) old.pageNo = pageNo; continue; }
    if (job.items.length >= COLLECT_MAX_ITEMS) break;
    let key = t.key;
    for (let n = 2; job.items.some((x) => x.key === key); n++) key = `${t.key}@${n}`; // 다른 페이지의 같은 key와 겹치지 않게
    job.items.push({ key, pk: t.key, name: t.name, option: t.option, date: t.date, kind: t.kind, image: t.image, maxPts: t.maxPts || 0, pageUrl: url, pageNo });
    added++;
  }
  // 3페이지에서 눌러 1페이지부터 모으면 3페이지 상품이 먼저 들어 있다. 목록도 올리는 차례도 페이지 순서로 (같은 페이지 안은 그대로)
  job.items.sort((a, b) => (a.pageNo || 0) - (b.pageNo || 0));
  return added;
}

/** 모으는 중인 목록이 이 화면 것인지 (처음 연 목록과 같은 주소, 모은 페이지, 또는 방금 [다음]을 눌러 넘어온 화면) */
function jobHere(job) {
  const h = here();
  return pathOf(h) === pathOf(job.startUrl) || job.items.some((x) => x.pageUrl === h) || Boolean(job.wait && now() - job.wait.at < 20000);
}

/** [★ 리뷰 쓸 상품]을 누르면: 이 목록에서 모아 둔 것이 있으면 그대로 보여 주고, 없으면 모으기 시작 */
async function openList() {
  const scan = scanList(true);
  let job = await loadJob();
  // 다 찾아봤는데 하나도 없던 목록은 다시 쓰지 않는다 (다시 누르면 처음부터 찾는다)
  const reuse = job && !job.used && !job.closedEarly && now() - (job.at || 0) < JOB_FRESH && pathOf(job.startUrl) === pathOf(here()) && job.phase !== 'back' && (job.phase !== 'done' || job.items.length > 0);
  if (!reuse) {
    const pg = pagerNow();
    // 열어 둔 페이지부터 뒤(오래된 주문) 쪽으로 모은다. 지금 몇 페이지인지 알 수 없을 때만 1페이지부터 (phase 'first')
    const first = Boolean(pg && !pg.cur && pg.nums.includes(1));
    job = { id: now(), createdAt: now(), startUrl: here(), startPage: pg && pg.cur ? pg.cur : 0, phase: first ? 'first' : 'load', items: [], pages: 1, emptyPages: 0, pageAdded: 0, noNew: 0, picks: {}, sheet: true };
    job.pageAdded = addFound(job, scan, job.startPage);
    if (!first) noteSeen(job, job.startPage);
    state.more = null;
  } else {
    job.sheet = true;
    addFound(job, scan, (pagerNow() || {}).cur || 0);
  }
  restorePicks(job);
  await saveJob(job);
  state.sheetSig = '';
  UI.listSheet();
  schedule(300);
}

let picksTimer = null;
function savePicks() {
  clearTimeout(picksTimer);
  picksTimer = setTimeout(() => {
    const job = state.job;
    if (job && !job.used && state.picksFor === job.id) saveJob(job); // saveJob이 고른 별점을 같이 저장한다
  }, 300);
}

/** [그만 찾기] */
async function stopCollect() {
  const job = state.job;
  if (!job || job.used) return;
  if (job.phase === 'load' || job.phase === 'first') { job.phase = 'back'; job.endReason = 'stop'; }
  await saveJob(job);
  schedule(100);
}

/** 목록 창을 닫으면 모으기도 그 자리에서 멈춘다 (다음에 누르면 처음부터 다시 모은다) */
async function closeList() {
  UI.closeSheet();
  state.sheetSig = '';
  const job = state.job;
  if (job && !job.used) {
    job.sheet = false;
    if (job.phase !== 'done') { job.phase = 'done'; job.closedEarly = true; job.wait = null; }
    await saveJob(job);
  }
  schedule(300);
}

/**
 * 누른 순간에는 페이지 번호가 아직 안 떠서(늦게 그리거나 내려야 그리는 화면) 몰랐을 때, 처음 페이지에 있는 동안 다시 본다.
 * 지금 페이지를 알면 거기서부터 모으고, 다 모은 뒤 돌아올 페이지로 적어 둔다.
 * 몇 페이지인지 알 수 없으면 1페이지부터 모으게 바꾸고 true를 돌려준다 (한 번만).
 */
function lateStart(job) {
  if (job.phase !== 'load' || job.startPage || job.pages !== 1 || job.wait) return false;
  const pg = pagerNow();
  if (!pg) return false;
  if (!pg.cur) {
    // 페이지 번호는 떴는데 지금 몇 페이지인지 모른다: 1페이지를 한 번 눌러 두고 거기서부터 모은다
    if (pg.nums.includes(1) && !job.firstPressed && !job.late) { job.phase = 'first'; job.late = true; return true; }
    return false;
  }
  job.startPage = pg.cur;
  // 번호를 몰라서 페이지 없이 넣어 둔 이 페이지 상품에 번호를 채운다 (다시 이 페이지를 모으지 않고 바로 다음 페이지로 가므로)
  for (const x of job.items) if (!x.pageNo && x.pageUrl === here()) x.pageNo = pg.cur;
  noteSeen(job, pg.cur);
  return false;
}

/** 본 페이지 번호 (요약 창에 '1~8페이지를 다 찾아봤어요'로 보여 준다) */
function noteSeen(job, pageNo) {
  if (!pageNo) return;
  job.curPage = pageNo;
  job.seenMin = job.seenMin ? Math.min(job.seenMin, pageNo) : pageNo;
  job.seenMax = Math.max(job.seenMax || 0, pageNo);
}

/**
 * 모으기 한 바퀴: 이 페이지를 [더보기]·끝까지 내리기로 다 불러오며 상품을 모으고, 다 보면 다음 페이지로 간다.
 * 다 모으면 처음 페이지로 돌아온다. 다시 볼 때까지 기다릴 ms를 돌려준다.
 * 끝난 까닭은 job.endReason: end 끝까지 다 봄 · max 최대(30페이지 등)까지만 봄 · quiet 찾은 뒤 한참 없어서 멈춤 · stop [그만 찾기]
 */
async function driveCollect(job, scan) {
  if (typeof job.moreHow === 'number' && typeof state.moreHow !== 'number') state.moreHow = job.moreHow;
  if (!listSettled(scan, true)) return 600;
  lateStart(job);
  if (job.phase === 'first' && job.move) {
    const mv = job.move;
    // 몇 페이지인지 몰라서 1을 눌러 보았으면(unknown): 목록이 바뀌면 1페이지로 온 것, 어떤 방법으로 눌러도 안 바뀌면 이미 1페이지였던 것.
    // click이 안 듣는 목록에서 2페이지 이상을 보다가 시작했을 때 그 페이지를 1페이지로 알고 모으지 않게, 다른 방법으로도 눌러 본다
    const r = checkMove(mv, () => pageStep(1, pagerNow()));
    if (r === 'wait') return 600;
    if (r === 'retry') { await saveJob(job); relist(); return 1200; }
    if (r === 'moved') job.pressHow = mv.how;
    else if (!mv.unknown) job.firstStuck = true; // 1페이지 쪽으로 못 간다: 지금 페이지부터 모은다
    if (mv.unknown) { try { agent().pageGuess(1); } catch (e) { /* 무시 */ } }
    job.move = null;
    await saveJob(job);
    relist();
    return 600;
  }
  if (job.phase === 'first') {
    const pg = pagerNow();
    // 1페이지가 아니면 1페이지로 간다. 몇 페이지인지 모르면 1을 한 번 눌러 둔다 (그 뒤로는 누른 번호로 페이지를 안다).
    // 1이 안 보이면(번호가 다섯 개씩만 보이는 목록의 뒤쪽) 보이는 첫 번호·이전 화살표로 한 걸음씩 간다
    const go = pg && pg.nums.length && !job.firstStuck && (pg.cur > 1 || (!pg.cur && (!pg.nums.includes(1) || !job.firstPressed)));
    if (go && (job.firstTries || 0) < 20) {
      const el = pageStep(1, pg);
      if (el) {
        job.firstTries = (job.firstTries || 0) + 1;
        const unknown = !pg.cur && pg.nums.includes(1);
        if (unknown) job.firstPressed = true;
        // 이미 1페이지면 어떻게 눌러도 안 바뀌므로, 몰라서 눌러 본 때는 방법마다 짧게 기다린다
        job.move = Object.assign(startMove(el, job.pressHow || 0, pg.cur), { unknown }, unknown ? { wait: 2500 } : {});
        await saveJob(job);
        relist();
        return 1200;
      }
    }
    // 1페이지(또는 더 갈 수 없는 곳)에 왔다: 여기서부터 모으고, 다 모으면 여기로 돌아온다
    const at = pagerNow();
    Object.assign(job, { phase: 'load', startUrl: here(), startPage: at && at.cur ? at.cur : 0, wait: null, pageAdded: 0, noNew: 0 });
    state.more = null;
  }
  if (job.phase === 'load' && job.wait) {
    // [다음]을 눌렀다: 정말 넘어갔는지 본다. 주소가 바뀌었거나 주문 목록이 바뀌어야 넘어간 것
    // (페이지 번호 표시나 화면 어딘가의 글자만 바뀐 것은 믿지 않는다. 그러면 '2페이지를 보는 중'이라고 하면서 1페이지를 또 본다)
    const w = job.wait;
    const tried = w.how;
    // 다시 누를 때는 그 번호를 (보이면) 그대로 누른다. 안 넘어갔는데 표시만 바뀐 화면에서 그다음 번호를 누르지 않게
    const r = checkMove(w, () => {
      if (w.pageNo && agent().markPage(w.pageNo + 1)) return document.querySelector(`[data-rh-page="${w.pageNo + 1}"]`);
      const pg = pagerNow();
      return pg && pg.hasNext ? document.querySelector('[data-rh-pnext="1"]') : null;
    });
    if (r === 'moved') {
      logMove(job, w, true);
      job.movedOnce = true;
      job.pressHow = w.how; // 통한 방법은 다음 페이지에도, 돌아갈 때도, 올릴 때도 쓴다
      job.wait = null;
      job.pageAdded = 0;
      job.noNew = 0;
      job.left = { print: w.print, at: now(), pageNo: w.pageNo }; // 떠나온 페이지의 목록 (아래에서 한 번 더 견준다)
      const pg = pagerNow();
      job.curPage = pg && pg.cur ? pg.cur : w.pageNo ? w.pageNo + 1 : job.curPage; // 화면의 '…페이지를 보는 중'을 바로 바꾼다
      await saveJob(job);
      relist();
      return 600; // 새 페이지가 다 그려진 뒤에 모은다
    }
    if (r === 'wait') return 600;
    logMove(job, { pageNo: w.pageNo, how: tried }, false);
    if (r === 'retry') { await saveJob(job); relist(); return 1200; }
    // 어떤 방법으로 눌러도 목록이 안 바뀐다: 여기까지 본 것만 보여 주고, 넘어가지 못했다고 알린다
    job.wait = null;
    job.pages = Math.max(1, job.pages - 1);
    job.endReason = 'stuck';
    const pgNow = pagerNow();
    job.stuckArrow = !w.pageNo && !(pgNow && pgNow.nums.length); // 번호 없이 화살표만 있던 목록
    job.phase = 'back';
  }
  if (job.phase === 'load' && job.left) {
    // 넘어온 페이지의 목록이 떠나온 페이지와 같으면 아직 안 바뀐 것 (주소만 바뀌고 같은 목록이 다시 뜬 경우 등):
    // 조금 더 기다리고, 그래도 같으면 넘어가지 못한 것으로 본다 (같은 상품을 다른 페이지 것으로 두 번 넣지 않게)
    if (listMoved(job.left.print, printNow())) job.left = null;
    else if (now() - job.left.at < 8000) return 600;
    else {
      if (job.left.pageNo) { try { agent().pageGuess(job.left.pageNo); } catch (e) { /* 무시 */ } }
      job.left = null;
      job.pages = Math.max(1, job.pages - 1);
      job.endReason = 'stuck';
      job.phase = 'back';
    }
  }
  if (job.phase === 'load') {
    const pg = pagerNow();
    const pageNo = pg && pg.cur ? pg.cur : 0;
    noteSeen(job, pageNo);
    const added = addFound(job, scan, pageNo);
    if (added) { job.pageAdded = (job.pageAdded || 0) + added; job.noNew = 0; }
    const found = job.items.length > 0;
    let more = 'none';
    let pageEnd = 'end';
    if (job.items.length >= COLLECT_MAX_ITEMS) pageEnd = 'max';
    else if (found && job.noNew >= COLLECT_NO_NEW) pageEnd = 'quiet';
    else {
      const before = state.more && state.more.url === here() ? { grew: state.more.grew, grewScroll: state.more.grewScroll } : { grew: 0, grewScroll: 0 };
      more = loadMore(scan);
      const m = state.more;
      if (m.grew > before.grew) {
        job.grew = (job.grew || 0) + 1;
        if (m.grewScroll > before.grewScroll) job.grewScroll = (job.grewScroll || 0) + 1; // 끝까지 내려서 늘었다
        if (!added) job.noNew += 1; // 목록은 늘었는데 리뷰 쓸 상품은 없다
      }
      if (typeof state.moreHow === 'number') job.moreHow = state.moreHow;
      // 진단용: 이 페이지에서 더 불러온 기록
      job.moreLog = { presses: m.presses, scrolls: m.scrolls, grew: m.grew, how: typeof state.moreHow === 'number' ? state.moreHow : -1, why: m.why || '' };
      pageEnd = m.why || 'end';
    }
    if (more === 'loading') { await saveJob(job); return 700; }
    if (lateStart(job)) { await saveJob(job); return 300; } // 끝까지 내리고 보니 페이지 번호가 떴고, 1페이지가 아니다
    // 이 페이지는 다 봤다: 다음 페이지가 있으면 간다
    job.emptyPages = job.pageAdded ? 0 : (job.emptyPages || 0) + 1;
    const next = pagerNow();
    if (next && next.hasNext) {
      if (job.pages >= COLLECT_MAX_PAGES || job.items.length >= COLLECT_MAX_ITEMS) job.endReason = job.endReason || 'max';
      else if (found && job.emptyPages >= COLLECT_EMPTY_PAGES) job.endReason = job.endReason || 'quiet';
      else {
        job.pages += 1;
        job.pageAdded = 0;
        state.more = null;
        job.wait = Object.assign(startMove(document.querySelector('[data-rh-pnext="1"]'), job.pressHow || 0, next.cur || 0), { pageNo: next.cur || 0 });
        await saveJob(job);
        relist();
        return 1200;
      }
    } else {
      job.endReason = job.endReason || pageEnd;
    }
    job.phase = 'back';
  }
  if (job.phase === 'back') {
    // 처음 페이지로 돌아간다 (첫 상품을 바로 열 수 있게)
    if (here() !== job.startUrl) {
      if (now() - state.lastNav > 4000) { state.lastNav = now(); await saveJob(job); location.href = job.startUrl; }
      return 1500;
    }
    if (job.move) {
      // 처음 페이지 쪽으로 눌러 두었다: 정말 넘어갔는지 본다 (안 넘어갔으면 다른 방법으로, 끝내 안 되면 그 자리에서 끝낸다)
      const r = checkMove(job.move, () => pageStep(job.startPage, pagerNow()));
      if (r === 'wait') return 600;
      if (r === 'retry') { await saveJob(job); relist(); return 1200; }
      if (r === 'moved') job.pressHow = job.move.how;
      else job.backStuck = true;
      job.move = null;
      await saveJob(job);
      relist();
      return 600;
    }
    // 한 번도 페이지가 안 바뀌었으면 처음 페이지 그대로다 (번호 표시만 바뀌었을 수 있어서 누르지 않는다)
    const pg = job.startPage && !job.backStuck && job.movedOnce ? pagerNow() : null;
    if (pg && pg.cur && pg.cur !== job.startPage && (job.backTries || 0) < 20) {
      const el = pageStep(job.startPage, pg);
      if (el) {
        job.backTries = (job.backTries || 0) + 1;
        job.move = startMove(el, job.pressHow || 0, pg.cur);
        await saveJob(job);
        relist();
        return 1200;
      }
    }
    job.phase = 'done';
    await saveJob(job);
    try { window.scrollTo(0, 0); } catch (e) { /* 무시 */ }
  }
  return 0;
}

/** 결제내역·주문내역처럼 리뷰쓰기 버튼이 나오는 목록 화면인지: 지금 보이는 버튼이 없어도 다른 페이지에 있을 수 있다 (5초 기억) */
function historyLike(scan) {
  if (!looksLikeShop()) return false;
  if (/\/(history|orders?|purchases?)(\/|$)/i.test(location.pathname)) return true;
  const h = state.hist;
  if (h && h.url === here() && now() - h.at < 5000) return h.v;
  const v = Boolean(scan.hasMore || pagerNow());
  state.hist = { url: here(), at: now(), v };
  return v;
}

// ------------------------------------------------------------------ 진단
/** 진단용: [더보기]를 누른·내린 횟수와 늘어난 횟수 */
function moreText(m) {
  const how = typeof m.how === 'number' && m.how >= 0 ? PRESS_NAME[m.how] : '';
  return `누름 ${m.presses || 0}번${how && m.presses ? `(${how})` : ''} · 내리기 ${m.scrolls || 0}번 · 늘어남 ${m.grew || 0}번${m.why ? ` · 끝 ${m.why}` : ''}`;
}

function diagText() {
  const a = agent();
  const lines = [`[리뷰 도우미 진단 v${RH_VERSION}]`];
  const where = (location.host + location.pathname).replace(/\d{4,}/g, '#').slice(0, 60);
  lines.push(`화면: ${where} "${short(document.title, 20)}" (${IS_TOP ? '맨 위 창' : '안쪽 창'})`);
  const m = navigator.userAgent.match(/OS (\d+[_\d]*)/);
  lines.push(`기기: ${/iPhone|iPad/.test(navigator.userAgent) ? 'iOS' : '기타'} ${m ? m[1].replace(/_/g, '.') : ''} · 저장소 ${hasGM() ? 'GM' : 'localStorage'}`);
  lines.push(`설정: 자동 등록 ${settings.autoSubmit ? '켬' : '끔'}, 기다리기 ${settings.countdown}초, 추가 질문 ${settings.autoAnswer ? '자동' : '직접'}`);
  let scan;
  try { scan = a.scanTargets(); } catch (e) { scan = null; }
  if (scan) {
    lines.push(`리뷰쓰기 버튼: ${scan.targets.length}개${scan.targets.length ? ' — ' + scan.targets.slice(0, 3).map((t) => `${short(t.name, 12)}[${t.kind}]`).join(', ') : ''}`);
    const WHY = { ok: '찾음', noclick: '버튼 아님', hidden: '안 보임', exclude: '다른 버튼', long: '긴 글', other: '다른 글' };
    const d = scan.diag || { total: 0, samples: [] };
    lines.push(`'리뷰' 글자 ${d.total}곳${d.samples.length ? ': ' + d.samples.map((s) => `${s.t}[${WHY[s.why] || s.why}]`).join(', ') : ''}`);
    let pg = null;
    try { pg = a.findPager(); } catch (e) { pg = null; }
    const mo = state.more && state.more.url === here() ? state.more : null;
    const HOW = { word: '글자', mark: '표시', off: '못 누름', plain: '혼자 글자', look: '모양', url: '주소', guess: '누른 번호' };
    const pr = printNow();
    const PRINT_KIND = { I: '상품 카드', D: '날짜', T: '화면 글자' };
    lines.push(`목록: [더보기] ${scan.hasMore ? '있음' : '없음'} · 페이지 번호 ${pg ? `${pg.nums.join(' ') || '-'} (지금 ${pg.cur ? `${pg.cur}·${HOW[pg.curHow] || pg.curHow}` : '?'}, 다음 ${pg.hasNext ? `있음·${pg.nextHow === 'number' ? '번호' : '화살표'}` : '없음'}${pg.where ? `, ${pg.where}` : ''})` : '없음'} · 더 불러오기 ${mo ? moreText(mo) : '안 함'} · 목록 지문 ${pr.length && pr[0][0] === 'I' ? `상품 카드 ${pr.length}개` : PRINT_KIND[(pr[0] || ' ')[0]] || '없음'}`);
    let sk = [];
    try { sk = a.pagerOutline(); } catch (e) { sk = []; }
    if (sk.length) lines.push(`페이지 칸: ${sk.join(' | ')}`.slice(0, 600));
    let an = [];
    try { an = a.arrowNote(); } catch (e) { an = []; }
    if (an.length) lines.push(`다음 단추 후보: ${an.join(' | ')}`.slice(0, 300));
    let mc = [];
    try { mc = a.moreOutline(); } catch (e) { mc = []; }
    if (mc.length) lines.push(`더보기 후보: ${mc.join(' | ')}`.slice(0, 500));
    let bl = [];
    try { bl = a.belowList(); } catch (e) { bl = []; }
    lines.push(`목록 아래: ${bl.length ? bl.join(' | ') : '없음'}`.slice(0, 400));
  }
  let f = null;
  try { f = document.querySelector('textarea,[contenteditable="true"]') ? a.analyzeForm() : null; } catch (e) { f = null; }
  if (f && f.ok) {
    const qs = (f.questions || []).map((q) => `${short(q.text, 12)}${q.required ? '(필수)' : ''}[${q.options.map((o) => short(o.label, 6)).join('/')}]`).join(', ');
    lines.push(`작성 화면: 글칸 ${f.textKind} ${f.textSize.join('x')}, 별점 ${f.stars ? `${f.stars.strategy}` : '못 찾음'}, 질문 ${f.questions.length}개${qs ? ` (${qs})` : ''}, 등록 "${f.submit}"${f.submitDisabled ? '(눌리지 않음)' : ''}, 최소 ${f.minChars}자, 리뷰화면 ${f.reviewish ? '예' : '아니오'}`);
  } else {
    let s = null;
    try { s = a.starsOnly(); } catch (e) { s = null; }
    lines.push(`작성 화면: 없음${s && s.ok ? ` (별점만 있음: ${s.strategy})` : ''}`);
  }
  const job = state.job;
  if (job) lines.push(`모으기: ${{ first: '1페이지로 가는 중', load: '모으는 중', back: '돌아가는 중', done: '끝남' }[job.phase] || job.phase}${job.used ? '(올리기 시작함)' : ''} · ${job.items.length}개 · ${job.pages}페이지${job.seenMax ? ` (본 번호 ${job.seenMin}~${job.seenMax})` : ''}${job.grew ? ` · 더 불러옴 ${job.grew}번` : ''}${job.endReason ? ` · 멈춘 까닭 ${job.endReason}` : ''}${job.pressHow ? ` · 누르는 방법 ${PRESS_NAME[job.pressHow]}` : ''}`);
  if (job && job.moves && job.moves.length) lines.push(`넘기기: ${job.moves.join(', ')}`);
  if (job && job.moreLog) lines.push(`더 불러오기(마지막 페이지): ${moreText(job.moreLog)}`);
  const q = state.queue;
  if (q) {
    const cnt = (st) => q.items.filter((it) => it.status === st).length;
    lines.push(`진행: ${q.active ? '하는 중' : '끝남'}${q.retrying ? '(다시 시도)' : ''} · ${q.items.length}개 중 완료 ${cnt('done')}, 실패 ${cnt('fail')}, 남음 ${cnt('todo')} · 지금 ${q.cur + 1}번째 ${q.items[q.cur] ? q.items[q.cur].status : ''}`);
    const ps = pointsSummary(q.items.filter((it) => it.status === 'done'));
    const ptsOf = q.items.filter((it) => it.status === 'done').slice(0, 6).map((it) => `${it.gotPts || 0}/${it.textPts || 0}/${it.maxPts || 0}`).join(' ');
    lines.push(`적립: ${won(ps.total)} (읽음 ${ps.read}, 어림 ${ps.guessed}, 모름 ${ps.unknown}) · 알림/안내/버튼 ${ptsOf || '-'}`);
    for (const it of q.items.filter((x) => x.status === 'fail').slice(0, 6)) lines.push(`  못 올림: ${short(it.name, 14)} — ${it.note}${it.firstNote && it.firstNote !== it.note ? ` (처음: ${it.firstNote})` : ''}`);
  }
  try { lines.push('--- 화면 요약 ---', ...a.outline()); } catch (e) { /* 무시 */ }
  return lines.join('\n').replace(/\d{6,}/g, '#');
}

async function copyDiag() {
  const text = diagText();
  let ok = false;
  try { if (typeof GM !== 'undefined' && GM && GM.setClipboard) { await GM.setClipboard(text, 'text'); ok = true; } } catch (e) { ok = false; }
  if (!ok) { try { await navigator.clipboard.writeText(text); ok = true; } catch (e) { ok = false; } }
  if (ok) UI.toast('진단 내용을 복사했어요. Claude 채팅에 붙여 넣어 보내 주세요.', 4000);
  else UI.showText('아래 글을 길게 눌러 복사해 주세요', text);
}

// ------------------------------------------------------------------ 화면(위에 띄우는 것들)
const CSS = `
:host{all:initial}
*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;-webkit-tap-highlight-color:transparent}
button{font:inherit;cursor:pointer;border:0}
.pill{position:fixed;right:12px;bottom:calc(88px + env(safe-area-inset-bottom));display:flex;align-items:center;gap:8px;max-width:calc(100vw - 24px);background:#2f6feb;color:#fff;border-radius:999px;padding:12px 18px;font-size:15px;font-weight:700;box-shadow:0 6px 20px rgba(0,0,0,.25);line-height:1.25;text-align:left}
.pill.small{padding:0;width:46px;height:46px;justify-content:center;font-size:20px;opacity:.9}
.pill.warn{background:#c2410c}
.pill .sub{font-weight:500;opacity:.9;font-size:13px}
.bar{position:fixed;left:8px;right:8px;top:calc(8px + env(safe-area-inset-top));background:#fff;color:#1f2328;border-radius:14px;box-shadow:0 6px 24px rgba(0,0,0,.28);padding:10px 12px 12px;font-size:14px;line-height:1.4;border:2px solid #2f6feb}
.bar.warn{border-color:#c2410c}
.bar.ok{border-color:#1a7f37}
.bar .head{display:flex;align-items:center;gap:6px;font-weight:700;font-size:13px;color:#2f6feb}
.bar.warn .head{color:#c2410c}
.bar.ok .head{color:#1a7f37}
.bar .head .t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bar .x{background:none;color:#888;font-size:18px;padding:0 4px}
.bar .x.small{font-size:12px;color:#6b7280;border:1px solid #d0d7de;border-radius:6px;padding:2px 6px}
.bar .msg{margin-top:6px;font-size:15px}
.stars{display:flex;gap:4px;margin-top:8px}
.stars button{flex:1;min-height:56px;border-radius:10px;background:#f1f4f9;color:#1f2328;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:12px;gap:2px}
.stars button b{font-size:20px;color:#f5a623;letter-spacing:-2px}
.acts{display:flex;gap:6px;margin-top:10px}
.acts button{flex:1;min-height:44px;border-radius:10px;background:#eef1f5;color:#1f2328;font-size:15px;font-weight:600}
.acts button.primary{background:#2f6feb;color:#fff}
.wrap{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:flex-end}
.sheet{width:100%;max-height:86vh;overflow:auto;background:#fff;color:#1f2328;border-radius:16px 16px 0 0;padding:14px 14px calc(14px + env(safe-area-inset-bottom));font-size:14px;-webkit-overflow-scrolling:touch}
.sheet h2{font-size:18px;margin:2px 0 4px}
.sheet .muted{color:#6b7280;font-size:13px}
.sheet .finding{color:#2f6feb;font-size:13px;display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sheet .cover{color:#1a7f37;font-size:13px;margin-top:4px}.sheet .cover.warn{color:#b25e00}
.sheet .points{background:#f0faf3;border-radius:10px;padding:10px 12px;margin:10px 0 4px}.sheet .points b{display:block;font-size:15px;color:#1a7f37;margin-bottom:2px}
.linkish{background:none;color:#2f6feb;font-size:13px;padding:2px 0;text-decoration:underline}
.row{display:flex;gap:10px;padding:10px 0;border-bottom:1px solid #eef0f3;align-items:flex-start}
.row img,.row .ph{width:56px;height:56px;border-radius:8px;object-fit:cover;flex:none;background:#e5e7eb}
.row .ph{display:flex;align-items:center;justify-content:center;color:#6b7280;font-weight:700}
.row .info{flex:1;min-width:0}
.row .nm{font-weight:600;font-size:14px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.row .meta{color:#6b7280;font-size:12px;margin-top:2px}
.pick{display:flex;gap:2px;margin-top:6px}
.pick button{width:40px;height:40px;border-radius:8px;background:#f1f4f9;font-size:22px;color:#c7ccd4;line-height:1}
.pick button.on{color:#f5a623;background:#fff7e6}
.pick .lab{align-self:center;margin-left:6px;font-size:12px;color:#6b7280;white-space:nowrap}
.st{font-size:12px;font-weight:700;margin-top:4px}
.st.done{color:#1a7f37}.st.fail,.st.skip{color:#c2410c}.st.todo,.st.open,.st.fill,.st.sent{color:#2f6feb}
.foot{position:sticky;bottom:calc(-14px - env(safe-area-inset-bottom));background:#fff;padding:10px 0 4px;display:flex;flex-direction:column;gap:6px}
.foot .acts{margin-top:0}
.links{display:flex;gap:14px;flex-wrap:wrap;margin-top:6px}
.links button{background:none;color:#2f6feb;font-size:14px;padding:6px 0}
.set{display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid #eef0f3;gap:10px}
.set select{font-size:15px;padding:4px}
textarea.copy{width:100%;height:220px;font-size:12px;font-family:ui-monospace,Menlo,monospace}
.toast{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(150px + env(safe-area-inset-bottom));background:rgba(17,24,39,.92);color:#fff;padding:10px 14px;border-radius:10px;font-size:14px;max-width:88vw;text-align:center}
`;

const UI = (() => {
  let host = null;
  let root = null;
  let parts = {};
  let pillKey = '';
  let barKey = '';
  let sheetKind = '';

  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c.nodeType ? c : document.createTextNode(String(c)));
    return el;
  }

  function mount() {
    if (host && host.isConnected) return;
    host = document.createElement('rh-review-helper');
    host.setAttribute('data-rh-ui', '1');
    host.style.cssText = 'all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;';
    root = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = CSS;
    parts = { pill: h('div'), bar: h('div'), sheet: h('div'), toast: h('div') };
    root.append(style, parts.bar, parts.pill, parts.sheet, parts.toast);
    // 우리 화면을 누른 것이 쇼핑몰 화면까지 전해지지 않게 (바깥을 누르면 닫히는 작성 창 등)
    for (const t of ['click', 'mousedown', 'mouseup', 'pointerdown', 'pointerup', 'touchstart', 'touchend', 'keydown', 'keyup', 'input', 'focusin']) {
      host.addEventListener(t, (e) => e.stopPropagation());
    }
    document.documentElement.appendChild(host);
    pillKey = '';
    barKey = '';
  }

  function setPill(key, build) {
    mount();
    if (key === pillKey) return;
    pillKey = key;
    parts.pill.replaceChildren(...(build ? [build()] : []));
  }

  function clearPill() { if (parts.pill) { parts.pill.replaceChildren(); pillKey = ''; } }

  function bar({ title, msg = '', actions = [], warn = false, ok = false, stars = null, closable = false }) {
    mount();
    // 별점 막대는 화면이 바뀔 때마다 다시 요청되므로 같은 내용이면 그대로 둔다 (확인 단계는 매번 새로 그린다)
    const key = stars ? JSON.stringify([title, msg]) : '';
    if (key && key === barKey) return;
    barKey = key;
    const head = h('div', { class: 'head' }, h('span', { class: 't' }, `★ 리뷰 도우미${title ? ' · ' + title : ''}`),
      h('button', { class: 'x small', 'data-act': 'diag', onclick: copyDiag }, '진단'),
      closable ? h('button', { class: 'x', 'aria-label': '닫기', onclick: () => { state.barHidden = true; clearBar(); } }, '×') : null);
    const kids = [head];
    if (msg) kids.push(h('div', { class: 'msg' }, msg));
    if (stars) {
      kids.push(h('div', { class: 'stars' }, [1, 2, 3, 4, 5].map((n) => h('button', { 'data-rate': n, onclick: () => stars(n) }, h('b', {}, '★'.repeat(n)), RATING_LABELS[n]))));
    }
    if (actions.length) kids.push(h('div', { class: 'acts' }, actions.map((a) => h('button', { class: a.primary ? 'primary' : '', onclick: a.onTap }, a.label))));
    parts.bar.replaceChildren(h('div', { class: `bar${warn ? ' warn' : ''}${ok ? ' ok' : ''}`, role: 'dialog' }, kids));
  }

  function clearBar() { if (parts.bar) { parts.bar.replaceChildren(); barKey = ''; } }

  function toast(msg, ms = 2600) {
    mount();
    const el = h('div', { class: 'toast', role: 'status' }, msg);
    parts.toast.replaceChildren(el);
    setTimeout(() => { if (el.isConnected) el.remove(); }, ms);
  }

  function openSheet(kids, { kind = '', onClose = null } = {}) {
    mount();
    const sheet = h('div', { class: 'sheet', role: 'dialog' }, kids);
    const wrap = h('div', { class: 'wrap', onclick: (e) => { if (e.target === wrap) (onClose || closeSheet)(); } }, sheet);
    parts.sheet.replaceChildren(wrap);
    sheetKind = kind;
    return sheet;
  }
  function closeSheet() { if (parts.sheet) parts.sheet.replaceChildren(); sheetKind = ''; }
  const sheetOpen = () => Boolean(parts.sheet && parts.sheet.firstChild);

  function thumb(t) {
    return t.image ? h('img', { src: t.image, alt: '', referrerpolicy: 'no-referrer' }) : h('div', { class: 'ph' }, (norm(t.name)[0] || '?'));
  }

  function pickRow(t, onChange, pageNo) {
    const lab = h('span', { class: 'lab' });
    const btns = [1, 2, 3, 4, 5].map((n) => h('button', { 'data-star': n, 'aria-label': `별점 ${n}점` }, '★'));
    const draw = () => {
      const v = state.picks.get(t.key) || 0;
      btns.forEach((b, i) => b.classList.toggle('on', i < v));
      lab.textContent = v ? RATING_LABELS[v] : '안 올림';
    };
    btns.forEach((b, i) => b.addEventListener('click', () => {
      const n = i + 1;
      state.picks.set(t.key, state.picks.get(t.key) === n ? 0 : n); // 같은 별을 또 누르면 빼기
      draw();
      onChange();
      savePicks();
    }));
    draw();
    const meta = [t.option, t.date, /한\s*달|재구매/.test(t.kind) ? t.kind : '', pageNo ? `${pageNo}페이지` : ''].filter(Boolean).join(' · ');
    return h('div', { class: 'row', 'data-key': t.key }, thumb(t), h('div', { class: 'info' }, h('div', { class: 'nm' }, t.name || '(상품 이름을 못 읽었어요)'), meta ? h('div', { class: 'meta' }, meta) : null, h('div', { class: 'pick' }, btns, lab)));
  }

  /** 상품이 여러 페이지에서 모였으면 상품마다 몇 번째 페이지인지 (한 페이지면 비어 있다) */
  function pageNumbers(items) {
    const order = [];
    for (const t of items) { const k = `${t.pageUrl}#${t.pageNo || 0}`; if (!order.includes(k)) order.push(k); }
    const out = new Map();
    if (order.length < 2) return out;
    for (const t of items) out.set(t.key, t.pageNo || order.indexOf(`${t.pageUrl}#${t.pageNo || 0}`) + 1);
    return out;
  }

  /** 모으는 중에 보여 줄 말: 지금 몇 페이지를 보는지 */
  function findingText(job) {
    if (job.phase === 'first') return '지금 몇 페이지인지 알 수 없어서, 1페이지로 가서 찾으려는 중이에요.';
    if (job.phase === 'back') {
      const home = job.firstTries || job.late ? '1페이지로' : '열어 둔 페이지로'; // 몇 페이지인지 몰라서 1페이지부터 찾았으면 1페이지로 돌아간다
      return job.endReason === 'stuck' ? `다음 페이지로 넘어가지 않아서 여기까지만 찾았어요. ${home} 돌아가는 중이에요.` : `다 찾았어요. ${home} 돌아가는 중이에요.`;
    }
    const w = job.wait;
    if (w) {
      const to = w.pageNo ? `${w.pageNo + 1}페이지로` : '다음 페이지로';
      return `${to} 넘기는 중이에요${w.tries > 1 ? ` (목록이 안 바뀌어서 다른 방법으로 다시 눌러 보는 중, ${w.tries}번째)` : ''}. 찾는 동안 별점을 골라도 돼요.`;
    }
    const where = job.curPage ? `${job.curPage}페이지를 보는 중` : job.pages > 1 ? `${job.pages}번째 페이지를 보는 중` : '[더보기]·다음 페이지까지 찾는 중';
    return `${where}이에요${job.grew ? ` (더 불러오기 ${job.grew}번)` : ''}. 찾는 동안 별점을 골라도 돼요.`;
  }

  /** 다 모은 뒤: 어디까지 찾아봤는지 ('1~8페이지를 다 찾아봤어요') */
  function coverageText(job) {
    if (!job || job.used || job.phase !== 'done' || job.closedEarly) return '';
    const whole = job.endReason === 'end';
    const sMin = job.seenMin || 1;
    const span = job.seenMax > 1 ? (sMin < job.seenMax ? `${sMin}~${job.seenMax}페이지` : `${job.seenMax}페이지`) : job.pages > 1 ? `${job.pages}개 페이지` : '';
    const loaded = job.grew ? `${job.grewScroll && job.grewScroll >= job.grew ? '끝까지 내려' : '[더보기]로'} ${job.grew}번 더 불러와` : '';
    if (job.endReason === 'stuck') {
      if (job.stuckArrow) return `${loaded ? `${loaded} ` : ''}찾아봤어요. 다음 페이지 단추를 눌러도 목록이 바뀌지 않았어요.`;
      return `${span || `${job.seenMax || 1}페이지`}까지만 찾아봤어요. 다음 페이지 번호를 눌러도 목록이 바뀌지 않았어요.`;
    }
    if (job.endReason === 'nomore') return `${span ? `${span}를 찾아봤어요. ` : ''}[더보기]를 눌러도 목록이 늘어나지 않아서 여기까지만 찾았어요.`;
    if (span) return whole ? `${span}를 다 찾아봤어요.` : `${span}까지 찾아봤어요${job.endReason === 'stop' ? '' : ' (더 오래된 주문은 안 봤어요)'}.`;
    if (loaded) return whole ? `${loaded} 끝까지 찾아봤어요.` : `${loaded} 찾아봤어요.`;
    return whole ? '이 화면을 끝까지 찾아봤어요.' : '';
  }

  const listSig = (job, n, finding) => `${n}|${finding}|${job ? [job.pages, job.curPage, job.grew, job.phase, job.endReason, job.wait ? job.wait.tries : 0].join(':') : ''}`;

  function listSheet() {
    const job = state.job;
    const items = job && !job.used ? job.items : scanList(true).targets.map((t) => ({ ...t, pk: t.key, pageUrl: here(), pageNo: 0 }));
    const finding = Boolean(job && !job.used && job.phase !== 'done');
    state.sheetSig = listSig(job, items.length, finding);
    const cover = finding ? '' : coverageText(job);
    const pages = pageNumbers(items);
    const go = h('button', { class: 'primary', 'data-act': 'go' });
    const update = () => {
      const n = items.filter((t) => state.picks.get(t.key) > 0).length;
      go.textContent = n ? `${n}개 올리기` : '별점을 골라 주세요';
      go.disabled = !n;
    };
    const rows = items.map((t) => pickRow(t, update, pages.get(t.key)));
    go.addEventListener('click', () => startQueue(items));
    const all5 = h('button', { 'data-act': 'all5', onclick: () => { for (const t of items) state.picks.set(t.key, 5); savePicks(); listSheet(); } }, '모두 ★5');
    update();
    const prev = parts.sheet && parts.sheet.querySelector('.sheet');
    const keepTop = sheetKind === 'list' && prev ? prev.scrollTop : 0;
    const sheet = openSheet([
      h('h2', { 'data-head': '1' }, finding ? `리뷰 쓸 상품 찾는 중… ${items.length}개` : `리뷰 쓸 상품 ${items.length}개`),
      finding
        ? h('div', { class: 'finding', 'data-finding': '1' }, findingText(job),
          h('button', { class: 'linkish', 'data-act': 'stop-find', onclick: stopCollect }, '그만 찾기'))
        : items.length
          ? h('div', { class: 'muted' }, `상품마다 별점을 고르고 [올리기]를 누르면, 별점에 맞는 글을 써서 하나씩 올려요. 안 올릴 상품은 별을 비워 두세요.${pages.size ? ` (${new Set(pages.values()).size}개 페이지에서 모았어요)` : ''}`)
          : h('div', { class: 'muted', 'data-none': '1' }, '리뷰 쓸 상품을 못 찾았어요. 이미 다 썼거나, 리뷰를 쓸 수 있는 기간이 지났을 수 있어요.'),
      cover ? h('div', { class: /^(stuck|nomore)$/.test(job.endReason) ? 'cover warn' : 'cover', 'data-coverage': '1' }, cover) : null,
      cover && /^(stuck|nomore)$/.test(job.endReason) ? h('div', { class: 'muted', 'data-stuck': '1' }, '아래 [진단 복사]를 눌러 붙여 보내 주시면, 이 결제내역에 맞게 고칠게요.') : null,
      ...rows,
      h('div', { class: 'foot' }, h('div', { class: 'acts' }, all5, go), h('div', { class: 'links' },
        h('button', { onclick: () => settingsSheet(listSheet) }, '설정'),
        h('button', { onclick: copyDiag }, '진단 복사'),
        h('button', { onclick: closeList }, '닫기'))),
    ], { kind: 'list', onClose: closeList });
    if (keepTop) sheet.scrollTop = keepTop;
  }

  /** 모으는 동안 목록 창을 새로 그린다 (늘었을 때만) */
  function refreshList() {
    const job = state.job;
    if (sheetKind !== 'list' || !job) return;
    const sig = listSig(job, job.used ? 0 : job.items.length, Boolean(!job.used && job.phase !== 'done'));
    if (sig !== state.sheetSig) listSheet();
  }

  function idleSheet() {
    // 결제내역·구매내역 같은 화면이면: 지금 버튼이 안 보여도 [더보기]·다른 페이지에서 찾아볼 수 있다
    const canFind = historyLike(scanList()) || /(주문|구매|결제)\s*(내역|목록)/.test(document.title);
    openSheet([
      h('h2', {}, '리뷰 도우미'),
      h('div', { class: 'muted' }, canFind
        ? '이 화면에는 리뷰쓰기 버튼이 안 보여요. [리뷰 쓸 상품 찾기]를 누르면 [더보기]를 누르고 다음 페이지로 넘기며 리뷰 쓸 상품을 찾아요.'
        : '이 화면에서는 리뷰쓰기 버튼을 못 찾았어요. 네이버페이 결제내역처럼 [리뷰쓰기] 버튼이 보이는 화면을 열면 아래에 별점 고르기 버튼이 나와요. 리뷰 작성 화면을 직접 열면 위에 별점 막대가 나와요.'),
      h('div', { class: 'foot' }, h('div', { class: 'acts' },
        canFind
          ? h('button', { class: 'primary', 'data-act': 'find-here', onclick: () => { closeSheet(); openList(); } }, '리뷰 쓸 상품 찾기')
          : h('button', { class: 'primary', onclick: () => { location.href = PAY_HISTORY; } }, '결제내역 열기'),
        h('button', { onclick: closeSheet }, '닫기')),
      h('div', { class: 'links' }, h('button', { onclick: () => settingsSheet(idleSheet) }, '설정'), h('button', { onclick: copyDiag }, '진단 복사'))),
    ]);
  }

  function settingsSheet(back) {
    const cd = h('select', { 'data-set': 'countdown' }, [[0, '바로'], [3, '3초'], [5, '5초'], [10, '10초']].map(([v, l]) => h('option', { value: v }, l)));
    cd.value = String(settings.countdown);
    cd.addEventListener('change', () => saveSettings({ countdown: Number(cd.value) }));
    const auto = h('input', { type: 'checkbox', 'data-set': 'autoSubmit' });
    auto.checked = !!settings.autoSubmit;
    auto.addEventListener('change', () => saveSettings({ autoSubmit: auto.checked }));
    const ans = h('input', { type: 'checkbox', 'data-set': 'autoAnswer' });
    ans.checked = !!settings.autoAnswer;
    ans.addEventListener('change', () => saveSettings({ autoAnswer: ans.checked }));
    openSheet([
      h('h2', {}, '설정'),
      h('label', { class: 'set' }, h('span', {}, '자동 등록', h('div', { class: 'muted' }, '끄면 별점과 글만 넣고, 등록은 직접 눌러요.')), auto),
      h('label', { class: 'set' }, h('span', {}, '추가 질문 자동 선택', h('div', { class: 'muted' }, '사이즈·맛 같은 질문에 별점에 맞춰 답해요. 4~5점은 가장 좋은 답, 3점 이하는 "보통"을 골라요. 끄면 직접 골라요.')), ans),
      h('label', { class: 'set' }, h('span', {}, '등록 전 기다리기', h('div', { class: 'muted' }, '이 시간 동안 [취소]할 수 있어요.')), cd),
      h('div', { class: 'muted', style: 'margin-top:10px' }, `리뷰 도우미 v${RH_VERSION} · 별점은 고른 대로만, 글은 별점에 맞는 무난한 문장으로 써요. 좋고 나쁨을 알 수 없는 질문(예: 구매 목적)은 직접 골라야 해요.`),
      h('div', { class: 'foot' }, h('div', { class: 'acts' }, h('button', { onclick: back || closeSheet }, '돌아가기'))),
    ], { kind: 'settings', onClose: back === listSheet ? closeList : null });
  }

  const STATUS = { todo: '기다리는 중', open: '여는 중', fill: '쓰는 중', sent: '등록 확인 중', done: '완료', fail: '못 올림', skip: '건너뜀' };
  function queueRows(q) {
    return q.items.map((it) => {
      // 올린 상품은 적립 포인트도 (화면에서 못 읽어 기본 금액으로 센 것은 '약')
      const p = it.status === 'done' ? itemPoints(it) : null;
      const pts = p && p.how !== 'none' ? ` · ${p.how === 'guess' ? '약 ' : ''}+${won(p.amount)}` : '';
      return h('div', { class: 'row' }, thumb(it), h('div', { class: 'info' },
        h('div', { class: 'nm' }, it.name || '(이름 없음)'),
        h('div', { class: 'meta' }, `별점 ${'★'.repeat(it.rating)} ${RATING_LABELS[it.rating] || ''}`),
        h('div', { class: `st ${it.status}` }, STATUS[it.status] || it.status, it.note ? ` · ${it.note}` : '', pts)));
    });
  }

  /** 요약 창 맨 위의 적립 포인트 합계 (텍스트 리뷰) */
  function pointsBox(q) {
    const done = q.items.filter((it) => it.status === 'done');
    if (!done.length) return null;
    const ps = pointsSummary(done);
    if (!ps.read && !ps.guessed) {
      return h('div', { class: 'points', 'data-points': '0' }, h('b', {}, '텍스트 리뷰 적립 포인트: 금액을 못 읽었어요'),
        h('div', { class: 'muted' }, '작성 화면에 적립 금액이 안 보였어요. 네이버페이 → 포인트 내역에서 확인해 주세요.'));
    }
    const notes = [`리뷰 ${ps.read + ps.guessed}개 합계`];
    if (ps.guessed) notes.push(`화면에 금액이 안 보인 ${ps.guessed}개는 네이버 기본 ${won(BASE_TEXT_POINTS)}으로 셌어요`);
    if (ps.unknown) notes.push(`리뷰쓰기 버튼에 적립 금액(+N원)이 없던 ${ps.unknown}개는 뺐어요`);
    return h('div', { class: 'points', 'data-points': String(ps.total) },
      h('b', {}, `텍스트 리뷰 적립 포인트: 총 ${ps.guessed ? '약 ' : ''}${won(ps.total)}`),
      h('div', { class: 'muted' }, `${notes.join(' · ')}. 실제 적립은 네이버페이 → 포인트 내역에서 볼 수 있어요.`));
  }

  function progress(q) {
    if (sheetOpen()) return;
    const done = q.items.filter((it) => ['done', 'fail', 'skip'].includes(it.status)).length;
    const cur = q.items[q.cur];
    if (q.needTap && cur && (cur.status === 'open' || cur.status === 'todo')) {
      setPill(`tap:${q.id}:${q.cur}`, () => h('button', { class: 'pill warn', 'data-act': 'open-next', onclick: () => {
        const qq = state.queue;
        const it = qq && qq.items[qq.cur];
        // 사용자가 누른 그 순간에 열어야 새 창이 막히지 않는다
        if (it && (it.status === 'open' || it.status === 'todo') && !openItem(qq, it)) UI.toast('목록에서 이 상품을 못 찾았어요. 화면을 내려 보거나 [더보기]를 눌러 주세요.');
        schedule(1500);
      } }, h('span', {}, `다음 상품 열기 (${done + 1}/${q.items.length})`, h('div', { class: 'sub' }, `${short(cur.name, 16)} · 눌러서 열기`))));
      return;
    }
    const sub = cur ? `${q.retrying ? '다시 시도 · ' : ''}${short(cur.name, 20)}` : '';
    setPill(`prog:${q.id}:${q.cur}:${cur ? cur.status : ''}:${done}:${q.retrying ? 1 : 0}`, () => h('button', { class: 'pill', 'data-act': 'progress', onclick: () => progressSheet(q.id) },
      h('span', {}, `올리는 중 ${Math.min(done + 1, q.items.length)}/${q.items.length}`, sub ? h('div', { class: 'sub' }, sub) : null)));
  }

  async function progressSheet() {
    const q = await queueNow();
    if (!q) return;
    const cur = q.items[q.cur];
    const stuck = q.active && cur && ['open', 'fill', 'sent'].includes(cur.status);
    // 작성 창을 그냥 닫았을 때처럼 지금 상품이 끝나지 않으면, 그 상품만 건너뛰고 다음으로 갈 수 있다
    const skipCur = async () => {
      closeSheet();
      const qq = await queueNow();
      const it = qq && qq.items[qq.cur];
      if (it && ['open', 'fill', 'sent'].includes(it.status)) { it.status = 'skip'; it.note = '건너뜀'; qq.needTap = false; await saveQueue(qq); }
      schedule(300);
    };
    openSheet([h('h2', {}, '리뷰 올리는 중'), ...queueRows(q),
      h('div', { class: 'foot' }, h('div', { class: 'acts' },
        h('button', { onclick: () => { closeSheet(); stopQueue(); } }, '그만하기'),
        stuck ? h('button', { 'data-act': 'skip-cur', onclick: skipCur }, '이 상품 건너뛰기') : null,
        h('button', { class: 'primary', onclick: closeSheet }, '계속')))]);
  }

  function summary(q) {
    clearPill();
    if (q.dismissed || (state.summaryFor === q.id && sheetOpen())) return;
    state.summaryFor = q.id;
    const ok = q.items.filter((it) => it.status === 'done').length;
    const failed = q.items.filter((it) => it.status === 'fail').length;
    const dismiss = async () => { closeSheet(); const qq = await queueNow(); if (qq && qq.id === q.id) { qq.dismissed = true; await saveQueue(qq); } schedule(300); };
    openSheet([
      h('h2', { 'data-summary': '1' }, `다 끝났어요: ${q.items.length}개 중 ${ok}개 올렸어요`),
      h('div', { class: 'muted' }, ok < q.items.length ? '못 올린 상품은 아래에 이유가 있어요. [다시 하기]를 누르거나, 리뷰쓰기를 직접 눌러 열면 위에 별점 막대가 나와요.' : '네이버에서 리뷰가 보이는지 한 번 확인해 보세요.'),
      pointsBox(q),
      ...queueRows(q),
      h('div', { class: 'foot' }, h('div', { class: 'acts' },
        failed ? h('button', { 'data-act': 'retry', onclick: () => restartFailed(q.id) }, `못 올린 ${failed}개 다시 하기`) : null,
        h('button', { class: 'primary', onclick: dismiss }, '닫기'))),
    ], { kind: 'summary', onClose: dismiss });
  }

  function showText(title, text) {
    const ta = h('textarea', { class: 'copy', readonly: true });
    ta.value = text;
    openSheet([h('h2', {}, title), ta, h('div', { class: 'foot' }, h('div', { class: 'acts' }, h('button', { onclick: closeSheet }, '닫기')))]);
    setTimeout(() => { try { ta.focus(); ta.select(); } catch (e) { /* 무시 */ } }, 50);
  }

  return {
    mount, bar, clearBar, toast, closeSheet, sheetOpen, progress, summary, showText, listSheet, refreshList,
    sheetKind: () => sheetKind,
    listPill(n) {
      if (sheetOpen()) return;
      setPill(`list:${n}`, () => h('button', { class: 'pill', 'data-act': 'list', onclick: openList }, h('span', {}, `★ 리뷰 쓸 상품 ${n}개`, h('div', { class: 'sub' }, '눌러서 별점 고르기'))));
    },
    /** 이 화면에는 리뷰쓰기 버튼이 없지만 결제내역 같은 목록일 때: 누르면 [더보기]·다음 페이지로 넘기며 찾는다 */
    findPill() {
      if (sheetOpen()) return;
      setPill('find', () => h('button', { class: 'pill', 'data-act': 'find', onclick: openList }, h('span', {}, '★ 리뷰 쓸 상품 찾기', h('div', { class: 'sub' }, '페이지를 넘기며 찾아요'))));
    },
    idlePill() {
      if (sheetOpen()) return;
      setPill('idle', () => h('button', { class: 'pill small', 'data-act': 'idle', 'aria-label': '리뷰 도우미', onclick: idleSheet }, '★'));
    },
    clearPill,
  };
})();

function clearBar() { UI.clearBar(); }

// ------------------------------------------------------------------ 한 바퀴
let tickTimer = null;
let tickDue = 0;
let ticking = false;
/** ms 뒤에 화면을 다시 본다. 이미 더 빨리 보기로 했으면 그대로 둔다 (화면이 쉬지 않고 바뀌는 사이트에서도 미뤄지기만 하지 않게). */
function schedule(ms = 400) {
  const due = now() + ms;
  if (tickTimer && tickDue <= due) return;
  clearTimeout(tickTimer);
  tickDue = due;
  tickTimer = setTimeout(() => { tickTimer = null; tick(); }, ms);
}

async function tick() {
  if (ticking) { schedule(500); return; }
  ticking = true;
  let again = 0;
  try {
    again = await step();
  } catch (e) {
    if (!(e && e.rhRetry)) console.warn('[리뷰 도우미]', e);
    again = 1500; // 문제가 생겨도 멈추지 않고 조금 뒤에 다시 본다
  } finally {
    ticking = false;
  }
  if (again) schedule(again);
}

/** 화면을 보고 할 일을 정한다. 다시 볼 때까지 기다릴 ms를 돌려준다 (0이면 화면이 바뀔 때까지 기다림). */
async function step() {
  if (state.busy || state.waiting || state.settling) return 1000;
  if (!document.body) return 500;
  if (document.querySelector('input[type="password"]')) { UI.clearPill(); return 0; } // 로그인 화면에서는 아무것도 안 한다
  const q = await loadQueue();
  if (!q || !q.active) { state.preStars = null; state.preTexts = null; }
  const cur = q && q.active ? q.items[q.cur] : null;
  const expecting = Boolean(cur && (cur.status === 'open' || cur.status === 'fill'));
  const form = detectForm(expecting);
  if (form) {
    if (cur && cur.status === 'sent' && now() - (cur.at || 0) < 15000) {
      // 등록을 누른 뒤 같은 작성 화면이 다시 떴다 (오류로 다시 그려짐 등)
      if (state.busy) return 1000;
      await updateTask(cur, { status: 'fill', at: now() });
      ask(cur, cur.rating, `${short(cur.name, 22)} · 별점 ${cur.rating}점`, '등록이 안 된 것 같아요. 화면을 확인하고 [등록]을 눌러 주세요.');
      return 0;
    }
    const task = await claimTask(q);
    if (task) {
      UI.clearPill();
      await runForm(task.rating, task, form);
      return 1200;
    }
    if (!(q && q.active)) {
      // 직접 연 작성 화면: 위에 별점 막대
      if (!state.barHidden && (form.info.stars || form.starsFirst || form.info.reviewish)) {
        UI.bar({
          title: '',
          msg: '별점을 누르면 별점에 맞는 글을 써서 올려요.',
          stars: (n) => { const f = detectForm(true) || form; runForm(n, null, f); },
          closable: true,
        });
      }
      return 0;
    }
    // 차례로 올리는 중인데 이 작성 화면이 맡을 상품이 없다
    const finished = !cur || ['done', 'fail', 'skip'].includes(cur.status);
    if (IS_TOP && window.opener && finished) {
      UI.bar({ title: '', msg: '이 상품은 끝났어요. 이 탭을 닫고 결제내역으로 돌아가 주세요.', ok: true });
      return 1500;
    }
    if (!(IS_TOP && finished && atList(q))) {
      if (IS_TOP) UI.progress(q);
      return 1500;
    }
    // 목록 위에 끝난 상품의 작성 창이 남아 있다: 아래로 내려가 다음 상품을 연다
  }
  if (!IS_TOP) return q && q.active ? 1500 : 0;
  const scan = scanList();
  if (q && q.active) {
    if (document.visibilityState === 'hidden') return 1500; // 보고 있는 탭만 움직인다
    await driveQueue(q, scan);
    return 1200;
  }
  // 리뷰 쓸 상품 모으기 ([★ 리뷰 쓸 상품]을 누른 뒤)
  const job = await loadJob();
  const jobLive = Boolean(job && !job.used && now() - (job.at || 0) < JOB_FRESH && jobHere(job));
  if (jobLive && (job.phase !== 'done' || job.sheet)) {
    restorePicks(job);
    if (job.phase !== 'done') {
      if (document.visibilityState === 'hidden') return 1500;
      const ms = await driveCollect(job, scan);
      if (job.sheet) { if (!UI.sheetOpen()) UI.listSheet(); else UI.refreshList(); }
      if (ms) return ms;
    }
    if (job.sheet && !UI.sheetOpen()) UI.listSheet(); // 다른 페이지를 돌고 처음 페이지로 돌아온 뒤
    else UI.refreshList();
    UI.clearPill();
    return 0;
  }
  if (q && !q.active && !q.dismissed && q.finishedAt && now() - q.finishedAt < 10 * 60e3 && atList(q)) {
    UI.summary(q);
    return 0;
  }
  UI.clearBar();
  // 모아 둔 목록이 있으면 그 개수 (다른 페이지의 상품까지)
  const jobN = jobLive && job.phase === 'done' && !job.closedEarly ? job.items.length : 0;
  if (scan.targets.length || jobN) UI.listPill(Math.max(jobN, scan.targets.length));
  else if (historyLike(scan)) UI.findPill(); // 이 화면에는 버튼이 없지만 [더보기]·다른 페이지에 있을 수 있다
  else if (looksLikeShop()) UI.idlePill();
  else UI.clearPill();
  return 0;
}

function start() {
  if (window.__rhUserscript || SKIP_HOST.test(location.hostname)) return;
  window.__rhUserscript = RH_VERSION;
  loadSettings().finally(() => {
    const obs = new MutationObserver((list) => {
      // 우리 화면이 바뀐 것은 무시한다
      if (list.every((m) => m.target && m.target.nodeType === 1 && (m.target.closest && m.target.closest('[data-rh-ui]')))) return;
      if (!ticking) schedule(600);
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    window.addEventListener('pageshow', () => schedule(200));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(200); });
    schedule(300);
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
else start();
})();
