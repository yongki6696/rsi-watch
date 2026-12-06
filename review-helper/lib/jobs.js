// 브라우저 작업을 하나씩 차례로 실행한다 (목록 찾기, 리뷰 등록, 로그인 창 열기).
// 작업 중에 사용자 답이 필요하면(추가 질문, 등록 전 확인, 직접 마무리) 'waiting' 상태로 기다린다.
import { randomName, firstLine } from './util.js';

export class JobRunner {
  constructor({ onChange = () => {}, saveShot = () => null } = {}) {
    this.jobs = [];
    this.onChange = onChange;
    this.saveShot = saveShot;
    this._chain = Promise.resolve();
  }

  /**
   * @param {string} type  'scan' | 'post' | 'login'
   * @param {object} meta  화면에 보여 줄 정보 (itemId, platform, title)
   * @param {(job:object, ctl:object) => Promise<string|void>} fn  끝나면 보여 줄 메시지를 돌려준다
   */
  add(type, meta, fn) {
    const job = {
      id: randomName(10),
      type,
      ...meta,
      state: 'queued',
      step: '차례를 기다리는 중',
      wait: null,
      message: '',
      error: null,
      createdAt: Date.now(),
      finishedAt: null,
      _resolve: null,
      _timer: null,
      _canceled: false,
    };
    this.jobs.push(job);
    this._trim();
    this.onChange(job);

    const ctl = {
      step: (text) => { job.step = String(text); this.onChange(job); },
      wait: (kind, payload, timeoutMs) => this._wait(job, kind, payload, timeoutMs),
      endWait: (response) => this._endWait(job, response),
      saveShot: (buf) => this.saveShot(job, buf),
      get canceled() { return job._canceled; },
    };

    this._chain = this._chain.then(async () => {
      if (job._canceled) { this._finish(job, 'canceled', '취소했어요.'); return; }
      job.state = 'running';
      job.step = '시작하는 중';
      this.onChange(job);
      try {
        const msg = await fn(job, ctl);
        this._finish(job, 'done', msg || '끝났어요.');
      } catch (e) {
        if (e && e.code === 'canceled') this._finish(job, 'canceled', e.message || '취소했어요.');
        else this._finish(job, 'failed', firstLine(e) || '알 수 없는 오류가 났어요.', e);
      }
    });
    return job;
  }

  /** 오래된 작업은 30개까지만 남긴다. 기다리거나 진행 중인 작업은 지우지 않는다 (한 번에 여러 개를 올릴 때). */
  _trim(max = 30) {
    let extra = this.jobs.length - max;
    if (extra <= 0) return;
    this.jobs = this.jobs.filter((j) => {
      if (extra > 0 && ['done', 'failed', 'canceled'].includes(j.state)) { extra--; return false; }
      return true;
    });
  }

  _finish(job, state, message, err) {
    this._endWait(job, { action: 'cancel' }, true);
    job.state = state;
    job.message = message;
    job.error = err ? { code: err.code || null, platform: err.platform || null } : null;
    job.step = '';
    job.finishedAt = Date.now();
    this._trim();
    this.onChange(job);
  }

  _wait(job, kind, payload = {}, timeoutMs = 15 * 60e3) {
    this._endWait(job, { action: 'cancel' }, true);
    return new Promise((resolve) => {
      job.state = 'waiting';
      job.wait = { kind, ...payload, since: Date.now() };
      job._resolve = resolve;
      job._timer = setTimeout(() => this._endWait(job, { action: 'timeout' }), timeoutMs);
      this.onChange(job);
    });
  }

  _endWait(job, response, silent = false) {
    clearTimeout(job._timer);
    job._timer = null;
    const r = job._resolve;
    job._resolve = null;
    if (job.wait) {
      job.wait = null;
      if (job.state === 'waiting') job.state = 'running';
      if (!silent) this.onChange(job);
    }
    if (r) r(response);
  }

  get(id) {
    return this.jobs.find((j) => j.id === id) || null;
  }

  /** 사용자가 화면에서 답했을 때 */
  respond(id, response) {
    const job = this.get(id);
    if (!job || job.state !== 'waiting' || !job._resolve) return false;
    this._endWait(job, response);
    return true;
  }

  cancel(id) {
    const job = this.get(id);
    if (!job || ['done', 'failed', 'canceled'].includes(job.state)) return false;
    job._canceled = true;
    if (job.state === 'waiting') this._endWait(job, { action: 'cancel' });
    else if (job.state === 'queued') { job.step = '취소 예정'; this.onChange(job); }
    return true;
  }

  busyWith(itemId) {
    return this.jobs.some((j) => j.itemId === itemId && ['queued', 'running', 'waiting'].includes(j.state));
  }

  /** 기다리거나 진행 중인 작업이 하나라도 있는지 */
  hasActive() {
    return this.jobs.some((j) => ['queued', 'running', 'waiting'].includes(j.state));
  }

  /** 화면에 보낼 정보만 */
  view(j) {
    return {
      id: j.id,
      type: j.type,
      itemId: j.itemId || null,
      platform: j.platform || null,
      title: j.title || '',
      state: j.state,
      step: j.step,
      wait: j.wait,
      message: j.message,
      error: j.error,
      createdAt: j.createdAt,
      finishedAt: j.finishedAt,
    };
  }

  list() {
    return this.jobs.map((j) => this.view(j));
  }
}
