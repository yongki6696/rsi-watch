/* RSIngTime · 청산 레이더 (비공개 화면)
   - 코인: 바이낸스·바이빗·OKX 공개 청산 스트림에 휴대폰이 직접 연결해서 모아요.
     합계는 이 기기에서 라이징타임이 켜져 있던 동안 모은 것만 들어가요 (수집 시간을 함께 보여줘요).
   - 주식 선물: 하이퍼리퀴드 trade.xyz 의 주식·지수 무기한선물 미결제약정과 펀딩비.
   liq-gate.js 가 잠금 해제된 기기에서만 이 파일을 불러와요. */
(function () {
  'use strict';
  if (window.RSTLiq) return;

  // ═══ 설정 ═══
  var BKT = 5 * 60 * 1000;                  // 5분 단위로 모음
  var KEEP = 24 * 3600 * 1000 + BKT;        // 24시간 + 여유
  var XS = ['BN', 'BY', 'OK'];
  var XNAME = { BN: '바이낸스', BY: '바이빗', OK: 'OKX' };
  var XTAG = { BN: '바이낸스', BY: '바이빗', OK: 'OKX' };
  var K = { b: 'rst_liq_b', cov: 'rst_liq_cov', feed: 'rst_liq_feed', cfg: 'rst_liq_cfg', okm: 'rst_liq_okxmeta', bys: 'rst_liq_bybitsyms' };
  var WINS = {
    h1:  { n: 12, agg: 1, label: '1시간',  barLabel: '5분' },
    h4:  { n: 48, agg: 1, label: '4시간',  barLabel: '5분' },
    h24: { n: 48, agg: 6, label: '24시간', barLabel: '30분' }
  };
  var MINS = [0, 10000, 100000, 1000000];
  var THRS = [250000, 500000, 1000000, 2000000, 5000000, 10000000];
  var DEF = { win: 'h1', min: 10000, alert: true, thr: 1000000, sound: false, notif: false, bg: true, tab: 'coin', cat: 'all' };

  // 바이빗 심볼 목록을 못 받았을 때 쓰는 기본 목록 (없는 심볼은 구독이 실패해도 괜찮아요)
  var BY_FALLBACK = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'BNBUSDT', 'ADAUSDT', 'SUIUSDT', 'LINKUSDT', 'AVAXUSDT',
    'LTCUSDT', 'DOTUSDT', 'TRXUSDT', 'BCHUSDT', 'TONUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT', 'AAVEUSDT', 'UNIUSDT', 'ETCUSDT',
    'FILUSDT', 'ATOMUSDT', 'INJUSDT', 'SEIUSDT', 'TIAUSDT', 'WLDUSDT', 'ENAUSDT', 'ONDOUSDT', 'HYPEUSDT', 'TAOUSDT', 'FETUSDT',
    'RENDERUSDT', 'JUPUSDT', 'WIFUSDT', '1000PEPEUSDT', 'SHIB1000USDT', '1000BONKUSDT', 'TRUMPUSDT', 'FARTCOINUSDT', 'VIRTUALUSDT',
    'PENGUUSDT', 'XLMUSDT', 'HBARUSDT', 'ICPUSDT', 'CRVUSDT', 'LDOUSDT', 'ORDIUSDT', 'STXUSDT', 'EIGENUSDT', 'STRKUSDT', 'ZECUSDT',
    'ASTERUSDT', 'WLFIUSDT', 'BTCPERP', 'ETHPERP', 'SOLPERP'];

  // ═══ 유틸 ═══
  function now() { return Date.now(); }
  function $(sel) { return root ? root.querySelector(sel) : null; }
  function lsGet(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function trimNum(n, d) { var s = n.toFixed(d); return s.indexOf('.') >= 0 ? s.replace(/\.?0+$/, '') : s; }
  function usd(v) {
    v = +v || 0;
    var a = Math.abs(v), s = v < 0 ? '-' : '';
    if (a >= 1e9) return s + '$' + trimNum(a / 1e9, a >= 1e10 ? 1 : 2) + 'B';
    if (a >= 1e6) return s + '$' + trimNum(a / 1e6, a >= 1e8 ? 0 : a >= 1e7 ? 1 : 2) + 'M';
    if (a >= 1e3) return s + '$' + trimNum(a / 1e3, a >= 1e5 ? 0 : 1) + 'K';
    return s + '$' + Math.round(a);
  }
  function px(p) {
    p = +p;
    if (!(p > 0)) return '—';
    if (p >= 1000) return p.toLocaleString('en-US', { maximumFractionDigits: 1 });
    if (p >= 1) return p.toLocaleString('en-US', { maximumFractionDigits: 3 });
    return String(+p.toPrecision(4));
  }
  function pct(v, d) { return (v > 0 ? '+' : '') + v.toFixed(d == null ? 1 : d) + '%'; }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function hms(t) { var d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds()); }
  function hm(t) { var d = new Date(t); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); }
  function dur(ms) {
    var m = Math.round(ms / 60000);
    if (m < 1) return Math.max(0, Math.round(ms / 1000)) + '초';
    if (m < 60) return m + '분';
    var h = Math.floor(m / 60), r = m % 60;
    return h + '시간' + (r ? ' ' + r + '분' : '');
  }
  function ago(t) {
    if (!t) return '';
    var s = Math.max(0, Math.round((now() - t) / 1000));
    if (s < 60) return s + '초 전';
    if (s < 3600) return Math.round(s / 60) + '분 전';
    return Math.round(s / 3600) + '시간 전';
  }
  // 거래소마다 다른 심볼을 코인 이름으로 맞춤: BTCUSDT, BTC-USDT-SWAP, 1000PEPEUSDT, SHIB1000USDT, BTCUSDT_261226, BTCPERP
  function coin(sym) {
    var s = String(sym || '').toUpperCase();
    if (s.indexOf('-') > 0) s = s.split('-')[0];
    s = s.split('_')[0];
    s = s.replace(/(USDT|USDC|FDUSD|BUSD|USD|PERP)$/, '');
    s = s.replace(/^(1000000|100000|10000|1000|1M)(?=[A-Z])/, '');
    s = s.replace(/1000$/, '');
    return s || String(sym || '?');
  }
  function fetchJSON(url, ms, opt) {
    var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var to = setTimeout(function () { if (ctl) ctl.abort(); }, ms || 10000);
    var o = Object.assign({ cache: 'no-store' }, opt || {});
    if (ctl) o.signal = ctl.signal;
    return fetch(url, o).then(function (r) {
      clearTimeout(to);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }, function (e) { clearTimeout(to); throw e; });
  }

  // ═══ 상태 ═══
  var root = null;
  var cfg = Object.assign({}, DEF, lsGet(K.cfg, {}));
  if (!WINS[cfg.win]) cfg.win = 'h1';
  var st = {
    loaded: false, running: false, open: false,
    buckets: new Map(),            // 버킷 시작시각 → { c: {코인: [롱$, 숏$, 롱건수, 숏건수]}, x: {거래소: [롱$, 숏$]} }
    cov: { BN: [], BY: [], OK: [] }, // 수집한 시간 구간 [[시작, 끝], ...]
    feed: [],                      // 최근 청산 (새것이 앞)
    dirty: false, lastSave: 0, hi: -1, showTable: false
  };
  function saveCfg() { lsSet(K.cfg, cfg); }

  function loadState() {
    if (st.loaded) return;
    st.loaded = true;
    var lim = now() - KEEP;
    var raw = lsGet(K.b, []);
    if (Array.isArray(raw)) raw.forEach(function (r) {
      if (r && r[0] >= lim) st.buckets.set(r[0], { c: r[1] || {}, x: r[2] || {} });
    });
    var cov = lsGet(K.cov, {}) || {};
    XS.forEach(function (x) {
      st.cov[x] = Array.isArray(cov[x]) ? cov[x].filter(function (iv) { return iv && iv[1] >= lim; }) : [];
    });
    var f = lsGet(K.feed, []);
    st.feed = Array.isArray(f) ? f.map(function (a) {
      return a && a.length >= 6 ? { t: a[0], x: a[1], c: a[2], s: a[3], u: a[4], p: a[5], r: a[0] } : null;
    }).filter(Boolean) : [];
  }
  // 저장 공간 아끼기: 브라우저 저장소(사이트당 약 5MB)를 라이징타임 본 기능(관심 종목·RSI 알림 기록)과 같이 써요.
  // 본 기능의 저장이 실패하지 않도록, 끝난 5분 칸은 금액 큰 코인 COIN_CAP개만 따로 두고 나머지는 REST('_')에 합쳐요.
  // 합계·차트는 그대로이고, 코인별 순위만 칸마다 상위 코인 기준이에요.
  var COIN_CAP = 25, REST = '_', STORE_MAX = 300000;   // 청산 칸 데이터는 최대 약 30만 글자
  function capCoins(c, max) {
    var ks = Object.keys(c).filter(function (k) { return k !== REST; });
    if (ks.length <= max) return c;
    ks.sort(function (p, q) { return (c[q][0] + c[q][1]) - (c[p][0] + c[p][1]); });
    var out = {}, r = c[REST] ? c[REST].slice() : [0, 0, 0, 0];
    ks.forEach(function (k, i) {
      var v = c[k];
      if (i < max) out[k] = v;
      else { r[0] += v[0]; r[1] += v[1]; r[2] += v[2]; r[3] += v[3]; }
    });
    out[REST] = r;
    return out;
  }
  function prune() {
    var lim = now() - KEEP, cur = Math.floor(now() / BKT) * BKT;
    st.buckets.forEach(function (b, t) {
      if (t < lim) st.buckets.delete(t);
      else if (t < cur) b.c = capCoins(b.c, COIN_CAP);   // 끝난 칸은 메모리에서도 줄여 둠
    });
    XS.forEach(function (x) {
      st.cov[x] = st.cov[x].filter(function (iv) { return iv[1] >= lim; });
      if (st.cov[x].length && st.cov[x][0][0] < lim) st.cov[x][0][0] = lim;
      if (st.cov[x].length > 400) st.cov[x] = st.cov[x].slice(-400);
    });
  }
  function packBuckets(maxCoins) {
    var arr = [];
    st.buckets.forEach(function (b, t) {
      var src = capCoins(b.c, maxCoins), c = {};
      Object.keys(src).forEach(function (k) { var v = src[k]; c[k] = [Math.round(v[0]), Math.round(v[1]), v[2], v[3]]; });
      var x = {};
      Object.keys(b.x).forEach(function (k) { x[k] = [Math.round(b.x[k][0]), Math.round(b.x[k][1])]; });
      arr.push([t, c, x]);
    });
    return arr;
  }
  function saveState(force) {
    if (!st.loaded || (!st.dirty && !force)) return;
    prune();
    var caps = [COIN_CAP, 10, 4, 1], json = '[]';
    for (var i = 0; i < caps.length; i++) {
      json = JSON.stringify(packBuckets(caps[i]));
      if (json.length <= STORE_MAX) break;
    }
    try { localStorage.setItem(K.b, json); }
    catch (e) { try { localStorage.removeItem(K.b); } catch (e2) {} }   // 그래도 꽉 차 있으면 청산 기록을 비워 본 기능 자리를 남김
    lsSet(K.cov, st.cov);
    lsSet(K.feed, st.feed.slice(0, 150).map(function (e) { return [e.t, e.x, e.c, e.s, Math.round(e.u), e.p]; }));
    st.dirty = false; st.lastSave = now();
  }

  // ═══ 청산 1건 반영 ═══
  function add(e) {
    if (!(e.u > 0) || !isFinite(e.u)) return;
    var r = now();
    e.r = r;
    var bt = Math.floor(r / BKT) * BKT;
    var b = st.buckets.get(bt);
    if (!b) { b = { c: {}, x: {} }; st.buckets.set(bt, b); }
    var i = e.s === 'L' ? 0 : 1;
    var cc = b.c[e.c] || (b.c[e.c] = [0, 0, 0, 0]);
    cc[i] += e.u; cc[i + 2] += 1;
    var xx = b.x[e.x] || (b.x[e.x] = [0, 0]);
    xx[i] += e.u;
    st.feed.unshift(e);
    if (st.feed.length > 300) st.feed.length = 300;
    var c = conns[e.x]; if (c) { c.lastEv = r; c.n++; }
    st.dirty = true;
    alertCheck(e);
    changed(true);
  }

  // ═══ 웹소켓 연결 (끊기면 자동 재연결) ═══
  function Conn(x, h) {
    this.x = x; this.h = h; this.urls = h.urls; this.ui = 0;
    this.state = 'idle'; this.ws = null; this.last = 0; this.lastEv = 0; this.lastPing = 0;
    this.n = 0; this.retry = 0; this.timer = null; this.stopped = true; this.covOn = false; this.opened = false;
  }
  Conn.prototype.start = function () { this.stopped = false; if (!this.ws && this.state !== 'wait') this.connect(); };
  Conn.prototype.stop = function () {
    this.stopped = true; clearTimeout(this.timer);
    var ws = this.ws; this.ws = null;
    if (ws) { try { ws.close(); } catch (e) {} }
    this.state = 'idle'; this.covOn = false;
  };
  Conn.prototype.connect = function () {
    var self = this;
    clearTimeout(this.timer);
    if (this.stopped) return;
    var url = this.urls[this.ui % this.urls.length], ws;
    try { ws = new WebSocket(url); } catch (e) { this.state = 'closed'; this.later(); return; }
    this.ws = ws; this.state = 'connecting'; this.opened = false;
    changed();
    ws.onopen = function () {
      if (self.ws !== ws) return;
      self.state = 'open'; self.opened = true; self.retry = 0; self.last = now(); self.lastPing = now();
      // 수집 시간은 연결된 순간부터 셈 (화면이 켜져 있을 때만)
      if (!document.hidden && st.loaded) {
        var arr = st.cov[self.x], lastIv = arr[arr.length - 1], t = now();
        if (!(lastIv && t - lastIv[1] <= 15000)) arr.push([t, t]);
        self.covOn = true; st.dirty = true;
      }
      try { if (self.h.open) self.h.open(ws, self); } catch (e) {}
      changed();
    };
    ws.onmessage = function (m) {
      if (self.ws !== ws) return;
      self.last = now();
      try { self.h.msg(m.data, ws, self); } catch (e) {}
    };
    ws.onerror = function () {};
    ws.onclose = function () {
      if (self.ws !== ws) return;
      self.ws = null; self.covOn = false;
      if (!self.opened) self.ui++;               // 한 번도 못 열렸으면 다음 주소로
      self.state = self.stopped ? 'idle' : 'wait';
      changed();
      if (!self.stopped) self.later();
    };
  };
  Conn.prototype.later = function () {
    var self = this;
    var d = [1, 2, 4, 8, 15, 30][Math.min(this.retry++, 5)] * 1000;
    this.state = 'wait'; this.nextAt = now() + d;
    clearTimeout(this.timer);
    this.timer = setTimeout(function () { self.connect(); }, d);
  };
  Conn.prototype.kick = function () {
    var ws = this.ws; this.ws = null; this.covOn = false;
    if (ws) { try { ws.close(); } catch (e) {} }
    this.retry = 0;
    this.connect();
  };
  Conn.prototype.send = function (o) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(typeof o === 'string' ? o : JSON.stringify(o));
  };

  // 바이낸스: !forceOrder@arr (코인마다 1초에 가장 큰 청산 1건)
  var H_BN = {
    urls: ['wss://fstream.binance.com/market/ws/!forceOrder@arr', 'wss://fstream.binance.com/ws/!forceOrder@arr'],
    stale: 10 * 60 * 1000,
    msg: function (data) {
      var m = JSON.parse(data);
      if (m && m.data) m = m.data;
      (Array.isArray(m) ? m : [m]).forEach(function (e) {
        if (!e || e.e !== 'forceOrder' || !e.o) return;
        var o = e.o, q = +o.z || +o.q || 0, p = +o.ap || +o.p || 0;
        if (!(q > 0 && p > 0)) return;
        // S=SELL: 롱 포지션이 강제로 팔림 → 롱 청산
        add({ t: +o.T || +e.E || now(), x: 'BN', c: coin(o.s), s: o.S === 'SELL' ? 'L' : 'S', u: q * p, p: p });
      });
    }
  };

  // 바이빗: allLiquidation.{심볼} (모든 청산을 0.5초마다)
  var H_BY = {
    urls: ['wss://stream.bybit.com/v5/public/linear'],
    pingEvery: 20000, stale: 70000,
    open: function (ws, c) {
      bybitSyms().then(function (list) { if (c.ws === ws) bybitSubscribe(c, ws, list); });
    },
    ping: function (c) { c.send({ op: 'ping' }); },
    msg: function (data, ws, c) {
      var m = JSON.parse(data);
      if (m.op === 'subscribe') { if (m.success === false) bybitRetry(c, m.req_id); return; }
      if (!m.topic || m.topic.indexOf('allLiquidation.') !== 0) return;
      var arr = Array.isArray(m.data) ? m.data : (m.data ? [m.data] : []);
      arr.forEach(function (d) {
        var v = +d.v, p = +d.p;
        if (!(v > 0 && p > 0)) return;
        // 바이빗 문서: S가 Buy면 롱 포지션이 청산된 것
        add({ t: +d.T || +m.ts || now(), x: 'BY', c: coin(d.s), s: d.S === 'Buy' ? 'L' : 'S', u: v * p, p: p });
      });
    }
  };
  function bybitSyms() {
    var c = lsGet(K.bys, null);
    if (c && c.t > now() - 12 * 3600 * 1000 && c.l && c.l.length) return Promise.resolve(c.l);
    return fetchJSON('https://api.bybit.com/v5/market/tickers?category=linear', 8000).then(function (j) {
      var list = ((j && j.result && j.result.list) || [])
        .filter(function (r) { return r && r.symbol && +r.turnover24h > 0; })
        .sort(function (a, b) { return b.turnover24h - a.turnover24h; })
        .slice(0, 400).map(function (r) { return r.symbol; });
      if (!list.length) throw new Error('empty');
      lsSet(K.bys, { t: now(), l: list });
      return list;
    }).catch(function () { return BY_FALLBACK; });
  }
  function bybitSubscribe(c, ws, list) {
    c.batches = {}; c.rid = 0;
    var i = 0;
    (function next() {
      if (c.ws !== ws || ws.readyState !== 1) return;
      var chunk = list.slice(i, i + 10);
      if (!chunk.length) return;
      var rid = 'b' + (++c.rid);
      c.batches[rid] = chunk;
      c.send({ req_id: rid, op: 'subscribe', args: chunk.map(function (s) { return 'allLiquidation.' + s; }) });
      i += 10;
      setTimeout(next, 60);
    })();
  }
  function bybitRetry(c, rid) {
    var chunk = c.batches && c.batches[rid];
    if (!chunk || chunk.length < 2) return;   // 1개짜리가 실패하면 그 심볼은 없는 것
    delete c.batches[rid];
    chunk.forEach(function (s, k) {
      var r = rid + '_' + k;
      c.batches[r] = [s];
      c.send({ req_id: r, op: 'subscribe', args: ['allLiquidation.' + s] });
    });
  }

  // OKX: liquidation-orders (SWAP 전체), 수량은 계약 수라서 계약 크기로 달러 환산
  var H_OK = {
    urls: ['wss://ws.okx.com:8443/ws/v5/public', 'wss://ws.okx.com/ws/v5/public'],
    pingEvery: 20000, stale: 70000,   // OKX는 30초 동안 조용하면 끊으니 20~25초마다 ping
    open: function (ws, c) {
      okxMeta();
      c.send({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] });
    },
    ping: function (c) { c.send('ping'); },
    msg: function (data) {
      if (data === 'pong') return;
      var m = JSON.parse(data);
      if (!m || !m.arg || m.arg.channel !== 'liquidation-orders' || !Array.isArray(m.data)) return;
      m.data.forEach(function (g) {
        (g.details || []).forEach(function (d) { okxEvent(g.instId || '', d); });
      });
    }
  };
  var okm = null, okmAt = 0, okmTry = 0, okmLoading = null, okPend = [];
  function okxMeta(force) {
    if (!okm) { var c = lsGet(K.okm, null); if (c && c.m) { okm = c.m; okmAt = c.t || 0; } }
    if (okm && !force && now() - okmAt < 24 * 3600 * 1000) return Promise.resolve(okm);
    if (okmLoading) return okmLoading;
    if (now() - okmTry < 60000) return Promise.resolve(okm);
    okmTry = now();
    okmLoading = fetchJSON('https://www.okx.com/api/v5/public/instruments?instType=SWAP', 10000).then(function (j) {
      var m = {};
      ((j && j.data) || []).forEach(function (r) { if (r && r.instId) m[r.instId] = [+r.ctVal || 0, r.ctType === 'inverse' ? 1 : 0]; });
      if (Object.keys(m).length) { okm = m; okmAt = now(); lsSet(K.okm, { t: okmAt, m: m }); }
      return okm;
    }).catch(function () { return okm; }).then(function (r) { okmLoading = null; flushOk(); return r; });
    return okmLoading;
  }
  function okxEvent(inst, d) {
    var sz = +d.sz, p = +d.bkPx;
    if (!(sz > 0 && p > 0)) return;
    var mt = okm && okm[inst];
    if (!mt || !mt[0]) {
      if (okPend.length < 300) okPend.push([inst, d]);
      if (!okmLoading && now() - okmAt > 10 * 60 * 1000) okxMeta(true);
      return;
    }
    var u = mt[1] ? sz * mt[0] : sz * mt[0] * p;     // 인버스: 계약당 달러, 리니어: 계약당 코인
    var side = d.side === 'sell' ? 'L' : d.side === 'buy' ? 'S' : (d.posSide === 'short' ? 'S' : 'L');
    add({ t: +d.ts || +d.time || now(), x: 'OK', c: coin(inst), s: side, u: u, p: p });
  }
  function flushOk() {
    if (!okm || !okPend.length) return;
    var q = okPend; okPend = [];
    q.forEach(function (a) { if (okm[a[0]]) okxEvent(a[0], a[1]); });
  }

  var conns = { BN: new Conn('BN', H_BN), BY: new Conn('BY', H_BY), OK: new Conn('OK', H_OK) };

  // ═══ 수집 시작/정지 · 주기 작업 ═══
  var tickT = null;
  function startCollect() {
    loadState();
    if (st.running) return;
    st.running = true;
    XS.forEach(function (x) { conns[x].start(); });
    if (!tickT) tickT = setInterval(tick, 5000);
  }
  function stopCollect() {
    if (!st.running) return;
    st.running = false;
    XS.forEach(function (x) { conns[x].stop(); });
    clearInterval(tickT); tickT = null;
    saveState(true);
  }
  function tick() {
    var t = now();
    XS.forEach(function (x) {
      var c = conns[x];
      if (c.state === 'open') {
        if (c.h.ping && t - c.lastPing >= c.h.pingEvery) { c.lastPing = t; try { c.h.ping(c); } catch (e) {} }
        if (c.h.stale && t - c.last > c.h.stale) { c.kick(); return; }
      }
      // 수집 시간 기록: 연결돼 있고 화면이 켜져 있을 때만 (백그라운드로 멈춘 시간은 빠짐)
      var arr = st.cov[x], lastIv = arr[arr.length - 1];
      if (c.state === 'open' && !document.hidden) {
        if (c.covOn && lastIv && t - lastIv[1] <= 15000) lastIv[1] = t;
        else { arr.push([t, t]); c.covOn = true; }
        st.dirty = true;
      } else c.covOn = false;
    });
    if (t - st.lastSave > 15000) saveState();
    if (st.open) { renderStatus(); if (t - lastMain > 4500) renderMain(); }
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      XS.forEach(function (x) { conns[x].covOn = false; });
      saveState(true);
      hiddenAt = now();
      return;
    }
    if (!st.running) return;
    var away = now() - (hiddenAt || now());
    XS.forEach(function (x) {
      var c = conns[x];
      if (c.state === 'wait' || c.state === 'closed') { c.retry = 0; c.connect(); }
      else if (c.state === 'open' && (away > 60000 || (c.h.stale && now() - c.last > 60000))) c.kick();
    });
    if (st.open) renderMain();
  });
  var hiddenAt = 0;
  window.addEventListener('pagehide', function () { saveState(true); });

  // ═══ 구간 계산 ═══
  function coverage(from, to) {
    var iv = [];
    XS.forEach(function (x) {
      var arr = st.cov[x], live = conns[x].covOn;
      arr.forEach(function (a, k) {
        var end = live && k === arr.length - 1 ? Math.max(a[1], now()) : a[1];   // 지금 모으는 중인 구간은 지금까지
        var s = Math.max(a[0], from), e = Math.min(end, to);
        if (e > s) iv.push([s, e]);
      });
    });
    iv.sort(function (a, b) { return a[0] - b[0]; });
    var tot = 0, cs = 0, ce = 0, has = false;
    iv.forEach(function (a) {
      if (!has || a[0] > ce) { if (has) tot += ce - cs; cs = a[0]; ce = a[1]; has = true; }
      else if (a[1] > ce) ce = a[1];
    });
    if (has) tot += ce - cs;
    return tot;
  }
  function computeWin(key) {
    var w = WINS[key], t = now(), cur = Math.floor(t / BKT) * BKT;
    var start = cur - (w.n * w.agg - 1) * BKT;
    var bars = [];
    for (var i = 0; i < w.n; i++) bars.push({ t: start + i * w.agg * BKT, L: 0, S: 0 });
    var L = 0, S = 0, nL = 0, nS = 0, coins = {};
    st.buckets.forEach(function (b, bt) {
      if (bt < start || bt > cur) return;
      var bar = bars[Math.floor((bt - start) / (w.agg * BKT))];
      Object.keys(b.c).forEach(function (c) {
        var v = b.c[c];
        L += v[0]; S += v[1]; nL += v[2]; nS += v[3];
        bar.L += v[0]; bar.S += v[1];
        if (c === REST) return;   // 합쳐 둔 작은 코인들: 합계에는 넣고 순위에서는 뺌
        var cc = coins[c] || (coins[c] = [0, 0, 0]);
        cc[0] += v[0]; cc[1] += v[1]; cc[2] += v[2] + v[3];
      });
    });
    var rank = Object.keys(coins).map(function (c) {
      var v = coins[c]; return { c: c, L: v[0], S: v[1], n: v[2], T: v[0] + v[1] };
    }).sort(function (a, b) { return b.T - a.T; });
    return { key: key, w: w, start: start, end: t, L: L, S: S, T: L + S, n: nL + nS, bars: bars, rank: rank,
      cov: coverage(start, t), span: t - start };
  }

  // ═══ 알림 (화면을 켜 둔 동안) ═══
  var alertQ = [], alertT = 0, lastNotif = 0, audio = null;
  function alertCheck(e) {
    if (!cfg.alert || e.u < cfg.thr) return;
    if (now() - (+e.t || now()) > 120000) return;   // 늦게 도착한 옛날 건은 알리지 않음
    alertQ.push(e);
    if (!alertT) alertT = setTimeout(flushAlerts, 1200);
  }
  function flushAlerts() {
    alertT = 0;
    var q = alertQ; alertQ = [];
    if (!q.length) return;
    q.sort(function (a, b) { return b.u - a.u; });
    var top = q[0], more = q.length - 1;
    var title = (top.s === 'L' ? '롱' : '숏') + ' 청산 ' + usd(top.u) + ' · ' + top.c;
    var body = XNAME[top.x] + ' · 가격 ' + px(top.p) + (more ? ' · 큰 청산 ' + more + '건 더' : '');
    if (st.open && !document.hidden) uiToast(top.s, title, body);
    if (cfg.sound) beep(top.s);
    if (cfg.notif && (!st.open || document.hidden)) notify(title, body);
  }
  function notify(title, body) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (now() - lastNotif < 8000) return;
    lastNotif = now();
    var opt = { body: body, tag: 'rst-liq', renotify: true, icon: 'apple-touch-icon.png' };
    function direct() { try { new Notification(title, opt); } catch (e) {} }
    if (navigator.serviceWorker && navigator.serviceWorker.getRegistration) {
      navigator.serviceWorker.getRegistration().then(function (r) {
        if (r && r.showNotification) r.showNotification(title, opt).catch(direct); else direct();
      }).catch(direct);
    } else direct();
  }
  function ensureAudio() {
    if (!cfg.sound) return;
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      if (!audio) audio = new AC();
      if (audio.state === 'suspended') audio.resume();
    } catch (e) {}
  }
  function beep(side) {
    if (!audio) return;
    try {
      var t = audio.currentTime, o = audio.createOscillator(), g = audio.createGain();
      o.type = 'sine'; o.frequency.value = side === 'L' ? 440 : 660;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      o.connect(g); g.connect(audio.destination);
      o.start(t); o.stop(t + 0.4);
    } catch (e) {}
  }
  function uiToast(side, title, body) {
    var box = $('#lq-toasts'); if (!box) return;
    var d = document.createElement('div');
    d.className = 'lq-toast';
    d.innerHTML = '<span class="lq-pill ' + (side === 'L' ? 'L' : 'S') + '">' + (side === 'L' ? '롱' : '숏') + '</span>' +
      '<div><div class="lq-toast-t"></div><div class="lq-toast-m"></div></div>';
    d.querySelector('.lq-toast-t').textContent = title;
    d.querySelector('.lq-toast-m').textContent = body;
    box.insertBefore(d, box.firstChild);
    while (box.children.length > 3) box.removeChild(box.lastChild);
    setTimeout(function () {
      d.style.transition = 'opacity .3s'; d.style.opacity = '0';
      setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 320);
    }, 6000);
  }

  // ═══ 화면 ═══
  var rT = 0, fT = 0, lastMain = 0, lastFeedTop = null;
  function changed(feed) {
    if (!st.open) return;
    if (!rT) rT = setTimeout(function () { rT = 0; renderMain(); }, 800);
    if (feed && !fT) fT = setTimeout(function () { fT = 0; renderFeed(); }, 350);
    if (!feed) renderStatus();
  }

  function build() {
    if (root) return;
    root = document.createElement('div');
    root.className = 'lq'; root.id = 'liq-root'; root.hidden = true;
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-label', '청산 레이더');
    root.innerHTML =
      '<div class="lq-top"><div class="lq-top-in">' +
        '<button class="lq-ibtn" data-act="close" type="button" aria-label="닫기">‹ 닫기</button>' +
        '<div class="lq-title"><span class="lq-live" id="lq-live"></span>청산 레이더</div>' +
        '<button class="lq-ibtn" data-act="lock" type="button" aria-label="잠그기">잠금</button>' +
      '</div></div>' +
      '<div class="lq-toasts" id="lq-toasts" aria-live="polite"></div>' +
      '<div class="lq-wrap">' +
        '<div class="lq-tabs" role="tablist">' +
          '<button type="button" role="tab" data-tab="coin">코인 청산</button>' +
          '<button type="button" role="tab" data-tab="stock">주식 선물</button>' +
        '</div>' +

        // ── 코인 청산 ──
        '<section id="lq-p-coin">' +
          '<div class="lq-status" id="lq-status"></div>' +
          '<div class="lq-seg" id="lq-win" role="group" aria-label="구간">' +
            Object.keys(WINS).map(function (k) { return '<button type="button" data-win="' + k + '">' + WINS[k].label + '</button>'; }).join('') +
          '</div>' +
          '<div class="lq-card">' +
            '<div class="lq-hero-l" id="lq-hero-l">최근 1시간 청산</div>' +
            '<div class="lq-hero" id="lq-hero">$0</div>' +
            '<div class="lq-hero-s" id="lq-hero-s"></div>' +
            '<div class="lq-kpis">' +
              '<div class="lq-kpi"><div class="lq-kpi-l"><span class="lq-sw L"></span>롱 청산</div><div class="lq-kpi-v" id="lq-kL">$0</div><div class="lq-kpi-s" id="lq-kLs"></div></div>' +
              '<div class="lq-kpi"><div class="lq-kpi-l"><span class="lq-sw S"></span>숏 청산</div><div class="lq-kpi-v" id="lq-kS">$0</div><div class="lq-kpi-s" id="lq-kSs"></div></div>' +
            '</div>' +
            '<div class="lq-split" id="lq-split" role="img"></div>' +
            '<div class="lq-cov" id="lq-cov"></div>' +
          '</div>' +
          '<div class="lq-card">' +
            '<div class="lq-card-h"><span class="lq-card-t">시간대별</span>' +
              '<div class="lq-legend"><span><span class="lq-sw S"></span>숏 청산 (위)</span><span><span class="lq-sw L"></span>롱 청산 (아래)</span></div></div>' +
            '<div class="lq-chart" id="lq-chart"></div>' +
            '<button class="lq-link" type="button" data-act="table" id="lq-tbtn">표로 보기</button>' +
            '<div id="lq-table"></div>' +
          '</div>' +
          '<div class="lq-card">' +
            '<div class="lq-card-h"><span class="lq-card-t">코인별 순위</span>' +
              '<div class="lq-legend"><span><span class="lq-sw L"></span>롱</span><span><span class="lq-sw S"></span>숏</span></div></div>' +
            '<div id="lq-rank"></div>' +
          '</div>' +
          '<div class="lq-card">' +
            '<div class="lq-card-h"><span class="lq-card-t">실시간 청산</span><span class="lq-sub" id="lq-feedn"></span></div>' +
            '<div class="lq-chips" id="lq-min" role="group" aria-label="최소 금액">' +
              MINS.map(function (m) { return '<button type="button" data-min="' + m + '">' + (m ? usd(m) + '+' : '전체') + '</button>'; }).join('') +
            '</div>' +
            '<div class="lq-feed" id="lq-feed"></div>' +
          '</div>' +
          '<div class="lq-card">' +
            '<div class="lq-card-h"><span class="lq-card-t">알림 · 설정</span></div>' +
            '<div class="lq-row"><div class="lq-row-l">큰 청산 알림<small>화면을 켜 둔 동안 알려줘요</small></div>' +
              '<label class="lq-sw2"><input type="checkbox" id="lq-alert" aria-label="큰 청산 알림"><span></span></label></div>' +
            '<div class="lq-row"><div class="lq-row-l">알림 기준</div>' +
              '<select class="lq-sel" id="lq-thr" aria-label="알림 기준 금액">' +
                THRS.map(function (v) { return '<option value="' + v + '">' + usd(v) + ' 이상</option>'; }).join('') +
              '</select></div>' +
            '<div class="lq-row"><div class="lq-row-l">소리</div>' +
              '<label class="lq-sw2"><input type="checkbox" id="lq-sound" aria-label="소리"><span></span></label></div>' +
            '<div class="lq-row"><div class="lq-row-l">휴대폰 알림<small id="lq-notif-s">라이징타임이 켜져 있을 때 다른 화면에 있어도 알림을 띄워요</small></div>' +
              '<label class="lq-sw2"><input type="checkbox" id="lq-notif" aria-label="휴대폰 알림"><span></span></label></div>' +
            '<div class="lq-row"><div class="lq-row-l">계속 수집<small>라이징타임이 켜져 있으면 이 화면을 닫아도 모아요</small></div>' +
              '<label class="lq-sw2"><input type="checkbox" id="lq-bg" aria-label="계속 수집"><span></span></label></div>' +
            '<div class="lq-row"><div class="lq-row-l">모은 데이터 지우기</div>' +
              '<button class="lq-btn danger" type="button" data-act="clear">지우기</button></div>' +
          '</div>' +
          '<div class="lq-notes">' +
            '<p>· 합계는 이 기기에서 라이징타임이 켜져 있던 시간에 모은 데이터예요. 꺼져 있던 시간의 청산은 빠져 있어요.</p>' +
            '<p>· 바이낸스는 코인마다 1초에 가장 큰 청산 1건만 보내줘서, 급락·급등 때는 실제보다 적게 잡혀요.</p>' +
            '<p>· 금액은 청산 수량 × 청산 가격(달러)이에요. 바이빗·OKX는 파산 가격 기준이에요.</p>' +
            '<p>· 저장 공간을 아끼려고 지난 시간은 5분마다 금액 큰 코인 25개만 따로 남겨요. 합계에는 모든 코인이 들어가요.</p>' +
          '</div>' +
        '</section>' +

        // ── 주식 선물 ──
        '<section id="lq-p-stock" hidden>' +
          '<div class="lq-chips" id="lq-cat" role="group" aria-label="분류" style="margin-bottom:12px"></div>' +
          '<div class="lq-card">' +
            '<div class="lq-hero-l">미결제약정 합계 · 하이퍼리퀴드 trade.xyz</div>' +
            '<div class="lq-hero" id="lq-st-oi">—</div>' +
            '<div class="lq-hero-s" id="lq-st-s">불러오는 중…</div>' +
          '</div>' +
          '<div class="lq-card">' +
            '<div class="lq-card-h"><span class="lq-card-t">종목별 (미결제약정 순)</span>' +
              '<div class="lq-legend"><span><span class="lq-sw L"></span>롱 쏠림</span><span><span class="lq-sw S"></span>숏 쏠림</span></div></div>' +
            '<div id="lq-st-list"></div>' +
          '</div>' +
          '<div class="lq-notes">' +
            '<p>· 하이퍼리퀴드 공식 무료 API는 시장 전체 청산 내역을 주지 않아요. 그래서 주식 선물은 청산 대신 미결제약정(남아 있는 포지션 규모)과 펀딩비로 롱·숏 쏠림을 보여줘요.</p>' +
            '<p id="lq-st-base">· 펀딩비가 평소 수준보다 높으면 롱이 많아 롱이 돈을 내는 상태(롱 쏠림), 낮거나 마이너스면 숏 쏠림이에요.</p>' +
            '<p>· 30초마다 새로 받아요. 가격·등락은 거래소 표시 가격 기준이에요.</p>' +
          '</div>' +
        '</section>' +
      '</div>';
    document.body.appendChild(root);
    bind();
  }

  function bind() {
    // 스크롤 화면이라 touchend 대신 click만 씀: 스크롤하다 버튼 위에서 손을 떼도 눌리지 않음
    function act(e) {
      var b = e.target.closest('button'); if (!b || !root.contains(b)) return;
      if (now() - openedAt < 350) return;   // 로고를 누른 손가락의 클릭이 열리자마자 버튼을 누르지 않게
      ensureAudio();
      if (b.hasAttribute('data-act')) {
        var a = b.getAttribute('data-act');
        if (a === 'close') close();
        else if (a === 'lock') lock();
        else if (a === 'table') { st.showTable = !st.showTable; renderMain(); }
        else if (a === 'clear') clearData();
        else if (a === 'more') { stock.all = true; renderStock(); }
        return;
      }
      if (b.hasAttribute('data-tab')) { setTab(b.getAttribute('data-tab')); return; }
      if (b.hasAttribute('data-win')) { cfg.win = b.getAttribute('data-win'); st.hi = -1; saveCfg(); renderMain(); return; }
      if (b.hasAttribute('data-min')) { cfg.min = +b.getAttribute('data-min'); saveCfg(); lastFeedTop = null; renderFeed(); renderSettings(); return; }
      if (b.hasAttribute('data-cat')) { cfg.cat = b.getAttribute('data-cat'); stock.all = false; saveCfg(); renderStock(); return; }
    }
    root.addEventListener('click', act);

    $('#lq-alert').addEventListener('change', function () { cfg.alert = this.checked; saveCfg(); });
    $('#lq-thr').addEventListener('change', function () { cfg.thr = +this.value; saveCfg(); });
    $('#lq-sound').addEventListener('change', function () { cfg.sound = this.checked; saveCfg(); ensureAudio(); if (cfg.sound) beep('S'); });
    $('#lq-bg').addEventListener('change', function () { cfg.bg = this.checked; saveCfg(); });
    $('#lq-notif').addEventListener('change', function () {
      var el = this;
      if (!el.checked) { cfg.notif = false; saveCfg(); renderSettings(); return; }
      if (typeof Notification === 'undefined') { el.checked = false; renderSettings('이 브라우저는 알림을 지원하지 않아요. 아이폰은 홈 화면에 추가한 앱에서만 돼요.'); return; }
      if (Notification.permission === 'granted') { cfg.notif = true; saveCfg(); renderSettings(); return; }
      Notification.requestPermission().then(function (p) {
        cfg.notif = p === 'granted'; saveCfg();
        renderSettings(p === 'granted' ? '' : '알림이 꺼져 있어요. 휴대폰 설정에서 알림을 허용해 주세요.');
      });
    });
    window.addEventListener('resize', function () { if (st.open) renderMain(); });
    document.addEventListener('keydown', function (e) { if (st.open && e.key === 'Escape') close(); });
  }

  function setTab(t) {
    cfg.tab = t === 'stock' ? 'stock' : 'coin'; saveCfg();
    var tabs = root.querySelectorAll('[data-tab]');
    for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-selected', String(tabs[i].getAttribute('data-tab') === cfg.tab));
    $('#lq-p-coin').hidden = cfg.tab !== 'coin';
    $('#lq-p-stock').hidden = cfg.tab !== 'stock';
    if (cfg.tab === 'stock' && st.open) stockStart(); else stockStop();
    if (cfg.tab === 'coin') renderMain();
    root.scrollTop = 0;
  }

  function renderStatus() {
    var box = $('#lq-status'); if (!box) return;
    var anyOpen = false;
    box.innerHTML = XS.map(function (x) {
      var c = conns[x], cls, txt;
      if (c.state === 'open') { anyOpen = true; cls = 'good'; txt = '연결'; }
      else if (c.state === 'connecting') { cls = 'warn'; txt = '연결 중'; }
      else if (c.state === 'wait') { cls = 'bad'; txt = '재연결 ' + Math.max(1, Math.ceil(((c.nextAt || now()) - now()) / 1000)) + '초'; }
      else { cls = ''; txt = '꺼짐'; }
      return '<span class="lq-chip"><span class="lq-dot ' + cls + '"></span><b>' + XNAME[x] + '</b>' + esc(txt) + '</span>';
    }).join('');
    var live = $('#lq-live'); if (live) live.classList.toggle('on', anyOpen);
  }

  function renderMain() {
    if (!root || !st.open) return;
    lastMain = now();
    renderStatus();
    var wins = root.querySelectorAll('[data-win]');
    for (var i = 0; i < wins.length; i++) wins[i].setAttribute('aria-pressed', String(wins[i].getAttribute('data-win') === cfg.win));
    if (cfg.tab !== 'coin') return;
    var s = computeWin(cfg.win);
    // 큰 숫자
    $('#lq-hero-l').textContent = '최근 ' + s.w.label + ' 청산';
    var hero = $('#lq-hero'); hero.textContent = usd(s.T); hero.setAttribute('data-v', Math.round(s.T));
    $('#lq-hero-s').textContent = s.n ? s.n.toLocaleString('ko-KR') + '건' : '아직 모인 청산이 없어요';
    var kL = $('#lq-kL'), kS = $('#lq-kS');
    kL.textContent = usd(s.L); kL.setAttribute('data-v', Math.round(s.L));
    kS.textContent = usd(s.S); kS.setAttribute('data-v', Math.round(s.S));
    $('#lq-kLs').textContent = s.T ? Math.round(s.L / s.T * 100) + '%' : '—';
    $('#lq-kSs').textContent = s.T ? Math.round(s.S / s.T * 100) + '%' : '—';
    var sp = $('#lq-split');
    sp.classList.toggle('lq-nodata', !s.T);
    sp.innerHTML = s.T ? ((s.L > 0 ? '<i class="L" style="flex:' + s.L + ' 1 0"></i>' : '') + (s.S > 0 ? '<i class="S" style="flex:' + s.S + ' 1 0"></i>' : '')) : '';
    sp.setAttribute('aria-label', s.T ? '롱 ' + Math.round(s.L / s.T * 100) + '%, 숏 ' + Math.round(s.S / s.T * 100) + '%' : '데이터 없음');
    // 수집 시간
    var covPct = s.span ? Math.min(100, s.cov / s.span * 100) : 0;
    $('#lq-cov').innerHTML = '이 기기에서 모은 시간 <b>' + dur(s.cov) + '</b> / ' + s.w.label +
      (covPct < 95 ? ' · 빠진 시간의 청산은 합계에 없어요' : '') +
      '<div class="lq-covbar"><i style="width:' + covPct.toFixed(1) + '%"></i></div>';
    renderChart(s);
    renderTable(s);
    renderRank(s);
  }

  // 위: 숏 청산, 아래: 롱 청산 (같은 눈금)
  function niceMax(v) {
    if (!(v > 0)) return 0;
    var e = Math.pow(10, Math.floor(Math.log(v) / Math.LN10)), m = v / e;
    var n = m <= 1 ? 1 : m <= 2 ? 2 : m <= 2.5 ? 2.5 : m <= 5 ? 5 : 10;
    return n * e;
  }
  function renderChart(s) {
    var box = $('#lq-chart'); if (!box) return;
    var W = Math.max(260, Math.round(box.clientWidth || 320)), H = 196;
    var padL = 46, padR = 6, padT = 8, padB = 24;
    var plotW = W - padL - padR, plotH = H - padT - padB, mid = padT + plotH / 2, half = plotH / 2 - 2;
    var max = 0;
    s.bars.forEach(function (b) { if (b.L > max) max = b.L; if (b.S > max) max = b.S; });
    var top = niceMax(max) || 1;
    var n = s.bars.length, slot = plotW / n, bw = Math.max(1.5, Math.min(24, slot - 2));
    var out = [];
    out.push('<svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" tabindex="0" role="img" aria-label="시간대별 롱·숏 청산 막대 차트">');
    // 눈금선 (가는 실선)
    [1, 0.5].forEach(function (f) {
      [-1, 1].forEach(function (sg) {
        var y = mid - sg * f * half;
        out.push('<line class="grid" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + y.toFixed(1) + '" y2="' + y.toFixed(1) + '"/>');
        out.push('<text class="tick" x="' + (padL - 6) + '" y="' + (y + 3.5).toFixed(1) + '" text-anchor="end">' + (max ? usd(top * f) : '') + '</text>');
      });
    });
    out.push('<text class="tick" x="' + (padL - 6) + '" y="' + (mid + 3.5).toFixed(1) + '" text-anchor="end">$0</text>');
    if (st.hi >= 0 && st.hi < n) out.push('<rect class="hl" x="' + (padL + st.hi * slot).toFixed(1) + '" y="' + padT + '" width="' + slot.toFixed(1) + '" height="' + plotH + '"/>');
    s.bars.forEach(function (b, i) {
      var x = padL + i * slot + (slot - bw) / 2, dim = st.hi >= 0 && st.hi !== i ? ' dim' : '';
      if (b.S > 0) out.push(barPath(x, mid, bw, Math.max(1, b.S / top * half), -1, 'bS' + dim, i));
      if (b.L > 0) out.push(barPath(x, mid, bw, Math.max(1, b.L / top * half), 1, 'bL' + dim, i));
    });
    out.push('<line class="base" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + mid + '" y2="' + mid + '"/>');
    // 시간 눈금
    var idx = n <= 12 ? [0, Math.floor(n / 2), n - 1] : [0, Math.round(n / 3), Math.round(2 * n / 3), n - 1];
    idx.forEach(function (i, k) {
      var x = padL + i * slot + slot / 2, anchor = k === 0 ? 'start' : k === idx.length - 1 ? 'end' : 'middle';
      if (k === 0) x = padL; if (k === idx.length - 1) x = W - padR;
      out.push('<text class="tick" x="' + x.toFixed(1) + '" y="' + (H - 6) + '" text-anchor="' + anchor + '">' + (k === idx.length - 1 ? '지금' : hm(s.bars[i].t)) + '</text>');
    });
    // 누르기 쉬운 영역 (막대보다 넓게)
    s.bars.forEach(function (b, i) {
      out.push('<rect class="hit" data-i="' + i + '" x="' + (padL + i * slot).toFixed(1) + '" y="' + padT + '" width="' + slot.toFixed(1) + '" height="' + plotH + '"/>');
    });
    out.push('</svg>');
    if (!s.T) out.push('<div class="lq-chart-empty">이 구간에 모인 청산이 아직 없어요</div>');
    out.push('<div class="lq-tip" id="lq-tip" hidden></div>');
    box.innerHTML = out.join('');
    var svg = box.querySelector('svg');
    function pick(clientX) {
      var r = svg.getBoundingClientRect(), x = (clientX - r.left) * (W / r.width);
      var i = Math.floor((x - padL) / slot);
      return i >= 0 && i < n ? i : -1;
    }
    function show(i) {
      st.hi = i;
      var tip = box.querySelector('#lq-tip');
      if (i < 0) { tip.hidden = true; return; }
      var b = s.bars[i], step = s.w.agg * BKT;
      var bars = svg.querySelectorAll('.bS, .bL');
      for (var k = 0; k < bars.length; k++) bars[k].classList.toggle('dim', +bars[k].getAttribute('data-i') !== i);
      var hl = svg.querySelector('.hl');
      if (!hl) { hl = document.createElementNS('http://www.w3.org/2000/svg', 'rect'); hl.setAttribute('class', 'hl'); svg.insertBefore(hl, svg.querySelector('.bS, .bL, .base')); }
      hl.setAttribute('x', (padL + i * slot).toFixed(1)); hl.setAttribute('y', padT); hl.setAttribute('width', slot.toFixed(1)); hl.setAttribute('height', plotH);
      tip.innerHTML = '<div class="lq-tip-t">' + hm(b.t) + '–' + hm(Math.min(b.t + step, now())) + '</div>' +
        '<div class="lq-tip-r"><span class="lq-key S"></span><b>' + usd(b.S) + '</b><em>숏 청산</em></div>' +
        '<div class="lq-tip-r"><span class="lq-key L"></span><b>' + usd(b.L) + '</b><em>롱 청산</em></div>';
      tip.hidden = false;
      var cx = (padL + i * slot + slot / 2) / W * box.clientWidth, tw = tip.offsetWidth || 140;
      tip.style.left = Math.max(tw / 2, Math.min(box.clientWidth - tw / 2, cx)) + 'px';
    }
    svg.addEventListener('pointermove', function (e) { show(pick(e.clientX)); });
    svg.addEventListener('pointerdown', function (e) { show(pick(e.clientX)); });
    svg.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse') { st.hi = -1; renderChart(s); } });
    svg.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        var i = st.hi < 0 ? n - 1 : st.hi + (e.key === 'ArrowRight' ? 1 : -1);
        show(Math.max(0, Math.min(n - 1, i)));
      } else if (e.key === 'Escape') { st.hi = -1; renderChart(s); }
    });
    svg.addEventListener('focus', function () { if (st.hi < 0) show(n - 1); });
    if (st.hi >= 0 && st.hi < n) show(st.hi);
  }
  // 막대: 기준선 쪽은 각지게, 끝은 4px 둥글게. dir=-1 위로(숏), dir=1 아래로(롱)
  function barPath(x, base, w, h, dir, cls, i) {
    var r = Math.min(4, w / 2, h), y = base + dir * h, x2 = x + w, d;
    if (dir < 0) d = 'M' + x + ',' + base + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x2 - r) + 'Q' + x2 + ',' + y + ' ' + x2 + ',' + (y + r) + 'V' + base + 'Z';
    else d = 'M' + x + ',' + base + 'V' + (y - r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x2 - r) + 'Q' + x2 + ',' + y + ' ' + x2 + ',' + (y - r) + 'V' + base + 'Z';
    return '<path class="' + cls + '" data-i="' + i + '" d="' + d.replace(/(\d+\.\d{2})\d+/g, '$1') + '"/>';
  }
  function renderTable(s) {
    var btn = $('#lq-tbtn'), box = $('#lq-table');
    btn.textContent = st.showTable ? '표 닫기' : '표로 보기';
    if (!st.showTable) { box.innerHTML = ''; return; }
    var step = s.w.agg * BKT, rows = [];
    for (var i = s.bars.length - 1; i >= 0; i--) {
      var b = s.bars[i];
      rows.push('<tr><td>' + hm(b.t) + '–' + hm(Math.min(b.t + step, now())) + '</td><td>' + usd(b.L) + '</td><td>' + usd(b.S) + '</td></tr>');
    }
    box.innerHTML = '<table class="lq-table"><thead><tr><th>시간</th><th>롱 청산</th><th>숏 청산</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>';
  }
  function renderRank(s) {
    var box = $('#lq-rank');
    var top = s.rank.slice(0, 10), max = top.length ? top[0].T : 0;
    if (!top.length) { box.innerHTML = '<div class="lq-empty">이 구간에 모인 청산이 아직 없어요</div>'; return; }
    box.innerHTML = top.map(function (r, i) {
      var w = max ? Math.max(1.5, r.T / max * 100) : 0;
      return '<div class="lq-rk" data-coin="' + esc(r.c) + '">' +
        '<div class="lq-rk-h"><span class="lq-rk-n">' + (i + 1) + '</span><b>' + esc(r.c) + '</b><span class="lq-rk-v">' + usd(r.T) + '</span></div>' +
        '<div class="lq-bar" style="width:calc((100% - 26px) * ' + (w / 100).toFixed(4) + ')" role="img" aria-label="롱 ' + usd(r.L) + ', 숏 ' + usd(r.S) + '">' +
          (r.L > 0 ? '<i class="L" style="flex:' + r.L + ' 1 0"></i>' : '') + (r.S > 0 ? '<i class="S" style="flex:' + r.S + ' 1 0"></i>' : '') +
        '</div>' +
        '<div class="lq-rk-sub">롱 ' + usd(r.L) + ' · 숏 ' + usd(r.S) + ' · ' + r.n.toLocaleString('ko-KR') + '건</div>' +
      '</div>';
    }).join('');
  }
  function renderFeed() {
    if (!root || !st.open) return;
    var box = $('#lq-feed'), min = cfg.min, rows = [], shown = 0, total = 0, topKey = null;
    for (var i = 0; i < st.feed.length; i++) {
      var e = st.feed[i];
      if (e.u < min) continue;
      total++;
      if (shown >= 60) continue;
      var key = e.r + e.x + e.c + Math.round(e.u);
      if (!topKey) topKey = key;
      var isNew = lastFeedTop !== null && shown < 8 && e.r > (renderFeed.at || 0);
      shown++;
      rows.push('<div class="lq-ev' + (e.u >= 1e6 ? ' big' : '') + (isNew ? ' new' : '') + '">' +
        '<span class="lq-ev-t">' + hms(e.t) + '</span>' +
        '<span class="lq-pill ' + (e.s === 'L' ? 'L' : 'S') + '">' + (e.s === 'L' ? '롱' : '숏') + '</span>' +
        '<span class="lq-ev-c">' + esc(e.c) + '<small>' + XTAG[e.x] + '</small></span>' +
        '<span class="lq-ev-u">' + usd(e.u) + '<small>' + px(e.p) + '</small></span>' +
      '</div>');
    }
    renderFeed.at = now();
    lastFeedTop = topKey || '';
    box.innerHTML = rows.join('') || '<div class="lq-empty">' + (st.running ? '청산이 들어오면 여기에 바로 보여요' : '수집이 꺼져 있어요') + '</div>';
    $('#lq-feedn').textContent = total ? '최근 ' + Math.min(total, 60) + '건' : '';
    var mins = root.querySelectorAll('[data-min]');
    for (var j = 0; j < mins.length; j++) mins[j].setAttribute('aria-pressed', String(+mins[j].getAttribute('data-min') === cfg.min));
  }
  function renderSettings(note) {
    $('#lq-alert').checked = !!cfg.alert;
    $('#lq-thr').value = String(cfg.thr);
    $('#lq-sound').checked = !!cfg.sound;
    $('#lq-bg').checked = cfg.bg !== false;
    var perm = typeof Notification === 'undefined' ? 'none' : Notification.permission;
    $('#lq-notif').checked = !!cfg.notif && perm === 'granted';
    var s = $('#lq-notif-s');
    if (note) s.textContent = note;
    else if (perm === 'denied') s.textContent = '알림이 꺼져 있어요. 휴대폰 설정에서 허용해 주세요.';
    else s.textContent = '라이징타임이 켜져 있을 때 다른 화면에 있어도 알림을 띄워요';
  }
  function clearData() {
    if (!window.confirm('이 기기에 모은 청산 데이터를 모두 지울까요?')) return;
    st.buckets = new Map(); st.feed = []; st.cov = { BN: [], BY: [], OK: [] };
    XS.forEach(function (x) { conns[x].covOn = false; });
    st.dirty = true; saveState(true);
    renderMain(); renderFeed();
  }

  // ═══ 주식 선물 (하이퍼리퀴드 trade.xyz) ═══
  var KRN = {
    SKHX: 'SK하이닉스', SMSN: '삼성전자', SKHY: 'SK하이닉스 ADR', EWY: '한국 ETF', KORU: '한국 3배 ETF',
    SP500: 'S&P 500', SOXL: '반도체 3배 ETF', SOXS: '반도체 -3배 ETF', SMH: '반도체 ETF', TLT: '미국 장기채 ETF',
    EWZ: '브라질 ETF', EWT: '대만 ETF', EWJ: '일본 ETF', QQQ: '나스닥100 ETF', SPY: 'S&P500 ETF',
    NVDA: '엔비디아', GOOGL: '알파벳', MU: '마이크론', AAPL: '애플', META: '메타', INTC: '인텔', SNDK: '샌디스크',
    TSLA: '테슬라', AMZN: '아마존', MSFT: '마이크로소프트', ORCL: '오라클', AMD: 'AMD', MRNA: '모더나', NET: '클라우드플레어',
    TSM: 'TSMC', HOOD: '로빈후드', COIN: '코인베이스', MRVL: '마벨', PLTR: '팔란티어', COST: '코스트코', LLY: '일라이 릴리',
    AVGO: '브로드컴', BABA: '알리바바', NFLX: '넷플릭스', RKLB: '로켓랩', PANW: '팔로알토', CRCL: '서클', MSTR: '스트래티지',
    IREN: '아이렌', NBIS: '네비우스', CRWV: '코어위브', BE: '블룸에너지', LITE: '루멘텀', BB: '블랙베리', BMNR: '비트마인',
    GOLD: '금', SILVER: '은', BRENTOIL: '브렌트유', CL: 'WTI 원유', NATGAS: '천연가스', COPPER: '구리', PLATINUM: '백금',
    PALLADIUM: '팔라듐', JPY: '엔화', EUR: '유로', GBP: '파운드', SOFTBANK: '소프트뱅크', KIOXIA: '키옥시아'
  };
  var CATS = [
    { k: 'all', label: '전체' },
    { k: 'kr', label: '한국', set: ['SKHX', 'SMSN', 'SKHY', 'EWY', 'KORU'] },
    { k: 'us', label: '미국 주식', set: ['NVDA', 'GOOGL', 'MU', 'AAPL', 'META', 'INTC', 'SNDK', 'TSLA', 'AMZN', 'MSFT', 'ORCL', 'AMD', 'MRNA', 'NET',
      'TSM', 'HOOD', 'COIN', 'MRVL', 'PLTR', 'COST', 'LLY', 'AVGO', 'BABA', 'NFLX', 'RKLB', 'PANW', 'CRCL', 'MSTR', 'IREN', 'NBIS', 'CRWV',
      'BE', 'LITE', 'BB', 'BMNR', 'STRC'] },
    { k: 'idx', label: '지수·ETF', set: ['SP500', 'XYZ100', 'SOXL', 'SOXS', 'SMH', 'TLT', 'EWZ', 'EWT', 'EWJ', 'QQQ', 'SPY'] },
    { k: 'cmd', label: '원자재·환율', set: ['GOLD', 'SILVER', 'BRENTOIL', 'CL', 'NATGAS', 'COPPER', 'PLATINUM', 'PALLADIUM', 'JPY', 'EUR', 'GBP'] }
  ];
  var stock = { data: null, at: 0, timer: null, err: '', all: false };
  function stockStart() { stockFetch(); clearInterval(stock.timer); stock.timer = setInterval(function () { if (!document.hidden) stockFetch(); }, 30000); }
  function stockStop() { clearInterval(stock.timer); stock.timer = null; }
  function stockFetch() {
    return fetchJSON('https://api.hyperliquid.xyz/info', 12000, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs', dex: 'xyz' })
    }).then(function (j) {
      stock.data = parseStock(j); stock.at = now(); stock.err = '';
      renderStock();
    }).catch(function () { stock.err = '불러오지 못했어요. 잠시 뒤 다시 시도해요.'; renderStock(); });
  }
  function parseStock(j) {
    var meta = j && j[0], ctx = j && j[1], rows = [], fc = {};
    if (!meta || !Array.isArray(meta.universe) || !Array.isArray(ctx)) throw new Error('format');
    meta.universe.forEach(function (a, i) {
      var c = ctx[i];
      if (!c || !a || a.isDelisted) return;
      var mark = +c.markPx || +c.oraclePx || 0, prev = +c.prevDayPx || 0, f = +c.funding || 0;
      if (!(mark > 0)) return;
      var tk = String(a.name || '').replace(/^[a-z0-9]+:/i, '');
      rows.push({ tk: tk, mark: mark, chg: prev > 0 ? (mark / prev - 1) * 100 : null, oi: (+c.openInterest || 0) * mark, f: f, vol: +c.dayNtlVlm || 0 });
      var key = f.toFixed(9); fc[key] = (fc[key] || 0) + 1;
    });
    var base = 0, best = 0;
    Object.keys(fc).forEach(function (k) { if (fc[k] > best) { best = fc[k]; base = +k; } });
    rows.sort(function (a, b) { return b.oi - a.oi; });
    return { rows: rows, base: base };
  }
  function catOf(tk) {
    for (var i = 1; i < CATS.length; i++) if (CATS[i].set.indexOf(tk) >= 0) return CATS[i].k;
    return 'etc';
  }
  function bias(f, base) {
    var band = Math.max(Math.abs(base) * 0.5, 0.000002);
    if (f > base + band) return 'L';
    if (f < base - band) return 'S';
    return 'N';
  }
  function renderStock() {
    if (!root) return;
    var cats = $('#lq-cat');
    cats.innerHTML = CATS.map(function (c) { return '<button type="button" data-cat="' + c.k + '" aria-pressed="' + (cfg.cat === c.k) + '">' + c.label + '</button>'; }).join('');
    var d = stock.data, list = $('#lq-st-list');
    if (!d) {
      $('#lq-st-s').textContent = stock.err || '불러오는 중…';
      list.innerHTML = '<div class="lq-empty">' + esc(stock.err || '불러오는 중…') + '</div>';
      return;
    }
    var rows = d.rows.filter(function (r) { return cfg.cat === 'all' || catOf(r.tk) === cfg.cat; });
    var oi = rows.reduce(function (s, r) { return s + r.oi; }, 0), maxOi = rows.length ? rows[0].oi : 0;
    $('#lq-st-oi').textContent = usd(oi);
    $('#lq-st-s').textContent = rows.length + '개 종목 · ' + hms(stock.at) + ' 기준' + (stock.err ? ' · ' + stock.err : '');
    var apr = function (f) { return f * 24 * 365 * 100; };
    $('#lq-st-base').textContent = '· 펀딩비가 평소 수준(연 ' + apr(d.base).toFixed(1) + '%)보다 높으면 롱이 많아 롱이 돈을 내는 상태(롱 쏠림), 낮거나 마이너스면 숏 쏠림이에요.';
    var showN = stock.all ? rows.length : Math.min(rows.length, 25);
    list.innerHTML = rows.slice(0, showN).map(function (r) {
      var b = bias(r.f, d.base), name = KRN[r.tk];
      var chg = r.chg == null ? '<span class="lq-st-c lq-flat">—</span>' :
        '<span class="lq-st-c ' + (r.chg > 0.005 ? 'lq-up' : r.chg < -0.005 ? 'lq-down' : 'lq-flat') + '">' + (r.chg > 0.005 ? '▲' : r.chg < -0.005 ? '▼' : '') + Math.abs(r.chg).toFixed(1) + '%</span>';
      return '<div class="lq-st">' +
        '<div class="lq-st-h"><span class="lq-st-n">' + esc(name || r.tk) + (name ? '<small>' + esc(r.tk) + '</small>' : '') + '</span>' +
          '<span class="lq-st-p">$' + px(r.mark) + '</span>' + chg + '</div>' +
        '<div class="lq-st-b"><span>미결제 ' + usd(r.oi) + '</span><span>펀딩 연 ' + pct(apr(r.f)) + '</span>' +
          '<span class="lq-tag ' + b + '">' + (b === 'L' ? '롱 쏠림' : b === 'S' ? '숏 쏠림' : '중립') + '</span>' +
          '<span>거래 ' + usd(r.vol) + '</span></div>' +
        '<div class="lq-oi"><i style="width:' + (maxOi ? Math.max(0.5, r.oi / maxOi * 100) : 0).toFixed(1) + '%"></i></div>' +
      '</div>';
    }).join('') + (showN < rows.length ? '<button class="lq-btn lq-more" type="button" data-act="more">' + (rows.length - showN) + '개 더 보기</button>' : '') ||
      '<div class="lq-empty">이 분류에 해당하는 종목이 없어요</div>';
  }

  // ═══ 열기 · 닫기 · 잠금 ═══
  var prevOverflow = '', openedAt = 0, prevToast = null;
  // 라이징타임 본 알림(RSI 경보 토스트, z-index 999)이 이 화면(10000) 뒤에 가려지지 않게, 열려 있는 동안만
  // 위로 올리고 이 화면의 상단 바(닫기·잠금) 아래에 놓음. 닫으면 원래대로 되돌림.
  function mainToasts(up) {
    var el = document.getElementById('toasts'); if (!el) return;
    if (up) {
      if (prevToast === null) prevToast = { z: el.style.zIndex, top: el.style.top };
      el.style.zIndex = '10030'; el.style.top = 'calc(env(safe-area-inset-top, 0px) + 76px)';
    } else if (prevToast !== null) {
      el.style.zIndex = prevToast.z; el.style.top = prevToast.top; prevToast = null;
    }
  }
  function open() {
    build();
    startCollect();
    okxMeta();
    if (st.open) return;
    st.open = true; root.hidden = false; openedAt = now();
    prevOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    mainToasts(true);
    renderSettings();
    setTab(cfg.tab);
    lastFeedTop = null;
    renderMain(); renderFeed();
  }
  function close() {
    if (!st.open) return;
    st.open = false; st.hi = -1;
    root.hidden = true;
    document.documentElement.style.overflow = prevOverflow;
    mainToasts(false);
    stockStop();
    if (!cfg.bg) stopCollect(); else saveState(true);
  }
  function lock() {
    close();
    stopCollect();
    if (window.RSTLiqGate) window.RSTLiqGate.lock();
  }

  window.RSTLiq = {
    open: open,
    close: close,
    lock: lock,
    start: function () { startCollect(); okxMeta(); },
    stop: stopCollect,
    _coin: coin
  };
})();
