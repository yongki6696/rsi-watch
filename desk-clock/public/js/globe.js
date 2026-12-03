// 3D 지구 (WebGL, 외부 라이브러리 없음)
//  · 화면 한 장에 구를 레이트레이싱해서 그림 → 완전한 구, 대기 광채, 바다 반사
//  · 낮 텍스처와 밤(도시 불빛) 텍스처를 지금 태양 방향으로 섞어 실제 낮밤 경계를 보여 줌
//  · 카메라는 내 위치(대한민국)를 따라가며 천천히 떠다니듯 움직임
//  · 노란 점: 내 위치 / 태양 표시: 지금 해가 머리 위에 있는 곳(지구 뒤쪽이면 가장자리)
// 지구 이미지: NASA Visible Earth (Blue Marble, Earth at Night)

import { subsolarPoint } from './astro.js';

var RAD = Math.PI / 180;

var VERT = 'attribute vec2 aPos; varying vec2 vPos; void main(){ vPos = aPos; gl_Position = vec4(aPos, 0.0, 1.0); }';

var FRAG = [
  'precision highp float;',
  'varying vec2 vPos;',
  'uniform sampler2D uDay; uniform sampler2D uNight; uniform sampler2D uSpec;',
  'uniform vec3 uSun; uniform vec3 uCamX; uniform vec3 uCamY; uniform vec3 uCamZ;',
  'uniform float uR; uniform float uHasNight; uniform float uHasSpec;',
  'const float PI = 3.141592653589793;',
  'void main(){',
  '  vec2 p = vPos / uR;',
  '  float d2 = dot(p, p);',
  '  if (d2 <= 1.0) {',
  '    float z = sqrt(1.0 - d2);',
  '    vec3 n = p.x * uCamX + p.y * uCamY + z * uCamZ;',
  '    float lat = asin(clamp(n.z, -1.0, 1.0));',
  '    float lon = atan(n.y, n.x);',
  '    vec2 uv = vec2(lon / (2.0 * PI) + 0.5, 0.5 - lat / PI);',
  '    vec3 day = texture2D(uDay, uv).rgb;',
  '    float ndl = dot(n, uSun);',
  '    float dayAmt = smoothstep(-0.09, 0.11, ndl);',
  '    vec3 lit = day * (0.1 + 1.0 * clamp(ndl * 1.2 + 0.1, 0.0, 1.0));',
  '    float tw = exp(-pow(ndl / 0.11, 2.0));',
  '    lit += vec3(0.95, 0.45, 0.2) * tw * 0.16;',
  '    if (uHasSpec > 0.5) {',
  '      float water = texture2D(uSpec, uv).r;',
  '      vec3 h = normalize(uSun + uCamZ);',
  '      lit += vec3(1.0, 0.93, 0.82) * pow(max(dot(n, h), 0.0), 110.0) * water * 0.4;',
  '    }',
  '    vec3 col = lit * dayAmt + day * vec3(0.028, 0.036, 0.058) * (1.0 - dayAmt);',
  '    if (uHasNight > 0.5) {',
  '      vec3 night = texture2D(uNight, uv).rgb;',
  '      col += night * (0.9 + 1.7 * night) * vec3(1.0, 0.8, 0.52) * (1.0 - smoothstep(-0.2, 0.04, ndl));',
  '    }',
  '    float rim = pow(1.0 - z, 2.2);',
  '    col += vec3(0.3, 0.56, 1.0) * rim * (0.12 + 0.8 * smoothstep(-0.25, 0.45, ndl));',
  '    col *= 0.88 + 0.12 * z;',
  '    gl_FragColor = vec4(col, 1.0);',
  '  } else {',
  '    float dist = sqrt(d2) - 1.0;',
  '    vec3 n = normalize(p.x * uCamX + p.y * uCamY);',
  '    float ndl = dot(n, uSun);',
  '    float lightSide = smoothstep(-0.4, 0.5, ndl);',
  '    float g = exp(-dist * 21.0) * (0.07 + 0.93 * lightSide);',
  '    vec3 c = mix(vec3(1.0, 0.55, 0.3), vec3(0.35, 0.62, 1.0), smoothstep(-0.1, 0.35, ndl));',
  '    float a = clamp(g, 0.0, 1.0);',
  '    gl_FragColor = vec4(c * a, a);',
  '  }',
  '}'
].join('\n');

function vec(lat, lon) {
  var a = lat * RAD, b = lon * RAD;
  return [Math.cos(a) * Math.cos(b), Math.cos(a) * Math.sin(b), Math.sin(a)];
}
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function norm(a) { var l = Math.sqrt(dot(a, a)) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }

