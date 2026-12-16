/* RSIngTime · 청산 레이더 입구
   헤더의 방문자 수(오늘 · 누적)를 한 번 탭하면 청산 레이더(liq.js)가 열려요. 비밀번호는 없어요.
   레이더 파일은 처음 열 때 불러와요. 한 번 연 기기에서는 라이징타임이 켜져 있는 동안 바이낸스 청산을
   조용히 모아요 (레이더 설정에서 끌 수 있음). 라이징타임의 기존 코드와 저장값은 건드리지 않아요. */
(function () {
  'use strict';
  if (window.RSTLiqGate) return;

  var VER = '3';
  // 수집 서버 키: 이 파일과 함께 공개되는 값이라 비밀이 아니에요. 주소만 아는 아무 요청이나 받지 않게 하는 정도예요.
  // 서버에는 이 키의 SHA-256 해시(KEY_HASH)만 있어요. 바꿀 때는 여기와 서버의 KEY_HASH 를 함께 바꿔요.
  var SRV_KEY = 'baf58e7d4f9644e89ec4d20358760064237242aa11505a3f44f040043814a0ee';
  var K_ON = 'rst_liq_on', K_CFG = 'rst_liq_cfg';

  function ls(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
    } catch (e) {}
    return null;
  }
  // 비밀번호를 쓰던 때 남은 값 정리. 그때 잠금을 푼 기기는 '레이더를 연 적 있는 기기'로 이어 감
  if (ls('rst_liq_pass')) ls(K_ON, '1');
  ['rst_liq_pass', 'rst_liq_key', 'rst_liq_fail'].forEach(function (k) { if (ls(k) !== null) ls(k, null); });
  function opened() { return ls(K_ON) === '1'; }

  // ── 청산 레이더 모듈 지연 로드 ──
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
    ls(K_ON, '1');
    loadModule().then(function (m) { m.open(); }).catch(function () {
      if (typeof window.toast === 'function') window.toast('⚠️', '열지 못했어요', '인터넷 연결을 확인하고 다시 시도해 주세요', 'info');
    });
  }

  // ── 입구: 방문자 수 탭 ──
  // 글자가 작아서, 모양은 그대로 두고 보이지 않는 터치 영역만 넓힘 (옆 버튼과는 겹치지 않음)
  var st = document.createElement('style');
  st.textContent =
    'header .visitor-mini{position:relative;-webkit-user-select:none;user-select:none;-webkit-touch-callout:none;touch-action:manipulation}' +
    'header .visitor-mini::after{content:"";position:absolute;top:-12px;bottom:-12px;left:-10px;right:-6px}';
  document.head.appendChild(st);
  var box = document.querySelector('header .visitor-mini');
  if (box) box.addEventListener('click', openView);

  window.RSTLiqGate = {
    version: VER,
    key: function () { return SRV_KEY; }
  };

  // 레이더를 연 적 있는 기기: 라이징타임이 켜져 있는 동안 조용히 수집 (레이더 설정에서 끌 수 있음)
  if (opened()) {
    var bg = true;
    try { bg = (JSON.parse(ls(K_CFG) || '{}') || {}).bg !== false; } catch (e) {}
    if (bg) setTimeout(function () { loadModule().then(function (m) { m.start(); }).catch(function () {}); }, 1500);
  }
})();
