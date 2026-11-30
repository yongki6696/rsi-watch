// 날씨: Open-Meteo (무료, API 키 불필요, CC BY 4.0)
//  · 예보 API: 현재 날씨 · 시간별 · 일별(최고/최저, 강수확률, 자외선)
//  · 대기질 API: 미세먼지(PM10) · 초미세먼지(PM2.5) — 한국 환경부 등급으로 표시
//  · 마지막으로 받은 값은 기기에 저장해 두었다가 다시 켤 때 바로 보여 줌

import { iconSvg } from './icons.js';

var FORECAST = 'https://api.open-meteo.com/v1/forecast';
var AIR = 'https://air-quality-api.open-meteo.com/v1/air-quality';
var STORE_KEY = 'deskclock.weather.v1';

// WMO 날씨 코드 → [설명, 아이콘 종류, 강수 종류]
var CODES = {
  0: ['맑음', 'clear', null],
  1: ['대체로 맑음', 'clear', null],
  2: ['구름 조금', 'partly', null],
  3: ['흐림', 'overcast', null],
  45: ['안개', 'fog', null],
  48: ['짙은 안개', 'fog', null],
  51: ['약한 이슬비', 'drizzle', 'rain'],
  53: ['이슬비', 'drizzle', 'rain'],
  55: ['강한 이슬비', 'drizzle', 'rain'],
  56: ['어는 이슬비', 'sleet', 'rain'],
  57: ['어는 이슬비', 'sleet', 'rain'],
  61: ['약한 비', 'rain', 'rain'],
  63: ['비', 'rain', 'rain'],
  65: ['강한 비', 'heavy', 'rain'],
  66: ['어는 비', 'sleet', 'rain'],
  67: ['강한 어는 비', 'sleet', 'rain'],
  71: ['약한 눈', 'snow', 'snow'],
  73: ['눈', 'snow', 'snow'],
  75: ['많은 눈', 'snow', 'snow'],
  77: ['싸락눈', 'snow', 'snow'],
  80: ['소나기', 'showers', 'rain'],
  81: ['소나기', 'showers', 'rain'],
  82: ['강한 소나기', 'heavy', 'rain'],
  85: ['소낙눈', 'snow', 'snow'],
  86: ['강한 소낙눈', 'snow', 'snow'],
  95: ['뇌우', 'thunder', 'rain'],
  96: ['우박 동반 뇌우', 'thunder', 'rain'],
  99: ['우박 동반 뇌우', 'thunder', 'rain']
};

export function describe(code) {
  var c = CODES[code];
  return c ? { text: c[0], kind: c[1], precip: c[2] } : { text: '—', kind: 'cloudy', precip: null };
}

function withTimeout(promise, ms) {
  return new Promise(function (resolve, reject) {
    var t = setTimeout(function () { reject(new Error('timeout')); }, ms);
    promise.then(function (v) { clearTimeout(t); resolve(v); }, function (e) { clearTimeout(t); reject(e); });
  });
}

function getJson(url) {
  return withTimeout(fetch(url, { cache: 'no-store' }), 15000).then(function (res) {
    if (!res.ok) {
      var err = new Error('HTTP ' + res.status);
      err.status = res.status;
      throw err;
    }
    return res.json();
  });
}

function round2(x) {
  return Math.round(x * 100) / 100;
}

function forecastUrl(lat, lon, full) {
  var q = '?latitude=' + round2(lat) + '&longitude=' + round2(lon) + '&timezone=auto&wind_speed_unit=ms';
  if (full) {
    q += '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m' +
      '&hourly=temperature_2m,precipitation_probability,weather_code,is_day' +
      '&daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,precipitation_probability_max,uv_index_max' +
      '&past_days=1&forecast_days=3';
  } else {
    q += '&current=temperature_2m,is_day,weather_code&hourly=temperature_2m,weather_code&daily=weather_code,temperature_2m_max,temperature_2m_min&forecast_days=2';
  }
  return FORECAST + q;
}

function pick(arr, i) {
  return arr && i >= 0 && i < arr.length ? arr[i] : null;
}

