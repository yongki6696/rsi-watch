// 브라우저에서 실제로 하는 일: 목록에서 "리뷰 쓰기" 찾기, 작성 화면 열기, 별점·글·사진 넣기, 등록, 결과 확인.
// 확실하지 않은 단계가 있으면 멈추고 사용자에게 묻거나(질문/미리보기), PC 화면에서 마무리하도록 넘긴다.
import fs from 'node:fs';
import path from 'node:path';
import { installAgent } from './agent.js';
import { AppError, sleep, firstLine, stripHash, withTimeout, norm } from './util.js';

const SUCCESS_TEXT = /((리뷰|후기|상품평)[이가을를]?\s*(정상적으로\s*)?(등록|작성)\s*(되었|됐|완료|했)|등록\s*(이\s*)?완료|작성\s*(이\s*)?완료|등록되었습니다|소중한\s*(리뷰|후기)\s*감사)/;
const ERROR_TEXT = /(선택해\s*주세요|입력해\s*주세요|필수|최소\s*\d+\s*자|\d+\s*자\s*이상|등록할\s*수\s*없|실패|오류|다시\s*시도|잠시\s*후|금지어|부적절|로그인)/;

export const needLogin = (platform) => new AppError('need_login', `${platform.label} 로그인이 필요해요. [${platform.label} 로그인]을 누르고 PC에 뜬 브라우저 창에서 로그인한 뒤 다시 시도해 주세요.`, { platform: platform.id });
const canceled = (resp) => new AppError('canceled', resp && resp.action === 'timeout' ? '응답이 없어서 취소했어요.' : '취소했어요.');
// 한 번에 등록할 때(사용자가 지켜보지 않을 수 있음): 확인이 필요한 상품은 기다리지 않고 남겨 두고 다음으로 넘어간다.
const needsUser = (reason) => new AppError('needs_user', `${reason} 이 상품은 [다시 하기]를 눌러 따로 올려 주세요.`);

// ------------------------------------------------------------------ 공통 도우미
export async function callAgent(frame, name, ...args) {
  await frame.evaluate(installAgent);
  return frame.evaluate(([n, a]) => window.__rh[n](...a), [name, args]);
}

async function safeAgent(frame, name, ...args) {
  try {
    return await withTimeout(callAgent(frame, name, ...args), 5000, null);
  } catch {
    return null;
  }
}

export async function settle(page, ms = 800) {
  await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
  await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
  await sleep(ms);
}

export async function gotoPage(page, url, platform) {
  let resp;
  try {
    resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  } catch (e) {
    throw new AppError('nav', `페이지를 열지 못했어요 (${firstLine(e)})`);
  }
  await settle(page);
  const status = resp ? resp.status() : 0;
  const title = await page.title().catch(() => '');
  if (status === 429 || /access denied|request blocked|비정상적인\s*접근|접근이\s*제한/i.test(title)) {
    throw new AppError('blocked', platform.blockedHelp || `${platform.label}이(가) 자동 접속으로 보고 막았어요. 잠시 뒤에 다시 시도하거나, PC 브라우저 창에서 직접 목록을 연 뒤 [지금 화면에서 찾기]를 눌러 주세요.`);
  }
  if (platform.isLoginUrl(page.url())) throw needLogin(platform);
  return status;
}

