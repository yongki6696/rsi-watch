/* 쿠팡 가격추적 — 휴대폰 화면 */
import { $, h, add, fill, won, dir, arrow, absWon, pctStr, pad, fmtDate, fmtShort, ago, minutesText, toast, stats, groupByChange, nf, HOUR, DAY } from './lib.js';
import { PriceChart, RANGES, hoverText } from './chart.js';
import { priceStats, verdict, verdictText, roundUsual, MIN_DAYS, LOW_DAYS, USUAL_DAYS } from './verdict.js';
import { NICK_MIN, NICK_MAX, MSG_MAX, nickProblem, cleanMessage, MENTION_RE } from './chat-rules.js';
import { installPlatform, openOutsideUrl, androidBrowser, isIosDevice } from './install.js';
import { clockText } from './time-words.js';

const S = {
  token: null,
  config: null,
  watches: [],
  user: null,
  status: null,
  view: null,
  detail: null,
  feedKey: 'goldbox',
  feeds: {},
  range: pref('range', '1M'),
  ctype: pref('ctype', 'area'),
  push: 'unknown', // on | off | unsupported | ios-install | denied | unconfigured
  installEvent: null, // 안드로이드 Chrome 등이 준 설치 창 (beforeinstallprompt)
  onInstallReady: null, // 홈 화면 추가 안내가 열려 있을 때 설치 창이 생기면 다시 그린다
};

// ---------- 저장소 ----------
const mem = {};
function pref(k, d) { try { const v = localStorage.getItem(`pr.${k}`); return v === null ? d : v; } catch { return k in mem ? mem[k] : d; } }
function setPref(k, v) {
  try { if (v === null) localStorage.removeItem(`pr.${k}`); else localStorage.setItem(`pr.${k}`, v); } catch { mem[k] = v; }
}

