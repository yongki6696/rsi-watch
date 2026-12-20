/* liq-collector · 라이징타임 청산 레이더용 24시간 수집 서버
   Cloudflare Worker + Durable Object(SQLite) 한 개. 처음 만들 때 아시아(apac)에 자리 잡아요 (지금 수집기는 싱가포르에 있어요).
   - 바이빗·OKX·비트겟: 공개 웹소켓으로 실시간 수신
   - 게이트: 공개 REST 청산 내역을 20초마다 조회 (서버가 잠깐 꺼져도 최대 1시간치를 다시 채움)
   - 바이낸스는 클라우드 서버 접속을 막아서 여기서는 못 모아요. 휴대폰이 켜져 있을 때 휴대폰이 직접 모아요.
   - 5분 칸 합계를 7일 보관 + 최근 청산 목록 + 큰 청산(알림용) 목록
   - 주식·ETF·원자재·외환 선물은 거래소가 붙인 분류로 골라서 빼고 코인만 모아요.
     비트겟은 종목 정보 주소가 Cloudflare 서버 접속을 막아서, 같은 종목을 바이빗·게이트·OKX가 어떻게 분류했는지로 가려요.
   - 청산 지도용: BTC 5분 가격(게이트, 안 되면 바이빗)과 BTC 미결제약정(OKX·바이빗·게이트 USDT 무기한)을 7일 보관.
     휴대폰이 이 기록으로 '어느 가격에 청산이 몰려 있는지'를 추정해서 그려요 (/v1/heat).
   데이터는 키를 가진 기기만 받을 수 있어요. 서버에는 키의 SHA-256 해시만 KEY_HASH 비밀값으로 들어 있어요.
   기존 라이징타임·최저가 레이더(price-radar)와는 따로 도는 별도 Worker 예요. */

const BKT = 5 * 60 * 1000;                 // 5분 칸
const KEEP = 7 * 24 * 3600 * 1000;         // 7일 보관
const ALARM_MS = 20000;                    // 20초마다 깨어나서 점검 (게이트 조회·저장·재연결)
const LIGHT_MS = 10000;                    // 10초마다 ping·끊김 확인
const FLUSH_MS = 60000;                    // 1분마다 저장
const PRUNE_MS = 10 * 60 * 1000;
const GATE_MS = 20000;
const WS_MAX_AGE = 15 * 60 * 1000;         // 웹소켓으로 늦게 온 청산은 15분까지만 받음 (OKX는 옛날 건을 다시 보내기도 함)
const GATE_MAX_AGE = 70 * 60 * 1000;       // 게이트는 다시 채운 내역이라 70분까지
const MEM_SPAN = 80 * 60 * 1000;           // 늦은 청산이 들어올 수 있는 칸은 메모리에 둠
const CAP_STORE = 40, CAP_LIVE = 60, REST = '_';
const MINS = [0, 10000, 100000, 1000000];
const FEED_CAP = [150, 200, 200, 200];
const ALERT_MIN = 250000, ALERT_KEEP = 2 * 3600 * 1000, ALERT_CAP = 300;
const XS = ['BY', 'OK', 'BG', 'GT'];
const WSX = ['BY', 'OK', 'BG'];
const DO_NAME = 'main';
const VERSION = 1;                         // 휴대폰이 확인하는 응답 형식 번호
const DATA_V = 3;                          // 저장 데이터 번호: 2부터 비코인 선물을 뺌, 3부터 비트겟도 셈 (번호가 바뀌면 처음 켜질 때 예전 기록을 한 번 비움)
const META_V = 3;                          // 종목 정보 저장 형식 번호 (3: 바이빗 전체 분류 + 게이트·OKX 종목표)
const XR_MS = 12 * 3600 * 1000;            // 게이트·OKX 종목표는 12시간마다 새로 (못 받으면 5분 뒤 다시)

// 청산 지도: BTC 5분 가격 + 미결제약정 기록
const HEAT_V = 1;                          // /v1/heat 응답 형식 번호
const HEAT_KEEP = 7 * 24 * 3600 * 1000;    // 7일 보관
const HEAT_GRACE = 70000;                  // 5분 칸이 바뀌고 70초 뒤에 미결제약정 조회 (OKX는 약 1분, 게이트는 약 2분 뒤에 그 칸을 내요)
const HEAT_PX_MS = 60000;                  // 가격은 1분마다 새로
const HEAT_RETRY = 60000;                  // 실패하면 1분 뒤부터 (연달아 실패하면 최대 10분 간격)
const HSRC = ['px', 'ok', 'bb', 'gt'];     // 가격 · OKX · 바이빗 · 게이트 미결제약정
const HMAX = { px: 1000, ok: 100, bb: 200, gt: 1000 };   // 거래소가 한 번에 주는 최대 칸 수
const HCOL = { px: ['po', 'ph', 'pl', 'pc'], ok: ['ok'], bb: ['bb'], gt: ['gt'] };

// 주식·ETF·원자재·외환·채권 선물은 '코인 청산'에서 뺌. 거래소가 붙인 분류 이름으로 고름
const TRADFI = /^(stocks?|etfs?|equit(y|ies)|commodit(y|ies)|metals?|forex|fx|ind(ex|ices)|bonds?|funds?|tradfi)$/i;
const ALWAYS_COIN = { PAXG: 1, XAUT: 1 };  // 금 토큰은 바이낸스·바이빗처럼 코인으로 셈

const EP = {
  bybitWs: ['https://stream.bybit.com/v5/public/linear'],
  bybitTickers: 'https://api.bybit.com/v5/market/tickers?category=linear',
  bybitInst: 'https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000',
  okxWs: ['https://ws.okx.com/ws/v5/public', 'https://ws.okx.com:8443/ws/v5/public'],
  okxInst: 'https://www.okx.com/api/v5/public/instruments?instType=SWAP&instId=',
  okxList: 'https://www.okx.com/api/v5/public/instruments?instType=SWAP',
  bitgetWs: ['https://ws.bitget.com/v3/ws/public'],
  gateLiq: 'https://api.gateio.ws/api/v4/futures/usdt/liq_orders',
  gateContract: 'https://api.gateio.ws/api/v4/futures/usdt/contracts/',
  gateList: 'https://api.gateio.ws/api/v4/futures/usdt/contracts',
  // 청산 지도 (BTC USDT 무기한, 5분)
  hmPxGt: 'https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=BTC_USDT&interval=5m',
  hmPxBb: 'https://api.bybit.com/v5/market/kline?category=linear&symbol=BTCUSDT&interval=5',
  hmOk: 'https://www.okx.com/api/v5/rubik/stat/contracts/open-interest-history?instId=BTC-USDT-SWAP&period=5m',
  hmBb: 'https://api.bybit.com/v5/market/open-interest?category=linear&symbol=BTCUSDT&intervalTime=5min',
  hmGt: 'https://api.gateio.ws/api/v4/futures/usdt/contract_stats?contract=BTC_USDT&interval=5m',
  trace: 'https://www.cloudflare.com/cdn-cgi/trace'
};

// 바이빗 심볼 목록을 못 받았을 때 쓰는 기본 목록
const BY_FALLBACK = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'BNBUSDT', 'ADAUSDT', 'SUIUSDT', 'LINKUSDT', 'AVAXUSDT',
  'LTCUSDT', 'DOTUSDT', 'TRXUSDT', 'BCHUSDT', 'TONUSDT', 'NEARUSDT', 'APTUSDT', 'ARBUSDT', 'OPUSDT', 'AAVEUSDT', 'UNIUSDT', 'ETCUSDT',
  'FILUSDT', 'ATOMUSDT', 'INJUSDT', 'SEIUSDT', 'TIAUSDT', 'WLDUSDT', 'ENAUSDT', 'ONDOUSDT', 'HYPEUSDT', 'TAOUSDT', 'FETUSDT',
  'RENDERUSDT', 'JUPUSDT', 'WIFUSDT', '1000PEPEUSDT', 'SHIB1000USDT', '1000BONKUSDT', 'TRUMPUSDT', 'FARTCOINUSDT', 'VIRTUALUSDT',
  'PENGUUSDT', 'XLMUSDT', 'HBARUSDT', 'ICPUSDT', 'CRVUSDT', 'LDOUSDT', 'ORDIUSDT', 'STXUSDT', 'EIGENUSDT', 'STRKUSDT', 'ZECUSDT',
  'ASTERUSDT', 'WLFIUSDT', 'BTCPERP', 'ETHPERP', 'SOLPERP'];

