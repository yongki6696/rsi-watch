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
export function installAgent() {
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
