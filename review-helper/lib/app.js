// 리뷰 도우미 웹 서버: 화면(public/), API, 실시간 알림(SSE).
// 이 PC(localhost)에서 열면 바로 쓰고, 휴대폰 등 다른 기기는 6자리 PIN을 한 번 넣어야 쓸 수 있다.
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, PLATFORMS } from './store.js';
import { BrowserManager } from './browser.js';
import { JobRunner } from './jobs.js';
import { realPlatforms, demoPlatforms } from './platforms.js';
import { scanPlatform, postReview, saveDebug } from './automation.js';
import { buildDraft, TAGS, RATING_LABELS, OPPOSITE } from './draft.js';
import { aiDraft } from './ai.js';
import { startDemoSites } from './demo-sites.js';
import { sanitizeImage } from './images.js';
import { AppError, randomToken, randomName, firstLine, sleep } from './util.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

// 상품 사진은 쇼핑몰 이미지 서버(https)에서 바로 불러온다 (Referrer-Policy로 이 화면 주소는 보내지 않음).
const cspFor = (extraImg = '') => `default-src 'self'; img-src 'self' blob: data: https:${extraImg ? ` ${extraImg}` : ''}; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
const TAG_IDS = new Set(TAGS.map((t) => t.id));
const ITEM_ID_RE = /^(naver|coupang)-[a-z0-9]{1,13}$/;
const PHOTO_RE = /^[a-f0-9]{12}\.(jpg|png)$/;
const SHOT_RE = /^[a-f0-9]{16}\.jpg$/;

class HttpError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);
  }
}

export function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) out.push(a.address);
  }
  return out;
}

const isLoopback = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');

/** 주소창의 호스트가 localhost나 IP일 때만 받는다 (다른 사이트가 DNS를 바꿔 이 서버에 접근하는 것을 막음). */
function hostAllowed(hostHeader, extra) {
  if (!hostHeader) return false;
  let name;
  try { name = new URL(`http://${hostHeader}`).hostname.toLowerCase(); } catch { return false; }
  name = name.replace(/^\[|\]$/g, '');
  return name === 'localhost' || net.isIP(name) !== 0 || extra.includes(name);
}

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* 무시 */ }
  }
  return out;
}

/** PIN을 여러 번 틀리면 잠시 막는다 (기기별 5번, 전체 10분에 30번). */
class AuthLimiter {
  constructor() {
    this.byIp = new Map();
    this.recent = [];
  }

  check(ip) {
    const now = Date.now();
    this.recent = this.recent.filter((t) => now - t < 10 * 60e3);
    if (this.recent.length >= 30) return '잘못된 PIN이 너무 많이 들어왔어요. 10분 뒤에 다시 시도해 주세요.';
    const e = this.byIp.get(ip);
    if (e && e.until > now) return `PIN을 여러 번 틀렸어요. ${Math.ceil((e.until - now) / 60e3)}분 뒤에 다시 시도해 주세요.`;
    return null;
  }

  fail(ip) {
    const now = Date.now();
    this.recent.push(now);
    const e = this.byIp.get(ip) || { count: 0, until: 0 };
    e.count++;
    if (e.count >= 5) { e.count = 0; e.until = now + 10 * 60e3; }
    this.byIp.set(ip, e);
  }

  ok(ip) { this.byIp.delete(ip); }
}

function pruneDir(dir, keep) {
  try {
    const files = fs.readdirSync(dir).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(keep)) fs.rmSync(path.join(dir, f), { force: true, recursive: true });
  } catch { /* 무시 */ }
}

