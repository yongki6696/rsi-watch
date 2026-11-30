// 날씨 아이콘 (SVG, 64×64). 큰 아이콘만 은은하게 움직이고 시간별 아이콘은 정지.

var seq = 0;

var SUN = function (id, cx, cy, r) {
  var rays = '';
  for (var i = 0; i < 8; i++) {
    var a = (i * Math.PI) / 4;
    var r1 = r + 4.5, r2 = r + 9.5;
    rays += '<line x1="' + (cx + r1 * Math.cos(a)).toFixed(1) + '" y1="' + (cy + r1 * Math.sin(a)).toFixed(1) +
      '" x2="' + (cx + r2 * Math.cos(a)).toFixed(1) + '" y2="' + (cy + r2 * Math.sin(a)).toFixed(1) + '"/>';
  }
  return '<defs><radialGradient id="sg' + id + '" cx="40%" cy="38%" r="70%"><stop offset="0" stop-color="#fff3b0"/>' +
    '<stop offset="0.55" stop-color="#ffc93c"/><stop offset="1" stop-color="#ff9f1c"/></radialGradient></defs>' +
    '<g class="rays" style="transform-origin:' + cx + 'px ' + cy + 'px" stroke="#ffcf4d" stroke-width="3" stroke-linecap="round">' + rays + '</g>' +
    '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="url(#sg' + id + ')"/>';
};

var MOON = function (id, cx, cy, r) {
  return '<defs><mask id="mm' + id + '"><rect x="0" y="0" width="64" height="64" fill="#fff"/>' +
    '<circle cx="' + (cx + r * 0.62) + '" cy="' + (cy - r * 0.42) + '" r="' + r * 0.86 + '" fill="#000"/></mask>' +
    '<linearGradient id="mg' + id + '" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff6d8"/>' +
    '<stop offset="1" stop-color="#f3d27a"/></linearGradient></defs>' +
    '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="url(#mg' + id + ')" mask="url(#mm' + id + ')"/>';
};

function cloud(id, dark, x, y, s) {
  // 기준 구름(폭 약 40, 높이 24)을 (x,y) 위치에 s배로
  var top = dark ? '#b5c0d0' : '#ffffff';
  var bot = dark ? '#7e8ca1' : '#d7e1ee';
  return '<defs><linearGradient id="cg' + id + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + top +
    '"/><stop offset="1" stop-color="' + bot + '"/></linearGradient></defs>' +
    '<g class="drift"><path transform="translate(' + x + ' ' + y + ') scale(' + s + ')" fill="url(#cg' + id + ')" ' +
    'd="M10 24h21a8.5 8.5 0 0 0 1.6-16.85A11.5 11.5 0 0 0 11.2 5.6 9.3 9.3 0 0 0 10 24z"/></g>';
}

function drops(color, n) {
  var out = '<g stroke="' + color + '" stroke-width="2.6" stroke-linecap="round">';
  var xs = n === 2 ? [26, 38] : [22, 32, 42];
  for (var i = 0; i < xs.length; i++) {
    out += '<line class="drop" x1="' + xs[i] + '" y1="47" x2="' + (xs[i] - 2.5) + '" y2="54"/>';
  }
  return out + '</g>';
}

function flakes() {
  var out = '<g fill="#ffffff">';
  var xs = [23, 32, 41];
  for (var i = 0; i < xs.length; i++) out += '<circle class="flake" cx="' + xs[i] + '" cy="' + (50 + (i % 2) * 3) + '" r="2.4"/>';
  return out + '</g>';
}

// kind: clear, partly, cloudy, overcast, fog, drizzle, rain, heavy, showers, snow, sleet, thunder
export function iconSvg(kind, isDay, animated) {
  var id = ++seq;
  var body = '';
  var sky = isDay ? SUN(id, 32, 32, 12) : MOON(id, 32, 31, 14);
  var smallSky = isDay ? SUN(id, 22, 22, 8.5) : MOON(id, 22, 21, 10);
  switch (kind) {
    case 'clear':
      body = sky;
      break;
    case 'partly':
      body = smallSky + cloud(id, false, 18, 26, 1.05);
      break;
    case 'cloudy':
      body = cloud(id + 'b', false, 6, 16, 0.85) + cloud(id, false, 16, 24, 1.1);
      break;
    case 'overcast':
      body = cloud(id + 'b', true, 6, 15, 0.9) + cloud(id, false, 15, 23, 1.15);
      break;
    case 'fog':
      body = cloud(id, false, 13, 12, 1.0) +
        '<g stroke="#dfe7f2" stroke-width="3" stroke-linecap="round"><line class="fogline" x1="12" y1="44" x2="52" y2="44"/>' +
        '<line class="fogline" x1="16" y1="51" x2="48" y2="51"/></g>';
      break;
    case 'drizzle':
      body = cloud(id, false, 12, 14, 1.0) + drops('#8fd0ff', 2);
      break;
    case 'rain':
      body = cloud(id, true, 12, 13, 1.0) + drops('#7cc4ff', 3);
      break;
    case 'heavy':
      body = cloud(id + 'b', true, 4, 8, 0.8) + cloud(id, true, 13, 13, 1.0) + drops('#5fb2ff', 3);
      break;
    case 'showers':
      body = smallSky + cloud(id, false, 18, 18, 1.0) + drops('#7cc4ff', 2);
      break;
    case 'snow':
      body = cloud(id, false, 12, 13, 1.0) + flakes();
      break;
    case 'sleet':
      body = cloud(id, true, 12, 13, 1.0) + '<g stroke="#7cc4ff" stroke-width="2.6" stroke-linecap="round">' +
        '<line class="drop" x1="24" y1="47" x2="21.5" y2="54"/></g>' +
        '<g fill="#fff"><circle class="flake" cx="33" cy="51" r="2.4"/><circle class="flake" cx="42" cy="49" r="2.4"/></g>';
      break;
    case 'thunder':
      body = cloud(id, true, 12, 12, 1.0) +
        '<path class="bolt" d="M34 38 26 50h6l-3 10 10-13h-6l4-9z" fill="#ffd34d"/>';
      break;
    default:
      body = cloud(id, false, 12, 18, 1.0);
  }
  return '<svg class="wi' + (animated ? '' : ' static') + '" viewBox="0 0 64 64" aria-hidden="true">' + body + '</svg>';
}
