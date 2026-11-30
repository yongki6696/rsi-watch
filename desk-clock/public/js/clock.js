// 아날로그 시계
//  · 바늘은 각각 별도 레이어에서 CSS/Web Animations로 회전 → GPU 합성만으로 부드럽게 움직이고
//    메인 스레드는 거의 쉬므로 24시간 켜 두어도 가볍습니다.
//  · 30초마다 실제 시각과 비교해 어긋나면 바로잡습니다(기기 절전 후 복귀 등).

var NS = 'http://www.w3.org/2000/svg';
var DUR = { hour: 43200000, min: 3600000, sec: 60000 };
var WEEK = ['일', '월', '화', '수', '목', '금', '토'];

function pt(r, deg) {
  var a = (deg * Math.PI) / 180;
  return [500 + r * Math.sin(a), 500 - r * Math.cos(a)];
}

function f1(n) {
  return Math.round(n * 10) / 10;
}

function handSvg(kind, shadow, uid) {
  var fill = shadow ? '#000' : '#fff';
  var stroke = shadow ? 'none' : 'rgba(10,16,30,0.32)';
  var filt = shadow ? ' filter="url(#' + uid + ')"' : '';
  var defs = shadow
    ? '<defs><filter id="' + uid + '" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="7"/></filter></defs>'
    : '';
  var body = '';
  if (kind === 'hour') {
    body = '<rect x="484" y="262" width="32" height="306" rx="16" fill="' + fill + '" stroke="' + stroke + '" stroke-width="3"/>';
  } else if (kind === 'min') {
    body = '<rect x="489" y="108" width="22" height="460" rx="11" fill="' + fill + '" stroke="' + stroke + '" stroke-width="3"/>' +
      (shadow ? '' : '<circle cx="500" cy="500" r="25" fill="#fff" stroke="' + stroke + '" stroke-width="3"/>');
  } else {
    var c = shadow ? '#000' : 'var(--accent)';
    body = '<rect x="497" y="92" width="6" height="508" rx="3" fill="' + c + '"/>' +
      '<rect x="492.5" y="560" width="15" height="78" rx="7.5" fill="' + c + '"/>' +
      '<circle cx="500" cy="500" r="16" fill="' + c + '"/>' +
      (shadow ? '' : '<circle cx="500" cy="500" r="6" fill="#1b2236"/>');
  }
  return '<svg viewBox="0 0 1000 1000">' + defs + '<g' + filt + '>' + body + '</g></svg>';
}

export function createClock(root) {
  var face = root.querySelector('#face');
  var hands = { hour: [], min: [], sec: [] };
  var uidSeq = 0;
  ['hour', 'min', 'sec'].forEach(function (k) {
    var cls = k === 'hour' ? '.h-hour' : k === 'min' ? '.h-min' : '.h-sec';
    var els = root.querySelectorAll(cls);
    for (var i = 0; i < els.length; i++) {
      var shadow = els[i].parentNode.className.indexOf('hand-shadow') >= 0;
      els[i].innerHTML = handSvg(k, shadow, 'hs-' + k + '-' + uidSeq++);
      hands[k].push(els[i]);
    }
  });

  var opts = { dial: 'glass', numerals: 'arabic', digital: true, seconds: 'sweep' };
  var anims = { hour: [], min: [], sec: [] };
  var useWaapi = typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function';
  var tickTimer = null;
  var tickDeg = 0;
  var dateEl = null;
  var timeEl = null;

  function buildFace() {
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
        '" stroke="rgba(255,255,255,' + a + ')" stroke-width="' + w + '" stroke-linecap="round"/>';
    }
    if (globe || opts.numerals === 'arabic') {
      for (var h = 1; h <= 12; h++) {
        var p = pt(globe ? 446 : 372, h * 30);
        s += '<text class="num" x="' + f1(p[0]) + '" y="' + f1(p[1] + (globe ? 2 : 4)) + '" font-size="' +
          (globe ? 46 : 90) + '"' + (globe ? ' font-weight="600"' : '') + '>' + h + '</text>';
      }
    }
    if (!globe) {
      s += '<text class="face-date" id="face-date" x="500" y="318" font-size="34"></text>';
      s += '<text class="face-time" id="face-time" x="500" y="692" font-size="54"></text>';
    }
    face.innerHTML = s;
    dateEl = face.querySelector('#face-date');
    timeEl = face.querySelector('#face-time');
    root.className = 'clock ' + (globe ? 'globe-dial' : 'glass-dial') + (opts.seconds === 'off' ? ' no-seconds' : '');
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
      var changedFace = o.dial !== opts.dial || o.numerals !== opts.numerals;
      var changedSec = o.seconds !== opts.seconds;
      opts = Object.assign({}, opts, o);
      buildFace();
      updateTexts(new Date());
      if (changedSec || changedFace || !anims.hour.length) start();
    },
    start: start,
    resync: resync,
    updateTexts: updateTexts
  };
}
