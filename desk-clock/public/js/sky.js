// 실시간 하늘 배경
//  · 해의 실제 고도(위치 기반 계산)에 따라 새벽 → 일출 → 낮 → 일몰 → 밤 색으로 변함
//  · 왼쪽 끝 = 일출, 오른쪽 끝 = 일몰. 점선은 오늘 해가 지나가는 길, 빛나는 원이 지금 해의 위치
//  · 밤에는 별과 실제 위상의 달, 구름이 많으면 하늘이 회색으로, 비·눈이 오면 효과 레이어
//  · 겹겹이 이어지는 산 능선과 골짜기 안개
// 30초마다 한 번만 다시 그리므로 거의 전력을 쓰지 않습니다.

import { sunPosition, moonPosition, moonIllumination } from './astro.js';

var MORNING = [
  [-90, [3, 5, 12], [5, 9, 20], [8, 13, 28]],
  [-18, [4, 7, 18], [8, 14, 32], [14, 22, 46]],
  [-12, [6, 11, 30], [14, 24, 54], [30, 40, 78]],
  [-8, [11, 20, 50], [28, 40, 86], [72, 68, 120]],
  [-4, [20, 34, 84], [64, 72, 130], [168, 116, 142]],
  [-1, [30, 54, 108], [112, 106, 160], [246, 160, 122]],
  [1, [42, 76, 134], [146, 142, 182], [255, 186, 130]],
  [4, [52, 98, 162], [152, 178, 216], [255, 210, 160]],
  [8, [56, 114, 184], [136, 184, 226], [240, 222, 190]],
  [15, [46, 118, 204], [122, 180, 232], [206, 228, 244]],
  [30, [40, 110, 206], [104, 168, 232], [184, 220, 246]],
  [90, [32, 100, 204], [88, 158, 230], [168, 212, 246]]
];

var EVENING = [
  [-90, [3, 5, 12], [5, 9, 20], [8, 13, 28]],
  [-18, [4, 7, 18], [9, 13, 32], [16, 20, 44]],
  [-12, [7, 11, 30], [18, 22, 54], [42, 36, 76]],
  [-8, [14, 18, 50], [46, 40, 88], [110, 62, 108]],
  [-4, [24, 30, 80], [98, 64, 122], [214, 98, 104]],
  [-1, [36, 48, 100], [146, 92, 134], [255, 126, 82]],
  [1, [48, 70, 128], [176, 122, 150], [255, 150, 90]],
  [4, [58, 92, 156], [180, 162, 190], [255, 186, 124]],
  [8, [60, 110, 180], [152, 182, 216], [250, 210, 164]],
  [15, [46, 118, 204], [122, 180, 232], [206, 228, 244]],
  [30, [40, 110, 206], [104, 168, 232], [184, 220, 246]],
  [90, [32, 100, 204], [88, 158, 230], [168, 212, 246]]
];

function lerp(a, b, t) { return a + (b - a) * t; }
function mix(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }
function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
function css(c, a) {
  var s = Math.round(c[0]) + ',' + Math.round(c[1]) + ',' + Math.round(c[2]);
  return a === undefined ? 'rgb(' + s + ')' : 'rgba(' + s + ',' + a + ')';
}

function skyColors(alt, evening) {
  var keys = evening ? EVENING : MORNING;
  for (var i = 1; i < keys.length; i++) {
    if (alt <= keys[i][0]) {
      var a = keys[i - 1], b = keys[i];
      var t = (alt - a[0]) / (b[0] - a[0]);
      t = t * t * (3 - 2 * t);
      return { zenith: mix(a[1], b[1], t), mid: mix(a[2], b[2], t), horizon: mix(a[3], b[3], t) };
    }
  }
  var k = keys[keys.length - 1];
  return { zenith: k[1], mid: k[2], horizon: k[3] };
}