// ═══ 유틸 ═══
function parseJSON(s) { try { return s ? JSON.parse(s) : null; } catch (e) { return null; } }
function msgOf(e) { return String((e && e.message) || e).slice(0, 200); }
// 거래소마다 다른 심볼을 코인 이름으로 맞춤 (휴대폰 liq.js 와 같은 규칙)
function coin(sym) {
  let s = String(sym || '').toUpperCase();
  if (s.indexOf('-') > 0) s = s.split('-')[0];
  s = s.split('_')[0];
  s = s.replace(/(USDT|USDC|FDUSD|BUSD|USD|PERP)$/, '');
  s = s.replace(/^(1000000|100000|10000|1000|1M)(?=[A-Z])/, '');
  s = s.replace(/1000$/, '');
  return s || String(sym || '?');
}
// 비코인 선물인지: 거래소 분류가 비코인이어도 금 토큰은 코인으로 셈
function isTF(flag, sym) { return flag && !ALWAYS_COIN[coin(sym)] ? 1 : 0; }
// 저장해 둔 {종목: 0/1} 을 Map 으로 (값이 0/1 인 것만)
function flagMap(o) {
  const m = new Map();
  if (o && typeof o === 'object') for (const k in o) if (o[k] === 0 || o[k] === 1) m.set(k, o[k]);
  return m;
}
function count1(m) { let n = 0; for (const v of m.values()) if (v === 1) n++; return n; }
function round6(p) { return +(+p).toPrecision(6); }
function capCoins(c, max) {
  const ks = Object.keys(c).filter(k => k !== REST);
  if (ks.length <= max) return c;
  ks.sort((p, q) => (c[q][0] + c[q][1]) - (c[p][0] + c[p][1]));
  const out = {}, r = c[REST] ? c[REST].slice() : [0, 0, 0, 0];
  ks.forEach((k, i) => {
    const v = c[k];
    if (i < max) out[k] = v;
    else { r[0] += v[0]; r[1] += v[1]; r[2] += v[2]; r[3] += v[3]; }
  });
  out[REST] = r;
  return out;
}
function packC(c) { const o = {}; for (const k in c) { const v = c[k]; o[k] = [Math.round(v[0]), Math.round(v[1]), v[2], v[3]]; } return o; }
function packX(x) { const o = {}; for (const k in x) o[k] = [Math.round(x[k][0]), Math.round(x[k][1])]; return o; }
async function getJSON(url, ms) {
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), ms || 10000);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { Accept: 'application/json', 'User-Agent': 'liq-collector/1' } });
    const txt = await r.text();
    const j = parseJSON(txt);
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; e.body = j; throw e; }
    if (j === null) throw new Error('bad json');
    return j;
  } finally { clearTimeout(to); }
}

// ═══ 웹소켓 연결 (끊기면 자동 재연결) ═══
const BACKOFF = [1, 2, 5, 10, 20, 30, 60];
class Sock {
  constructor(col, x, h) {
    this.col = col; this.x = x; this.h = h; this.ui = 0;
    this.ws = null; this.state = 'idle'; this.subOK = false;
    this.last = 0; this.lastPing = 0; this.openedAt = 0; this.nextAt = 0; this.retry = 0;
    this.msgs = 0; this.opens = 0; this.closes = 0; this.lastClose = null; this.lastErr = ''; this.url = '';
    this.timer = null; this.attempt = 0; this.connStart = 0; this.covLast = 0;
  }
  urls() { return this.h.urls(this.col.ep); }
  healthy(now) { return this.state === 'open' && this.subOK && now - this.last < this.h.stale; }
  async connect() {
    if (this.ws || this.state === 'connecting') return;
    clearTimeout(this.timer); this.timer = null;
    const list = this.urls(), url = list[this.ui % list.length], attempt = ++this.attempt;
    this.state = 'connecting'; this.url = url; this.subOK = false; this.connStart = Date.now();
    let ws = null;
    try {
      const resp = await fetch(url, { headers: { Upgrade: 'websocket', 'User-Agent': 'liq-collector/1' } });
      ws = resp.webSocket;
      if (attempt !== this.attempt) { if (ws) { try { ws.accept(); ws.close(1000, 'late'); } catch (e) {} } return; }   // 시간 초과로 포기한 시도
      if (!ws) throw new Error('HTTP ' + resp.status);
      ws.accept();
    } catch (e) {
      if (attempt !== this.attempt) return;
      this.ui++;
      this.lastErr = msgOf(e);
      this.col.err(this.x, 'connect ' + this.lastErr);
      this.later();
      return;
    }
    const now = Date.now();
    this.ws = ws; this.state = 'open'; this.opens++;
    this.openedAt = now; this.last = now; this.lastPing = now;
    ws.addEventListener('message', ev => {
      if (this.ws !== ws) return;
      this.last = Date.now(); this.msgs++;
      const data = typeof ev.data === 'string' ? ev.data : '';
      if (!data) return;
      try { this.h.msg(this, data); } catch (e) { this.col.err(this.x, 'msg ' + msgOf(e)); }
    });
    ws.addEventListener('close', ev => this.gone(ws, ev.code, ev.reason));
    ws.addEventListener('error', ev => this.gone(ws, 1006, msgOf((ev && ev.message) || 'error')));
    try { if (this.h.open) this.h.open(this); } catch (e) { this.col.err(this.x, 'open ' + msgOf(e)); }
  }
  gone(ws, code, reason) {
    if (this.ws !== ws) return;
    this.ws = null; this.closes++; this.subOK = false;
    this.lastClose = { t: Date.now(), code: code, reason: String(reason || '').slice(0, 120) };
    if (Date.now() - this.openedAt < 15000) this.ui++;     // 열리자마자 끊기면 다음 주소로
    this.later();
  }
  later() {
    const d = BACKOFF[Math.min(this.retry++, BACKOFF.length - 1)] * 1000;
    this.state = 'wait'; this.nextAt = Date.now() + d;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { this.timer = null; if (this.state === 'wait') this.connect(); }, d);
  }
  kick(reason) {
    const ws = this.ws; this.ws = null; this.subOK = false;
    if (ws) { try { ws.close(1000, reason || 'restart'); } catch (e) {} }
    this.closes++;
    this.lastClose = { t: Date.now(), code: 0, reason: reason || 'restart' };
    this.later();
  }
  send(o) {
    if (!this.ws) return;
    try { this.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); } catch (e) { this.col.err(this.x, 'send ' + msgOf(e)); }
  }
  gotData() { if (!this.subOK) { this.subOK = true; this.retry = 0; } }
}

// 바이빗: allLiquidation.{심볼} (모든 청산을 0.5초마다). S가 Buy면 롱 포지션이 청산된 것
const H_BY = {
  urls: ep => ep.bybitWs, pingEvery: 20000, stale: 70000,
  open(s) {
    const ws = s.ws;
    s.col.bybitSyms().then(list => { if (s.ws === ws) bybitSubscribe(s, ws, list); });
  },
  ping(s) { s.send({ op: 'ping' }); },
  msg(s, data) {
    const m = JSON.parse(data);
    if (m.op === 'subscribe') { if (m.success === false) bybitRetry(s, m.req_id); else s.gotData(); return; }
    if (m.op === 'ping' || m.op === 'pong') return;
    if (!m.topic || m.topic.indexOf('allLiquidation.') !== 0) return;
    s.gotData();
    const arr = Array.isArray(m.data) ? m.data : (m.data ? [m.data] : []);
    for (const d of arr) {
      const v = +d.v, p = +d.p;
      if (!(v > 0 && p > 0)) continue;
      s.col.add('BY', d.s, d.S === 'Buy' ? 'L' : 'S', v * p, p, +d.T || +m.ts, null, s.col.byAll.get(d.s) === 1 ? 1 : 0);
    }
  }
};
function bybitSubscribe(s, ws, list) {
  if (!s.subs || s.subsWs !== ws) { s.subs = new Set(); s.subsWs = ws; s.batches = {}; s.rid = 0; }
  const todo = list.filter(x => !s.subs.has(x));
  let i = 0;
  const next = () => {
    if (s.ws !== ws) return;
    const chunk = todo.slice(i, i + 10);
    if (!chunk.length) return;
    const rid = 'b' + (++s.rid);
    s.batches[rid] = chunk;
    chunk.forEach(x => s.subs.add(x));
    s.send({ req_id: rid, op: 'subscribe', args: chunk.map(x => 'allLiquidation.' + x) });
    i += 10;
    setTimeout(next, 60);
  };
  next();
}
function bybitRetry(s, rid) {
  const chunk = s.batches && s.batches[rid];
  if (!chunk) return;
  delete s.batches[rid];
  if (chunk.length < 2) { s.subs && s.subs.delete(chunk[0]); s.bad = (s.bad || 0) + 1; return; }  // 없는 심볼
  chunk.forEach((x, k) => {
    const r = rid + '_' + k;
    s.batches[r] = [x];
    s.send({ req_id: r, op: 'subscribe', args: ['allLiquidation.' + x] });
  });
}

