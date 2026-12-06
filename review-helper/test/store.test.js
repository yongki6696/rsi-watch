import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, itemIdFor } from '../lib/store.js';

const tmpFile = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rh-store-')), 'db.json');
const T = (key, extra = {}) => ({ key, name: `상품 ${key}`, option: '', date: '2026.11.01', image: '', href: '', kind: '리뷰쓰기', ...extra });

test('처음 열면 6자리 PIN을 만들고 파일에 저장한다', () => {
  const f = tmpFile();
  const s = new Store(f).load();
  assert.match(s.pin, /^\d{6}$/);
  const again = new Store(f).load();
  assert.equal(again.pin, s.pin);
});

test('깨진 파일은 옆에 보관하고 새로 시작한다', () => {
  const f = tmpFile();
  fs.writeFileSync(f, '{not json');
  const s = new Store(f).load();
  assert.equal(s.items().length, 0);
  assert.ok(fs.readdirSync(path.dirname(f)).some((n) => n.startsWith('db.json.broken-')));
});

test('찾은 목록 반영: 새 항목 추가, 초안 유지, 안 보이면 gone', () => {
  const s = new Store(tmpFile()).load();
  let r = s.applyScan('naver', [T('a'), T('b')], 'https://example.com/list');
  assert.deepEqual(r, { added: 2, gone: 0, total: 2 });
  const idA = itemIdFor('naver', 'a');
  s.updateItem(idA, { draft: { rating: 4, memo: '좋아요' } });

  r = s.applyScan('naver', [T('a', { name: '새 이름' })], 'https://example.com/list');
  assert.deepEqual(r, { added: 0, gone: 1, total: 1 });
  assert.equal(s.getItem(idA).name, '새 이름');
  assert.equal(s.getItem(idA).draft.rating, 4);
  assert.equal(s.getItem(itemIdFor('naver', 'b')).status, 'gone');

  // 다시 보이면 되살아난다
  s.applyScan('naver', [T('a'), T('b')], 'https://example.com/list');
  assert.equal(s.getItem(itemIdFor('naver', 'b')).status, 'pending');

  // 지금 화면만 본 경우는 없어진 것으로 치지 않는다
  r = s.applyScan('naver', [T('a')], 'https://example.com/list?page=2', { markGone: false });
  assert.equal(r.gone, 0);
  assert.equal(s.getItem(itemIdFor('naver', 'b')).status, 'pending');
});

test('완료·건너뜀 항목은 목록에서 빠져도 그대로 둔다', () => {
  const s = new Store(tmpFile()).load();
  s.applyScan('naver', [T('x'), T('y')], '');
  const x = itemIdFor('naver', 'x');
  const y = itemIdFor('naver', 'y');
  s.updateItem(x, { status: 'done', postedAt: 1 });
  s.updateItem(y, { status: 'skipped' });
  s.applyScan('naver', [], '');
  assert.equal(s.getItem(x).status, 'done');
  assert.equal(s.getItem(y).status, 'skipped');
});

test('초안 값 검사: 별점 1~5, 길이 제한, 사진 10장', () => {
  const s = new Store(tmpFile()).load();
  s.applyScan('naver', [T('a')], '');
  const id = itemIdFor('naver', 'a');
  s.updateItem(id, { draft: { rating: 7, memo: 'm'.repeat(500), text: 't'.repeat(6000), summary: 's'.repeat(100), photos: Array.from({ length: 12 }, (_, i) => `p${i}`), tags: ['a', 'a', 'b'] } });
  const d = s.getItem(id).draft;
  assert.equal(d.rating, 0);
  assert.equal(d.memo.length, 300);
  assert.equal(d.text.length, 5000);
  assert.equal(d.summary.length, 60);
  assert.equal(d.photos.length, 10);
  assert.deepEqual(d.tags, ['a', 'b']);
  s.updateItem(id, { draft: { rating: 3 } });
  assert.equal(s.getItem(id).draft.rating, 3);
});

test('작업 중이던 항목은 다시 열면 pending으로 돌아온다', () => {
  const f = tmpFile();
  const s = new Store(f).load();
  s.applyScan('naver', [T('a')], '');
  s.updateItem(itemIdFor('naver', 'a'), { status: 'posting' });
  s.saveNow();
  const again = new Store(f).load();
  assert.equal(again.getItem(itemIdFor('naver', 'a')).status, 'pending');
});

test('설정 검사와 접속 토큰', () => {
  const s = new Store(tmpFile()).load();
  s.updateSettings({ preview: 'nope', scanMore: 99, listUrls: { naver: 'javascript:alert(1)', coupang: 'https://example.com/x' }, aiModel: 'bad model!' });
  assert.equal(s.settings.preview, 'uncertain');
  assert.equal(s.settings.scanMore, 10);
  assert.equal(s.settings.listUrls.naver, '');
  assert.equal('coupang' in s.settings.listUrls, false, '쿠팡 주소는 받지 않는다');
  assert.equal(s.settings.aiModel, 'claude-opus-5-5');

  s.addToken('tok-1');
  assert.ok(s.hasToken('tok-1'));
  assert.ok(!s.hasToken('tok-2'));
  assert.ok(!JSON.stringify(s.data).includes('tok-1'), '토큰은 해시로만 저장');
  const old = s.pin;
  const pin = s.resetPin();
  assert.match(pin, /^\d{6}$/);
  assert.ok(!s.hasToken('tok-1'), 'PIN을 바꾸면 토큰도 무효');
  assert.equal(typeof old, 'string');
});

test('예전 버전에서 쓰던 쿠팡 항목·설정·기록은 열 때 버린다', () => {
  const f = tmpFile();
  fs.writeFileSync(f, JSON.stringify({
    settings: { autoSubmit: false, scanCoupang: true, listUrls: { naver: 'https://example.com/n', coupang: 'https://example.com/c' } },
    items: {
      'naver-aaa': { platform: 'naver', key: 'a', name: '네이버 상품', status: 'pending' },
      'coupang-bbb': { platform: 'coupang', key: 'b', name: '쿠팡 상품', status: 'pending' },
    },
    history: [{ at: 1, platform: 'naver', name: '네이버 상품' }, { at: 2, platform: 'coupang', name: '쿠팡 상품' }],
    learned: { naver: 'https://example.com/n', coupang: 'https://example.com/c' },
    scans: { naver: { at: 1, count: 1 }, coupang: { at: 1, count: 0 } },
  }));
  const s = new Store(f).load();
  assert.deepEqual(s.items().map((i) => i.name), ['네이버 상품']);
  assert.equal(s.settings.autoSubmit, false, '네이버 설정은 그대로');
  assert.equal('scanCoupang' in s.settings, false);
  assert.deepEqual(s.settings.listUrls, { naver: 'https://example.com/n' });
  assert.deepEqual(s.data.history.map((h) => h.platform), ['naver']);
  assert.deepEqual(Object.keys(s.data.learned), ['naver']);
  assert.deepEqual(Object.keys(s.data.scans), ['naver']);
});
