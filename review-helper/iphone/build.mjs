// 아이폰 사파리용 사용자 스크립트(naver-review.user.js) 만들기.
// lib/pure.js · lib/answers.js · lib/points.js · lib/draft.js · lib/agent.js · iphone/main.js 를 import/export 없이 한 파일로 묶는다.
//   만들기: npm run build:iphone   (또는 node iphone/build.mjs)
//   최신인지 확인만: node iphone/build.mjs --check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
export const OUT_PATH = path.join(HERE, 'naver-review.user.js');
// 사파리에서 이 주소를 열면 Userscripts 앱이 설치 화면을 띄우고, 같은 주소로 새 버전도 확인한다.
export const INSTALL_URL = 'https://raw.githubusercontent.com/yongki6696/rsi-watch/claude/loving-archimedes-5z10qm/review-helper/iphone/naver-review.user.js';

const PARTS = ['lib/pure.js', 'lib/answers.js', 'lib/points.js', 'lib/draft.js', 'lib/agent.js', 'iphone/main.js'];

/** 모듈 문법 빼기: import 줄은 지우고, export는 떼어 낸다. 남으면 멈춘다 (묶은 파일이 사파리에서 안 돌기 때문). */
function stripModule(src, name) {
  const out = src
    .replace(/^import\s[^;]*;[ \t]*\r?\n?/gm, '')
    .replace(/^export\s+(?=(?:async\s+)?function\b|const\b|let\b|class\b)/gm, '');
  if (/^\s*(import|export)\b/m.test(out)) throw new Error(`${name}: import/export를 다 지우지 못했어요`);
  return out.trimEnd();
}

export function buildUserscript() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const header = [
    '// ==UserScript==',
    '// @name         네이버 리뷰 도우미',
    '// @namespace    https://github.com/yongki6696/rsi-watch',
    `// @version      ${pkg.version}`,
    '// @description  네이버페이 결제내역에서 상품마다 별점만 고르면, 별점에 맞는 글을 써서 리뷰를 차례로 올려요.',
    '// @match        *://*.naver.com/*',
    '// @exclude      *://nid.naver.com/*',
    '// @run-at       document-end',
    '// @grant        GM.getValue',
    '// @grant        GM.setValue',
    '// @grant        GM.deleteValue',
    '// @grant        GM.setClipboard',
    `// @downloadURL  ${INSTALL_URL}`,
    `// @updateURL    ${INSTALL_URL}`,
    '// ==/UserScript==',
  ].join('\n');
  const body = PARTS.map((rel) => {
    let src = stripModule(fs.readFileSync(path.join(ROOT, rel), 'utf8'), rel);
    if (rel === 'iphone/main.js') {
      if (!src.includes("'__RH_VERSION__'")) throw new Error('main.js에 버전 자리가 없어요');
      src = src.replace("'__RH_VERSION__'", JSON.stringify(pkg.version));
    }
    return `// ---------------------------------------------------------------- ${rel}\n${src}`;
  }).join('\n\n');
  return `${header}\n\n// 이 파일은 iphone/build.mjs가 만든다. 고칠 때는 lib/·iphone/main.js를 고치고 다시 만든다.\n(function () {\n'use strict';\n\n${body}\n})();\n`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const src = buildUserscript();
  if (process.argv.includes('--check')) {
    const cur = fs.existsSync(OUT_PATH) ? fs.readFileSync(OUT_PATH, 'utf8') : '';
    if (cur !== src) {
      console.error('naver-review.user.js가 최신이 아니에요. npm run build:iphone 으로 다시 만들어 주세요.');
      process.exit(1);
    }
    console.log('naver-review.user.js는 최신이에요.');
  } else {
    fs.writeFileSync(OUT_PATH, src);
    console.log(`만들었어요: ${path.relative(process.cwd(), OUT_PATH)} (${(src.length / 1024).toFixed(1)} KB)`);
  }
}
