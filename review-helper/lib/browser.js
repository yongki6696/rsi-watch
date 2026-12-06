// PC에 설치된 크롬(없으면 엣지)을 이 앱 전용 프로필로 띄우고, 작업할 때만 연결한다.
// - 로그인은 사용자가 그 창에서 직접 한다. 이 앱은 아이디·비밀번호를 받지도 저장하지도 않는다.
// - 일반 크롬처럼 띄운 뒤 원격 디버깅 포트(이 PC 안에서만 열림)로 연결한다.
// - 작업(목록 찾기·등록)이 없을 때와 사용자가 로그인하는 동안에는 연결을 끊어 둔다.
//   크롬은 그대로 켜져 있고, 탭 열기·앞으로 가져오기는 연결 없이 디버깅 포트의 HTTP 주소로 한다.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep, firstLine, withTimeout } from './util.js';

export function browserCandidates() {
  const env = process.env;
  if (process.platform === 'win32') {
    const pf = env.PROGRAMFILES || 'C:\\Program Files';
    const pf86 = env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const local = env.LOCALAPPDATA || '';
    return [
      path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      local && path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].filter(Boolean);
  }
  if (process.platform === 'darwin') {
    return [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ];
  }
  return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge'];
}

const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch { return false; } };

export function findBrowser(custom) {
  if (custom) return isFile(custom) ? custom : null;
  return browserCandidates().find(isFile) || null;
}

function readPortFile(dir) {
  try {
    const first = fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0].trim();
    const port = Number(first);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
}

