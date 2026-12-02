// 실사 하늘 (WebGL, 외부 라이브러리 없음)
//  · 대기 산란(레일리·미 산란)을 실제 해의 고도로 계산 → 낮의 파란 하늘, 노을, 푸른 박명이 저절로 나옴
//  · 구름: 날씨의 구름 양(%)만큼 덮이고, 실제 풍향·풍속으로 흘러감. 노을이 지면 금빛으로 물듦
//  · 아래쪽은 바다 수평선: 하늘과 구름이 비치고 해·달 아래로 반짝이는 물결 길이 생김
//  · 밤: 실제 시각에 맞춰 도는 별, 실제 위상과 방향으로 빛나는 달, 흐린 밤엔 도시 불빛에 물든 구름
//  · 화면 가로 = 동쪽(왼쪽) → 남쪽(가운데) → 서쪽(오른쪽). 해가 실제 방위·고도 그대로 보입니다
// 하늘색은 해가 조금 움직였을 때만 다시 계산하고, 구름·바다는 낮은 해상도로, 별·해·달만 화면 해상도로 그려서
// 가볍고 또렷하게 동작합니다.

import { sunPosition, moonPosition, moonIllumination, gmstDeg } from './astro.js';

var RAD = Math.PI / 180;

var VERT = 'attribute vec2 aPos; varying vec2 vUv; void main(){ vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }';

// 1) 하늘색 표(LUT): 가로 = 해와의 방위각 차이(0~180°), 세로 = 바라보는 고도
var LUT_FRAG = [
  'precision highp float;',
  'varying vec2 vUv;',
  'uniform float uSunAlt;',
  'uniform float uExposure;',
  '#define PI 3.14159265',
  '#define I_STEPS 16',
  '#define J_STEPS 6',
  'const float RP = 6371e3;',
  'const float RA = 6471e3;',
  'const vec3 KR = vec3(5.5e-6, 13.0e-6, 22.4e-6);',
  'const float KM = 15e-6;',
  'const vec3 KO = vec3(0.65e-6, 1.881e-6, 0.085e-6);',
  'float ozone(float h) { return max(0.0, 1.0 - abs(h - 25000.0) / 15000.0); }',
  'const float G = 0.76;',
  'vec2 rsi(vec3 o, vec3 d, float r) {',
  '  float b = dot(o, d);',
  '  float c = dot(o, o) - r * r;',
  '  float h = b * b - c;',
  '  if (h < 0.0) return vec2(1e9, -1e9);',
  '  h = sqrt(h);',
  '  return vec2(-b - h, -b + h);',
  '}',
  'void main() {',
  '  float phi = vUv.x * PI;',
  '  float sinAlt = mix(-0.06, 1.0, vUv.y);',
  '  float cosAlt = sqrt(max(1.0 - sinAlt * sinAlt, 0.0));',
  '  vec3 rd = vec3(sin(phi) * cosAlt, sinAlt, cos(phi) * cosAlt);',
  '  vec3 sun = vec3(0.0, sin(uSunAlt), cos(uSunAlt));',
  '  vec3 ro = vec3(0.0, RP + 200.0, 0.0);',
  '  float tEnd = rsi(ro, rd, RA).y;',
  '  vec2 pg = rsi(ro, rd, RP);',
  '  if (pg.x > 0.0 && pg.x < pg.y) tEnd = min(tEnd, pg.x);',
  '  float ds = tEnd / float(I_STEPS);',
  '  float mu = dot(rd, sun);',
  '  float gg = G * G;',
  '  float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);',
  '  float pM = 3.0 / (8.0 * PI) * ((1.0 - gg) * (1.0 + mu * mu)) / (pow(max(1.0 + gg - 2.0 * mu * G, 1e-4), 1.5) * (2.0 + gg));',
  '  vec3 sumR = vec3(0.0); vec3 sumM = vec3(0.0);',
  '  float odR = 0.0; float odM = 0.0; float odO = 0.0;',
  '  for (int i = 0; i < I_STEPS; i++) {',
  '    vec3 p = ro + rd * (ds * (float(i) + 0.5));',
  '    float h = length(p) - RP;',
  '    float dR = exp(-h / 8000.0) * ds;',
  '    float dM = exp(-h / 1200.0) * ds;',
  '    odR += dR; odM += dM; odO += ozone(h) * ds;',
  '    vec2 sg = rsi(p, sun, RP);',
  '    if (sg.x > 0.0 && sg.x < sg.y) continue;', // 지구 그림자 속
  '    float ls = rsi(p, sun, RA).y / float(J_STEPS);',
  '    float lR = 0.0; float lM = 0.0; float lO = 0.0;',
  '    for (int j = 0; j < J_STEPS; j++) {',
  '      vec3 q = p + sun * (ls * (float(j) + 0.5));',
  '      float hq = length(q) - RP;',
  '      lR += exp(-hq / 8000.0) * ls;',
  '      lM += exp(-hq / 1200.0) * ls;',
  '      lO += ozone(hq) * ls;',
  '    }',
  '    vec3 att = exp(-(KR * (odR + lR) + KM * 1.1 * (odM + lM) + KO * (odO + lO)));',
  '    sumR += dR * att; sumM += dM * att;',
  '  }',
  '  vec3 c = 22.0 * (pR * KR * sumR + pM * KM * sumM) * uExposure;',
  // 밝기만 압축해 하늘의 파란색을 지키고, 아주 밝은 곳은 자연스럽게 흰색으로
  '  float L = dot(c, vec3(0.2126, 0.7152, 0.0722));',
  '  float Lt = L / (1.0 + L);',
  '  c = L > 0.0 ? c * (Lt / L) : vec3(0.0);',
  '  float mx = max(c.r, max(c.g, c.b));',
  '  if (mx > 1.0) c /= mx;',
  '  c += (1.0 - c) * max(0.0, Lt - 0.6) / 0.4 * 0.6;',
  '  c = pow(max(c, vec3(0.0)), vec3(1.0 / 2.2));',
  '  float l = dot(c, vec3(0.299, 0.587, 0.114));',
  '  c = vec3(l) + (c - vec3(l)) * 1.4;',
  '  float sunDeg = uSunAlt * 57.2958;',
  '  float twi = smoothstep(-10.0, -1.0, sunDeg) * (1.0 - smoothstep(3.0, 14.0, sunDeg));',
  '  c = mix(c, vec3(l) * vec3(0.55, 0.8, 1.45), twi * smoothstep(0.05, 0.6, sinAlt) * 0.6);',
  '  float hzw = exp(-max(sinAlt, 0.0) * 10.0) * smoothstep(-0.3, 0.9, -mu) * smoothstep(4.0, 15.0, sunDeg);',
  '  c = mix(c, vec3(l) * vec3(0.93, 0.98, 1.06), hzw * 0.7);',
  '  c = clamp(c, 0.0, 1.0);',
  '  gl_FragColor = vec4(c, 1.0);',
  '}'
].join('\n');