// Open-Meteo 응답 → 화면에서 쓰기 쉬운 형태
export function normalizeForecast(d) {
  var cur = d.current || {};
  var now = cur.time || '';
  var today = now.slice(0, 10);
  var daily = d.daily || {};
  var dt = daily.time || [];
  var di = dt.indexOf(today);
  if (di < 0) di = 0;
  function day(i) {
    if (i < 0 || i >= dt.length) return null;
    return {
      date: dt[i],
      code: pick(daily.weather_code, i),
      max: pick(daily.temperature_2m_max, i),
      min: pick(daily.temperature_2m_min, i),
      sunrise: pick(daily.sunrise, i),
      sunset: pick(daily.sunset, i),
      pop: pick(daily.precipitation_probability_max, i),
      uv: pick(daily.uv_index_max, i)
    };
  }
  var hourly = d.hourly || {};
  var ht = hourly.time || [];
  var hi = ht.indexOf(now.slice(0, 13) + ':00');
  if (hi < 0) {
    for (var k = 0; k < ht.length; k++) if (ht[k] <= now) hi = k;
  }
  var hours = [];
  for (var j = Math.max(hi, 0); j < Math.min(ht.length, hi + 25); j++) {
    hours.push({
      time: ht[j],
      temp: pick(hourly.temperature_2m, j),
      pop: pick(hourly.precipitation_probability, j),
      code: pick(hourly.weather_code, j),
      isDay: pick(hourly.is_day, j)
    });
  }
  return {
    fetchedAt: Date.now(),
    timezone: d.timezone,
    current: {
      time: now,
      temp: cur.temperature_2m,
      feels: cur.apparent_temperature,
      humidity: cur.relative_humidity_2m,
      isDay: cur.is_day,
      code: cur.weather_code,
      cloud: cur.cloud_cover,
      wind: cur.wind_speed_10m,
      windDir: cur.wind_direction_10m,
      precip: cur.precipitation
    },
    yesterday: day(di - 1),
    today: day(di),
    tomorrow: day(di + 1),
    hours: hours,
    yesterdayTemp: hi >= 24 ? pick(hourly.temperature_2m, hi - 24) : null
  };
}

export function fetchForecast(lat, lon) {
  return getJson(forecastUrl(lat, lon, true)).catch(function (e) {
    if (e.status === 400) return getJson(forecastUrl(lat, lon, false));
    throw e;
  }).then(normalizeForecast);
}

export function fetchAir(lat, lon) {
  var url = AIR + '?latitude=' + round2(lat) + '&longitude=' + round2(lon) + '&current=pm10,pm2_5&timezone=auto';
  return getJson(url).then(function (d) {
    var c = d.current || {};
    return { fetchedAt: Date.now(), pm10: c.pm10, pm25: c.pm2_5 };
  });
}

export function loadCache(lat, lon) {
  try {
    var c = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
    if (c && Math.abs(c.lat - lat) < 0.05 && Math.abs(c.lon - lon) < 0.05) return c;
  } catch (e) { /* 저장소 없음 */ }
  return null;
}

export function saveCache(lat, lon, forecast, air) {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({ lat: lat, lon: lon, forecast: forecast, air: air }));
  } catch (e) { /* 저장소 없음 */ }
}

// ───────── 등급 · 표시 도우미 ─────────

var GRADE_COLORS = ['#4aa3ff', '#3ccf7a', '#ffb23e', '#ff5c5c'];
var GRADE_NAMES = ['좋음', '보통', '나쁨', '매우나쁨'];

export function pmGrade(type, v) {
  if (v === null || v === undefined || isNaN(v)) return null;
  var cut = type === 'pm10' ? [30, 80, 150] : [15, 35, 75];
  var g = v <= cut[0] ? 0 : v <= cut[1] ? 1 : v <= cut[2] ? 2 : 3;
  return { level: g, name: GRADE_NAMES[g], color: GRADE_COLORS[g] };
}

function windName(deg) {
  if (deg === null || deg === undefined) return '';
  var names = ['북', '북동', '동', '남동', '남', '남서', '서', '북서'];
  return names[Math.round(deg / 45) % 8] + '풍';
}

function uvName(uv) {
  return uv < 3 ? '낮음' : uv < 6 ? '보통' : uv < 8 ? '높음' : uv < 11 ? '매우 높음' : '위험';
}

// 음수는 하이픈 대신 마이너스 기호(−)로
function r(x) {
  if (x === null || x === undefined || isNaN(x)) return '--';
  var v = Math.round(x);
  return v < 0 ? '\u2212' + -v : String(v);
}

function hourLabel(t) {
  var h = +t.slice(11, 13);
  return h + '시';
}

function hourName(h) {
  if (h === 0) return '자정';
  if (h === 12) return '정오';
  return (h < 12 ? '오전 ' : '오후 ') + (h % 12) + '시';
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
  });
}

