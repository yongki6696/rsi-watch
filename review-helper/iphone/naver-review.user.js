// ==UserScript==
// @name         네이버 리뷰 도우미
// @namespace    https://github.com/yongki6696/rsi-watch
// @version      1.2.0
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
 * @param {{rating:number, tags?:string[], memo?:string, seed?:number}} input
 * @returns {{text:string, summary:string}}
 */
function buildDraft({ rating, tags = [], memo = '', seed = 1 }) {
  const r = Math.min(5, Math.max(1, Math.round(Number(rating) || 0)));
  const rand = seededRandom(seed);
  const pick = (arr) => arr[Math.floor(rand() * arr.length) % arr.length];

  const chosen = [...new Set(tags)].map((id) => TAG_BY_ID.get(id)).filter(Boolean);
  const good = chosen.filter((t) => t.group === 'good' && !t.closing);
  const bad = chosen.filter((t) => t.group === 'bad' && !t.closing);
  const closingTags = chosen.filter((t) => t.closing);

  const goodLines = good.map((t) => pick(t.lines));
  const badLines = bad.map((t) => pick(t.lines));
  const parts = [pick(OPENERS[r])];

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
  else parts.push(pick(CLOSERS[r]));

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
//   analyzeForm()   리뷰 작성 화면에서 별점·글칸·한줄요약·사진칸·질문·등록 버튼 찾고 data-rh-* 표시
//   starsOnly()     글칸 없이 별점부터 고르는 작성 화면: 별점만 찾아 표시
//   readStars()     지금 선택된 별점 읽기 (모르면 known:false)
//   pageOutcome()   등록 뒤 성공/실패 신호 읽기
//   outline()       원인 찾기용: '리뷰'·별점·글칸 근처 요소를 짧게 요약
function installAgent() {
  const VERSION = 12;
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
  const WRITE_RE = /(리뷰|후기|상품평|구매평)\s*(쓰기|작성|남기기|등록)/;
  const WRITE_EXCLUDE_RE = /(보기|수정|삭제|완료|기간|만료|마감|불가|내역|관리|작성한|작성된|확인하기|목록|안내)/;
  const MORE_RE = /^(주문\s*)?(더\s*보기|더\s*불러오기|이전\s*주문\s*더\s*보기|주문\s*내역\s*더\s*보기)$/;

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

  const NOISE_LINE = /^(배송\s*완료|구매\s*확정|구매확정\s*완료|배송\s*중|배송\s*준비|상품\s*준비|결제\s*완료|주문\s*완료|주문\s*취소|취소|반품|교환|환불|도착|로켓|판매자|스토어|문의|장바구니|재구매|다시\s*구매|배송\s*조회|상세\s*보기|주문\s*상세|쿠폰|적립|포인트|최대\s*\d|더\s*보기|접기|선물|톡톡|고객센터|영수증|배송지|수령|일반\s*배송|무료\s*배송|오늘\s*출발|도착\s*보장|함께\s*구매|리뷰)/;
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
    const km = btnText.match(/(한\s*달\s*(사용\s*)?|재구매\s*|포토\s*|동영상\s*)?(리뷰|후기|상품평|구매평)\s*(쓰기|작성(\s*하기)?|남기기|등록(\s*하기)?)/);
    return { name: best, option, date: dm ? norm(dm[0]) : '', orderNo, image, href, kind: km ? norm(km[0]) : btnText.slice(0, 20) };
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

  function findMore() {
    for (const el of document.querySelectorAll('a,button,[role="button"]')) {
      const t = textOf(el);
      if (t.length <= 20 && MORE_RE.test(t) && isVisible(el)) return el;
    }
    return null;
  }

  function markMore() {
    clearMarks(['data-rh-more']);
    const el = findMore();
    if (!el) return false;
    el.setAttribute('data-rh-more', '1');
    return true;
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
  function questionTextFor(container, firstOpt) {
    let best = '';
    let bestScore = -1;
    for (const el of container.querySelectorAll('legend,h1,h2,h3,h4,h5,h6,dt,strong,b,p,label,span,div,em')) {
      if (el.contains(firstOpt) || el.querySelector('input,button,textarea,select')) continue;
      if (docOrder(el, firstOpt) > 0) continue;
      const t = textOf(el);
      if (t.length < 2 || t.length > 80 || /^[\s*()]*(필수|선택)?[\s*()]*$/.test(t)) continue;
      let s = 1;
      if (/\?$/.test(t)) s += 2;
      if (/(어떠|어떤|어때|만족|정도|느낌|평가)/.test(t)) s += 1;
      if (t.length >= 4) s += 1;
      if (s >= bestScore) { bestScore = s; best = t; }
    }
    if (best) return best.replace(/\s*\(?필수\)?\s*$/, '').replace(/\s*\*\s*$/, '');
    let prev = container.previousElementSibling;
    for (let i = 0; prev && i < 2; i++, prev = prev.previousElementSibling) {
      const t = textOf(prev);
      if (t.length >= 2 && t.length <= 80) return t;
    }
    return norm(container.getAttribute('aria-label') || '');
  }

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
        return { el, label: labelText(r) || norm(r.value) };
      });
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
      out.push({
        text: norm(g.getAttribute('aria-label')) || labelled || questionTextFor(g.parentElement || g, radios[0]) || '선택 항목',
        required: g.getAttribute('aria-required') === 'true',
        options: radios.map((r) => ({ el: r, label: textOf(r) || norm(r.getAttribute('aria-label')) })),
        selected: radios.findIndex((r) => r.getAttribute('aria-checked') === 'true'),
      });
    }

    const QUESTION_LIKE = /(\?|어떠|어떤|어때|만족|느낌|정도|맞나요|괜찮|평가)/;
    for (const p of root.querySelectorAll('ul,ol,div,fieldset,span')) {
      if (textEl && p.contains(textEl)) continue;
      const kids = [...p.children].filter(isVisible);
      if (kids.length < 2 || kids.length > 7) continue;
      const btns = kids.map((k) => (k.matches('button,[role="button"],label,a') ? k : k.querySelector('button,[role="button"],label,a'))).filter(Boolean);
      if (btns.length !== kids.length) continue;
      if (btns.some((b) => isUsed(b) || inStars(b) || starEls.includes(b))) continue;
      const labels = btns.map(textOf);
      if (labels.some((l) => !l || l.length > 15)) continue;
      if (labels.some((l) => SUBMIT_PRIMARY.test(l) || SUBMIT_SECONDARY.test(l) || CANCEL_RE.test(l) || /사진|첨부|파일|이미지|동영상/.test(l))) continue;
      const q = questionTextFor(p.parentElement || p, btns[0]);
      if (!q || !QUESTION_LIKE.test(q)) continue;
      btns.forEach((b) => used.add(b));
      out.push({ text: q, required: /필수|\*/.test(q), options: btns.map((b, j) => ({ el: b, label: labels[j] })), selected: btns.findIndex((b) => activeState(b) === true) });
    }

    clearMarks(['data-rh-opt']);
    return out.slice(0, 8).map((q, i) => {
      const options = q.options.map((o, j) => {
        const id = 'q' + i + 'o' + j;
        o.el.setAttribute('data-rh-opt', id);
        return { id, label: o.label.slice(0, 40) };
      });
      return { id: 'q' + i, text: q.text.slice(0, 80), required: q.required, options, selected: q.selected >= 0 ? options[q.selected].id : null };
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
    hasForm,
    analyzeForm,
    starsOnly,
    outline,
    starSigs,
    readStars,
    outcomeSnapshot,
    pageOutcome,
    _last: [],
  };
  return VERSION;
}