// 공통 GLSL 함수
var COMMON = [
  'precision highp float;',
  'varying vec2 vUv;',
  '#define PI 3.14159265',
  'float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }',
  'float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }',
  'vec3 hash33(vec3 p3) { p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }',
  // 주기 256 값 노이즈: 바람으로 몇 달을 흘러도 정밀도가 깨지지 않게 오프셋을 256으로 감아 씀
  'float vnoise(vec2 p) {',
  '  vec2 i = floor(p); vec2 f = fract(p);',
  '  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);',
  '  vec2 i0 = mod(i, 256.0); vec2 i1 = mod(i + 1.0, 256.0);',
  '  float a = hash12(i0); float b = hash12(vec2(i1.x, i0.y));',
  '  float c = hash12(vec2(i0.x, i1.y)); float d = hash12(i1);',
  '  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);',
  '}',
  'vec3 dirOf(float az, float alt) { return vec3(sin(az) * cos(alt), sin(alt), cos(az) * cos(alt)); }',
  'uniform float uAzC; uniform float uSpan; uniform float uAspect; uniform float uHor;',
  'float viewAz() { return uAzC + (vUv.x - 0.5) * uSpan; }',
  'float viewAlt() { return atan((vUv.y - uHor) * uSpan / uAspect); }'
].join('\n');

