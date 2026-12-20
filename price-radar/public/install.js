// 홈 화면에 추가: 휴대폰과 브라우저마다 할 수 있는 방법이 다르다
//  - 안드로이드 Chrome·삼성 인터넷: 브라우저가 설치 창을 띄워 준다 (beforeinstallprompt)
//  - 아이폰: 애플이 자동 추가를 막아 두어서 Safari 공유 메뉴의 '홈 화면에 추가'를 안내한다
//  - 카카오톡 같은 앱 안 브라우저: 홈 화면 추가도 알림도 안 되므로 Safari·Chrome 으로 연다
// 화면(document)에 손대지 않는 순수 함수만 두어 Node 테스트로 확인한다.

const KAKAO = /KAKAOTALK/i;
// 앱 안에 들어 있는 브라우저: 네이버 앱, 인스타그램, 페이스북, 라인, 밴드, 다음, 안드로이드 WebView
const IN_APP = /NAVER\(inapp|Instagram|FBAN|FBAV|FB_IAB|\bLine\/|BAND\/|DaumApps|everytimeApp|; wv\)/i;
// 아이폰의 Safari 말고 다른 브라우저 (iOS 16.4 부터 공유 메뉴로 홈 화면에 추가할 수 있다)
const IOS_BROWSERS = /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|Whale|DuckDuckGo|YaBrowser/i;

export function isIosDevice({ ua = '', platform = '', touchPoints = 0 } = {}) {
  // 아이패드는 컴퓨터용 Safari 처럼 'Macintosh' 라고 알려 주므로 터치 지원으로 가린다
  return /iPhone|iPad|iPod/.test(ua) || (platform === 'MacIntel' && touchPoints > 1);
}

/**
 * 지금 화면에서 홈 화면에 추가하는 방법
 * @returns {'installed'|'kakao'|'inapp'|'ios'|'ios-other'|'android'|'desktop'|null}
 *   installed: 이미 홈 화면 앱으로 열려 있음 · null: 권하지 않음 (설치 제안이 없는 컴퓨터)
 */
export function installPlatform({ ua = '', platform = '', touchPoints = 0, standalone = false, canPrompt = false } = {}) {
  if (standalone) return 'installed';
  if (KAKAO.test(ua)) return 'kakao';
  if (IN_APP.test(ua)) return 'inapp';
  if (isIosDevice({ ua, platform, touchPoints })) {
    // 앱 안 브라우저(WKWebView)는 사용자 에이전트에 'Safari/' 가 없다
    if (!/Safari\//.test(ua)) return 'inapp';
    return IOS_BROWSERS.test(ua) ? 'ios-other' : 'ios';
  }
  if (/Android/i.test(ua)) return 'android';
  return canPrompt ? 'desktop' : null;
}

/** 안드로이드 브라우저 종류 (메뉴 위치가 달라서 안내 문구를 바꾼다) */
export function androidBrowser(ua = '') {
  if (/SamsungBrowser/i.test(ua)) return 'samsung';
  if (/Firefox\//i.test(ua)) return 'firefox';
  return 'chrome';
}

/**
 * 앱 안 브라우저에서 이 주소를 Safari·Chrome 으로 바로 여는 주소. 방법이 없으면 null
 *  - 카카오톡(아이폰·안드로이드): 카카오톡이 제공하는 '외부 브라우저로 열기' 주소
 *  - 안드로이드의 다른 앱: Chrome 을 여는 intent 주소 (Chrome 이 없으면 원래 주소로)
 *  - 아이폰의 다른 앱: 없음 → '⋯ → Safari로 열기'를 안내한다
 */
export function openOutsideUrl(ua = '', url) {
  if (KAKAO.test(ua)) return `kakaotalk://web/openExternal?url=${encodeURIComponent(url)}`;
  if (/Android/i.test(ua)) {
    const u = new URL(url);
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${u.protocol.slice(0, -1)};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`;
  }
  return null;
}