// OKX: liquidation-orders (SWAP 전체). 수량은 계약 수라서 계약 크기로 달러 환산
const H_OK = {
  urls: ep => ep.okxWs, pingEvery: 20000, stale: 70000,   // OKX는 30초 동안 조용하면 끊으니 20초마다 ping
  open(s) { s.send({ op: 'subscribe', args: [{ channel: 'liquidation-orders', instType: 'SWAP' }] }); },
  ping(s) { s.send('ping'); },
  msg(s, data) {
    if (data === 'pong') return;
    const m = JSON.parse(data);
    if (m.event === 'subscribe') { s.gotData(); return; }
    if (m.event === 'error') { s.col.err('OK', 'event ' + String(m.msg || m.code).slice(0, 120)); return; }
    if (!m.arg || m.arg.channel !== 'liquidation-orders' || !Array.isArray(m.data)) return;
    s.gotData();
    for (const g of m.data) for (const d of (g.details || [])) s.col.okxEvent(g.instId || '', d);
  }
};

// 비트겟(UTA v3): liquidation (USDT 선물 전체, 1초마다). amount 는 USDT 금액, side buy 가 롱 청산.
// 주식 등인지는 다른 거래소 분류로 가림 (bgTF)
const H_BG = {
  urls: ep => ep.bitgetWs, pingEvery: 25000, stale: 70000,
  open(s) { s.send({ op: 'subscribe', args: [{ instType: 'usdt-futures', topic: 'liquidation' }] }); },
  ping(s) { s.send('ping'); },
  msg(s, data) {
    if (data === 'pong') return;
    const m = JSON.parse(data);
    if (m.event === 'subscribe') { s.gotData(); return; }
    if (m.event === 'error') { s.col.err('BG', 'event ' + String(m.msg || m.code).slice(0, 120)); return; }
    if (!m.arg || m.arg.topic !== 'liquidation' || !Array.isArray(m.data)) return;
    s.gotData();
    for (const d of m.data) s.col.bgEvent(d, +m.ts);
  }
};