// 2) 하늘·구름·바다 (낮은 해상도). 알파 = 구름 사이로 별·해·달이 보이는 정도
var SKY_FRAG = COMMON + '\n' + [
  'uniform sampler2D uLut;',
  'uniform vec3 uSun; uniform float uSunAz; uniform vec3 uSunCol;',
  'uniform vec3 uLight; uniform vec3 uLightHi; uniform vec3 uTwi;',
  'uniform vec3 uMoon; uniform float uMoonVis; uniform float uMoonLit;',
  'uniform float uNight; uniform float uCover; uniform float uCirrus; uniform float uDark; uniform float uHaze;',
  'uniform float uCity; uniform float uFlash; uniform float uTime; uniform float uGlow;',
  'uniform vec2 uWind; uniform vec2 uWindHi;',
  'float fbm(vec2 p) {',
  '  float s = 0.0; float a = 0.5;',
  '  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.0 + vec2(17.0, 31.0); a *= 0.5; }',
  '  return s;',
  '}',
  'float fbm3(vec2 p) {',
  '  float s = 0.0; float a = 0.5;',
  '  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.0 + vec2(11.0, 5.0); a *= 0.5; }',
  '  return s;',
  '}',
  'vec3 skyCol(vec3 d) {',
  '  float az = atan(d.x, d.z);',
  '  float rel = abs(mod(az - uSunAz + PI, 2.0 * PI) - PI);',
  '  vec3 c = texture2D(uLut, vec2(rel / PI, clamp((d.y + 0.06) / 1.06, 0.0, 1.0))).rgb;',
  '  float h = pow(1.0 - clamp(d.y, 0.0, 1.0), 5.0);',
  '  vec3 night = mix(vec3(0.018, 0.028, 0.058), vec3(0.09, 0.08, 0.095), h);',
  '  night += vec3(0.035, 0.055, 0.10) * uMoonLit * (0.5 + 0.5 * pow(max(dot(d, uMoon), 0.0), 3.0));',
  '  return c + night * uNight + uTwi * (1.0 - 0.5 * h);',
  '}',
  'vec4 clouds(vec3 d, vec3 zen, vec3 hor) {',
  '  float y = max(d.y, 0.015);',
  '  vec2 p = d.xz / y;',
  '  vec2 q = p * 0.8 + uWind;',
  '  vec2 w = vec2(fbm3(q * 0.5 + 5.2), fbm3(q * 0.5 + 1.3));',
  '  vec2 qq = q + (w - 0.5) * 1.25;',
  '  float n = fbm(qq);',
  '  float thr = 0.655 - 0.44 * uCover;',
  '  float dens = smoothstep(thr, thr + 0.09, n) * smoothstep(0.0, 0.06, uCover);',
  '  dens = max(dens, smoothstep(0.82, 0.97, uCover) * 0.95);',
  '  dens *= mix(1.0, exp(-0.035 / y), 0.85);',
  '  vec4 res = vec4(0.0);',
  '  if (dens > 0.002) {',
  '    vec2 sd = uSun.xz; float sl = length(sd); sd = sl > 0.001 ? sd / sl : vec2(0.0);',
  '    float n2 = fbm(qq + sd * 0.09);',
  '    float lit = clamp(0.55 + (n - n2) * 5.0, 0.0, 1.0);',
  '    vec3 amb = mix(hor, zen, 0.55) * 0.95 + 0.04 + texture2D(uLut, vec2(0.0, 0.08)).rgb * uGlow;',
  '    float silver = pow(max(dot(d, uSun), 0.0), 10.0) * (1.0 - dens) * 2.2;',
  '    vec3 col = uLight * (0.38 + 0.7 * lit) + amb * 0.45 + uLight * silver;',
  '    col *= mix(1.0, 0.72, smoothstep(0.35, 1.0, dens) * (0.3 + 0.7 * uCover));',
  '    col = mix(col, col * vec3(0.5, 0.53, 0.58), uDark);',
  '    col += vec3(0.07, 0.08, 0.11) * uMoonLit + vec3(0.11, 0.095, 0.095) * uCity;',
  '    col += vec3(0.75, 0.8, 1.0) * uFlash * dens;',
  '    res = vec4(col, dens);',
  '  }',
  // 높은 새털구름: 해가 진 뒤에도 한동안 분홍빛으로 남음
  '  if (uCirrus > 0.01) {',
  '    vec2 cq = p * 0.11 + uWindHi;',
  '    float cn = fbm3(vec2(cq.x * 0.8, cq.y * 1.4));',
  '    float ca = smoothstep(0.52, 0.82, cn) * uCirrus * exp(-0.012 / y) * (1.0 - res.a);',
  '    vec3 cc = uLightHi * 1.05 + zen * 0.35 + vec3(0.05, 0.05, 0.07) * uMoonLit;',
  '    res.rgb = mix(res.rgb, cc, ca / max(res.a + ca, 0.001));',
  '    res.a = res.a + ca * 0.4;',
  '  }',
  '  return res;',
  '}',
  'vec4 shade(vec3 d, vec3 zen, vec3 hor) {',
  '  vec4 cl = clouds(d, zen, hor);',
  '  float a = clamp(cl.a, 0.0, 1.0);',
  '  return vec4(mix(skyCol(d), cl.rgb, a), 1.0 - a);',
  '}',
  'void main() {',
  '  float az = viewAz();',
  '  float alt = viewAlt();',
  '  vec3 zen = texture2D(uLut, vec2(0.5, 1.0)).rgb + vec3(0.018, 0.028, 0.058) * uNight + uTwi;',
  '  vec3 hor = skyCol(dirOf(az, 0.0));',
  '  hor = mix(hor, vec3(dot(hor, vec3(0.333))) * vec3(0.82, 0.84, 0.88), smoothstep(0.6, 1.0, uCover)) * (1.0 - uDark * 0.35);',
  '  vec3 col; float tr = 0.0;',
  '  if (alt >= 0.0) {',
  '    vec4 s = shade(dirOf(az, alt), zen, hor);',
  '    col = s.rgb; tr = s.a;',
  '  } else {',
  // 바다: 물결로 흔들린 반사 + 프레넬 + 해·달 아래 반짝이는 빛길
  '    float da = -alt;',
  '    float k = 1.0 / max(tan(da), 0.004);',
  '    vec2 sp = vec2(sin(az), cos(az)) * k;',
  '    float wt = uTime * 0.55;',
  '    float wx = vnoise(sp * 0.25 + vec2(wt, 0.0)) - vnoise(sp * 0.25 + vec2(0.0, wt) + 13.0);',
  '    float wy = vnoise(sp * vec2(0.6, 0.25) + vec2(-wt, wt * 0.7) + 7.0) - 0.5;',
  '    float amp = 0.03 / (1.0 + k * 0.025);',
  '    float ra = max(da + wy * amp, 0.002);',
  '    float raz = az + wx * amp * 0.9;',
  '    vec3 rd = dirOf(raz, ra);',
  '    vec3 refl = shade(rd, zen, hor).rgb;',
  '    float fres = 0.02 + 0.98 * pow(1.0 - sin(da), 5.0);',
  '    vec3 water = vec3(0.012, 0.035, 0.05) * (0.3 + 1.6 * dot(zen, vec3(0.333)));',
  '    col = mix(water, refl * 0.9, fres);',
  '    float glint = smoothstep(0.58, 0.92, vnoise(sp * vec2(10.0, 3.5) + vec2(wt * 4.0, -wt * 3.0)));',
  '    col += uSunCol * pow(max(dot(rd, uSun), 0.0), 260.0) * (0.18 + 1.6 * glint);',
  '    col += vec3(0.85, 0.85, 0.8) * uMoonLit * uMoonVis * pow(max(dot(rd, uMoon), 0.0), 500.0) * (0.15 + 1.3 * glint);',
  '  }',
  '  float hz = exp(-abs(alt) * 30.0);',
  '  col = mix(col, hor, hz * (0.22 + 0.5 * uHaze));',
  '  col = mix(col, hor * 0.92 + 0.04, uHaze * 0.55 * (1.0 - smoothstep(0.0, 0.7, alt)));',
  '  tr *= (1.0 - hz * 0.6) * (1.0 - uHaze * 0.8);',
  '  gl_FragColor = vec4(clamp(col, 0.0, 1.0), tr);',
  '}'
].join('\n');

