// JSON 파일 하나에 모든 상태를 저장한다 (작성할 리뷰 목록, 초안, 설정, 기록).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { hash, norm } from './util.js';

export const PLATFORMS = ['naver'];

export const DEFAULT_SETTINGS = Object.freeze({
  autoSubmit: true, // 등록 버튼까지 누를지 (끄면 PC 화면에서 직접 누름)
  preview: 'uncertain', // 'uncertain': 확실하지 않을 때만 등록 전 화면 확인, 'always': 항상 확인
  useAI: false, // AI(Claude)로 문장 다듬기
  aiModel: 'claude-opus-5-5',
  browserPath: '', // 비우면 크롬 → 엣지 순서로 찾음
  listUrls: { naver: '' }, // 직접 정한 목록 주소 (비우면 자동)
  scanMore: 2, // 목록에서 "더보기"를 몇 번까지 누를지
});

const ITEM_STATUSES = new Set(['pending', 'posting', 'manual', 'done', 'skipped', 'gone', 'error']);
const MAX_HISTORY = 500;

function emptyDraft() {
  return { rating: 0, tags: [], memo: '', text: '', summary: '', photos: [] };
}

function cleanUrl(v) {
  const s = norm(v);
  if (!s) return '';
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) ? u.toString() : '';
  } catch {
    return '';
  }
}

export function itemIdFor(platform, key) {
  return `${platform}-${hash(key)}`;
}

function normalize(raw) {
  const d = raw && typeof raw === 'object' ? raw : {};
  const s = d.settings && typeof d.settings === 'object' ? d.settings : {};
  // 아는 설정만 남긴다 (예전 버전에 있던 쿠팡 설정 같은 건 버린다).
  const settings = { ...DEFAULT_SETTINGS };
  for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in s && k !== 'listUrls') settings[k] = s[k];
  settings.listUrls = Object.fromEntries(PLATFORMS.map((p) => [p, String((s.listUrls || {})[p] || '')]));
  const items = {};
  for (const [id, it] of Object.entries(d.items || {})) {
    if (!it || !PLATFORMS.includes(it.platform)) continue;
    items[id] = {
      id,
      platform: it.platform,
      key: String(it.key || ''),
      name: String(it.name || ''),
      option: String(it.option || ''),
      date: String(it.date || ''),
      image: String(it.image || ''),
      href: String(it.href || ''),
      kind: String(it.kind || ''),
      listUrl: String(it.listUrl || ''),
      firstSeen: it.firstSeen || Date.now(),
      lastSeen: it.lastSeen || Date.now(),
      status: ITEM_STATUSES.has(it.status) ? (it.status === 'posting' || it.status === 'manual' ? 'pending' : it.status) : 'pending',
      draft: { ...emptyDraft(), ...(it.draft || {}) },
      error: String(it.error || ''),
      postedAt: it.postedAt || null,
      how: it.how || null,
    };
  }
  return {
    version: 1,
    settings,
    items,
    history: Array.isArray(d.history) ? d.history.filter((h) => h && PLATFORMS.includes(h.platform)).slice(-MAX_HISTORY) : [],
    learned: Object.fromEntries(PLATFORMS.map((p) => [p, String((d.learned || {})[p] || '')])),
    scans: Object.fromEntries(PLATFORMS.map((p) => [p, (d.scans || {})[p] || null])),
    secret: {
      pin: /^\d{6}$/.test(d.secret?.pin || '') ? d.secret.pin : '',
      tokens: Array.isArray(d.secret?.tokens) ? d.secret.tokens.slice(-20) : [],
    },
  };
}

export class Store {
  constructor(file) {
    this.file = file;
    this.data = null;
    this._timer = null;
  }