/**
 * @param {object} opts
 * @param {string} [opts.dataDir]       데이터 폴더 (기본: ./data)
 * @param {boolean} [opts.demo]         체험용 가짜 쇼핑몰로 실행
 * @param {number} [opts.port]          0이면 빈 포트
 * @param {string} [opts.host]          '0.0.0.0'이면 휴대폰에서도 접속 가능 (PIN 필요)
 * @param {boolean} [opts.trustLoopback] 이 PC에서 온 요청은 PIN 없이 허용 (테스트에서만 끔)
 * @param {string[]} [opts.allowedHosts] localhost·IP 말고 허용할 호스트 이름
 * @param {string} [opts.browserPath]   브라우저 경로 강제 (설정보다 우선)
 * @param {string[]} [opts.browserArgs] 브라우저에 더 넘길 옵션
 * @param {object} [opts.platforms]     사이트 정보 바꾸기 (테스트용)
 * @param {object} [opts.demoSites]     이미 띄운 가짜 쇼핑몰 (테스트용)
 * @param {object} [opts.aiClient]      가짜 AI 클라이언트 (테스트용)
 * @param {number} [opts.idleDetachMs]  작업이 다 끝나고 이만큼 지나면 브라우저 연결을 끊는다
 * @param {number[]} [opts.batchGapMs]  한 번에 등록할 때 상품 사이에 쉬는 시간 [최소, 최대] (ms)
 */