// ═══ 수집기 (Durable Object) ═══
export class Collector {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env; this.sql = ctx.storage.sql;
    this.ep = Object.assign({}, EP, parseJSON(env && env.ENDPOINTS) || {});   // ENDPOINTS 는 로컬 시험용
    this.mem = new Map();                 // 칸 시작시각 → { c: {코인: [롱$, 숏$, 롱건수, 숏건수]}, x: {거래소: [롱$, 숏$]}, m: 마지막 변경, d: 저장 필요 }
    this.cov = {}; this.stat = {};
    XS.forEach(x => { this.cov[x] = []; this.stat[x] = { n: 0, last: 0, old: 0, dup: 0, bad: 0, tf: 0, sample: null }; });
    this.feed = MINS.map(() => []);       // 최소 금액 단계별 최근 청산 [t, 거래소, 코인, L/S, $, 가격, 받은 시각]
    this.al = [];                         // 알림용 큰 청산 (25만 달러 이상, 2시간)
    this.seen = new Map();                // 중복 확인 (OKX·게이트): 키 → 청산 시각
    this.errs = [];
    // 종목 정보 (처음 보는 종목만 그때그때 조회): OKX [계약 크기, 인버스, 비코인] · 게이트 [계약 크기, 비코인]
    this.okm = {}; this.okPend = []; this.okWant = new Set();
    this.gtm = {}; this.gtPend = []; this.gtWant = new Set();
    // 분류표 (종목 → 비코인 0/1): 바이빗 전체 종목(구독 목록과 함께 12시간마다) · 게이트·OKX 전체 종목(12시간마다). 비트겟 분류에 씀
    this.bys = null; this.bysAt = 0; this.byAll = new Map();
    this.xr = null; this.xrAt = 0; this.xrNext = 0; this.xrDone = 0; this.ci = new Map();
    this.bgCls = new Map(); this.bgPend = [];   // 비트겟 종목별 판단 [비코인 0/1, 근거] · 분류표를 처음 받기 전에 온 청산
    this.refDirty = false;
    this.gate = { to: 0, at: 0, okAt: 0, fail: 0, err: '', rows: 0 };
    // 청산 지도 기록: 거래소별 가장 오래된·최근 칸, 지난 기록을 다 받았는지, 마지막 성공·오류
    this.heat = { first: {}, last: {}, done: {}, at: {}, tried: {}, err: {}, fails: {}, retry: {} };
    HSRC.forEach(s => { const H = this.heat; H.first[s] = 0; H.last[s] = 0; H.done[s] = false; H.at[s] = 0; H.tried[s] = 0; H.err[s] = ''; H.fails[s] = 0; H.retry[s] = 0; });
    this.lastFlush = 0; this.lastPrune = 0; this.started = Date.now(); this.colo = ''; this.coloAt = 0;
    this.metaDirty = false; this.iv = null; this.ticking = false;
    this.socks = { BY: new Sock(this, 'BY', H_BY), OK: new Sock(this, 'OK', H_OK), BG: new Sock(this, 'BG', H_BG) };
    ctx.blockConcurrencyWhile(async () => {
      this.init();
      if (!(await ctx.storage.getAlarm())) await ctx.storage.setAlarm(Date.now() + 2000);
    });
  }

  init() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS b (t INTEGER PRIMARY KEY, m INTEGER NOT NULL, j TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID');
    // 청산 지도: 5분 칸마다 OKX 가격(시가·고가·저가·종가)과 거래소별 BTC 미결제약정(BTC 개수)
    this.sql.exec('CREATE TABLE IF NOT EXISTS h (t INTEGER PRIMARY KEY, po REAL, ph REAL, pl REAL, pc REAL, ok REAL, bb REAL, gt REAL)');
    for (const s of HSRC) {
      const c = HCOL[s][HCOL[s].length - 1];
      const r = this.sql.exec('SELECT MIN(t) AS a, MAX(t) AS b FROM h WHERE ' + c + ' IS NOT NULL').one();
      this.heat.first[s] = (r && r.a) || 0; this.heat.last[s] = (r && r.b) || 0;
    }
    const kv = {};
    for (const r of this.sql.exec('SELECT k, v FROM kv')) kv[r.k] = r.v;
    let s = parseJSON(kv.st) || {};
    if (kv.st && s.dv !== DATA_V) {
      // 예전 형식 기록(비코인 선물이 섞여 있음)은 한 번 비우고 새로 모음
      this.sql.exec('DELETE FROM b');
      this.putKV('st', JSON.stringify({ v: VERSION, dv: DATA_V }));
      s = {};
    }
    const lim = Date.now() - KEEP;
    if (s.cov) XS.forEach(x => { this.cov[x] = (s.cov[x] || []).filter(iv => iv && iv[1] >= lim); });
    if (Array.isArray(s.feed)) this.feed = MINS.map((m, k) => Array.isArray(s.feed[k]) ? s.feed[k] : []);
    if (Array.isArray(s.al)) this.al = s.al;
    if (s.gate) this.gate.to = +s.gate.to || 0;
    if (Array.isArray(s.seen)) s.seen.forEach(a => { if (a && a[0]) this.seen.set(a[0], a[1]); });
    // 종목 정보는 형식이 맞는 것만 씀 (예전 형식은 다시 조회)
    const meta = (k, good) => {
      const o = parseJSON(kv[k]), r = {};
      if (o && o.v === META_V && o.m) for (const n in o.m) if (good(o.m[n])) r[n] = o.m[n];
      return r;
    };
    this.okm = meta('okm', a => Array.isArray(a) && a.length === 3);
    this.gtm = meta('gtm', a => Array.isArray(a) && a.length === 2);
    const by = parseJSON(kv.bys);
    if (by && by.v === META_V && Array.isArray(by.l) && by.l.length && by.all) {
      this.bys = by.l; this.bysAt = +by.t || 0; this.byAll = flagMap(by.all);
    }
    const xr = parseJSON(kv.xr);
    if (xr && xr.v === META_V) {
      const gt = flagMap(xr.gt), ok = flagMap(xr.ok);
      if (gt.size || ok.size) {                       // 하나만 있으면 쓰되 켜지자마자 다시 받음
        this.xr = { gt: gt, ok: ok };
        this.xrAt = +xr.t || 0;
        this.xrNext = gt.size && ok.size ? this.xrAt + XR_MS : 0;
      }
    }
    if (kv.bgm !== undefined) this.sql.exec("DELETE FROM kv WHERE k = 'bgm'");   // 예전 형식의 비트겟 조회 기록 (안 씀)
    this.buildCI();
    const from = Date.now() - MEM_SPAN - 2 * BKT;
    for (const r of this.sql.exec('SELECT t, m, j FROM b WHERE t >= ?', from)) {
      const a = parseJSON(r.j);
      if (a) this.mem.set(r.t, { c: a[0] || {}, x: a[1] || {}, m: r.m, d: false });
    }
  }

  err(where, msg) {
    this.errs.push([Date.now(), where, String(msg).slice(0, 200)]);
    if (this.errs.length > 30) this.errs.splice(0, this.errs.length - 30);
  }

  // 알람·타이머·연결이 살아 있는지 확인하고 없으면 시작
  async ensure() {
    if (!this.iv) this.iv = setInterval(() => this.light(), LIGHT_MS);
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + ALARM_MS);
    this.light();
  }

  light() {
    const now = Date.now();
    for (const x of WSX) {
      const s = this.socks[x];
      if (s.state === 'open') {
        if (now - s.lastPing >= s.h.pingEvery - 500) { s.lastPing = now; try { s.h.ping(s); } catch (e) {} }
        if (now - s.last > s.h.stale) s.kick('stale');
        else if (!s.subOK && now - s.openedAt > 30000) s.kick('no-subscribe');
      } else if (s.state === 'connecting' && now - s.connStart > 20000) {
        s.attempt++; s.ui++; s.lastErr = 'connect timeout'; this.err(x, 'connect timeout'); s.later();
      } else if (s.state === 'idle' || (s.state === 'wait' && now >= s.nextAt + 2000)) s.connect();
    }
  }

  // ═══ 청산 1건 반영 (tf: 비코인 선물이면 1 → 세지 않음) ═══
  add(x, sym, side, u, p, t, key, tf) {
    const st = this.stat[x];
    if (!side || !(u > 0) || !isFinite(u) || !(p > 0)) { st.bad++; return; }
    const r = Date.now();
    t = Math.round(+t);
    if (!(t > 0) || t > r + 60000) t = r;
    if (t > r) t = r;
    if (r - t > (x === 'GT' ? GATE_MAX_AGE : WS_MAX_AGE)) { st.old++; return; }
    if (key) {
      if (this.seen.has(key)) { st.dup++; return; }
      this.seen.set(key, t);
    }
    if (tf) { st.tf++; return; }
    const c = coin(sym), bt = Math.floor(t / BKT) * BKT, b = this.bucket(bt, r);
    const i = side === 'L' ? 0 : 1;
    const cc = b.c[c] || (b.c[c] = [0, 0, 0, 0]);
    cc[i] += u; cc[i + 2] += 1;
    const xx = b.x[x] || (b.x[x] = [0, 0]);
    xx[i] += u;
    b.m = r; b.d = true;
    st.n++; st.last = r;
    const ev = [t, x, c, side, Math.round(u), round6(p), r];
    st.sample = ev;
    for (let k = 0; k < MINS.length; k++) {
      if (u < MINS[k]) break;
      const f = this.feed[k];
      f.push(ev);
      if (f.length > FEED_CAP[k] + 50) f.splice(0, f.length - FEED_CAP[k]);
    }
    if (u >= ALERT_MIN) {
      this.al.push(ev);
      if (this.al.length > ALERT_CAP + 50) this.al.splice(0, this.al.length - ALERT_CAP);
    }
  }
  bucket(bt, now) {
    let b = this.mem.get(bt);
    if (b) return b;
    // 메모리에 없는 칸이 이미 저장돼 있으면 불러와서 이어 씀 (덮어쓰지 않게)
    const row = this.sql.exec('SELECT m, j FROM b WHERE t = ?', bt).toArray()[0];
    const a = row && parseJSON(row.j);
    b = a ? { c: a[0] || {}, x: a[1] || {}, m: row.m, d: false } : { c: {}, x: {}, m: now, d: true };
    this.mem.set(bt, b);
    return b;
  }

  // ═══ OKX: 계약 크기 (처음 보는 종목만 그때그때 조회) ═══
  okxEvent(inst, d) {
    const sz = +d.sz, p = +d.bkPx;
    if (!inst || !(sz > 0 && p > 0)) { this.stat.OK.bad++; return; }
    const mt = this.okm[inst];
    if (!mt) {
      if (this.okPend.length < 500) this.okPend.push([inst, d, Date.now()]);
      this.okWant.add(inst);
      return;
    }
    if (!mt[0]) { this.stat.OK.bad++; return; }        // 없는 종목
    const u = mt[1] ? sz * mt[0] : sz * mt[0] * p;     // 인버스: 계약당 달러, 리니어: 계약당 코인
    const side = d.side === 'sell' ? 'L' : d.side === 'buy' ? 'S' : (d.posSide === 'short' ? 'S' : d.posSide === 'long' ? 'L' : null);
    const key = 'OK|' + inst + '|' + d.ts + '|' + d.sz + '|' + d.bkPx + '|' + d.side;
    this.add('OK', inst, side, u, p, +d.ts, key, mt[2]);
  }
  async okxMeta() {
    if (!this.okWant.size) return;
    const want = [...this.okWant].slice(0, 6);
    await Promise.all(want.map(async inst => {
      try {
        const j = await getJSON(this.ep.okxInst + encodeURIComponent(inst), 8000);
        const r = j && Array.isArray(j.data) && j.data[0];
        // instCategory: 1 코인, 3 주식, 4 원자재, 5 외환, 6 채권
        if (r && r.instId === inst) this.okm[inst] = [(+r.ctVal || 0) * (+r.ctMult || 1), r.ctType === 'inverse' ? 1 : 0,
          isTF(!!r.instCategory && String(r.instCategory) !== '1', inst)];
        else if (j && j.code === '51001') this.okm[inst] = [0, 0, 0];
        else return;
        this.okWant.delete(inst); this.metaDirty = true;
      } catch (e) { this.err('OK', 'meta ' + inst + ' ' + msgOf(e)); }
    }));
    const q = this.okPend; this.okPend = [];
    for (const a of q) {
      if (this.okm[a[0]]) this.okxEvent(a[0], a[1]);
      else if (Date.now() - a[2] < WS_MAX_AGE) this.okPend.push(a);
    }
  }

  // ═══ 게이트: REST 청산 내역 ═══
  async gatePoll(now) {
    if (now - this.gate.at < GATE_MS - 3000) return;
    this.gate.at = now;
    const toS = Math.floor(now / 1000);
    let fromS = this.gate.to ? this.gate.to - 120 : toS - 600;    // 겹치게 조회하고 중복은 버림
    fromS = Math.max(fromS, toS - 3590);                          // 한 번에 1시간까지만 조회 가능
    let pageTo = toS, rows = 0;
    for (let page = 0; page < 4; page++) {
      const arr = await getJSON(this.ep.gateLiq + '?from=' + fromS + '&to=' + pageTo + '&limit=1000', 10000);
      if (!Array.isArray(arr)) throw new Error('format');
      for (const r of arr) this.gateRow(r, now);
      rows += arr.length;
      if (arr.length < 1000) break;
      let oldest = Infinity;
      for (const r of arr) if (+r.time < oldest) oldest = +r.time;
      if (!(oldest > fromS) || oldest >= pageTo) break;
      pageTo = oldest;
    }
    this.addCov('GT', fromS * 1000, toS * 1000);
    this.gate.to = toS; this.gate.okAt = now; this.gate.rows = rows; this.gate.err = '';
  }
  gateRow(r, now) {
    if (!r || !r.contract) return;
    const m = this.gtm[r.contract];
    if (m === undefined) {
      if (this.gtPend.length < 1000) this.gtPend.push([r, now]);
      this.gtWant.add(r.contract);
      return;
    }
    const size = +r.size, filled = Math.abs(size) - Math.abs(+r.left || 0), p = +r.fill_price || +r.order_price;
    if (!m[0] || !(filled > 0)) { this.stat.GT.bad++; return; }
    // size 가 양수면 롱 포지션이 청산된 것 (청산 주문은 매도)
    const key = 'GT|' + r.contract + '|' + r.time + '|' + r.size + '|' + r.fill_price + '|' + r.order_price;
    this.add('GT', r.contract, size > 0 ? 'L' : 'S', filled * m[0] * p, p, (+r.time) * 1000, key, m[1]);
  }
  async gateMeta() {
    if (!this.gtWant.size) return;
    const want = [...this.gtWant].slice(0, 6);
    await Promise.all(want.map(async name => {
      try {
        const j = await getJSON(this.ep.gateContract + encodeURIComponent(name), 8000);
        // contract_type: 코인은 빈 값, 그 밖에 stocks·indices·metals·forex·commodities
        if (j && j.name === name) this.gtm[name] = [+j.quanto_multiplier || 0, isTF(TRADFI.test(String(j.contract_type || '')), name)];
        else return;
      } catch (e) {
        if (e.status === 400 || e.status === 404) this.gtm[name] = [0, 0];
        else { this.err('GT', 'meta ' + name + ' ' + msgOf(e)); return; }
      }
      this.gtWant.delete(name); this.metaDirty = true;
    }));
    const q = this.gtPend; this.gtPend = [];
    for (const a of q) {
      if (this.gtm[a[0].contract] !== undefined) this.gateRow(a[0], a[1]);
      else if (Date.now() - (+a[0].time) * 1000 < GATE_MAX_AGE) this.gtPend.push(a);
    }
  }

  // ═══ 청산 지도: BTC 5분 가격 + 미결제약정 ═══
  // 가격은 1분마다, 미결제약정은 5분 칸이 바뀌고 70초 뒤에 받아요 (거래소가 그 칸을 아직 안 냈으면 1분마다 다시 봐요).
  // 비어 있는 지난 기록(7일까지)은 알람마다 거래소별로 한 쪽씩 채워요.
  async heatTick(now) {
    const H = this.heat, jobs = [];
    if (now >= H.retry.px && now - H.at.px >= HEAT_PX_MS - 1000) jobs.push(this.heatGet('px', 'new', now));
    const bnd = Math.floor((now - HEAT_GRACE) / BKT) * BKT;
    for (const s of ['ok', 'bb', 'gt']) {
      if (H.last[s] < bnd && now >= H.retry[s] && now - H.tried[s] >= HEAT_PX_MS - 1000) jobs.push(this.heatGet(s, 'new', now));
    }
    const want = now - HEAT_KEEP + BKT;
    for (const s of HSRC) if (!H.done[s] && H.first[s] && H.first[s] > want && now >= H.retry[s]) jobs.push(this.heatGet(s, 'old', now));
    if (jobs.length) await Promise.all(jobs);
  }
  // alt: 가격을 게이트 대신 바이빗에서 (OKX 봉 주소는 Cloudflare 서버에 자주 429를 줘서 안 써요)
  heatUrl(s, mode, n, edge, now, alt) {
    const e = this.ep, oldest = now - HEAT_KEEP;
    if (s === 'px') {
      const from = Math.max(oldest, edge - 1000 * BKT);
      if (alt) return e.hmPxBb + (mode === 'new' ? '&limit=' + n : '&limit=1000&start=' + from + '&end=' + (edge - 1));
      return e.hmPxGt + (mode === 'new' ? '&limit=' + n : '&from=' + Math.floor(from / 1000) + '&to=' + Math.floor((edge - BKT) / 1000));
    }
    if (mode === 'new') {
      if (s === 'ok') return e.hmOk + '&limit=' + n;
      if (s === 'bb') return e.hmBb + '&limit=' + n;
      return e.hmGt + '&limit=' + n;
    }
    // edge 보다 오래된 칸들 (OKX end 는 그 시각 '이전', 바이빗은 구간, 게이트는 from 부터 앞으로)
    if (s === 'ok') return e.hmOk + '&limit=100&end=' + edge;
    if (s === 'bb') return e.hmBb + '&limit=200&startTime=' + Math.max(oldest, edge - 200 * BKT) + '&endTime=' + (edge - 1);
    return e.hmGt + '&limit=1000&from=' + Math.floor(Math.max(oldest, edge - 999 * BKT) / 1000);
  }
  heatParse(s, j, alt) {
    const out = [];
    const bybit = () => { if (!j || j.retCode !== 0 || !j.result || !Array.isArray(j.result.list)) throw new Error('format ' + String((j && j.retMsg) || '').slice(0, 60)); return j.result.list; };
    if (s === 'px') {
      if (alt) {   // 바이빗 봉: [시작(ms), 시가, 고가, 저가, 종가, …] 새것부터
        for (const a of bybit()) if (Array.isArray(a)) { const v = [+a[1], +a[2], +a[3], +a[4]]; if (v.every(x => x > 0)) out.push([+a[0], v]); }
      } else {     // 게이트 봉: {t(초), o, h, l, c} 옛것부터
        if (!Array.isArray(j)) throw new Error('format');
        for (const a of j) { const v = a ? [+a.o, +a.h, +a.l, +a.c] : []; if (v.length && v.every(x => x > 0)) out.push([+a.t * 1000, v]); }
      }
    } else if (s === 'ok') {
      if (!j || String(j.code) !== '0' || !Array.isArray(j.data)) throw new Error('format ' + String((j && j.msg) || '').slice(0, 60));
      for (const a of j.data) if (Array.isArray(a) && +a[2] > 0) out.push([+a[0], [+a[2]]]);          // oiCcy: BTC 개수
    } else if (s === 'bb') {
      for (const a of bybit()) if (a && +a.openInterest > 0) out.push([+a.timestamp, [+a.openInterest]]);   // BTC 개수
    } else {
      if (!Array.isArray(j)) throw new Error('format');
      for (const a of j) {
        const m = +(a && a.mark_price), u = +(a && a.open_interest_usd);
        if (m > 0 && u > 0) out.push([+a.time * 1000, [u / m]]);  // 달러 → BTC 개수
      }
    }
    return out.filter(r => r[0] > 0 && r[0] % BKT === 0);
  }
  heatStore(s, rows, now, mode) {
    const H = this.heat, cols = HCOL[s], lim = now - HEAT_KEEP - BKT;
    const q = 'INSERT INTO h (t, ' + cols.join(', ') + ') VALUES (?' + ', ?'.repeat(cols.length) + ') ON CONFLICT(t) DO UPDATE SET ' +
      cols.map(c => c + ' = excluded.' + c).join(', ');
    // 이미 저장한 칸은 다시 쓰지 않아요 (저장 행 쓰기 한도 아끼기): 가격은 지금·직전 봉만 고쳐 쓰고, 미결제약정은 새 칸만
    const from = mode === 'new' && H.last[s] ? (s === 'px' ? H.last[s] - BKT : H.last[s] + 1) : -Infinity;
    const to = mode === 'old' && H.first[s] ? H.first[s] - 1 : Infinity;
    let n = 0;
    for (const r of rows) {
      const t = r[0];
      if (t < lim || t > now + BKT || t < from || t > to) continue;
      this.sql.exec(q, t, ...r[1].map(v => s === 'px' ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100));
      if (!H.first[s] || t < H.first[s]) H.first[s] = t;
      if (t > H.last[s]) H.last[s] = t;
      n++;
    }
    return n;
  }
  async heatGet(s, mode, now) {
    const H = this.heat;
    try {
      let n = 0;
      if (mode === 'new') {
        H.tried[s] = now;
        n = Math.max(3, Math.min(HMAX[s], H.last[s] ? Math.ceil((now - H.last[s]) / BKT) + 2 : HMAX[s]));
      }
      const before = H.first[s];
      let rows = null, err = null;
      for (const alt of s === 'px' ? [false, true] : [false]) {   // 가격: 게이트가 안 되면 바로 바이빗
        try { rows = this.heatParse(s, await getJSON(this.heatUrl(s, mode, n, H.first[s], now, alt), 12000), alt); H.pxAlt = alt; break; }
        catch (e) { err = err || e; if (s === 'px' && !alt) this.err('HM', 'px gate ' + msgOf(e)); }
      }
      if (!rows) throw err;
      this.heatStore(s, rows, now, mode);
      if (mode === 'old' && !(H.first[s] < before)) H.done[s] = true;     // 더 오래된 기록을 주지 않음 (정리할 때 다시 한 번 확인)
      H.at[s] = Date.now(); H.err[s] = ''; H.fails[s] = 0;
    } catch (e) {
      H.err[s] = msgOf(e); H.fails[s]++;
      H.retry[s] = Date.now() + Math.min(10, H.fails[s]) * HEAT_RETRY;
      this.err('HM', s + ' ' + H.err[s]);
    }
  }
  // 휴대폰이 받는 청산 지도 기록: since 이후 칸들 [시각, 시가, 고가, 저가, 종가, OKX, 바이빗, 게이트 미결제약정(BTC)]
  heatData(q) {
    const now = Date.now(), H = this.heat;
    const since = Math.max(now - HEAT_KEEP, +q.since || 0);
    const parts = [];
    for (const r of this.sql.exec('SELECT t, po, ph, pl, pc, ok, bb, gt FROM h WHERE t >= ? ORDER BY t', since)) {
      parts.push('[' + r.t + ',' + [r.po, r.ph, r.pl, r.pc, r.ok, r.bb, r.gt].map(v => v == null ? 'null' : String(v)).join(',') + ']');
    }
    const st = {};
    HSRC.forEach(s => { st[s] = { at: H.at[s], last: H.last[s], err: H.err[s] }; });
    return '{"v":' + HEAT_V + ',"now":' + now + ',"step":' + BKT + ',"st":' + JSON.stringify(st) + ',"r":[' + parts.join(',') + ']}';
  }

  // ═══ 비트겟: 코인인지 가리기 ═══
  // 비트겟의 종목 정보 주소(REST)는 Cloudflare 서버 접속을 막아서, 같은 종목을 다른 거래소가 어떻게 분류했는지로 판단해요.
  // 판단 순서: 금 토큰 → 코인 · 이름에 STOCK → 주식 · 바이빗 같은 심볼 → 게이트 X_USDT → OKX X-USDT-SWAP
  //           → 코인 이름이 같은 종목 (1000SATS ↔ SATS 처럼) → 어디에도 없으면 비코인으로 보고 뺌
  // 2026-12 비트겟 전체 925개로 맞춰 보니 918개(99.2%)가 맞고, 주식 1개가 코인으로 · 작은 코인 6개가 빠졌어요.
  bgReady() { return !!this.xr && !(this.bysLoading && !this.byAll.size); }   // 분류표를 처음 받는 중이면 잠깐 기다림
  bgEvent(d, ts) {
    const sym = String((d && d.symbol) || '');
    if (!sym) { this.stat.BG.bad++; return; }
    if (!this.bgReady()) { if (this.bgPend.length < 1000) this.bgPend.push([d, ts]); return; }
    this.add('BG', sym, d.side === 'buy' ? 'L' : d.side === 'sell' ? 'S' : null, +d.amount, +d.price, +d.ts || ts, null, this.bgTF(sym));
  }
  bgRelease() {
    if (!this.bgPend.length || !this.bgReady()) return;
    const q = this.bgPend; this.bgPend = [];
    for (const a of q) this.bgEvent(a[0], a[1]);        // 너무 늦은 건 add() 에서 old 로 버려짐
  }
  bgTF(sym) {
    let r = this.bgCls.get(sym);
    if (r) return r[0];
    const c = coin(sym), b = sym.replace(/USDT$/, ''), x = this.xr;
    if (ALWAYS_COIN[c]) r = [0, 'a'];
    else if (sym.indexOf('STOCK') >= 0) r = [1, 's'];
    else if (this.byAll.has(sym)) r = [this.byAll.get(sym), 'b'];
    else if (x.gt.has(b + '_USDT')) r = [x.gt.get(b + '_USDT'), 'g'];
    else if (x.ok.has(b + '-USDT-SWAP')) r = [x.ok.get(b + '-USDT-SWAP'), 'o'];
    else if (this.ci.has(c)) r = [this.ci.get(c), 'c'];
    else r = [1, 'u'];
    if (this.bgCls.size < 3000) this.bgCls.set(sym, r);
    return r[0];
  }
  // 코인 이름 → 비코인 0/1 (바이빗 → 게이트 → OKX 순서로 먼저 나온 것. 한 거래소 안에서 엇갈리면 비코인으로)
  buildCI() {
    const ci = new Map(), x = this.xr || { gt: new Map(), ok: new Map() };
    for (const m of [this.byAll, x.gt, x.ok]) {
      const one = new Map();
      for (const [k, v] of m) { const c = coin(k); one.set(c, (one.get(c) || 0) | v); }
      for (const [c, v] of one) if (!ci.has(c)) ci.set(c, v);
    }
    this.ci = ci; this.bgCls.clear();
  }
  // 게이트·OKX 전체 종목표 (12시간마다. 하나라도 못 받으면 5분 뒤 다시, 그동안은 있는 표로 판단)
  async xrefRefresh(now) {
    if (now < this.xrNext) return;
    this.xrNext = now + 5 * 60 * 1000;
    const load = async (x, url, rows, nameOf, flagOf) => {
      try {
        const arr = rows(await getJSON(url, 20000)), m = new Map();
        if (!Array.isArray(arr) || !arr.length) throw new Error('empty');
        for (const r of arr) { const n = r && nameOf(r); if (n) m.set(String(n), isTF(flagOf(r), String(n))); }
        return m;
      } catch (e) { this.err(x, 'list ' + msgOf(e)); return null; }
    };
    const [gt, ok] = await Promise.all([
      load('GT', this.ep.gateList, j => j, r => r.name, r => TRADFI.test(String(r.contract_type || ''))),
      // instCategory: 1 코인, 3 주식, 4 원자재, 5 외환, 6 채권
      load('OK', this.ep.okxList, j => j && j.data, r => r.instId, r => !!r.instCategory && String(r.instCategory) !== '1')
    ]);
    const old = this.xr || { gt: new Map(), ok: new Map() };
    this.xr = { gt: gt || old.gt, ok: ok || old.ok };       // 둘 다 실패해도 빈 표로 시작 (바이빗 표로만 판단, 저장은 안 함)
    if (gt && ok) { this.xrAt = now; this.xrNext = now + XR_MS; }
    if (gt || ok) this.refDirty = true;
    this.xrDone++;
    this.buildCI();
  }

  // ═══ 바이빗 심볼 목록 (코인만, 거래대금 상위 400개, 12시간마다 새로) ═══
  async bybitSyms() {
    if (this.bys && Date.now() - this.bysAt < 12 * 3600 * 1000) return this.bys;
    if (this.bysLoading) return this.bysLoading;
    this.bysLoading = (async () => {
      try {
        const [j, all] = await Promise.all([getJSON(this.ep.bybitTickers, 12000), this.bybitAll()]);
        const list = ((j && j.result && j.result.list) || [])
          .filter(r => r && r.symbol && +r.turnover24h > 0 && all.get(r.symbol) !== 1)
          .sort((a, b) => b.turnover24h - a.turnover24h)
          .slice(0, 400).map(r => r.symbol);
        if (!list.length) throw new Error('empty');
        this.bys = list; this.byAll = all; this.bysAt = Date.now(); this.refDirty = true;
        this.buildCI();
      } catch (e) {
        this.err('BY', 'symbols ' + msgOf(e));
        if (!this.bys) this.bys = BY_FALLBACK;
        this.bysAt = Date.now() - 11 * 3600 * 1000;   // 있던 목록을 그대로 쓰고 1시간 뒤 다시 시도
      }
      this.bysLoading = null;
      this.bgRelease();
      return this.bys;
    })();
    return this.bysLoading;
  }
  // 바이빗 전체 종목의 분류 → Map(심볼 → 비코인 0/1). symbolType: 코인은 빈 값·innovation, 그 밖에 stock·ETF·commodity·forex
  async bybitAll() {
    const all = new Map();
    let cursor = '';
    for (let page = 0; page < 5; page++) {
      const j = await getJSON(this.ep.bybitInst + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), 12000);
      const list = (j && j.result && j.result.list) || [];
      for (const r of list) if (r && r.symbol) all.set(String(r.symbol), isTF(TRADFI.test(String(r.symbolType || '')), String(r.symbol)));
      cursor = j && j.result && j.result.nextPageCursor;
      if (!cursor || !list.length) break;
    }
    if (!all.size) throw new Error('no instruments');
    return all;
  }

  // ═══ 수집 시간 기록 ═══
  addCov(x, s, e) {
    const arr = this.cov[x], last = arr[arr.length - 1];
    if (last && s <= last[1] + 2000) { if (e > last[1]) last[1] = e; }
    else arr.push([s, e]);
    if (arr.length > 600) arr.splice(0, arr.length - 600);
  }
  covTick(now) {
    for (const x of WSX) {
      const s = this.socks[x];
      if (!s.healthy(now)) { s.covLast = 0; continue; }
      const from = s.covLast && now - s.covLast < 3 * ALARM_MS ? s.covLast : Math.max(s.openedAt, now - ALARM_MS);
      this.addCov(x, from, now);
      s.covLast = now;
    }
  }

  // ═══ 주기 작업 (20초마다 알람) ═══
  async alarm() {
    try { await this.tick(); }
    catch (e) { this.err('alarm', msgOf(e)); }
    finally {
      try { await this.ctx.storage.setAlarm(Date.now() + ALARM_MS); } catch (e) { this.err('alarm', 'set ' + msgOf(e)); }
    }
  }
  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (!this.iv) this.iv = setInterval(() => this.light(), LIGHT_MS);
      let now = Date.now();
      this.light();
      this.covTick(now);
      if (this.bys && now - this.bysAt > 12 * 3600 * 1000 && this.socks.BY.state === 'open') {
        const ws = this.socks.BY.ws, list = await this.bybitSyms();
        if (this.socks.BY.ws === ws) bybitSubscribe(this.socks.BY, ws, list);   // 새로 생긴 심볼만 추가 구독
      }
      await this.okxMeta();
      await this.xrefRefresh(now);
      this.bgRelease();
      try { await this.gatePoll(now); }
      catch (e) { this.gate.fail++; this.gate.err = msgOf(e); this.err('GT', 'poll ' + this.gate.err); }
      await this.gateMeta();
      try { await this.heatTick(Date.now()); }
      catch (e) { this.err('HM', msgOf(e)); }
      if (!this.colo && now - this.coloAt > 3600 * 1000) await this.findColo();
      now = Date.now();
      if (now - this.lastFlush >= FLUSH_MS) this.flush(now);
      if (now - this.lastPrune >= PRUNE_MS) this.prune(now);
    } finally { this.ticking = false; }
  }
  async findColo() {
    this.coloAt = Date.now();
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(this.ep.trace, { signal: ctl.signal });
      const t = await r.text();
      const m = /(?:^|\n)colo=([A-Z]+)/.exec(t);
      if (m) this.colo = m[1];
    } catch (e) {} finally { clearTimeout(to); }
  }

  // ═══ 저장 ═══
  writeBucket(t, b) {
    this.sql.exec('INSERT INTO b (t, m, j) VALUES (?, ?, ?) ON CONFLICT(t) DO UPDATE SET m = excluded.m, j = excluded.j',
      t, b.m, JSON.stringify([packC(b.c), packX(b.x)]));
  }
  putKV(k, v) {
    this.sql.exec('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, v);
  }
  flush(now) {
    // 더는 늦은 청산이 들어올 수 없는 칸: 코인 수를 줄여 저장하고 메모리에서 뺌
    for (const [t, b] of this.mem) {
      if (t + BKT < now - MEM_SPAN) {
        b.c = capCoins(b.c, CAP_STORE);
        this.writeBucket(t, b);
        this.mem.delete(t);
      } else if (b.d) { this.writeBucket(t, b); b.d = false; }
    }
    const seen = [];
    const okLim = now - WS_MAX_AGE, gtLim = (this.gate.to - 300) * 1000;
    for (const [k, t] of this.seen) if (k.charCodeAt(0) === 79 ? t >= okLim : t >= gtLim) seen.push([k, t]);   // 'O'KX / 'G'ATE
    this.putKV('st', JSON.stringify({ v: VERSION, dv: DATA_V, cov: this.cov, feed: this.feed, al: this.al, gate: { to: this.gate.to }, seen: seen }));
    if (this.metaDirty) {
      this.metaDirty = false;
      this.putKV('okm', JSON.stringify({ v: META_V, m: this.okm }));
      this.putKV('gtm', JSON.stringify({ v: META_V, m: this.gtm }));
    }
    if (this.refDirty) {        // 분류표는 새로 받았을 때만 저장 (임시 기본 목록은 저장 안 함)
      this.refDirty = false;
      if (this.bys && this.bys !== BY_FALLBACK) this.putKV('bys', JSON.stringify({ v: META_V, t: this.bysAt, l: this.bys, all: Object.fromEntries(this.byAll) }));
      const x = this.xr;
      if (x && (x.gt.size || x.ok.size)) this.putKV('xr', JSON.stringify({ v: META_V, t: this.xrAt, gt: Object.fromEntries(x.gt), ok: Object.fromEntries(x.ok) }));
    }
    this.lastFlush = now;
  }
  prune(now) {
    this.lastPrune = now;
    const lim = now - KEEP;
    this.sql.exec('DELETE FROM b WHERE t < ?', lim - BKT);
    const hl = now - HEAT_KEEP - BKT;
    this.sql.exec('DELETE FROM h WHERE t < ?', hl);
    for (const s of HSRC) {
      this.heat.done[s] = false;     // 지난 기록을 못 받았던 거래소는 한 번 더 시도
      if (!this.heat.first[s] || this.heat.first[s] >= hl) continue;
      const r = this.sql.exec('SELECT MIN(t) AS a FROM h WHERE ' + HCOL[s][HCOL[s].length - 1] + ' IS NOT NULL').one();
      this.heat.first[s] = (r && r.a) || 0;
    }
    XS.forEach(x => {
      const arr = this.cov[x].filter(iv => iv[1] >= lim);
      if (arr.length && arr[0][0] < lim) arr[0][0] = lim;
      this.cov[x] = arr;
    });
    const al = now - ALERT_KEEP;
    this.al = this.al.filter(e => e[6] >= al);
    const sl = now - GATE_MAX_AGE - 10 * 60 * 1000;
    for (const [k, t] of this.seen) if (t < sl) this.seen.delete(k);
  }

  // ═══ 휴대폰 요청 ═══
  async fetch(req) {
    const path = new URL(req.url).pathname;
    let q = {};
    if (req.method === 'POST') q = parseJSON(await req.text()) || {};
    await this.ensure();
    if (path === '/ensure' || path === '/v1/start') return Response.json(this.status(false));
    if (path === '/v1/status') return Response.json(this.status(true));
    if (path === '/v1/data') return new Response(this.data(q), { headers: { 'Content-Type': 'application/json' } });
    if (path === '/v1/heat') return new Response(this.heatData(q), { headers: { 'Content-Type': 'application/json' } });
    return new Response('not found', { status: 404 });
  }

  xstate(now) {
    const o = {};
    for (const x of WSX) {
      const s = this.socks[x];
      o[x] = { s: s.healthy(now) ? 'open' : s.state === 'open' ? 'connecting' : s.state, last: this.stat[x].last,
        n: this.stat[x].n, retryAt: s.state === 'wait' ? s.nextAt : 0 };
    }
    const g = this.gate;
    o.GT = { s: g.okAt && now - g.okAt < 3 * GATE_MS + 5000 ? 'open' : g.okAt || g.fail ? 'wait' : 'connecting',
      last: this.stat.GT.last, n: this.stat.GT.n, retryAt: 0 };
    return o;
  }

  // 휴대폰이 받는 데이터. since 이후에 바뀐 5분 칸만, fsince 이후 받은 청산만, asince 이후 큰 청산만
  data(q) {
    const now = Date.now();
    const hours = Math.max(1, Math.min(168, +q.h || 24));
    const from = Math.floor((now - hours * 3600 * 1000) / BKT) * BKT;
    const since = Math.max(0, +q.since || 0), fsince = Math.max(0, +q.fsince || 0), asince = Math.max(0, +q.asince || 0);
    const parts = [];
    // 메모리에 있는 칸보다 오래된 칸만 저장소에서 읽음
    if (!since || since < now - MEM_SPAN) {
      for (const r of this.sql.exec('SELECT t, m, j FROM b WHERE t >= ? AND m >= ?', from, since)) {
        if (this.mem.has(r.t)) continue;
        parts.push('[' + r.t + ',' + r.m + ',' + r.j.slice(1));
      }
    }
    for (const [t, b] of this.mem) {
      if (t >= from && b.m >= since) parts.push(JSON.stringify([t, b.m, packC(capCoins(b.c, CAP_LIVE)), packX(b.x)]));
    }
    let tier = MINS.indexOf(+q.min);
    if (tier < 0) tier = 0;
    const feed = this.feed[tier].filter(e => e[6] > fsince).slice(-FEED_CAP[tier]);
    const al = this.al.filter(e => e[6] > asince);
    const cov = {};
    XS.forEach(x => { cov[x] = this.cov[x].filter(iv => iv[1] >= from); });
    return '{"v":' + VERSION + ',"now":' + now + ',"x":' + JSON.stringify(this.xstate(now)) + ',"cov":' + JSON.stringify(cov) +
      ',"b":[' + parts.join(',') + '],"f":' + JSON.stringify(feed) + ',"a":' + JSON.stringify(al) + '}';
  }

  status(full) {
    const now = Date.now(), o = { v: VERSION, now: now, started: this.started, colo: this.colo, x: this.xstate(now) };
    if (!full) return o;
    o.socks = {};
    for (const x of WSX) {
      const s = this.socks[x];
      o.socks[x] = { state: s.state, subOK: s.subOK, url: s.url, msgs: s.msgs, opens: s.opens, closes: s.closes, retry: s.retry,
        lastClose: s.lastClose, lastErr: s.lastErr, lastMsgAgo: s.last ? now - s.last : null, subs: s.subs ? s.subs.size : undefined, badSubs: s.bad };
    }
    o.stat = this.stat;
    o.gate = Object.assign({}, this.gate, { pend: this.gtPend.length, want: this.gtWant.size, metas: Object.keys(this.gtm).length });
    const nTF = m => Object.values(m).filter(v => Array.isArray(v) ? v[v.length - 1] : v).length;
    o.okx = { pend: this.okPend.length, want: this.okWant.size, metas: Object.keys(this.okm).length, tradfi: nTF(this.okm) };
    o.gate.tradfi = nTF(this.gtm);
    // 비트겟: 지금까지 본 종목의 판단 근거별 개수 (a 금 토큰 · s STOCK · b 바이빗 · g 게이트 · o OKX · c 같은 코인 이름 · u 모름→뺌)
    const src = {}, unknown = [];
    let bgTFn = 0;
    for (const [sym, r] of this.bgCls) { src[r[1]] = (src[r[1]] || 0) + 1; if (r[0]) bgTFn++; if (r[1] === 'u' && unknown.length < 40) unknown.push(sym); }
    o.bitget = { pend: this.bgPend.length, ready: this.bgReady(), syms: this.bgCls.size, tradfi: bgTFn, src: src, unknown: unknown };
    o.bybit = { syms: this.bys ? this.bys.length : 0, symsAge: this.bysAt ? now - this.bysAt : null, fallback: this.bys === BY_FALLBACK,
      all: this.byAll.size, tradfi: count1(this.byAll) };
    const xg = this.xr ? this.xr.gt : new Map(), xo = this.xr ? this.xr.ok : new Map();
    o.xref = { loaded: !!this.xr, done: this.xrDone, gate: xg.size, gateTF: count1(xg), okx: xo.size, okxTF: count1(xo), coins: this.ci.size,
      age: this.xrAt ? now - this.xrAt : null, next: this.xrNext - now };
    const H = this.heat;
    o.heat = { rows: this.sql.exec('SELECT COUNT(*) AS n FROM h').one().n, pxSrc: this.heat.pxAlt ? 'bybit' : 'gate' };
    HSRC.forEach(s => {
      o.heat[s] = { firstAgo: H.first[s] ? now - H.first[s] : null, lastAgo: H.last[s] ? now - H.last[s] : null, done: H.done[s],
        okAgo: H.at[s] ? now - H.at[s] : null, err: H.err[s], fails: H.fails[s] };
    });
    o.mem = this.mem.size; o.seen = this.seen.size;
    o.feed = this.feed.map(f => f.length); o.al = this.al.length;
    o.rows = this.sql.exec('SELECT COUNT(*) AS n FROM b').one().n;
    o.dbBytes = this.sql.databaseSize;
    o.errs = this.errs.slice(-15);
    return o;
  }
}

