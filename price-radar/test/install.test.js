// 홈 화면에 추가 (public/install.js): 휴대폰·브라우저마다 맞는 방법을 고르는지
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installPlatform, openOutsideUrl, androidBrowser, isIosDevice } from '../public/install.js';

const UA = {
  iphoneSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneKakao: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 KAKAOTALK 10.8.5',
  iphoneNaver: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 NAVER(inapp; search; 2000; 12.6.3; 15PRO)',
  iphoneInstagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 334.0.4.32.98 (iPhone15,2; iOS 17_5; ko_KR; ko; scale=3.00; 1179x2556; 608720130)',
  iphoneWebView: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/126.0.6478.54 Mobile/15E148 Safari/604.1',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  androidChrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921N) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/25.0 Chrome/121.0.0.0 Mobile Safari/537.36',
  firefox: 'Mozilla/5.0 (Android 14; Mobile; rv:127.0) Gecko/127.0 Firefox/127.0',
  androidKakao: 'Mozilla/5.0 (Linux; Android 14; SM-S921N Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36;KAKAOTALK 2410850',
  androidFacebook: 'Mozilla/5.0 (Linux; Android 14; SM-S921N Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/125.0.6422.165 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/468.0.0.55.105;]',
  androidWebView: 'Mozilla/5.0 (Linux; Android 13; SM-A536N Build/TP1A.220624.014; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36',
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
};
const where = (ua, more = {}) => installPlatform({ ua, ...more });

test('홈 화면 추가: 아이폰은 Safari 안내, 다른 브라우저는 따로, 앱 안 브라우저는 밖으로', () => {
  assert.equal(where(UA.iphoneSafari), 'ios');
  assert.equal(where(UA.iphoneChrome), 'ios-other');
  assert.equal(where(UA.iphoneKakao), 'kakao');
  assert.equal(where(UA.iphoneNaver), 'inapp');
  assert.equal(where(UA.iphoneInstagram), 'inapp');
  assert.equal(where(UA.iphoneWebView), 'inapp', "Safari/ 가 없는 아이폰 화면은 앱 안 브라우저");
  // 아이패드는 컴퓨터 Safari 처럼 보이지만 터치가 된다
  assert.equal(where(UA.macSafari, { platform: 'MacIntel', touchPoints: 5 }), 'ios');
  assert.equal(where(UA.macSafari, { platform: 'MacIntel', touchPoints: 0 }), null, '맥 컴퓨터에는 권하지 않는다');
});

test('홈 화면 추가: 안드로이드와 컴퓨터, 이미 설치한 경우', () => {
  assert.equal(where(UA.androidChrome), 'android');
  assert.equal(where(UA.samsung), 'android');
  assert.equal(where(UA.firefox), 'android');
  assert.equal(where(UA.androidKakao), 'kakao');
  assert.equal(where(UA.androidFacebook), 'inapp');
  assert.equal(where(UA.androidWebView), 'inapp');
  assert.equal(where(UA.windowsChrome), null, '컴퓨터는 브라우저가 설치를 제안할 때만');
  assert.equal(where(UA.windowsChrome, { canPrompt: true }), 'desktop');
  for (const ua of Object.values(UA)) assert.equal(where(ua, { standalone: true }), 'installed');
});

test('홈 화면 추가: 앱 안 브라우저에서 Safari·Chrome 으로 여는 주소', () => {
  const url = 'https://price-radar.example/?install=1';
  const kakao = 'kakaotalk://web/openExternal?url=https%3A%2F%2Fprice-radar.example%2F%3Finstall%3D1';
  assert.equal(openOutsideUrl(UA.iphoneKakao, url), kakao);
  assert.equal(openOutsideUrl(UA.androidKakao, url), kakao, '안드로이드 카카오톡도 같은 방법');
  assert.equal(openOutsideUrl(UA.androidFacebook, url),
    'intent://price-radar.example/?install=1#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=https%3A%2F%2Fprice-radar.example%2F%3Finstall%3D1;end');
  assert.equal(openOutsideUrl(UA.iphoneInstagram, url), null, '아이폰의 다른 앱은 메뉴로 안내');
});

test('홈 화면 추가: 안드로이드 브라우저 종류와 아이폰 판별', () => {
  assert.equal(androidBrowser(UA.androidChrome), 'chrome');
  assert.equal(androidBrowser(UA.samsung), 'samsung');
  assert.equal(androidBrowser(UA.firefox), 'firefox');
  assert.equal(isIosDevice({ ua: UA.iphoneKakao }), true);
  assert.equal(isIosDevice({ ua: UA.androidChrome }), false);
  assert.equal(isIosDevice({ ua: UA.macSafari, platform: 'MacIntel', touchPoints: 5 }), true);
});
