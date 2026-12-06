// 리뷰 도우미 화면 (PC·휴대폰 공용)
'use strict';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const ACTIVE = new Set(['queued', 'running', 'waiting']);

/** 작은 요소 만들기 도우미: h('div', {class:'x', onclick}, '글', child) */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false || kid === '') continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const S = {
  data: null,
  filter: 'todo',
  editId: null,
  edRating: 0,
  edTags: new Set(),
  lastGen: '',
  seed: Math.floor(Math.random() * 1e9),
  uploading: 0,
  pendingDraft: null,
  draftTimer: null,
  askJobId: null,
  askKey: '',
  askDeclined: new Set(),
  dismissed: new Set(),
  batch: new Map(), // 한 번에 등록 창: 상품 id → { on, rating }
  es: null,
  resync: false,
  booted: false,
};

// ------------------------------------------------------------------ 서버와 주고받기
async function api(method, url, body, type) {
  const headers = { 'x-rh': '1' };
  let payload;
  if (body instanceof Blob) {
    payload = body;
    headers['Content-Type'] = type || body.type || 'image/jpeg';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  let res;
  try {
    res = await fetch(url, { method, headers, body: payload, credentials: 'same-origin' });
  } catch {
    throw new Error('서버에 연결하지 못했어요. PC에서 리뷰 도우미가 켜져 있는지 확인해 주세요.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.needPin && url !== '/api/auth') {
    showPin();
    throw new Error(data.error || 'PIN을 넣어 주세요.');
  }
  if (!res.ok) throw new Error(data.error || `요청이 실패했어요 (${res.status})`);
  return data;
}

let toastTimer = null;
function toast(msg, ms = 3500) {
  const el = $('#toast');
  const host = $$('dialog[open]').pop() || document.body;
  if (el.parentElement !== host) host.appendChild(el);
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, ms);
}

function ago(ts) {
  if (!ts) return '';
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

const itemById = (id) => S.data.items.find((i) => i.id === id);
const activeJobFor = (id) => S.data.jobs.find((j) => j.itemId === id && ACTIVE.has(j.state));
const platformLabel = (p) => (S.data.platforms.find((x) => x.id === p) || {}).label || p;
const starsText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);
const btn = (label, onclick, kind = '') => h('button', { type: 'button', class: `btn small ${kind}`.trim(), onclick }, label);

// ------------------------------------------------------------------ 처음 열기 / PIN
async function boot() {
  try {
    S.data = await api('GET', '/api/state');
  } catch (e) {
    if (!$('#pinGate').hidden) return;
    $('#fatal').textContent = e.message;
    $('#fatal').hidden = false;
    return;
  }
  $('#pinGate').hidden = true;
  $('#fatal').hidden = true;
  $('#main').hidden = false;
  if (!S.booted) { S.booted = true; setInterval(() => { renderList(); renderScanInfo(); }, 60000); }
  renderAll();
  connect();
}

function showPin() {
  if (S.es) { S.es.close(); S.es = null; }
  $('#main').hidden = true;
  $('#pinGate').hidden = false;
  setTimeout(() => $('#pinInput').focus(), 50);
}

async function submitPin(ev) {
  ev.preventDefault();
  const pin = $('#pinInput').value.replace(/\D/g, '');
  const err = $('#pinErr');
  if (pin.length !== 6) { err.textContent = '6자리 숫자를 넣어 주세요.'; err.hidden = false; return; }
  try {
    await api('POST', '/api/auth', { pin });
    err.hidden = true;
    $('#pinInput').value = '';
    boot();
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
  }
}

// ------------------------------------------------------------------ 실시간 알림
function connect() {
  if (S.es) S.es.close();
  const es = new EventSource('/api/events');
  S.es = es;
  const on = (type, fn) => es.addEventListener(type, (e) => { try { fn(JSON.parse(e.data)); } catch (err) { console.error(err); } });
  on('item', (it) => {
    const i = S.data.items.findIndex((x) => x.id === it.id);
    if (i >= 0) S.data.items[i] = it; else S.data.items.unshift(it);
    renderList();
    if (it.id === S.editId) renderPhotos();
  });
  on('items', (d) => { S.data.items = d.items; S.data.scans = d.scans; renderList(); renderScanInfo(); });
  on('removed', ({ id }) => { S.data.items = S.data.items.filter((x) => x.id !== id); renderList(); });
  on('job', (j) => {
    const i = S.data.jobs.findIndex((x) => x.id === j.id);
    if (i >= 0) S.data.jobs[i] = j; else S.data.jobs.push(j);
    if (S.data.jobs.length > 30) {
      // 끝난 작업부터 덜어 낸다 (한 번에 등록으로 차례를 기다리는 작업이 많을 때도 화면에 남게).
      let extra = S.data.jobs.length - 30;
      S.data.jobs = S.data.jobs.filter((x) => { if (extra > 0 && !ACTIVE.has(x.state)) { extra--; return false; } return true; });
    }
    if (j.state === 'waiting' && navigator.vibrate) navigator.vibrate(150);
    renderJobs();
    renderList();
    renderScanButton();
    syncAsk();
  });
  on('browser', (b) => { S.data.browser = b; renderBrowser(); });
  on('settings', (s) => { S.data.settings = s; applyPlatforms(); renderScanInfo(); renderList(); });
  es.onopen = () => {
    $('#offline').hidden = true;
    if (S.resync) { S.resync = false; refresh(); }
  };
  es.onerror = () => {
    $('#offline').hidden = false;
    S.resync = true;
    if (es.readyState === EventSource.CLOSED) setTimeout(() => { if (S.es === es) refresh().then(() => connect()); }, 3000);
  };
}

async function refresh() {
  try {
    S.data = await api('GET', '/api/state');
    $('#offline').hidden = true;
    renderAll();
  } catch { /* 다음에 다시 */ }
}

// ------------------------------------------------------------------ 그리기
function renderAll() {
  $('#demoBadge').hidden = !S.data.demo;
  applyPlatforms();
  renderBrowser();
  renderScanInfo();
  renderScanButton();
  renderJobs();
  renderList();
  syncAsk();
}

/** 쿠팡을 안 쓰면(설정 "쿠팡도 찾기" 꺼짐) 쿠팡 버튼을 숨긴다. */
const coupangOn = () => Boolean(S.data.settings.scanCoupang);
const shownPlatforms = () => S.data.platforms.filter((p) => p.id !== 'coupang' || coupangOn());
function applyPlatforms() {
  document.body.classList.toggle('no-coupang', !coupangOn());
}

function renderBrowser() {
  const b = S.data.browser || {};
  const el = $('#browserState');
  el.className = 'browser-state' + (b.running ? ' on' : b.error ? ' bad' : '');
  el.textContent = b.running ? 'PC 브라우저 열림' : b.error ? '브라우저 문제' : 'PC 브라우저 꺼짐';
  el.title = b.error || (b.running ? `${b.exe || '브라우저'} 창이 열려 있어요` : '필요할 때 자동으로 켜져요');
}

function renderScanInfo() {
  const parts = shownPlatforms().map((p) => {
    const sc = S.data.scans && S.data.scans[p.id];
    return `${p.label} ${sc ? `${ago(sc.at)} 확인` : '아직 안 찾아봄'}`;
  });
  $('#scanInfo').textContent = parts.join(' · ');
}

function renderScanButton() {
  const busy = S.data.jobs.some((j) => j.type === 'scan' && ACTIVE.has(j.state));
  const b = $('#btnScan');
  b.disabled = busy;
  b.textContent = busy ? '찾는 중…' : '작성할 리뷰 찾기';
}

function waitLabel(w) {
  if (!w) return '';
  if (w.kind === 'questions') return '추가 질문에 답해 주세요';
  if (w.kind === 'preview') return '등록 전에 확인해 주세요';
  if (w.kind === 'manual') return 'PC 브라우저에서 마무리해 주세요';
  return '확인이 필요해요';
}

function renderJobs() {
  const box = $('#jobs');
  const jobs = S.data.jobs;
  const active = jobs.filter((j) => ACTIVE.has(j.state));
  const recent = jobs
    .filter((j) => !ACTIVE.has(j.state) && !S.dismissed.has(j.id) && Date.now() - (j.finishedAt || 0) < 15 * 60e3)
    .slice(-4)
    .reverse();
  const posts = active.filter((j) => j.type === 'post');
  const head = posts.length >= 2
    ? h('div', { class: 'jobs-head' }, h('span', { class: 'grow muted small' }, `리뷰 ${posts.length}개를 차례로 올리는 중이에요. PC 브라우저 창은 닫지 말아 주세요.`), btn('남은 등록 모두 취소', cancelAllPosts, 'ghost'))
    : null;
  box.replaceChildren(...[head].filter(Boolean), ...active.map(jobRow), ...recent.map(jobRow));
  box.hidden = !active.length && !recent.length;
}

function jobRow(j) {
  const live = ACTIVE.has(j.state);
  const icon = live
    ? (j.state === 'waiting' ? h('span', { class: 'dot warn' }) : h('span', { class: 'spin' }))
    : h('span', { class: `dot ${j.state === 'done' ? 'ok' : j.state === 'failed' ? 'bad' : ''}` });
  const text = live ? (j.state === 'waiting' ? waitLabel(j.wait) : (j.step || '진행 중')) : j.message;
  const acts = [];
  if (j.state === 'waiting') acts.push(btn('확인하기', () => openAsk(j.id), 'primary'));
  if (live) acts.push(btn('취소', () => cancelJob(j.id), 'ghost'));
  const err = j.error || {};
  if (j.state === 'failed' && (err.code === 'need_login' || err.code === 'blocked') && err.platform) acts.push(btn(`${platformLabel(err.platform)} 로그인`, () => login(err.platform)));
  if (j.state === 'failed' && (err.code === 'list_not_found' || err.code === 'blocked') && err.platform) acts.push(btn('지금 화면에서 찾기', () => scan(err.platform, 'current')));
  if (!live) acts.push(h('button', { type: 'button', class: 'icon-btn small', 'aria-label': '알림 닫기', onclick: () => { S.dismissed.add(j.id); renderJobs(); } }, '✕'));
  return h('div', { class: `job job-${j.state}` },
    icon,
    h('div', { class: 'job-main' }, h('div', { class: 'job-title' }, j.title), h('div', { class: 'job-text' }, text)),
    h('div', { class: 'job-act' }, acts));
}

function thumb(it) {
  const ph = () => h('div', { class: 'thumb-ph' }, (it.name || '?').replace(/^\[[^\]]*\]\s*/, '').slice(0, 1));
  const wrap = h('div', { class: 'thumb-wrap' });
  if (it.image) {
    const img = h('img', { class: 'thumb', src: it.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => img.replaceWith(ph()));
    wrap.append(img);
  } else {
    wrap.append(ph());
  }
  return wrap;
}

function renderList() {
  if (!S.data) return;
  const todo = [];
  const done = [];
  const other = [];
  for (const it of S.data.items) {
    if (it.status === 'done') done.push(it);
    else if (it.status === 'skipped' || it.status === 'gone') other.push(it);
    else todo.push(it);
  }
  done.sort((a, b) => (b.postedAt || 0) - (a.postedAt || 0));
  $('#cntTodo').textContent = todo.length;
  $('#cntDone').textContent = done.length;
  $('#cntOther').textContent = other.length;
  for (const t of $$('.tabs [data-filter]')) t.setAttribute('aria-selected', String(t.dataset.filter === S.filter));
  const list = { todo, done, other }[S.filter];
  $('#list').replaceChildren(...list.map(card));
  renderBatchBar();
  const empty = $('#empty');
  empty.hidden = list.length > 0;
  if (!list.length) {
    const scanned = S.data.platforms.some((p) => S.data.scans && S.data.scans[p.id]);
    const where = coupangOn() ? '네이버·쿠팡' : '네이버';
    empty.textContent = S.filter === 'todo'
      ? (scanned ? '지금 작성할 리뷰가 없어요.' : `[작성할 리뷰 찾기]를 누르면 ${where}에서 리뷰를 쓸 수 있는 상품을 가져와요.`)
      : S.filter === 'done' ? '아직 등록한 리뷰가 없어요.' : '건너뛴 상품이 없어요.';
  }
}

/** 한 번에 올릴 수 있는 상품: 아직 안 올렸고(실패 포함) 지금 작업 중이 아닌 것 */
const batchable = () => S.data.items.filter((it) => (it.status === 'pending' || it.status === 'error') && !activeJobFor(it.id));

function renderBatchBar() {
  const n = batchable().length;
  $('#batchBar').hidden = S.filter !== 'todo' || n === 0;
  $('#btnBatch').textContent = `한 번에 등록 (${n}개)`;
}

function card(it) {
  const job = activeJobFor(it.id);
  const d = it.draft || {};
  let status;
  if (job) {
    status = h('div', { class: 'st st-busy' }, job.state === 'waiting' ? h('span', { class: 'dot warn' }) : h('span', { class: 'spin' }),
      job.state === 'waiting' ? waitLabel(job.wait) : (job.state === 'queued' ? '차례를 기다리는 중' : (job.step || '진행 중')));
  } else if (it.status === 'error') {
    status = h('div', { class: 'st st-err' }, it.error || '등록하지 못했어요');
  } else if (it.status === 'done') {
    status = h('div', { class: 'st st-done' }, `${ago(it.postedAt)} 등록했어요${it.how === 'manual' ? ' (직접 마무리)' : ''}`);
  } else if (it.status === 'skipped') {
    status = h('div', { class: 'st' }, '건너뛴 상품이에요');
  } else if (it.status === 'gone') {
    status = h('div', { class: 'st' }, '목록에서 사라졌어요 (이미 썼거나 작성 기간이 지났을 수 있어요)');
  } else if (d.rating) {
    status = h('div', { class: 'st st-draft' }, h('span', { class: 'stars-mini' }, starsText(d.rating)),
      d.text ? '글 준비됨' : '글 아직', d.photos && d.photos.length ? `· 사진 ${d.photos.length}장` : '');
  } else {
    status = h('div', { class: 'st' }, '아직 안 썼어요');
  }

  const acts = [];
  if (job) {
    if (job.state === 'waiting') acts.push(btn('확인하기', () => openAsk(job.id), 'primary'));
    acts.push(btn('취소', () => cancelJob(job.id), 'ghost'));
  } else if (it.status === 'pending' || it.status === 'error') {
    acts.push(btn(it.status === 'error' ? '다시 하기' : '리뷰 쓰기', () => openEditor(it.id), 'primary'));
  } else if (it.status === 'skipped' || it.status === 'gone') {
    acts.push(btn('되돌리기', () => setStatus(it.id, 'pending')));
    if (it.status === 'gone') acts.push(btn('지우기', () => removeItem(it.id), 'ghost'));
  }
  const special = it.kind && /한\s*달|재구매|포토|동영상/.test(it.kind);
  return h('article', { class: 'item', 'data-id': it.id },
    thumb(it),
    h('div', { class: 'item-main' },
      h('div', { class: 'item-meta' },
        h('span', { class: `pf pf-${it.platform}` }, platformLabel(it.platform)),
        special ? h('span', { class: 'kind' }, it.kind) : null,
        it.date ? h('span', { class: 'muted' }, it.date) : null),
      h('div', { class: 'item-name' }, it.name || '(상품 이름을 읽지 못했어요)'),
      it.option ? h('div', { class: 'item-opt' }, it.option) : null,
      status),
    acts.length ? h('div', { class: 'item-act' }, acts) : null);
}

// ------------------------------------------------------------------ 버튼 동작
async function scan(platform, mode = 'auto') {
  try {
    await api('POST', '/api/scan', { platform, mode });
    if (S.filter !== 'todo') { S.filter = 'todo'; renderList(); }
  } catch (e) { toast(e.message); }
}

async function login(platform) {
  try {
    const r = await api('POST', '/api/login', { platform });
    toast(r.message || `PC에 뜬 브라우저 창에서 ${platformLabel(platform)}에 로그인해 주세요. 로그인한 뒤 [작성할 리뷰 찾기]를 누르면 돼요.`, 8000);
  } catch (e) { toast(e.message, 6000); }
}

async function cancelAllPosts() {
  if (!confirm('차례를 기다리는 리뷰 등록을 모두 취소할까요? (지금 올리고 있는 상품은 등록 버튼을 누르기 전이면 멈춰요)')) return;
  try {
    const r = await api('POST', '/api/jobs/cancel-posts');
    toast(r.canceled ? `${r.canceled}개를 취소했어요.` : '취소할 등록이 없어요.');
  } catch (e) { toast(e.message); }
}

// ------------------------------------------------------------------ 한 번에 등록 창
function openBatch() {
  const list = batchable();
  if (!list.length) { toast('올릴 상품이 없어요. [작성할 리뷰 찾기]를 먼저 눌러 주세요.'); return; }
  const prev = S.batch;
  S.batch = new Map(list.map((it) => {
    const p = prev.get(it.id);
    // 실패했던 상품은 같은 이유로 또 안 될 수 있어서 처음에는 빼 둔다.
    return [it.id, p || { on: it.status === 'pending', rating: (it.draft && it.draft.rating) || 5 }];
  }));
  renderBatch();
  const dlg = $('#batch');
  if (!dlg.open) dlg.showModal();
  $('#batch .sheet-body').scrollTop = 0;
}

function batchHint(it, sel) {
  if (it.status === 'error' && it.error) return h('div', { class: 'batch-hint err' }, `지난번: ${it.error}`);
  const d = it.draft || {};
  const keep = d.rating === sel.rating && (d.text || '').trim().length >= 10;
  return h('div', { class: 'batch-hint' }, keep ? '써 둔 글로 올려요' : `${S.data.ratingLabels[sel.rating]} · 별점에 맞춰 글을 만들어요`);
}

function batchRow(it) {
  const sel = S.batch.get(it.id);
  const stars = h('div', { class: 'mini-stars', role: 'radiogroup', 'aria-label': '별점' },
    [1, 2, 3, 4, 5].map((n) => h('button', {
      type: 'button',
      role: 'radio',
      class: n <= sel.rating ? 'on' : '',
      'aria-checked': String(n === sel.rating),
      'aria-label': `${n}점`,
      'data-star': n,
      onclick: () => { sel.rating = n; sel.on = true; renderBatch(); },
    }, '★')));
  return h('li', { class: `batch-row${sel.on ? '' : ' off'}`, 'data-id': it.id },
    h('input', {
      type: 'checkbox',
      checked: sel.on,
      'aria-label': `${it.name || '상품'} 올리기`,
      onchange: (ev) => { sel.on = ev.target.checked; renderBatch(); },
    }),
    thumb(it),
    h('div', { class: 'item-main' },
      h('div', { class: 'item-meta' },
        h('span', { class: `pf pf-${it.platform}` }, platformLabel(it.platform)),
        it.date ? h('span', { class: 'muted' }, it.date) : null),
      h('div', { class: 'item-name' }, it.name || '(상품 이름을 읽지 못했어요)'),
      stars,
      batchHint(it, sel)));
}

function renderBatch() {
  const items = batchable().filter((it) => S.batch.has(it.id));
  const box = $('#batchList');
  const scroll = $('#batch .sheet-body').scrollTop;
  box.replaceChildren(...items.map(batchRow));
  $('#batch .sheet-body').scrollTop = scroll;
  const n = items.filter((it) => S.batch.get(it.id).on).length;
  $('#batchAll').checked = n > 0 && n === items.length;
  $('#batchAll').indeterminate = n > 0 && n < items.length;
  $('#batchCount').textContent = `${n} / ${items.length}개`;
  const go = $('#batchGo');
  go.disabled = n === 0;
  go.textContent = n ? `${n}개 등록하기` : '등록하기';
}

async function submitBatch() {
  const items = batchable()
    .filter((it) => S.batch.has(it.id) && S.batch.get(it.id).on)
    .map((it) => ({ id: it.id, rating: S.batch.get(it.id).rating }));
  if (!items.length) { toast('올릴 상품을 골라 주세요.'); return; }
  const low = items.filter((x) => x.rating <= 2).length;
  if (low && !confirm(`별점 2점 이하가 ${low}개 있어요. 이대로 올릴까요?`)) return;
  const go = $('#batchGo');
  go.disabled = true;
  try {
    const r = await api('POST', '/api/batch-post', { items });
    S.batch = new Map();
    $('#batch').close('sent');
    toast(`${r.jobs.length}개를 차례로 올릴게요. PC 브라우저 창은 닫지 말고 그대로 두세요.${r.skipped ? ` (${r.skipped}개는 지금 올릴 수 없어서 뺐어요)` : ''}`, 6000);
  } catch (e) {
    toast(e.message, 5000);
  } finally {
    go.disabled = false;
  }
}

async function showBrowser() {
  try { await api('POST', '/api/browser/show'); toast('PC의 브라우저 창을 앞으로 가져왔어요.'); } catch (e) { toast(e.message); }
}

async function cancelJob(id) {
  try { await api('POST', `/api/jobs/${id}/cancel`); } catch (e) { toast(e.message); }
}

async function setStatus(id, status) {
  try { await api('PUT', `/api/items/${id}`, { status }); } catch (e) { toast(e.message); }
}

async function removeItem(id) {
  try { await api('DELETE', `/api/items/${id}`); } catch (e) { toast(e.message); }
}

// ------------------------------------------------------------------ 리뷰 쓰기 창
function openEditor(id) {
  const it = itemById(id);
  if (!it) return;
  S.editId = id;
  const d = it.draft || {};
  S.edRating = d.rating || 0;
  S.edTags = new Set(d.tags || []);
  S.lastGen = d.text || '';
  $('#edThumb').replaceChildren(...thumb(it).childNodes);
  $('#edName').textContent = it.name || '(상품 이름을 읽지 못했어요)';
  $('#edOption').textContent = it.option || '';
  $('#edPlatform').textContent = [platformLabel(it.platform), it.kind && /한\s*달|재구매/.test(it.kind) ? it.kind : '', it.date].filter(Boolean).join(' · ');
  $('#edMemo').value = d.memo || '';
  $('#edText').value = d.text || '';
  $('#edSummary').value = d.summary || '';
  $('#edSummaryWrap').hidden = it.platform !== 'coupang';
  const ai = Boolean(S.data.settings.useAI);
  $('#edAiWrap').hidden = !ai;
  $('#edAi').checked = ai;
  $('#edNotice').hidden = true;
  $('#edGen').textContent = d.text ? '다시 만들기' : '글 만들기';
  renderStars();
  renderChips();
  updateCount();
  renderPhotos();
  const dlg = $('#editor');
  if (!dlg.open) dlg.showModal();
  $('#editor .sheet-body').scrollTop = 0;
}

function renderStars() {
  for (const b of $$('#edStars [data-star]')) {
    const n = Number(b.dataset.star);
    b.classList.toggle('on', n <= S.edRating);
    b.setAttribute('aria-checked', String(n === S.edRating));
  }
  const label = $('#edStarLabel');
  label.textContent = S.edRating ? `${S.edRating}점 · ${S.data.ratingLabels[S.edRating]}` : '별점을 골라 주세요';
  label.classList.toggle('set', Boolean(S.edRating));
}

function renderChips() {
  const mk = (group) => S.data.tags.filter((t) => t.group === group).map((t) => h('button', {
    type: 'button',
    class: 'chip',
    'aria-pressed': String(S.edTags.has(t.id)),
    'data-tag': t.id,
    onclick: () => {
      if (S.edTags.has(t.id)) {
        S.edTags.delete(t.id);
      } else {
        S.edTags.add(t.id);
        if (t.opp) S.edTags.delete(t.opp); // "배송이 빨라요"와 "배송이 느려요"를 같이 고르지 않게
      }
      for (const c of $$('#edGood .chip, #edBad .chip')) c.setAttribute('aria-pressed', String(S.edTags.has(c.dataset.tag)));
      saveDraftSoon({ tags: [...S.edTags] });
    },
  }, t.label));
  $('#edGood').replaceChildren(...mk('good'));
  $('#edBad').replaceChildren(...mk('bad'));
}

function updateCount() {
  const n = $('#edText').value.trim().length;
  $('#edCount').textContent = n;
  $('#edCount').parentElement.classList.toggle('short', n > 0 && n < 10);
}

function renderPhotos() {
  const it = itemById(S.editId);
  if (!it) return;
  const photos = (it.draft && it.draft.photos) || [];
  const tiles = photos.map((name) => h('div', { class: 'ph' },
    h('img', { src: `/api/photos/${it.id}/${name}`, alt: '올린 사진' }),
    h('button', { type: 'button', class: 'ph-del', 'aria-label': '사진 빼기', onclick: () => delPhoto(it.id, name) }, '✕')));
  for (let i = 0; i < S.uploading; i++) tiles.push(h('div', { class: 'ph' }, h('span', { class: 'spin' })));
  $('#edPhotos').replaceChildren(...tiles);
  $('#edAddPhoto').hidden = photos.length + S.uploading >= 10;
  $('#edPhotoCount').textContent = photos.length ? `(${photos.length}/10)` : '';
}

function saveDraftSoon(patch) {
  S.pendingDraft = { ...(S.pendingDraft || {}), ...patch };
  clearTimeout(S.draftTimer);
  S.draftTimer = setTimeout(flushDraft, 700);
}

async function flushDraft() {
  clearTimeout(S.draftTimer);
  const patch = S.pendingDraft;
  const id = S.editId;
  S.pendingDraft = null;
  if (!patch || !id) return;
  try { await api('PUT', `/api/items/${id}`, { draft: patch }); } catch { /* 작업 중이면 저장하지 않음 */ }
}

async function closeEditor() {
  await flushDraft();
  S.editId = null;
  const dlg = $('#editor');
  if (dlg.open) dlg.close();
}

async function generate() {
  const it = itemById(S.editId);
  if (!it) return;
  if (!S.edRating) {
    toast('별점을 먼저 골라 주세요.');
    const st = $('#edStars');
    st.classList.remove('shake');
    void st.offsetWidth;
    st.classList.add('shake');
    return;
  }
  const cur = $('#edText').value.trim();
  if (cur && cur !== S.lastGen.trim() && !confirm('직접 고친 글이 있어요. 새로 만든 글로 바꿀까요?')) return;
  await flushDraft();
  const useAI = !$('#edAiWrap').hidden && $('#edAi').checked;
  const b = $('#edGen');
  b.disabled = true;
  b.textContent = useAI ? 'AI가 쓰는 중…' : '만드는 중…';
  try {
    S.seed += 1;
    const r = await api('POST', `/api/items/${it.id}/draft`, { rating: S.edRating, tags: [...S.edTags], memo: $('#edMemo').value, useAI, seed: S.seed });
    $('#edText').value = r.text;
    if (!$('#edSummaryWrap').hidden) $('#edSummary').value = r.summary;
    S.lastGen = r.text;
    updateCount();
    $('#edNotice').textContent = r.notice || '';
    $('#edNotice').hidden = !r.notice;
  } catch (e) {
    toast(e.message);
  } finally {
    b.disabled = false;
    b.textContent = '다시 만들기';
  }
}

async function submitPost() {
  const it = itemById(S.editId);
  if (!it) return;
  const text = $('#edText').value.trim();
  if (!S.edRating) { toast('별점을 골라 주세요.'); return; }
  if (text.length < 10) { toast('리뷰 글을 10자 이상 써 주세요. [글 만들기]를 눌러도 돼요.'); return; }
  if (S.uploading) { toast('사진을 올리는 중이에요. 잠시만 기다려 주세요.'); return; }
  await flushDraft();
  const b = $('#edPost');
  b.disabled = true;
  try {
    await api('POST', `/api/items/${it.id}/post`, { rating: S.edRating, text, summary: $('#edSummaryWrap').hidden ? '' : $('#edSummary').value.trim() });
    await closeEditor();
    toast(S.data.local ? '등록을 시작했어요. 브라우저 창에서 진행돼요.' : '등록을 시작했어요. PC 브라우저에서 진행돼요.');
  } catch (e) {
    toast(e.message, 5000);
  } finally {
    b.disabled = false;
  }
}

async function skipItem() {
  const id = S.editId;
  await closeEditor();
  if (id) await setStatus(id, 'skipped');
}

/** 사진을 줄이고(긴 쪽 1920px) JPEG로 새로 저장한다: 위치 정보 등 숨은 정보가 빠진다. */
async function shrinkImage(file, max = 1920) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w0 = img.naturalWidth;
    const h0 = img.naturalHeight;
    if (!w0 || !h0) throw new Error('size');
    const scale = Math.min(1, max / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const hh = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = hh;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, hh);
    ctx.drawImage(img, 0, 0, w, hh);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.88));
    if (blob && blob.size) return blob;
  } catch { /* 이 브라우저가 못 읽는 형식: 원본을 보내면 서버가 처리하거나 알려 준다 */ } finally {
    URL.revokeObjectURL(url);
  }
  return file;
}