/** 디버깅 포트의 HTTP 주소(/json/version, /json/list, /json/new, /json/activate)를 부른다. 탭에 연결하지 않는다. */
async function devtools(port, p, method = 'GET') {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

/** 탭 번호(target id): 연결을 끊었다가 다시 붙어도 같은 탭을 찾는 데 쓴다. */
async function targetIdOf(page) {
  try {
    const s = await page.context().newCDPSession(page);
    try {
      const { targetInfo } = await s.send('Target.getTargetInfo');
      return targetInfo.targetId;
    } finally {
      await s.detach().catch(() => {});
    }
  } catch {
    return null;
  }
}

/**
 * 자동 조작 중에만 확인창(confirm/alert)을 대신 누른다.
 * 사용자가 직접 마무리하는 동안에는 손대지 않고 그대로 둬서 사용자가 고르게 한다.
 */
export class DialogManager {
  constructor() {
    this.auto = false;
    this.log = [];
    this._pages = new WeakSet();
  }

  attach(context) {
    context.on('page', (p) => this._attachPage(p));
    for (const p of context.pages()) this._attachPage(p);
  }

  _attachPage(page) {
    if (this._pages.has(page)) return;
    this._pages.add(page);
    page.on('dialog', (d) => this._onDialog(d));
  }

  async _onDialog(d) {
    this.log.push({ type: d.type(), message: String(d.message() || '').slice(0, 300), at: Date.now() });
    if (this.log.length > 50) this.log.shift();
    if (!this.auto) return;
    try {
      if (d.type() === 'prompt') await d.dismiss();
      else await d.accept();
    } catch { /* 이미 닫힘 */ }
  }

  since(t) {
    return this.log.filter((e) => e.at >= t);
  }
}

export class BrowserManager {
  constructor({ profileDir, getBrowserPath = () => '', extraArgs = [], onChange = () => {} }) {
    this.profileDir = profileDir;
    this.getBrowserPath = getBrowserPath;
    this.extraArgs = extraArgs;
    this.onChange = onChange;
    this.dialogs = new DialogManager();
    this.browser = null;
    this.context = null;
    this.proc = null;
    this.port = null;
    this.alive = false; // 전용 크롬이 켜져 있는지 (연결 여부와 별개)
    this.work = null; // 작업용 탭
    this.workTargetId = null; // 작업용 탭 번호 (다시 연결했을 때 같은 탭을 쓰려고)
    this.lastShown = null; // 사용자에게 마지막으로 보여 준 탭 (직접 마무리할 작성 창 등)
    this.lastShownTargetId = null;
    this.exe = null;
    this.lastError = null;
    this.closed = false; // 프로그램을 끄는 중: 남은 작업이 브라우저를 다시 띄우지 않게 한다
    this._starting = null;
    this._probe = setInterval(() => { this._checkAlive().catch(() => {}); }, 15000);
    this._probe.unref();
  }

  get connected() {
    return Boolean(this.browser && this.browser.isConnected());
  }

  status() {
    return {
      running: this.connected || this.alive,
      connected: this.connected,
      exe: this.exe ? path.basename(this.exe) : null,
      error: this.lastError,
    };
  }

  /** 전용 크롬이 켜져 있으면 디버깅 포트 번호, 아니면 null */
  async _livePort() {
    const port = readPortFile(this.profileDir);
    if (!port) return null;
    try {
      await devtools(port, '/json/version');
      return port;
    } catch {
      return null;
    }
  }

  async _checkAlive() {
    if (this.connected) return;
    const alive = Boolean(await this._livePort());
    if (alive !== this.alive) {
      this.alive = alive;
      this.onChange();
    }
  }

  /** 전용 크롬을 켠다 (이미 켜져 있으면 그대로). 연결은 하지 않는다. */
  async ensureRunning(startUrl = 'about:blank') {
    const live = await this._livePort();
    if (live) {
      this.port = live;
      if (!this.alive) { this.alive = true; this.onChange(); }
      return { port: live, launched: false };
    }
    return { port: await this._launch(startUrl), launched: true };
  }

  async _launch(startUrl) {
    if (this.closed) throw this._fail('프로그램을 끄는 중이라 브라우저를 열지 않아요.');
    const exe = findBrowser(this.getBrowserPath());
    if (!exe) {
      throw this._fail(this.getBrowserPath()
        ? `설정한 브라우저 경로에 파일이 없어요: ${this.getBrowserPath()}`
        : '크롬이나 엣지를 찾지 못했어요. 크롬을 설치하거나 설정 → 고급에서 브라우저 경로를 넣어 주세요.');
    }
    fs.mkdirSync(this.profileDir, { recursive: true });
    try { fs.rmSync(path.join(this.profileDir, 'DevToolsActivePort'), { force: true }); } catch { /* 무시 */ }
    const args = [
      '--remote-debugging-port=0', // 빈 포트를 크롬이 고르고 DevToolsActivePort 파일에 적는다 (127.0.0.1에서만 열림)
      `--user-data-dir=${this.profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--lang=ko-KR',
      '--window-size=1280,900',
      ...this.extraArgs,
      startUrl,
    ];
    let proc;
    try {
      proc = spawn(exe, args, { stdio: 'ignore', detached: false });
    } catch (e) {
      throw this._fail(`브라우저를 실행하지 못했어요: ${firstLine(e)}`);
    }
    this.proc = proc;
    let exited = false;
    proc.on('exit', () => {
      exited = true;
      if (this.proc === proc) this.proc = null;
      this.alive = false;
      this.onChange();
    });
    proc.on('error', () => { exited = true; });
    let port = null;
    for (let i = 0; i < 100 && !port && !exited; i++) {
      await sleep(200);
      port = readPortFile(this.profileDir);
    }
    if (!port) {
      throw this._fail(exited
        ? '브라우저가 바로 꺼졌어요. 이 앱이 띄운 브라우저 창이 이미 열려 있다면 닫고 다시 시도해 주세요.'
        : '브라우저와 연결하지 못했어요 (시간 초과). 다시 시도해 주세요.');
    }
    this.exe = exe;
    this.port = port;
    this.alive = true;
    this.lastError = null;
    this.onChange();
    return port;
  }

  /** 자동 조작용으로 연결한다 (크롬이 꺼져 있으면 켠다). */
  async ensure() {
    if (this.closed) throw this._fail('프로그램을 끄는 중이라 브라우저를 쓰지 않아요.');
    if (this.connected && this.context) return this.context;
    if (!this._starting) {
      this._starting = this._connect().finally(() => { this._starting = null; });
    }
    return this._starting;
  }

  async _connect() {
    let chromium;
    try {
      ({ chromium } = await import('playwright-core'));
    } catch {
      throw this._fail('브라우저 조작 모듈(playwright-core)이 없어요. 이 폴더에서 "npm install"을 먼저 실행해 주세요.');
    }
    const { port } = await this.ensureRunning('about:blank');
    let browser;
    try {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 20000 });
    } catch (e) {
      throw this._fail(`브라우저와 연결하지 못했어요: ${firstLine(e)}`);
    }
    this.browser = browser;
    this.context = browser.contexts()[0] || await browser.newContext();
    this.dialogs.attach(this.context);
    browser.on('disconnected', () => {
      if (this.browser !== browser) return;
      this.browser = null;
      this.context = null;
      this.work = null;
      this.lastShown = null;
      this._checkAlive().catch(() => {});
      this.onChange();
    });
    this.lastError = null;
    this.onChange();
    return this.context;
  }

  /** 연결만 끊는다. 크롬과 열린 탭은 그대로 둔다. */
  async detach() {
    const b = this.browser;
    if (!b) return;
    const shown = this.lastShown;
    this.browser = null;
    this.context = null;
    this.work = null;
    this.lastShown = null;
    if (shown && !shown.isClosed()) this.lastShownTargetId = (await targetIdOf(shown)) || this.lastShownTargetId;
    await withTimeout(b.close().catch(() => {}), 3000);
    await this._checkAlive().catch(() => {});
    this.onChange();
  }

  _fail(msg) {
    this.lastError = msg;
    this.onChange();
    const e = new Error(msg);
    e.code = 'browser';
    return e;
  }

  /** 이 앱이 쓰는 작업용 탭 (닫혔으면 새로 연다). 다시 연결했으면 전에 쓰던 탭을 찾아 쓴다. */
  async workPage() {
    const ctx = await this.ensure();
    if (this.work && !this.work.isClosed()) return this.work;
    let page = null;
    if (this.workTargetId) {
      for (const p of ctx.pages()) {
        if (!p.isClosed() && (await targetIdOf(p)) === this.workTargetId) { page = p; break; }
      }
    }
    if (!page) page = ctx.pages().find((p) => !p.isClosed() && p.url() === 'about:blank') || await ctx.newPage();
    this.work = page;
    this.workTargetId = (await targetIdOf(page)) || this.workTargetId;
    return page;
  }

  /** 이미 열려 있는 탭을 작업용 탭으로 쓴다 (예: 목록이 열려 있는 탭). */
  async useAsWork(page) {
    this.work = page;
    this.workTargetId = (await targetIdOf(page)) || this.workTargetId;
  }

  /** 사용자에게 보여 줄 탭으로 기억한다 ([PC 브라우저 보기]가 이 탭을 앞으로 가져온다). */
  markShown(page) {
    this.lastShown = page || null;
    this.lastShownTargetId = null;
    if (page) targetIdOf(page).then((id) => { if (this.lastShown === page) this.lastShownTargetId = id; });
  }

  /** 열린 탭 목록 (연결 없이) */
  async listTabs() {
    const port = await this._livePort();
    if (!port) return [];
    try {
      const list = JSON.parse(await devtools(port, '/json/list'));
      return list.filter((t) => t.type === 'page').map((t) => ({ id: t.id, url: t.url, title: t.title }));
    } catch {
      return [];
    }
  }

  /** 브라우저 창을 앞으로 가져온다: 직접 마무리할 창 → 작업용 탭 → 아무 탭. */
  async show() {
    if (this.connected) {
      const page = this.lastShown && !this.lastShown.isClosed() ? this.lastShown : await this.workPage();
      await page.bringToFront().catch(() => {});
      return;
    }
    const { port, launched } = await this.ensureRunning('about:blank');
    if (launched) return;
    const tabs = await this.listTabs();
    const pick = tabs.find((t) => t.id === this.lastShownTargetId) || tabs.find((t) => t.id === this.workTargetId) || tabs[0];
    if (pick) await devtools(port, `/json/activate/${pick.id}`).catch(() => {});
  }

  /**
   * 주소를 새 탭으로 연다. 자동 조작 연결 없이 연다 (로그인처럼 사용자가 직접 할 일).
   * 연결돼 있으면 먼저 끊으므로 작업 중에는 부르지 않는다.
   */
  async openPlain(url) {
    await this.detach();
    const { port, launched } = await this.ensureRunning(url);
    if (launched) return; // 새로 띄우면서 이 주소로 열었다
    const q = `/json/new?${encodeURIComponent(url)}`;
    try {
      const raw = await devtools(port, q, 'PUT').catch(() => devtools(port, q));
      const t = JSON.parse(raw);
      this.lastShownTargetId = t.id || null;
      if (t.id) await devtools(port, `/json/activate/${t.id}`).catch(() => {});
    } catch {
      // HTTP로 못 열면 연결해서 연다
      const ctx = await this.ensure();
      const page = await ctx.newPage();
      this.markShown(page);
      await page.bringToFront().catch(() => {});
      page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    }
  }

  /** 이미 열린 탭을 앞으로 가져온다. 자동 조작 연결은 끊어 둔다 (로그인처럼 사용자가 직접 할 일). */
  async focusTab(id) {
    await this.detach();
    const port = await this._livePort();
    if (!port || !id) return false;
    try {
      await devtools(port, `/json/activate/${encodeURIComponent(id)}`);
      this.lastShownTargetId = id;
      return true;
    } catch {
      return false;
    }
  }

  /** 사이트 기록(쿠키·저장소)을 지운다: 막힌 상태를 풀고 새로 시작할 때. */
  async clearSite({ cookieDomain = null, origins = [] } = {}) {
    const ctx = await this.ensure();
    if (cookieDomain) await ctx.clearCookies({ domain: cookieDomain }).catch(() => {});
    if (origins.length && this.browser) {
      try {
        const s = await this.browser.newBrowserCDPSession();
        for (const origin of origins) await s.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' }).catch(() => {});
        await s.detach().catch(() => {});
      } catch { /* 무시 */ }
    }
  }

  /** 이 앱이 띄운 브라우저는 정상 종료(로그인 정보가 저장되도록)하고, 원래 떠 있던 브라우저는 연결만 끊는다. */
  async close() {
    this.closed = true;
    clearInterval(this._probe);
    if (this._starting) await this._starting.catch(() => {}); // 연결하는 중이었으면 끝난 뒤에 닫는다
    let b = this.browser;
    const proc = this.proc;
    this.browser = null;
    this.context = null;
    this.work = null;
    this.lastShown = null;
    if (!b && proc && this.port) {
      // 연결을 끊어 둔 상태면 닫기 위해 잠깐 다시 붙는다.
      try {
        const { chromium } = await import('playwright-core');
        b = await chromium.connectOverCDP(`http://127.0.0.1:${this.port}`, { timeout: 3000 });
      } catch { b = null; }
    }
    if (b) {
      if (proc) {
        try {
          const s = await b.newBrowserCDPSession();
          await withTimeout(s.send('Browser.close').catch(() => {}), 3000);
        } catch { /* 무시 */ }
      }
      await withTimeout(b.close().catch(() => {}), 3000);
    }
    if (proc) {
      const exited = proc.exitCode !== null || proc.signalCode !== null
        || await withTimeout(new Promise((r) => proc.once('exit', () => r(true))), 5000, false);
      if (!exited) { try { proc.kill(); } catch { /* 무시 */ } }
      if (this.proc === proc) this.proc = null;
    }
  }
}