// ---------------------------------------------------------------- iphone/main.js
/* global GM, norm, buildDraft, RATING_LABELS, installAgent */
// 아이폰 사파리(Userscripts 앱)에서 네이버 화면 위에 도는 리뷰 도우미.
// build.mjs가 이 파일을 lib/pure.js·lib/draft.js·lib/agent.js와 하나로 묶어 naver-review.user.js를 만든다.
// (그래서 여기서는 norm, buildDraft, RATING_LABELS, installAgent를 그냥 쓴다)
//
// 하는 일
//  - 리뷰쓰기 버튼이 있는 화면(네이버페이 결제내역 등): 아래에 [★ 리뷰 쓸 상품 N개]를 띄운다.
//    누르면 상품마다 별점을 고르고 [N개 올리기] → 상품마다 리뷰쓰기를 열고, 고른 별점을 누르고,
//    별점에 맞는 글을 넣고, 잠깐 기다렸다가 등록하고, 목록으로 돌아와 다음 상품을 한다.
//    작성 화면이 같은 탭이든, 새 창이든, 화면 위 창(안쪽 창 포함)이든 따라간다.
//    여러 화면을 오가므로 진행 상황은 GM 저장소(+같은 탭이면 sessionStorage)에 둔다.
//  - 리뷰 작성 화면을 직접 열었을 때: 위에 별점 막대를 띄운다. 별점을 누르면 글을 넣고 등록한다.
// 원칙
//  - 별점은 사용자가 고른 것만 쓴다. 글은 별점에 맞는 무난한 문장만 쓰고, 써 보지 않은 경험은 지어내지 않는다.
//  - 사이트가 묻는 필수 질문(사이즈·맛 등)은 대신 답하지 않는다.
//  - 별점이 제대로 눌렸는지 확인할 수 없으면 등록하지 않고 사용자에게 확인을 맡긴다.

