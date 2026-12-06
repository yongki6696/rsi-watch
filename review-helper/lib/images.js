// 올린 사진에서 위치(GPS)·촬영 기기 같은 숨은 정보를 지운다.
// 화면(브라우저)에서 이미 줄여서 새로 저장한 JPEG가 오는 게 보통이지만, 혹시 몰라 서버에서도 한 번 더 지운다.
import { AppError } from './util.js';

const bad = (msg = '사진 파일을 읽지 못했어요. JPG나 PNG 사진을 올려 주세요.') => new AppError('bad_image', msg);

export function detectImage(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf.readUInt32BE(0) === 0x89504e47 && buf.readUInt32BE(4) === 0x0d0a1a0a) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (buf.length >= 4 && buf.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp' && /^(heic|heix|hevc|mif1|msf1|avif)$/.test(buf.toString('latin1', 8, 12))) return 'heic';
  return null;
}

/** JPEG: APP1(Exif·XMP)~APP15, 주석(COM)을 뺀다. 색 정보(APP2 ICC, APP14 Adobe)는 남긴다. */
export function stripJpeg(buf) {
  const out = [buf.subarray(0, 2)];
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw bad();
    let j = i + 1;
    while (j < buf.length && buf[j] === 0xff) j++; // 채움 바이트
    if (j >= buf.length) throw bad();
    const marker = buf[j];
    const start = j - 1;
    if (marker === 0xda) { // SOS: 여기부터는 그림 데이터
      out.push(buf.subarray(start));
      return Buffer.concat(out);
    }
    if (marker === 0xd9) { out.push(buf.subarray(start, j + 1)); return Buffer.concat(out); }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { out.push(buf.subarray(start, j + 1)); i = j + 1; continue; }
    if (j + 3 > buf.length) throw bad();
    const len = buf.readUInt16BE(j + 1);
    const end = j + 1 + len;
    if (len < 2 || end > buf.length) throw bad();
    const seg = buf.subarray(start, end);
    const id = buf.toString('latin1', j + 3, Math.min(end, j + 3 + 12));
    const isMeta = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    const keep = !isMeta || (marker === 0xe2 && id.startsWith('ICC_PROFILE')) || (marker === 0xee && id.startsWith('Adobe'));
    if (keep) out.push(seg);
    i = end;
  }
  throw bad();
}

const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'pHYs', 'acTL', 'fcTL', 'fdAT']);

/** PNG: 그림에 필요한 조각만 남긴다 (eXIf, tEXt, iTXt, zTXt, tIME 등은 뺀다). */
export function stripPng(buf) {
  const out = [buf.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const end = i + 12 + len;
    if (end > buf.length) throw bad();
    if (PNG_KEEP.has(type)) out.push(buf.subarray(i, end));
    i = end;
    if (type === 'IEND') return Buffer.concat(out);
  }
  throw bad();
}

/**
 * @param {Buffer} buf
 * @returns {{buf:Buffer, ext:'jpg'|'png'}}
 */
export function sanitizeImage(buf) {
  const kind = detectImage(buf);
  if (kind === 'jpg') return { buf: stripJpeg(buf), ext: 'jpg' };
  if (kind === 'png') return { buf: stripPng(buf), ext: 'png' };
  if (kind === 'heic') throw bad('이 브라우저가 아이폰 사진(HEIC)을 변환하지 못했어요. 휴대폰에서 바로 올리거나 JPG로 바꿔서 올려 주세요.');
  if (kind) throw bad('이 사진 형식은 변환하지 못했어요. JPG나 PNG 사진을 올려 주세요.');
  throw bad();
}
