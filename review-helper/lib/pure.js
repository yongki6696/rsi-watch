// 브라우저(아이폰 스크립트)에서도 그대로 쓰는 순수 함수들. import 없이 이 파일만으로 동작해야 한다.

export const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 시드가 같으면 같은 순서를 내는 작은 난수 생성기 (mulberry32). */
export function seededRandom(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