const RH_VERSION = "1.2.0";
const IS_TOP = window.top === window;
const KEYS = { queue: 'rh.queue', history: 'rh.history', settings: 'rh.settings' };
const OPEN_WAIT = 12000; // 리뷰쓰기를 누른 뒤 작성 화면을 기다리는 시간 (넘으면 직접 눌러 달라고 한다: 새 창이 막혔을 때)
const OPEN_GIVEUP = 30000; // 목록이 아닌 화면에서 끝내 작성 화면이 안 뜨면 그 상품은 건너뛴다
const FILL_GIVEUP = 180000; // 작성 화면에서 이만큼 끝나지 않으면 그 상품은 실패로 친다
const SENT_WAIT = 20000; // 등록 버튼을 누른 뒤 결과를 기다리는 시간
const PAY_HISTORY = 'https://pay.naver.com/history';
const PAD_LINES = ['잘 받았습니다.', '감사합니다.', '참고가 되면 좋겠어요.'];
const DEFAULTS = { countdown: 3, autoSubmit: true };
const SHOP_HOST = /(^|\.)(pay|shopping|smartstore|brand|order|shopsquare)\.naver\.com$|(^|\.)(m\.)?(pay|shopping)\.naver\.com$/i;
// 쇼핑과 상관없는 네이버 화면(첫 화면·검색·뉴스·블로그·카페·지도 등)에서는 아무것도 하지 않는다 (느려지지 않게).
const SKIP_HOST = /^(www\.|m\.)?naver\.com$|^(m\.)?(search|news|n\.news|blog|cafe|comic|map|mail|calendar|papago|dict|sports|entertain|kin|tv|chzzk|weather|finance|stock|land|memo|contact|post|vibe|series|nid)\.naver\.com$/i;
const PAGE_LOADED_AT = Date.now();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();
const stripHash = (u) => String(u || '').split('#')[0];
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