export function createGlobe(canvas, els, base) {
  var gl = null, prog = null, loc = {}, tex = {}, has = { day: false, night: false, spec: false };
  var running = false, animated = true, raf = 0, lastFrame = 0, staticTimer = 0;
  var place = { lat: 37.57, lon: 126.98 };
  var size = 0;
  var lost = false;
  var loseExt = null; // 플립 화면 등에서 그래픽 메모리를 놓아 줄 때 씀
  var R = 0.93; // 캔버스 대비 구 반지름 (바깥은 대기 광채)
  var t0 = Date.now();
  var timeSource = function () { return new Date(); };

  function init() {
    var attrs = { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false };
    gl = canvas.getContext('webgl', attrs) || canvas.getContext('experimental-webgl', attrs);
    if (!gl) return false;
    function sh(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    }
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    var buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
    var aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    ['uDay', 'uNight', 'uSpec', 'uSun', 'uCamX', 'uCamY', 'uCamZ', 'uR', 'uHasNight', 'uHasSpec'].forEach(function (n) {
      loc[n] = gl.getUniformLocation(prog, n);
    });
    gl.uniform1i(loc.uDay, 0);
    gl.uniform1i(loc.uNight, 1);
    gl.uniform1i(loc.uSpec, 2);
    has = { day: false, night: false, spec: false };
    load('day', base + 'textures/earth-day.jpg', 0);
    load('night', base + 'textures/earth-night.jpg', 1);
    load('spec', base + 'textures/earth-water.png', 2);
    return true;
  }

  function load(name, url, unit) {
    var img = new Image();
    img.onload = function () {
      if (!gl || lost) return;
      var t = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      tex[name] = t;
      has[name] = true;
      draw();
    };
    img.src = url;
  }

  function resize() {
    var rect = canvas.getBoundingClientRect();
    var dpr = Math.min(window.devicePixelRatio || 1, 1.6);
    var px = Math.max(64, Math.round(rect.width * dpr));
    size = rect.width;
    if (canvas.width !== px) {
      canvas.width = px;
      canvas.height = px;
    }
    if (gl) gl.viewport(0, 0, px, px);
  }

  function camera(nowMs) {
    var t = (nowMs - t0) / 1000;
    var dLat = animated ? 2.5 * Math.sin((t / 140) * 2 * Math.PI) : 0;
    var dLon = animated ? 7 * Math.sin((t / 100) * 2 * Math.PI) : 0;
    var Z = vec(Math.max(-60, Math.min(60, place.lat - 17)) + dLat, place.lon + 4 + dLon);
    var north = [0, 0, 1];
    var Y = norm([north[0] - dot(north, Z) * Z[0], north[1] - dot(north, Z) * Z[1], north[2] - dot(north, Z) * Z[2]]);
    var X = cross(Y, Z);
    return { X: X, Y: Y, Z: Z };
  }

  function place2d(v, cam, clampToLimb) {
    var x = dot(v, cam.X), y = dot(v, cam.Y), z = dot(v, cam.Z);
    if (z < 0 && clampToLimb) {
      var l = Math.sqrt(x * x + y * y) || 1;
      x = (x / l) * 1.06;
      y = (y / l) * 1.06;
    }
    var half = size / 2;
    return { x: half + x * R * half, y: half - y * R * half, visible: z > 0 };
  }

  function draw() {
    if (!gl || lost || !has.day) return;
    var now = timeSource();
    var cam = camera(Date.now());
    var ss = subsolarPoint(now);
    var sun = vec(ss.lat, ss.lon);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform3fv(loc.uSun, sun);
    gl.uniform3fv(loc.uCamX, cam.X);
    gl.uniform3fv(loc.uCamY, cam.Y);
    gl.uniform3fv(loc.uCamZ, cam.Z);
    gl.uniform1f(loc.uR, R);
    gl.uniform1f(loc.uHasNight, has.night ? 1 : 0);
    gl.uniform1f(loc.uHasSpec, has.spec ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    var m = place2d(vec(place.lat, place.lon), cam, false);
    els.marker.style.transform = 'translate(' + m.x.toFixed(1) + 'px,' + m.y.toFixed(1) + 'px)';
    els.marker.className = 'globe-marker' + (m.visible ? ' on' : '');
    var s = place2d(sun, cam, true);
    els.sun.style.transform = 'translate(' + s.x.toFixed(1) + 'px,' + s.y.toFixed(1) + 'px)';
    els.sun.className = 'globe-sun on';
  }

  function loop(ts) {
    if (!running) return;
    raf = requestAnimationFrame(loop);
    if (ts - lastFrame < 33) return; // 약 30fps
    lastFrame = ts;
    draw();
  }

  function start() {
    if (running) return;
    if (lost) {
      // 일부러 놓아 둔 그래픽을 되살림 → 복구되면 아래 webglcontextrestored 에서 다시 시작
      if (loseExt) { var x = loseExt; loseExt = null; x.restoreContext(); }
      return;
    }
    if (!gl && !init()) return;
    running = true;
    resize();
    if (animated) raf = requestAnimationFrame(loop);
    else {
      draw();
      staticTimer = setInterval(draw, 30000);
    }
  }

  function stop() {
    running = false;
    cancelAnimationFrame(raf);
    clearInterval(staticTimer);
  }

  canvas.addEventListener('webglcontextlost', function (e) {
    e.preventDefault();
    lost = true;
    stop();
  }, false);
  canvas.addEventListener('webglcontextrestored', function () {
    lost = false;
    gl = null;
    tex = {};
    start();
  }, false);

  return {
    start: start,
    stop: stop,
    resize: function () { resize(); draw(); },
    setPlace: function (lat, lon, label) {
      place = { lat: lat, lon: lon };
      els.label.textContent = label || '';
      draw();
    },
    setAnimated: function (on) {
      if (on === animated) return;
      animated = on;
      if (running) { stop(); start(); }
    },
    setTimeSource: function (fn) { timeSource = fn; },
    // 쓰지 않을 때 그래픽 메모리(지구 사진 등)를 놓아 줌. 다시 start() 하면 되살림
    release: function () {
      stop();
      if (gl && !lost) {
        var ext = gl.getExtension('WEBGL_lose_context');
        if (ext) { loseExt = ext; lost = true; ext.loseContext(); }
      }
    },
    supported: function () {
      try {
        var c = document.createElement('canvas');
        var g = c.getContext('webgl') || c.getContext('experimental-webgl');
        var ext = g && g.getExtension('WEBGL_lose_context');
        if (ext) ext.loseContext(); // 확인만 하고 바로 놓아 줌
        return !!g;
      } catch (e) { return false; }
    }
  };
}