export async function createApp(opts = {}) {
  const {
    dataDir = path.join(ROOT, 'data'),
    demo = false,
    port = 3100,
    host = '0.0.0.0',
    trustLoopback = true,
    allowedHosts = [],
    browserPath = '',
    browserArgs = [],
    platforms: platformsOverride = null,
    demoSites: injectedDemo = null,
    aiClient = null,
    idleDetachMs = 4000,
    batchGapMs = [3000, 6000],
    log = (...a) => console.log(...a),
  } = opts;

  // ---------- 데이터 폴더 ----------
  const base = demo ? path.join(dataDir, 'demo') : dataDir;
  const dirs = {
    photos: path.join(base, 'photos'),
    shots: path.join(base, 'shots'),
    debug: path.join(base, 'debug'),
    profile: path.join(base, 'browser-profile'),
  };
  if (demo) {
    for (const p of [path.join(base, 'db.json'), dirs.photos, dirs.shots]) fs.rmSync(p, { recursive: true, force: true });
  }
  fs.mkdirSync(base, { recursive: true });
  const store = new Store(path.join(base, 'db.json')).load();
  if (demo) store.updateSettings({ scanCoupang: true }); // 체험 모드는 두 쇼핑몰을 다 보여 준다
  cleanupPhotos();

  let demoSites = injectedDemo;
  let ownDemo = false;
  if (demo && !demoSites) { demoSites = await startDemoSites(); ownDemo = true; }
  const P = platformsOverride || (demoSites ? demoPlatforms(demoSites.url) : realPlatforms());
  const CSP_VALUE = cspFor(demoSites ? demoSites.url : '');

  // ---------- 실시간 알림 ----------
  const clients = new Set();
  const broadcast = (type, data) => {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };
  const ping = setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000);
  ping.unref();
  const emitItem = (id) => { const it = store.getItem(id); if (it) broadcast('item', it); };

  const browser = new BrowserManager({
    profileDir: dirs.profile,
    getBrowserPath: () => browserPath || store.settings.browserPath,
    extraArgs: browserArgs,
    onChange: () => broadcast('browser', browser.status()),
  });
  // 작업이 다 끝나면 잠시 뒤 브라우저 연결을 끊는다 (크롬은 켜 둔 채로).
  // 사용자가 그 창을 직접 쓰는 동안(로그인 등)에는 자동 조작 연결이 붙어 있지 않게 하려는 것.
  let idleTimer = null;
  const jobs = new JobRunner({
    onChange: (job) => {
      broadcast('job', jobs.view(job));
      if (['done', 'failed', 'canceled'].includes(job.state) && !jobs.hasActive()) {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => { if (!jobs.hasActive()) browser.detach().catch(() => {}); }, idleDetachMs);
        idleTimer.unref();
      }
    },
    saveShot: (job, buf) => saveShot(buf),
  });
  const limiter = new AuthLimiter();

  function saveShot(buf) {
    if (!buf) return null;
    fs.mkdirSync(dirs.shots, { recursive: true });
    const name = `${randomName(16)}.jpg`;
    fs.writeFileSync(path.join(dirs.shots, name), buf);
    pruneDir(dirs.shots, 30);
    return name;
  }

  /** 없어진 항목의 사진, 등록한 지 7일 지난 항목의 사진은 지운다. */
  function cleanupPhotos() {
    let names = [];
    try { names = fs.readdirSync(dirs.photos); } catch { return; }
    for (const id of names) {
      const it = store.getItem(id);
      const old = it && it.status === 'done' && it.postedAt && Date.now() - it.postedAt > 7 * 864e5;
      if (!it || old) {
        fs.rmSync(path.join(dirs.photos, id), { recursive: true, force: true });
        if (it) store.updateItem(id, { draft: { photos: [] } });
      }
    }
  }

  const platformOf = (id) => {
    if (!PLATFORMS.includes(id)) throw new HttpError(400, '네이버나 쿠팡 중에서 골라 주세요.');
    return P[id];
  };

  // ---------- 작업: 작성할 리뷰 찾기 ----------
  function startScan(pid, mode) {
    const platform = P[pid];
    const title = mode === 'current' ? `${platform.label} 지금 화면에서 찾기` : `${platform.label} 작성할 리뷰 찾기`;
    return jobs.add('scan', { platform: pid, title }, async (job, ctl) => {
      try {
        const r = await scanPlatform({ browser, platform, settings: store.settings, learned: store.data.learned[pid], mode, step: ctl.step });
        const res = store.applyScan(pid, r.targets, r.listUrl, { markGone: mode !== 'current' });
        if (r.targets.length || mode !== 'current') store.setLearned(pid, r.listUrl);
        broadcast('items', { items: store.items(), scans: store.data.scans });
        if (!res.total) return `${platform.label}: 지금 작성할 리뷰가 없어요.`;
        return `${platform.label}: 작성할 리뷰 ${res.total}개를 찾았어요${res.added ? ` (새로 ${res.added}개)` : ''}.`;
      } catch (e) {
        if (!['need_login', 'canceled', 'blocked'].includes(e.code)) await saveDebug(browser, dirs.debug, `scan-${pid}`);
        if (!e.platform) e.platform = pid;
        throw e;
      }
    });
  }

  // ---------- 작업: 리뷰 올리기 ----------
  /**
   * @param {string} itemId
   * @param {object|Function} review  {rating, text, summary}, 또는 작업 차례가 왔을 때 글을 만드는 함수 (한 번에 등록)
   * @param {{batch?:{started:number, stopped:string}, unattended?:boolean}} [opts]
   *   batch: 한 번에 등록하는 묶음. 상품 사이에 잠깐 쉬고, 로그인이 풀리거나 막히면 남은 상품은 멈춘다.
   *   unattended: 사용자 확인이 필요한 상품은 기다리지 않고 남겨 둔다 (automation.js 참고).
   */
  function startPost(itemId, review, { batch = null, unattended = false } = {}) {
    const first = store.getItem(itemId);
    return jobs.add('post', { itemId, platform: first.platform, title: first.name || '이름 모를 상품' }, async (job, ctl) => {
      if (batch) {
        if (batch.stopped) throw new AppError('canceled', batch.stopped);
        if (batch.started++ > 0) {
          // 사이트에 부담을 덜 주도록, 사람이 하나씩 올리는 정도의 간격을 둔다.
          ctl.step('다음 리뷰 준비 중');
          const [lo, hi] = batchGapMs;
          await sleep(lo + Math.random() * Math.max(0, hi - lo));
        }
      }
      if (ctl.canceled) throw new AppError('canceled', '취소했어요.');
      const it = store.getItem(itemId);
      if (!it) throw new AppError('item_gone', '이 상품이 목록에서 지워졌어요.');
      const platform = P[it.platform];
      const photos = (it.draft.photos || []).map((n) => path.join(dirs.photos, it.id, n)).filter((f) => fs.existsSync(f));
      store.updateItem(it.id, { status: 'posting', error: '' });
      emitItem(it.id);
      let rev = typeof review === 'function' ? null : review;
      try {
        if (!rev) rev = await review(it, ctl);
        const r = await postReview({ browser, platform, item: it, review: { ...rev, photos }, settings: store.settings, ctl, unattended });
        store.updateItem(it.id, { status: 'done', postedAt: Date.now(), how: r.how, error: '' });
        store.addHistory({
          platform: it.platform, itemId: it.id, name: it.name, rating: rev.rating, text: rev.text, summary: rev.summary,
          photos: photos.length, how: r.how, result: 'done', message: String(r.message || '').slice(0, 200),
        });
        return r.how === 'auto' ? `리뷰를 올렸어요: ${it.name}` : `직접 마무리한 것으로 기록했어요: ${it.name}`;
      } catch (e) {
        // 남은 상품도 똑같이 안 될 문제(로그인 풀림, 접속 막힘, 브라우저 문제)면 나머지는 멈춘다.
        const stopWhy = {
          need_login: `앞 상품에서 ${platform.label} 로그인이 필요해서 멈췄어요. 로그인한 뒤 [한 번에 등록]을 다시 눌러 주세요.`,
          blocked: `앞 상품에서 ${platform.label}이(가) 자동 접속을 막아서 멈췄어요.`,
          browser: '앞 상품에서 브라우저를 열지 못해서 멈췄어요.',
        }[e.code];
        if (batch && stopWhy) batch.stopped = stopWhy;
        if (e.code === 'canceled') {
          store.updateItem(it.id, { status: 'pending', error: '' });
        } else {
          store.updateItem(it.id, { status: e.code === 'item_gone' ? 'gone' : 'error', error: firstLine(e) });
          store.addHistory({ platform: it.platform, itemId: it.id, name: it.name, rating: rev ? rev.rating : it.draft.rating, result: 'failed', message: firstLine(e) });
          if (!['need_login', 'blocked', 'item_gone'].includes(e.code)) await saveDebug(browser, dirs.debug, `post-${it.platform}`);
        }
        if (!e.platform) e.platform = it.platform;
        throw e;
      } finally {
        emitItem(it.id);
      }
    });
  }

  /** 한 번에 등록: 고른 별점(과 리뷰 쓰기 창에서 골라 둔 느낌·한마디)만으로 글을 만든다. */
  async function writeForBatch(it, rating, ctl) {
    const tags = (it.draft.tags || []).filter((t) => TAG_IDS.has(t));
    const memo = it.draft.memo || '';
    let out = null;
    if (store.settings.useAI) {
      ctl.step('AI로 리뷰 글 만드는 중');
      try {
        out = await aiDraft({ name: it.name, option: it.option, rating, tags, memo }, { model: store.settings.aiModel, client: aiClient || undefined });
      } catch { /* 안 되면 기본 문장으로 */ }
    }
    // 상품마다 다른 시드를 써서 여러 개를 올려도 글이 똑같지 않게 한다.
    if (!out) out = buildDraft({ rating, tags, memo, seed: Date.now() + Math.floor(Math.random() * 1e6) });
    store.updateItem(it.id, { draft: { rating, text: out.text, summary: out.summary } });
    emitItem(it.id);
    return { rating, text: out.text, summary: out.summary };
  }

  // ---------- 문장 만들기 ----------
  async function makeDraft(it, body) {
    const rating = Math.round(Number(body.rating));
    if (!(rating >= 1 && rating <= 5)) throw new HttpError(400, '별점을 먼저 골라 주세요.');
    const tags = Array.isArray(body.tags) ? body.tags.map(String).filter((t) => TAG_IDS.has(t)) : [];
    const memo = String(body.memo || '').slice(0, 300);
    store.updateItem(it.id, { draft: { rating, tags, memo } });
    let out = null;
    let source = 'template';
    let notice = '';
    if (body.useAI) {
      try {
        out = await aiDraft({ name: it.name, option: it.option, rating, tags, memo }, { model: store.settings.aiModel, client: aiClient || undefined });
        source = 'ai';
      } catch (e) {
        notice = `${firstLine(e)} 그래서 기본 문장으로 만들었어요.`;
      }
    }
    if (!out) out = buildDraft({ rating, tags, memo, seed: Number(body.seed) || Date.now() });
    store.updateItem(it.id, { draft: { text: out.text, summary: out.summary } });
    emitItem(it.id);
    return { text: out.text, summary: out.summary, source, notice };
  }

  // ---------- 사진 ----------
  function readBody(req, limit) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > limit) { reject(new HttpError(413, '파일이 너무 커요.')); req.destroy(); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  async function readJson(req) {
    if (!/^application\/json/i.test(req.headers['content-type'] || '')) throw new HttpError(415, 'JSON 요청만 받아요.');
    const buf = await readBody(req, 1024 * 1024);
    if (!buf.length) return {};
    try { return JSON.parse(buf.toString('utf8')); } catch { throw new HttpError(400, 'JSON 형식이 올바르지 않아요.'); }
  }

  async function addPhoto(req, it) {
    if (!/^image\//i.test(req.headers['content-type'] || '')) throw new HttpError(415, '사진 파일만 올릴 수 있어요.');
    if (it.draft.photos.length >= 10) throw new HttpError(400, '사진은 10장까지 올릴 수 있어요.');
    const raw = await readBody(req, 15 * 1024 * 1024);
    let clean;
    try { clean = sanitizeImage(raw); } catch (e) { throw new HttpError(400, e.message); }
    const cur = store.getItem(it.id);
    if (!cur) throw new HttpError(404, '없는 항목이에요.');
    if (cur.draft.photos.length >= 10) throw new HttpError(400, '사진은 10장까지 올릴 수 있어요.');
    const dir = path.join(dirs.photos, it.id);
    fs.mkdirSync(dir, { recursive: true });
    const name = `${randomName(12)}.${clean.ext}`;
    fs.writeFileSync(path.join(dir, name), clean.buf);
    store.updateItem(it.id, { draft: { photos: [...cur.draft.photos, name] } });
    emitItem(it.id);
    return { name };
  }

  function removePhoto(it, name) {
    if (!PHOTO_RE.test(name)) throw new HttpError(400, '잘못된 사진 이름이에요.');
    store.updateItem(it.id, { draft: { photos: it.draft.photos.filter((n) => n !== name) } });
    fs.rmSync(path.join(dirs.photos, it.id, name), { force: true });
    emitItem(it.id);
  }

  // ---------- 화면에 보낼 상태 ----------
  const urlsForPhone = () => lanAddresses().map((ip) => `http://${ip}:${server.address().port}`);
  const isLocal = (req) => trustLoopback && isLoopback(req);

  function state(req) {
    const local = isLocal(req);
    return {
      version: VERSION,
      demo: Boolean(demo),
      local,
      serverTime: Date.now(),
      settings: store.settings,
      items: store.items(),
      jobs: jobs.list(),
      browser: browser.status(),
      scans: store.data.scans,
      platforms: PLATFORMS.map((id) => ({ id, label: P[id].label })),
      tags: TAGS.map(({ id, group, label }) => ({ id, group, label, opp: OPPOSITE.get(id) || null })),
      ratingLabels: RATING_LABELS,
      phone: local ? { urls: host === '0.0.0.0' || host === '::' ? urlsForPhone() : [], pin: store.pin } : null,
      historyCount: store.data.history.length,
    };
  }

  // ---------- HTTP ----------
  function send(res, status, body, headers = {}) {
    const isObj = body !== null && typeof body === 'object' && !Buffer.isBuffer(body);
    res.writeHead(status, {
      'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      ...headers,
    });
    res.end(isObj ? JSON.stringify(body) : body);
  }

  function sendFile(req, res, file, type, cache = 'no-store') {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) return send(res, 404, { error: '파일이 없어요.' });
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': cache });
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
      return undefined;
    });
  }

  function serveStatic(req, res, pathname) {
    let rel;
    try { rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, ''); } catch { return send(res, 400, 'bad request'); }
    const file = path.resolve(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'forbidden');
    const ext = path.extname(file);
    if (!MIME[ext]) return send(res, 404, 'not found');
    return sendFile(req, res, file, MIME[ext], 'no-cache');
  }

  function checkMutation(req) {
    // 다른 사이트가 이 서버를 몰래 조작하지 못하게: 화면이 붙이는 머리글이 있어야 하고, 출처가 같아야 한다.
    if (req.headers['x-rh'] !== '1') throw new HttpError(403, '허용되지 않은 요청이에요.');
    const origin = req.headers.origin;
    if (origin) {
      let h;
      try { h = new URL(origin).host; } catch { throw new HttpError(403, '허용되지 않은 요청이에요.'); }
      if (h !== req.headers.host) throw new HttpError(403, '허용되지 않은 요청이에요.');
    }
  }

  function trusted(req) {
    if (isLocal(req)) return true;
    return store.hasToken(parseCookies(req.headers.cookie).rh_token);
  }

  async function api(req, res, url) {
    const p = url.pathname;
    const m = req.method;
    const mutating = m !== 'GET' && m !== 'HEAD';
    if (mutating) checkMutation(req);

    if (m === 'POST' && p === '/api/auth') {
      const ip = req.socket.remoteAddress || '?';
      const blocked = limiter.check(ip);
      if (blocked) throw new HttpError(429, blocked);
      const body = await readJson(req);
      const pin = String(body.pin || '').replace(/\D/g, '');
      const ok = pin.length === 6 && crypto.timingSafeEqual(Buffer.from(pin), Buffer.from(store.pin));
      if (!ok) {
        limiter.fail(ip);
        throw new HttpError(401, 'PIN이 맞지 않아요. PC 화면의 설정에 나온 6자리 숫자를 넣어 주세요.', { needPin: true });
      }
      limiter.ok(ip);
      const token = randomToken();
      store.addToken(token);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `rh_token=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000` });
    }

    if (!trusted(req)) throw new HttpError(401, 'PIN을 넣어 주세요.', { needPin: true });

    if (m === 'GET' && p === '/api/state') return send(res, 200, state(req));

    if (m === 'GET' && p === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write('retry: 3000\n\n');
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return undefined;
    }

    if (m === 'POST' && p === '/api/scan') {
      const body = await readJson(req);
      const mode = body.mode === 'current' ? 'current' : 'auto';
      // 쿠팡은 설정에서 "쿠팡도 찾기"를 켰을 때만 같이 찾는다 (기본은 네이버만).
      const list = body.platform === 'all'
        ? PLATFORMS.filter((pid) => pid !== 'coupang' || store.settings.scanCoupang)
        : [platformOf(body.platform).id];
      const started = list.map((pid) => jobs.view(startScan(pid, mode)));
      return send(res, 202, { jobs: started });
    }

    if (m === 'POST' && p === '/api/login') {
      const body = await readJson(req);
      const platform = platformOf(body.platform);
      if (jobs.hasActive()) throw new HttpError(409, '지금 다른 작업을 하는 중이에요. 작업이 끝난 뒤에 다시 눌러 주세요.');
      // 로그인은 사용자가 직접 하므로 자동 조작 연결 없이 연다 (openPlain·focusTab이 연결을 끊고 연다).
      if (platform.resetOnLogin) {
        await browser.clearSite(platform.resetOnLogin);
        await browser.openPlain(platform.loginEntryUrl || platform.loginUrl);
      } else {
        // 목록을 찾다가 로그인 화면으로 넘어간 탭이 있으면, 새 탭을 또 열지 않고 그 탭을 보여 준다.
        const open = (await browser.listTabs()).find((t) => platform.isLoginUrl(t.url));
        if (!(open && await browser.focusTab(open.id))) await browser.openPlain(platform.loginEntryUrl || platform.loginUrl);
      }
      return send(res, 200, { ok: true, message: platform.loginHelp || '' });
    }

    // 한 번에 등록: [{id, rating}] 목록을 받아 차례로 올린다. 글은 차례가 왔을 때 별점에 맞춰 만든다.
    if (m === 'POST' && p === '/api/batch-post') {
      const body = await readJson(req);
      const list = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
      const batch = { started: 0, stopped: '' };
      const started = [];
      for (const entry of list) {
        const id = String((entry && entry.id) || '');
        const rating = Math.round(Number(entry && entry.rating));
        const it = ITEM_ID_RE.test(id) ? store.getItem(id) : null;
        if (!it || !(rating >= 1 && rating <= 5)) continue;
        if (jobs.busyWith(it.id) || !['pending', 'error'].includes(it.status)) continue;
        const d = it.draft || {};
        // 리뷰 쓰기 창에서 같은 별점으로 글을 써 둔 상품은 그 글을 그대로 쓴다.
        const keep = d.rating === rating && String(d.text || '').trim().length >= 10;
        store.updateItem(it.id, { draft: { rating }, error: '' });
        emitItem(it.id);
        const prepare = keep
          ? async (cur) => ({ rating, text: String(cur.draft.text).trim(), summary: cur.draft.summary || '' })
          : async (cur, ctl) => writeForBatch(cur, rating, ctl);
        started.push(jobs.view(startPost(it.id, prepare, { batch, unattended: true })));
      }
      if (!started.length) throw new HttpError(400, '올릴 수 있는 상품이 없어요. 목록을 새로 고친 뒤 다시 골라 주세요.');
      return send(res, 202, { jobs: started, skipped: list.length - started.length });
    }

    if (m === 'POST' && p === '/api/jobs/cancel-posts') {
      let n = 0;
      for (const j of [...jobs.jobs]) if (j.type === 'post' && jobs.cancel(j.id)) n++;
      return send(res, 200, { ok: true, canceled: n });
    }

    if (m === 'POST' && p === '/api/browser/show') {
      await browser.show();
      return send(res, 200, { ok: true });
    }

    if (m === 'PUT' && p === '/api/settings') {
      const body = await readJson(req);
      const s = store.updateSettings(body);
      broadcast('settings', s);
      return send(res, 200, { settings: s });
    }

    if (m === 'POST' && p === '/api/pin/reset') {
      if (!isLocal(req)) throw new HttpError(403, 'PIN은 PC에서만 바꿀 수 있어요.');
      return send(res, 200, { pin: store.resetPin() });
    }

    if (p === '/api/history') {
      if (m === 'GET') return send(res, 200, { history: store.data.history.slice().reverse() });
      if (m === 'DELETE') { store.clearHistory(); return send(res, 200, { ok: true }); }
    }

    let mm = p.match(/^\/api\/shots\/([^/]+)$/);
    if (mm && m === 'GET') {
      if (!SHOT_RE.test(mm[1])) throw new HttpError(404, '없는 화면이에요.');
      return sendFile(req, res, path.join(dirs.shots, mm[1]), 'image/jpeg');
    }

    mm = p.match(/^\/api\/photos\/([^/]+)\/([^/]+)$/);
    if (mm && m === 'GET') {
      if (!ITEM_ID_RE.test(mm[1]) || !PHOTO_RE.test(mm[2])) throw new HttpError(404, '없는 사진이에요.');
      return sendFile(req, res, path.join(dirs.photos, mm[1], mm[2]), mm[2].endsWith('.png') ? 'image/png' : 'image/jpeg');
    }

    mm = p.match(/^\/api\/jobs\/([a-f0-9]+)\/(respond|cancel)$/);
    if (mm && m === 'POST') {
      const body = mm[2] === 'respond' ? await readJson(req) : {};
      const ok = mm[2] === 'respond'
        ? jobs.respond(mm[1], { action: String(body.action || ''), answers: body.answers && typeof body.answers === 'object' ? body.answers : {} })
        : jobs.cancel(mm[1]);
      if (!ok) throw new HttpError(409, '이미 끝났거나 기다리는 중이 아닌 작업이에요.');
      return send(res, 200, { ok: true });
    }

    mm = p.match(/^\/api\/items\/([^/]+)(?:\/(draft|photos|post)(?:\/([^/]+))?)?$/);
    if (mm) {
      const it = ITEM_ID_RE.test(mm[1]) ? store.getItem(mm[1]) : null;
      if (!it) throw new HttpError(404, '없는 항목이에요. 목록을 새로 고쳐 주세요.');
      const sub = mm[2];
      const busy = jobs.busyWith(it.id);

      if (!sub && m === 'PUT') {
        const body = await readJson(req);
        if (busy) throw new HttpError(409, '이 상품은 지금 작업 중이에요.');
        const patch = {};
        if (body.draft && typeof body.draft === 'object') {
          const { rating, tags, memo, text, summary } = body.draft;
          patch.draft = { rating, tags: Array.isArray(tags) ? tags.filter((t) => TAG_IDS.has(String(t))) : undefined, memo, text, summary };
          for (const k of Object.keys(patch.draft)) if (patch.draft[k] === undefined) delete patch.draft[k];
        }
        if (body.status === 'skipped' || body.status === 'pending') {
          patch.status = body.status;
          patch.error = '';
        }
        store.updateItem(it.id, patch);
        emitItem(it.id);
        return send(res, 200, { item: store.getItem(it.id) });
      }

      if (!sub && m === 'DELETE') {
        if (busy) throw new HttpError(409, '이 상품은 지금 작업 중이에요.');
        store.removeItem(it.id);
        fs.rmSync(path.join(dirs.photos, it.id), { recursive: true, force: true });
        broadcast('removed', { id: it.id });
        return send(res, 200, { ok: true });
      }

      if (sub === 'draft' && m === 'POST') {
        const body = await readJson(req);
        if (busy) throw new HttpError(409, '이 상품은 지금 작업 중이에요.');
        return send(res, 200, await makeDraft(it, body));
      }

      if (sub === 'photos' && !mm[3] && m === 'POST') {
        if (busy) throw new HttpError(409, '이 상품은 지금 작업 중이에요.');
        return send(res, 201, await addPhoto(req, it));
      }

      if (sub === 'photos' && mm[3] && m === 'DELETE') {
        if (busy) throw new HttpError(409, '이 상품은 지금 작업 중이에요.');
        removePhoto(it, mm[3]);
        return send(res, 200, { ok: true });
      }

      if (sub === 'post' && m === 'POST') {
        const body = await readJson(req);
        if (busy) throw new HttpError(409, '이 상품은 이미 작업 중이에요.');
        if (it.status === 'done') throw new HttpError(409, '이미 등록한 리뷰예요.');
        if (it.status === 'gone') throw new HttpError(409, '목록에서 이 상품의 리뷰 쓰기 버튼이 사라졌어요. [작성할 리뷰 찾기]를 다시 눌러 확인해 주세요.');
        const rating = Math.round(Number(body.rating));
        const text = String(body.text || '').trim().slice(0, 5000);
        const summary = String(body.summary || '').trim().slice(0, 60);
        if (!(rating >= 1 && rating <= 5)) throw new HttpError(400, '별점을 골라 주세요.');
        if (text.length < 10) throw new HttpError(400, '리뷰 글을 10자 이상 써 주세요.');
        store.updateItem(it.id, { draft: { rating, text, summary }, error: '' });
        emitItem(it.id);
        const job = startPost(it.id, { rating, text, summary });
        return send(res, 202, { job: jobs.view(job) });
      }
    }

    throw new HttpError(404, '없는 API예요.');
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', CSP_VALUE);
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    try {
      if (!hostAllowed(req.headers.host, allowedHosts)) {
        return send(res, 421, '이 주소로는 열 수 없어요. PC에서는 http://localhost:포트 로, 휴대폰에서는 PC 화면에 나온 IP 주소로 접속해 주세요.');
      }
      const url = new URL(req.url, 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url.pathname);
      return send(res, 405, 'method not allowed');
    } catch (e) {
      let status = e.status || 500;
      let msg = e.message || '서버 오류가 났어요.';
      if (!e.status && e.code === 'browser') status = 503;
      if (status >= 500 && !e.code) { log('[오류]', e); msg = `서버 오류가 났어요: ${firstLine(e)}`; }
      if (!res.headersSent) send(res, status, { error: msg, needPin: Boolean(e.needPin) });
      else res.end();
      return undefined;
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => { server.off('error', reject); resolve(); });
  });

  const actualPort = server.address().port;
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    clearInterval(ping);
    clearTimeout(idleTimer);
    for (const j of [...jobs.jobs]) jobs.cancel(j.id); // 남은 작업은 멈춘다 (브라우저는 아래에서 닫는다)
    for (const c of clients) c.end();
    clients.clear();
    try { store.saveNow(); } catch (e) { log('[저장 오류]', e); }
    await browser.close().catch(() => {});
    if (server.closeAllConnections) server.closeAllConnections();
    await new Promise((r) => server.close(() => r()));
    if (ownDemo) await demoSites.close();
  }

  return {
    server,
    port: actualPort,
    url: `http://127.0.0.1:${actualPort}`,
    store,
    jobs,
    browser,
    demoSites,
    platforms: P,
    dirs,
    phoneUrls: () => (host === '0.0.0.0' || host === '::' ? urlsForPhone() : []),
    close,
  };
}