// 가장 쓸모 있는 한 줄 요약
function noteFor(f, air, now) {
  var cur = f.current;
  var d = describe(cur.code);
  if (d.precip && (cur.precip > 0 || cur.code >= 51)) {
    return d.precip === 'snow' ? '<b>지금 눈이 내려요</b> · 미끄럼 조심하세요' : '<b>지금 비가 와요</b> · 우산 챙기세요';
  }
  for (var i = 1; i < Math.min(f.hours.length, 13); i++) {
    var h = f.hours[i];
    if (h.pop !== null && h.pop >= 60) {
      var hd = describe(h.code);
      var what = hd.precip === 'snow' ? '눈' : '비';
      return '<b>' + hourName(+h.time.slice(11, 13)) + '쯤 ' + what + ' 소식</b> (' + h.pop + '%) · 우산 챙기세요';
    }
  }
  var g25 = air ? pmGrade('pm25', air.pm25) : null;
  var g10 = air ? pmGrade('pm10', air.pm10) : null;
  var worst = Math.max(g25 ? g25.level : 0, g10 ? g10.level : 0);
  if (worst >= 2) return '<b>미세먼지 ' + GRADE_NAMES[worst] + '</b> · 마스크를 챙기세요';
  if (now.getHours() >= 18 && f.tomorrow && f.tomorrow.max !== null) {
    var td = describe(f.tomorrow.code);
    return '내일 <b>' + td.text + '</b> · 최고 ' + r(f.tomorrow.max) + '° / 최저 ' + r(f.tomorrow.min) + '°' +
      (f.tomorrow.pop >= 50 ? ' · 강수 ' + f.tomorrow.pop + '%' : '');
  }
  if (f.today && f.today.max !== null && f.today.max - f.today.min >= 10) {
    return '<b>일교차가 커요</b> (' + Math.round(f.today.max - f.today.min) + '°) · 겉옷 챙기세요';
  }
  if (f.today && f.today.uv >= 6 && now.getHours() < 16) return '<b>자외선 ' + uvName(f.today.uv) + '</b> · 선크림 챙기세요';
  if (f.yesterdayTemp !== null && cur.temp !== null && cur.temp !== undefined) {
    var diff = Math.round(cur.temp - f.yesterdayTemp);
    if (diff >= 1) return '어제 이맘때보다 <b>' + diff + '° 높아요</b>';
    if (diff <= -1) return '어제 이맘때보다 <b>' + -diff + '° 낮아요</b>';
    return '어제 이맘때와 <b>비슷해요</b>';
  }
  return '';
}

function sunArc(sun, now) {
  if (!sun || !sun.sunrise || !sun.sunset) return '';
  var rise = sun.sunrise.getTime(), set = sun.sunset.getTime(), t = now.getTime();
  var f = (t - rise) / (set - rise);
  var x0 = 96, x1 = 264, y0 = 34, peak = 3;
  var cx = (x0 + x1) / 2, cy = 2 * peak - y0;
  function at(u) {
    return [
      (1 - u) * (1 - u) * x0 + 2 * (1 - u) * u * cx + u * u * x1,
      (1 - u) * (1 - u) * y0 + 2 * (1 - u) * u * cy + u * u * y0
    ];
  }
  function fmt(d) {
    return d.getHours() + ':' + (d.getMinutes() < 10 ? '0' : '') + d.getMinutes();
  }
  function dur(ms) {
    var m = Math.max(0, Math.round(ms / 60000));
    var h = Math.floor(m / 60);
    return (h ? h + '시간 ' : '') + (m % 60) + '분';
  }
  var s = '<svg viewBox="0 0 360 40" aria-label="해의 위치">';
  s += '<line x1="86" y1="34" x2="274" y2="34" stroke="rgba(255,255,255,0.25)" stroke-width="1.2"/>';
  s += '<path d="M' + x0 + ' ' + y0 + ' Q' + cx + ' ' + cy + ' ' + x1 + ' ' + y0 +
    '" fill="none" stroke="rgba(255,255,255,0.4)" stroke-width="1.6" stroke-dasharray="3 4"/>';
  var label;
  if (f >= 0 && f <= 1) {
    // 지나온 길(진하게)
    var pts = '';
    for (var i = 0; i <= 24; i++) {
      var p = at((f * i) / 24);
      pts += (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1);
    }
    s += '<path d="' + pts + '" fill="none" stroke="#ffc861" stroke-width="2.4" stroke-linecap="round"/>';
    var sp = at(f);
    s += '<circle cx="' + sp[0].toFixed(1) + '" cy="' + sp[1].toFixed(1) + '" r="11" fill="rgba(255,200,90,0.25)"/>';
    s += '<circle cx="' + sp[0].toFixed(1) + '" cy="' + sp[1].toFixed(1) + '" r="5.5" fill="#ffd36b"/>';
    label = '일몰까지 ' + dur(set - t);
  } else {
    var nextRise = sun.nextSunrise ? sun.nextSunrise.getTime() : rise;
    if (t < rise) nextRise = rise;
    s += '<circle cx="180" cy="36" r="4" fill="#cfd8ea" opacity="0.8"/>';
    label = '일출까지 ' + dur(nextRise - t);
  }
  s += '<text x="0" y="38" font-size="12.5">일출 <tspan font-weight="700" fill="#fff">' + fmt(sun.sunrise) + '</tspan></text>';
  s += '<text x="360" y="38" font-size="12.5" text-anchor="end">일몰 <tspan font-weight="700" fill="#fff">' + fmt(sun.sunset) + '</tspan></text>';
  s += '<text x="180" y="' + (f >= 0 && f <= 1 ? 29 : 26) + '" font-size="11" text-anchor="middle" fill="rgba(255,255,255,0.72)">' + label + '</text>';
  return s + '</svg>';
}

