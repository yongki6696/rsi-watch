/* RSIngTime · 비공개 입장
   로고(RSIngTime)를 3초 안에 5번 탭하면 비밀번호 창이 열리고,
   맞으면 이 기기에서 청산 레이더(liq.js)를 열 수 있어요.
   비밀번호는 코드에 들어 있지 않고, 솔트를 넣은 PBKDF2 해시만 있어요.
   비밀번호가 맞으면 다른 솔트로 수집 서버용 키도 만들어 이 기기에만 저장해요 (서버에는 그 키의 해시만 있음). */
(function () {
  'use strict';
  if (window.RSTLiqGate) return;

  var VER = '2';
  var SALT = 'a66b12cbc285936b0cf5d9f182c3ef66';
  var ITER = 150000;
  var HASH = '96e14a4f7c519b2263605f03342bd5605a23a84feafa2fe833e72c09a5d8ff7f';
  var KSALT = '2a0141e2f4251f13c8e324720e309e37';   // 수집 서버 키용 (공개해도 되는 값)
  var K_OK = 'rst_liq_pass', K_KEY = 'rst_liq_key', K_FAIL = 'rst_liq_fail', K_CFG = 'rst_liq_cfg';
  var TAPS = 5, TAP_WINDOW = 3000, MAX_FAIL = 5, LOCK_MS = 5 * 60 * 1000, PIN_LEN = 6;

  function ls(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) {}
    return null;
  }
  function unlocked() { return ls(K_OK) === HASH; }
  function savedKey() { var k = ls(K_KEY); return k && /^[0-9a-f]{64}$/.test(k) ? k : null; }
  // 예전 버전에서 잠금을 푼 기기는 서버 키가 없어서, 비밀번호를 한 번 더 넣어야 열려요
  function ready() { return unlocked() && !!savedKey(); }

  // ── 청산 레이더 모듈 지연 로드 (잠금 해제된 기기에서만) ──
  var loading = null;
  function loadModule() {
    if (window.RSTLiq) return Promise.resolve(window.RSTLiq);
    if (loading) return loading;
    loading = new Promise(function (resolve, reject) {
      if (!document.getElementById('lq-css')) {
        var css = document.createElement('link');
        css.id = 'lq-css'; css.rel = 'stylesheet'; css.href = 'liq.css?v=' + VER;
        document.head.appendChild(css);
      }
      var s = document.createElement('script');
      s.src = 'liq.js?v=' + VER; s.async = true;
      s.onload = function () { if (window.RSTLiq) resolve(window.RSTLiq); else { loading = null; reject(new Error('load')); } };
      s.onerror = function () { loading = null; s.parentNode && s.parentNode.removeChild(s); reject(new Error('load')); };
      document.body.appendChild(s);
    });
    return loading;
  }
  function openView() {
    loadModule().then(function (m) { m.open(); }).catch(function () {
      if (typeof window.toast === 'function') window.toast('⚠️', '열지 못했어요', '인터넷 연결을 확인하고 다시 시도해 주세요', 'info');
    });
  }

  // ── 스타일 (비밀번호 창) ──
  var st = document.createElement('style');
  st.textContent =
    '.logo{touch-action:manipulation;-webkit-user-select:none;user-select:none}' +
    '.lqg-ov{position:fixed;inset:0;z-index:10050;display:flex;align-items:center;justify-content:center;padding:24px;' +
      'background:rgba(0,0,0,.78);-webkit-backdrop-filter:blur(8px);backdrop-filter:blur(8px);animation:lqgIn .18s ease}' +
    '@keyframes lqgIn{from{opacity:0}to{opacity:1}}' +
    '.lqg-card{position:relative;width:100%;max-width:300px;background:#111;border:1px solid #242424;border-radius:22px;' +
      'padding:28px 20px 20px;text-align:center;color:#fff;font-family:-apple-system,BlinkMacSystemFont,"Helvetica Neue",sans-serif}' +
    '.lqg-x{position:absolute;top:8px;right:8px;width:40px;height:40px;border:0;border-radius:12px;background:transparent;color:#8a8a8a;font-size:18px;cursor:pointer}' +
    '.lqg-lock{display:flex;justify-content:center}' +
    '.lqg-lock svg{width:26px;height:26px}' +
    '.lqg-dots{display:flex;justify-content:center;gap:14px;margin:18px 0 10px}' +
    '.lqg-dots i{width:12px;height:12px;border-radius:50%;border:1.5px solid #6b6b6b;transition:background .12s,border-color .12s}' +
    '.lqg-dots i.on{background:#fff;border-color:#fff}' +
    '.lqg-msg{min-height:18px;font-size:12px;color:#a0a0a0;margin-bottom:14px}' +
    '.lqg-msg.err{color:#ff8a8a}' +
    '.lqg-pad{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}' +
    '.lqg-pad button{height:56px;border:1px solid #242424;border-radius:16px;background:#181818;color:#fff;font-size:22px;font-weight:600;' +
      'font-family:inherit;cursor:pointer;touch-action:manipulation;-webkit-appearance:none;appearance:none}' +
    '.lqg-pad button:active{background:#2a2a2a}' +
    '.lqg-pad button:disabled{opacity:.35}' +
    '.lqg-pad .lqg-ghost{visibility:hidden}' +
    '.lqg-pad .lqg-del{font-size:18px;color:#a0a0a0}' +
    '.lqg-shake{animation:lqgShake .36s}' +
    '@keyframes lqgShake{0%,100%{transform:translateX(0)}20%{transform:translateX(-10px)}40%{transform:translateX(9px)}60%{transform:translateX(-6px)}80%{transform:translateX(4px)}}';
  document.head.appendChild(st);

  // ── 비밀번호 창 ──
  var ov = null, pin = '', busy = false;
  function failState() { try { return JSON.parse(ls(K_FAIL) || '{}') || {}; } catch (e) { return {}; } }
  function lockedFor() { var f = failState(); return f.until && f.until > Date.now() ? f.until - Date.now() : 0; }

  function showPin() {
    if (ov) return;
    pin = ''; busy = false;
    ov = document.createElement('div');
    ov.className = 'lqg-ov';
    ov.setAttribute('role', 'dialog'); ov.setAttribute('aria-modal', 'true'); ov.setAttribute('aria-label', '비밀번호 입력');
    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'];
    ov.innerHTML =
      '<div class="lqg-card">' +
        '<button class="lqg-x" type="button" aria-label="닫기">✕</button>' +
        '<div class="lqg-lock"><svg viewBox="0 0 24 24" fill="none" stroke="#a0a0a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
          '<rect x="4.5" y="10.5" width="15" height="10" rx="2.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/></svg></div>' +
        '<div class="lqg-dots" aria-hidden="true">' + new Array(PIN_LEN + 1).join('<i></i>') + '</div>' +
        '<div class="lqg-msg" aria-live="polite">비밀번호</div>' +
        '<div class="lqg-pad">' + keys.map(function (k) {
          if (!k) return '<button type="button" class="lqg-ghost" tabindex="-1" aria-hidden="true"></button>';
          if (k === 'del') return '<button type="button" class="lqg-del" data-k="del" aria-label="지우기">⌫</button>';
          return '<button type="button" data-k="' + k + '">' + k + '</button>';
        }).join('') + '</div>' +
      '</div>';
    document.body.appendChild(ov);
    var lastTouch = 0, shownAt = Date.now();
    function press(e) {
      var b = e.target.closest('button'); if (!b) return;
      if (e.type === 'touchend') { lastTouch = Date.now(); if (e.cancelable) e.preventDefault(); }
      else if (Date.now() - lastTouch < 600) return;
      if (b.classList.contains('lqg-x')) { hidePin(); return; }
      var k = b.getAttribute('data-k'); if (k) key(k);
    }
    ov.addEventListener('touchend', press, { passive: false });
    ov.addEventListener('click', function (e) {
      if (e.target === ov) { if (Date.now() - shownAt > 500) hidePin(); return; }  // 여는 순간의 클릭은 무시
      press(e);
    });
    document.addEventListener('keydown', onKey);
    var wait = lockedFor();
    if (wait) msg('너무 많이 틀렸어요. ' + Math.ceil(wait / 60000) + '분 뒤에 다시 해 주세요', true);
  }
  function hidePin() {
    if (!ov) return;
    document.removeEventListener('keydown', onKey);
    ov.parentNode && ov.parentNode.removeChild(ov);
    ov = null; pin = '';
  }
  function onKey(e) {
    if (!ov) return;
    if (e.key === 'Escape') { hidePin(); return; }
    if (e.key === 'Backspace') { key('del'); e.preventDefault(); return; }
    if (/^[0-9]$/.test(e.key)) { key(e.key); e.preventDefault(); }
  }
  function msg(t, err) {
    if (!ov) return;
    var m = ov.querySelector('.lqg-msg');
    m.textContent = t; m.classList.toggle('err', !!err);
  }
  function dots() {
    if (!ov) return;
    var ds = ov.querySelectorAll('.lqg-dots i');
    for (var i = 0; i < ds.length; i++) ds[i].classList.toggle('on', i < pin.length);
  }
  function key(k) {
    if (busy || !ov) return;
    var wait = lockedFor();
    if (wait) { msg('너무 많이 틀렸어요. ' + Math.ceil(wait / 60000) + '분 뒤에 다시 해 주세요', true); return; }
    if (k === 'del') { pin = pin.slice(0, -1); dots(); return; }
    if (pin.length >= PIN_LEN) return;
    pin += k; dots();
    if (pin.length === PIN_LEN) check(pin);
  }

  function hex(buf) {
    var b = new Uint8Array(buf), s = '';
    for (var i = 0; i < b.length; i++) s += ('0' + b[i].toString(16)).slice(-2);
    return s;
  }
  function fromHex(h) {
    var a = new Uint8Array(h.length / 2);
    for (var i = 0; i < a.length; i++) a[i] = parseInt(h.substr(i * 2, 2), 16);
    return a;
  }
  function derive(p, salt) {
    var c = window.crypto && window.crypto.subtle;
    if (!c || typeof TextEncoder === 'undefined') return Promise.reject(new Error('nosubtle'));
    return c.importKey('raw', new TextEncoder().encode(p), 'PBKDF2', false, ['deriveBits'])
      .then(function (k) { return c.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(salt || SALT), iterations: ITER }, k, 256); })
      .then(hex);
  }
  function check(p) {
    busy = true; msg('확인 중…');
    derive(p).then(function (h) {
      if (h === HASH) {
        return derive(p, KSALT).then(function (k) {
          busy = false;
          ls(K_OK, HASH); ls(K_KEY, k); ls(K_FAIL, null);
          hidePin(); openView();
        });
      }
      busy = false;
      var f = failState(), n = (f.n || 0) + 1;
      if (n >= MAX_FAIL) { ls(K_FAIL, JSON.stringify({ n: 0, until: Date.now() + LOCK_MS })); }
      else ls(K_FAIL, JSON.stringify({ n: n }));
      pin = ''; dots();
      var card = ov && ov.querySelector('.lqg-card');
      if (card) { card.classList.remove('lqg-shake'); void card.offsetWidth; card.classList.add('lqg-shake'); }
      if (n >= MAX_FAIL) msg('너무 많이 틀렸어요. 5분 뒤에 다시 해 주세요', true);
      else msg('틀렸어요 (' + n + '/' + MAX_FAIL + ')', true);
    }).catch(function () {
      busy = false; pin = ''; dots();
      msg('이 브라우저에서는 열 수 없어요 (https 필요)', true);
    });
  }

  // ── 비밀 제스처: 로고 5번 탭 ──
  var taps = [], lastTouch = 0;
  function onTap(e) {
    var t = Date.now();
    if (e.type === 'touchend') lastTouch = t;
    else if (t - lastTouch < 700) return; // 터치 뒤에 따라오는 click은 한 번만 셈
    taps = taps.filter(function (x) { return t - x < TAP_WINDOW; });
    taps.push(t);
    if (taps.length >= TAPS) {
      taps = [];
      // 5번째 탭 뒤에 따라오는 click이 방금 뜬 창(배경·닫기 버튼)을 눌러 바로 닫히지 않게 막음
      if (e.type === 'touchend' && e.cancelable) e.preventDefault();
      if (ready()) openView(); else showPin();
    }
  }
  var logo = document.querySelector('header .logo');
  if (logo) {
    logo.addEventListener('touchend', onTap, { passive: false });
    logo.addEventListener('click', onTap);
  }

  window.RSTLiqGate = {
    version: VER,
    unlocked: ready,
    key: function () { return ready() ? savedKey() : null; },
    lock: function () { ls(K_OK, null); ls(K_KEY, null); }
  };

  // 잠금 해제된 기기: 라이징타임이 켜져 있는 동안 조용히 수집 (설정에서 끌 수 있음)
  if (ready()) {
    var bg = true;
    try { bg = (JSON.parse(ls(K_CFG) || '{}') || {}).bg !== false; } catch (e) {}
    if (bg) setTimeout(function () { loadModule().then(function (m) { m.start(); }).catch(function () {}); }, 1500);
  }
})();
