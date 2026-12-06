import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { detectImage, sanitizeImage, stripJpeg, stripPng } from '../lib/images.js';

const seg = (marker, payload) => {
  const p = Buffer.from(payload, 'latin1');
  const b = Buffer.alloc(4 + p.length);
  b[0] = 0xff;
  b[1] = marker;
  b.writeUInt16BE(p.length + 2, 2);
  p.copy(b, 4);
  return b;
};

// 실제로 그림이 들어 있지는 않지만 마커 구조는 JPEG와 같은 데이터
function fakeJpeg() {
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    seg(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
    seg(0xe1, 'Exif\0\0GPS-SECRET-37.5665,126.9780'),
    seg(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>camera-serial-1234</x:xmpmeta>'),
    seg(0xe2, 'ICC_PROFILE\0\x01\x01color'),
    seg(0xed, 'Photoshop 3.0\0IPTC-CITY-Seoul'),
    seg(0xfe, 'comment: my house'),
    seg(0xdb, 'quant-table'),
    seg(0xc0, 'frame'),
    seg(0xda, 'scan-header'),
    Buffer.from('SCANDATA\xff\x00MORE', 'latin1'),
    Buffer.from([0xff, 0xd9]),
  ]);
}

function chunk(type, data) {
  const d = Buffer.from(data);
  const b = Buffer.alloc(12 + d.length);
  b.writeUInt32BE(d.length, 0);
  b.write(type, 4, 'latin1');
  d.copy(b, 8);
  b.writeUInt32BE(0, 8 + d.length); // CRC는 이 검사에서 쓰지 않는다
  return b;
}

function fakePng() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('tEXt', 'Comment\0GPS-SECRET'),
    chunk('eXIf', 'MM\0*GPS-SECRET'),
    chunk('IDAT', zlib.deflateSync(Buffer.from([0, 255, 0, 0]))),
    chunk('tIME', '1234567'),
    chunk('IEND', ''),
  ]);
}

test('형식 알아보기', () => {
  assert.equal(detectImage(fakeJpeg()), 'jpg');
  assert.equal(detectImage(fakePng()), 'png');
  assert.equal(detectImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1')), 'webp');
  assert.equal(detectImage(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1')), 'heic');
  assert.equal(detectImage(Buffer.from('hello world!')), null);
});

test('JPEG: 위치·기기·주석 정보는 빼고 그림과 색 정보는 남긴다', () => {
  const src = fakeJpeg();
  const out = stripJpeg(src);
  const s = out.toString('latin1');
  assert.ok(!s.includes('GPS-SECRET'));
  assert.ok(!s.includes('camera-serial'));
  assert.ok(!s.includes('IPTC-CITY'));
  assert.ok(!s.includes('my house'));
  assert.ok(s.includes('JFIF'));
  assert.ok(s.includes('ICC_PROFILE'));
  assert.ok(s.includes('quant-table') && s.includes('frame') && s.includes('SCANDATA\xff\x00MORE'));
  assert.equal(out[0], 0xff);
  assert.equal(out[1], 0xd8);
  assert.equal(out[out.length - 2], 0xff);
  assert.equal(out[out.length - 1], 0xd9);
});

test('PNG: 글자·EXIF·시간 조각은 빼고 그림 조각은 남긴다', () => {
  const out = stripPng(fakePng()).toString('latin1');
  assert.ok(!out.includes('GPS-SECRET'));
  assert.ok(!out.includes('tIME'));
  assert.ok(out.includes('IHDR') && out.includes('IDAT') && out.includes('IEND'));
});

test('sanitizeImage: 받을 수 없는 형식은 알아듣기 쉬운 말로 거절', () => {
  assert.equal(sanitizeImage(fakeJpeg()).ext, 'jpg');
  assert.equal(sanitizeImage(fakePng()).ext, 'png');
  assert.throws(() => sanitizeImage(Buffer.from('\0\0\0\x18ftypheic\0\0\0\0', 'latin1')), /HEIC/);
  assert.throws(() => sanitizeImage(Buffer.from('GIF89a......')), /JPG나 PNG/);
  assert.throws(() => sanitizeImage(Buffer.from('not an image')), /JPG나 PNG/);
  assert.throws(() => sanitizeImage(Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff])), /읽지 못했어요/);
});
