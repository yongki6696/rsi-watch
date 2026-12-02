// 아날로그 시계
//  · look 'sky'(기본): 유리·지구 시계판 / 'classic': 흰 문자판에 굵은 숫자, 검은 바늘, 빨간 초침
//    (classic의 색은 CSS 변수 --fc-ink, --fc-hand, --fc-sec 로 정해 흰색·검은색 디자인이 같은 코드를 씀)
//  · 바늘은 각각 별도 레이어에서 CSS/Web Animations로 회전 → GPU 합성만으로 부드럽게 움직이고
//    메인 스레드는 거의 쉬므로 24시간 켜 두어도 가볍습니다.
//  · 30초마다 실제 시각과 비교해 어긋나면 바로잡습니다(기기 절전 후 복귀 등).

var NS = 'http://www.w3.org/2000/svg';
var DUR = { hour: 43200000, min: 3600000, sec: 60000 };
var WEEK = ['일', '월', '화', '수', '목', '금', '토'];
// 로마 숫자: 시계판 전통대로 4는 IIII (VIII와 좌우 균형)
var ROMAN = ['', 'I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII'];

function pt(r, deg) {
  var a = (deg * Math.PI) / 180;
  return [500 + r * Math.sin(a), 500 - r * Math.cos(a)];
}

function f1(n) {
  return Math.round(n * 10) / 10;
}

function classicHand(kind, shadow, uid) {
  var filt = shadow ? ' filter="url(#' + uid + ')"' : '';
  var defs = shadow
    ? '<defs><filter id="' + uid + '" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="6"/></filter></defs>'
    : '';
  var ink = shadow ? 'fill:#000' : 'fill:var(--fc-hand,#111)';
  var red = shadow ? 'fill:#000' : 'fill:var(--fc-sec,#d42a20)';
  var body;
  if (kind === 'hour') {
    body = '<path style="' + ink + '" d="M484 562 L516 562 L508 236 L500 212 L492 236 Z"/>';
  } else if (kind === 'min') {
    body = '<path style="' + ink + '" d="M488 572 L512 572 L505 104 L500 82 L495 104 Z"/>' +
      '<circle cx="500" cy="500" r="30" style="' + ink + '"/>';
  } else {
    body = '<rect x="497" y="66" width="6" height="512" style="' + red + '"/>' +
      '<rect x="494.5" y="560" width="11" height="62" style="' + red + '"/>' +
      '<circle cx="500" cy="500" r="13" style="' + red + '"/>' +
      (shadow ? '' : '<circle cx="500" cy="500" r="4.5" style="fill:var(--fc-hand,#111)"/>');
  }
  // 가운데 축 덮개에 왼쪽 위 빛 → 볼록하게
  if (!shadow && kind !== 'hour') {
    var hi = uid + '-hi';
    defs += '<defs><radialGradient id="' + hi + '" cx="0.35" cy="0.3" r="0.7">' +
      '<stop offset="0" stop-color="#fff" stop-opacity="0.55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs>';
    body += kind === 'min'
      ? '<circle cx="500" cy="500" r="30" fill="url(#' + hi + ')" opacity="0.6"/>'
      : '<circle cx="500" cy="500" r="13" fill="url(#' + hi + ')"/>';
  }
  return '<svg viewBox="0 0 1000 1000">' + defs + '<g' + filt + '>' + body + '</g></svg>';
}