async function uploadFiles(fileList) {
  const it = itemById(S.editId);
  if (!it) return;
  const files = [...fileList];
  const room = 10 - ((it.draft && it.draft.photos) || []).length - S.uploading;
  if (room <= 0) { toast('사진은 10장까지 올릴 수 있어요.'); return; }
  if (files.length > room) toast(`사진은 10장까지라 ${room}장만 올릴게요.`);
  const list = files.slice(0, room);
  S.uploading += list.length;
  renderPhotos();
  for (const f of list) {
    try {
      const blob = await shrinkImage(f);
      await api('POST', `/api/items/${it.id}/photos`, blob, blob.type || f.type || 'image/jpeg');
    } catch (e) {
      toast(e.message, 5000);
    } finally {
      S.uploading -= 1;
      renderPhotos();
    }
  }
}

async function delPhoto(id, name) {
  try { await api('DELETE', `/api/items/${id}/photos/${name}`); } catch (e) { toast(e.message); }
}

// ------------------------------------------------------------------ 작업 중 확인 창
function syncAsk() {
  const dlg = $('#ask');
  if (S.askJobId) {
    const j = S.data.jobs.find((x) => x.id === S.askJobId);
    const key = j && j.wait ? `${j.id}:${j.wait.since}` : '';
    if (!j || j.state !== 'waiting' || key !== S.askKey) {
      S.askJobId = null;
      S.askKey = '';
      if (dlg.open) dlg.close('auto');
    } else {
      return;
    }
  }
  const waiting = S.data.jobs.find((j) => j.state === 'waiting' && j.wait && !S.askDeclined.has(`${j.id}:${j.wait.since}`));
  if (waiting && !$$('dialog[open]').length) openAsk(waiting.id);
}