// ═══ 앞단 Worker: 키 확인 후 수집기로 전달 ═══
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' };
function reply(body, status, type) {
  return new Response(body, { status: status || 200, headers: Object.assign({ 'Content-Type': type || 'application/json', 'Cache-Control': 'no-store' }, CORS) });
}
async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function keyOK(k, env) {
  const want = String((env && env.KEY_HASH) || '').trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(want) || typeof k !== 'string' || !/^[0-9a-f]{64}$/.test(k)) return false;
  const a = new TextEncoder().encode(await sha256hex(k)), b = new TextEncoder().encode(want);
  return crypto.subtle.timingSafeEqual(a, b);
}
function stub(env) { return env.COL.get(env.COL.idFromName(DO_NAME), { locationHint: 'apac' }); }

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (req.method === 'GET' && url.pathname === '/') return reply('ok', 200, 'text/plain');
    const route = { '/v1/data': 1, '/v1/heat': 1, '/v1/status': 1, '/v1/start': 1 }[url.pathname];
    if (req.method !== 'POST' || !route) return reply('{"err":"not_found"}', 404);
    const text = await req.text();
    if (text.length > 4000) return reply('{"err":"too_big"}', 413);
    const q = parseJSON(text);
    if (!q || !(await keyOK(q.k, env))) return reply('{"err":"key"}', 401);
    delete q.k;
    try {
      const r = await stub(env).fetch('https://collector' + url.pathname, { method: 'POST', body: JSON.stringify(q) });
      return reply(r.body, r.status);
    } catch (e) {
      return reply(JSON.stringify({ err: 'collector', msg: msgOf(e) }), 503);
    }
  },
  // 10분마다 수집기가 살아 있는지 확인 (알람이 끊겨도 다시 살림)
  async scheduled(ev, env, ctx) {
    ctx.waitUntil(stub(env).fetch('https://collector/ensure', { method: 'POST', body: '{}' }).then(r => r.text()).catch(() => {}));
  }
};