async function clickMarked(frame, selector) {
  const loc = frame.locator(selector).first();
  try { await loc.scrollIntoViewIfNeeded({ timeout: 3000 }); } catch { /* 무시 */ }
  try { await loc.click({ timeout: 5000 }); return true; } catch { /* 다음 방법 */ }
  try { await loc.click({ timeout: 3000, force: true }); return true; } catch { /* 다음 방법 */ }
  try {
    return await frame.evaluate((s) => {
      const el = document.querySelector(s);
      if (!el) return false;
      el.click();
      return true;
    }, selector);
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ 목록에서 찾기
async function scanFrames(page) {
  const targets = [];
  let emptyHint = false;
  let loginHint = false;
  let hasMore = false;
  const diag = { total: 0, samples: [] };
  for (const frame of page.frames()) {
    const r = await safeAgent(frame, 'scanTargets');
    if (!r) continue;
    for (const t of r.targets) if (!targets.some((x) => x.key === t.key)) targets.push(t);
    emptyHint = emptyHint || r.emptyHint;
    loginHint = loginHint || r.loginHint;
    hasMore = hasMore || r.hasMore;
    if (r.diag) {
      diag.total += r.diag.total;
      for (const s of r.diag.samples) if (diag.samples.length < 6) diag.samples.push(s);
    }
  }
  const title = await page.title().catch(() => '');
  return { targets, emptyHint, loginHint, hasMore, diag, title };
}

// 원인 찾기용 진단 문구: 어떤 화면을 봤고, 그 화면의 '리뷰' 글자를 왜 버튼으로 보지 않았는지.
// 사용자가 이 문구를 캡처해서 보내 주면 실제 사이트에 맞게 고칠 수 있다.
const WHY = { ok: '찾음', noclick: '버튼 아님', hidden: '안 보임', exclude: '다른 버튼', long: '긴 글', other: '다른 글' };
const shortUrl = (u) => {
  try { const x = new URL(u); return (x.host + x.pathname).replace(/\/$/, '').slice(0, 48); } catch { return String(u || '').slice(0, 48); }
};
export function diagText(tried) {
  const parts = tried.slice(-3).map((t) => {
    const where = `${shortUrl(t.url)}${t.title ? ` "${norm(t.title).slice(0, 14)}"` : ''}`;
    if (t.failed) return `${where} 못 엶`;
    const d = t.diag || { total: 0, samples: [] };
    if (!d.total) return `${where} '리뷰' 글자 없음`;
    return `${where} '리뷰' ${d.total}곳: ${d.samples.slice(0, 4).map((s) => `${s.t}[${WHY[s.why] || s.why}]`).join(', ')}`;
  });
  return parts.length ? ` (진단: ${parts.join(' / ')})` : '';
}

/** 늦게 그려지는 화면을 위해: 아래로 내렸다가 올리고 잠시 기다린다. */
async function nudge(page) {
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)).catch(() => {});
  await sleep(1500);
  await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
  await sleep(600);
}

async function clickMore(page) {
  for (const frame of page.frames()) {
    if (await safeAgent(frame, 'markMore')) {
      const ok = await clickMarked(frame, '[data-rh-more="1"]');
      if (ok) { await settle(page, 1200); return true; }
    }
  }
  return false;
}

async function scanWithMore(page, more) {
  let res = await scanFrames(page);
  for (let i = 0; i < more && res.hasMore; i++) {
    if (!(await clickMore(page))) break;
    const next = await scanFrames(page);
    const grew = next.targets.length > res.targets.length;
    res = next;
    if (!grew) break;
  }
  return res;
}

/**
 * @returns {Promise<{targets:object[], emptyHint:boolean, listUrl:string}>}
 */
