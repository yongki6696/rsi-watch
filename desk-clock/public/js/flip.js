// 플립 달력 (스플릿 플랩): 요일 · 날짜 · 월 카드가 한 장씩 넘어가며 바뀜
//  · 카드 하나 = 위·아래 반쪽(고정) + 넘어가는 위 반쪽 + 내려오는 아래 반쪽
//  · 날이 여러 번 바뀌었으면(아이패드를 며칠 꺼 둔 경우 등) 하루씩 차례로 넘김
//  · 글자가 카드보다 넓으면 가로로만 살짝 좁혀서 맞춤

var DAYS_EN = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
var MONTHS_EN = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
var DAYS_KO = ['일요일', '월요일', '화요일', '수요일', '목요일', '금요일', '토요일'];

function createCard(el) {
  el.innerHTML =
    '<div class="fl-half fl-top"><span><b></b></span></div>' +
    '<div class="fl-half fl-bottom"><span><b></b></span></div>' +
    '<div class="fl-half fl-top fl-flap"><span><b></b></span></div>' +
    '<div class="fl-half fl-bottom fl-flap2"><span><b></b></span></div>' +
    '<i class="fl-seam"></i>';
  var bs = el.querySelectorAll('b');
  var top = bs[0], bottom = bs[1], flapTop = bs[2], flapBottom = bs[3];
  var value = null;
  var queue = [];
  var busy = false;
  var timer = 0;

  function put(node, text) {
    node.textContent = text;
    fit(node);
  }

  function fit(node) {
    node.style.transform = '';
    node.style.fontSize = '';
    var max = el.clientWidth * 0.86;
    var w = node.offsetWidth;
    if (w > max && w > 0) {
      var k = max / w;
      // 영문은 원래 플립 카드처럼 좁고 높게(0.62배까지), 한글은 덜 좁히고 대신 글자 크기를 줄임
      var minK = /[\uAC00-\uD7A3]/.test(node.textContent) ? 0.85 : 0.62;
      if (k < minK) {
        node.style.fontSize = ((k / minK) * 100).toFixed(1) + '%';
        k = minK;
      }
      node.style.transform = 'scaleX(' + k.toFixed(3) + ')';
    }
  }

  function step() {
    if (!queue.length) { busy = false; return; }
    busy = true;
    var next = queue.shift();
    var prev = value;
    // 넘기기 직전: 뒤에 다음 값(위), 앞에 지금 값(아래)
    put(top, next);
    put(flapBottom, next);
    put(flapTop, prev);
    put(bottom, prev);
    var fast = queue.length > 0;
    el.style.setProperty('--fl-d', fast ? '0.17s' : '0.3s');
    el.classList.remove('go');
    void el.offsetWidth;
    el.classList.add('go');
    timer = setTimeout(function () {
      put(bottom, next);
      put(flapTop, next);
      el.classList.remove('go');
      value = next;
      step();
    }, fast ? 380 : 640);
  }

  return {
    set: function (text, animate) {
      var last = queue.length ? queue[queue.length - 1] : value;
      if (!animate || value === null) {
        clearTimeout(timer);
        queue = [];
        busy = false;
        el.classList.remove('go');
        value = text;
        [top, bottom, flapTop, flapBottom].forEach(function (n) { put(n, text); });
        return;
      }
      if (text === last) return;
      queue.push(text);
      if (!busy) step();
    },
    refit: function () { [top, bottom, flapTop, flapBottom].forEach(fit); },
    value: function () { return value; }
  };
}

export function createFlipCalendar(root) {
  var day = createCard(root.querySelector('#flip-day'));
  var date = createCard(root.querySelector('#flip-date'));
  var month = createCard(root.querySelector('#flip-month'));
  var lang = 'en';
  var shown = null; // 지금 카드에 보이는 날짜(자정 기준)
  var introTimer = 0;

  function labels(d) {
    return lang === 'ko'
      ? [DAYS_KO[d.getDay()], String(d.getDate()), d.getMonth() + 1 + '월']
      : [DAYS_EN[d.getDay()], String(d.getDate()), MONTHS_EN[d.getMonth()]];
  }

  function setAll(d, animate) {
    var l = labels(d);
    day.set(l[0], animate);
    date.set(l[1], animate);
    month.set(l[2], animate);
  }

  function midnight(now) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }

  return {
    // mode: 'instant'(바로 표시) | 'animate'(날짜가 바뀌었으면 넘김) | 'intro'(어제 → 오늘로 한 번 넘겨 보여 줌)
    show: function (now, mode) {
      var today = midnight(now);
      clearTimeout(introTimer);
      if (mode === 'intro') {
        var y = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
        setAll(y, false);
        shown = today;
        introTimer = setTimeout(function () { setAll(today, true); }, 450);
        return;
      }
      if (mode === 'instant' || !shown) {
        setAll(today, false);
        shown = today;
        return;
      }
      if (today.getTime() === shown.getTime()) return;
      if (today > shown) {
        // 하루씩 차례로 (최대 7번, 그보다 많이 지났으면 마지막에 오늘로 바로)
        var d = new Date(shown.getFullYear(), shown.getMonth(), shown.getDate());
        for (var i = 0; i < 7 && d < today; i++) {
          d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1);
          setAll(d, true);
        }
        if (d < today) setAll(today, true);
      } else {
        setAll(today, true);
      }
      shown = today;
    },
    setLang: function (l) {
      if (l === lang) return;
      lang = l;
      if (shown) setAll(shown, false);
    },
    refit: function () { day.refit(); date.refit(); month.refit(); }
  };
}
