// 테스트용 글꼴 대체: 개발 환경에서 Google Fonts에 접속하지 못할 때를 대비해,
// NOTO_DIR(@fontsource-variable/noto-sans-kr 패키지를 푼 폴더)이 있으면 같은 Noto Sans KR을 로컬 파일로 제공합니다.
// 없으면 빈 CSS로 응답해 시스템 글꼴로 그립니다.
import fs from 'node:fs';
import path from 'node:path';

export async function routeFonts(target) {
  const dir = process.env.NOTO_DIR;
  let css = '';
  if (dir && fs.existsSync(path.join(dir, 'wght.css'))) {
    css = fs.readFileSync(path.join(dir, 'wght.css'), 'utf8')
      .replace(/'Noto Sans KR Variable'/g, "'Noto Sans KR'")
      .replace(/url\(\.\/files\//g, 'url(https://fonts.gstatic.com/__local__/');
  }
  await target.route('https://fonts.googleapis.com/**', (r) => r.fulfill({ contentType: 'text/css', body: css }));
  await target.route('https://fonts.gstatic.com/**', (r) => {
    const name = path.basename(new URL(r.request().url()).pathname);
    const file = dir ? path.join(dir, 'files', name) : '';
    if (file && fs.existsSync(file)) {
      return r.fulfill({ contentType: 'font/woff2', body: fs.readFileSync(file), headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    return r.fulfill({ status: 404, body: '' });
  });
}