export async function scanPlatform({ browser, platform, settings, learned, mode = 'auto', step = () => {} }) {
  const ctx = await browser.ensure();
  browser.dialogs.auto = true;
  try {
    if (mode === 'current') {
      const pages = ctx.pages().filter((p) => !p.isClosed() && platform.owns(p.url()));
      if (!pages.length) {
        throw new AppError('list_not_found', `PC 브라우저 창에 ${platform.label} 화면이 열려 있지 않아요. 리뷰 쓰기 버튼이 보이는 화면을 연 뒤 다시 눌러 주세요.`);
      }
      let best = null;
      const tried = [];
      for (const p of pages) {
        step(`${platform.label} 화면에서 리뷰 쓰기 버튼 찾는 중`);
        let r = await scanWithMore(p, 0);
        if (!r.targets.length && !r.emptyHint) {
          await nudge(p);
          r = await scanWithMore(p, 0);
        }
        tried.push({ url: p.url(), title: r.title, diag: r.diag });
        if (!best || r.targets.length > best.targets.length) best = { ...r, page: p };
      }
      if (!best.targets.length && !best.emptyHint) {
        throw new AppError('list_not_found', `지금 열린 ${platform.label} 화면에서 리뷰 쓰기 버튼을 찾지 못했어요. 리뷰 쓰기 버튼이 보이는 화면을 연 뒤 다시 눌러 주세요.${diagText(tried)}`);
      }
      await browser.useAsWork(best.page);
      return { targets: best.targets, emptyHint: best.emptyHint, listUrl: stripHash(best.page.url()) };
    }

    const page = await browser.workPage();
    const urls = [...new Set([settings.listUrls && settings.listUrls[platform.id], learned, ...platform.candidates].filter(Boolean))];
    const tried = [];
    for (const url of urls) {
      step(`${platform.label} 목록 여는 중`);
      try {
        await gotoPage(page, url, platform);
      } catch (e) {
        if (e.code === 'need_login' || e.code === 'blocked') throw e;
        tried.push({ url, failed: true });
        continue;
      }
      step(`${platform.label} 리뷰 쓰기 버튼 찾는 중`);
      let r = await scanWithMore(page, settings.scanMore ?? 2);
      if (!r.targets.length && !r.emptyHint && !r.loginHint) {
        // 늦게 그려지는 화면일 수 있어서 한 번 더 본다.
        await nudge(page);
        r = await scanWithMore(page, settings.scanMore ?? 2);
      }
      if (!r.targets.length && r.loginHint) throw needLogin(platform);
      if (r.targets.length || r.emptyHint) return { targets: r.targets, emptyHint: r.emptyHint, listUrl: stripHash(page.url()) };
      tried.push({ url: page.url(), title: r.title, diag: r.diag });
    }
    throw new AppError('list_not_found', `${platform.label}에서 리뷰 쓰기 버튼이 있는 목록을 자동으로 찾지 못했어요. PC 브라우저 창에서 리뷰 쓰기 버튼이 보이는 화면(주문 목록이나 '작성 가능한 리뷰')을 연 뒤 [지금 화면에서 찾기]를 눌러 주세요.${diagText(tried)}`);
  } finally {
    browser.dialogs.auto = false;
  }
}

async function markTargetAnyFrame(page, item) {
  for (const frame of page.frames()) {
    if (await safeAgent(frame, 'markTarget', item.key, item.name, item.kind)) return frame;
  }
  return null;
}

// ------------------------------------------------------------------ 작성 화면 열기
async function hasFormOnPage(page) {
  for (const f of page.frames()) {
    if (await safeAgent(f, 'hasForm')) return true;
  }
  return false;
}

/** 리뷰 쓰기 버튼을 누르고, 새 창(팝업)·페이지 이동·화면 위 작성창 중 무엇이 열렸는지 따라간다. */
async function clickAndFollow(ctx, page, frame) {
  const before = new Set(ctx.pages());
  const urlBefore = page.url();
  if (!(await clickMarked(frame, '[data-rh-click="1"]'))) {
    throw new AppError('click', '리뷰 쓰기 버튼을 누르지 못했어요.');
  }
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const fresh = ctx.pages().filter((p) => !before.has(p) && !p.isClosed());
    if (fresh.length) {
      const p = fresh[fresh.length - 1];
      await settle(p, 500);
      return p;
    }
    if (page.url() !== urlBefore) {
      await settle(page, 500);
      return page;
    }
    if (await hasFormOnPage(page)) return page;
    await sleep(300);
  }
  return page;
}

async function waitForForm(page, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (page.isClosed()) return null;
    let best = null;
    for (const frame of page.frames()) {
      const info = await safeAgent(frame, 'analyzeForm');
      if (info && info.ok) {
        const area = info.textSize[0] * info.textSize[1];
        if (!best || area > best.area) best = { frame, info, area };
      }
    }
    if (best) return { frame: best.frame, info: best.info };
    await sleep(400);
  }
  return null;
}

async function reanalyze(form) {
  if (!form.frame.isDetached()) {
    const info = await safeAgent(form.frame, 'analyzeForm');
    if (info && info.ok) return { frame: form.frame, info };
  }
  const page = form.frame.page();
  return page.isClosed() ? null : waitForForm(page, 5000);
}

