// 설정 저장 + 설정 화면 + 위치(GPS · 도시 · 검색)

import { CITIES, nearestCity } from './cities.js';

var KEY = 'deskclock.settings.v1';

export var DEFAULTS = {
  v: 2, // 설정 형식 버전 (2부터 처음 켜면 플립 화이트)
  place: null, // { name, lat, lon, source }
  design: 'flip-white', // flip-white | flip-black | sky
  flipLang: 'en', // en | ko (플립 달력 글자)
  numeralStyle: 'arabic', // arabic | roman (아날로그 시계판 숫자 모양, 두 디자인 공통)
  background: 'sky', // sky | space
  dial: 'globe', // globe | glass
  numerals: 'arabic', // arabic | bars
  seconds: 'sweep', // sweep | tick | off
  digital: true,
  fx: true,
  globeMotion: true,
  skyMotion: true,
  dim: 'mild', // off | mild | medium | strong
  keepAwake: true,
  burnIn: true,
  autoReload: true,
  fullscreen: true, // 탭하면 전체 화면(위쪽 상태 막대 숨김) — 아이패드
  askedLocation: false
};

export var SEOUL = { name: '서울', lat: 37.5665, lon: 126.978, source: 'default' };

export function loadSettings() {
  var s = {};
  try { s = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch (e) { s = {}; }
  // 예전 버전은 기본 화면이 하늘시계라 설정에 그대로 저장되어 있음 → 한 번만 플립 화이트로 바꿈
  // (index.html 의 첫 화면 스크립트도 같은 규칙)
  if (!s.v && s.design === 'sky') s.design = 'flip-white';
  return Object.assign({}, DEFAULTS, s, { v: DEFAULTS.v });
}

export function saveSettings(s) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch (e) { /* 저장 불가(사생활 보호 모드 등) */ }
}