// 클래식 문자판: 분 점·시 막대, 굵은 숫자(아라비아 또는 로마), 글자
function classicFace(roman) {
  // 숫자와 시 막대는 문자판에 붙인 블록처럼: 그림자 → 옆면(두께) → 윗면 모서리 빛 → 앞면(광택) 순서로 겹쳐 그림
  // 색은 CSS 변수(--fc-num-*)로 정해서 흰색·검은색 디자인이 같은 코드를 씀
  var fs = roman ? 100 : 128;
  var k = fs / 128; // 블록 두께·그림자 길이는 글자 크기에 비례
  var nums = '', bars = '', dots = '';
  for (var h = 1; h <= 12; h++) {
    // 로마 숫자는 글자가 넓어서 조금 작게, 안쪽에 (VIII도 시 막대에 닿지 않게)
    var p = pt(roman ? 356 : 378, h * 30);
    nums += '<text class="cnum' + (roman ? ' croman' : '') + '" x="' + f1(p[0]) + '" y="' + f1(p[1] + 3) + '" font-size="' + fs + '">' +
      (roman ? ROMAN[h] : h) + '</text>';
  }
  for (var i = 0; i < 60; i++) {
    if (i % 5 === 0) {
      var a = pt(452, i * 6), b = pt(482, i * 6);
      bars += '<line x1="' + f1(a[0]) + '" y1="' + f1(a[1]) + '" x2="' + f1(b[0]) + '" y2="' + f1(b[1]) + '" stroke-width="14"/>';
    } else {
      var c = pt(467, i * 6);
      dots += '<circle cx="' + f1(c[0]) + '" cy="' + f1(c[1]) + '" r="6" style="fill:var(--fc-ink,#111)"/>';
    }
  }
  var layer = function (cls, dx, dy, barStyle, withBars) {
    return '<g class="' + cls + '" transform="translate(' + f1(dx) + ' ' + f1(dy) + ')">' + nums +
      (withBars ? '<g style="' + barStyle + '">' + bars + '</g>' : '') + '</g>';
  };
  var s = '<defs>' +
    '<filter id="cn-blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="' + f1(3 * k) + '"/></filter>' +
    '<linearGradient id="cn-face" x1="0" y1="0" x2="0.3" y2="1">' +
    '<stop offset="0" style="stop-color:var(--fc-num-top,#3a3a3a)"/><stop offset="1" style="stop-color:var(--fc-num-bot,#050505)"/>' +
    '</linearGradient></defs>';
  // 문자판에 떨어지는 그림자 (빛은 왼쪽 위) — 보일 듯 말 듯 얇게
  s += '<g filter="url(#cn-blur)">' + layer('cn-shadow', 5 * k, 7 * k, 'stroke:#000', true) + '</g>';
  // 옆면: 오른쪽 아래로 아주 조금 밀린 복사본 두 장으로 얇은 두께
  for (var j = 2; j >= 1; j--) s += layer('cn-side', j * 0.75 * k, j * 0.95 * k, 'stroke:var(--fc-num-side,#3a3a3a)', true);
  // 윗면 왼쪽 위 모서리에 비친 빛
  s += layer('cn-rim', -1 * k, -1 * k, 'stroke:var(--fc-num-rim,#c8c8c8)', true);
  s += dots;
  // 앞면
  s += '<g class="cn-front"><g style="stroke:var(--fc-ink,#111)">' + bars + '</g>' + nums.replace(/class="cnum/g, 'class="cnum cn-face') + '</g>';
  s += '<text class="cbrand" x="500" y="252" font-size="27">QUARTZ</text>';
  s += '<text class="ccal" x="500" y="712" font-size="28">automatic calendar</text>';
  return s;
}

function handSvg(kind, shadow, uid, look) {
  if (look === 'classic') return classicHand(kind, shadow, uid);
  var fill = shadow ? '#000' : '#fff';
  var stroke = shadow ? 'none' : 'rgba(10,16,30,0.32)';
  var filt = shadow ? ' filter="url(#' + uid + ')"' : '';
  var defs = shadow
    ? '<defs><filter id="' + uid + '" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7"/></filter></defs>'
    : '';
  var body = '';
  if (kind === 'hour') {
    body = '<rect x="485" y="262" width="30" height="306" fill="' + fill + '" stroke="' + stroke + '" stroke-width="3"/>';
  } else if (kind === 'min') {
    body = '<rect x="490" y="108" width="20" height="460" fill="' + fill + '" stroke="' + stroke + '" stroke-width="3"/>' +
      (shadow ? '' : '<circle cx="500" cy="500" r="25" fill="#fff" stroke="' + stroke + '" stroke-width="3"/>');
  } else {
    var c = shadow ? '#000' : 'var(--accent)';
    body = '<rect x="497" y="92" width="6" height="508" fill="' + c + '"/>' +
      '<rect x="492.5" y="560" width="15" height="78" fill="' + c + '"/>' +
      '<circle cx="500" cy="500" r="16" fill="' + c + '"/>' +
      (shadow ? '' : '<circle cx="500" cy="500" r="6" fill="#1b2236"/>');
  }
  return '<svg viewBox="0 0 1000 1000">' + defs + '<g' + filt + '>' + body + '</g></svg>';
}

export function createClock(root, look) {
  look = look || 'sky';
  var face = root.querySelector('.face');
  // 레이아웃용으로 붙어 있던 클래스(fc-clock 등)는 지키고 상태 클래스만 바꿈
  var baseClass = root.className.replace(/\b(glass-dial|globe-dial|classic-dial|no-seconds)\b/g, '').replace(/\s+/g, ' ').trim();
  var running = false;
  var hands = { hour: [], min: [], sec: [] };
  var uidSeq = 0;
  ['hour', 'min', 'sec'].forEach(function (k) {
    var cls = k === 'hour' ? '.h-hour' : k === 'min' ? '.h-min' : '.h-sec';
    var els = root.querySelectorAll(cls);
    for (var i = 0; i < els.length; i++) {
      var shadow = els[i].parentNode.className.indexOf('hand-shadow') >= 0;
      els[i].innerHTML = handSvg(k, shadow, 'hs-' + look + '-' + k + '-' + uidSeq++, look);
      hands[k].push(els[i]);
    }
  });

  var opts = { dial: 'glass', numerals: 'arabic', numeralStyle: 'arabic', digital: true, seconds: 'sweep' };
  var anims = { hour: [], min: [], sec: [] };
  var useWaapi = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
  var tickTimer = null;
  var tickDeg = 0;
  var dateEl = null;
  var timeEl = null;

  function buildFace() {
    if (look === 'classic') {
      face.innerHTML = classicFace(opts.numeralStyle === 'roman');
      dateEl = timeEl = null;
      root.className = baseClass + ' classic-dial' + (opts.seconds === 'off' ? ' no-seconds' : '');
      return;
    }
    var s = '';
    var globe = opts.dial === 'globe';
    for (var i = 0; i < 60; i++) {
      var hour = i % 5 === 0;
      var r1, r2, w, a;
      if (globe) {
        r1 = hour ? 470 : 482; r2 = 493; w = hour ? 6 : 2.5; a = hour ? 0.9 : 0.45;
      } else if (opts.numerals === 'bars') {
        var major = i % 15 === 0;
        r1 = major ? 372 : hour ? 400 : 458; r2 = 478; w = major ? 16 : hour ? 10 : 3; a = hour ? 0.95 : 0.5;
      } else {
        r1 = hour ? 440 : 458; r2 = 477; w = hour ? 7 : 3; a = hour ? 0.95 : 0.48;
      }
      var p1 = pt(r1, i * 6), p2 = pt(r2, i * 6);
      s += '<line x1="' + f1(p1[0]) + '" y1="' + f1(p1[1]) + '" x2="' + f1(p2[0]) + '" y2="' + f1(p2[1]) +
        '" stroke="rgba(255,255,255,' + a + ')" stroke-width="' + w + '"/>';
    }
    if (globe || opts.numerals === 'arabic') {
      var roman = opts.numeralStyle === 'roman';
      for (var h = 1; h <= 12; h++) {
        var r = globe ? (roman ? 436 : 446) : (roman ? 360 : 372);
        var size = globe ? (roman ? 38 : 46) : (roman ? 70 : 88);
        var p = pt(r, h * 30);
        s += '<text class="num' + (roman ? ' roman' : '') + '" x="' + f1(p[0]) + '" y="' + f1(p[1] + (globe ? 2 : 4)) + '" font-size="' +
          size + '">' + (roman ? ROMAN[h] : h) + '</text>';
      }
    }
    if (!globe) {
      s += '<text class="face-date" id="face-date" x="500" y="318" font-size="34"></text>';
      s += '<text class="face-time" id="face-time" x="500" y="692" font-size="54"></text>';
    }
    face.innerHTML = s;
    dateEl = face.querySelector('#face-date');
    timeEl = face.querySelector('#face-time');
    root.className = baseClass + ' ' + (globe ? 'globe-dial' : 'glass-dial') + (opts.seconds === 'off' ? ' no-seconds' : '');
  }

  function positions(now) {
    var ms = now.getSeconds() * 1000 + now.getMilliseconds();
    var m = now.getMinutes() * 60000 + ms;
    return { sec: ms, min: m, hour: (now.getHours() % 12) * 3600000 + m };
  }

  function stopAll() {
    ['hour', 'min', 'sec'].forEach(function (k) {
      anims[k].forEach(function (a) { a.cancel(); });
      anims[k] = [];
      hands[k].forEach(function (el) {
        el.style.animation = 'none';
        el.style.transform = '';
        el.classList.remove('tick');
      });
    });
    if (tickTimer) clearTimeout(tickTimer);
    tickTimer = null;
  }

  function startHand(k, pos) {
    hands[k].forEach(function (el) {
      if (useWaapi) {
        var a = el.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], {
          duration: DUR[k],
          iterations: Infinity
        });
        a.currentTime = pos;
        anims[k].push(a);
      } else {
        el.style.animation = 'none';
        void el.offsetWidth;
        el.style.animation = 'spin ' + DUR[k] + 'ms linear -' + pos + 'ms infinite';
      }
    });
  }

  function tick() {
    var now = new Date();
    var sec = now.getSeconds();
    var target = sec * 6;
    // 각도를 계속 늘려 59→0초에서 바늘이 거꾸로 돌지 않게 함
    var base = Math.floor(tickDeg / 360) * 360;
    var next = base + target;
    if (next < tickDeg - 1) next += 360;
    tickDeg = next;
    hands.sec.forEach(function (el) { el.style.transform = 'rotate(' + tickDeg + 'deg)'; });
    tickTimer = setTimeout(tick, 1000 - now.getMilliseconds() + 8);
  }

  function start() {
    stopAll();
    running = true;
    var pos = positions(new Date());
    startHand('hour', pos.hour);
    startHand('min', pos.min);
    if (opts.seconds === 'sweep') {
      startHand('sec', pos.sec);
    } else if (opts.seconds === 'tick') {
      var now = new Date();
      tickDeg = now.getSeconds() * 6;
      hands.sec.forEach(function (el) {
        el.classList.remove('tick');
        el.style.transform = 'rotate(' + tickDeg + 'deg)';
        void el.offsetWidth;
        el.classList.add('tick');
      });
      tickTimer = setTimeout(tick, 1000 - now.getMilliseconds() + 8);
    }
  }

  // 애니메이션이 실제 시각과 어긋났는지 확인하고 바로잡음
  function resync(force) {
    if (!running) return;
    var pos = positions(new Date());
    if (!useWaapi) {
      if (force) start();
      return;
    }
    var bad = force;
    ['hour', 'min', 'sec'].forEach(function (k) {
      anims[k].forEach(function (a) {
        var cur = a.currentTime % DUR[k];
        var diff = Math.abs(cur - pos[k]);
        diff = Math.min(diff, DUR[k] - diff);
        if (diff > 120 || a.playState !== 'running') bad = true;
      });
    });
    if (!bad) return;
    ['hour', 'min', 'sec'].forEach(function (k) {
      anims[k].forEach(function (a) {
        a.currentTime = pos[k];
        if (a.playState !== 'running') a.play();
      });
    });
  }

  function updateTexts(now) {
    if (dateEl) {
      dateEl.textContent = opts.digital
        ? now.getMonth() + 1 + '월 ' + now.getDate() + '일 ' + WEEK[now.getDay()] + '요일'
        : '';
    }
    if (timeEl) {
      var h = now.getHours();
      var m = now.getMinutes();
      timeEl.textContent = opts.digital
        ? (h < 12 ? '오전 ' : '오후 ') + (h % 12 === 0 ? 12 : h % 12) + ':' + (m < 10 ? '0' : '') + m
        : '';
    }
  }

  return {
    configure: function (o) {
      var changedFace = o.dial !== opts.dial || o.numerals !== opts.numerals || o.numeralStyle !== opts.numeralStyle;
      var changedSec = o.seconds !== opts.seconds;
      opts = Object.assign({}, opts, o);
      buildFace();
      updateTexts(new Date());
      if (changedSec || changedFace || !anims.hour.length) start();
    },
    start: start,
    stop: function () { running = false; stopAll(); },
    running: function () { return running; },
    resync: resync,
    updateTexts: updateTexts
  };
}