// ------------------------------------------------------------------ 채우기
async function setStars(form, n) {
  if (!form.info.stars) return { ok: false };
  const sel = `[data-rh-star="${n}"]`;
  const page = form.frame.page();
  const before = await safeAgent(form.frame, 'starSigs');
  if (!(await clickMarked(form.frame, sel))) return { ok: false };
  await page.mouse.move(1, 1).catch(() => {});
  await sleep(350);
  let st = await safeAgent(form.frame, 'readStars', before);
  if (st && st.known && st.value === n) return { ok: true, verified: true };
  if (st && st.known) {
    // 다른 값이 선택됐다: 올려놓고 다시 눌러 본다.
    const loc = form.frame.locator(sel).first();
    try { await loc.hover({ timeout: 2000 }); await sleep(150); await loc.click({ timeout: 2000 }); } catch { /* 무시 */ }
    await page.mouse.move(1, 1).catch(() => {});
    await sleep(350);
    st = await safeAgent(form.frame, 'readStars', before);
    if (st && st.known && st.value === n) return { ok: true, verified: true };
    return { ok: false };
  }
  return { ok: true, verified: false };
}

async function readValue(loc) {
  return loc.evaluate((el) => (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' ? el.value : el.innerText)).catch(() => '');
}

async function fillText(form, text) {
  const loc = form.frame.locator('[data-rh="text"]').first();
  try {
    await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await loc.click({ timeout: 4000 }).catch(() => {});
    await loc.fill(text, { timeout: 5000 });
    // 글자 수 표시가 키 입력에만 반응하는 사이트를 위해 키를 한 번 눌렀다 지운다.
    await loc.pressSequentially(' ', { delay: 20 }).catch(() => {});
    await loc.press('Backspace').catch(() => {});
  } catch {
    try {
      await loc.click({ timeout: 3000, force: true });
      await loc.pressSequentially(text, { delay: 8 });
    } catch {
      return false;
    }
  }
  return norm(await readValue(loc)) === norm(text);
}

async function fillSummary(form, summary) {
  const loc = form.frame.locator('[data-rh="summary"]').first();
  const max = form.info.summary && form.info.summary.max;
  const value = max ? summary.slice(0, max) : summary;
  try {
    await loc.fill(value, { timeout: 4000 });
    return norm(await readValue(loc)) === norm(value);
  } catch {
    return false;
  }
}

async function uploadPhotos(form, files) {
  const page = form.frame.page();
  let { frame, info } = form;
  const before = info.previews || 0;
  const max = info.maxPhotos || 10;
  const list = files.slice(0, max);
  const skipped = files.length - list.length;
  try {
    if (info.file) {
      if (info.file.multiple || list.length === 1) {
        await frame.locator('[data-rh="file"]').first().setInputFiles(list, { timeout: 10000 });
      } else {
        for (const f of list) {
          await frame.locator('[data-rh="file"]').first().setInputFiles(f, { timeout: 10000 });
          await sleep(1500);
          const re = await reanalyze({ frame, info });
          if (!re || !re.info.file) break;
          ({ frame, info } = re);
        }
      }
    } else if (info.photoButton) {
      for (let i = 0; i < list.length;) {
        const [chooser] = await Promise.all([
          page.waitForEvent('filechooser', { timeout: 8000 }),
          frame.locator('[data-rh="photo-btn"]').first().click({ timeout: 5000 }),
        ]);
        const batch = chooser.isMultiple() ? list.slice(i) : [list[i]];
        await chooser.setFiles(batch);
        i += batch.length;
        await sleep(1200);
      }
    } else {
      return { ok: false, reason: '사진 올리는 칸을 찾지 못했어요' };
    }
  } catch (e) {
    return { ok: false, reason: firstLine(e) };
  }
  const deadline = Date.now() + 15000 + list.length * 2000;
  let last = null;
  while (Date.now() < deadline) {
    last = await reanalyze({ frame, info });
    if (last && last.info.previews >= before + list.length) return { ok: true, verified: true, form: last, skipped };
    await sleep(700);
  }
  return { ok: true, verified: false, form: last || undefined, skipped };
}

async function snapForm(form, ctl) {
  try {
    const page = form.frame.page();
    await form.frame.locator('[data-rh="text"]').first().scrollIntoViewIfNeeded({ timeout: 2000 }).catch(() => {});
    let buf = null;
    if (!form.info.rootIsBody) {
      const loc = form.frame.locator('[data-rh-root="1"]').first();
      const box = await loc.boundingBox().catch(() => null);
      if (box && box.height > 50 && box.height < 4000) buf = await loc.screenshot({ type: 'jpeg', quality: 70, timeout: 8000 }).catch(() => null);
    }
    if (!buf) buf = await page.screenshot({ type: 'jpeg', quality: 70, timeout: 8000 });
    return ctl.saveShot(buf);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ 등록 결과 확인
/**
 * 성공 신호를 기다린다.
 *  - sure: 확인창/화면에 "등록되었습니다" 같은 글자가 새로 나타남
 *  - 추정: 작성 창이 닫히거나 다른 화면으로 넘어감 (requireSure면 무시)
 */
async function watchOutcome({ form, browser, platform, since, baseline, timeoutMs, stopOnError, requireSure, isStopped = () => false }) {
  const page = form.frame.page();
  const deadline = Date.now() + timeoutMs;
  let cur = form;
  let goneSince = 0;
  while (Date.now() < deadline && !isStopped()) {
    for (const d of browser.dialogs.since(since)) {
      if (SUCCESS_TEXT.test(d.message)) return { ok: true, sure: true, message: d.message };
      if (stopOnError && ERROR_TEXT.test(d.message)) return { ok: false, message: d.message };
    }
    if (page.isClosed()) {
      if (!requireSure) return { ok: true, sure: false, message: '리뷰 작성 창이 닫혔어요' };
      await sleep(600);
      continue;
    }
    let o = null;
    if (!cur.frame.isDetached()) {
      o = await withTimeout(cur.frame.evaluate((b) => (window.__rh && window.__rh.pageOutcome ? window.__rh.pageOutcome(b) : null), baseline).catch(() => null), 3000, null);
    }
    if (o) {
      if (o.newSuccess.length) return { ok: true, sure: true, message: o.newSuccess[0] };
      if (stopOnError && o.newErrors.length) return { ok: false, message: o.newErrors[0] };
      if (o.formGone && !requireSure) {
        if (!goneSince) goneSince = Date.now();
        else if (Date.now() - goneSince > 1500) return { ok: true, sure: false, message: '작성 창이 닫혔어요' };
      } else {
        goneSince = 0;
      }
    } else {
      // 페이지가 넘어갔다.
      if (platform.isLoginUrl(page.url())) return { ok: false, message: '로그인 화면으로 넘어갔어요' };
      await settle(page, 300);
      const snap = await safeAgent(page.mainFrame(), 'outcomeSnapshot');
      const fresh = snap ? snap.success.filter((s) => !((baseline && baseline.success) || []).includes(s)) : [];
      if (fresh.length) return { ok: true, sure: true, message: fresh[0] };
      const next = await waitForForm(page, 2500);
      if (next) cur = next;
      else if (!requireSure) return { ok: true, sure: false, message: '등록 뒤 다른 화면으로 넘어갔어요' };
    }
    await sleep(600);
  }
  return { ok: false, message: '' };
}

async function submitAndWatch({ form, browser, platform }) {
  const baseline = (await safeAgent(form.frame, 'outcomeSnapshot')) || { success: [], errors: [] };
  const since = Date.now();
  browser.dialogs.auto = true;
  if (!(await clickMarked(form.frame, '[data-rh="submit"]'))) return { ok: false, message: '등록 버튼을 누르지 못했어요' };
  return watchOutcome({ form, browser, platform, since, baseline, timeoutMs: 25000, stopOnError: true, requireSure: false });
}

/** 목록에 아직 이 상품의 "리뷰 쓰기" 버튼이 있는지 (등록이 됐는지 한 번 더 확인). */
async function stillListed(browser, platform, item) {
  if (!item.listUrl) return false;
  try {
    const page = await browser.workPage();
    await gotoPage(page, item.listUrl, platform);
    return Boolean(await markTargetAnyFrame(page, item));
  } catch {
    return false;
  }
}

async function finishManually({ ctl, browser, platform, page, form, reason }) {
  browser.dialogs.auto = false;
  const shot = form ? await snapForm(form, ctl) : null;
  if (page && !page.isClosed()) {
    browser.markShown(page);
    await page.bringToFront().catch(() => {});
  }
  const baseline = form ? ((await safeAgent(form.frame, 'outcomeSnapshot')) || { success: [], errors: [] }) : null;
  const since = Date.now();
  let stop = false;
  const watcher = form
    ? watchOutcome({ form, browser, platform, since, baseline, timeoutMs: 30 * 60e3, stopOnError: false, requireSure: true, isStopped: () => stop })
    : new Promise(() => {});
  const waiting = ctl.wait('manual', { reason, shot }, 30 * 60e3);
  const first = await Promise.race([
    watcher.then((o) => ({ from: 'page', o })),
    waiting.then((r) => ({ from: 'user', r })),
  ]);
  stop = true;
  if (first.from === 'page' && first.o.ok) {
    ctl.endWait({ action: 'detected' });
    return { how: 'manual', message: first.o.message };
  }
  const r = first.from === 'user' ? first.r : await waiting;
  if (r && (r.action === 'done' || r.action === 'detected')) return { how: 'manual', message: '직접 마무리했어요' };
  throw canceled(r);
}

// ------------------------------------------------------------------ 리뷰 하나 올리기
/**
 * @param {object} p
 * @param {import('./browser.js').BrowserManager} p.browser
 * @param {object} p.platform
 * @param {object} p.item      store의 항목 (listUrl, key, name, kind, href)
 * @param {{rating:number, text:string, summary:string, photos:string[]}} p.review
 * @param {object} p.settings
 * @param {object} p.ctl       jobs.js 의 제어 객체 (step, wait, endWait, saveShot, canceled)
 * @param {boolean} [p.unattended] 한 번에 등록: 사용자 확인이 필요하면 기다리지 않고 'needs_user'로 끝낸다
 *                                 (필수가 아닌 추가 질문은 비워 둔다. "등록 전 확인: 항상"이면 그때는 기다린다)
 */
export async function postReview({ browser, platform, item, review, settings, ctl, unattended = false }) {
  const ctx = await browser.ensure();
  let listPage = await browser.workPage();
  const pagesBefore = new Set(ctx.pages());
  const stopIfCanceled = () => { if (ctl.canceled) throw canceled(); };
  browser.dialogs.auto = true;
  try {
    stopIfCanceled();
    ctl.step('리뷰 쓰는 화면 여는 중');
    let formPage;
    if (item.href) {
      await gotoPage(listPage, item.href, platform);
      formPage = listPage;
    } else {
      if (!item.listUrl) throw new AppError('item_gone', '이 상품을 찾은 목록 주소가 없어요. [작성할 리뷰 찾기]를 다시 눌러 주세요.');
      // 목록이 이미 열려 있는 탭이 있으면 새로 불러오지 않고 그대로 쓴다 (여러 개를 이어서 올릴 때 빠르고, 사이트에 덜 부담).
      let frame = null;
      const open = ctx.pages().find((p) => !p.isClosed() && stripHash(p.url()) === item.listUrl);
      if (open) {
        frame = await markTargetAnyFrame(open, item);
        if (frame) { listPage = open; await browser.useAsWork(open); }
      }
      if (!frame) {
        await gotoPage(listPage, item.listUrl, platform);
        frame = await markTargetAnyFrame(listPage, item);
      }
      for (let i = 0; !frame && i < (settings.scanMore || 0); i++) {
        if (!(await clickMore(listPage))) break;
        frame = await markTargetAnyFrame(listPage, item);
      }
      if (!frame) throw new AppError('item_gone', '목록에서 이 상품의 리뷰 쓰기 버튼이 안 보여요. 이미 리뷰를 썼거나 작성 기간이 지났을 수 있어요.');
      formPage = await clickAndFollow(ctx, listPage, frame);
    }
    if (platform.isLoginUrl(formPage.url())) throw needLogin(platform);

    ctl.step('리뷰 작성 칸 찾는 중');
    let form = await waitForForm(formPage, 20000);
    if (!form) {
      if (unattended) throw needsUser('리뷰 작성 칸을 찾지 못했어요.');
      return await finishManually({ ctl, browser, platform, page: formPage, form: null, reason: '리뷰 작성 칸을 찾지 못했어요. PC 브라우저 창에서 직접 작성하고 등록해 주세요.' });
    }

    const problems = [];
    const unsure = [];

    stopIfCanceled();
    ctl.step(`별점 ${review.rating}점 누르는 중`);
    const st = await setStars(form, review.rating);
    if (!st.ok) problems.push('별점');
    else if (!st.verified) unsure.push(`별점 ${review.rating}점이 제대로 눌렸는지 확인하지 못했어요.`);
    form = (await reanalyze(form)) || form;

    let open = (form.info.questions || []).filter((q) => !q.selected);
    if (unattended && open.length) {
      // 사이트가 묻는 질문(사이즈·맛 등)은 사용자만 답할 수 있다: 필수면 남겨 두고, 필수가 아니면 비워 둔다.
      const req = open.find((q) => q.required);
      if (req) throw needsUser(`사이트에서 묻는 필수 질문("${req.text}")이 있어요.`);
      open = [];
    }
    if (open.length) {
      ctl.step('추가 질문에 답을 기다리는 중');
      const resp = await ctl.wait('questions', { questions: open }, 15 * 60e3);
      if (!resp || resp.action !== 'answer') throw canceled(resp);
      ctl.step('추가 질문 고르는 중');
      for (const q of open) {
        const opt = resp.answers && resp.answers[q.id];
        if (!opt || !q.options.some((o) => o.id === opt)) continue;
        if (!(await clickMarked(form.frame, `[data-rh-opt="${opt}"]`))) problems.push(`질문 "${q.text}"`);
        await sleep(250);
      }
      form = (await reanalyze(form)) || form;
    }

    ctl.step('리뷰 글 넣는 중');
    if (form.info.minChars && review.text.length < form.info.minChars) {
      unsure.push(`이 사이트는 ${form.info.minChars}자 이상을 요구하는 것 같아요 (지금 ${review.text.length}자).`);
    }
    if (!(await fillText(form, review.text))) problems.push('리뷰 글');
    if (form.info.summary && review.summary) {
      if (!(await fillSummary(form, review.summary))) unsure.push('한줄 요약 칸에 글을 넣지 못했어요.');
    }

    if (review.photos.length) {
      ctl.step(`사진 ${review.photos.length}장 올리는 중`);
      const ph = await uploadPhotos(form, review.photos);
      if (!ph.ok) problems.push('사진');
      else {
        if (!ph.verified) unsure.push('사진이 다 올라갔는지 확인하지 못했어요.');
        if (ph.skipped) unsure.push(`이 사이트는 사진을 최대 ${review.photos.length - ph.skipped}장까지 받아서 나머지는 빼고 올렸어요.`);
      }
      if (ph.form) form = ph.form;
    }

    form = (await reanalyze(form)) || form;
    const manualCtx = { ctl, browser, platform, page: form.frame.page(), form };
    if (problems.length) {
      if (unattended) throw needsUser(`자동으로 못 한 부분이 있어요: ${problems.join(', ')}.`);
      return await finishManually({ ...manualCtx, reason: `자동으로 못 한 부분이 있어요: ${problems.join(', ')}. PC 브라우저 창에서 마저 채우고 등록해 주세요.` });
    }
    if (!settings.autoSubmit) {
      // 사용자가 직접 등록 버튼을 누르겠다고 정한 경우라 한 번에 등록할 때도 기다린다.
      return await finishManually({ ...manualCtx, reason: '내용을 모두 넣었어요. PC 브라우저 창에서 확인하고 등록 버튼을 눌러 주세요. (설정에서 "자동 등록"을 켜면 이 단계 없이 바로 올려요)' });
    }
    if (!form.info.submit) {
      if (unattended) throw needsUser('등록 버튼을 찾지 못했어요.');
      return await finishManually({ ...manualCtx, reason: '등록 버튼을 찾지 못했어요. PC 브라우저 창에서 직접 눌러 주세요.' });
    }
    if (unsure.length && unattended && settings.preview !== 'always') {
      throw needsUser(`등록 전에 확인이 필요해요: ${unsure[0]}`);
    }
    if (unsure.length || settings.preview === 'always') {
      const shot = await snapForm(form, ctl);
      ctl.step('등록 전 확인을 기다리는 중');
      const resp = await ctl.wait('preview', { shot, notes: unsure }, 15 * 60e3);
      if (resp && resp.action === 'manual') {
        return await finishManually({ ...manualCtx, reason: 'PC 브라우저 창에서 확인하고 직접 등록해 주세요.' });
      }
      if (!resp || resp.action !== 'submit') throw canceled(resp);
      form = (await reanalyze(form)) || form;
    }

    stopIfCanceled();
    ctl.step('등록하는 중');
    const outcome = await submitAndWatch({ form, browser, platform });
    if (outcome.ok && outcome.sure) return { how: 'auto', message: outcome.message };
    if (outcome.ok) {
      ctl.step('등록됐는지 목록에서 확인하는 중');
      if (!(await stillListed(browser, platform, item))) return { how: 'auto', message: outcome.message };
      if (unattended) throw needsUser('등록 버튼은 눌렀지만 목록에 아직 리뷰 쓰기 버튼이 보여요. 등록됐는지 PC 브라우저 창에서 확인해 주세요.');
      return await finishManually({ ctl, browser, platform, page: await browser.workPage(), form: null, reason: '등록 버튼은 눌렀지만 목록에 아직 리뷰 쓰기 버튼이 보여요. PC 브라우저 창에서 확인해 주세요. 등록됐다면 [완료했어요]를 눌러 주세요.' });
    }
    if (unattended) throw needsUser(`등록이 끝나지 않았어요${outcome.message ? ` ("${outcome.message}")` : ''}.`);
    const still = await reanalyze(form).catch(() => null);
    return await finishManually({
      ...manualCtx,
      form: still || null,
      reason: `등록이 끝나지 않았어요${outcome.message ? ` ("${outcome.message}")` : ''}. PC 브라우저 창에서 확인하고 마무리해 주세요.`,
    });
  } finally {
    browser.dialogs.auto = false;
    // 이번 작업 중에 열렸다가 남은 창(작성 팝업 등)은 정리한다. 작업용 탭과 사용자가 직접 연 탭은 그대로 둔다.
    for (const p of ctx.pages()) {
      if (pagesBefore.has(p) || p === browser.work || p.isClosed()) continue;
      const opener = await p.opener().catch(() => null);
      if (opener) await p.close().catch(() => {});
    }
    browser.markShown(null);
  }
}

/** 문제가 생긴 화면을 나중에 고칠 수 있도록 저장한다 (이 PC에만 저장, 개인정보가 들어 있을 수 있음). */
export async function saveDebug(browser, dir, label) {
  try {
    const ctx = browser.context;
    if (!ctx) return null;
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = path.join(dir, `${stamp}-${String(label).replace(/[^a-z0-9_-]/gi, '_')}`);
    let i = 0;
    for (const p of ctx.pages()) {
      if (p.isClosed() || p.url() === 'about:blank') continue;
      i++;
      await p.screenshot({ path: `${base}-${i}.png`, fullPage: true, timeout: 10000 }).catch(() => {});
      const html = await withTimeout(p.content().catch(() => ''), 5000, '');
      fs.writeFileSync(`${base}-${i}.html`, `<!-- ${p.url()} -->\n${html}`);
    }
    pruneDir(dir, 40);
    return base;
  } catch {
    return null;
  }
}

function pruneDir(dir, keep) {
  try {
    const files = fs.readdirSync(dir).map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t);
    for (const { f } of files.slice(keep)) fs.rmSync(path.join(dir, f), { force: true });
  } catch { /* 무시 */ }
}