// 3) 별·달·해 (화면 해상도). 아래층 그림의 알파만큼만 비침 → 구름이 가리면 안 보임
var CEL_FRAG = COMMON + '\n' + [
  'uniform sampler2D uBase;',
  'uniform float uPixAng;',
  'uniform vec3 uSun; uniform float uSunRad; uniform vec3 uSunCol;',
  'uniform vec3 uMoon; uniform float uMoonRad; uniform float uMoonVis; uniform float uMoonLit; uniform vec3 uMoonTint;',
  'uniform float uNight; uniform float uTime;',
  'uniform mat3 uEq;',
  // 별: 적도 좌표에 고정된 무작위 별자리 → 실제 항성시에 맞춰 동쪽에서 서쪽으로 돎
  'float stars(vec3 d) {',
  '  vec3 e = uEq * d;',
  // 적경 × sin(적위) 등면적 격자 → 하늘 어디서나 같은 밀도, 별은 구면 위에 정확히 놓임
  '  vec2 g = vec2((atan(e.y, e.x) + PI) / (2.0 * PI) * 720.0, (e.z + 1.0) * 115.0);',
  '  vec2 c = floor(g);',
  '  float h = hash12(c + vec2(13.0, 7.0));',
  '  if (h < 0.975) return 0.0;',
  '  vec2 o = c + 0.2 + 0.6 * vec2(hash12(c + 3.7), hash12(c + 9.1));',
  '  float sra = o.x / 720.0 * 2.0 * PI - PI;',
  '  float sz = o.y / 115.0 - 1.0;',
  '  float sr = sqrt(max(1.0 - sz * sz, 0.0));',
  '  vec3 sv = vec3(sr * cos(sra), sr * sin(sra), sz);',
  '  float br = pow(hash12(c + 21.3), 3.0);',
  '  float rad = uPixAng * (1.1 + 2.0 * br);',
  '  float dist = length(e - sv);',
  '  float core = 1.0 - smoothstep(rad * 0.25, rad, dist);',
  '  float glow = exp(-dist / (rad * 1.8)) * 0.3 * br;',
  '  float tw = 0.8 + 0.2 * sin(uTime * (1.3 + 3.0 * h) + h * 60.0);',
  '  return (core * (0.6 + 1.5 * br) + glow) * tw;',
  '}',
  'void main() {',
  '  vec4 base = texture2D(uBase, vUv);',
  '  vec3 col = base.rgb;',
  '  float tr = base.a;',
  '  float alt = viewAlt();',
  '  if (alt > -0.003 && tr > 0.003) {',
  '    vec3 d = dirOf(viewAz(), max(alt, 0.0));',
  '    if (uNight > 0.01) col += vec3(0.88, 0.92, 1.0) * stars(d) * uNight * tr * smoothstep(0.0, 0.12, d.y);',
  // 달: 구 모양에 실제 해 방향으로 빛을 비춰서 위상과 기울기가 저절로 맞음
  '    if (uMoonVis > 0.0) {',
  '      float cm = dot(d, uMoon);',
  '      float ma = acos(clamp(cm, -1.0, 1.0));',
  '      col += vec3(0.6, 0.66, 0.78) * uMoonLit * 0.16 * exp(-pow(ma / (uMoonRad * 4.5), 2.0)) * sqrt(tr);',
  '      if (ma < uMoonRad * 1.05) {',
  '        vec3 ax = abs(uMoon.y) > 0.98 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);',
  '        vec3 right = normalize(cross(ax, uMoon));',
  '        vec3 up = cross(uMoon, right);',
  '        vec3 off = d - uMoon * cm;',
  '        vec2 xy = vec2(dot(off, right), dot(off, up)) / sin(uMoonRad);',
  '        float r2 = dot(xy, xy);',
  '        float edge = 1.0 - smoothstep(0.86, 1.0, sqrt(r2));',
  '        vec3 nrm = right * xy.x + up * xy.y - uMoon * sqrt(max(1.0 - r2, 0.0));',
  '        float l = dot(nrm, uSun);',
  '        float alb = 0.82 + 0.18 * vnoise(xy * 2.4 + 3.0) - 0.2 * smoothstep(0.5, 0.72, vnoise(xy * 1.4 + 9.0));',
  '        vec3 mc = vec3(1.0, 0.96, 0.88) * alb * smoothstep(-0.03, 0.15, l) * 1.08 + vec3(0.025, 0.03, 0.045);',
  '        col = mix(col, mc * uMoonTint, edge * uMoonVis * tr);',
  '      }',
  '    }',
  '    float sa = acos(clamp(dot(d, uSun), -1.0, 1.0));',
  '    float disk = 1.0 - smoothstep(uSunRad * 0.8, uSunRad, sa);',
  '    col += uSunCol * (disk * 1.5 * tr + (0.32 * exp(-pow(sa / (uSunRad * 3.2), 2.0)) + 0.1 * exp(-sa / (uSunRad * 10.0))) * sqrt(tr));',
  '  }',
  '  col += (hash12(gl_FragCoord.xy + fract(uTime) * 97.0) - 0.5) / 255.0;',
  '  gl_FragColor = vec4(col, 1.0);',
  '}'
].join('\n');