// ---------- 서버 ----------
async function api(method, path, body, retried = false) {
  const res = await fetch(path, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(S.token ? { Authorization: `Bearer ${S.token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (res.status === 401 && data && data.relogin && !retried && path !== '/api/session') {
    await newSession();
    return api(method, path, body, true);
  }
  if (!res.ok) {
    const e = new Error((data && data.error) || `요청이 실패했어요 (${res.status})`);
    e.status = res.status;
    e.data = data;
    throw e;
  }
  return data;
}

async function newSession() {
  const r = await api('POST', '/api/session', {});
  S.token = r.token;
  setPref('token', r.token);
}

function applyMe(d) {
  S.watches = d.watches;
  S.user = d.user;
  S.status = d.status;
  renderBell();
  renderChatDot();
}

async function loadMe() {
  applyMe(await api('GET', '/api/me'));
  rerender();
}

const signature = (ws) => ws.map((w) => `${w.id}:${w.price}:${w.changedAt}:${w.status}:${w.targetPrice}:${w.alertRule}:${w.priceStats ? w.priceStats.at : ''}`).join('|');
async function poll() {
  if (document.hidden || !S.token) return;
  try {
    const d = await api('GET', '/api/me?lite=1');
    const changed = signature(d.watches) !== signature(S.watches);
    applyMe(d);
    if (changed) rerender(); else renderStatusLine();
  } catch { /* 다음 번에 */ }
}

// 위쪽 종 모양: 안 읽은 받은 알림 수
function renderBell() {
  const dot = $('#bell-dot');
  if (!dot) return;
  const n = (S.user && S.user.unread) || 0;
  dot.hidden = !n;
  dot.textContent = n > 9 ? '9+' : String(n);
  $('#bell').setAttribute('aria-label', n ? `받은 알림 (새 알림 ${n}개)` : '받은 알림');
}

// ---------- 공통 조각 ----------
const disclosure = () => h('p', { class: 'fine', text: `${(S.config && S.config.disclosure) || ''} 쿠팡 가격추적은 쿠팡이 운영하는 공식 서비스가 아니에요.` });
const buyAttrs = (url) => ({ href: url, target: '_blank', rel: 'sponsored noopener noreferrer' });
const chartIcon = () => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M3 17l5-5 4 4 8-8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>';
  return s;
};
const badge = (text, cls = '') => h('span', { class: `badge ${cls}`, text });

// 쿠팡 파트너스가 주는 가격은 와우·쿠폰·카드 할인 전 판매가다. 쿠팡 앱에는 회원·쿠폰마다 다른 할인가가 크게 보여서 차이가 난다.
const PRICE_BASIS = '와우·쿠폰·카드 할인 전 쿠팡 판매가';
const priceWhy = (text = '왜 쿠팡 앱과 다른가요?') => h('button', { class: 'linkish', type: 'button', text, onclick: () => openPriceInfo() });
function openPriceInfo() {
  openSheet((sheet, close) => {
    add(sheet,
      sheetHead('쿠팡 앱 가격과 왜 다른가요?', close),
      h('p', { text: '이 앱의 가격은 쿠팡 파트너스(쿠팡의 공식 제휴 API)가 알려 주는 판매가예요.' }),
      h('p', { text: '쿠팡 앱에는 와우회원 쿠폰(와우쿠폰할인), 쿠폰할인, 카드 즉시할인을 적용한 가격이 크게 보여요. 이런 할인은 와우회원인지, 어떤 쿠폰과 카드가 있는지에 따라 사람마다 달라서 파트너스로는 알 수 없어요.' }),
      h('div', { class: 'why-ex' },
        h('div', null, h('span', { class: 'why-k', text: '이 앱 (판매가)' }), h('b', { text: '100,000원' })),
        h('div', null, h('span', { class: 'why-k', text: '와우쿠폰할인' }), h('span', { text: '−5,000원' })),
        h('div', null, h('span', { class: 'why-k', text: '쿠팡 앱 표시 가격' }), h('b', { class: 'why-red', text: '95,000원' }))),
      h('p', { text: '그래서 이 앱은 모두에게 같은 기준인 판매가로 가격 변동을 기록하고, 판매가가 내리거나 목표가에 닿으면 알려 드려요. 실제 결제 금액은 쿠팡에서 확인해 주세요.' }),
      h('p', { class: 'fine', text: `가격은 약 ${minutesText(cycleFor())}마다 확인해요. 그사이 바뀐 가격은 다음 확인 때 반영돼요.${alertSooner() ? ` 알림을 켜면 약 ${minutesText(S.status.cycleMin)}마다 확인해요.` : ''}` }),
      h('button', { class: 'btn wide', type: 'button', text: '확인', onclick: close }));
  });
}
const displayName = (w) => (w.kind === 'keyword' ? `‘${w.name}’ 최저가` : w.name || `상품 ${w.ref}`);

// 가격을 다시 확인하는 대략의 간격(분). 쿠팡 호출 한도 안에서 알림을 받을 사람이 있는 상품부터 확인하므로,
// 이 기기에서 알림을 켰는지(그리고 그 상품의 알림을 끄지 않았는지)에 따라 다르다
const alertsOn = (w) => S.push === 'on' && (!w || w.alertRule !== 'off' || Boolean(w.targetPrice));
function cycleFor(w) {
  const st = S.status || {};
  return (alertsOn(w) ? st.cycleMin : st.quietCycleMin || st.cycleMin) || 180;
}
/** 알림을 켜면 더 자주 확인되는지 (안내 문구용) */
const alertSooner = () => Boolean(S.status && S.push !== 'on' && S.push !== 'unknown' && S.status.quietCycleMin && S.status.cycleMin && S.status.quietCycleMin - S.status.cycleMin >= 60);

// 가격 알림 규칙 (서버 ALERT_RULES 와 같음, off = 끄기). every 만 오를 때도 알린다
const RULES = [
  ['every', '가격이 바뀔 때마다 (오를 때도)'],
  ['any', '조금이라도 내리면'],
  ['pct5', '평소보다 5% 이상 쌀 때'],
  ['pct10', '평소보다 10% 이상 쌀 때'],
  ['low30', '30일 중 가장 쌀 때'],
  ['off', '끄기 (목표가 알림만 받기)'],
];

// ---------- 친구에게 공유 ----------
// 파트너스 링크를 남에게 보낼 때는 수수료를 받는다는 문구를 함께 넣어야 한다 (쿠팡 파트너스 운영 정책·공정위 지침)
const SHARE_NOTE = '※ 이 링크는 쿠팡 파트너스 활동의 일환으로, 이에 따른 일정액의 수수료를 제공받습니다.';
const plainName = (n) => String(n || '').replace(/^\[데모\]\s*/, '').trim();

async function shareText(text, title) {
  if (navigator.share) {
    try { await navigator.share({ title, text }); return; } catch (e) { if (e && e.name === 'AbortError') return; }
  }
  try {
    await navigator.clipboard.writeText(text);
    toast('복사했어요. 카카오톡 대화방에 붙여넣어 보내세요.', { ms: 6000 });
  } catch {
    openSheet((sheet, close) => {
      const ta = h('textarea', { class: 'share-text', readonly: true, 'aria-label': '보낼 내용' });
      ta.value = text;
      add(sheet, sheetHead('친구에게 보내기', close),
        h('p', { class: 'muted', text: '아래 글을 길게 눌러 복사한 뒤 카카오톡에 붙여넣어 보내세요.' }), ta,
        h('button', { class: 'btn wide', type: 'button', text: '닫기', onclick: close }));
      setTimeout(() => { ta.focus(); ta.select(); }, 50);
    });
  }
}

function shareWatch(w) {
  const st = stats(w);
  const v = verdictOf(w, st);
  const name = plainName(w.kind === 'keyword' ? w.bestName || w.name : w.name) || '쿠팡 상품';
  const tags = [v && v.level !== 'young' ? verdictText(v) : null, st.atLow ? '추적 이후 최저가' : v && v.atLow30 ? '30일 최저가' : null].filter(Boolean);
  const d = new Date();
  shareText([
    `[쿠팡 가격추적] ${name}`,
    `판매가 ${won(st.price)}${tags.length ? ` · ${tags.join(' · ')}` : ''}`,
    `(${d.getMonth() + 1}월 ${d.getDate()}일 기준, 와우·쿠폰 할인 전 가격)`,
    w.url,
    '',
    `가격이 내리면 알려 주는 앱 👉 ${location.origin}`,
    SHARE_NOTE,
  ].join('\n'), name);
}

const shareApp = () => shareText(`쿠팡에서 찜해 둔 상품 가격이 내리면 알려 주는 앱이에요. 가격 변동을 주식 차트처럼 볼 수 있어요.\n👉 ${location.origin}`, (S.config && S.config.appName) || '쿠팡 가격추적');

function thumb(src, label, size = '') {
  const box = h('div', { class: `thumb ${size}`, 'aria-hidden': 'true' });
  const ini = () => h('span', { class: 'ini', text: String(label || '?').replace(/^\[.*?\]\s*/, '').replace(/^‘/, '').slice(0, 1) });
  if (src) {
    const img = h('img', { src, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => { img.remove(); box.append(ini()); });
    box.append(img);
  } else box.append(ini());
  return box;
}

function changeEl(st) {
  if (st.price === null) return h('div', { class: 'chg flat', text: '확인 전' });
  if (!st.prevPrice) return h('div', { class: 'chg flat', text: '변동 없음' });
  return h('div', { class: `chg ${dir(st.change)}` }, h('span', { class: `chg-pill ${dir(st.change)}` }, `${arrow(st.change)} ${absWon(st.change)} (${pctStr(st.changePct)})`));
}

// 평소 가격 통계: 상세 화면은 받아 온 전체 기록으로 바로 계산하고, 목록은 서버가 계산해 둔 값을 쓴다
function psOf(w) {
  if (Array.isArray(w.history) && w.history.length) {
    const now = Date.now();
    return { ...priceStats(w.history, now), at: now };
  }
  return w.priceStats || null;
}
const verdictOf = (w, st = stats(w)) => verdict(st.price, psOf(w));

function badgesFor(w, st) {
  const v = verdictOf(w, st);
  const usual = v && v.level !== 'young' ? verdictText(v) : '';
  return [
    w.kind === 'keyword' ? badge('키워드', 'kw') : null,
    usual ? badge(usual, v.level === 'cheap' ? 'low' : v.level === 'pricey' ? 'up' : '') : null,
    st.atTarget ? badge('목표가 도달', 'target') : null,
    st.atLow ? badge('역대 최저', 'low') : v && v.atLow30 ? badge('30일 최저', 'low') : null,
    w.isRocket ? h('span', { class: 'rocket', text: '로켓배송' }) : null,
    w.status === 'pending' ? badge('가격 찾는 중') : null,
    w.status === 'not_found' ? badge('검색에서 못 찾음', 'err') : null,
  ];
}

function buyLink(url, label = '쿠팡에서 보기') {
  if (!url) return null;
  return h('a', { class: 'btn buy', href: url, target: '_blank', rel: 'sponsored noopener noreferrer', text: label });
}

function openSheet(build) {
  const root = $('#sheet-root');
  let closed = false;
  // 닫을 때 뒤로 가기 기록까지 정리가 끝난 뒤에 다음 화면으로 넘어가도록 Promise 를 돌려준다
  const close = () => new Promise((resolve) => {
    if (closed) { resolve(); return; }
    closed = true;
    root.replaceChildren();
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('popstate', onPop);
    if (history.state && history.state.sheet) {
      let done = false;
      const finish = () => { if (done) return; done = true; window.removeEventListener('popstate', finish); resolve(); };
      window.addEventListener('popstate', finish);
      history.back();
      setTimeout(finish, 500);
    } else resolve();
  });
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const onPop = () => { if (!closed) { closed = true; root.replaceChildren(); document.removeEventListener('keydown', onKey); window.removeEventListener('popstate', onPop); } };
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' });
  const bg = h('div', { class: 'sheet-bg', onclick: (e) => { if (e.target === bg) close(); } }, sheet);
  root.replaceChildren(bg);
  history.pushState({ sheet: 1 }, '');
  window.addEventListener('popstate', onPop);
  document.addEventListener('keydown', onKey);
  build(sheet, close);
  return close;
}
const sheetHead = (title, close) => h('div', { class: 'sheet-head' }, h('h2', { text: title }), h('button', { class: 'icon-btn', type: 'button', 'aria-label': '닫기', text: '✕', onclick: close }));

// ---------- 홈 ----------
function demoBanner() {
  if (!S.config || S.config.mode !== 'mock') return null;
  return h('div', { class: 'banner' }, h('b', { text: '데모 모드' }), ' — 운영자가 쿠팡 파트너스 API 키를 넣기 전이라 가상의 가격이 보여요.');
}

function pushCard() {
  if (S.push === 'on' || S.push === 'unconfigured' || S.push === 'unknown') return null;
  if (S.push === 'ios-install') return null; // 홈 화면 추가 카드(installCard)가 안내한다
  if (S.push === 'denied') return h('div', { class: 'card tip' }, h('b', { text: '알림이 차단돼 있어요' }), h('p', { text: '휴대폰 설정 → 앱/브라우저 → 알림에서 허용해 주세요.' }));
  if (S.push === 'unsupported') return null;
  return h('div', { class: 'card tip' },
    h('div', null, h('b', { text: '가격이 내리면 알림 받기' }), h('p', { text: '목표가에 닿거나 가격이 내리면 바로 알려드려요.' })),
    h('button', { class: 'btn', type: 'button', text: '알림 켜기', onclick: enablePush }));
}

// ---------- 홈 화면에 추가 ----------
// 안드로이드는 브라우저의 설치 창을 바로 띄우고, 아이폰은 애플이 막아 두어서 Safari 메뉴 순서를 그림과 함께 안내한다.
// 카카오톡 같은 앱 안 화면에서는 홈 화면 추가도 알림도 안 되므로 Safari·Chrome 으로 넘긴다 (?install=1 로 열리면 안내를 바로 띄움).
const INSTALL_SNOOZE = 7 * DAY; // 홈 카드의 ✕ 를 누르면 이 기간 동안 숨긴다 (설정에는 늘 있음)
const APP_ICON = '/icons/icon-192.png?v=3';
const installWhere = () => installPlatform({
  ua: navigator.userAgent, platform: navigator.platform, touchPoints: navigator.maxTouchPoints,
  standalone: standalone(), canPrompt: Boolean(S.installEvent),
});
const appLink = () => `${location.origin}/?install=1`;
const outsideUrl = () => openOutsideUrl(navigator.userAgent, appLink());
// 앱 안 화면에서 넘어갈 브라우저 (카카오톡은 기본 인터넷 앱을, 다른 앱은 Chrome 을 연다)
function outsideName(where) {
  if (isIos()) return { name: 'Safari', ro: 'Safari로', topic: 'Safari는' };
  return where === 'kakao' ? { name: '인터넷 앱', ro: '인터넷 앱으로', topic: '인터넷 앱은' } : { name: 'Chrome', ro: 'Chrome으로', topic: 'Chrome은' };
}

function installButtonText(where) {
  if (where === 'kakao') return `${outsideName(where).ro} 열기`;
  if (where === 'inapp') return outsideUrl() ? 'Chrome으로 열기' : 'Safari로 여는 방법';
  if (where === 'desktop') return '이 컴퓨터에 설치';
  return '홈 화면에 추가';
}

function installCopy(where) {
  const ios = isIos();
  if (where === 'kakao') return ['카카오톡 안에서는 알림을 받을 수 없어요', ios ? 'Safari로 열어 홈 화면에 추가해 주세요.' : 'Chrome 같은 인터넷 앱으로 열어 홈 화면에 추가해 주세요.'];
  if (where === 'inapp') return ['이 화면에서는 알림을 받을 수 없어요', ios ? 'Safari로 열어 홈 화면에 추가해 주세요.' : 'Chrome으로 열어 홈 화면에 추가해 주세요.'];
  if (where === 'ios' || where === 'ios-other') return ['홈 화면에 앱 추가하기', '아이폰은 홈 화면에 추가해야 가격 알림이 와요.'];
  if (where === 'desktop') return ['이 컴퓨터에 앱으로 설치', '바탕화면에서 바로 열 수 있어요.'];
  return ['홈 화면에 앱 추가하기', '아이콘을 누르면 앱처럼 바로 열려요.'];
}

function installCard() {
  const where = installWhere();
  if (!where || where === 'installed') return null;
  // 안드로이드에서 이미 설치했으면(이 기기에 기록) 브라우저로 들어와도 다시 권하지 않는다
  if (where === 'android' && !S.installEvent && pref('installed', null)) return null;
  if (Number(pref('installHide', 0)) > Date.now()) return null;
  const [title, sub] = installCopy(where);
  return h('div', { class: 'card tip install' },
    h('div', { class: 'install-top' },
      h('img', { class: 'install-icon', src: APP_ICON, alt: '', width: '46', height: '46' }),
      h('div', null, h('b', { text: title }), h('p', { text: sub }))),
    h('button', { class: 'btn wide install-go', type: 'button', text: `📲 ${installButtonText(where)}`, onclick: () => startInstall(where) }),
    h('button', { class: 'install-x', type: 'button', 'aria-label': '홈 화면 추가 안내 닫기', text: '✕', onclick: () => {
      setPref('installHide', String(Date.now() + INSTALL_SNOOZE));
      toast('설정 화면에서 언제든 다시 추가할 수 있어요.');
      rerender();
    } }));
}

function startInstall(where = installWhere()) {
  if (where === 'kakao' || (where === 'inapp' && outsideUrl())) {
    location.href = outsideUrl();
    // 바깥 브라우저가 열리면 이 화면은 가려진다. 그대로 보이면 직접 여는 방법을 안내
    setTimeout(() => { if (document.visibilityState === 'visible') openInstallGuide(where); }, 1800);
    return;
  }
  if (S.installEvent && (where === 'android' || where === 'desktop')) { promptInstall(); return; }
  openInstallGuide(where);
}

let installToastShown = false;
function markInstalled() {
  setPref('installed', String(Date.now()));
  if (installToastShown) return;
  installToastShown = true;
  toast('홈 화면에 추가했어요. "쿠팡 가격추적" 아이콘으로 열어 보세요.', { ms: 6000 });
}

// 브라우저의 설치 창. 누른 그 순간(사용자 동작 안)에 불러야 해서 prompt() 를 await 앞에서 부른다
async function promptInstall() {
  const ev = S.installEvent;
  if (!ev) return;
  S.installEvent = null; // 같은 설치 창은 한 번만 띄울 수 있다
  try {
    await ev.prompt();
    const choice = await ev.userChoice;
    if (choice && choice.outcome === 'accepted') markInstalled();
  } catch { /* 이미 띄웠거나 브라우저가 거절함 */ }
  rerender();
}

const ICONS = {
  share: '<path d="M12 3v12M8 7l4-4 4 4M9 10H7a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1v-9a1 1 0 0 0-1-1h-2"/>',
  plus: '<path d="M7 4h10a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3zM12 8.5v7M8.5 12h7"/>',
  down: '<path d="M12 4v15M6 13l6 6 6-6"/>',
  more: '<circle cx="5.5" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.7" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.7" fill="currentColor" stroke="none"/>',
};
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '2');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.innerHTML = ICONS[name];
  return s;
}
const key = (...kids) => h('span', { class: 'key' }, ...kids);
const appKey = () => key(h('img', { src: APP_ICON, alt: '' }));
const step = (...kids) => h('li', null, ...kids);
const stepSub = (...kids) => h('span', { class: 'sub' }, ...kids);

// 홈 화면 앱·다른 브라우저는 이 화면과 저장 공간이 따로라, 이미 추가한 상품은 기기 코드로 옮긴다
function moveBox(topic, place) {
  if (!S.watches.length || !S.token) return null;
  const code = h('code', { class: 'code', hidden: true, text: S.token });
  return h('div', { class: 'move-box' },
    h('b', { text: `지금 목록 ${S.watches.length}개도 옮기려면` }),
    h('p', { text: `${topic} 여기와 따로 저장돼요. 코드를 복사해 두었다가 ${place} → '다른 기기 코드 입력'에 붙여 넣으면 목록이 그대로 옮겨져요. 이 코드는 다른 사람에게 알려주지 마세요.` }),
    h('button', { class: 'btn ghost small', type: 'button', text: '내 기기 코드 복사', onclick: async () => {
      try { await navigator.clipboard.writeText(S.token); toast('코드를 복사했어요.'); } catch { code.hidden = false; toast('코드를 길게 눌러 복사해 주세요.'); }
    } }),
    code);
}

function linkBox(name) {
  const url = appLink();
  return [
    h('p', { class: 'fine', text: `주소를 복사해 ${name} 주소창에 붙여 넣어도 돼요.` }),
    h('code', { class: 'code', text: url }),
    h('div', { class: 'btn-row' }, h('button', { class: 'btn ghost small', type: 'button', text: '주소 복사', onclick: async () => {
      try { await navigator.clipboard.writeText(url); toast('주소를 복사했어요.'); } catch { toast('위 주소를 길게 눌러 복사해 주세요.'); }
    } })),
  ];
}

function installSteps(where, close) {
  const ios = isIos();
  if (where === 'kakao' || where === 'inapp') {
    const out = outsideUrl();
    const o = outsideName(where);
    return [
      h('p', { class: 'install-lead', text: `${where === 'kakao' ? '카카오톡' : '이 앱'} 안의 화면에서는 홈 화면에 추가하거나 가격 알림을 받을 수 없어요. ${o.ro} 열어 주세요.` }),
      out ? h('button', { class: 'btn wide', type: 'button', text: `📲 ${installButtonText(where)}`, onclick: () => { location.href = out; } }) : null,
      out ? h('div', { class: 'sub-h', text: '안 열리면 직접 여세요' }) : null,
      h('ol', { class: 'steps' },
        step('화면 위나 아래의 ', key(icon('more')), ' 또는 ', key(icon('share')), ' 버튼을 누르세요.'),
        step(ios ? "'Safari로 열기'를 누르세요." : "'다른 브라우저로 열기'(또는 'Chrome으로 열기')를 누르세요."),
        step("열린 화면 맨 위의 '홈 화면에 추가' 버튼을 누르세요.")),
      ...linkBox(o.name),
      moveBox(o.topic, `${o.name}에서 연 이 앱의 설정`),
    ];
  }
  if (where === 'ios' || where === 'ios-other') {
    const safari = where === 'ios';
    return [
      h('p', { class: 'install-lead', text: '아이폰은 애플 정책상 버튼 하나로 바로 추가되지 않아요. 아래 순서대로 누르면 1분이면 끝나요.' }),
      h('ol', { class: 'steps' },
        safari
          ? step('Safari 맨 아래 ', key(icon('share')), ' 공유 버튼을 누르세요.', stepSub('공유 버튼이 안 보이면 ', key(icon('more')), ' 버튼을 먼저 누르세요. 아이패드는 화면 위쪽에 있어요.'))
          : step('주소창 옆이나 ', key(icon('more')), ' 메뉴 안의 ', key(icon('share')), ' 공유 버튼을 누르세요.'),
        step('목록을 위로 올려 ', key(icon('plus')), " '홈 화면에 추가'를 누르세요."),
        step("오른쪽 위 '추가'를 누르면 끝!", stepSub("'웹 앱으로 열기'가 보이면 켠 채로 두세요.")),
        step('홈 화면의 ', appKey(), " '쿠팡 가격추적'으로 열고 설정에서 '알림 켜기'를 누르세요.")),
      safari ? null : h('p', { class: 'fine', text: "'홈 화면에 추가'가 안 보이면 Safari에서 열어 주세요." }),
      ...(safari ? [] : linkBox('Safari')),
      moveBox('홈 화면 앱은', '홈 화면 앱의 설정'),
      safari && /iPhone|iPod/.test(navigator.userAgent) ? h('div', { class: 'hint-down' }, h('span', { text: 'Safari 메뉴는 화면 맨 아래에 있어요' }), icon('down')) : null,
    ];
  }
  if (where === 'desktop') {
    return [
      S.installEvent ? h('button', { class: 'btn wide', type: 'button', text: '📲 지금 바로 설치', onclick: async () => { await promptInstall(); close(); } }) : null,
      h('p', { class: 'install-lead', text: "주소창 오른쪽의 설치 아이콘이나 브라우저 메뉴의 '앱 설치'를 눌러도 돼요." }),
    ];
  }
  const b = androidBrowser(navigator.userAgent);
  return [
    S.installEvent
      ? h('button', { class: 'btn wide', type: 'button', text: '📲 지금 바로 설치', onclick: async () => { await promptInstall(); close(); } })
      : null,
    h('p', { class: 'install-lead', text: S.installEvent ? "위 버튼을 누르고 '설치'를 누르면 끝이에요. 버튼이 안 되면 아래처럼 해 주세요." : '아래 순서대로 누르면 홈 화면에 아이콘이 생겨요.' }),
    h('ol', { class: 'steps' }, ...(b === 'samsung' ? [
      step('화면 아래쪽 ', key('≡'), ' 메뉴를 누르세요.'),
      step("'현재 페이지 추가'(또는 '페이지 추가') → '홈 화면'을 누르세요."),
      step("'추가'를 누르면 홈 화면에 ", appKey(), ' 아이콘이 생겨요.'),
    ] : [
      step('오른쪽 위(또는 아래)의 ', key('⋮'), ' 메뉴를 누르세요.'),
      step(b === 'firefox' ? "'설치' 또는 '홈 화면에 추가'를 누르세요." : "'홈 화면에 추가' 또는 '앱 설치'를 누르세요."),
      step("'설치'를 누르면 홈 화면에 ", appKey(), ' 아이콘이 생겨요.'),
    ])),
    b === 'chrome' ? h('p', { class: 'fine', text: "설치하면 쿠팡 앱에서 상품 → 공유 → '쿠팡 가격추적'을 골라 바로 등록할 수도 있어요." }) : null,
  ];
}

function openInstallGuide(where = installWhere()) {
  if (!where || where === 'installed') return;
  openSheet((sheet, close) => {
    const body = h('div', { class: 'install-guide' });
    const draw = () => fill(body, ...installSteps(where, close));
    draw();
    // 안내를 보는 사이에 브라우저가 설치 창을 준비하면 '지금 바로 설치' 버튼을 보여 준다
    S.onInstallReady = () => { if (body.isConnected) draw(); };
    const title = where === 'kakao' || where === 'inapp' ? `${outsideName(where).ro} 열기` : where === 'desktop' ? '이 컴퓨터에 설치' : '홈 화면에 추가하기';
    add(sheet, sheetHead(title, close), body);
  });
}

function renderStatusLine() {
  const el = $('#status-line');
  if (!el || !S.status) return;
  const st = S.status;
  const parts = [`가격은 약 ${minutesText(cycleFor())}마다 확인해요`];
  if (alertSooner()) parts.push(`알림을 켜면 약 ${minutesText(st.cycleMin)}마다`);
  if (st.lastRunAt) parts.push(`마지막 확인 ${ago(st.lastRunAt)}`);
  // 쿠팡이 한도 경고를 보내 조회를 멈췄을 때: 언제 다시 되는지 함께 보여 준다
  fill(el, h('span', { text: parts.join(' · ') }), st.pausedUntil > Date.now() ? badge(`쿠팡 한도에 막혀 멈춤 · ${clockText(st.pausedUntil)} 이후 다시`, 'err') : null);
}

// 상품을 누르면 바로 쿠팡 구매 링크(파트너스)로, 오른쪽 '차트'를 누르면 가격 차트로
function rowEl(w) {
  const st = stats(w);
  const sub = w.kind === 'keyword' && w.bestName
    ? `최저: ${w.bestName.replace(/^\[데모\]\s*/, '').slice(0, 30)}`
    : w.changedAt && st.prevPrice ? `${ago(w.changedAt)} 변동` : w.lastFoundAt ? `${ago(w.lastFoundAt)} 확인` : '';
  const body = [
    thumb(w.image, w.name, 'lg'),
    h('div', { class: 'pinfo' },
      h('div', { class: 'name', text: displayName(w) }),
      h('div', { class: 'pprice' }, st.price !== null ? h('span', { class: 'plabel', text: '판매가' }) : null, h('span', { class: 'px-now', text: won(st.price) }), changeEl(st)),
      h('div', { class: 'pmeta' }, ...badgesFor(w, st)),
      sub ? h('div', { class: 'psub', text: sub }) : null),
  ];
  const main = w.url
    ? h('a', { class: 'pcard-link', ...buyAttrs(w.url), 'aria-label': `${displayName(w)} 쿠팡에서 보기` }, ...body)
    : h('a', { class: 'pcard-link', href: `#/w/${w.id}` }, ...body);
  return h('div', { class: 'pcard' }, main,
    h('a', { class: 'chart-btn', href: `#/w/${w.id}`, 'aria-label': `${displayName(w)} 가격 차트` }, chartIcon(), h('span', { text: '차트' })));
}

const groupHead = (title, count, ...extra) => h('div', { class: 'group-head' },
  h('h2', null, title, h('span', { class: 'group-count', text: String(count) })), ...extra);

function homeLists() {
  // 가격이 바뀐 상품은 위로 (최근에 바뀐 순), 변동 없는 상품은 아래에
  const { moved, still } = groupByChange(S.watches);
  if (!moved.length) return [h('section', { class: 'plist', 'aria-label': '내 알림' }, ...still.map(rowEl))];
  const downs = moved.filter((w) => stats(w).change < 0).length;
  const ups = moved.filter((w) => stats(w).change > 0).length;
  return [
    groupHead('가격 변동', moved.length,
      downs ? h('span', { class: 'group-sum down', text: `▼ 내림 ${downs}` }) : null,
      ups ? h('span', { class: 'group-sum up', text: `▲ 오름 ${ups}` }) : null,
      h('span', { class: 'group-note', text: '최근에 바뀐 순' })),
    h('section', { class: 'plist', 'aria-label': '가격이 바뀐 상품' }, ...moved.map(rowEl)),
    still.length ? groupHead('변동 없음', still.length) : null,
    still.length ? h('section', { class: 'plist', 'aria-label': '가격이 그대로인 상품' }, ...still.map(rowEl)) : null,
  ];
}

function showHome() {
  S.view = 'home';
  const empty = h('div', { class: 'card empty' },
    h('div', { class: 'empty-icon', text: '📡' }),
    h('h3', { text: '가격을 지켜볼 상품을 추가해 보세요' }),
    h('p', { text: '쿠팡 앱에서 상품 → 공유 → 링크 복사 후 붙여넣거나, 상품 이름을 입력하면 돼요.' }),
    h('button', { class: 'btn', type: 'button', text: '+ 상품 추가', onclick: () => openAdd() }),
    standalone() ? h('p', { class: 'fine', text: `${isIos() ? 'Safari·카카오톡' : '카카오톡 같은 다른 앱'}에서 추가해 둔 상품이 있나요? 그쪽 설정의 '내 기기 코드'를 복사해 여기 설정 → '다른 기기 코드 입력'에 넣으면 옮겨 와요.` }) : null);
  fill($('#view'),
    demoBanner(),
    installCard(),
    pushCard(),
    h('div', { class: 'status-line', id: 'status-line', 'aria-live': 'polite' }),
    S.watches.length ? h('p', { class: 'price-note' }, `표시 가격은 ${PRICE_BASIS}예요. `, priceWhy()) : null,
    ...(S.watches.length ? homeLists() : [empty]),
    S.watches.length ? h('p', { class: 'muted center', text: `${S.watches.length} / ${S.config ? S.config.maxWatches : 30}개` }) : null,
    disclosure());
  renderStatusLine();
}

// ---------- 추가 ----------
async function addWatch(body, close) {
  try {
    const r = await api('POST', '/api/watches', body);
    if (close) await close();
    toast('알림을 등록했어요.');
    await loadMe();
    location.hash = `#/w/${r.watch.id}`;
    if (S.push === 'off') setTimeout(() => toast('가격이 내렸을 때 알림을 받으려면 알림을 켜 주세요.', { ms: 6000, onclick: enablePush }), 800);
  } catch (e) { toast(e.message, { ms: 6000 }); }
}

function itemRow(it, actions, { link = false } = {}) {
  const parts = [
    thumb(it.image, it.name, 'sm'),
    h('div', { class: 'row-main' },
      h('div', { class: 'name small', text: it.name }),
      h('div', { class: 'meta' }, h('b', { class: 'price', text: won(it.price) }), it.isRocket ? h('span', { class: 'rocket', text: '로켓배송' }) : null,
        it.seenAt ? h('span', { class: 'seen', text: `${ago(it.seenAt)} 확인한 가격` }) : null)),
  ];
  return h('div', { class: 'item' },
    link && it.url ? h('a', { class: 'item-main', ...buyAttrs(it.url) }, ...parts) : h('div', { class: 'item-main' }, ...parts),
    h('div', { class: 'item-actions' }, ...actions));
}

const mineFor = (it) => S.watches.find((w) => w.kind === 'product' && (w.ref === (it.vendorItemId ? `${it.productId}:${it.vendorItemId}` : it.productId)));

// 특가 목록: 2열 상품 카드. 사진·이름·가격을 누르면 바로 쿠팡 구매 링크로
function dealCard(it, feedKey) {
  const mine = mineFor(it);
  // 많이 내린 상품: 왜 이 목록에 있는지 (평소보다 N% / 최근 N원 내림 / 최저가)
  const notes = feedKey === 'drops' ? [
    it.belowUsual ? badge(`평소보다 ${it.belowUsual}% 저렴`, 'low') : it.recentDrop ? badge(`▼ ${it.recentDrop}% 내림`, 'low') : null,
    it.atLow ? badge('역대 최저', 'low') : it.atLow30 ? badge('30일 최저', 'low') : null,
  ].filter(Boolean) : [];
  const was = feedKey === 'drops' ? (it.usual ? `평소 ${won(it.usual)}` : it.prevPrice ? won(it.prevPrice) : null) : null;
  return h('div', { class: 'gcard' },
    h('a', { class: 'gcard-link', ...buyAttrs(it.url) },
      thumb(it.image, it.name, 'sq'),
      h('div', { class: 'name', text: it.name }),
      h('div', { class: 'gprice', text: won(it.price) }),
      was ? h('div', { class: it.usual ? 'muted' : 'gwas', text: was }) : null,
      notes.length ? h('div', { class: 'gnote' }, ...notes) : null,
      it.isRocket ? h('span', { class: 'rocket', text: '로켓배송' }) : null),
    mine
      ? h('a', { class: 'btn ghost small galarm', href: `#/w/${mine.id}`, text: '📈 알림 중 · 차트' })
      : h('button', { class: 'btn ghost small galarm', type: 'button', text: '🔔 가격 알림', onclick: () => addWatch({ kind: 'product', productId: it.productId, vendorItemId: it.vendorItemId, keyword: it.name, feedKey }) }));
}

export function openAdd(prefill = '', auto = false) {
  openSheet((sheet, close) => {
    const ta = h('textarea', { class: 'add-text', rows: '3', 'aria-label': '쿠팡 링크나 상품 이름', placeholder: '쿠팡 앱 → 상품 → 공유 → 링크 복사 후 붙여넣기\n상품 이름이나 검색어만 입력해도 돼요' });
    ta.value = prefill;
    const out = h('div', { class: 'add-out', 'aria-live': 'polite' });
    const findBtn = h('button', { class: 'btn', type: 'submit', text: '찾기' });
    const canPaste = navigator.clipboard && typeof navigator.clipboard.readText === 'function';
    const pasteBtn = canPaste ? h('button', {
      class: 'btn ghost', type: 'button', text: '붙여넣기',
      onclick: async () => { try { ta.value = await navigator.clipboard.readText(); if (ta.value.trim()) resolve(); } catch { toast('입력칸을 길게 눌러 붙여넣어 주세요.'); } },
    }) : null;

    async function resolve(name) {
      const text = ta.value.trim();
      if (!text && !name) { ta.focus(); return; }
      findBtn.disabled = true;
      fill(out, h('p', { class: 'muted', text: '쿠팡에서 찾는 중…' }));
      try { show(await api('POST', '/api/resolve', { text, name: name || undefined })); } catch (e) { fill(out, h('p', { class: 'err-box', text: e.message })); }
      findBtn.disabled = false;
    }

    function show(r) {
      if (r.needName) {
        const name = h('input', { type: 'text', class: 'input', placeholder: '예: 탐사 샘물 2L', 'aria-label': '상품 이름' });
        fill(out,
          h('p', { text: r.shortLink ? '공유 링크만으로는 어떤 상품인지 알 수 없었어요. 상품 이름을 알려주세요.' : '상품 이름을 알려주세요. 이름으로 쿠팡에서 가격을 찾아요.' }),
          h('form', { class: 'inline', onsubmit: (e) => { e.preventDefault(); if (name.value.trim()) resolve(name.value.trim()); } }, name, h('button', { class: 'btn', type: 'submit', text: '찾기' })));
        name.focus();
        return;
      }
      if (r.match) {
        const target = h('input', { type: 'text', inputmode: 'numeric', class: 'input', placeholder: '목표가 (선택)', 'aria-label': '목표가' });
        fill(out,
          h('p', { class: 'ok-text', text: '이 상품이 맞나요?' }),
          itemRow(r.match, []),
          h('div', { class: 'inline' }, target, h('span', { class: 'muted', text: '원 이하면 알림 (판매가 기준)' })),
          h('button', { class: 'btn wide', type: 'button', text: '이 상품 알림 받기', onclick: () => addWatch({ kind: 'product', productId: r.match.productId, vendorItemId: r.match.vendorItemId, keyword: r.keyword, targetPrice: target.value.replace(/[^\d]/g, '') || null }, close) }));
        return;
      }
      const parts = [];
      if (r.unavailable) parts.push(h('p', { class: r.limited || r.budget ? 'info-box' : 'err-box', text: r.message || '지금은 쿠팡에서 찾지 못했어요.' }));
      if (r.unavailable && !r.productId && r.shortLink) parts.push(h('p', { class: 'fine', text: '공유 링크에서 상품을 바로 알아내지 못했어요. 잠시 후 다시 "찾기"를 눌러 보세요.' }));
      if (r.productId && !r.unavailable) parts.push(h('p', { class: 'muted', text: '링크의 상품이 검색 결과에 바로 보이지 않아요. 아래에서 고르거나, 그대로 등록하면 다음 확인 때 다시 찾아볼게요.' }));
      if (r.productId && r.keyword) {
        parts.push(h('button', { class: 'btn wide', type: 'button', text: r.unavailable ? '이 상품 먼저 등록하기' : '링크의 상품 그대로 등록', onclick: () => addWatch({ kind: 'product', productId: r.productId, vendorItemId: r.vendorItemId, keyword: r.keyword }, close) }));
        if (r.unavailable) parts.push(h('p', { class: 'fine', text: '등록해 두면 가격은 보통 1시간 안에 자동으로 확인해요. 그동안 목록에는 "가격 찾는 중"으로 보여요.' }));
      }
      if (r.results && r.results.length) {
        parts.push(h('p', { class: 'list-title', text: r.fallback ? '최근에 확인한 상품 중에서 찾았어요' : r.productId ? '비슷한 상품' : '이 중에 찾는 상품이 있나요?' }));
        // 쿠팡 검색을 지금 못 불러서(한도·오류·빈 결과) 이 앱이 받아 둔 상품에서 찾은 목록
        if (r.fallback) parts.push(h('p', { class: 'fine', text: `${r.empty ? '쿠팡 검색에서 결과를 받지 못해서' : '쿠팡 검색 대신'}, 이 앱이 최근에 확인해 둔 상품에서 찾았어요. 가격은 확인한 때 기준이라 지금과 조금 다를 수 있어요.` }));
        parts.push(h('div', { class: 'items' }, ...r.results.map((it) => itemRow(it, [
          h('button', { class: 'btn small', type: 'button', text: '이거예요', onclick: () => addWatch({ kind: 'product', productId: it.productId, vendorItemId: it.vendorItemId, keyword: r.keyword }, close) }),
        ]))));
      } else if (!r.unavailable && !r.productId) {
        parts.push(h('p', { class: 'muted', text: '쿠팡 검색 결과가 없어요. 이름을 조금 짧게 바꾸거나, 쿠팡 앱에서 상품 링크를 복사해 붙여 넣어 보세요.' }));
      }
      fill(out, ...parts);
    }

    add(sheet,
      sheetHead('알림 추가', close),
      h('form', { class: 'add-form', onsubmit: (e) => { e.preventDefault(); resolve(); } }, ta, h('div', { class: 'btn-row' }, pasteBtn, findBtn)),
      out,
      h('p', { class: 'fine', text: `표시 가격은 ${PRICE_BASIS}라서 쿠팡 앱에 보이는 와우쿠폰 할인가보다 높을 수 있어요.` }),
      h('p', { class: 'fine', text: '안드로이드: 쿠팡 앱의 "공유"에서 이 앱(설치했다면)을 바로 고를 수 있어요.' }),
      disclosure());
    if (auto && prefill) resolve(); else setTimeout(() => ta.focus(), 50);
  });
}

// ---------- 상세 ----------
function leaveDetail() {
  if (S.detail && S.detail.chart) S.detail.chart.destroy();
  S.detail = null;
}

async function showDetail(id) {
  const cached = S.watches.find((x) => x.id === id);
  if (!S.detail || S.detail.id !== id) {
    leaveDetail();
    S.detail = { id, w: cached || null, chart: null, hovering: false, els: null, histLimit: 20 };
    buildDetail();
  }
  try {
    const d = await api('GET', `/api/watches/${id}`);
    if (!S.detail || S.detail.id !== id) return;
    S.detail.w = d.watch;
    if (d.status) S.status = d.status;
    updateDetail(false);
  } catch (e) {
    toast(e.message);
    if (e.status === 404) location.hash = '#/';
  }
}

function buildDetail() {
  S.view = 'detail';
  const D = S.detail;
  const E = {};
  E.thumb = h('div');
  E.name = h('h1', { class: 'hero-name' });
  E.badges = h('div', { class: 'meta' });
  E.price = h('div', { class: 'hero-price' });
  E.priceLabel = h('div', { class: 'hero-label' }, `${PRICE_BASIS} · `, priceWhy('왜 다른가요?'));
  E.chg = h('div', { class: 'hero-chg' });
  E.when = h('div', { class: 'hero-when' });
  E.targetInfo = h('div', { class: 'hero-target' });
  E.chart = h('div', { class: 'chart', role: 'img', 'aria-label': '가격 변동 차트. 아래 표에서 모든 기록을 볼 수 있어요.' }, h('div', { class: 'chart-empty', hidden: true }));
  const seg = (list, cur, onPick, label) => {
    const box = h('div', { class: 'seg', role: 'group', 'aria-label': label });
    for (const [k, text] of list) {
      box.append(h('button', { type: 'button', 'aria-pressed': String(cur === k), text, onclick: (e) => { for (const b of box.children) b.setAttribute('aria-pressed', String(b === e.currentTarget)); onPick(k); } }));
    }
    return box;
  };
  E.buy = h('div', { class: 'buy-box' });
  E.stats = h('div', { class: 'stats' });
  E.target = h('input', { type: 'text', inputmode: 'numeric', class: 'input', placeholder: '예: 9900', 'aria-label': '목표가(원)' });
  E.targetClear = h('button', { class: 'btn ghost small', type: 'button', text: '지우기', onclick: () => saveWatch({ targetPrice: null }) });
  E.rules = h('div', { class: 'opts', role: 'radiogroup', 'aria-label': '가격 알림' },
    ...RULES.map(([k, label]) => h('label', { class: 'opt' },
      h('input', { type: 'radio', name: 'alert-rule', value: k, onchange: () => saveWatch({ alertRule: k }) }), h('span', { text: label }))));
  E.verdict = h('section', { class: 'card verdict', 'aria-live': 'polite', hidden: true });
  E.results = h('section', { class: 'card section', hidden: true });
  E.table = h('table', { class: 'hist' });
  E.more = h('button', { class: 'btn ghost small', type: 'button', onclick: () => { D.histLimit += 50; updateDetail(false); } });
  E.err = h('p', { class: 'err-box', hidden: true });
  D.els = E;
  fill($('#view'),
    h('div', { class: 'detail-top' }, h('a', { class: 'btn ghost small', href: '#/', text: '← 목록' })),
    h('section', { class: 'card hero' },
      h('div', { class: 'hero-head' }, E.thumb, h('div', { class: 'row-main' }, E.name, E.badges)),
      E.priceLabel, E.price, E.chg, E.when, E.targetInfo, E.err,
      h('div', { class: 'ctrl' },
        seg(RANGES.map(([k, l]) => [k, l]), S.range, (k) => { S.range = k; setPref('range', k); drawChart(true); updateStats(); }, '기간'),
        seg([['area', '라인'], ['candle', '캔들']], S.ctype, (k) => { S.ctype = k; setPref('ctype', k); drawChart(true); }, '차트 종류')),
      E.chart),
    E.verdict,
    E.buy,
    E.stats,
    h('section', { class: 'card section' },
      h('h3', { text: '알림 설정' }),
      h('div', { class: 'sub-h', text: '목표가' }),
      h('form', { class: 'inline', onsubmit: (e) => { e.preventDefault(); saveWatch({ targetPrice: E.target.value.replace(/[^\d]/g, '') || null }); } },
        E.target, h('span', { class: 'muted', text: '원 이하' }), h('button', { class: 'btn small', type: 'submit', text: '저장' }), E.targetClear),
      h('p', { class: 'fine', text: '판매가가 목표가 이하로 내려가면 아래 설정과 상관없이 항상 알려드려요 (와우·쿠폰 할인 전 가격 기준). 차트에 점선으로 표시돼요.' }),
      h('div', { class: 'sub-h', text: '가격 알림' }),
      E.rules,
      h('p', { class: 'fine', text: `평소 가격은 최근 ${USUAL_DAYS}일 동안의 평균 판매가예요. 같은 상품은 6시간에 한 번까지만 알려드려요.` })),
    E.results,
    h('section', { class: 'card section' }, h('h3', { text: '가격 기록' }), E.table, E.more),
    h('div', { class: 'center' }, h('button', { class: 'btn danger small', type: 'button', text: '이 알림 삭제', onclick: removeWatch })),
    disclosure());
  window.scrollTo(0, 0);
  D.chart = new PriceChart(E.chart, onHover);
  if (D.w) updateDetail(true);
}

function onHover(info) {
  const D = S.detail;
  if (!D || !D.w) return;
  const st = stats(D.w);
  if (!info || st.price === null) { D.hovering = false; renderHero(); return; }
  D.hovering = true;
  const t = hoverText(info, st.price);
  D.els.price.textContent = t.price;
  D.els.chg.className = `hero-chg ${t.cls}`;
  D.els.chg.textContent = t.chg;
  D.els.when.textContent = t.when;
}

function renderHero() {
  const D = S.detail; const w = D.w; const E = D.els;
  const st = stats(w);
  E.price.textContent = won(st.price);
  if (st.price === null) { E.chg.className = 'hero-chg flat'; E.chg.textContent = w.status === 'not_found' ? '검색 결과에서 이 상품을 찾지 못했어요' : '가격을 찾는 중이에요'; } else if (!st.prevPrice) { E.chg.className = 'hero-chg flat'; E.chg.textContent = '아직 가격 변동이 없어요'; } else {
    E.chg.className = `hero-chg ${dir(st.change)}`;
    E.chg.textContent = `${arrow(st.change)} ${absWon(st.change)}원 (${pctStr(st.changePct)}) 직전 가격 대비`;
  }
  E.when.textContent = [st.changedAt ? `${ago(st.changedAt)} 변동` : null, w.lastFoundAt ? `${ago(w.lastFoundAt)} 확인` : null].filter(Boolean).join(' · ');
}

function drawChart(fit) {
  const D = S.detail;
  if (!D || !D.chart || !D.w) return;
  D.data = D.chart.setData(D.w, { range: S.range, type: S.ctype, fit });
}

const stat = (label, value, sub) => h('div', { class: 'stat' }, h('div', { class: 'stat-l', text: label }), h('div', { class: 'stat-v', text: value }), h('div', { class: 'stat-s', text: sub || '' }));

function updateStats() {
  const D = S.detail; const w = D.w;
  const st = stats(w);
  const gap = st.price && st.minPrice ? st.price - st.minPrice : null;
  const rangeLabel = (RANGES.find(([k]) => k === S.range) || RANGES[2])[1];
  fill(D.els.stats,
    stat('역대 최저가', won(st.minPrice), st.minAt ? fmtDate(st.minAt, { time: false }) : ''),
    stat('역대 최고가', won(st.maxPrice), st.maxAt ? fmtDate(st.maxAt, { time: false }) : ''),
    stat('최저가보다', gap === null ? '–' : gap === 0 ? '지금이 최저가' : `${absWon(gap)}원 비쌈`, gap ? `+${((gap / st.minPrice) * 100).toFixed(1)}%` : ''),
    stat(`${rangeLabel} 평균`, D.data && D.data.avg ? won(D.data.avg) : '–', '시간 가중 평균'),
    stat('가격 변동', `${st.changes}회`, st.firstPrice ? `처음 ${won(st.firstPrice)}` : ''),
    stat('마지막 확인', ago(w.lastFoundAt), S.status ? `약 ${minutesText(cycleFor(w))}마다 확인` : ''));
}

// "지금 사도 될까?" — 평소 가격(최근 90일 평균)·30일 최저가와 지금 가격을 견준다
function renderVerdict() {
  const D = S.detail; const w = D.w; const E = D.els;
  const st = stats(w);
  const ps = psOf(w);
  const v = verdict(st.price, ps);
  E.verdict.hidden = !v;
  if (!v) return;
  const head = h('div', { class: 'v-q', text: '지금 사도 될까?' });
  if (v.level === 'young') {
    fill(E.verdict, head,
      h('p', { class: 'v-main', text: `⏳ 아직 기록이 짧아요 (추적 ${v.days + 1}일째)` }),
      h('p', { class: 'v-sub', text: `${MIN_DAYS}일 이상 가격을 지켜보면 평소 가격과 비교해 알려드려요.` }));
    return;
  }
  const full30 = v.days >= LOW_DAYS;
  const lowAll = st.atLow;
  let main; let sub; let cls = v.level;
  if (lowAll) { main = '👍 추적한 뒤로 가장 싼 가격이에요'; sub = '살 생각이 있었다면 지금이 좋은 때예요.'; cls = 'cheap'; } else if (v.atLow30) { main = '👍 최근 30일 중 가장 싼 가격이에요'; sub = '살 생각이 있었다면 지금이 좋은 때예요.'; cls = 'cheap'; } else if (v.level === 'cheap') { main = `🙂 평소보다 ${-v.pct}% 싸요`; sub = '평소 가격보다 싸게 살 수 있어요.'; } else if (v.level === 'usual') { main = '😐 평소 가격이에요'; sub = '급하지 않다면 알림을 걸어 두고 기다려 보세요.'; } else { main = `🤔 평소보다 ${v.pct}% 비싸요`; sub = '조금 기다리면 내릴 수 있어요. 아래 알림 설정에서 "평소보다 5% 이상 쌀 때"를 골라 보세요.'; }
  // 30일(기록이 짧으면 추적한 동안) 최저~최고 막대 위에 지금 가격과 평소 가격
  const lo = Math.min(full30 ? ps.low30 : st.minPrice ?? st.price, st.price);
  const hi = Math.max(full30 ? ps.high30 : st.maxPrice ?? st.price, st.price);
  const pos = (x) => (hi > lo ? Math.max(0, Math.min(100, ((x - lo) / (hi - lo)) * 100)) : 50);
  const span = full30 ? '최근 30일' : '추적한 뒤로';
  const fact = (k, val, s2) => h('div', { class: 'v-fact' }, h('div', { class: 'k', text: k }), h('div', { class: 'v', text: val }), s2 ? h('div', { class: 's', text: s2 }) : null);
  fill(E.verdict, head,
    h('p', { class: `v-main ${cls}`, text: main }),
    h('p', { class: 'v-sub', text: sub }),
    h('div', { class: 'v-facts' },
      fact('평소 가격', won(roundUsual(ps.avg)), v.days >= USUAL_DAYS ? `최근 ${USUAL_DAYS}일 평균` : `추적한 ${v.days}일 평균`),
      fact('지금 가격', won(st.price), verdictText(v))),
    hi > lo ? h('div', { class: 'v-bar', role: 'img', 'aria-label': `${span} 최저 ${won(lo)}, 최고 ${won(hi)}, 지금 ${won(st.price)}` },
      // 평소 표시는 '지금' 글자와 겹치지 않을 때만 이름을 붙인다
      h('span', { class: `v-avg${Math.abs(pos(ps.avg) - pos(st.price)) >= 16 ? ' named' : ''}`, style: `left:${pos(ps.avg)}%` }), h('span', { class: 'v-now', style: `left:${pos(st.price)}%` })) : null,
    hi > lo ? h('div', { class: 'v-scale' }, h('span', { text: `${span} 최저 ${won(lo)}` }), h('span', { text: `최고 ${won(hi)}` })) : null,
    h('p', { class: 'fine', text: '와우·쿠폰 할인 전 판매가로 계산한 참고용 정보예요.' }));
}

function updateDetail(fit) {
  const D = S.detail;
  if (!D || !D.w) return;
  const w = D.w; const E = D.els;
  const st = stats(w);
  E.thumb.replaceWith(E.thumb = thumb(w.image, w.name, 'lg'));
  E.name.textContent = displayName(w);
  fill(E.badges, ...badgesFor(w, st));
  if (!D.hovering) renderHero();
  if (w.targetPrice && st.price) {
    const gap = st.price - w.targetPrice;
    E.targetInfo.textContent = gap <= 0 ? `🎯 목표가 ${won(w.targetPrice)} 도달!` : `🎯 목표가 ${won(w.targetPrice)}까지 ${absWon(gap)}원 (${((gap / st.price) * 100).toFixed(1)}%) 더 내려야 해요`;
    E.targetInfo.hidden = false;
  } else E.targetInfo.hidden = true;
  E.err.hidden = w.status !== 'not_found';
  E.err.textContent = w.status === 'not_found' ? '쿠팡 검색 결과에서 이 상품을 여러 번 찾지 못했어요. 하루에 한 번만 다시 찾아봐요. 판매가 끝났거나 이름이 바뀌었을 수 있어요.' : '';
  drawChart(fit);
  fill(E.buy, w.url ? buyLink(w.url, w.kind === 'keyword' ? '최저가 상품 쿠팡에서 구매하기' : '쿠팡에서 구매하기')
    : h('p', { class: 'fine center', text: w.kind === 'keyword' ? '다음 확인 때 최저가 상품의 구매 링크가 생겨요.' : '쿠팡 구매 링크를 만드는 중이에요. 잠시 후 다시 열어 주세요.' }),
  w.url && st.price !== null ? h('button', { class: 'btn ghost wide', type: 'button', text: '💬 친구에게 공유하기', onclick: () => shareWatch(w) }) : null,
  w.url ? disclosure() : null);
  renderVerdict();
  updateStats();
  if (document.activeElement !== E.target) E.target.value = w.targetPrice ? String(w.targetPrice) : '';
  E.targetClear.hidden = !w.targetPrice;
  for (const r of E.rules.querySelectorAll('input')) r.checked = r.value === (w.alertRule || (w.notifyDrop ? 'any' : 'off'));
  const loading = !Array.isArray(w.history); // 목록에서 막 넘어와 상세 정보를 아직 받지 못한 상태
  if (w.kind === 'keyword') {
    E.results.hidden = false;
    fill(E.results, h('h3', { text: '지금 검색 결과' }),
      (w.results && w.results.length)
        ? h('div', { class: 'items' }, ...w.results.map((it) => itemRow(it, [
          h('button', { class: 'btn small', type: 'button', text: '알림', onclick: () => addWatch({ kind: 'product', productId: it.productId, vendorItemId: it.vendorItemId, keyword: w.name }) }),
        ], { link: true })))
        : h('p', { class: 'muted', text: loading ? '불러오는 중…' : '다음 확인 때 검색 결과가 보여요.' }));
  } else E.results.hidden = true;
  const rows = (w.history || []).slice().reverse();
  fill(E.table,
    h('thead', null, h('tr', null, h('th', { text: '일시' }), h('th', { class: 'r', text: '가격' }), h('th', { class: 'r', text: '변동' }))),
    h('tbody', null, ...rows.slice(0, D.histLimit).map((pt, i) => {
      const prev = rows[i + 1];
      const diff = prev ? pt.p - prev.p : null;
      return h('tr', null, h('td', { text: fmtShort(pt.t) }), h('td', { class: 'r', text: won(pt.p) }),
        h('td', { class: `r ${diff === null ? 'flat' : dir(diff)}`, text: diff === null ? '처음' : diff === 0 ? '–' : `${arrow(diff)} ${absWon(diff)}` }));
    })));
  if (!rows.length) fill(E.table, h('caption', { class: 'muted', text: loading ? '불러오는 중…' : '아직 기록이 없어요.' }));
  E.more.hidden = rows.length <= D.histLimit;
  E.more.textContent = `더 보기 (${rows.length - D.histLimit}개 더)`;
}

async function saveWatch(patch) {
  const D = S.detail;
  try {
    const r = await api('PATCH', `/api/watches/${D.id}`, patch);
    D.w = { ...D.w, ...r.watch, history: D.w.history, results: D.w.results };
    const i = S.watches.findIndex((x) => x.id === D.id);
    if (i >= 0) S.watches[i] = { ...S.watches[i], targetPrice: D.w.targetPrice, notifyDrop: D.w.notifyDrop, alertRule: D.w.alertRule };
    updateDetail(false);
    if (patch.targetPrice !== undefined) toast(patch.targetPrice ? `목표가 ${won(Number(patch.targetPrice))}을 저장했어요.` : '목표가를 지웠어요.');
    if (patch.alertRule !== undefined) {
      const label = (RULES.find(([k]) => k === patch.alertRule) || [])[1];
      toast(patch.alertRule === 'off' ? '가격 알림을 껐어요. 목표가 알림은 그대로 와요.' : `이제 "${label}" 알려드려요.`);
    }
  } catch (e) { toast(e.message); }
}

async function removeWatch() {
  if (!confirm('이 알림과 가격 기록 보기를 삭제할까요?')) return;
  try {
    await api('DELETE', `/api/watches/${S.detail.id}`);
    S.watches = S.watches.filter((x) => x.id !== S.detail.id);
    location.hash = '#/';
  } catch (e) { toast(e.message); }
}

// ---------- 받은 알림 ----------
function alertNow(a) {
  if (a.status === 'not_found') return h('div', { class: 'anow err-box', text: '지금은 쿠팡 검색에서 안 보여요 (품절·판매 종료일 수 있어요)' });
  if (a.nowPrice === null) return h('div', { class: 'anow flat', text: '지금 가격을 확인하는 중이에요' });
  const diff = a.nowPrice - a.price;
  const rose = a.prevPrice !== null && a.prevPrice !== undefined && a.price > a.prevPrice; // 오름 알림이었는지
  if (diff === 0) return h('div', { class: `anow ${rose ? 'up' : 'down'}`, text: `지금도 ${won(a.nowPrice)}` });
  const word = diff < 0 ? (rose ? '다시 내렸어요' : '더 내렸어요') : (rose ? '더 올랐어요' : '다시 올랐어요');
  return h('div', { class: `anow ${dir(diff)}`, text: `지금 ${won(a.nowPrice)} · ${absWon(diff)}원 ${word}` });
}

function alertRow(a, isNew) {
  const name = a.kind === 'keyword' ? `‘${a.name}’ 최저가` : plainName(a.name) || '상품';
  const body = [
    thumb(a.image, name, 'sm'),
    h('div', { class: 'arow-main' },
      h('div', { class: 'arow-top' }, h('b', { class: 'alabel' }, a.label, isNew ? h('span', { class: 'new-tag', text: 'NEW' }) : null), h('span', { class: 'muted', text: ago(a.createdAt) })),
      h('div', { class: 'name small', text: name }),
      h('div', { class: 'aprice', text: `알림 때 ${won(a.price)}${a.prevPrice ? ` (${won(a.prevPrice)}에서)` : ''}` }),
      alertNow(a)),
  ];
  // 누르면 바로 쿠팡 구매 링크(파트너스)로, 오른쪽 '차트'는 이 앱의 가격 차트로
  const main = a.url ? h('a', { class: 'arow-link', ...buyAttrs(a.url), 'aria-label': `${name} 쿠팡에서 보기` }, ...body)
    : a.watchId ? h('a', { class: 'arow-link', href: `#/w/${a.watchId}` }, ...body) : h('div', { class: 'arow-link' }, ...body);
  return h('div', { class: `arow${isNew ? ' new' : ''}` }, main,
    a.watchId ? h('a', { class: 'chart-btn', href: `#/w/${a.watchId}`, 'aria-label': `${name} 가격 차트` }, chartIcon(), h('span', { text: '차트' })) : null);
}

async function showAlerts() {
  S.view = 'alerts';
  const list = h('section', { class: 'alist', 'aria-live': 'polite' }, h('p', { class: 'muted pad', text: '불러오는 중…' }));
  fill($('#view'),
    h('div', { class: 'page-head' }, h('h2', { text: '받은 알림' }),
      h('p', { class: 'fine', text: '최근 30일 동안 보낸 가격 알림이에요. 알림을 받은 뒤 가격이 다시 바뀌었는지 지금 가격도 함께 보여 드려요.' })),
    list,
    disclosure());
  let d;
  try { d = await api('GET', '/api/alerts'); } catch (e) { fill(list, h('p', { class: 'err-box pad', text: e.message })); return; }
  if (S.view !== 'alerts') return;
  if (S.user) S.user.unread = 0;
  renderBell();
  if (!d.alerts.length) {
    fill(list, h('div', { class: 'card empty' },
      h('div', { class: 'empty-icon', text: '🔔' }),
      h('h3', { text: '아직 받은 알림이 없어요' }),
      h('p', { text: '가격이 내리거나 목표가에 닿으면 여기에 모아 둘게요. 휴대폰 알림을 켜지 않아도 여기서 볼 수 있어요.' }),
      h('a', { class: 'btn ghost', href: '#/', text: '내 알림 목록 보기' })));
    return;
  }
  fill(list, ...d.alerts.map((a) => alertRow(a, a.createdAt > d.seenAt)));
}

// ---------- 특가 ----------
async function showDeals() {
  S.view = 'deals';
  const feeds = (S.config && S.config.feeds) || [{ key: 'goldbox', label: '오늘의 특가' }];
  const list = h('section', { class: 'grid', 'aria-live': 'polite' }, h('p', { class: 'muted pad', text: '불러오는 중…' }));
  const chips = h('div', { class: 'chips', role: 'tablist' }, ...feeds.map((f) => h('button', {
    class: 'chip', type: 'button', role: 'tab', 'aria-selected': String(f.key === S.feedKey), text: f.label,
    onclick: () => { S.feedKey = f.key; showDeals(); },
  })));
  fill($('#view'), chips,
    S.feedKey === 'drops' ? h('p', { class: 'price-note', text: `이 앱에서 여러 명이 추적하는 상품과 내 상품 중 평소(최근 ${USUAL_DAYS}일 평균)보다 많이 싸졌거나 최근에 크게 내린 상품이에요. 누가 추적하는지는 보이지 않아요.` }) : null,
    h('p', { class: 'price-note' }, `표시 가격은 ${PRICE_BASIS}예요. `, priceWhy()), h('p', { class: 'fine top', text: (S.config && S.config.disclosure) || '' }), list);
  let feed = S.feeds[S.feedKey];
  if (!feed || Date.now() - feed.loadedAt > 5 * 60 * 1000) {
    try { feed = { ...(await api('GET', `/api/feed?key=${encodeURIComponent(S.feedKey)}`)), loadedAt: Date.now() }; S.feeds[S.feedKey] = feed; } catch (e) { fill(list, h('p', { class: 'err-box pad', text: e.message })); return; }
  }
  if (S.view !== 'deals') return;
  if (!feed.items.length) { fill(list, h('p', { class: 'muted pad', text: feed.note || '아직 목록이 없어요.' })); return; }
  fill(list, ...feed.items.map((it) => dealCard(it, feed.key)));
  if (feed.fetchedAt) list.after(h('p', { class: 'muted center pad', text: `${ago(feed.fetchedAt)} 기준` }));
}

// ---------- 알림(푸시) ----------
function b64uToBytes(s) {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
const isIos = () => isIosDevice({ ua: navigator.userAgent, platform: navigator.platform, touchPoints: navigator.maxTouchPoints });
const standalone = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

async function swReady() {
  if (!('serviceWorker' in navigator)) return null;
  return Promise.race([navigator.serviceWorker.ready, new Promise((r) => setTimeout(() => r(null), 4000))]);
}

async function refreshPush() {
  if (!S.config || !S.config.push || !S.config.vapidPublicKey) { S.push = 'unconfigured'; return; }
  const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (!supported) { S.push = isIos() && !standalone() ? 'ios-install' : 'unsupported'; return; }
  if (Notification.permission === 'denied') { S.push = 'denied'; return; }
  const reg = await swReady();
  const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
  S.push = sub ? 'on' : 'off';
  if (sub) api('POST', '/api/push/subscribe', sub.toJSON()).catch(() => {}); // 서버 쪽 정보를 최신으로
}

async function enablePush() {
  try {
    if (S.push === 'ios-install') { toast('홈 화면에 추가한 앱에서 알림을 켤 수 있어요.'); return; }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') { S.push = perm === 'denied' ? 'denied' : 'off'; rerender(); toast('알림이 허용되지 않았어요.'); return; }
    const reg = await swReady();
    if (!reg) throw new Error('알림 준비에 실패했어요. 새로고침 후 다시 시도해 주세요.');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(S.config.vapidPublicKey) });
    await api('POST', '/api/push/subscribe', sub.toJSON());
    S.push = 'on';
    toast('알림을 켰어요. 가격이 내리면 알려드릴게요.');
    await loadMe();
  } catch (e) { toast(e.message || '알림을 켜지 못했어요.'); }
}

async function disablePush() {
  try {
    const reg = await swReady();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) { await api('POST', '/api/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    S.push = 'off';
    toast('이 기기의 알림을 껐어요.');
    await loadMe();
  } catch (e) { toast(e.message); }
}

// 시험 알림: 알림 서비스(애플·구글)가 받았는지까지 알려 준다
async function testPushNow() {
  try {
    const r = await api('POST', '/api/push/test', {});
    if (!r.devices) toast('이 기기가 알림 받을 곳으로 등록돼 있지 않아요. \'이 기기 알림 끄기\'를 누른 뒤 다시 켜 주세요.', { ms: 7000 });
    else if (r.sent) toast('테스트 알림을 보냈어요. 몇 초 안에 안 오면 휴대폰 설정 → 알림에서 이 앱이 허용돼 있는지 확인해 주세요.', { ms: 7000 });
    else toast(`알림 서비스가 받지 않았어요 (코드 ${r.codes.join(', ')}). '이 기기 알림 끄기'를 누른 뒤 다시 켜 주세요.`, { ms: 7000 });
  } catch (e) { toast(e.message); }
}

// ---------- 설정 ----------
function showSettings() {
  S.view = 'settings';
  const where = installWhere();
  const canInstall = Boolean(where) && where !== 'installed';
  const pushLine = {
    on: '켜져 있어요', off: '꺼져 있어요', denied: '휴대폰 설정에서 차단돼 있어요', 'ios-install': '홈 화면에 추가한 앱에서 켤 수 있어요',
    unsupported: '이 브라우저는 알림을 지원하지 않아요', unconfigured: '운영자가 아직 알림을 설정하지 않았어요', unknown: '확인 중',
  }[S.push];
  const night = h('input', { type: 'checkbox' });
  night.checked = Boolean(S.user && S.user.nightOk);
  night.addEventListener('change', async () => { try { await api('PATCH', '/api/me', { nightOk: night.checked }); S.user.nightOk = night.checked; toast(night.checked ? '밤에도 바로 알려드릴게요.' : '밤 알림은 아침 8시에 모아서 보내요.'); } catch (e) { toast(e.message); } });
  // 모든 상품의 알림 규칙을 한 번에 (앞으로 추가하는 상품에도 적용)
  const allRule = (S.user && S.user.alertRule) || 'any';
  const ruleBox = h('div', { class: 'opts', role: 'radiogroup', 'aria-label': '모든 상품 가격 알림' },
    ...RULES.map(([k, label]) => {
      const input = h('input', { type: 'radio', name: 'all-rule', value: k });
      input.checked = k === allRule;
      input.addEventListener('change', async () => {
        try {
          const r = await api('PATCH', '/api/me', { alertRule: k });
          toast(k === 'off' ? '모든 상품의 가격 알림을 껐어요. 목표가 알림은 그대로 와요.' : `${r.updated ? `상품 ${r.updated}개 모두` : '모든 상품'} "${label}" 알려드려요.`, { ms: 4000 });
          await loadMe();
        } catch (e) { toast(e.message); showSettings(); }
      });
      return h('label', { class: 'opt' }, input, h('span', { text: label }));
    }));
  const codeBox = h('code', { class: 'code', text: '••••••••' });
  fill($('#view'),
    S.user && S.user.admin ? visitorsCard() : null,
    chatCard(),
    h('section', { class: 'card section' },
      h('h3', { text: '알림' }),
      h('p', null, '상태: ', h('b', { text: pushLine }), S.user && S.user.devices ? ` · 등록 기기 ${S.user.devices}대` : ''),
      h('div', { class: 'btn-row' },
        canInstall ? h('button', { class: S.push === 'ios-install' ? 'btn' : 'btn ghost', type: 'button', text: `📲 ${installButtonText(where)}`, onclick: () => startInstall(where) }) : null,
        S.push === 'off' ? h('button', { class: 'btn', type: 'button', text: '알림 켜기', onclick: async () => { await enablePush(); showSettings(); } }) : null,
        S.push === 'on' ? h('button', { class: 'btn ghost', type: 'button', text: '테스트 알림 보내기', onclick: testPushNow }) : null,
        S.push === 'on' ? h('button', { class: 'btn ghost', type: 'button', text: '이 기기 알림 끄기', onclick: async () => { await disablePush(); showSettings(); } }) : null),
      h('div', { class: 'sub-h', text: '가격 알림 (모든 상품)' }),
      ruleBox,
      h('p', { class: 'fine', text: '고르면 지금 있는 상품 모두와 앞으로 추가하는 상품에 적용돼요. 상품마다 따로 바꾸려면 상품의 차트 화면에서 고르세요.' }),
      h('label', { class: 'switch' }, night, '밤 9시~아침 8시에도 바로 받기'),
      h('p', { class: 'fine', text: '꺼 두면 밤사이 알림은 아침 8시 이후에 모아서 보내요.' }),
      isIos() && !standalone() ? h('p', { class: 'fine', text: '아이폰은 홈 화면에 추가한 앱(아이콘)으로 열어야 알림을 받을 수 있어요.' }) : null),
    h('section', { class: 'card section' },
      h('h3', { text: '내 기기 코드' }),
      h('p', { class: 'fine', text: '회원가입 없이 이 기기에 목록이 저장돼요. 다른 기기(또는 홈 화면 앱)로 옮기려면 이 코드를 그 기기에 입력하세요. 다른 사람에게 알려주지 마세요.' }),
      codeBox,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn ghost small', type: 'button', text: '코드 보기', onclick: () => { codeBox.textContent = S.token; } }),
        h('button', { class: 'btn ghost small', type: 'button', text: '복사', onclick: async () => { try { await navigator.clipboard.writeText(S.token); toast('복사했어요.'); } catch { codeBox.textContent = S.token; toast('코드를 길게 눌러 복사해 주세요.'); } } }),
        h('button', { class: 'btn ghost small', type: 'button', text: '다른 기기 코드 입력', onclick: enterCode }))),
    h('section', { class: 'card section' },
      h('h3', { text: '이 서비스' }),
      h('p', { class: 'fine', text: `${(S.config && S.config.appName) || '쿠팡 가격추적'}은 쿠팡이 운영하는 공식 서비스가 아니에요. 가격은 쿠팡 파트너스 API로 확인한 시점의 값이라 실제 결제 금액(쿠폰·카드 할인 등)과 다를 수 있어요.` }),
      S.config && S.config.mode === 'mock' ? h('p', { class: 'fine', text: '지금은 데모 모드예요 (가상 가격).' }) : null,
      h('div', { class: 'btn-row' }, h('button', { class: 'btn ghost small', type: 'button', text: '💬 친구에게 이 앱 알려주기', onclick: shareApp })),
      disclosure(),
      h('p', null, h('a', { href: '/privacy.html', text: '개인정보 처리방침' })),
      h('button', { class: 'btn danger small', type: 'button', text: '내 데이터 모두 삭제', onclick: deleteAll })));
}

// ---------- 방문자 수 (운영자만) ----------
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
// 'YYYY-MM-DD'(한국 날짜) → 월·일·요일
function dayParts(day) {
  const [y, mo, d] = day.split('-').map(Number);
  return { m: mo, d, wd: WEEK[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()] };
}
// 시각 → 한국 날짜·시 (기기 시간대와 상관없이)
const kstDayOf = (ms) => new Date(ms + 9 * HOUR).toISOString().slice(0, 10);
function kstWhen(ms) {
  const t = new Date(ms + 9 * HOUR);
  const hh = t.getUTCHours();
  return `${t.getUTCMonth() + 1}월 ${t.getUTCDate()}일 ${hh < 12 ? '오전' : '오후'} ${hh % 12 || 12}시`;
}

function visitorsCard() {
  const body = h('div', { class: 'vis' }, h('p', { class: 'muted', text: '불러오는 중…' }));
  api('GET', '/api/visitors')
    .then((d) => { if (body.isConnected) fill(body, visitorsBody(d)); })
    .catch((e) => { if (body.isConnected) fill(body, h('p', { class: 'muted', text: e.message || '방문자 수를 불러오지 못했어요.' })); });
  return h('section', { class: 'card section vis-card' },
    h('div', { class: 'vis-head' }, h('h3', { text: '📊 방문자 수' }), h('span', { class: 'vis-only', text: '운영자만 보여요' })),
    body);
}

function visitorsBody(d) {
  const tile = (label, n, sub) => h('div', { class: 'vis-tile' },
    h('span', { class: 'vis-label', text: label }),
    h('b', { class: 'vis-num', text: `${nf.format(n)}명` }),
    h('span', { class: 'vis-sub', text: sub }));
  const since = d.since ? dayParts(d.since) : null;
  const estimated = d.exactFrom && d.since && d.since < kstDayOf(d.exactFrom);
  return [
    h('div', { class: 'vis-tiles' },
      tile('오늘 방문자', d.today, `어제 ${nf.format(d.yesterday)}명`),
      tile('누적 방문자', d.total, since ? `${since.m}월 ${since.d}일부터` : '오늘부터')),
    visitorsChart(d.days),
    h('p', { class: 'fine', text: '앱을 연 사람(기기)을 한국 시간으로 하루에 한 번만 세요. 누적은 날마다 센 방문자를 모두 더한 수예요. 운영자 계정(지금 이 기기)은 세지 않아요.' }),
    estimated ? h('p', { class: 'fine', text: `${kstWhen(d.exactFrom)}부터 정확히 세고 있어요. 그 전은 남아 있는 기록(처음 온 날, 마지막으로 온 날)으로 어림한 값이라 실제보다 적을 수 있어요.` }) : null,
  ];
}

// 최근 7일 막대: 오늘은 진하게, 값은 오늘과 가장 많은 날만 적고 나머지는 누르면(올리면) 위에 보여 준다. 표로도 볼 수 있다
function visitorsChart(days) {
  const last = days.length - 1;
  const max = Math.max(1, ...days.map((x) => x.n));
  let peak = -1;
  days.forEach((x, i) => { if (x.n > 0 && (peak < 0 || x.n > days[peak].n)) peak = i; });
  const label = (x, i) => { const p = dayParts(x.day); return `${i === last ? '오늘' : `${p.m}월 ${p.d}일 (${p.wd})`} ${nf.format(x.n)}명`; };
  const readout = h('span', { class: 'vis-readout', 'aria-live': 'polite', text: label(days[last], last) });
  const cols = [];
  const pick = (i) => { readout.textContent = label(days[i], i); cols.forEach((c, j) => c.classList.toggle('on', j === i)); };
  days.forEach((x, i) => {
    const p = dayParts(x.day);
    const pct = x.n ? Math.max(4, Math.round((x.n / max) * 100)) : 0;
    const col = h('button', { type: 'button', class: `vis-col${i === last ? ' today' : ''}`, 'aria-label': `${p.m}월 ${p.d}일 ${p.wd}요일 ${x.n}명` },
      h('span', { class: 'vis-plot' },
        h('span', { class: 'vis-area' },
          i === last || i === peak ? h('span', { class: 'vis-val', style: `bottom:${pct}%`, text: nf.format(x.n) }) : null,
          pct ? h('i', { class: 'vis-bar', style: `height:${pct}%` }) : null)),
      h('span', { class: 'vis-day', text: i === last ? '오늘' : p.wd }));
    for (const ev of ['pointerenter', 'focus', 'click']) col.addEventListener(ev, () => pick(i));
    cols.push(col);
  });
  const chart = h('div', { class: 'vis-cols' }, cols);
  chart.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') pick(last); });
  const rows = days.map((x, i) => [x, i]).reverse().map(([x, i]) => {
    const p = dayParts(x.day);
    return h('tr', null, h('td', { text: `${p.m}월 ${p.d}일 (${p.wd})${i === last ? ' 오늘' : ''}` }), h('td', { class: 'r', text: `${nf.format(x.n)}명` }));
  });
  return h('div', { class: 'vis-chart' },
    h('div', { class: 'vis-chart-head' }, h('span', { class: 'vis-chart-title', text: '최근 7일' }), readout),
    chart,
    h('details', { class: 'vis-table' }, h('summary', { text: '날짜별 숫자 보기' }),
      h('table', null, h('thead', null, h('tr', null, h('th', { text: '날짜' }), h('th', { class: 'r', text: '방문자' }))), h('tbody', null, rows))));
}

async function enterCode() {
  const code = prompt('다른 기기에서 복사한 코드를 붙여넣으세요');
  if (!code) return;
  const t = code.trim();
  if (!/^[\w-]{20,100}$/.test(t)) { toast('코드 형식이 올바르지 않아요.'); return; }
  const old = S.token;
  S.token = t;
  try {
    await api('GET', '/api/me?lite=1', undefined, true);
    setPref('token', t);
    await loadMe();
    await refreshPush();
    toast('목록을 불러왔어요.');
    location.hash = '#/';
  } catch {
    S.token = old;
    toast('코드가 맞지 않아요.');
  }
}

async function deleteAll() {
  if (!confirm('내 알림과 기기 정보를 모두 지울까요? 되돌릴 수 없어요.')) return;
  try {
    await disablePush().catch(() => {});
    await api('DELETE', '/api/me');
    setPref('token', null);
    S.token = null;
    await newSession();
    await loadMe();
    toast('모두 지웠어요.');
    location.hash = '#/';
  } catch (e) { toast(e.message); }
}

// ---------- 문의·대화방 ----------
// 설정 화면의 카드에서 들어간다. 몇 초마다 새 글만 받아 오고(화면이 꺼져 있으면 쉼), 글이 없으면 점점 느리게 확인한다
const CHAT_FAST = 3000;
const CHAT_SLOW = 15000;
const C = { msgs: [], lastId: 0, delv: '', more: false, me: null, timer: 0, delay: CHAT_FAST, busy: false, els: null, draft: '', ro: null };

const chatSeen = () => Number(pref('chatSeen', '0')) || 0;
// 아래 메뉴 '설정'의 빨간 점: 마지막으로 본 뒤 대화방에 새 글이 있으면
function renderChatDot() {
  const dot = $('#chat-dot');
  if (!dot) return;
  const last = (S.user && S.user.chatLast) || 0;
  if (pref('chatSeen', null) === null) setPref('chatSeen', String(last)); // 이 기기에서 처음: 지난 글은 새 글로 치지 않는다
  const fresh = last > chatSeen() && S.view !== 'chat';
  dot.hidden = !fresh;
  const tab = dot.closest('a');
  if (tab) tab.setAttribute('aria-label', fresh ? '설정 (대화방에 새 글)' : '설정');
}
function markChatSeen(id) {
  if (id > chatSeen()) setPref('chatSeen', String(id));
  renderChatDot();
}

const opBadge = () => h('span', { class: 'op-badge', text: '운영자' });
const oneLine = (t) => String(t).replace(/\s+/g, ' ');
const hm = (t) => { const d = new Date(t); const hh = d.getHours(); return `${hh < 12 ? '오전' : '오후'} ${hh % 12 || 12}:${pad(d.getMinutes())}`; };
// 받침에 맞는 조사: ‘철수’로 / ‘민준’으로
function josaRo(w) {
  const c = w.charCodeAt(w.length - 1);
  if (c >= 0xac00 && c <= 0xd7a3) { const jong = (c - 0xac00) % 28; return jong === 0 || jong === 8 ? '로' : '으로'; }
  return '(으)로';
}

function chatCard() {
  const preview = h('div', { class: 'chat-peek' }, h('p', { class: 'muted', text: '불러오는 중…' }));
  const fresh = ((S.user && S.user.chatLast) || 0) > chatSeen();
  api('GET', '/api/chat?limit=3').then((d) => {
    if (!preview.isConnected) return;
    fill(preview, d.messages.length
      ? d.messages.map((x) => h('div', { class: 'peek' }, h('b', { text: x.nick }), x.admin ? opBadge() : null, h('span', { class: 'peek-text', text: oneLine(x.body) })))
      : h('p', { class: 'muted', text: '아직 글이 없어요. 첫 글을 남겨 주세요!' }));
  }).catch(() => fill(preview));
  return h('section', { class: 'card section chat-card' },
    h('div', { class: 'chat-card-head' }, h('h3', { text: '💬 문의·대화방' }), fresh ? h('span', { class: 'new-tag', text: 'NEW' }) : null),
    h('p', { class: 'fine top', text: '궁금한 점, 불편한 점, 바라는 기능을 자유롭게 남겨 주세요. 운영자가 보고 답해요. 다른 사용자와 이야기도 나눌 수 있어요.' }),
    preview,
    h('a', { class: 'btn wide', href: '#/chat', text: '대화방 들어가기' }));
}

async function showChat() {
  S.view = 'chat';
  clearTimeout(C.timer);
  Object.assign(C, { msgs: [], lastId: 0, delv: '', more: false, delay: CHAT_FAST, busy: false });
  const list = h('div', { class: 'chat-list', role: 'log', 'aria-label': '대화 내용' }, h('p', { class: 'muted pad center', text: '불러오는 중…' }));
  const older = h('button', { class: 'btn ghost small chat-older', type: 'button', text: '이전 대화 더 보기', hidden: true, onclick: loadOlder });
  const who = h('div', { class: 'chat-who' });
  const pill = h('button', { class: 'chat-pill', type: 'button', hidden: true, text: '새 글 보기 ↓', onclick: () => scrollChatEnd(true) });
  const composer = h('div', { class: 'composer' });
  C.els = { list, older, who, pill, composer, ta: null };
  fill($('#view'),
    h('div', { class: 'chat-head' },
      h('a', { class: 'chat-back', href: '#/settings', 'aria-label': '설정으로 돌아가기', text: '‹' }),
      h('div', { class: 'chat-title' }, h('h2', { text: '문의·대화방' }), who)),
    h('p', { class: 'chat-notice', text: '누구나 볼 수 있는 대화방이에요. 문의와 개선 의견은 운영자가 보고 답해요. 전화번호·주소 같은 개인정보는 올리지 마세요.' }),
    older, list, pill, composer);
  if (C.ro) C.ro.disconnect();
  if (window.ResizeObserver) {
    // 글쓰는 칸 높이만큼 아래 여백을 둔다 (마지막 글이 가려지지 않게)
    C.ro = new ResizeObserver(() => {
      const atEnd = nearEnd();
      document.documentElement.style.setProperty('--composer-h', `${composer.offsetHeight}px`);
      if (atEnd) window.scrollTo(0, document.documentElement.scrollHeight);
    });
    C.ro.observe(composer);
  }
  renderComposer();
  fitComposer();
  renderChatDot();
  try {
    const d = await api('GET', '/api/chat');
    if (S.view !== 'chat') return;
    applyChat(d, { initial: true });
  } catch (e) {
    fill(list, h('p', { class: 'err-box pad', text: e.message }));
  }
  scheduleChat();
}

function leaveChat() {
  clearTimeout(C.timer);
  if (C.ro) { C.ro.disconnect(); C.ro = null; }
  C.els = null;
}

function nearEnd() {
  const el = document.documentElement;
  return window.innerHeight + window.scrollY >= el.scrollHeight - 160;
}
function scrollChatEnd(smooth) {
  window.scrollTo({ top: document.documentElement.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  if (C.els) C.els.pill.hidden = true;
}
// 휴대폰 자판이 올라오면 글쓰는 칸을 자판 바로 위로 (자판이 화면을 가리기만 하는 브라우저용)
function fitComposer() {
  const vv = window.visualViewport;
  if (!vv || !C.els) return;
  const gap = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
  C.els.composer.style.bottom = gap > 1 ? `${gap}px` : '';
}

function scheduleChat(ms = C.delay) {
  clearTimeout(C.timer);
  if (S.view !== 'chat') return;
  C.timer = setTimeout(chatTick, ms);
}

async function chatTick() {
  if (S.view !== 'chat' || document.hidden || C.busy) return; // 화면이 다시 보이면 visibilitychange 에서 이어 간다
  C.busy = true;
  let next = C.delay;
  try {
    const d = await api('GET', `/api/chat?after=${C.lastId}&delv=${encodeURIComponent(C.delv)}`);
    if (S.view !== 'chat') return;
    applyChat(d);
    C.delay = d.messages.some((x) => !x.mine) ? CHAT_FAST : Math.min(CHAT_SLOW, Math.round(C.delay * 1.5));
    next = d.more ? 200 : C.delay;
  } catch {
    next = C.delay = Math.min(30000, C.delay * 2);
  } finally {
    C.busy = false;
  }
  scheduleChat(next);
}

function applyChat(d, { initial = false, older = false } = {}) {
  if (!C.els) return;
  const meChanged = JSON.stringify(C.me) !== JSON.stringify(d.me);
  C.me = d.me;
  if (d.delv !== undefined) C.delv = String(d.delv);
  let changed = initial;
  if (d.deleted && d.deleted.length) {
    const gone = new Set(d.deleted);
    const n = C.msgs.length;
    C.msgs = C.msgs.filter((x) => !gone.has(x.id));
    changed = changed || C.msgs.length !== n;
  }
  const known = new Set(C.msgs.map((x) => x.id));
  const fresh = d.messages.filter((x) => !known.has(x.id));
  if (fresh.length) { C.msgs.push(...fresh); C.msgs.sort((a, b) => a.id - b.id); changed = true; }
  if (initial || older) C.more = d.more; // 더 오래된 글이 있는지
  if (!older) for (const x of d.messages) if (x.id > C.lastId) C.lastId = x.id;
  if (initial) {
    renderChatList();
    scrollChatEnd(false);
  } else if (older) {
    const h0 = document.documentElement.scrollHeight;
    const y0 = window.scrollY;
    renderChatList();
    window.scrollTo(0, y0 + document.documentElement.scrollHeight - h0); // 읽던 자리를 그대로
  } else if (changed) {
    const atEnd = nearEnd();
    renderChatList();
    if (atEnd) scrollChatEnd(true);
    else if (fresh.some((x) => !x.mine)) C.els.pill.hidden = false;
  }
  if (meChanged || initial) renderComposer();
  C.els.older.hidden = !C.more;
  markChatSeen(C.lastId);
}

// @대화명 은 굵게 (글자는 모두 텍스트로만 넣는다)
function richText(body) {
  const out = [];
  let i = 0;
  for (const m of body.matchAll(MENTION_RE)) {
    if (m.index > i) out.push(body.slice(i, m.index));
    out.push(h('span', { class: 'mention', text: m[0] }));
    i = m.index + m[0].length;
  }
  if (i < body.length) out.push(body.slice(i));
  return out;
}

function msgEl(x, cont) {
  const canAct = x.mine || (C.me && C.me.admin);
  return h('div', { class: `msg${x.mine ? ' mine' : ''}${x.admin ? ' admin' : ''}${cont ? ' cont' : ''}`, 'data-id': String(x.id) },
    !x.mine && !cont ? h('button', { class: 'msg-who', type: 'button', title: '눌러서 이 사람 부르기', onclick: () => mention(x.nick) }, x.nick, x.admin ? opBadge() : null) : null,
    h('div', { class: 'msg-row' },
      h('div', { class: 'bubble' }, ...richText(x.body)),
      h('div', { class: 'msg-side' },
        canAct ? h('button', { class: 'msg-more', type: 'button', 'aria-label': '글 메뉴 (지우기)', text: '⋯', onclick: () => openMsgMenu(x) }) : null,
        h('time', { class: 'msg-time', datetime: new Date(x.at).toISOString(), text: hm(x.at) }))));
}

function renderChatList() {
  if (!C.els) return;
  if (!C.msgs.length) {
    fill(C.els.list, h('div', { class: 'chat-empty' }, h('div', { class: 'empty-icon', text: '💬' }),
      h('p', { text: '아직 글이 없어요. 궁금한 점이나 바라는 기능을 먼저 남겨 주세요!' })));
    return;
  }
  const out = [];
  let prev = null;
  for (const x of C.msgs) {
    const day = new Date(x.at).toDateString();
    const sameDay = prev && new Date(prev.at).toDateString() === day;
    if (!sameDay) out.push(h('div', { class: 'day-sep', role: 'separator', text: fmtDate(x.at, { time: false }) }));
    // 같은 사람이 3분 안에 이어 쓴 글은 이름을 한 번만
    const cont = sameDay && prev.nick === x.nick && prev.mine === x.mine && x.at - prev.at < 3 * 60 * 1000;
    out.push(msgEl(x, cont));
    prev = x;
  }
  fill(C.els.list, ...out);
}

function autoGrow(ta) {
  ta.style.height = 'auto';
  ta.style.height = `${Math.min(ta.scrollHeight + 2, 132)}px`;
}

function renderComposer() {
  if (!C.els) return;
  const { composer, who } = C.els;
  const me = C.me;
  fill(who, me
    ? [h('span', { text: '내 대화명' }), h('b', { text: me.nick }), me.admin ? opBadge() : null, me.muted ? null : h('button', { class: 'linkish', type: 'button', text: '바꾸기', onclick: openNickSheet })]
    : h('span', { text: '대화명을 정하면 글을 쓸 수 있어요' }));
  C.els.ta = null;
  if (me && me.muted) {
    fill(composer, h('div', { class: 'wrap composer-in' }, h('p', { class: 'composer-note', text: '운영자가 이 대화방에서 글쓰기를 막았어요.' })));
    return;
  }
  if (!me) {
    fill(composer, h('div', { class: 'wrap composer-in' }, h('button', { class: 'btn composer-start', type: 'button', text: '✏️ 대화명 정하고 글쓰기', onclick: openNickSheet })));
    return;
  }
  const ta = h('textarea', { class: 'composer-text', rows: '1', maxlength: String(MSG_MAX), placeholder: '문의나 의견을 남겨 주세요', 'aria-label': '보낼 글' });
  ta.value = C.draft;
  const send = h('button', { class: 'btn composer-send', type: 'submit', text: '보내기' });
  ta.addEventListener('input', () => { C.draft = ta.value; autoGrow(ta); });
  fill(composer, h('form', { class: 'wrap composer-in', onsubmit: (e) => { e.preventDefault(); sendChat(ta, send); } }, ta, send));
  C.els.ta = ta;
  autoGrow(ta);
}

async function sendChat(ta, btn) {
  const text = cleanMessage(ta.value);
  if (!text) { ta.focus(); return; }
  if (text.length > MSG_MAX) { toast(`한 번에 ${MSG_MAX}자까지 보낼 수 있어요.`); return; }
  btn.disabled = true;
  try {
    const r = await api('POST', '/api/chat', { text });
    ta.value = '';
    C.draft = '';
    autoGrow(ta);
    if (!C.msgs.some((x) => x.id === r.message.id)) C.msgs.push(r.message);
    C.msgs.sort((a, b) => a.id - b.id);
    renderChatList();
    scrollChatEnd(true);
    markChatSeen(r.message.id);
    C.delay = CHAT_FAST;
    scheduleChat(400); // 그사이 다른 사람이 쓴 글도 바로 받아 온다
    ta.focus();
  } catch (e) {
    if (e.data && e.data.needNick) { C.me = null; renderComposer(); openNickSheet(); return; }
    if (e.data && e.data.muted) { C.me = { ...(C.me || {}), muted: true }; renderComposer(); }
    toast(e.message);
  } finally {
    btn.disabled = false;
  }
}

// 이름을 누르면 글쓰는 칸에 @대화명 을 넣는다 (운영자가 이렇게 답하면 그 사람에게 알림이 간다)
function mention(nick) {
  const ta = C.els && C.els.ta;
  if (!ta) return;
  const tag = `@${nick} `;
  if (!ta.value.includes(tag)) ta.value = `${tag}${ta.value}`;
  C.draft = ta.value;
  autoGrow(ta);
  ta.focus();
  ta.setSelectionRange(ta.value.length, ta.value.length);
}

async function loadOlder() {
  const first = C.msgs[0];
  if (!first || !C.els) return;
  C.els.older.disabled = true;
  try {
    const d = await api('GET', `/api/chat?before=${first.id}`);
    if (S.view === 'chat') applyChat(d, { older: true });
  } catch (e) { toast(e.message); } finally { if (C.els) C.els.older.disabled = false; }
}

function openNickSheet() {
  openSheet((sheet, close) => {
    const cur = C.me ? C.me.nick : '';
    const rule = { admin: Boolean(C.me && C.me.admin) };
    const hint = `한글·영문·숫자 ${NICK_MIN}~${NICK_MAX}자 (띄어쓰기·기호 없이). 다른 사람과 같은 대화명은 쓸 수 없어요.`;
    const input = h('input', { class: 'input', type: 'text', maxlength: String(NICK_MAX), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', placeholder: '예: 알뜰쇼퍼', 'aria-label': '대화명', 'aria-describedby': 'nick-msg' });
    input.value = cur;
    const msg = h('p', { class: 'fine', id: 'nick-msg', 'aria-live': 'polite', text: hint });
    const ok = h('button', { class: 'btn wide', type: 'submit', text: cur ? '바꾸기' : '정하고 대화 시작하기' });
    const show = (text, bad) => { msg.textContent = text; msg.classList.toggle('err-text', bad); };
    input.addEventListener('input', () => { const p = input.value.trim() ? nickProblem(input.value, rule) : null; show(p || hint, Boolean(p)); });
    const form = h('form', { class: 'nick-form', onsubmit: async (e) => {
      e.preventDefault();
      const p = nickProblem(input.value, rule);
      if (p) { show(p, true); input.focus(); return; }
      ok.disabled = true;
      try {
        const r = await api('POST', '/api/chat/profile', { nick: input.value });
        C.me = r.me;
        await close();
        if (S.view === 'chat' && C.els) { renderComposer(); if (C.els.ta) C.els.ta.focus(); }
        toast(`대화명을 ‘${r.me.nick}’${josaRo(r.me.nick)} 정했어요.`);
      } catch (err) {
        show(err.message, true);
        ok.disabled = false;
        input.focus();
      }
    } }, input, msg, ok);
    add(sheet, sheetHead(cur ? '대화명 바꾸기' : '대화명 정하기', close),
      h('p', { text: cur ? '바꾼 대화명은 예전에 쓴 글에도 보여요. 하루에 3번까지 바꿀 수 있어요.' : '대화방에서 다른 사람에게 보일 이름이에요. 처음 한 번만 정하면 돼요.' }),
      form);
    setTimeout(() => input.focus(), 60);
  });
}

function removeMsgs(keep) {
  C.msgs = C.msgs.filter(keep);
  renderChatList();
}

function openMsgMenu(x) {
  const admin = Boolean(C.me && C.me.admin);
  openSheet((sheet, close) => {
    add(sheet, sheetHead(x.mine ? '내 글' : `${x.nick}님의 글`, close),
      h('p', { class: 'msg-quote', text: x.body.length > 160 ? `${x.body.slice(0, 160)}…` : x.body }),
      h('button', { class: 'btn ghost wide', type: 'button', text: '글 지우기', onclick: async () => {
        if (!confirm('이 글을 지울까요?')) return;
        try { await api('DELETE', `/api/chat/${x.id}`); } catch (e) { if (e.status !== 404) { toast(e.message); return; } }
        await close();
        removeMsgs((y) => y.id !== x.id);
        toast('글을 지웠어요.');
      } }),
      admin && !x.mine ? h('button', { class: 'btn danger wide', type: 'button', text: '이 사람 차단하기 (쓴 글 모두 지움)', onclick: async () => {
        if (!confirm(`${x.nick}님이 더는 글을 쓰지 못하게 막고, 지금까지 쓴 글을 모두 지울까요?`)) return;
        try {
          const r = await api('POST', `/api/chat/${x.id}/block`, {});
          await close();
          removeMsgs((y) => y.nick !== x.nick);
          toast(`${x.nick}님을 차단했어요 (글 ${r.removed}개 지움).`);
        } catch (e) { toast(e.message); }
      } }) : null);
  });
}

// ---------- 라우팅 ----------
function rerender() {
  if (S.view === 'home') showHome();
  else if (S.view === 'detail' && S.detail) {
    const fresh = S.watches.find((x) => x.id === S.detail.id);
    if (fresh && S.detail.w && fresh.changedAt !== S.detail.w.changedAt) showDetail(S.detail.id);
  } else if (S.view === 'settings') showSettings();
  // 대화방은 스스로 새 글을 받아 온다
}

function route() {
  const hash = location.hash || '#/';
  const m = hash.match(/^#\/w\/(\d+)/);
  const chat = hash.startsWith('#/chat');
  if (!chat) leaveChat();
  document.body.classList.toggle('chat-mode', chat);
  if (m) showDetail(Number(m[1]));
  else {
    leaveDetail();
    if (hash.startsWith('#/deals')) showDeals();
    else if (hash.startsWith('#/settings')) showSettings();
    else if (hash.startsWith('#/alerts')) showAlerts();
    else if (chat) showChat();
    else showHome();
  }
  const alerts = hash.startsWith('#/alerts');
  const tab = m ? 'home' : hash.startsWith('#/deals') ? 'deals' : hash.startsWith('#/settings') || chat ? 'settings' : alerts ? 'alerts' : 'home';
  for (const a of document.querySelectorAll('.tabbar a')) a.setAttribute('aria-current', a.dataset.tab === tab ? 'page' : 'false');
  $('#bell').setAttribute('aria-current', alerts ? 'page' : 'false');
  $('#fab').hidden = Boolean(m) || tab !== 'home';
}

// ---------- 시작 ----------
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  S.installEvent = e;
  if (S.onInstallReady) S.onInstallReady();
  if (S.view === 'home') showHome();
});
// 브라우저 메뉴로 설치해도 알 수 있다 (안드로이드 Chrome 등)
window.addEventListener('appinstalled', () => { S.installEvent = null; markInstalled(); rerender(); });
window.addEventListener('hashchange', route);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  poll();
  if (S.view === 'chat') { C.delay = CHAT_FAST; scheduleChat(0); }
});
window.addEventListener('scroll', () => { if (S.view === 'chat' && C.els && !C.els.pill.hidden && nearEnd()) C.els.pill.hidden = true; }, { passive: true });
if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitComposer);
  window.visualViewport.addEventListener('scroll', fitComposer);
}
$('#fab').addEventListener('click', () => openAdd());
$('#searchbar').addEventListener('click', () => openAdd());

(async () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    // 알림을 눌렀을 때 이미 열려 있는 앱 화면을 그 상품으로 옮긴다
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data && e.data.type === 'open' && typeof e.data.url === 'string' && e.data.url.startsWith('/')) {
        location.hash = new URL(e.data.url, location.origin).hash || '#/';
      }
    });
  }
  try {
    S.config = await api('GET', '/api/config');
    document.title = S.config.appName;
    $('#app-name').textContent = S.config.appName;
    S.token = pref('token', null);
    if (!S.token) await newSession();
    await loadMe();
  } catch (e) {
    fill($('#view'), h('div', { class: 'card empty' }, h('h3', { text: '서버에 연결하지 못했어요' }), h('p', { text: e.message }), h('button', { class: 'btn', type: 'button', text: '다시 시도', onclick: () => location.reload() })));
    return;
  }
  // 다른 앱의 "공유"로 들어온 경우 (안드로이드 설치 앱)
  if (location.pathname === '/share') {
    const q = new URLSearchParams(location.search);
    const shared = [q.get('title'), q.get('text'), q.get('url')].filter(Boolean).join(' ');
    history.replaceState(null, '', '/');
    route();
    if (shared) openAdd(shared, true);
  } else {
    route();
  }
  await refreshPush();
  if (S.view === 'home') showHome();
  // 카카오톡 등에서 'Safari로 열기'로 넘어온 경우: 홈 화면 추가 안내를 바로 띄운다
  if (new URLSearchParams(location.search).has('install')) {
    history.replaceState(null, '', `/${location.hash}`);
    openInstallGuide();
  }
  setInterval(poll, 180 * 1000); // 무료 플랜의 DB 읽기 한도를 아끼려고 3분마다 (화면이 보일 때만)
  setInterval(() => { if (S.view === 'home') renderStatusLine(); }, 30 * 1000);
})();