function overcast(c, amount, dark) {
  var l = 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
  var m = mix(c, [l * 0.93, l * 0.97, l * 1.05], amount);
  return [m[0] * (1 - dark), m[1] * (1 - dark), m[2] * (1 - dark)];
}

function rng(seed) {
  return function () {
    seed = (seed + 0x6d2b79f5) | 0;
    var t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createSky(canvas) {
  var ctx = canvas.getContext('2d');
  var W = 0, H = 0, dpr = 1, portrait = false;
  var stars = null, ridges = [];
  var moonCache = { at: 0, data: null };

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 1.25);
    var w = window.innerWidth, h = window.innerHeight;
    portrait = h > w;
    W = Math.round(w * dpr);
    H = Math.round(h * dpr);
    canvas.width = W;
    canvas.height = H;
    buildStars();
    buildRidges();
  }

  function horizonY() {
    return H * (portrait ? 0.6 : 0.8);
  }

  function buildStars() {
    stars = document.createElement('canvas');
    stars.width = W;
    stars.height = H;
    var s = stars.getContext('2d');
    var rand = rng(20261130);
    var n = Math.round((W * H) / (dpr * dpr * 4200));
    for (var i = 0; i < n; i++) {
      var x = rand() * W, y = Math.pow(rand(), 1.15) * H * 0.92;
      var big = Math.pow(rand(), 4);
      var r = (0.45 + big * 1.6) * dpr;
      var a = 0.3 + rand() * 0.7;
      var tint = rand();
      s.fillStyle = tint < 0.15 ? 'rgba(190,210,255,' + a + ')' : tint > 0.9 ? 'rgba(255,230,200,' + a + ')' : 'rgba(255,255,255,' + a + ')';
      s.beginPath();
      s.arc(x, y, r, 0, Math.PI * 2);
      s.fill();
      if (big > 0.5) {
        var g = s.createRadialGradient(x, y, 0, x, y, r * 5);
        g.addColorStop(0, 'rgba(255,255,255,0.25)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        s.fillStyle = g;
        s.fillRect(x - r * 5, y - r * 5, r * 10, r * 10);
      }
    }
  }

  function buildRidges() {
    ridges = [];
    var hz = horizonY();
    var rand = rng(8317);
    var vals = [];
    for (var v = 0; v < 256; v++) vals.push(rand());
    function noise(x) {
      var i = Math.floor(x), f = x - i;
      var a = vals[i & 255], b = vals[(i + 1) & 255];
      return a + (b - a) * f * f * (3 - 2 * f);
    }
    var freq = [1.6, 2.3, 3.1, 4.2];
    var amp = [0.13, 0.11, 0.09, 0.075];
    var base = [-0.035, 0.012, 0.06, 0.115];
    for (var L = 0; L < 4; L++) {
      var pts = [];
      var n = 160;
      for (var i = 0; i <= n; i++) {
        var x = i / n;
        var val = 0, a = 1, f = freq[L], sum = 0;
        for (var o = 0; o < 5; o++) {
          val += noise(x * f + L * 37.3 + o * 11.1) * a;
          sum += a;
          a *= 0.48;
          f *= 2.05;
        }
        val = Math.pow(val / sum, 1.35);
        pts.push(x * W, hz + base[L] * H - val * amp[L] * H * (portrait ? 0.75 : 1));
      }
      ridges.push({ pts: pts, base: hz + base[L] * H });
    }
  }

  function moonPath(now, lat, lon) {
    if (moonCache.data && Math.abs(now - moonCache.at) < 10 * 60000 && moonCache.lat === lat) return moonCache.data;
    // 지금 앞뒤 18시간을 15분 간격으로 훑어 월출·월몰과 최고 고도를 찾음
    var step = 15 * 60000, rise = null, set = null, max = 0;
    var t0 = now.getTime();
    var prev = moonPosition(now, lat, lon).apparentAltitude;
    var curUp = prev > 0;
    var p = prev;
    for (var t = t0 - step; t > t0 - 18 * 3600000; t -= step) {
      var a = moonPosition(new Date(t), lat, lon).apparentAltitude;
      if (a <= 0 && p > 0) { rise = t + (step * a) / (a - p); break; }
      if (a > max) max = a;
      p = a;
    }
    p = prev;
    for (t = t0 + step; t < t0 + 18 * 3600000; t += step) {
      var b = moonPosition(new Date(t), lat, lon).apparentAltitude;
      if (b <= 0 && p > 0) { set = t - (step * b) / (b - p); break; }
      if (b > max) max = b;
      p = b;
    }
    moonCache = { at: now.getTime(), lat: lat, data: { up: curUp, rise: rise, set: set, max: Math.max(max, prev) } };
    return moonCache.data;
  }

  function drawMoon(x, y, r, illum, zenithAngle, alpha) {
    var f = illum.fraction;
    ctx.save();
    ctx.globalAlpha = alpha;
    var g = ctx.createRadialGradient(x, y, r * 0.8, x, y, r * 7);
    g.addColorStop(0, 'rgba(220,230,255,' + (0.16 + f * 0.22) + ')');
    g.addColorStop(1, 'rgba(220,230,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r * 7, y - r * 7, r * 14, r * 14);
    ctx.translate(x, y);
    ctx.rotate(-(zenithAngle + Math.PI / 2));
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(150,165,200,0.18)';
    ctx.fill();
    var k = 1 - 2 * f;
    ctx.beginPath();
    ctx.arc(0, 0, r, -Math.PI / 2, Math.PI / 2, false);
    if (ctx.ellipse) ctx.ellipse(0, 0, Math.max(Math.abs(r * k), 0.01), r, 0, Math.PI / 2, -Math.PI / 2, k > 0);
    ctx.closePath();
    ctx.fillStyle = '#f4f1e6';
    ctx.shadowColor = 'rgba(255,250,230,0.8)';
    ctx.shadowBlur = r * 0.8;
    ctx.fill();
    ctx.restore();
  }

  function renderSpace(state) {
    var g = ctx.createRadialGradient(W * 0.3, H * 0.35, 0, W * 0.3, H * 0.35, Math.max(W, H) * 0.95);
    g.addColorStop(0, '#0d1838');
    g.addColorStop(0.45, '#060c1f');
    g.addColorStop(1, '#020409');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    var blobs = [[0.78, 0.25, 0.45, '64,40,120', 0.22], [0.15, 0.8, 0.5, '20,70,110', 0.2], [0.55, 0.65, 0.35, '110,40,90', 0.12]];
    blobs.forEach(function (b) {
      var rg = ctx.createRadialGradient(W * b[0], H * b[1], 0, W * b[0], H * b[1], Math.max(W, H) * b[2]);
      rg.addColorStop(0, 'rgba(' + b[3] + ',' + b[4] + ')');
      rg.addColorStop(1, 'rgba(' + b[3] + ',0)');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, H);
    });
    ctx.drawImage(stars, 0, 0);
  }

  function render(state) {
    if (!W) resize();
    if (state.mode === 'space') { renderSpace(state); return; }
    var now = state.now;
    var lat = state.lat, lon = state.lon;
    var sun = sunPosition(now, lat, lon);
    var alt = sun.apparentAltitude;
    var evening = sun.hourAngle > 0; // 정오~자정은 노을 색, 자정~정오는 새벽 색
    var col = skyColors(sun.altitude, evening);
    var cloud = clamp((state.cloud || 0) / 100, 0, 1);
    var wet = state.precip ? 0.22 : cloud > 0.85 ? 0.08 : 0;
    var oc = Math.pow(cloud, 1.4) * 0.82;
    var zen = overcast(col.zenith, oc, wet), mid = overcast(col.mid, oc, wet), hor = overcast(col.horizon, oc, wet);
    var cityGlow = Math.max(0, cloud - 0.5) * 2 * clamp((-sun.altitude - 3) / 8, 0, 1);
    if (cityGlow > 0) {
      zen = mix(zen, [22, 24, 32], cityGlow * 0.6);
      mid = mix(mid, [34, 34, 42], cityGlow * 0.65);
      hor = mix(hor, [58, 52, 56], cityGlow * 0.7);
    }
    var hz = horizonY();
    var top = H * 0.09;
    var left = W * 0.05, right = W * 0.95;

    // 1. 하늘 그라데이션
    var g = ctx.createLinearGradient(0, 0, 0, hz);
    g.addColorStop(0, css(zen));
    g.addColorStop(0.55, css(mid));
    g.addColorStop(1, css(hor));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 해 위치 (왼쪽=일출, 오른쪽=일몰)
    var times = state.times;
    var noonAlt = times && times.noonAltitude ? Math.max(times.noonAltitude, 12) : 45;
    function sunX(t) {
      if (!times || !times.sunrise || !times.sunset) return W / 2 + ((sun.azimuth - 180) / 180) * W;
      return left + ((t - times.sunrise.getTime()) / (times.sunset.getTime() - times.sunrise.getTime())) * (right - left);
    }
    function altY(a, max) {
      return hz - (a / max) * (hz - top);
    }
    var sx = sunX(now.getTime());
    var sy = altY(alt, noonAlt);

    // 2. 지평선 노을빛 (박명~골든아워)
    var glow = Math.exp(-Math.pow((sun.altitude + 1.5) / 6.5, 2)) * (1 - oc * 0.7);
    if (glow > 0.01) {
      var gx = clamp(sx, -W * 0.15, W * 1.15);
      var rg = ctx.createRadialGradient(gx, hz, 0, gx, hz, Math.max(W, H) * 0.75);
      var warm = evening ? [255, 120, 70] : [255, 160, 110];
      rg.addColorStop(0, css(warm, 0.62 * glow));
      rg.addColorStop(0.35, css(warm, 0.22 * glow));
      rg.addColorStop(1, css(warm, 0));
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, W, hz + H * 0.05);
    }

    // 3. 별
    var starA = clamp((-sun.altitude - 4) / 12, 0, 1) * (1 - cloud * 0.92);
    if (starA > 0.01) {
      ctx.globalAlpha = starA;
      ctx.drawImage(stars, 0, 0);
      ctx.globalAlpha = 1;
    }

    // 4. 오늘 해가 지나가는 길
    if (times && times.sunrise && times.sunset) {
      var r0 = times.sunrise.getTime(), r1 = times.sunset.getTime();
      ctx.save();
      ctx.setLineDash([6 * dpr, 7 * dpr]);
      ctx.lineCap = 'butt';
      ctx.lineWidth = 1.6 * dpr;
      ctx.strokeStyle = 'rgba(255,255,255,' + (0.22 + 0.18 * starA) + ')';
      ctx.beginPath();
      for (var i = 0; i <= 48; i++) {
        var t = r0 + ((r1 - r0) * i) / 48;
        var a = sunPosition(new Date(t), lat, lon).apparentAltitude;
        var px = sunX(t), py = altY(Math.max(a, 0), noonAlt);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.restore();
    }

    // 5. 달
    var mp = moonPosition(now, lat, lon);
    if (mp.apparentAltitude > -1) {
      var path = moonPath(now, lat, lon);
      var mx;
      if (path.rise && path.set) mx = left + ((now - path.rise) / (path.set - path.rise)) * (right - left);
      else mx = W / 2 + ((mp.azimuth - 180) / 180) * W;
      var my = altY(Math.max(mp.apparentAltitude, 0), Math.max(path.max, 15));
      var illum = moonIllumination(now);
      var mr = Math.min(W, H) * 0.017;
      var dayDim = clamp(1 - (sun.altitude + 4) / 14, 0.35, 1);
      drawMoon(clamp(mx, mr * 3, W - mr * 3), my, mr, illum, illum.angle - mp.parallacticAngle, dayDim * (1 - cloud * 0.6));
    }

    // 6. 해
    if (alt > -1.2) {
      var sr = Math.min(W, H) * 0.021;
      var low = clamp(alt / 12, 0, 1);
      var core = mix([255, 150, 80], [255, 252, 236], low);
      var halo = mix([255, 120, 60], [255, 236, 190], low);
      var vis = 1 - oc * 0.75;
      var hg = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr * 26);
      hg.addColorStop(0, css(halo, 0.42 * vis));
      hg.addColorStop(0.18, css(halo, 0.16 * vis));
      hg.addColorStop(1, css(halo, 0));
      ctx.fillStyle = hg;
      ctx.fillRect(sx - sr * 26, sy - sr * 26, sr * 52, sr * 52);
      var dg = ctx.createRadialGradient(sx, sy, 0, sx, sy, sr * 2.4);
      dg.addColorStop(0, css(core, vis));
      dg.addColorStop(0.42, css(core, vis));
      dg.addColorStop(0.5, css(halo, 0.55 * vis));
      dg.addColorStop(1, css(halo, 0));
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.arc(sx, sy, sr * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // 7. 산 능선 + 골짜기 안개
    var ink = mix([10, 15, 30], zen, 0.18);
    var depth = [0.4, 0.56, 0.72, 0.87];
    var night = clamp((-sun.altitude - 2) / 10, 0, 1);
    for (var L = 0; L < ridges.length; L++) {
      var rd = ridges[L];
      var c = mix(hor, ink, depth[L] + (1 - depth[L]) * night * 0.35);
      ctx.fillStyle = css(c);
      ctx.beginPath();
      ctx.moveTo(0, H);
      for (var q = 0; q < rd.pts.length; q += 2) ctx.lineTo(rd.pts[q], rd.pts[q + 1]);
      ctx.lineTo(W, H);
      ctx.closePath();
      ctx.fill();
      if (L < ridges.length - 1) {
        var mist = ctx.createLinearGradient(0, rd.base - H * 0.02, 0, rd.base + H * 0.07);
        mist.addColorStop(0, css(hor, 0));
        mist.addColorStop(1, css(mix(hor, ink, 0.25), 0.42 * (1 - night * 0.6)));
        ctx.fillStyle = mist;
        ctx.fillRect(0, rd.base - H * 0.02, W, H * 0.09);
      }
    }
  }

  // 비·눈 효과용 타일 이미지
  function fxTile(kind) {
    var c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    var x = c.getContext('2d');
    var rand = rng(kind === 'snow' ? 77 : 42);
    if (kind === 'snow') {
      for (var i = 0; i < 42; i++) {
        var r = 1.4 + Math.pow(rand(), 2) * 3.2;
        var fx = rand() * 256, fy = rand() * 256, a = 0.4 + rand() * 0.45;
        for (var o = -256; o <= 256; o += 256) {
          var sg = x.createRadialGradient(fx, fy + o, 0, fx, fy + o, r);
          sg.addColorStop(0, 'rgba(255,255,255,' + a + ')');
          sg.addColorStop(0.55, 'rgba(255,255,255,' + a * 0.7 + ')');
          sg.addColorStop(1, 'rgba(255,255,255,0)');
          x.fillStyle = sg;
          x.fillRect(fx - r, fy + o - r, r * 2, r * 2);
        }
      }
    } else {
      x.strokeStyle = 'rgba(200,222,255,0.42)';
      x.lineWidth = 1.2;
      x.lineCap = 'round';
      for (var j = 0; j < 64; j++) {
        var px = rand() * 256, py = rand() * 256, len = 12 + rand() * 18;
        for (var w = -256; w <= 256; w += 256) {
          x.beginPath();
          x.moveTo(px, py + w);
          x.lineTo(px - len * 0.16, py + len + w);
          x.stroke();
        }
      }
    }
    return c.toDataURL('image/png');
  }

  return { resize: resize, render: render, fxTile: fxTile };
}