// 날씨 카드 그리기
export function renderWeather(els, f, air, opts) {
  var now = opts.now;
  els.place.textContent = opts.place || '현재 위치';
  if (!f) {
    els.cond.textContent = opts.error ? '날씨를 불러오지 못했어요' : '날씨를 불러오는 중';
    els.updated.textContent = opts.error ? '다시 시도 중…' : '';
    els.sun.innerHTML = sunArc(opts.sun, now);
    return;
  }
  var cur = f.current;
  var d = describe(cur.code);
  var isDay = cur.isDay === 1 || cur.isDay === true;
  var iconKey = d.kind + (isDay ? 'd' : 'n');
  if (els.icon.getAttribute('data-k') !== iconKey) {
    els.icon.innerHTML = iconSvg(d.kind, isDay, true);
    els.icon.setAttribute('data-k', iconKey);
  }
  var tv = r(cur.temp);
  els.now.innerHTML = tv.charAt(0) === '\u2212' ? '<span class="neg">\u2212</span>' + tv.slice(1) : tv;
  els.cond.textContent = d.text;
  els.hi.textContent = f.today ? r(f.today.max) : '--';
  els.lo.textContent = f.today ? r(f.today.min) : '--';
  els.feels.textContent = cur.feels !== undefined && cur.feels !== null ? '체감 ' + r(cur.feels) + '°' : '';

  var age = Date.now() - f.fetchedAt;
  var t = new Date(f.fetchedAt);
  var stale = age > 90 * 60000;
  els.updated.textContent = (stale ? '⚠ ' : '') + t.getHours() + ':' + (t.getMinutes() < 10 ? '0' : '') + t.getMinutes() +
    ' 기준 · Open-Meteo';
  els.updated.className = 'w-updated' + (stale ? ' stale' : '');

  // 정보 칩
  var chips = [];
  var pop = 0;
  for (var i = 0; i < Math.min(f.hours.length, 7); i++) if (f.hours[i].pop > pop) pop = f.hours[i].pop;
  if (f.hours.length && f.hours[0].pop !== null && f.hours[0].pop !== undefined) chips.push('강수 <b>' + pop + '%</b>');
  if (air) {
    var g10 = pmGrade('pm10', air.pm10);
    var g25 = pmGrade('pm25', air.pm25);
    if (g10) chips.push('<i style="background:' + g10.color + '"></i>미세 <b>' + g10.name + '</b>');
    if (g25) chips.push('<i style="background:' + g25.color + '"></i>초미세 <b>' + g25.name + '</b>');
  }
  if (cur.humidity !== undefined && cur.humidity !== null) chips.push('습도 <b>' + r(cur.humidity) + '%</b>');
  if (cur.wind !== undefined && cur.wind !== null) {
    chips.push(windName(cur.windDir) + ' <b>' + (Math.round(cur.wind * 10) / 10) + '㎧</b>');
  }
  if (f.today && f.today.uv !== null && f.today.uv !== undefined && isDay) chips.push('자외선 <b>' + uvName(f.today.uv) + '</b>');
  els.chips.innerHTML = chips.map(function (c) { return '<span class="chip">' + c + '</span>'; }).join('');

  // 시간별
  var slots = opts.slots || 6;
  var hs = '';
  for (var j = 0; j < Math.min(slots, f.hours.length); j++) {
    var h = f.hours[j];
    var hd = describe(h.code);
    var day = h.isDay === null || h.isDay === undefined ? isDay : h.isDay === 1;
    hs += '<div class="h-slot' + (j === 0 ? ' now' : '') + '"><div class="h-time">' + (j === 0 ? '지금' : hourLabel(h.time)) +
      '</div><div class="h-icon">' + iconSvg(hd.kind, day, false) + '</div><div class="h-temp">' +
      r(j === 0 ? cur.temp : h.temp) + '°</div><div class="h-pop">' + (h.pop >= 20 ? '☂ ' + h.pop + '%' : '') + '</div></div>';
  }
  els.hourly.innerHTML = hs;
  els.sun.innerHTML = sunArc(opts.sun, now);
  els.note.innerHTML = noteFor(f, air, now) || esc(d.text);
}