function timeout(p, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
    p.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

// GPS로 현재 위치 → { name, lat, lon, source: 'gps' }
export function locateGps() {
  return new Promise(function (resolve, reject) {
    if (!navigator.geolocation) { reject(new Error('unsupported')); return; }
    navigator.geolocation.getCurrentPosition(function (pos) {
      var lat = Math.round(pos.coords.latitude * 1000) / 1000;
      var lon = Math.round(pos.coords.longitude * 1000) / 1000;
      var near = nearestCity(lat, lon, 20);
      if (near) { resolve({ name: near, lat: lat, lon: lon, source: 'gps' }); return; }
      reverseName(lat, lon).then(function (name) {
        resolve({ name: name || '현재 위치', lat: lat, lon: lon, source: 'gps' });
      });
    }, function (err) { reject(err); }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
  });
}

function reverseName(lat, lon) {
  var url = 'https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=' + lat + '&longitude=' + lon + '&localityLanguage=ko';
  return timeout(fetch(url), 8000).then(function (r) { return r.json(); }).then(function (d) {
    var parts = [d.city || d.principalSubdivision, d.locality].filter(function (x, i, a) { return x && a.indexOf(x) === i; });
    return parts.slice(0, 2).join(' ');
  }).catch(function () { return null; });
}

export function searchPlaces(q) {
  var url = 'https://geocoding-api.open-meteo.com/v1/search?count=8&language=ko&format=json&name=' + encodeURIComponent(q);
  return timeout(fetch(url), 10000).then(function (r) { return r.json(); }).then(function (d) {
    return (d.results || []).map(function (x) {
      return {
        name: x.name,
        detail: [x.admin1, x.country].filter(Boolean).join(', '),
        lat: x.latitude,
        lon: x.longitude
      };
    });
  });
}

function seg(key, value, options) {
  return '<div class="seg" data-key="' + key + '">' + options.map(function (o) {
    return '<button type="button" data-v="' + o[0] + '"' + (String(o[0]) === String(value) ? ' class="on"' : '') + '>' + o[1] + '</button>';
  }).join('') + '</div>';
}

function row(title, sub, control) {
  return '<div class="s-row"><span>' + title + (sub ? '<small>' + sub + '</small>' : '') + '</span>' + control + '</div>';
}

var ONOFF = [[true, '켜기'], [false, '끄기']];

function esc(s) {
  return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
}

export function createSettingsSheet(sheet, card, getState, onChange, toast) {
  var searchTimer = 0;

  function render() {
    var s = getState().settings;
    var place = s.place || SEOUL;
    var wake = getState().wake;
    var wakeText = {
      locked: '화면 켜짐 유지 중이에요',
      video: '화면 켜짐 유지 중이에요 (영상 방식)',
      unsupported: '이 기기는 자동 유지를 지원하지 않아요 — 아래 "자동 잠금 안 함"을 꼭 설정하세요',
      failed: '화면을 한 번 탭하면 켜짐 유지를 다시 시도해요',
      idle: '꺼져 있어요'
    }[wake] || '';
    var html = '';
    html += '<div class="s-top"><h2>설정</h2><button type="button" class="s-close" data-act="close">완료</button></div>';

    html += '<div class="s-sec"><h3>위치 · 날씨 지역</h3>';
    html += '<div class="s-row"><span>' + esc(place.name) + '<small>' +
      (place.source === 'gps' ? 'GPS 위치' : place.source === 'default' ? '기본값' : '직접 선택') + ' · ' +
      place.lat.toFixed(2) + ', ' + place.lon.toFixed(2) + '</small></span>' +
      '<button type="button" class="s-btn primary" data-act="gps">현재 위치 사용</button></div>';
    html += '<div class="s-cities">' + CITIES.map(function (c) {
      return '<button type="button" data-city="' + c[0] + '"' + (place.name === c[0] ? ' class="on"' : '') + '>' + c[0] + '</button>';
    }).join('') + '</div>';
    html += '<input class="s-input" id="s-search" type="search" placeholder="다른 지역 검색 (예: 제주, 도쿄, Paris)" autocomplete="off">';
    html += '<div class="s-results" id="s-results"></div></div>';

    html += '<div class="s-sec"><h3>시계 디자인</h3>';
    html += row('디자인', '플립 달력 시계는 아이패드를 세로로 세워 두면 실제 벽시계처럼 보여요',
      seg('design', s.design, [['sky', '하늘시계'], ['flip-white', '플립 화이트'], ['flip-black', '플립 블랙']]));
    html += row('시계 숫자', '아날로그 시계판의 숫자 모양 (예: 1 2 3 / I II III)',
      seg('numeralStyle', s.numeralStyle, [['arabic', '아라비아 숫자'], ['roman', '로마 숫자']]));
    html += row('플립 달력 글자', '요일·월 표기 (예: MON / 월요일)', seg('flipLang', s.flipLang, [['en', '영어'], ['ko', '한글']]));
    html += '</div>';

    html += '<div class="s-sec"><h3>화면 (하늘시계 디자인)</h3>';
    html += row('배경', '실시간 하늘: 실제 해·달 위치, 구름 양, 바람에 맞춘 실사 하늘과 바다', seg('background', s.background, [['sky', '실시간 하늘'], ['space', '우주']]));
    html += row('시계판', '3D 지구: 지금 해가 비추는 곳과 밤의 도시 불빛', seg('dial', s.dial, [['globe', '3D 지구'], ['glass', '유리']]));
    html += row('눈금', '숫자 모양은 위 ‘시계 숫자’에서 골라요', seg('numerals', s.numerals, [['arabic', '숫자'], ['bars', '막대']]));
    html += row('초침', '', seg('seconds', s.seconds, [['sweep', '부드럽게'], ['tick', '째깍'], ['off', '숨김']]));
    html += row('날짜·디지털 시각', '유리 시계판 안에 표시', seg('digital', s.digital, [[true, '표시'], [false, '숨김']]));
    html += row('하늘 움직임', '구름이 바람 따라 흐르고 바다가 일렁여요. 끄면 30초마다 한 번만 그려요', seg('skyMotion', s.skyMotion, ONOFF));
    html += row('지구 움직임', '끄면 30초마다 한 번만 그려 전력을 아껴요', seg('globeMotion', s.globeMotion, ONOFF));
    html += row('비·눈 효과', '비나 눈이 올 때 배경에 표시', seg('fx', s.fx, ONOFF));
    html += '</div>';

    html += '<div class="s-sec"><h3>밤 시간</h3>';
    html += row('밤에 화면 어둡게', '해가 진 뒤 서서히 어두워지고 해 뜨기 전에 밝아져요', seg('dim', s.dim, [['off', '끄기'], ['mild', '약하게'], ['medium', '보통'], ['strong', '강하게']]));
    html += '</div>';

    html += '<div class="s-sec"><h3>24시간 켜 두기</h3>';
    html += row('전체 화면 (상단 바 숨기기)', getState().fsSupported
      ? '켜 두면 화면을 한 번 탭할 때 위쪽 시각·배터리 줄이 사라져요'
      : '이 화면에서는 기기가 전체 화면을 허락하지 않아요. 아이패드는 Safari에서 이 주소를 열면 돼요',
      seg('fullscreen', s.fullscreen, ONOFF));
    html += row('화면 켜짐 유지', wakeText, seg('keepAwake', s.keepAwake, ONOFF));
    html += row('번인 방지', '몇 분마다 화면 전체를 몇 픽셀씩 옮겨요', seg('burnIn', s.burnIn, ONOFF));
    html += row('매일 새벽 4시 새로고침', '오래 켜 두어도 가볍게 유지해요 (전체 화면 중에는 건너뛰어요)', seg('autoReload', s.autoReload, ONOFF));
    html += '</div>';

    html += '<div class="s-sec"><h3>아이패드를 탁상시계로 쓰는 법</h3><div class="s-help"><ol>' +
      '<li>Safari에서 이 페이지를 열고 <b>공유 버튼 → 홈 화면에 추가</b>를 누르세요. 홈 화면 아이콘으로 열면 주소창 없이 전체 화면으로 떠요.</li>' +
      '<li><b>설정 → 디스플레이 및 밝기 → 자동 잠금 → 안 함</b>으로 바꾸세요. 화면이 꺼지지 않는 가장 확실한 방법이에요.</li>' +
      '<li>충전기를 꽂아 두세요. 오래 충전하는 기기라면 <b>설정 → 배터리 → 배터리 성능 상태 및 충전 → 충전 최적화(80% 제한)</b>를 켜 두면 배터리에 좋아요.</li>' +
      '<li>다른 앱으로 넘어가지 않게 하려면 <b>설정 → 손쉬운 사용 → 사용법 유도된 접근</b>을 켜고, 시계 화면에서 상단(전원) 버튼을 세 번 누르세요.</li>' +
      '<li>밤에 너무 밝으면 위 <b>밤에 화면 어둡게</b>를 "강하게"로, 혹은 iPad 밝기를 낮추세요.</li>' +
      '</ol></div></div>';

    html += '<div class="s-foot">날씨: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0) · ' +
      '대기질: CAMS(Open-Meteo) · 지구 이미지: NASA Visible Earth · 공휴일: 우주항공청 월력요항 기준 계산<br>' +
      '시각은 iPad 시계를 그대로 쓰고, 해·달·음력·절기는 기기 안에서 계산해요.</div>';
    card.innerHTML = html;
  }

  function setPlace(p) {
    var s = getState().settings;
    s.place = p;
    onChange('place');
    render();
  }

  card.addEventListener('click', function (e) {
    var t = e.target;
    while (t && t !== card && !t.getAttribute('data-v') && !t.getAttribute('data-act') && !t.getAttribute('data-city') && !t.getAttribute('data-pick')) t = t.parentNode;
    if (!t || t === card) return;
    var s = getState().settings;
    if (t.getAttribute('data-v') !== null && t.parentNode.getAttribute('data-key')) {
      var key = t.parentNode.getAttribute('data-key');
      var raw = t.getAttribute('data-v');
      s[key] = raw === 'true' ? true : raw === 'false' ? false : raw;
      onChange(key);
      render();
      return;
    }
    var act = t.getAttribute('data-act');
    if (act === 'close') { close(); return; }
    if (act === 'gps') {
      t.textContent = '찾는 중…';
      locateGps().then(setPlace).catch(function (err) {
        toast(err && err.code === 1
          ? '위치 권한이 꺼져 있어요. 설정 › 개인정보 보호 › 위치 서비스에서 Safari 웹사이트를 허용하거나 도시를 골라 주세요.'
          : '위치를 찾지 못했어요. 도시를 골라 주세요.');
        render();
      });
      return;
    }
    var city = t.getAttribute('data-city');
    if (city) {
      for (var i = 0; i < CITIES.length; i++) {
        if (CITIES[i][0] === city) setPlace({ name: city, lat: CITIES[i][1], lon: CITIES[i][2], source: 'city' });
      }
      return;
    }
    var pick = t.getAttribute('data-pick');
    if (pick) {
      var p = JSON.parse(pick);
      setPlace({ name: p.name, lat: p.lat, lon: p.lon, source: 'search' });
    }
  });

  card.addEventListener('input', function (e) {
    if (e.target.id !== 's-search') return;
    var q = e.target.value.trim();
    clearTimeout(searchTimer);
    var box = card.querySelector('#s-results');
    if (q.length < 1) { box.innerHTML = ''; return; }
    searchTimer = setTimeout(function () {
      searchPlaces(q).then(function (list) {
        box.innerHTML = list.length ? list.map(function (x) {
          return '<button type="button" data-pick="' + esc(JSON.stringify({ name: x.name, lat: x.lat, lon: x.lon })) + '">' +
            esc(x.name) + '<small>' + esc(x.detail) + '</small></button>';
        }).join('') : '<div class="s-status">검색 결과가 없어요. 영어 이름으로도 찾아보세요.</div>';
      }).catch(function () {
        box.innerHTML = '<div class="s-status">검색하지 못했어요. 인터넷 연결을 확인해 주세요.</div>';
      });
    }, 450);
  });

  sheet.addEventListener('click', function (e) {
    if (e.target === sheet) close();
  });

  function open() {
    render();
    sheet.hidden = false;
    card.scrollTop = 0;
  }

  function close() {
    sheet.hidden = true;
  }

  return { open: open, close: close, render: render, isOpen: function () { return !sheet.hidden; } };
}