/** 진행 목록: GM 저장소와 이 탭의 sessionStorage 중 더 새것. (같은 탭에서 바로 화면이 넘어가면 GM 저장이 늦을 수 있어서 둘 다 둔다) */
async function loadQueue() {
  const a = await gmGet(KEYS.queue);
  const b = ssGet(KEYS.queue);
  let q = a;
  if (b && (!a || (b.id === a.id ? (b.rev || 0) > (a.rev || 0) : (b.createdAt || 0) > (a.createdAt || 0)))) q = b;
  state.queue = q && Array.isArray(q.items) ? q : null;
  return state.queue;
}
/** 화면을 누른 뒤처럼 기다릴 수 없을 때: 저장소가 늦으면 이 창이 아는 진행 목록을 쓴다. */
async function queueNow() {
  try { return await loadQueue(); } catch (e) { return state.queue; }
}
function saveQueue(q) {
  q.rev = (q.rev || 0) + 1;
  state.queue = q;
  ssSet(KEYS.queue, q);
  return gmSet(KEYS.queue, q);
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
  busy: false, // 작성 화면에서 채우기·등록하는 중
  picks: new Map(), // 목록 창에서 고른 별점 (상품 key → 1~5)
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

function makeText(rating, minChars) {
  const d = buildDraft({ rating, seed: (now() ^ Math.floor(Math.random() * 1e9)) >>> 0 });
  let text = d.text;
  for (let i = 0; minChars && text.length < minChars && i < 6; i++) text += ' ' + PAD_LINES[i % PAD_LINES.length];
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
  const pageText = () => document.title + ' ' + String(document.body ? document.body.innerText : '').slice(0, 3000);
  if (expecting || (!scanList().targets.length && /만족하셨나요|별점을\s*(선택|눌러|매겨)|평가해\s*주세요|어떠셨나요/.test(pageText()))) {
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
    const { text, summary } = makeText(rating, info.minChars);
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
    const req = (info.questions || []).filter((q) => q.required && !q.selected);
    if (req.length) {
      scrollToQuestion(req[0]);
      return ask(task, rating, title, `"${req[0].text}"는 직접 골라 주세요. 고른 뒤 [등록]을 누르면 올려요.`, { needAnswers: true });
    }
    if (!info.submit) {
      return ask(task, rating, title, '등록 버튼을 찾지 못했어요. 화면의 등록 버튼을 직접 눌러 주세요.', { submit: false });
    }
    if (star === 'unsure') {
      return ask(task, rating, title, `별이 ${rating}개 채워졌는지 확인하고 [등록]을 눌러 주세요. (다르면 화면의 별을 직접 눌러 고쳐 주세요)`);
    }
    if (info.submitDisabled) {
      return ask(task, rating, title, '등록 버튼이 아직 눌리지 않아요. 빠진 칸이 있는지 확인하고 [등록]을 눌러 주세요.');
    }
    if (!settings.autoSubmit) {
      return ask(task, rating, title, '다 채웠어요. 확인하고 [등록]을 눌러 주세요. (설정에서 "자동 등록"을 켜면 바로 올려요)');
    }
    const go = await countdown(title, settings.countdown);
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
function countdown(title, secs) {
  if (!secs || secs <= 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    let left = secs;
    let timer = null;
    const done = (v) => { clearInterval(timer); resolve(v); };
    const draw = () => UI.bar({
      title,
      msg: `별점과 글을 넣었어요. ${left}초 뒤에 등록해요.`,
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
  if (canSubmit) {
    actions.push({
      label: '등록',
      primary: true,
      onTap: async () => {
        const info = reanalyze(null);
        if (needAnswers && info) {
          const req = (info.questions || []).filter((q) => q.required && !q.selected);
          if (req.length) { scrollToQuestion(req[0]); UI.toast(`"${req[0].text}"를 먼저 골라 주세요.`); return; }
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
        await finishTask(task, 'done', { rating, unsure: !sure, note: sure ? '' : '직접 마무리' });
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
    if (IS_TOP && !window.opener && state.queue && stripHash(location.href) === stripHash(state.queue.listUrl)) closeFormWindow();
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
    const baseline = a.outcomeSnapshot();
    if (task) await updateTask(task, { status: 'sent', at: now() });
    UI.bar({ title, msg: '등록하는 중… (네이버가 등록할지 물으면 [확인]을 눌러 주세요)' });
    const btn = document.querySelector('[data-rh="submit"]');
    if (!btn) { ask(task, rating, title, '등록 버튼을 찾지 못했어요. 화면의 등록 버튼을 직접 눌러 주세요.', { submit: false }); return; }
    press(btn, 0);
    const end = now() + SENT_WAIT;
    let goneAt = 0;
    while (now() < end) {
      await sleep(400);
      let o = null;
      try { o = a.pageOutcome(baseline); } catch (e) { o = null; }
      if (!o) continue;
      const closed = !formStillThere(o);
      if (o.newSuccess.length || (closed && goneAt && now() - goneAt > 1500)) {
        const sure = o.newSuccess.length > 0;
        await finishTask(task, 'done', { rating, unsure: !sure, note: sure ? '' : '등록된 것 같아요' });
        UI.bar({ title, msg: '등록됐어요 ✓', ok: true });
        afterSuccess(task);
        return;
      }
      if (closed) { if (!goneAt) goneAt = now(); } else goneAt = 0;
      if (o.newErrors.length) {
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
    if (q && stripHash(location.href) !== stripHash(q.listUrl)) goList(q);
    else schedule(300);
  }, 1100);
}

function goList(q) {
  if (!q || !q.listUrl || now() - state.lastNav < 4000) return;
  if (window.opener) return; // 새 창은 목록으로 가지 않고 닫는다
  state.lastNav = now();
  location.href = q.listUrl;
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

async function finishTask(task, status, { rating, note = '', unsure = false } = {}) {
  if (status === 'done') await addHistory({ name: task ? task.name : short(document.title, 40), rating: task ? task.rating : rating, unsure });
  if (task) await updateTask(task, { status, note, unsure, at: now() });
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
  hit.status = 'fill';
  hit.at = now();
  hit.where = window.opener ? 'popup' : !IS_TOP ? 'frame' : stripHash(location.href) === stripHash(q.listUrl) ? 'modal' : 'page';
  if (hit.where === 'popup') q.popup = true;
  ssSet('claimed', hit.key);
  await saveQueue(q);
  return hit;
}

function onListPage(q, scan) {
  return stripHash(location.href) === stripHash(q.listUrl) || scan.targets.length > 0;
}

/** 목록에서 상품의 리뷰쓰기 버튼을 누른다. 사용자가 누른 순간(첫 상품)에 부르면 새 창도 막히지 않는다. */
function openItem(q, it) {
  const a = agent();
  if (!a.markTarget(it.key, it.name, it.kind)) return false;
  const el = document.querySelector('[data-rh-click="1"]');
  if (!el) return false;
  rememberBefore();
  it.status = 'open';
  it.at = now();
  q.cur = q.items.indexOf(it);
  q.needTap = false;
  saveQueue(q); // 기다리지 않는다: 지금 눌러야 새 창이 막히지 않는다 (같은 탭이면 sessionStorage에 먼저 들어가 있다)
  press(el, 0);
  return true;
}

async function driveQueue(q, scan) {
  const cur = q.items[q.cur];
  const t = now();
  if (cur && cur.status === 'open') {
    if (t - (cur.at || 0) < OPEN_WAIT) return UI.progress(q);
    if (!onListPage(q, scan)) {
      if (t - (cur.at || 0) > OPEN_GIVEUP) {
        cur.status = 'fail';
        cur.note = '작성 화면을 찾지 못했어요';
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
    const here = cur.where === 'page' || cur.where === 'modal';
    if (t - (cur.at || 0) > FILL_GIVEUP || (here && onListPage(q, scan) && t - (cur.at || 0) > 5000)) {
      cur.status = 'fail';
      cur.note = here ? '작성 화면이 닫혔어요' : '작성 화면에서 끝나지 않았어요';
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
    if (!onListPage(q, scan)) { try { sure = agent().outcomeSnapshot().success.length > 0; } catch (e) { sure = false; } }
    if (!sure && t - (cur.at || 0) < 2500) return UI.progress(q);
    cur.status = 'done';
    cur.unsure = !sure;
    cur.note = sure ? '' : '등록된 것 같아요';
    await saveQueue(q);
    await addHistory({ name: cur.name, rating: cur.rating, unsure: !sure });
  }
  if (!onListPage(q, scan)) {
    goList(q);
    return UI.progress(q);
  }
  // 확실하지 않게 '완료'로 친 상품: 새로 불러온 목록에 리뷰쓰기 버튼이 그대로 있으면 실패로 바꾼다.
  // (작성 화면이 새 창이나 목록 위 창이었으면 목록이 예전 그대로일 수 있어서, 한 번 새로 불러온 뒤에 본다)
  const unsure = q.items.filter((it) => it.status === 'done' && it.unsure && !it.checked);
  if (unsure.length) {
    const stale = unsure.some((it) => (it.at || 0) > PAGE_LOADED_AT && !it.reloaded);
    if (stale && stripHash(location.href) === stripHash(q.listUrl)) {
      for (const it of unsure) it.reloaded = true;
      await saveQueue(q);
      location.reload();
      return UI.progress(q);
    }
    for (const it of unsure) {
      it.checked = true;
      if (scan.targets.some((x) => x.key === it.key)) { it.status = 'fail'; it.note = '등록이 안 된 것 같아요 (목록에 리뷰쓰기 버튼이 그대로 있어요)'; }
    }
    await saveQueue(q);
  }
  const next = q.items.find((it) => it.status === 'todo');
  if (!next) {
    for (const it of q.items) if (!['done', 'fail', 'skip'].includes(it.status)) { it.status = 'fail'; it.note = it.note || '끝까지 확인하지 못했어요'; }
    q.active = false;
    q.finishedAt = now();
    await saveQueue(q);
    return UI.summary(q);
  }
  const onPage = scan.targets.some((x) => x.key === next.key) || (next.name && scan.targets.some((x) => x.name === next.name));
  if (!onPage) {
    // [더보기] 뒤에 있을 수 있다: 몇 번 눌러 보고, 그래도 없으면 못 올린 것으로 친다.
    if ((next.moreTries || 0) < 3 && agent().markMore()) {
      next.moreTries = (next.moreTries || 0) + 1;
      await saveQueue(q);
      press(document.querySelector('[data-rh-more="1"]'), 0);
      return UI.progress(q);
    }
    next.status = 'fail';
    next.note = '목록에서 이 상품이 안 보여요 (이미 썼거나 기간이 지났을 수 있어요)';
    await saveQueue(q);
    schedule(300);
    return UI.progress(q);
  }
  if (q.popup) {
    // 작성 화면이 새 창으로 뜨는 목록: 화면을 누른 순간이 아니면 새 창이 막히므로 [다음 상품 열기]를 바로 보여 준다.
    const idx = q.items.indexOf(next);
    if (q.cur !== idx || !q.needTap) { q.cur = idx; q.needTap = true; await saveQueue(q); }
    return UI.progress(q);
  }
  if (!openItem(q, next)) {
    next.status = 'fail';
    next.note = '목록에서 이 상품이 안 보여요 (이미 썼거나 기간이 지났을 수 있어요)';
    await saveQueue(q);
    schedule(300);
  }
  return UI.progress(q);
}

/** [N개 올리기]: 사용자가 누른 그 순간에 첫 상품을 연다. */
function startQueue(targets) {
  const items = targets
    .filter((t) => state.picks.get(t.key) > 0)
    .map((t) => ({ key: t.key, name: t.name || '', kind: t.kind || '', image: t.image || '', rating: state.picks.get(t.key), status: 'todo', note: '', at: 0 }));
  if (!items.length) { UI.toast('별점을 먼저 골라 주세요.'); return; }
  const q = { id: now(), createdAt: now(), active: true, listUrl: stripHash(location.href), items, cur: 0, rev: 0 };
  state.picks.clear();
  UI.closeSheet();
  if (!openItem(q, items[0])) {
    items[0].status = 'fail';
    items[0].note = '목록에서 이 상품이 안 보여요';
    saveQueue(q).then(() => schedule(200));
  }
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

// ------------------------------------------------------------------ 진단
function diagText() {
  const a = agent();
  const lines = [`[리뷰 도우미 진단 v${RH_VERSION}]`];
  const where = (location.host + location.pathname).replace(/\d{4,}/g, '#').slice(0, 60);
  lines.push(`화면: ${where} "${short(document.title, 20)}" (${IS_TOP ? '맨 위 창' : '안쪽 창'})`);
  const m = navigator.userAgent.match(/OS (\d+[_\d]*)/);
  lines.push(`기기: ${/iPhone|iPad/.test(navigator.userAgent) ? 'iOS' : '기타'} ${m ? m[1].replace(/_/g, '.') : ''} · 저장소 ${hasGM() ? 'GM' : 'localStorage'}`);
  let scan;
  try { scan = a.scanTargets(); } catch (e) { scan = null; }
  if (scan) {
    lines.push(`리뷰쓰기 버튼: ${scan.targets.length}개${scan.targets.length ? ' — ' + scan.targets.slice(0, 3).map((t) => `${short(t.name, 12)}[${t.kind}]`).join(', ') : ''}`);
    const WHY = { ok: '찾음', noclick: '버튼 아님', hidden: '안 보임', exclude: '다른 버튼', long: '긴 글', other: '다른 글' };
    const d = scan.diag || { total: 0, samples: [] };
    lines.push(`'리뷰' 글자 ${d.total}곳${d.samples.length ? ': ' + d.samples.map((s) => `${s.t}[${WHY[s.why] || s.why}]`).join(', ') : ''}`);
  }
  let f = null;
  try { f = document.querySelector('textarea,[contenteditable="true"]') ? a.analyzeForm() : null; } catch (e) { f = null; }
  if (f && f.ok) {
    const qs = (f.questions || []).map((q) => `${short(q.text, 12)}${q.required ? '(필수)' : ''}`).join(', ');
    lines.push(`작성 화면: 글칸 ${f.textKind} ${f.textSize.join('x')}, 별점 ${f.stars ? `${f.stars.strategy}` : '못 찾음'}, 질문 ${f.questions.length}개${qs ? ` (${qs})` : ''}, 등록 "${f.submit}"${f.submitDisabled ? '(눌리지 않음)' : ''}, 최소 ${f.minChars}자, 리뷰화면 ${f.reviewish ? '예' : '아니오'}`);
  } else {
    let s = null;
    try { s = a.starsOnly(); } catch (e) { s = null; }
    lines.push(`작성 화면: 없음${s && s.ok ? ` (별점만 있음: ${s.strategy})` : ''}`);
  }
  const q = state.queue;
  if (q) {
    const cnt = (st) => q.items.filter((it) => it.status === st).length;
    lines.push(`진행: ${q.active ? '하는 중' : '끝남'} · ${q.items.length}개 중 완료 ${cnt('done')}, 실패 ${cnt('fail')}, 남음 ${cnt('todo')} · 지금 ${q.cur + 1}번째 ${q.items[q.cur] ? q.items[q.cur].status : ''}`);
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

  function openSheet(kids) {
    mount();
    const sheet = h('div', { class: 'sheet', role: 'dialog' }, kids);
    const wrap = h('div', { class: 'wrap', onclick: (e) => { if (e.target === wrap) closeSheet(); } }, sheet);
    parts.sheet.replaceChildren(wrap);
    return sheet;
  }
  function closeSheet() { if (parts.sheet) parts.sheet.replaceChildren(); }
  const sheetOpen = () => Boolean(parts.sheet && parts.sheet.firstChild);

  function thumb(t) {
    return t.image ? h('img', { src: t.image, alt: '', referrerpolicy: 'no-referrer' }) : h('div', { class: 'ph' }, (norm(t.name)[0] || '?'));
  }

  function pickRow(t, onChange) {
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
    }));
    draw();
    const meta = [t.option, t.date, /한\s*달|재구매/.test(t.kind) ? t.kind : ''].filter(Boolean).join(' · ');
    return h('div', { class: 'row', 'data-key': t.key }, thumb(t), h('div', { class: 'info' }, h('div', { class: 'nm' }, t.name || '(상품 이름을 못 읽었어요)'), meta ? h('div', { class: 'meta' }, meta) : null, h('div', { class: 'pick' }, btns, lab)));
  }

  function listSheet() {
    const scan = scanList(true);
    const targets = scan.targets;
    const go = h('button', { class: 'primary', 'data-act': 'go' });
    const update = () => {
      const n = targets.filter((t) => state.picks.get(t.key) > 0).length;
      go.textContent = n ? `${n}개 올리기` : '별점을 골라 주세요';
      go.disabled = !n;
    };
    const rows = targets.map((t) => pickRow(t, update));
    go.addEventListener('click', () => startQueue(targets));
    const all5 = h('button', { 'data-act': 'all5', onclick: () => { for (const t of targets) state.picks.set(t.key, 5); listSheet(); } }, '모두 ★5');
    update();
    openSheet([
      h('h2', {}, `리뷰 쓸 상품 ${targets.length}개`),
      h('div', { class: 'muted' }, '상품마다 별점을 고르고 [올리기]를 누르면, 별점에 맞는 글을 써서 하나씩 올려요. 안 올릴 상품은 별을 비워 두세요.'),
      ...rows,
      scan.hasMore ? h('div', { class: 'links' }, h('button', { onclick: async () => { agent().markMore(); const el = document.querySelector('[data-rh-more="1"]'); if (el) press(el, 0); await sleep(1500); listSheet(); } }, '더 불러오기')) : null,
      h('div', { class: 'foot' }, h('div', { class: 'acts' }, all5, go), h('div', { class: 'links' },
        h('button', { onclick: () => settingsSheet(listSheet) }, '설정'),
        h('button', { onclick: copyDiag }, '진단 복사'),
        h('button', { onclick: closeSheet }, '닫기'))),
    ]);
  }

  function idleSheet() {
    openSheet([
      h('h2', {}, '리뷰 도우미'),
      h('div', { class: 'muted' }, '이 화면에서는 리뷰쓰기 버튼을 못 찾았어요. 네이버페이 결제내역처럼 [리뷰쓰기] 버튼이 보이는 화면을 열면 아래에 별점 고르기 버튼이 나와요. 리뷰 작성 화면을 직접 열면 위에 별점 막대가 나와요.'),
      h('div', { class: 'foot' }, h('div', { class: 'acts' },
        h('button', { class: 'primary', onclick: () => { location.href = PAY_HISTORY; } }, '결제내역 열기'),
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
    openSheet([
      h('h2', {}, '설정'),
      h('label', { class: 'set' }, h('span', {}, '자동 등록', h('div', { class: 'muted' }, '끄면 별점과 글만 넣고, 등록은 직접 눌러요.')), auto),
      h('label', { class: 'set' }, h('span', {}, '등록 전 기다리기', h('div', { class: 'muted' }, '이 시간 동안 [취소]할 수 있어요.')), cd),
      h('div', { class: 'muted', style: 'margin-top:10px' }, `리뷰 도우미 v${RH_VERSION} · 별점은 고른 대로만, 글은 별점에 맞는 무난한 문장으로 써요. 사이트가 묻는 필수 질문은 직접 골라야 해요.`),
      h('div', { class: 'foot' }, h('div', { class: 'acts' }, h('button', { onclick: back || closeSheet }, '돌아가기'))),
    ]);
  }

  const STATUS = { todo: '기다리는 중', open: '여는 중', fill: '쓰는 중', sent: '등록 확인 중', done: '완료', fail: '못 올림', skip: '건너뜀' };
  function queueRows(q) {
    return q.items.map((it) => h('div', { class: 'row' }, thumb(it), h('div', { class: 'info' },
      h('div', { class: 'nm' }, it.name || '(이름 없음)'),
      h('div', { class: 'meta' }, `별점 ${'★'.repeat(it.rating)} ${RATING_LABELS[it.rating] || ''}`),
      h('div', { class: `st ${it.status}` }, STATUS[it.status] || it.status, it.note ? ` · ${it.note}` : ''))));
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
    setPill(`prog:${q.id}:${q.cur}:${cur ? cur.status : ''}:${done}`, () => h('button', { class: 'pill', 'data-act': 'progress', onclick: () => progressSheet(q.id) },
      h('span', {}, `올리는 중 ${Math.min(done + 1, q.items.length)}/${q.items.length}`, cur ? h('div', { class: 'sub' }, short(cur.name, 20)) : null)));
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
    openSheet([
      h('h2', { 'data-summary': '1' }, `다 끝났어요: ${q.items.length}개 중 ${ok}개 올렸어요`),
      h('div', { class: 'muted' }, ok < q.items.length ? '못 올린 상품은 리뷰쓰기를 직접 눌러 열면 위에 별점 막대가 나와요.' : '네이버에서 리뷰가 보이는지 한 번 확인해 보세요.'),
      ...queueRows(q),
      h('div', { class: 'foot' }, h('div', { class: 'acts' }, h('button', { class: 'primary', onclick: async () => { closeSheet(); const qq = await queueNow(); if (qq && qq.id === q.id) { qq.dismissed = true; await saveQueue(qq); } schedule(300); } }, '닫기'))),
    ]);
  }

  function showText(title, text) {
    const ta = h('textarea', { class: 'copy', readonly: true });
    ta.value = text;
    openSheet([h('h2', {}, title), ta, h('div', { class: 'foot' }, h('div', { class: 'acts' }, h('button', { onclick: closeSheet }, '닫기')))]);
    setTimeout(() => { try { ta.focus(); ta.select(); } catch (e) { /* 무시 */ } }, 50);
  }

  return {
    mount, bar, clearBar, toast, closeSheet, sheetOpen, progress, summary, showText,
    listPill(n) {
      if (sheetOpen()) return;
      setPill(`list:${n}`, () => h('button', { class: 'pill', 'data-act': 'list', onclick: listSheet }, h('span', {}, `★ 리뷰 쓸 상품 ${n}개`, h('div', { class: 'sub' }, '눌러서 별점 고르기'))));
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
let ticking = false;
function schedule(ms = 400) {
  clearTimeout(tickTimer);
  tickTimer = setTimeout(tick, ms);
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
    if (!(IS_TOP && finished && onListPage(q, scanList()))) {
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
  if (q && !q.active && !q.dismissed && q.finishedAt && now() - q.finishedAt < 10 * 60e3 && onListPage(q, scan)) {
    UI.summary(q);
    return 0;
  }
  UI.clearBar();
  if (scan.targets.length) UI.listPill(scan.targets.length);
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