  load() {
    let raw = null;
    try {
      raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') {
        // 깨진 파일은 지우지 않고 옆에 보관한다.
        try { fs.renameSync(this.file, `${this.file}.broken-${Date.now()}`); } catch { /* 무시 */ }
      }
    }
    this.data = normalize(raw);
    if (!this.data.secret.pin) {
      this.data.secret.pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
      this.saveNow();
    }
    return this;
  }

  get settings() { return this.data.settings; }
  get pin() { return this.data.secret.pin; }

  save() {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.saveNow(), 300);
  }

  saveNow() {
    clearTimeout(this._timer);
    this._timer = null;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
  }

  // ---------- 설정 ----------
  updateSettings(patch = {}) {
    const s = this.data.settings;
    if ('autoSubmit' in patch) s.autoSubmit = Boolean(patch.autoSubmit);
    if ('preview' in patch && ['uncertain', 'always'].includes(patch.preview)) s.preview = patch.preview;
    if ('useAI' in patch) s.useAI = Boolean(patch.useAI);
    if ('aiModel' in patch) {
      const m = norm(patch.aiModel);
      if (m && /^[a-z0-9][a-z0-9.\-]{2,60}$/.test(m)) s.aiModel = m;
    }
    if ('browserPath' in patch) s.browserPath = norm(patch.browserPath).slice(0, 500);
    if ('scanMore' in patch) {
      const n = Math.round(Number(patch.scanMore));
      if (Number.isFinite(n)) s.scanMore = Math.min(10, Math.max(0, n));
    }
    if (patch.listUrls && typeof patch.listUrls === 'object') {
      for (const p of PLATFORMS) if (p in patch.listUrls) s.listUrls[p] = cleanUrl(patch.listUrls[p]);
    }
    this.save();
    return s;
  }

  setLearned(platform, url) {
    if (!PLATFORMS.includes(platform)) return;
    this.data.learned[platform] = cleanUrl(url);
    this.save();
  }

  // ---------- 접속 토큰 (휴대폰 등 다른 기기) ----------
  addToken(token) {
    const list = this.data.secret.tokens;
    list.push({ h: hashToken(token), at: Date.now() });
    if (list.length > 20) list.splice(0, list.length - 20);
    this.saveNow();
  }

  hasToken(token) {
    if (!token) return false;
    const h = hashToken(token);
    return this.data.secret.tokens.some((t) => t.h === h);
  }

  resetPin() {
    this.data.secret.pin = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
    this.data.secret.tokens = [];
    this.saveNow();
    return this.data.secret.pin;
  }

  // ---------- 리뷰 항목 ----------
  items() {
    return Object.values(this.data.items).sort((a, b) => (b.firstSeen - a.firstSeen) || a.name.localeCompare(b.name));
  }

  getItem(id) {
    return this.data.items[id] || null;
  }

  /**
   * 목록에서 찾은 "리뷰 쓰기" 버튼들을 반영한다.
   * 이미 있던 항목은 초안을 그대로 두고 정보만 새로 고친다.
   * 이번에 안 보인 미완료 항목은 'gone'(다른 곳에서 이미 썼거나 기간이 지남)으로 바꾼다.
   * markGone=false: 지금 열린 화면만 본 경우 (다른 쪽 페이지에 있을 수 있으니 그대로 둔다)
   */
  applyScan(platform, targets, listUrl, { markGone = true } = {}) {
    const now = Date.now();
    const seen = new Set();
    let added = 0;
    for (const t of targets) {
      const id = itemIdFor(platform, t.key);
      seen.add(id);
      const prev = this.data.items[id];
      const info = {
        key: t.key,
        name: norm(t.name).slice(0, 300),
        option: norm(t.option).slice(0, 200),
        date: norm(t.date).slice(0, 40),
        image: /^https?:\/\//.test(t.image || '') ? t.image : '',
        href: /^https?:\/\//.test(t.href || '') ? t.href : '',
        kind: norm(t.kind).slice(0, 40),
        listUrl: listUrl || '',
        lastSeen: now,
      };
      if (prev) {
        Object.assign(prev, info);
        if (prev.status === 'gone') prev.status = 'pending';
      } else {
        this.data.items[id] = {
          id, platform, ...info, firstSeen: now, status: 'pending', draft: emptyDraft(), error: '', postedAt: null, how: null,
        };
        added++;
      }
    }
    let gone = 0;
    for (const it of Object.values(this.data.items)) {
      if (!markGone || it.platform !== platform || seen.has(it.id)) continue;
      if (it.status === 'pending' || it.status === 'error') { it.status = 'gone'; gone++; }
    }
    this.data.scans[platform] = { at: now, count: targets.length, url: listUrl || '' };
    this.save();
    return { added, gone, total: targets.length };
  }

  updateItem(id, patch) {
    const it = this.data.items[id];
    if (!it) return null;
    if (patch.status && ITEM_STATUSES.has(patch.status)) it.status = patch.status;
    if ('error' in patch) it.error = String(patch.error || '').slice(0, 500);
    if ('postedAt' in patch) it.postedAt = patch.postedAt;
    if ('how' in patch) it.how = patch.how;
    if (patch.draft) {
      const d = it.draft;
      const p = patch.draft;
      if ('rating' in p) { const r = Math.round(Number(p.rating)); d.rating = r >= 1 && r <= 5 ? r : 0; }
      if (Array.isArray(p.tags)) d.tags = [...new Set(p.tags.map(String))].slice(0, 20);
      if ('memo' in p) d.memo = String(p.memo || '').slice(0, 300);
      if ('text' in p) d.text = String(p.text || '').slice(0, 5000);
      if ('summary' in p) d.summary = String(p.summary || '').slice(0, 60);
      if (Array.isArray(p.photos)) d.photos = p.photos.map(String).slice(0, 10);
    }
    this.save();
    return it;
  }

  removeItem(id) {
    delete this.data.items[id];
    this.save();
  }

  // ---------- 기록 ----------
  addHistory(entry) {
    this.data.history.push({ at: Date.now(), ...entry });
    if (this.data.history.length > MAX_HISTORY) this.data.history.splice(0, this.data.history.length - MAX_HISTORY);
    this.save();
  }

  clearHistory() {
    this.data.history = [];
    this.save();
  }
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('base64url');
}
