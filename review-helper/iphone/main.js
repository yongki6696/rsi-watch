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

const RH_VERSION = '__RH_VERSION__';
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
