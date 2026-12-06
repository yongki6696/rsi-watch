// 아이폰 스크립트(iphone/naver-review.user.js): 묶은 파일이 최신인지, 사파리에서 읽히는 문법인지, 머리말이 맞는지 확인한다.
// 실제 화면에서의 동작은 e2e/iphone.mjs 가 가짜 모바일 화면으로 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { buildUserscript, OUT_PATH, INSTALL_URL } from '../iphone/build.mjs';

const SRC = buildUserscript();
const PKG = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const HEAD = SRC.slice(0, SRC.indexOf('// ==/UserScript=='));

test('아이폰 스크립트: 저장된 naver-review.user.js가 지금 코드로 만든 것과 같다 (고친 뒤 다시 만들었는지)', () => {
  assert.equal(fs.readFileSync(OUT_PATH, 'utf8'), SRC, 'npm run build:iphone 으로 다시 만들어 주세요');
});

test('아이폰 스크립트: 문법 오류 없이 읽히고, 모듈 문법·버전 자리가 남아 있지 않다', () => {
  assert.doesNotThrow(() => new vm.Script(SRC, { filename: 'naver-review.user.js' }));
  assert.doesNotMatch(SRC, /^\s*(import|export)\s/m);
  assert.doesNotMatch(SRC, /__RH_VERSION__/);
});

test('아이폰 스크립트: 머리말 (버전·적용 주소·권한·업데이트 주소)', () => {
  assert.match(HEAD, /^\/\/ ==UserScript==\n/);
  assert.ok(HEAD.includes(`// @version      ${PKG.version}\n`), 'package.json 버전과 같아야');
  assert.ok(HEAD.includes('// @match        *://*.naver.com/*\n'));
  assert.ok(HEAD.includes('// @exclude      *://nid.naver.com/*\n'), '로그인 화면에서는 돌지 않는다');
  for (const g of ['GM.getValue', 'GM.setValue', 'GM.deleteValue', 'GM.setClipboard']) assert.ok(HEAD.includes(`// @grant        ${g}\n`), g);
  assert.ok(HEAD.includes(`// @downloadURL  ${INSTALL_URL}\n`));
  assert.ok(HEAD.includes(`// @updateURL    ${INSTALL_URL}\n`));
  assert.match(INSTALL_URL, /^https:\/\/raw\.githubusercontent\.com\/[^/]+\/[^/]+\/.+\/review-helper\/iphone\/naver-review\.user\.js$/);
});

/** 브라우저 없이, 스크립트가 처음 읽힐 때 무엇을 하는지만 본다. */
function loadOn(hostname) {
  const ctx = {
    location: { hostname, href: `https://${hostname}/`, pathname: '/' },
    document: { readyState: 'complete', title: '', addEventListener() {}, querySelector: () => null, documentElement: {} },
    navigator: { userAgent: 'iPhone' },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    MutationObserver: class { observe() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    addEventListener() {},
    console,
  };
  ctx.window = ctx;
  ctx.top = ctx;
  vm.createContext(ctx);
  new vm.Script(SRC).runInContext(ctx);
  return ctx;
}

test('아이폰 스크립트: 쇼핑과 상관없는 네이버 화면(첫 화면·검색·뉴스·블로그·카페 등)에서는 아무것도 하지 않는다', () => {
  for (const h of ['www.naver.com', 'm.naver.com', 'search.naver.com', 'm.search.naver.com', 'n.news.naver.com', 'blog.naver.com', 'm.blog.naver.com', 'cafe.naver.com', 'map.naver.com', 'nid.naver.com']) {
    assert.equal(loadOn(h).__rhUserscript, undefined, h);
  }
  for (const h of ['pay.naver.com', 'new-m.pay.naver.com', 'order.pay.naver.com', 'smartstore.naver.com', 'm.smartstore.naver.com', 'shopping.naver.com', 'brand.naver.com']) {
    assert.equal(loadOn(h).__rhUserscript, PKG.version, h);
  }
});

test('아이폰 스크립트: 묶은 파일들끼리 맨 위 이름이 겹치지 않는다 (겹치면 뒤의 것이 앞의 것을 덮어 엉뚱하게 돈다)', () => {
  const names = [];
  for (const line of SRC.split('\n')) {
    const m = line.match(/^(?:const|let|var)\s+([A-Za-z_$][\w$]*)/) || line.match(/^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/);
    if (m) names.push(m[1]);
  }
  assert.deepEqual(names.filter((n, i) => names.indexOf(n) !== i), []);
  for (const n of ['norm', 'chooseAnswer', 'buildDraft', 'installAgent', 'driveQueue', 'driveCollect']) assert.ok(names.includes(n), n);
});
