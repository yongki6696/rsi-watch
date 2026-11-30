// 화면 켜짐 유지
//  1) Screen Wake Lock API (iPadOS 16.4 이상, 홈 화면 앱은 18.4 이상에서 안정적)
//  2) 지원하지 않으면 아주 작은 무음 영상을 반복 재생하는 방식(첫 터치 후 동작)
// 가장 확실한 방법은 iPad 설정 › 디스플레이 및 밝기 › 자동 잠금 › '안 함' 입니다.

export function createWake(base, onChange) {
  var lock = null;
  var video = null;
  var enabled = true;
  var state = 'idle'; // idle | locked | video | unsupported | failed

  function set(s) {
    if (state !== s) {
      state = s;
      if (onChange) onChange(s);
    }
  }

  function requestLock() {
    if (!enabled || document.visibilityState !== 'visible') return;
    if (lock && !lock.released) return;
    if (!('wakeLock' in navigator)) {
      if (!video || video.paused) set('unsupported');
      return;
    }
    navigator.wakeLock.request('screen').then(function (l) {
      lock = l;
      set('locked');
      l.addEventListener('release', function () {
        lock = null;
        if (state === 'locked') set('idle');
      });
    }).catch(function () {
      set(video && !video.paused ? 'video' : 'failed');
    });
  }

  function startVideo() {
    if (!enabled || (lock && !lock.released)) return;
    if (!video) {
      video = document.createElement('video');
      video.setAttribute('playsinline', '');
      video.setAttribute('muted', '');
      video.muted = true;
      video.loop = true;
      video.src = base + 'media/keepawake.mp4';
      video.style.cssText = 'position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0.01;pointer-events:none';
      document.body.appendChild(video);
    }
    var p = video.play();
    if (p && p.then) p.then(function () { if (state !== 'locked') set('video'); }).catch(function () {});
  }

  // 사용자가 화면을 처음 만졌을 때 (영상 재생·일부 브라우저의 Wake Lock은 터치가 필요)
  function onGesture() {
    requestLock();
    if (!('wakeLock' in navigator) || state === 'failed') startVideo();
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') {
      requestLock();
      if (video && enabled && state !== 'locked') startVideo();
    }
  });
  setInterval(requestLock, 60000);

  return {
    start: requestLock,
    onGesture: onGesture,
    setEnabled: function (on) {
      enabled = on;
      if (!on) {
        if (lock) lock.release().catch(function () {});
        lock = null;
        if (video) video.pause();
        set('idle');
      } else {
        requestLock();
      }
    },
    state: function () { return state; }
  };
}
