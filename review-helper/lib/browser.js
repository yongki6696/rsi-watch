// PC에 설치된 크롬(없으면 엣지)을 이 앱 전용 프로필로 띄우고 연결한다.
// - 로그인은 사용자가 그 창에서 직접 한다. 이 앱은 아이디·비밀번호를 받지도 저장하지도 않는다.
// - 일반 크롬처럼 띄운 뒤 원격 디버깅 포트(이 PC 안에서만 열림)로 연결한다.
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
    this.work = null;
    this.lastShown = null; // 사용자에게 마지막으로 보여 준 탭 (직접 마무리할 작성 창 등)
    this.keep = new WeakSet(); // 작업이 끝나도 닫지 않을 탭 (로그인 탭 등)
    this.exe = null;
    this.lastError = null;
    this._starting = null;
  }

  status() {
    return {
      running: Boolean(this.browser && this.browser.isConnected()),
      exe: this.exe ? path.basename(this.exe) : null,
      error: this.lastError,
    };
  }

  async ensure() {
    if (this.browser && this.browser.isConnected() && this.context) return this.context;
    if (!this._starting) {
      this._starting = this._start().finally(() => { this._starting = null; });
    }
    return this._starting;
  }

  async _start() {
    let chromium;
    try {
      ({ chromium } = await import('playwright-core'));
    } catch {
      throw this._fail('브라우저 조작 모듈(playwright-core)이 없어요. 이 폴더에서 "npm install"을 먼저 실행해 주세요.');
    }
    fs.mkdirSync(this.profileDir, { recursive: true });

    let browser = null;
    const oldPort = readPortFile(this.profileDir);
    if (oldPort) {
      browser = await chromium.connectOverCDP(`http://127.0.0.1:${oldPort}`, { timeout: 3000 }).catch(() => null);
    }
    if (!browser) {
      const exe = findBrowser(this.getBrowserPath());
      if (!exe) {
        throw this._fail(this.getBrowserPath()
          ? `설정한 브라우저 경로에 파일이 없어요: ${this.getBrowserPath()}`
          : '크롬이나 엣지를 찾지 못했어요. 크롬을 설치하거나 설정 → 고급에서 브라우저 경로를 넣어 주세요.');
      }
      try { fs.rmSync(path.join(this.profileDir, 'DevToolsActivePort'), { force: true }); } catch { /* 무시 */ }
      const args = [
        '--remote-debugging-port=0', // 빈 포트를 크롬이 고르고 DevToolsActivePort 파일에 적는다 (127.0.0.1에서만 열림)
        `--user-data-dir=${this.profileDir}`,
        '--no-first-run',
        '--no-default-browser-check',
        '--lang=ko-KR',
        '--window-size=1280,900',
        ...this.extraArgs,
        'about:blank',
      ];
      try {
        this.proc = spawn(exe, args, { stdio: 'ignore', detached: false });
      } catch (e) {
        throw this._fail(`브라우저를 실행하지 못했어요: ${firstLine(e)}`);
      }
      const proc = this.proc;
      let exited = false;
      proc.on('exit', () => { exited = true; if (this.proc === proc) this.proc = null; this.onChange(); });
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
      try {
        browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 20000 });
      } catch (e) {
        throw this._fail(`브라우저와 연결하지 못했어요: ${firstLine(e)}`);
      }
      this.exe = exe;
    }

    this.browser = browser;
    this.context = browser.contexts()[0] || await browser.newContext();
    this.dialogs.attach(this.context);
    browser.on('disconnected', () => {
      if (this.browser !== browser) return;
      this.browser = null;
      this.context = null;
      this.work = null;
      this.onChange();
    });
    this.lastError = null;
    this.onChange();
    return this.context;
  }

  _fail(msg) {
    this.lastError = msg;
    this.onChange();
    const e = new Error(msg);
    e.code = 'browser';
    return e;
  }

  /** 이 앱이 쓰는 작업용 탭 (닫혔으면 새로 연다). */
  async workPage() {
    const ctx = await this.ensure();
    if (this.work && !this.work.isClosed()) return this.work;
    const blank = ctx.pages().find((p) => !p.isClosed() && p.url() === 'about:blank');
    this.work = blank || await ctx.newPage();
    return this.work;
  }

  /** 브라우저 창을 앞으로 가져온다: 직접 마무리할 창이 있으면 그 창, 없으면 작업용 탭. */
  async show() {
    await this.ensure();
    const page = this.lastShown && !this.lastShown.isClosed() ? this.lastShown : await this.workPage();
    await page.bringToFront().catch(() => {});
    return page;
  }

  /** 새 탭으로 주소를 연다 (로그인 등). 작업이 끝나도 닫지 않는다. */
  async openTab(url) {
    const ctx = await this.ensure();
    const page = await ctx.newPage();
    this.keep.add(page);
    await page.bringToFront().catch(() => {});
    page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    return page;
  }

  /** 이 앱이 띄운 브라우저는 정상 종료(로그인 정보가 저장되도록)하고, 원래 떠 있던 브라우저는 연결만 끊는다. */
  async close() {
    const b = this.browser;
    const proc = this.proc;
    this.browser = null;
    this.context = null;
    this.work = null;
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
