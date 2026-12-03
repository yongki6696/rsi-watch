// 화면 켜짐 유지
//  1) Screen Wake Lock API (iPadOS 16.4 이상, 홈 화면 앱은 18.4 이상에서 안정적)
//  2) 지원하지 않으면 아주 작은 무음 영상을 반복 재생하는 방식(첫 터치 후 동작)
// 가장 확실한 방법은 iPad 설정 › 디스플레이 및 밝기 › 자동 잠금 › '안 함' 입니다.
//  · 영상은 처음 한 번만 받아 메모리(Blob)에서 반복 재생 → 2초마다 반복될 때 네트워크·저장소를 다시 거치지 않음
//  · 몇 시간씩 반복 재생하면 기기 안에 쌓이는 것이 있을 수 있어 30분마다 새 영상 요소로 바꿈

export function createWake(base, onChange) {
  var lock = null;
  var video = null;
  var videoUrl = null;
  var videoBorn = 0;
  var REFRESH = 30 * 60000;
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
      disposeVideo(); // 정식 방법이 되면 영상은 필요 없음
      set('locked');
      l.addEventListener('release', function () {
        lock = null;
        if (state === 'locked') set('idle');
      });
    }).catch(function () {
      set(video && !video.paused ? 'video' : 'failed');
    });
  }

  function getVideoUrl() {
    if (videoUrl) return Promise.resolve(videoUrl);
    return fetch(base + 'media/keepawake.mp4').then(function (r) {
      if (!r.ok) throw new Error('video');
      return r.blob();
    }).then(function (b) {
      videoUrl = URL.createObjectURL(b);
      return videoUrl;
    });
  }

  function disposeVideo() {
    if (!video) return;
    try {
      video.pause();
      video.removeAttribute('src');
      video.load(); // 재생기 자원을 바로 놓아 줌
    } catch (e) { /* 무시 */ }
    if (video.parentNode) video.parentNode.removeChild(video);
    video = null;
  }

  function startVideo() {
    if (!enabled || (lock && !lock.released)) return;
    if (video && Date.now() - videoBorn > REFRESH) disposeVideo();
    getVideoUrl().then(function (src) {
      if (!enabled || (lock && !lock.released)) return;
      if (!video) {
        video = document.createElement('video');
        video.setAttribute('playsinline', '');
        video.setAttribute('muted', '');
        video.muted = true;
        video.loop = true;
        video.style.cssText = 'position:fixed;left:-10px;top:-10px;width:1px;height:1px;opacity:0.01;pointer-events:none';
        video.src = src;
        document.body.appendChild(video);
        videoBorn = Date.now();
      }
      var p = video.play();
      if (p && p.then) p.then(function () { if (state !== 'locked') set('video'); }).catch(function () {});
    }).catch(function () { /* 영상을 못 받으면 그대로 (자동 잠금 '안 함' 안내 참고) */ });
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
  setInterval(function () {
    requestLock();
    // 영상 방식을 쓰는 중이면 30분마다 새 영상 요소로 교체
    if (video && enabled && Date.now() - videoBorn > REFRESH && document.visibilityState === 'visible') startVideo();
  }, 60000);

  return {
    start: requestLock,
    onGesture: onGesture,
    setEnabled: function (on) {
      enabled = on;
      if (!on) {
        if (lock) lock.release().catch(function () {});
        lock = null;
        disposeVideo();
        set('idle');
      } else {
        requestLock();
      }
    },
    state: function () { return state; }
  };
}