// ───────── 대기 투과율(해·달 빛 색) — 셰이더와 같은 상수 ─────────

var KR = [5.5e-6, 13.0e-6, 22.4e-6];
var KM = 15e-6 * 1.1;
var KO = [0.65e-6, 1.881e-6, 0.085e-6];

function ozone(h) {
  return Math.max(0, 1 - Math.abs(h - 25000) / 15000);
}

function opticalDepth(alt, h0) {
  var R = 6371e3, RA = 6471e3;
  var oy = R + h0;
  var dy = Math.sin(alt), dz = Math.cos(alt);
  var b = oy * dy;
  var disc = b * b - (oy * oy - R * R);
  if (disc > 0 && -b - Math.sqrt(disc) > 0) return null; // 땅에 가려짐
  var tA = -b + Math.sqrt(b * b - (oy * oy - RA * RA));
  var n = 40, dt = tA / n, odR = 0, odM = 0, odO = 0;
  for (var i = 0; i < n; i++) {
    var t = (i + 0.5) * dt;
    var y = oy + t * dy, z = t * dz;
    var h = Math.sqrt(y * y + z * z) - R;
    odR += Math.exp(-h / 8000) * dt;
    odM += Math.exp(-h / 1200) * dt;
    odO += ozone(h) * dt;
  }
  return [odR, odM, odO];
}

function lightColor(altDeg, h0, gain) {
  var od = opticalDepth(altDeg * RAD, h0);
  if (!od) return [0, 0, 0];
  return KR.map(function (k, i) {
    return Math.pow(1 - Math.exp(-gain * Math.exp(-(k * od[0] + KM * od[1] + KO[i] * od[2]))), 1 / 2.2);
  });
}

// 노을 무렵엔 눈이 어둠에 적응하듯, 빛의 색은 유지하고 밝기를 끌어올림
function vivid(c, altDeg, desat) {
  var m = Math.max(c[0], c[1], c[2]);
  if (m < 1e-4) return c;
  var target = Math.max(m, 0.92 * smooth(14, -1, altDeg));
  var l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  return c.map(function (v) {
    var w = v + (l - v) * desat;
    return Math.min(1, (w * target) / m);
  });
}

