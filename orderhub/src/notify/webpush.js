'use strict';
// 웹 푸시 (PWA 알림) - 앱 설치 없이 휴대폰 홈화면 웹앱으로 알림 수신
const crypto = require('node:crypto');
const webpush = require('web-push');
const { nowIso } = require('../util');

// 만료(404/410)로 지운 구독 주소 (기기에서 앱을 열면 새로 등록하도록 알려주기 위해, 주소는 해시로만)
const endpointId = (endpoint) => crypto.createHash('sha256').update(String(endpoint)).digest('hex').slice(0, 32);

class WebPushChannel {
  constructor(db, secrets, config) {
    this.db = db;
    this.secrets = secrets;
    this.config = config;
    let vapid = db.getSetting('vapid');
    if (!vapid?.publicKey || !vapid?.privateKeyEnc) {
      const keys = webpush.generateVAPIDKeys();
      vapid = { publicKey: keys.publicKey, privateKeyEnc: secrets.encrypt({ k: keys.privateKey }) };
      db.setSetting('vapid', vapid);
    }
    this.publicKey = vapid.publicKey;
    this.privateKey = secrets.decrypt(vapid.privateKeyEnc).k;
  }

  subject() {
    if (process.env.VAPID_SUBJECT) return process.env.VAPID_SUBJECT;
    if (this.config.publicUrl.startsWith('https://')) return this.config.publicUrl;
    return 'mailto:orderhub@orderhub.app';
  }

  count() {
    return this.db.get('SELECT COUNT(*) AS n FROM push_subscriptions').n;
  }

  subscribe(sub, userAgent) {
    if (!sub?.endpoint || !sub?.keys?.p256dh || !sub?.keys?.auth) throw new Error('잘못된 구독 정보');
    if (!/^https:\/\//.test(sub.endpoint)) throw new Error('잘못된 푸시 주소');
    this.db.run(
      `INSERT INTO push_subscriptions(endpoint, p256dh, auth, user_agent, created_at) VALUES(?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent, fail_count = 0`,
      sub.endpoint,
      sub.keys.p256dh,
      sub.keys.auth,
      String(userAgent || '').slice(0, 300),
      nowIso()
    );
    // 다시 등록되면 만료 목록에서 뺌
    const dead = this.db.getSetting('push_dead', []).filter((d) => d.id !== endpointId(sub.endpoint));
    this.db.setSetting('push_dead', dead);
  }

  // 이 기기의 구독이 서버에 있는지, 만료로 지워졌는지
  check(endpoint) {
    const id = endpointId(endpoint);
    const known = !!this.db.get('SELECT 1 AS x FROM push_subscriptions WHERE endpoint = ?', String(endpoint || ''));
    const dead = this.db.getSetting('push_dead', []).some((d) => d.id === id);
    return { known, dead };
  }

  markDead(endpoint) {
    const id = endpointId(endpoint);
    const dead = this.db.getSetting('push_dead', []).filter((d) => d.id !== id);
    dead.push({ id, at: nowIso() });
    this.db.setSetting('push_dead', dead.slice(-50));
  }

  unsubscribe(endpoint) {
    this.db.run('DELETE FROM push_subscriptions WHERE endpoint = ?', endpoint);
  }

  async send(msg) {
    const subs = this.db.all('SELECT * FROM push_subscriptions');
    if (!subs.length) return { sent: 0, skipped: true };
    const payload = JSON.stringify({
      title: msg.title,
      body: msg.body,
      url: msg.url || '/',
      tag: msg.tag || undefined,
      badgeCount: typeof msg.badgeCount === 'number' ? msg.badgeCount : undefined,
      ts: Date.now(),
    });
    let sent = 0;
    const errors = [];
    await Promise.all(
      subs.map(async (s) => {
        try {
          await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            vapidDetails: { subject: this.subject(), publicKey: this.publicKey, privateKey: this.privateKey },
            TTL: 24 * 3600,
            urgency: msg.priority === 'low' ? 'normal' : 'high',
            timeout: 15000,
          });
          sent++;
          this.db.run('UPDATE push_subscriptions SET last_ok_at = ?, fail_count = 0 WHERE id = ?', nowIso(), s.id);
        } catch (e) {
          const code = e.statusCode;
          if (code === 404 || code === 410) {
            // 만료된 구독 (아이폰은 앱 재설치·iOS 업데이트·오래 안 열었을 때 등) → 지우고 기록, 그 기기에서 앱을 열면 다시 등록
            this.db.run('DELETE FROM push_subscriptions WHERE id = ?', s.id);
            this.markDead(s.endpoint);
            const device = /iPhone|iPad/.test(s.user_agent || '') ? '아이폰' : /Android/.test(s.user_agent || '') ? '안드로이드' : /Windows|Macintosh/.test(s.user_agent || '') ? 'PC' : '기기';
            this.db.addEvent({ level: 'warn', type: 'notify', message: `${device} 알림 등록이 만료되어 알림을 보낼 수 없습니다. 그 기기에서 오더허브 앱을 열면 다시 연결됩니다 (안 되면 [알림 다시 켜기])` });
          } else {
            this.db.run('UPDATE push_subscriptions SET fail_count = fail_count + 1 WHERE id = ?', s.id);
            errors.push(`${code || ''} ${e.body || e.message}`.trim());
          }
        }
      })
    );
    if (!sent && errors.length) throw new Error(`웹푸시 전송 실패: ${errors[0]}`);
    return { sent };
  }
}

module.exports = { WebPushChannel };