function openAsk(id) {
  const j = S.data.jobs.find((x) => x.id === id);
  if (!j || j.state !== 'waiting' || !j.wait) return;
  const w = j.wait;
  S.askJobId = id;
  S.askKey = `${j.id}:${w.since}`;
  $('#askItem').textContent = j.title;
  const body = $('#askBody');
  const foot = $('#askFoot');
  const shot = w.shot ? h('img', { class: 'shot', src: `/api/shots/${w.shot}`, alt: '작성 화면' }) : null;

  if (w.kind === 'questions') {
    $('#askTitle').textContent = '사이트에서 추가로 묻는 질문이 있어요';
    body.replaceChildren(
      h('p', { class: 'muted small' }, '실제로 느낀 것에 맞게 골라 주세요. (필수)가 아닌 질문은 안 골라도 돼요.'),
      ...w.questions.map((q) => h('fieldset', { class: 'q' },
        h('legend', {}, q.text, q.required ? h('span', { class: 'req' }, ' (필수)') : null),
        h('div', { class: 'chips' }, q.options.map((o) => h('label', { class: 'chip' },
          h('input', { type: 'radio', name: `ask-${q.id}`, value: o.id }), h('span', {}, o.label)))))));
    foot.replaceChildren(h('span', { class: 'grow' }), btn('취소', () => respond('cancel'), 'ghost'), btn('다 골랐어요', () => {
      const answers = {};
      for (const q of w.questions) {
        const c = $(`input[name="ask-${q.id}"]:checked`, body);
        if (c) answers[q.id] = c.value;
        else if (q.required) { toast(`"${q.text}"에 답을 골라 주세요.`); return; }
      }
      respond('answer', answers);
    }, 'primary'));
  } else if (w.kind === 'preview') {
    $('#askTitle').textContent = '이대로 등록할까요?';
    body.replaceChildren(
      w.notes && w.notes.length ? h('ul', { class: 'notes' }, w.notes.map((n) => h('li', {}, n))) : null,
      shot || h('p', { class: 'muted' }, '화면을 찍지 못했어요. PC 브라우저 창에서 확인해 주세요.'));
    foot.replaceChildren(btn('취소', () => respond('cancel'), 'ghost'), h('span', { class: 'grow' }), btn('PC에서 직접 할게요', () => respond('manual')), btn('등록하기', () => respond('submit'), 'primary'));
  } else {
    $('#askTitle').textContent = 'PC 브라우저에서 마무리해 주세요';
    body.replaceChildren(
      h('p', {}, w.reason || ''),
      h('p', { class: 'muted small' }, '등록이 끝나면 대부분 저절로 알아채요. 알아채지 못하면 [완료했어요]를 눌러 주세요. 안 올릴 거면 [취소]를 누르면 다시 "작성할 리뷰"로 돌아가요.'),
      shot);
    foot.replaceChildren(btn('취소', () => respond('cancel'), 'ghost'), h('span', { class: 'grow' }), btn('PC 브라우저 보기', showBrowser), btn('완료했어요', () => respond('done'), 'primary'));
  }
  const dlg = $('#ask');
  if (!dlg.open) dlg.showModal();
}