// 해 고도에 따른 노출 (사진기의 자동 노출처럼 해가 낮을수록 밝게)
var EXPOSURE = [[90, 2.2], [30, 2.6], [12, 3.2], [5, 4.2], [0, 7.5], [-3, 20], [-6, 70], [-9, 160], [-12, 260]];
function exposureFor(alt) {
  for (var i = 1; i < EXPOSURE.length; i++) {
    if (alt >= EXPOSURE[i][0]) {
      var a0 = EXPOSURE[i - 1], a1 = EXPOSURE[i];
      var t = Math.min(1, (alt - a1[0]) / (a0[0] - a1[0]));
      return Math.exp(Math.log(a1[1]) + (Math.log(a0[1]) - Math.log(a1[1])) * t);
    }
  }
  return EXPOSURE[EXPOSURE.length - 1][1];
}

function smooth(a, b, x) {
  var t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function vecFrom(azDeg, altDeg) {
  var az = azDeg * RAD, al = altDeg * RAD;
  return [Math.sin(az) * Math.cos(al), Math.sin(al), Math.cos(az) * Math.cos(al)];
}

// 지평 좌표(동·위·북) → 적도 좌표 회전 (별이 실제 항성시에 맞춰 돌도록)
function equatorialMatrix(lat, lst) {
  var p = lat * RAD, th = lst * RAD;
  var X = [0, Math.cos(p), -Math.sin(p)]; // 시간각 0, 적위 0
  var Y = [-1, 0, 0]; // 서쪽 = 시간각 6시
  var P = [0, Math.sin(p), Math.cos(p)]; // 천구 북극
  var r1 = [0, 1, 2].map(function (i) { return Math.cos(th) * X[i] + Math.sin(th) * Y[i]; });
  var r2 = [0, 1, 2].map(function (i) { return Math.sin(th) * X[i] - Math.cos(th) * Y[i]; });
  // GLSL mat3은 열 우선
  return new Float32Array([r1[0], r2[0], P[0], r1[1], r2[1], P[1], r1[2], r2[2], P[2]]);
}

export function createRealSky(canvas) {
  var gl = null, lutProg = null, skyProg = null, celProg = null;
  var lutTex = null, lutFbo = null, baseTex = null, baseFbo = null, buf = null;
  var baseW = 0, baseH = 0;
  var uL = {}, uS = {}, uC = {};
  var ok = false, lost = false, running = false, animated = true;
  var raf = 0, last = 0, timer = 0;
  var lastLutAlt = 999;
  var wind = [0, 0], lastT = 0;
  var flash = 0, flashTimer = 0;
  var cssW = 0, cssH = 0;
  var st = { lat: 37.57, lon: 126.98, cover: 0.25, code: 1, windSpeed: 4, windDir: 270, span: 180 };

  function compile(type, src) {
    var s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
    return s;
  }

  function program(frag, names, out) {
    var p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VERT));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, frag));
    gl.bindAttribLocation(p, 0, 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link');
    names.forEach(function (n) { out[n] = gl.getUniformLocation(p, n); });
    return p;
  }

  function target(w, h) {
    var tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    var fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    var complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!complete) throw new Error('framebuffer');
    return { tex: tex, fbo: fb };
  }

  function init() {
    try {
      var attrs = { alpha: false, antialias: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false };
      gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
      if (!gl) return false;
      lutProg = program(LUT_FRAG, ['uSunAlt', 'uExposure'], uL);
      skyProg = program(SKY_FRAG, ['uLut', 'uAzC', 'uSpan', 'uAspect', 'uHor', 'uSun', 'uSunAz', 'uSunCol', 'uLight', 'uLightHi',
        'uTwi', 'uMoon', 'uMoonVis', 'uMoonLit', 'uNight', 'uCover', 'uCirrus', 'uDark', 'uHaze', 'uCity', 'uFlash', 'uTime',
        'uGlow', 'uWind', 'uWindHi'], uS);
      celProg = program(CEL_FRAG, ['uBase', 'uAzC', 'uSpan', 'uAspect', 'uHor', 'uPixAng', 'uSun', 'uSunRad', 'uSunCol', 'uMoon',
        'uMoonRad', 'uMoonVis', 'uMoonLit', 'uMoonTint', 'uNight', 'uTime', 'uEq'], uC);
      buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      var lut = target(128, 64);
      lutTex = lut.tex;
      lutFbo = lut.fbo;
      baseW = baseH = 0;
      lastLutAlt = 999;
      return true;
    } catch (e) {
      if (window.console) console.warn('실사 하늘을 켜지 못해 기본 하늘로 대신합니다:', e && e.message);
      return false;
    }
  }

  function resize() {
    var vp = window.deskViewport ? window.deskViewport() : null; // iOS 홈 화면 앱 높이 보정 (index.html)
    cssW = vp ? vp.w : window.innerWidth;
    cssH = vp ? vp.h : window.innerHeight;
    // 화면(별·해·달)은 최대 1.5배 해상도, 구름·바다 층은 긴 변 720px로 그린 뒤 늘림
    var dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    var scale = Math.min(dpr, 2048 / Math.max(cssW, cssH));
    var w = Math.max(64, Math.round(cssW * scale)), h = Math.max(64, Math.round(cssH * scale));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    var bs = Math.min(1, 720 / Math.max(cssW, cssH));
    var bw = Math.max(32, Math.round(cssW * bs)), bh = Math.max(32, Math.round(cssH * bs));
    if (gl && (bw !== baseW || bh !== baseH)) {
      if (baseTex) { gl.deleteTexture(baseTex); gl.deleteFramebuffer(baseFbo); }
      var b = target(bw, bh);
      baseTex = b.tex;
      baseFbo = b.fbo;
      baseW = bw;
      baseH = bh;
    }
  }

  function renderLut(sunAlt, exposure) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, lutFbo);
    gl.viewport(0, 0, 128, 64);
    gl.useProgram(lutProg);
    gl.uniform1f(uL.uSunAlt, sunAlt * RAD);
    gl.uniform1f(uL.uExposure, exposure);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    lastLutAlt = sunAlt;
  }

  function weather() {
    var code = st.code;
    var rain = (code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95;
    var snow = (code >= 71 && code <= 77) || code === 85 || code === 86;
    var cover = st.cover === null || st.cover === undefined || isNaN(st.cover) ? 0.25 : st.cover;
    if (rain || snow) cover = Math.max(cover, 0.93);
    if (code === 3) cover = Math.max(cover, 0.88);
    var fog = code === 45 || code === 48;
    return {
      cover: cover,
      dark: rain ? (code >= 63 && code !== 80 ? 0.75 : 0.55) : snow ? 0.3 : cover > 0.9 ? 0.22 : 0,
      haze: fog ? 0.85 : rain ? 0.4 : snow ? 0.5 : 0.06,
      cirrus: rain || snow || fog ? 0 : 0.55 * (1 - cover) + 0.12,
      thunder: code >= 95
    };
  }

  var view = { azC: 180, span: 180 };
  function updateView(sunAz, night) {
    var south = st.lat >= 0 ? 180 : 0;
    if (cssH > cssW) {
      var rel = ((sunAz - south + 540) % 360) - 180;
      view.azC = south + Math.max(-40, Math.min(40, rel * (1 - night)));
      view.span = 100;
    } else {
      view.azC = south;
      view.span = st.span;
    }
  }
  function mapping(u) {
    u(gl, 'uAzC', view.azC * RAD);
    u(gl, 'uSpan', view.span * RAD);
    u(gl, 'uAspect', cssW / cssH);
    u(gl, 'uHor', cssH > cssW ? 0.22 : 0.13);
  }

  function draw() {
    if (!gl || lost || !ok) return;
    if (!baseTex) resize();
    var now = new Date();
    var t = performance.now() / 1000;
    var dt = lastT ? Math.min(t - lastT, 1) : 0;
    lastT = t;
    var sun = sunPosition(now, st.lat, st.lon);
    var moon = moonPosition(now, st.lat, st.lon);
    var w = weather();
    var night = smooth(-4, -13, sun.altitude);
    updateView(sun.azimuth, night);
    var exposure = exposureFor(sun.altitude);
    if (Math.abs(sun.altitude - lastLutAlt) > 0.06) renderLut(sun.altitude, exposure);

    // 구름 흐름: 지상풍보다 위쪽 바람이 세므로 2.5배, 바람이 불어 가는 쪽으로 이동
    var toward = (st.windDir + 180) * RAD;
    var speed = (st.windSpeed || 0) * 2.5;
    var unitsPerM = 0.8 / 2000;
    wind[0] = (wind[0] + Math.sin(toward) * speed * dt * unitsPerM) % 256;
    wind[1] = (wind[1] + Math.cos(toward) * speed * dt * unitsPerM) % 256;
    if (flash > 0.01) flash *= 0.82; else flash = 0;

    var lightLow = vivid(lightColor(Math.max(sun.altitude, -3), 2000, 0.85 * exposure), sun.altitude, 0.22);
    var lightHi = vivid(lightColor(Math.max(sun.altitude, -6), 8000, 0.9 * exposure), sun.altitude + 2, 0.15);
    var sunVis = smooth(-1.4, 0.3, sun.apparentAltitude);
    var sunCol = vivid(lightColor(sun.altitude, 200, 2.7 * exposure), sun.altitude, 0).map(function (c) { return c * sunVis; });
    var moonLit = smooth(-2, 8, moon.apparentAltitude) * moonIllumination(now).fraction * night;
    var moonVis = smooth(-1.5, 1.5, moon.apparentAltitude) * (0.45 + 0.55 * night);
    var mt = lightColor(Math.max(moon.altitude, 0.5), 200, 3);
    var mmax = Math.max(mt[0], mt[1], mt[2], 0.001);
    var twiA = smooth(-14, -3, sun.altitude) * (1 - smooth(-3, 5, sun.altitude));
    var sunDir = vecFrom(sun.azimuth, sun.apparentAltitude);
    var moonDir = vecFrom(moon.azimuth, moon.apparentAltitude);
    var f1 = function (g, n, v) { g.uniform1f(cur[n], v); };
    var cur;

    // 1단계: 구름·바다 (낮은 해상도 텍스처로)
    gl.bindFramebuffer(gl.FRAMEBUFFER, baseFbo);
    gl.viewport(0, 0, baseW, baseH);
    gl.useProgram(skyProg);
    cur = uS;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, lutTex);
    gl.uniform1i(uS.uLut, 0);
    mapping(f1);
    gl.uniform3fv(uS.uSun, sunDir);
    gl.uniform1f(uS.uSunAz, sun.azimuth * RAD);
    gl.uniform3fv(uS.uSunCol, sunCol);
    gl.uniform3fv(uS.uLight, lightLow);
    gl.uniform3fv(uS.uLightHi, lightHi);
    gl.uniform3f(uS.uTwi, 0.012 * twiA, 0.04 * twiA, 0.11 * twiA);
    gl.uniform3fv(uS.uMoon, moonDir);
    gl.uniform1f(uS.uMoonVis, moonVis);
    gl.uniform1f(uS.uMoonLit, moonLit);
    gl.uniform1f(uS.uNight, night);
    gl.uniform1f(uS.uCover, w.cover);
    gl.uniform1f(uS.uCirrus, w.cirrus);
    gl.uniform1f(uS.uDark, w.dark);
    gl.uniform1f(uS.uHaze, w.haze);
    gl.uniform1f(uS.uCity, night * (0.35 + 0.65 * w.cover));
    gl.uniform1f(uS.uFlash, flash);
    gl.uniform1f(uS.uGlow, 0.35 * smooth(-9, -1, sun.altitude) * (1 - smooth(2, 10, sun.altitude)));
    gl.uniform1f(uS.uTime, t % 3600);
    gl.uniform2f(uS.uWind, wind[0], wind[1]);
    gl.uniform2f(uS.uWindHi, wind[0] * 0.35, wind[1] * 0.35);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    // 2단계: 별·달·해 (화면 해상도)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(celProg);
    cur = uC;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, baseTex);
    gl.uniform1i(uC.uBase, 1);
    mapping(f1);
    var spanRad = view.span * RAD;
    gl.uniform1f(uC.uPixAng, spanRad / canvas.width);
    gl.uniform3fv(uC.uSun, sunDir);
    gl.uniform1f(uC.uSunRad, (13 * spanRad) / cssW);
    gl.uniform3fv(uC.uSunCol, sunCol);
    gl.uniform3fv(uC.uMoon, moonDir);
    gl.uniform1f(uC.uMoonRad, (10 * spanRad) / cssW);
    gl.uniform1f(uC.uMoonVis, moonVis);
    gl.uniform1f(uC.uMoonLit, moonLit);
    gl.uniform3f(uC.uMoonTint, mt[0] / mmax, mt[1] / mmax, mt[2] / mmax);
    gl.uniform1f(uC.uNight, night);
    gl.uniform1f(uC.uTime, t % 3600);
    gl.uniformMatrix3fv(uC.uEq, false, equatorialMatrix(st.lat, gmstDeg(now) + st.lon));
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  function loop(ts) {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    if (ts - last < 66) return; // 약 15fps면 구름 흐름에 충분
    last = ts;
    draw();
  }

  function scheduleFlash() {
    clearTimeout(flashTimer);
    if (!running || !weather().thunder) return;
    flashTimer = setTimeout(function () {
      flash = 1;
      setTimeout(function () { flash = 0.8; }, 180);
      scheduleFlash();
    }, 4000 + Math.random() * 12000);
  }

  function start() {
    if (!ok || running) return;
    running = true;
    lastT = 0;
    resize();
    if (animated) raf = requestAnimationFrame(loop);
    else { draw(); timer = setInterval(draw, 30000); }
    scheduleFlash();
  }

  function stop() {
    running = false;
    cancelAnimationFrame(raf);
    clearInterval(timer);
    clearTimeout(flashTimer);
  }

  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    lost = true;
    stop();
  }, false);
  canvas.addEventListener('webglcontextrestored', function () {
    lost = false;
    baseTex = null;
    ok = init();
    if (ok) start();
  }, false);

  ok = init();

  return {
    ok: function () { return ok && !lost; },
    start: start,
    stop: stop,
    resize: function () { if (ok) { resize(); draw(); } },
    update: function (s) {
      Object.keys(s).forEach(function (k) { st[k] = s[k]; });
      if (ok && running) { draw(); scheduleFlash(); }
    },
    setAnimated: function (on) {
      if (on === animated) return;
      animated = on;
      if (running) { stop(); start(); }
    }
  };
}
