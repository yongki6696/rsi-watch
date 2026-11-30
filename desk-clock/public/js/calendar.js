// 달력: 한국 공휴일(대체공휴일 포함) · 24절기 · 오늘의 음력

import { holidaysOf, nextHoliday, dateKey } from './holidays.js';
import { solarToLunar, solarTerms } from './astro.js';

var WEEK = ['일', '월', '화', '수', '목', '금', '토'];

var termCache = {};
function termsOf(year) {
  if (!termCache[year]) {
    var map = {};
    solarTerms(year).forEach(function (t) { map[dateKey(t.y, t.m, t.d)] = t.name; });
    termCache[year] = map;
  }
  return termCache[year];
}

function nextTerm(y, m, d) {
  var today = dateKey(y, m, d);
  for (var yr = y; yr <= y + 1; yr++) {
    var map = termsOf(yr);
    var keys = Object.keys(map).sort();
    for (var i = 0; i < keys.length; i++) {
      if (keys[i] >= today) return { key: keys[i], name: map[keys[i]] };
    }
  }
  return null;
}

function shortName(names) {
  var n = names[0];
  if (names.length > 1 && n === '대체공휴일') n = names[1];
  if (n === '대체공휴일') return '대체휴일';
  if (n === '설날 연휴' || n === '추석 연휴') return n.slice(0, 2);
  if (n.indexOf('선거일') >= 0) return '선거일';
  return n;
}

export function renderCalendar(els, now, view) {
  var ty = now.getFullYear(), tm = now.getMonth() + 1, td = now.getDate();
  var y = view ? view.y : ty;
  var m = view ? view.m : tm;
  els.month.textContent = m + '월';
  els.year.textContent = String(y);

  var lunar = solarToLunar(ty, tm, td);
  var term = nextTerm(ty, tm, td);
  var sub = tm + '월 ' + td + '일 ' + WEEK[now.getDay()] + '요일';
  if (lunar) sub += ' · 음력 ' + (lunar.leap ? '윤' : '') + lunar.month + '월 ' + lunar.day + '일';
  if (term) {
    var tmm = +term.key.slice(5, 7), tdd = +term.key.slice(8, 10);
    sub += term.key === dateKey(ty, tm, td) ? ' · 오늘 ' + term.name : ' · ' + term.name + ' ' + tmm + '/' + tdd;
  }
  els.sub.textContent = sub;

  var hol = holidaysOf(y);
  var holPrev = holidaysOf(m === 1 ? y - 1 : y);
  var holNext = holidaysOf(m === 12 ? y + 1 : y);
  var terms = termsOf(y);
  var first = new Date(y, m - 1, 1);
  var offset = first.getDay();
  var dim = new Date(y, m, 0).getDate();
  var rows = Math.ceil((offset + dim) / 7);
  var html = '';
  for (var i = 0; i < rows * 7; i++) {
    var date = new Date(y, m - 1, 1 - offset + i);
    var dy = date.getFullYear(), dm = date.getMonth() + 1, dd = date.getDate();
    var key = dateKey(dy, dm, dd);
    var other = dm !== m;
    var names = (dm === m ? hol : dy * 12 + dm < y * 12 + m ? holPrev : holNext)[key];
    var wd = date.getDay();
    var cls = 'c-day';
    if (other) cls += ' other';
    if (wd === 0) cls += ' sun';
    if (wd === 6) cls += ' sat';
    if (names) cls += ' holiday';
    if (dy === ty && dm === tm && dd === td) cls += ' today';
    var label = '';
    if (!other) {
      if (names) label = '<span class="h">' + shortName(names) + '</span>';
      else if (terms[key]) label = '<span class="h term">' + terms[key] + '</span>';
    }
    html += '<div class="' + cls + '"' + (names ? ' title="' + names.join(', ') + '"' : '') + '><span class="n">' + dd + '</span>' + label + '</div>';
  }
  els.grid.innerHTML = html;
  els.grid.style.gridTemplateRows = 'repeat(' + rows + ', minmax(0, 1fr))';

  var todayNames = holidaysOf(ty)[dateKey(ty, tm, td)];
  var foot = '';
  if (todayNames) {
    foot = '<span>오늘은 <b>' + todayNames.join(' · ') + '</b></span>';
  } else {
    var nh = nextHoliday(ty, tm, td);
    if (nh) {
      var nd = new Date(nh.y, nh.m - 1, nh.d);
      foot = '<span>다음 공휴일 <b>' + nh.m + '월 ' + nh.d + '일(' + WEEK[nd.getDay()] + ') ' + nh.names[0] + '</b></span>' +
        '<span class="dday">D-' + nh.days + '</span>';
    }
  }
  els.foot.innerHTML = foot;
  return rows;
}