async function respond(action, answers) {
  const id = S.askJobId;
  if (!id) return;
  for (const b of $$('#askFoot button')) b.disabled = true;
  try {
    await api('POST', `/api/jobs/${id}/respond`, { action, answers });
    S.askJobId = null;
    S.askKey = '';
    $('#ask').close('answered');
  } catch (e) {
    toast(e.message);
  } finally {
    for (const b of $$('#askFoot button')) b.disabled = false;
  }
}

// ------------------------------------------------------------------ 설정 창
function openSettings() {
  const s = S.data.settings;
  $('#setAuto').checked = s.autoSubmit;
  $('#setPreview').value = s.preview;
  $('#setCoupang').checked = Boolean(s.scanCoupang);
  $('#setAI').checked = s.useAI;
  $('#setModel').value = s.aiModel;
  $('#setModelRow').hidden = !s.useAI;
  $('#setUrlNaver').value = s.listUrls.naver || '';
  $('#setUrlCoupang').value = s.listUrls.coupang || '';
  $('#setBrowser').value = s.browserPath || '';
  $('#setMore').value = s.scanMore;
  const ph = S.data.phone;
  $('#setPhone').hidden = !ph;
  if (ph) {
    $('#phoneUrls').replaceChildren(...(ph.urls.length ? ph.urls.map((u) => h('li', {}, u)) : [h('li', { class: 'muted' }, '휴대폰 접속이 꺼져 있거나 와이파이 주소를 찾지 못했어요.')]));
    $('#phonePin').textContent = ph.pin;
  }
  $('#histCount').textContent = S.data.historyCount ? `${S.data.historyCount}건` : '';
  $('#histWrap').open = false;
  $('#aboutLine').textContent = `리뷰 도우미 v${S.data.version}${S.data.demo ? ' · 체험 모드 (가짜 쇼핑몰)' : ''}`;
  $('#settings').showModal();
}

