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
export function optionTone(label, question = '') {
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
export function chooseAnswer(labels, rating, question = '') {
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