async function saveSetting(patch) {
  try {
    const r = await api('PUT', '/api/settings', patch);
    S.data.settings = r.settings;
    $('#setModelRow').hidden = !r.settings.useAI;
    applyPlatforms();
    renderScanInfo();
    renderList();
    toast('저장했어요.', 1500);
  } catch (e) { toast(e.message); }
}

async function loadHistory() {
  try {
    const { history } = await api('GET', '/api/history');
    const list = $('#histList');
    if (!history.length) { list.replaceChildren(h('li', { class: 'muted' }, '아직 기록이 없어요.')); return; }
    list.replaceChildren(...history.slice(0, 100).map((e) => h('li', {},
      h('div', { class: 'h-top' },
        h('span', { class: 'muted' }, new Date(e.at).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })),
        h('span', { class: `pf pf-${e.platform}` }, platformLabel(e.platform)),
        e.rating ? h('span', { class: 'stars-mini', style: 'color:var(--star)' }, starsText(e.rating)) : null,
        e.result === 'failed' ? h('span', { class: 'h-fail' }, '실패') : h('span', {}, e.how === 'manual' ? '직접 마무리' : '자동 등록')),
      h('div', {}, e.name || ''),
      e.result === 'failed' ? h('div', { class: 'h-text h-fail' }, e.message || '') : (e.text ? h('div', { class: 'h-text' }, e.text) : null))));
  } catch (e) { toast(e.message); }
}

// ------------------------------------------------------------------ 이벤트 연결
function bind() {
  $('#pinForm').addEventListener('submit', submitPin);
  $('#btnScan').addEventListener('click', () => scan('all'));
  $('#btnShow').addEventListener('click', showBrowser);
  $('#btnSettings').addEventListener('click', openSettings);
  $('#btnBatch').addEventListener('click', openBatch);
  $('#batchGo').addEventListener('click', submitBatch);
  $('#batchAll').addEventListener('change', (ev) => {
    for (const sel of S.batch.values()) sel.on = ev.target.checked;
    renderBatch();
  });
  for (const b of $$('[data-login]')) b.addEventListener('click', () => login(b.dataset.login));
  for (const b of $$('[data-current]')) b.addEventListener('click', () => scan(b.dataset.current, 'current'));
  for (const t of $$('.tabs [data-filter]')) t.addEventListener('click', () => { S.filter = t.dataset.filter; renderList(); });

  // 창 닫기 (✕, 바깥 누르기)
  for (const dlg of $$('dialog.sheet')) {
    dlg.addEventListener('click', (ev) => { if (ev.target === dlg) dlg.close('backdrop'); });
    for (const b of $$('[data-close]', dlg)) b.addEventListener('click', () => dlg.close('x'));
  }
  $('#editor').addEventListener('close', () => { flushDraft(); S.editId = null; setTimeout(syncAsk, 0); });
  $('#settings').addEventListener('close', () => setTimeout(syncAsk, 0));
  $('#batch').addEventListener('close', () => setTimeout(syncAsk, 0));
  $('#ask').addEventListener('close', () => {
    const rv = $('#ask').returnValue;
    if (S.askKey && rv !== 'answered' && rv !== 'auto') S.askDeclined.add(S.askKey);
    S.askJobId = null;
    S.askKey = '';
    $('#ask').returnValue = '';
  });

  // 리뷰 쓰기
  for (const b of $$('#edStars [data-star]')) {
    b.addEventListener('click', () => {
      S.edRating = Number(b.dataset.star);
      renderStars();
      saveDraftSoon({ rating: S.edRating });
    });
  }
  $('#edMemo').addEventListener('input', () => saveDraftSoon({ memo: $('#edMemo').value }));
  $('#edText').addEventListener('input', () => { updateCount(); saveDraftSoon({ text: $('#edText').value }); });
  $('#edSummary').addEventListener('input', () => saveDraftSoon({ summary: $('#edSummary').value }));
  $('#edGen').addEventListener('click', generate);
  $('#edPost').addEventListener('click', submitPost);
  $('#edSkip').addEventListener('click', skipItem);
  $('#edFile').addEventListener('change', (ev) => { uploadFiles(ev.target.files); ev.target.value = ''; });

  // 설정
  $('#setAuto').addEventListener('change', (e) => saveSetting({ autoSubmit: e.target.checked }));
  $('#setPreview').addEventListener('change', (e) => saveSetting({ preview: e.target.value }));
  $('#setCoupang').addEventListener('change', (e) => saveSetting({ scanCoupang: e.target.checked }));
  $('#setAI').addEventListener('change', (e) => saveSetting({ useAI: e.target.checked }));
  $('#setModel').addEventListener('change', (e) => saveSetting({ aiModel: e.target.value }));
  $('#setUrlNaver').addEventListener('change', (e) => saveSetting({ listUrls: { naver: e.target.value } }));
  $('#setUrlCoupang').addEventListener('change', (e) => saveSetting({ listUrls: { coupang: e.target.value } }));
  $('#setBrowser').addEventListener('change', (e) => saveSetting({ browserPath: e.target.value }));
  $('#setMore').addEventListener('change', (e) => saveSetting({ scanMore: Number(e.target.value) }));
  $('#histWrap').addEventListener('toggle', () => { if ($('#histWrap').open) loadHistory(); });
  $('#btnHistClear').addEventListener('click', async () => {
    if (!confirm('기록을 모두 지울까요?')) return;
    try { await api('DELETE', '/api/history'); S.data.historyCount = 0; $('#histCount').textContent = ''; loadHistory(); } catch (e) { toast(e.message); }
  });
  $('#btnPinReset').addEventListener('click', async () => {
    if (!confirm('PIN을 바꾸면 휴대폰 등 다른 기기에서 PIN을 다시 넣어야 해요. 바꿀까요?')) return;
    try {
      const r = await api('POST', '/api/pin/reset');
      S.data.phone.pin = r.pin;
      $('#phonePin').textContent = r.pin;
      toast('PIN을 바꿨어요.');
    } catch (e) { toast(e.message); }
  });
}

bind();
boot();
