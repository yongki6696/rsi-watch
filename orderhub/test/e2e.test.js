'use strict';
// 전체 흐름 테스트: 가짜 마켓 서버 + 실제 앱 서버(HTTP API)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const baseConfig = require('../src/config');
const { createApp } = require('../server');
const { setCachedPublicIp } = require('../src/publicip');
const { startMock, naverAddOrder, naverChange, coupangAddSheet, elevenAddOrder, NAVER, COUPANG, ELEVEN, makeGate } = require('./mock-markets');

const BIG_BOX = '642538970006401429'; // JS Number 로는 정확히 표현 불가 (> 2^53)
const BIG_BOX2 = '642538970006401433';
const BIG_ORDER = '27000012345678901';

test('주문 수집 → 알림 → 발주 → 송장 → 발송처리 전체 흐름', async (t) => {
  const mock = await startMock();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orderhub-test-'));
  const app = createApp({
    ...baseConfig,
    dataDir: dir,
    dbFile: path.join(dir, 'test.db'),
    secretKey: 'unit-test-secret',
    publicUrl: 'https://shop.example.com',
    naverApiBase: `${mock.url}/external`,
    coupangApiBase: mock.url,
    elevenstApiBase: `${mock.url}/rest`,
    elevenstGapMs: 0,
    backfillGapMs: 0,
    productGapMs: 0,
    productPerSec: 0,
    productRetryMs: 30,
    elevenstProductPage: 2,
    coupangRetryMs: 0,
    telegramApiBase: `${mock.url}/tg`,
    disableScheduler: true,
  });
  const server = http.createServer(app.handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    app.sync.stop();
    await new Promise((r) => server.close(r));
    await mock.close();
    app.db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  let cookie = '';
  async function call(method, p, body, { raw = false, headers = {} } = {}) {
    const res = await fetch(base + p, {
      method,
      headers: { 'X-OrderHub': '1', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    if (raw) return res;
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(`${method} ${p} → ${res.status} ${data.error}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }
  const orderByNo = async (no) => {
    const r = await call('GET', `/api/orders?tab=all&q=${encodeURIComponent(no)}`);
    return r.orders.find((o) => o.order_no === no || o.items.some((i) => i.order_no === no || i.item_key === no));
  };
  const tgTexts = () => mock.state.telegram.messages.map((m) => m.text);

  // 이 기기의 웹앱 푸시 구독 정보 (가짜, 실제로 보내지는 않음)
  const MY_PUSH = { endpoint: 'https://web.push.apple.com/my-iphone-001', keys: { p256dh: 'B'.repeat(87), auth: 'mySecretAuth0001' } };
  const anon = (p, init = {}) => fetch(base + p, { method: 'POST', ...init, headers: { 'X-OrderHub': '1', 'Content-Type': 'application/json', ...(init.headers || {}) } });

  await t.test('인증: 비밀번호 없음, 서버를 처음 켰을 때 처음 온 두 대만 등록 / 보호된 API / CSRF', async () => {
    const st = await call('GET', '/api/auth/status');
    assert.deepEqual(st, { loggedIn: false });
    await assert.rejects(call('GET', '/api/orders'), (e) => e.status === 401);
    // 비밀번호 API 는 없음 (누가 먼저 비밀번호를 정해 버릴 수도 없음)
    for (const p of ['/api/auth/setup', '/api/auth/login', '/api/auth/password', '/api/auth/forgot', '/api/auth/reset']) {
      await assert.rejects(call('POST', p, { password: 'secret1234' }), (e) => e.status === 404, p);
    }
    assert.equal(app.db.getSetting('admin_password'), null);
    // 처음 온 기기는 바로 등록 (1년, 쿠키도 1년)
    const first = await anon('/api/auth/device', { body: '{}' });
    assert.equal(first.status, 200);
    assert.equal((await first.json()).via, 'new');
    assert.match(first.headers.get('set-cookie'), /^oh_session=.*Max-Age=31536000/);
    cookie = first.headers.get('set-cookie').split(';')[0];
    assert.equal((await call('GET', '/api/auth/status')).loggedIn, true);
    // 두 번째(같은 아이폰의 홈 화면 앱)까지는 등록, 세 번째 새 기기는 안 됨
    const second = await anon('/api/auth/device', { body: '{}' });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).via, 'new');
    const third = await anon('/api/auth/device', { body: '{}' });
    assert.equal(third.status, 401);
    assert.equal(third.headers.get('set-cookie'), null);
    assert.equal((await third.json()).error, '등록되지 않은 기기예요');
    // 이미 로그인된 기기는 그대로
    assert.equal((await call('POST', '/api/auth/device', {})).via, 'session');
    // 커스텀 헤더 없는 POST 차단
    const res = await fetch(`${base}/api/sync`, { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(res.status, 403);
    app.auth.attempts.clear();
  });

  await t.test('로그인 유지: 쓰는 동안 계속 연장, 풀려도 알림이 등록된 이 기기는 바로 다시 들어감', async () => {
    const raw = (p) => fetch(base + p, { headers: { Cookie: cookie } });
    const exp = () => app.db.get('SELECT expires_at FROM sessions ORDER BY expires_at DESC LIMIT 1').expires_at;
    assert.ok(Date.parse(exp()) > Date.now() + 364.9 * 86400000, '1년');
    // 방금 로그인 → 연장할 필요 없음 (매번 저장하지 않음)
    let res = await raw('/api/orders?tab=new');
    assert.equal(res.headers.get('set-cookie'), null);
    // 오래 써서 하루 남음 → 쓰면 다시 1년
    app.db.run('UPDATE sessions SET expires_at = ?', new Date(Date.now() + 86400000).toISOString());
    res = await raw('/api/orders?tab=new');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('set-cookie') || '', /oh_session=.*Max-Age=31536000/);
    assert.ok(Date.parse(exp()) > Date.now() + 364.9 * 86400000, '다시 1년');
    // 이 기기에서 오더허브 알림 켜기
    await call('POST', '/api/push/subscribe', { subscription: MY_PUSH });
    // 로그인이 풀려도 (기간 만료·쿠키 삭제 등)
    app.db.run('UPDATE sessions SET expires_at = ?', new Date(Date.now() - 1000).toISOString());
    assert.equal((await raw('/api/orders?tab=new')).status, 401);
    cookie = '';
    // 남의 기기: 구독 주소만 알거나 비밀값이 틀리면 못 들어감
    await assert.rejects(call('POST', '/api/auth/device', { push: { ...MY_PUSH, keys: { ...MY_PUSH.keys, auth: 'wrongSecret00001' } } }), (e) => e.status === 401);
    await assert.rejects(call('POST', '/api/auth/device', { push: { endpoint: MY_PUSH.endpoint } }), (e) => e.status === 401);
    await assert.rejects(call('POST', '/api/auth/device', { push: { endpoint: 'https://evil.example/x', keys: { auth: MY_PUSH.keys.auth } } }), (e) => e.status === 401);
    // 이 기기: 알림 등록 정보로 바로 다시 들어감
    const r = await call('POST', '/api/auth/device', { push: MY_PUSH });
    assert.equal(r.via, 'push');
    assert.ok(cookie.startsWith('oh_session='));
    assert.equal((await call('GET', '/api/auth/status')).loggedIn, true);
    // 이 테스트 파일은 웹푸시를 끄고 텔레그램을 씀 → 구독은 지움
    await call('POST', '/api/push/unsubscribe', { endpoint: MY_PUSH.endpoint });
    app.auth.attempts.clear();
  });

  await t.test('알림 채널 설정 (텔레그램 + ntfy)', async () => {
    const det = await call('POST', '/api/notify/telegram/detect', { botToken: 'TGTOKEN' });
    assert.equal(det.chats[0].id, '12345');
    const r = await call('PUT', '/api/settings', {
      notify: { telegram: { enabled: true, botToken: 'TGTOKEN', chatId: '12345' }, ntfy: { enabled: true, server: `${mock.url}/ntfy`, topic: 'orderhub-test' }, webpush: { enabled: false } },
    });
    assert.equal(r.notify.telegram.hasBotToken, true);
    assert.ok(!JSON.stringify(r).includes('TGTOKEN'), '비밀값이 응답에 노출되면 안 됨');
    await call('POST', '/api/notify/test', { channel: 'telegram' });
    await call('POST', '/api/notify/test', { channel: 'ntfy' });
    assert.match(tgTexts().at(-1), /테스트 알림/);
    assert.equal(mock.state.ntfy.messages.at(-1).topic, 'orderhub-test');
  });

  await t.test('알림 받을 곳 확인: 상태에 알림 채널·기기 수, 이 기기 등록 확인', async () => {
    const st = await call('GET', '/api/sync/status');
    assert.equal(st.alerting.telegram, true);
    assert.equal(st.alerting.devices, 0);
    assert.equal(st.alerting.newOrder, true);
    const chk = await call('POST', '/api/push/check', { endpoint: 'https://web.push.apple.com/abc' });
    assert.deepEqual(chk, { known: false, dead: false, enabled: false, subscriptions: 0 }, '이 테스트는 웹푸시를 끄고 텔레그램을 씀');
    assert.equal(st.alerting.webpush, false);
  });

  await t.test('스토어 연결 테스트 + 등록 + 첫 수집(알림 없이 가져오기)', async () => {
    naverAddOrder(mock.state, { productOrderId: '2026112200000101', orderId: '2026112290000001', name: '홍길동' });
    naverAddOrder(mock.state, { productOrderId: '2026112200000102', orderId: '2026112290000002', name: '고길동' });
    naverAddOrder(mock.state, { productOrderId: '2026112200000103', orderId: '2026112290000003', name: '임꺽정' });
    coupangAddSheet(mock.state, { shipmentBoxId: BIG_BOX, orderId: BIG_ORDER, vendorItemId: '70000000001' });
    elevenAddOrder(mock.state, { ordNo: '202611220001', dlvNo: '9001' });

    // 잘못된 키 → 친절한 오류
    await assert.rejects(call('POST', '/api/stores/test', { type: 'coupang', credentials: { vendorId: COUPANG.vendorId, accessKey: COUPANG.accessKey, secretKey: 'wrong' } }), (e) => e.status === 400 && /쿠팡 인증 실패/.test(e.message));
    await assert.rejects(call('POST', '/api/stores/test', { type: 'naver', credentials: { clientId: NAVER.clientId } }), /시크릿/);

    const tn = await call('POST', '/api/stores/test', { type: 'naver', credentials: { clientId: NAVER.clientId, clientSecret: NAVER.secret } });
    assert.equal(tn.ok, true);
    const tc = await call('POST', '/api/stores/test', { type: 'coupang', credentials: COUPANG });
    assert.equal(tc.ok, true);
    // IP 미등록이면 11번가가 연결을 끊음 → 원인과 해결 방법 안내
    mock.state.eleven.reset = true;
    await assert.rejects(call('POST', '/api/stores/test', { type: 'elevenst', credentials: ELEVEN }), (e) => e.status === 400 && /11번가가 이 서버의 접속을 막았습니다/.test(e.message) && /상용서버 IP/.test(e.message));
    // 연결 테스트 실패 응답에는 단계별 진단 정보가 함께 옴
    const diagRes = await call('POST', '/api/stores/test', { type: 'elevenst', credentials: ELEVEN }, { raw: true });
    const diagBody = await diagRes.json();
    assert.equal(diagRes.status, 400);
    assert.match(diagBody.diagnostic, /대상: 127\.0\.0\.1/);
    assert.match(diagBody.diagnostic, /서버 연결\(TCP \d+\): 연결됨/);
    mock.state.eleven.reset = false;
    const te = await call('POST', '/api/stores/test', { type: 'elevenst', credentials: ELEVEN });
    assert.equal(te.ok, true);

    const before = tgTexts().length;
    await call('POST', '/api/stores', { type: 'naver', name: '내 스마트스토어', credentials: { clientId: NAVER.clientId, clientSecret: NAVER.secret } });
    await call('POST', '/api/stores', { type: 'coupang', name: '내 쿠팡', credentials: COUPANG });
    await call('POST', '/api/stores', { type: 'elevenst', name: '내 11번가', credentials: ELEVEN });
    await call('POST', '/api/sync', {});

    const stores = (await call('GET', '/api/stores')).stores;
    assert.equal(stores.length, 3);
    for (const s of stores) {
      assert.equal(s.lastError, null, `${s.name}: ${s.lastError}`);
      assert.ok(!JSON.stringify(s.credentials).includes(COUPANG.secretKey));
    }
    const counts = await call('GET', '/api/orders/counts');
    assert.equal(counts.new, 5);

    // 네이버 more 페이지(2건씩)도 모두 수집됐는지
    for (const no of ['2026112290000001', '2026112290000002', '2026112290000003']) assert.ok(await orderByNo(no), `naver ${no}`);
    // 쿠팡 큰 ID 정확히 보존
    const cp = await orderByNo(BIG_ORDER);
    assert.equal(cp.group_key, BIG_BOX);
    assert.equal(cp.items[0].item_key, `${BIG_BOX}-70000000001`);
    assert.equal(cp.receiver_name, '이쿠팡');
    assert.equal(cp.total_amount, 18900);
    // 11번가 EUC-KR 한글 정상 디코딩
    const el = await orderByNo('202611220001');
    assert.equal(el.receiver_name, '김십일');
    assert.equal(el.items[0].product_name, '무선 마우스');
    assert.equal(el.address2, '101동 202호');

    // 첫 수집으로 가져온 주문은 메뉴 숫자(안 본 신규주문)에 넣지 않음
    assert.equal((await call('GET', '/api/orders?tab=all')).unseen, 0);
    assert.equal((await call('GET', '/api/sync/status')).unseen, 0);

    // 첫 수집은 개별 신규주문 알림 없이 '연결 완료' 요약만
    const newTexts = tgTexts().slice(before);
    assert.ok(newTexts.some((x) => /연결 완료/.test(x)));
    assert.ok(!newTexts.some((x) => /🛒 신규주문/.test(x)));
  });

  await t.test('신규주문 수집 시 휴대폰 알림 (텔레그램·ntfy, 주문 링크 포함)', async () => {
    naverAddOrder(mock.state, { productOrderId: '2026112200000201', orderId: '2026112290000011', name: '신규자', product: '캠핑의자', option: '카키', amount: 45000 });
    coupangAddSheet(mock.state, { shipmentBoxId: BIG_BOX2, orderId: '27000012345679999', vendorItemId: '70000000002', name: '박쿠팡' });
    const before = mock.state.telegram.messages.length;
    const ntfyBefore = mock.state.ntfy.messages.length;
    const r = await call('POST', '/api/sync', {});
    assert.equal(r.newOrders, 2);
    const msgs = mock.state.telegram.messages.slice(before);
    const naverMsg = msgs.find((m) => /신규자/.test(m.text));
    assert.ok(naverMsg, '네이버 신규주문 텔레그램 알림');
    assert.match(naverMsg.text, /🛒 신규주문 · 내 스마트스토어/);
    assert.match(naverMsg.text, /캠핑의자 \(카키\) ×1/);
    assert.match(naverMsg.text, /45,000원/);
    assert.match(naverMsg.reply_markup.inline_keyboard[0][0].url, /^https:\/\/shop\.example\.com\/#\/order\/\d+$/);
    assert.ok(msgs.some((m) => /박쿠팡/.test(m.text)), '쿠팡 신규주문 알림');
    const nt = mock.state.ntfy.messages.slice(ntfyBefore);
    assert.equal(nt.length, 2);
    assert.match(nt[0].click, /^https:\/\/shop\.example\.com\/#\/order\/\d+$/);
    // 같은 주문을 다시 수집해도 중복 알림 없음
    const again = await call('POST', '/api/sync', {});
    assert.equal(again.newOrders, 0);

    // [주문] 메뉴 숫자 = 아직 확인하지 않은 신규주문. 클레임은 포함하지 않음
    assert.equal((await call('GET', '/api/sync/status')).unseen, 2);
    const listAll = await call('GET', '/api/orders?tab=all');
    assert.equal(listAll.unseen, 2);
    const fresh = listAll.orders.filter((o) => o.status === 'NEW' && !o.seen_at);
    assert.deepEqual(fresh.map((o) => o.receiver_name).sort(), ['박쿠팡', '신규자'].sort());
    // 주문 상세를 열면 그 주문만 확인
    const one = fresh.find((o) => o.receiver_name === '신규자');
    assert.equal((await call('POST', '/api/orders/seen', { ids: [one.id] })).unseen, 1);
    // 다른 스토어 목록만 본 경우에는 그 스토어 것만 확인
    const listNew = await call('GET', `/api/orders?tab=new&store=${one.store_id}`);
    assert.equal(listNew.unseenHere, 0);
    assert.equal((await call('POST', '/api/orders/seen', { upTo: listNew.maxId, store: one.store_id })).unseen, 1);
    // 신규주문 목록을 보면 그때까지 들어온 주문 모두 확인 → 0
    const listNew2 = await call('GET', '/api/orders?tab=new');
    assert.equal(listNew2.unseenHere, 1);
    assert.equal((await call('POST', '/api/orders/seen', { upTo: listNew2.maxId })).unseen, 0);
    assert.equal((await call('GET', '/api/sync/status')).unseen, 0);
  });

  await t.test('쿠팡: 발주완료 → 상품준비중(큰 ID 그대로 전송) → 송장 업로드', async () => {
    const o = await orderByNo(BIG_ORDER);
    const r = await call('POST', '/api/orders/purchase', { ids: [o.id], supplier: '도매꾹', supplierOrderNo: 'DMK-1', cost: 9000 });
    assert.equal(r.results[0].ok, true, r.results[0].message);
    assert.equal(r.results[0].warning, null);
    assert.ok(mock.state.coupang.calls.ack.at(-1).includes(`"shipmentBoxIds":[${BIG_BOX}]`), mock.state.coupang.calls.ack.at(-1));
    let d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.status, 'PURCHASED');
    assert.equal(d.market_confirmed, 1);
    assert.equal(d.supplier, '도매꾹');
    assert.equal(d.cost, 9000);

    const inv = await call('POST', `/api/orders/${o.id}/invoice`, { courierKey: 'LOTTE', trackingNo: '2345-6789-0123', dispatch: true });
    assert.equal(inv.ok, true, inv.message);
    const body = mock.state.coupang.calls.invoices.at(-1);
    assert.ok(body.includes(`"shipmentBoxId":${BIG_BOX},"orderId":${BIG_ORDER},"vendorItemId":70000000001,"deliveryCompanyCode":"HYUNDAI","invoiceNumber":"234567890123"`), body);
    d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.status, 'SHIPPED');
    assert.equal(d.tracking_no, '234567890123');
    assert.match(d.trackingUrl, /search\.naver\.com/);
    // 다음 수집에서 쿠팡이 DEPARTURE 로 알려줘도 발송완료 유지
    await call('POST', '/api/sync', {});
    d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.status, 'SHIPPED');
  });

  await t.test('네이버: 신규주문에서 바로 송장 입력 → 자동 발주확인 후 발송처리', async () => {
    const o = await orderByNo('2026112290000001');
    const inv = await call('POST', `/api/orders/${o.id}/invoice`, { courierKey: 'CJ', trackingNo: '510012345678', dispatch: true });
    assert.equal(inv.ok, true, inv.message);
    assert.deepEqual(mock.state.naver.calls.confirm.at(-1).productOrderIds, ['2026112200000101']);
    const dp = mock.state.naver.calls.dispatch.at(-1).dispatchProductOrders[0];
    assert.equal(dp.productOrderId, '2026112200000101');
    assert.equal(dp.deliveryCompanyCode, 'CJGLS');
    assert.equal(dp.trackingNumber, '510012345678');
    assert.equal(dp.deliveryMethod, 'DELIVERY');
    const d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.status, 'SHIPPED');
    assert.ok(d.events.some((e) => /발송처리 완료/.test(e.message)));
  });

  await t.test('발송처리 실패 시 송장입력 상태로 남고 오류 표시', async () => {
    const o = await orderByNo('2026112290000002');
    await call('POST', '/api/orders/purchase', { ids: [o.id] });
    const inv = await call('POST', `/api/orders/${o.id}/invoice`, { courierKey: 'CJ', trackingNo: '00012345678', dispatch: true });
    assert.equal(inv.ok, false);
    assert.match(inv.message, /비유효 송장/);
    const d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.status, 'INVOICED');
    assert.match(d.dispatch_error, /비유효 송장/);
    // 지원하지 않는 택배사는 서버에서 차단
    await assert.rejects(call('POST', `/api/orders/${o.id}/invoice`, { courierKey: 'CHUNIL', trackingNo: '123456789', dispatch: false }).then(() => call('POST', `/api/orders/${o.id}/invoice`, { courierKey: 'NOPE', trackingNo: '123456789' })), /지원하지 않는/);
  });

  await t.test('발주 후 구매자 취소요청 → 긴급 알림', async () => {
    const o = await orderByNo('2026112290000003');
    await call('POST', '/api/orders/purchase', { ids: [o.id] });
    const d0 = mock.state.naver.orders.get('2026112200000103');
    d0.productOrder.claimType = 'CANCEL';
    d0.productOrder.claimStatus = 'CANCEL_REQUEST';
    naverChange(mock.state, '2026112200000103');
    const before = mock.state.telegram.messages.length;
    const r = await call('POST', '/api/sync', {});
    assert.equal(r.claims, 1);
    const msg = mock.state.telegram.messages.slice(before).map((m) => m.text).join('\n');
    assert.match(msg, /⚠️ 취소요청/);
    assert.match(msg, /이미 발주한 주문/);
    const counts = await call('GET', '/api/orders/counts');
    assert.equal(counts.claimOpen, 1);
    // 취소 완료되면 취소 상태로
    d0.productOrder.productOrderStatus = 'CANCELED';
    d0.productOrder.claimStatus = 'CANCEL_DONE';
    naverChange(mock.state, '2026112200000103');
    const before2 = mock.state.telegram.messages.length;
    await call('POST', '/api/sync', {});
    const d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.status, 'CANCELED');
    assert.match(mock.state.telegram.messages.slice(before2).map((m) => m.text).join('\n'), /🚫 주문취소[\s\S]*공급처 주문도 취소/);
  });

  await t.test('발주 전 배송지 변경 감지', async () => {
    const o = await orderByNo('2026112290000011');
    await call('POST', '/api/orders/purchase', { ids: [o.id] });
    const d0 = mock.state.naver.orders.get('2026112200000201');
    d0.productOrder.shippingAddress = { ...d0.productOrder.shippingAddress, baseAddress: '부산광역시 해운대구 센텀중앙로 79', detailedAddress: '1203호' };
    naverChange(mock.state, '2026112200000201');
    const before = mock.state.telegram.messages.length;
    await call('POST', '/api/sync', {});
    const d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.address_changed, 1);
    assert.equal(d.address1, '부산광역시 해운대구 센텀중앙로 79');
    assert.match(mock.state.telegram.messages.slice(before).map((m) => m.text).join('\n'), /📍 배송지 변경/);
    await call('POST', `/api/orders/${o.id}/update`, { clearAddressChanged: true });
    assert.equal((await call('GET', `/api/orders/${o.id}`)).address_changed, 0);
  });

  await t.test('쿠팡: 결제완료 목록에서 사라진 주문(고객 취소)은 단건 조회로 취소 반영', async () => {
    const sheet = mock.state.coupang.sheets.get(BIG_BOX2);
    sheet.status = 'CANCELED_BY_BUYER'; // 목록 조회에는 더 이상 안 나옴
    sheet.orderItems[0].cancelCount = 1;
    await call('POST', '/api/sync', {});
    assert.ok(mock.state.coupang.calls.single.includes(BIG_BOX2));
    const o = await orderByNo('27000012345679999');
    assert.equal(o.status, 'CANCELED');
  });

  await t.test('쿠팡: 결제완료 단계에서 고객이 취소하고 다른 옵션으로 다시 주문 → 앞 주문은 취소로 (주문이 2건으로 남지 않음)', async () => {
    // 아이보리로 주문 → 수집 → 공급처에 발주완료
    coupangAddSheet(mock.state, { shipmentBoxId: '700000000981', orderId: '9200000981', vendorItemId: '981', name: '김석호', product: '초경량방수백팩', option: '아이보리', price: 16800 });
    await call('POST', '/api/sync', {});
    let ivory = await orderByNo('9200000981');
    assert.equal(ivory.status, 'NEW');
    await call('POST', '/api/orders/purchase', { ids: [ivory.id], supplier: '도매매' });
    // 고객이 결제완료 단계에서 취소 (쿠팡이 바로 취소 처리) → 발주서 목록에서 사라지고, 단건 조회로도 안 보임
    const s1 = mock.state.coupang.sheets.get('700000000981');
    s1.status = 'CANCELED_BY_BUYER';
    s1.customerCanceled = true;
    mock.state.coupang.singleFail.add('700000000981');
    mock.state.coupang.cancels.push({
      receiptId: 3000000981,
      orderId: 9200000981,
      receiptType: 'CANCEL',
      receiptStatus: 'CANCEL_COMPLETED',
      cancelReasonCategory1: '고객변심',
      cancelReasonCategory2: '옵션 변경',
      returnItems: [{ shipmentBoxId: 700000000981, vendorItemId: 981, purchaseCount: 1, cancelCount: 1 }],
    });
    // 블랙으로 다시 주문
    coupangAddSheet(mock.state, { shipmentBoxId: '700000000982', orderId: '9200000982', vendorItemId: '982', name: '김석호', product: '초경량방수백팩', option: '블랙', price: 16800 });
    const before = tgTexts().length;
    await call('POST', '/api/sync', {});
    // 취소 목록은 status 없이 cancelType=CANCEL 로 조회
    assert.ok(mock.state.coupang.calls.returnLists.some((q) => q.cancelType === 'CANCEL' && !q.status), '취소 목록 조회');
    ivory = await orderByNo('9200000981');
    assert.equal(ivory.status, 'CANCELED', '앞 주문(아이보리)은 취소');
    const black = await orderByNo('9200000982');
    assert.equal(black.status, 'NEW', '새 주문(블랙)은 그대로');
    // 이미 공급처에 발주한 주문이라 '공급처 주문도 취소하세요' 알림
    assert.ok(tgTexts().slice(before).some((tx) => /취소/.test(tx) && /김석호/.test(tx)), tgTexts().slice(before).join('\n---\n'));
    // 사유도 보임
    const d = await call('GET', `/api/orders/${ivory.id}`);
    assert.match(JSON.stringify(d.items[0].claim_info || {}), /옵션 변경/);

    // 다른 경우: 수집 전에 취소돼 오더허브엔 아직 열려 있는데 [마켓 발주확인]을 누르면 → 바로 다시 확인해서 취소로
    coupangAddSheet(mock.state, { shipmentBoxId: '700000000983', orderId: '9200000983', vendorItemId: '983', name: '박취소', option: '블랙' });
    await call('POST', '/api/sync', {});
    const o3 = await orderByNo('9200000983');
    const s3 = mock.state.coupang.sheets.get('700000000983');
    s3.customerCanceled = true;
    s3.orderItems[0].canceled = true;
    s3.orderItems[0].cancelCount = 1;
    const res = await call('POST', '/api/orders/confirm', { ids: [o3.id] });
    assert.equal(res.results[0].ok, false);
    assert.equal(res.results[0].canceled, true);
    assert.match(res.results[0].message, /고객이 취소한 주문/);
    assert.equal((await orderByNo('9200000983')).status, 'CANCELED');
  });

  await t.test('쿠팡 주문 목록이 일부 안 돼도 계속 수집: 하루씩 나눠 다시 · 배송 단계 목록은 건너뜀 · 원인은 방식별로', async () => {
    const cpStore = async () => (await call('GET', '/api/stores')).stores.find((s) => s.type === 'coupang');
    const cp = await cpStore();
    const E400 = (message) => ({ status: 400, body: { code: 400, message } });
    try {
      // (1) 7일을 한 번에 조회하면 2쪽에서 거절되지만 하루씩은 됨 → 신규주문 정상 수집
      coupangAddSheet(mock.state, { shipmentBoxId: '700000000991', orderId: '9200000991', vendorItemId: '991', name: '나눠조회1' });
      coupangAddSheet(mock.state, { shipmentBoxId: '700000000992', orderId: '9200000992', vendorItemId: '992', name: '나눠조회2' });
      mock.state.coupang.listHook = (q) => (q.status === 'ACCEPT' && q.from !== q.to && q.page ? E400('startTime/endTime not valid, please follow format: yyyy-MM-dd.') : null);
      await call('POST', '/api/sync', { storeId: cp.id });
      assert.equal((await cpStore()).lastError, null);
      assert.ok(await orderByNo('9200000991'));
      assert.ok(await orderByNo('9200000992'));
      assert.ok(mock.state.coupang.calls.list.some((c) => c.status === 'ACCEPT' && c.from === c.to && !c.failed), '하루씩 다시 조회');

      // (2) 배송완료 목록이 안 돼도 수집은 정상 (경고만 한 번)
      const st = JSON.parse(app.db.get('SELECT state FROM stores WHERE id = ?', cp.id).state);
      st.runCount = 6; // 다음 수집(7번째)에 배송 단계 목록도 확인
      app.db.run('UPDATE stores SET state = ? WHERE id = ?', JSON.stringify(st), cp.id);
      mock.state.coupang.listHook = (q) => (q.status === 'FINAL_DELIVERY' ? E400('일시적인 오류') : null);
      await call('POST', '/api/sync', { storeId: cp.id });
      assert.equal((await cpStore()).lastError, null, '배송완료 목록 실패로 수집 실패가 되지 않음');
      const ev = app.db.all("SELECT message FROM events WHERE store_id = ? ORDER BY id DESC LIMIT 20", cp.id).map((e) => e.message);
      assert.ok(ev.some((m) => /쿠팡 주문 목록 일부 조회 실패/.test(m) && /배송완료/.test(m)), ev.join('\n'));

      // (3) 결제완료 목록이 어떤 방식으로도 안 되면 수집 실패 + 방식별 원인 (마지막 방식 오류만 보이지 않게)
      mock.state.coupang.listHook = (q) => (q.status !== 'ACCEPT' ? null : q.version === 'v5' && q.tz ? E400('v5 문서 형식도 거절') : E400('startTime/endTime not valid, please follow format: yyyy-MM-dd.'));
      await call('POST', '/api/sync', { storeId: cp.id });
      const err = (await cpStore()).lastError;
      assert.match(err, /쿠팡 발주서 목록\(결제완료 /);
      assert.match(err, /v5\(\+09:00\): HTTP 400 v5 문서 형식도 거절/);
      assert.match(err, /v4: HTTP 400 startTime\/endTime not valid/);
      // 다시 되면 정상화
      mock.state.coupang.listHook = null;
      await call('POST', '/api/sync', { storeId: cp.id });
      assert.equal((await cpStore()).lastError, null);

      // (4) 쿠팡 문의 목록이 잠깐 'Request timed out'(504)이면 다시 시도해서 정상
      mock.state.coupang.flaky = { onlineInquiries: 1, callCenterInquiries: 1 };
      await call('POST', '/api/sync', { storeId: cp.id });
      assert.equal((await cpStore()).inquiryError, null);
      assert.deepEqual(mock.state.coupang.flaky, { onlineInquiries: 0, callCenterInquiries: 0 });
    } finally {
      mock.state.coupang.listHook = null; // 다음 테스트에 영향 없게
      mock.state.coupang.flaky = {};
    }
  });

  await t.test('11번가: 발주확인(reqpackaging) → 발송처리(reqdelivery)', async () => {
    const o = await orderByNo('202611220001');
    const r = await call('POST', '/api/orders/purchase', { ids: [o.id] });
    assert.equal(r.results[0].warning, null, r.results[0].warning);
    assert.deepEqual(mock.state.eleven.calls.pack.at(-1), { ordNo: '202611220001', seq: '1', addYn: 'N', addNo: 'null', dlvNo: '9001' });
    const inv = await call('POST', `/api/orders/${o.id}/invoice`, { courierKey: 'CJ', trackingNo: '622233334444', dispatch: true });
    assert.equal(inv.ok, true, inv.message);
    const dl = mock.state.eleven.calls.deliver.at(-1);
    assert.equal(dl.etprs, '00034');
    assert.equal(dl.invc, '622233334444');
    assert.equal(dl.dlvNo, '9001');
    assert.equal((await call('GET', `/api/orders/${o.id}`)).status, 'SHIPPED');
  });

  await t.test('송장 일괄등록 (엑셀 붙여넣기) + 발송처리', async () => {
    naverAddOrder(mock.state, { productOrderId: '2026112200000301', orderId: '2026112290000021', name: '일괄이' });
    await call('POST', '/api/sync', {});
    const o = await orderByNo('2026112290000021');
    await call('POST', '/api/orders/purchase', { ids: [o.id] });
    const r = await call('POST', '/api/orders/invoices/bulk', {
      rows: [
        { orderNo: '2026112290000021', courier: '한진택배', trackingNo: '410012345678' },
        { orderNo: '없는주문번호', courier: 'CJ', trackingNo: '123456789' },
      ],
      dispatch: true,
    });
    assert.equal(r.report.find((x) => x.orderNo === '2026112290000021').ok, true);
    assert.equal(r.report.find((x) => x.orderNo === '없는주문번호').ok, false);
    assert.equal(mock.state.naver.calls.dispatch.at(-1).dispatchProductOrders[0].deliveryCompanyCode, 'HANJIN');
    assert.equal((await call('GET', `/api/orders/${o.id}`)).status, 'SHIPPED');
  });

  await t.test('고객 문의 수집 → 알림 → 오더허브에서 답변', async () => {
    const kst = new Date(Date.now() + 9 * 3600000).toISOString().replace('Z', '+09:00');
    mock.state.naver.inquiries.push({ inquiryNo: 5001, category: '배송', title: '언제 오나요', inquiryContent: '주말 전에 받을 수 있을까요?', inquiryRegistrationDateTime: kst, answered: false, orderId: '2026112290000021', productName: '블루투스 이어폰', customerName: '일괄이' });
    mock.state.naver.qnas.push({ questionId: 7001, question: '화이트 재입고 되나요?', answered: false, productId: 1, productName: '블루투스 이어폰', maskedWriterId: 'abc***', createDate: kst });
    mock.state.coupang.inquiries.push({ inquiryId: 9001, content: '사이즈가 어떻게 되나요?', inquiryAt: '2026-11-22 10:00:00', sellerProductName: '스테인리스 텀블러', commentDtoList: [] });
    const before = mock.state.telegram.messages.length;
    const r = await call('POST', '/api/sync', {});
    assert.equal(r.inquiries, 3);
    const texts = mock.state.telegram.messages.slice(before).map((m) => m.text).join('\n');
    assert.match(texts, /💬 고객문의 · 내 스마트스토어[\s\S]*\[배송\] 언제 오나요 — 일괄이/);
    assert.match(texts, /💬 상품문의 · 내 스마트스토어/);
    assert.match(texts, /💬 상품문의 · 내 쿠팡/);
    let list = await call('GET', '/api/inquiries?filter=open');
    assert.equal(list.counts.open, 3);
    const naverQ = list.inquiries.find((q) => q.title === '언제 오나요');
    assert.ok(naverQ.order_id, '주문과 연결');
    const status = await call('GET', '/api/sync/status');
    assert.equal(status.inquiriesOpen, 3);
    // 같은 문의 재수집 시 중복 알림 없음
    assert.equal((await call('POST', '/api/sync', {})).inquiries, 0);

    await call('POST', `/api/inquiries/${naverQ.id}/answer`, { text: '내일 출고 예정입니다. 감사합니다.' });
    assert.deepEqual(mock.state.naver.calls.answers.at(-1), { inquiryNo: '5001', answerComment: '내일 출고 예정입니다. 감사합니다.' });
    const qna = list.inquiries.find((q) => q.content === '화이트 재입고 되나요?');
    await call('POST', `/api/inquiries/${qna.id}/answer`, { text: '다음 주 입고됩니다.' });
    assert.deepEqual(mock.state.naver.calls.qnaAnswers.at(-1), { questionId: '7001', commentContent: '다음 주 입고됩니다.' });
    const cq = list.inquiries.find((q) => q.store_type === 'coupang');
    // 쿠팡은 Wing 로그인 아이디(답변자)가 있어야 답변 가능
    await assert.rejects(call('POST', `/api/inquiries/${cq.id}/answer`, { text: '답변' }), /Wing 로그인 아이디/);
    await assert.rejects(call('POST', `/api/inquiries/${naverQ.id}/answer`, { text: '  ' }), /답변 내용/);
    list = await call('GET', '/api/inquiries?filter=open');
    assert.equal(list.counts.open, 1);
    // 다음 수집에서도 답변완료 유지
    await call('POST', '/api/sync', {});
    assert.equal((await call('GET', '/api/inquiries?filter=open')).counts.open, 1);

    // 문의 API 권한이 없어도 주문 수집은 정상
    mock.state.naver.failInquiries = true;
    naverAddOrder(mock.state, { productOrderId: '2026112200000501', orderId: '2026112290000041', name: '권한없음' });
    const r2 = await call('POST', '/api/sync', {});
    assert.equal(r2.errors, 0);
    assert.ok(await orderByNo('2026112290000041'));
    const ev = await call('GET', '/api/events?limit=30');
    assert.ok(ev.events.some((e) => /문의 수집 실패 \(주문 수집은 정상\)/.test(e.message)));
    mock.state.naver.failInquiries = false;
  });

  await t.test('11번가 상품 Q&A · 쿠팡 고객센터 문의 수집 + 오더허브에서 답변', async () => {
    const kstDay = (ms = 0) => new Date(Date.now() + 9 * 3600000 - ms).toISOString().slice(0, 10);
    // 11번가 첫 문의 수집은 최근 30일을 7일(YYYYMMDD)씩 5번, 0건이면 '조회된 데이터가 없습니다' 결과도 오류 아님
    const first = mock.state.eleven.calls.qna.slice(0, 5);
    assert.equal(first.length, 5);
    for (const c of first) assert.ok(/^\d{8}$/.test(c.s) && c.s <= c.e && c.st === '00');
    const stores = (await call('GET', '/api/stores')).stores;
    const eleven = stores.find((s) => s.type === 'elevenst');
    const coupang = stores.find((s) => s.type === 'coupang');
    assert.equal(eleven.inquiryError, null);
    assert.equal(coupang.inquiryError, null);

    mock.state.eleven.qnas.push(
      { brdInfoNo: '880001', prdNo: '5550001', prdNm: '무선 마우스', brdInfoSbjct: '출발 문의', brdInfoCont: '언제 출발하나요?<br/>급해요 &amp; 감사합니다', qnaDtlsCdNm: '배송', memNM: 'kim***', createDt: `${kstDay()} 09:30:00`, answerYn: 'N', ordNoDe: '202611220001' },
      { brdInfoNo: '880002', prdNo: '5550001', prdNm: '무선 마우스', brdInfoSbjct: '색상', brdInfoCont: '화이트 있나요?', qnaDtlsCdNm: '상품', memNM: 'lee***', createDt: `${kstDay(86400000)} 10:00:00`, answerYn: 'Y', answerCont: '네 있습니다' }
    );
    mock.state.coupang.callCenter.push(
      {
        inquiryId: 71001,
        _status: 'NO_ANSWER',
        csPartnerCounselingStatus: 'requestAnswer',
        receiptCategory: '배송문의>배송지연',
        content: '배송이 늦어요',
        itemName: '방한 장갑',
        vendorItemId: [3000000001],
        inquiryAt: `${kstDay()}T08:00:00.123456+09:00`,
        orderId: 30000000001,
        replies: [{ answerId: 11, parentAnswerId: null, answerType: 'csAgent', receptionistName: '상담원', partnerTransferStatus: 'requestAnswer', needAnswer: true, content: '판매자님 출고일 확인 부탁드립니다' }],
      },
      { inquiryId: 71002, _status: 'ANSWER', csPartnerCounselingStatus: 'answered', receiptCategory: '교환', content: '교환하고 싶어요', inquiryAt: `${kstDay()} 07:00:00`, replies: [{ answerId: 21, answerType: 'csAgent', partnerTransferStatus: 'requestAnswer', needAnswer: true, content: '확인 부탁드립니다' }, { answerId: 22, answerType: 'vendor', needAnswer: false, content: '교환 접수했습니다' }] },
      // 상담원이 답변을 요청한 글이 없는 이관 문의 → Wing에서 확인
      { inquiryId: 71003, _status: 'TRANSFER', receiptCategory: '기타', content: '단순 확인 요청', inquiryAt: `${kstDay()} 06:00:00`, replies: [{ answerId: 31, answerType: 'csAgent', partnerTransferStatus: 'complete', needAnswer: false, content: '참고 바랍니다' }] }
    );
    const before = mock.state.telegram.messages.length;
    const r = await call('POST', '/api/sync', {});
    assert.equal(r.inquiries, 3, '새 미답변: 11번가 1 + 쿠팡 고객센터 2');
    const texts = mock.state.telegram.messages.slice(before).map((m) => m.text).join('\n');
    assert.match(texts, /💬 상품문의 · 내 11번가[\s\S]*\[배송\] 출발 문의 — kim\*\*\*/);
    assert.match(texts, /💬 고객문의 · 내 쿠팡[\s\S]*\[고객센터 · 배송문의 > 배송지연\] 배송이 늦어요/);
    // 고객센터 문의는 전체(NONE) + 답변완료(ANSWER) 목록을 비교해서 답변 여부 판단
    const ccStatuses = new Set(mock.state.coupang.calls.callCenter.map((c) => c.partnerCounselingStatus));
    assert.ok(ccStatuses.has('NONE') && ccStatuses.has('ANSWER'));

    const all = (await call('GET', '/api/inquiries?filter=all')).inquiries;
    const q1 = all.find((q) => q.title === '출발 문의');
    assert.equal(q1.store_type, 'elevenst');
    assert.equal(q1.kind, 'product');
    assert.equal(q1.content, '언제 출발하나요?\n급해요 & 감사합니다', 'HTML 정리 + EUC-KR');
    assert.equal(q1.product_name, '무선 마우스');
    assert.ok(q1.order_id, '11번가 주문과 연결');
    assert.equal(q1.answered, 0);
    const q2 = all.find((q) => q.title === '색상');
    assert.equal(q2.answered, 1);
    assert.equal(q2.answer, '네 있습니다');
    const c1 = all.find((q) => q.content.startsWith('배송이 늦어요'));
    assert.equal(c1.content, '배송이 늦어요\n\n[쿠팡 상담원] 판매자님 출고일 확인 부탁드립니다');
    assert.equal(c1.category, '고객센터 · 배송문의 > 배송지연');
    assert.equal(c1.product_name, '방한 장갑');
    assert.equal(c1.answered, 0);
    assert.equal(c1.asked_at, new Date(`${kstDay()}T08:00:00.123+09:00`).toISOString(), '소수점 6자리 시각도 읽음');
    const c2 = all.find((q) => q.content.startsWith('교환하고 싶어요'));
    assert.equal(c2.answered, 1);
    assert.equal(c2.answer, '교환 접수했습니다');

    // 스토어별 보기: 문의를 가져오는 스토어 목록 + 미답변 수
    const per = await call('GET', `/api/inquiries?filter=open&store=${eleven.id}`);
    assert.ok(per.inquiries.length >= 1 && per.inquiries.every((q) => q.store_id === eleven.id));
    assert.equal(per.stores.find((s) => s.id === eleven.id).open, per.counts.open);
    assert.ok(per.total.open >= per.counts.open);

    // 11번가: 오더허브에서 답변 → EUC-KR XML 로 PUT (EUC-KR 에 없는 글자·이모지는 문자참조)
    assert.equal(q1.can_answer, true);
    const elevenText = '오늘 출발합니다 😊 똠얌꿍 <특가> & 감사합니다\n좋은 하루 되세요';
    await call('POST', `/api/inquiries/${q1.id}/answer`, { text: elevenText });
    const sent = mock.state.eleven.calls.answers.at(-1);
    assert.equal(sent.brdInfoNo, '880001');
    assert.equal(sent.prdNo, '5550001');
    assert.equal(sent.text, elevenText);
    assert.ok(sent.bytes.includes(Buffer.from('bfc0b4c3', 'hex')), "'오늘' 이 EUC-KR 바이트로");
    assert.ok(sent.bytes.includes(Buffer.from('&#128522;')) && sent.bytes.includes(Buffer.from(`&#${'똠'.codePointAt(0)};`)), '이모지·똠 은 문자참조');
    assert.ok(sent.bytes.includes(Buffer.from('&lt;')) && sent.bytes.includes(Buffer.from('&amp;')), 'XML 특수문자 이스케이프');
    let after = (await call('GET', '/api/inquiries?filter=all')).inquiries.find((q) => q.id === q1.id);
    assert.equal(after.answered, 1);
    assert.equal(after.answer, elevenText);

    // 쿠팡: Wing 아이디가 없으면 이유를 보여주고, [키 변경]에서 Wing 아이디만 넣으면 답변 가능
    let cc = (await call('GET', '/api/inquiries?filter=open')).inquiries.find((q) => q.id === c1.id);
    assert.equal(cc.can_answer, false);
    assert.match(cc.answer_hint, /Wing 로그인 아이디/);
    await call('PUT', `/api/stores/${coupang.id}`, { credentials: { wingId: 'wing-seller' } });
    const kept = (await call('GET', '/api/stores')).stores.find((s) => s.id === coupang.id);
    assert.ok(kept.credentials.accessKey && kept.credentials.secretKey, '다른 키는 그대로');
    const open = (await call('GET', '/api/inquiries?filter=open')).inquiries;
    cc = open.find((q) => q.id === c1.id);
    assert.equal(cc.can_answer, true);
    // 상담원 요청글이 없는 이관 문의는 Wing에서 → '답변 완료로 표시'
    const c3 = open.find((q) => q.content.startsWith('단순 확인 요청'));
    assert.equal(c3.can_answer, false);
    assert.match(c3.answer_hint, /Wing에서 확인/);
    await assert.rejects(call('POST', `/api/inquiries/${c3.id}/answer`, { text: '확인했습니다' }), /Wing에서 확인/);
    await call('POST', `/api/inquiries/${c3.id}/done`, {});

    // 고객센터 문의 답변: 2~1,000자, inquiryId·parentAnswerId 는 숫자, 답변자는 Wing 아이디
    await assert.rejects(call('POST', `/api/inquiries/${c1.id}/answer`, { text: '네' }), /2~1,000자/);
    await call('POST', `/api/inquiries/${c1.id}/answer`, { text: '오늘 출고됩니다. 죄송합니다.' });
    const ccReply = mock.state.coupang.calls.replies.at(-1);
    assert.equal(ccReply.kind, 'callCenter');
    assert.deepEqual(ccReply.body, { vendorId: COUPANG.vendorId, inquiryId: 71001, content: '오늘 출고됩니다. 죄송합니다.', replyBy: 'wing-seller', parentAnswerId: 11 });
    // 상품 문의 답변
    const online = open.find((q) => q.store_type === 'coupang' && q.kind === 'product');
    assert.equal(online.can_answer, true);
    await call('POST', `/api/inquiries/${online.id}/answer`, { text: '프리사이즈입니다.' });
    assert.deepEqual(mock.state.coupang.calls.replies.at(-1), { kind: 'online', id: '9001', body: { content: '프리사이즈입니다.', vendorId: COUPANG.vendorId, replyBy: 'wing-seller' } });

    // 다음 수집에도 답변 완료 유지 + 쿠팡의 답변 내용으로
    await call('POST', '/api/sync', {});
    const all2 = (await call('GET', '/api/inquiries?filter=all')).inquiries;
    assert.equal(all2.find((q) => q.id === c1.id).answered, 1);
    assert.equal(all2.find((q) => q.id === c1.id).answer, '오늘 출고됩니다. 죄송합니다.');
    assert.equal(all2.find((q) => q.id === c3.id).answered, 1, '직접 표시한 답변 완료 유지');
    assert.equal(all2.find((q) => q.id === online.id).answered, 1);
  });

  await t.test('CSV 내보내기', async () => {
    const res = await call('GET', '/api/orders/export.csv?tab=all', null, { raw: true });
    assert.equal(res.status, 200);
    const buf = Buffer.from(await res.arrayBuffer());
    assert.deepEqual([...buf.subarray(0, 3)], [0xef, 0xbb, 0xbf], '엑셀용 UTF-8 BOM');
    const text = buf.toString('utf8');
    assert.ok(text.startsWith('\uFEFF마켓,스토어,주문번호'));
    assert.ok(text.includes('김십일'));
    assert.ok(text.includes(`"=""${BIG_ORDER}"""`));
  });

  await t.test('직접발송: 스마트스토어 직접전달 · 쿠팡 업체직송 (송장번호 없이)', async () => {
    naverAddOrder(mock.state, { productOrderId: '2026112400000901', orderId: '2026112490000901', name: '직접받음' });
    coupangAddSheet(mock.state, { shipmentBoxId: '700000000901', orderId: '9200000901', vendorItemId: '901', name: '업체직송' });
    await call('POST', '/api/sync', {});
    // 스마트스토어: 직접전달 = 배송방법만, 택배사·송장 없음
    const nv = await orderByNo('2026112490000901');
    const r1 = await call('POST', `/api/orders/${nv.id}/invoice`, { courierKey: 'DIRECT', trackingNo: '', dispatch: true });
    assert.equal(r1.ok, true, r1.message);
    const d = mock.state.naver.calls.dispatch.at(-1).dispatchProductOrders[0];
    assert.equal(d.deliveryMethod, 'DIRECT_DELIVERY');
    assert.equal(d.deliveryCompanyCode, undefined);
    assert.equal(d.trackingNumber, undefined);
    assert.equal((await orderByNo('2026112490000901')).status, 'SHIPPED');
    const detail = await call('GET', `/api/orders/${nv.id}`);
    assert.equal(detail.trackingUrl, '', '직접발송은 배송조회 링크 없음');
    // 쿠팡: 업체직송(DIRECT), 송장번호를 비우면 주문번호로 등록 (발주확인은 자동으로 먼저)
    const cp = await orderByNo('9200000901');
    const r2 = await call('POST', `/api/orders/${cp.id}/invoice`, { courierKey: 'DIRECT', trackingNo: '', dispatch: true });
    assert.equal(r2.ok, true, r2.message);
    assert.match(mock.state.coupang.calls.invoices.at(-1), /"deliveryCompanyCode":"DIRECT","invoiceNumber":"9200000901"/);
    assert.equal((await orderByNo('9200000901')).status, 'SHIPPED');
    // 11번가는 직접발송을 지원하지 않음 → 안내
    const el = (await call('GET', '/api/orders?tab=all&q=202611220001')).orders[0];
    if (el && ['NEW', 'PURCHASED', 'INVOICED'].includes(el.status)) {
      await assert.rejects(call('POST', `/api/orders/${el.id}/invoice`, { courierKey: 'DIRECT', trackingNo: '' }), (e) => e.status === 400 && /직접발송/.test(e.message));
    }
    // 택배사는 고르고 송장번호를 비우면 여전히 오류
    const meta = await call('GET', '/api/meta');
    const direct = meta.couriers.find((c) => c.key === 'DIRECT');
    assert.equal(direct.noTracking, true);
    assert.equal(direct.labels.coupang, '업체직송 (송장번호 없이)');
    assert.equal(direct.naver, true);
    assert.equal(direct.elevenst, false);
  });

  await t.test('취소·반품 요청 → 오더허브에서 취소 승인 · 반품 완료 (스마트스토어·쿠팡)', async () => {
    const meta = await call('GET', '/api/meta');
    const flag = (t) => meta.connectors.find((c) => c.type === t).claims;
    assert.deepEqual([flag('naver'), flag('coupang'), flag('elevenst')], [true, true, false]);

    // 스마트스토어: 발주확인 뒤 취소요청 / 배송완료 뒤 반품요청(아직 수거 전)
    naverAddOrder(mock.state, { productOrderId: '2026112500000901', orderId: '2026112590000901', name: '취소고객', place: 'OK' });
    naverAddOrder(mock.state, { productOrderId: '2026112500000902', orderId: '2026112590000902', name: '반품고객', status: 'DELIVERED', place: 'OK', claimType: 'RETURN', claimStatus: 'RETURN_REQUEST' });
    // 쿠팡: 상품준비중 주문
    coupangAddSheet(mock.state, { shipmentBoxId: '700000000911', orderId: '9200000911', vendorItemId: '911', name: '출고중지', status: 'INSTRUCT' });
    await call('POST', '/api/sync', {});
    const nc = mock.state.naver.orders.get('2026112500000901').productOrder;
    nc.claimType = 'CANCEL';
    nc.claimStatus = 'CANCEL_REQUEST';
    // 사유: 상품주문 상세의 cancel / return 정보
    mock.state.naver.orders.get('2026112500000901').cancel = { cancelReason: 'INTENT_CHANGED', cancelDetailedReason: '다른 상품으로 살게요', claimRequestDate: new Date().toISOString() };
    mock.state.naver.orders.get('2026112500000902').return = { returnReason: 'COLOR_AND_SIZE', returnDetailedReason: '사이즈가 작아요', claimDeliveryFeeDemandAmount: 6000, claimDeliveryFeePayMethod: '환불금에서 차감' };
    naverChange(mock.state, '2026112500000901');
    naverChange(mock.state, '2026112500000902');
    // 쿠팡 출고중지요청(상품준비중에서 고객 취소) + 발송한 주문(BIG_BOX)의 반품접수 - 큰 숫자 ID
    mock.state.coupang.sheets.get('700000000911').orderItems[0].holdCountForCancel = 1;
    mock.state.coupang.returns.push(
      { receiptId: '#600000000000000911', orderId: '#9200000911', receiptType: 'CANCEL', receiptStatus: 'RELEASE_STOP_UNCHECKED', createdAt: '2026-11-25T10:00:00', cancelCountSum: 1, cancelReasonCategory1: '고객변심', cancelReasonCategory2: '단순변심', cancelReason: '필요 없어졌어요', faultByType: 'CUSTOMER', returnItems: [{ vendorItemId: '#911', vendorItemName: '스테인리스 텀블러, 실버', cancelCount: 1, purchaseCount: 1, shipmentBoxId: '#700000000911' }] },
      { receiptId: '#600000000000000912', orderId: `#${BIG_ORDER}`, receiptType: 'RETURN', receiptStatus: 'RETURNS_UNCHECKED', createdAt: '2026-11-25T11:00:00', cancelCountSum: 1, reasonCode: 'DEFECT', reasonCodeText: '상품 불량', cancelReason: '작동이 안 돼요', faultByType: 'VENDOR', returnShippingCharge: { currencyCode: 'KRW', units: 5000, nanos: 0 }, returnItems: [{ vendorItemId: '#70000000001', vendorItemName: '스테인리스 텀블러, 실버', cancelCount: 1, purchaseCount: 1, shipmentBoxId: `#${BIG_BOX}` }] }
    );
    const beforeClaim = mock.state.telegram.messages.length;
    await call('POST', '/api/sync', {});
    const lists = mock.state.coupang.calls.returnLists;
    assert.ok(['RU', 'UC', 'PR'].every((s) => lists.some((l) => l.status === s && l.cancelType === 'RETURN')), '출고중지·반품접수·쿠팡확인요청 목록 조회');

    const nCancel = await orderByNo('2026112590000901');
    const nReturn = await orderByNo('2026112590000902');
    const cCancel = await orderByNo('9200000911');
    const cReturn = await orderByNo(BIG_ORDER);
    assert.equal(nCancel.claim, 'CANCEL');
    assert.equal(nReturn.claim, 'RETURN');
    assert.equal(cCancel.claim, 'CANCEL');
    assert.equal(cReturn.claim, 'RETURN', '쿠팡 반품접수를 발송한 주문에 표시');
    assert.match((await call('GET', `/api/orders/${cReturn.id}`)).items[0].market_status, /반품접수/);
    const claimTab = (await call('GET', '/api/orders?tab=claim')).orders.map((o) => o.id);
    for (const o of [nCancel, nReturn, cCancel, cReturn]) assert.ok(claimTab.includes(o.id));
    // 처리 안 된 요청이 맨 위 (더 최근에 결제됐다가 이미 취소가 끝난 주문이 있어도)
    const doneId = (await orderByNo('9200000981')).id;
    app.db.run('UPDATE orders SET paid_at = ? WHERE id = ?', new Date().toISOString(), doneId);
    const ct = await call('GET', '/api/orders?tab=claim');
    const openIdx = ct.orders.map((o, i) => (o.claim && !['CANCELED', 'RETURNED'].includes(o.status) ? i : -1)).filter((i) => i >= 0);
    assert.ok(openIdx.length >= 4);
    assert.equal(ct.openClaims, openIdx.length, '처리할 요청 수');
    assert.deepEqual(openIdx, openIdx.map((_, i) => i), '처리할 요청이 앞에 모여 있음');
    assert.ok(ct.orders.findIndex((o) => o.id === doneId) > openIdx.at(-1), '끝난 취소는 그 뒤');
    // 다른 탭은 그대로 (전체 탭엔 openClaims 없음)
    assert.equal((await call('GET', '/api/orders?tab=all')).openClaims, undefined);

    // 사유 + 반품배송비 누가 내는지 (목록·상세·알림)
    const why = async (o) => (await call('GET', `/api/orders/${o.id}`)).items[0].claim_summary;
    assert.equal((await why(nCancel)).text, '사유: 구매 의사 취소 "다른 상품으로 살게요" → 배송 전 취소라 반품배송비 없음');
    assert.equal((await why(nReturn)).text, '사유: 색상·사이즈 변경 "사이즈가 작아요" → 반품배송비 구매자 부담 (6,000원 · 환불금에서 차감)');
    assert.equal((await why(nReturn)).payer, 'BUYER');
    assert.equal((await why(cCancel)).text, '사유: 고객변심 > 단순변심 "필요 없어졌어요" → 배송 전 취소라 반품배송비 없음');
    const cw = await why(cReturn);
    assert.equal(cw.payer, 'SELLER');
    assert.equal(cw.text, '사유: 상품 불량 "작동이 안 돼요" → 반품배송비 판매자 부담 (판매자 책임 사유, 예상 5,000원)');
    const listed = (await call('GET', '/api/orders?tab=claim')).orders.find((o) => o.id === nReturn.id);
    assert.equal(listed.items[0].claim_summary.payer, 'BUYER', '목록에도 사유');
    assert.match(mock.state.telegram.messages.slice(beforeClaim).map((m) => m.text).join('\n'), /⚠️ 취소요청[\s\S]*사유: 구매 의사 취소 "다른 상품으로 살게요" → 배송 전 취소라 반품배송비 없음/);

    // 스마트스토어 취소 승인 → 바로 취소완료
    let r = await call('POST', `/api/orders/${nCancel.id}/claim`, { type: 'CANCEL' });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(mock.state.naver.calls.claimApprove.at(-1), { productOrderId: '2026112500000901', kind: 'cancel', raw: '{}' });
    assert.equal((await call('GET', `/api/orders/${nCancel.id}`)).status, 'CANCELED');

    // 스마트스토어 반품: 수거 전이면 마켓 오류 + 안내, 수거완료 뒤 승인 → 반품완료
    r = await call('POST', `/api/orders/${nReturn.id}/claim`, { type: 'RETURN' });
    assert.equal(r.ok, false);
    assert.match(r.message, /수거/);
    assert.equal((await orderByNo('2026112590000902')).claim, 'RETURN', '실패하면 그대로');
    mock.state.naver.orders.get('2026112500000902').productOrder.claimStatus = 'COLLECT_DONE';
    naverChange(mock.state, '2026112500000902');
    await call('POST', '/api/sync', {});
    r = await call('POST', `/api/orders/${nReturn.id}/claim`, { type: 'RETURN' });
    assert.equal(r.ok, true, r.message);
    assert.equal(mock.state.naver.calls.claimApprove.at(-1).kind, 'return');
    assert.equal((await call('GET', `/api/orders/${nReturn.id}`)).status, 'RETURNED');
    assert.equal((await why(nReturn)).payer, 'BUYER', '반품완료 뒤에도 사유는 남음');

    // 쿠팡 출고중지완료: 접수번호(큰 숫자 그대로) + 접수 전체 수량
    r = await call('POST', `/api/orders/${cCancel.id}/claim`, { type: 'CANCEL' });
    assert.equal(r.ok, true, r.message);
    const stop = mock.state.coupang.calls.returnActions.at(-1);
    assert.equal(stop.action, 'stoppedShipment');
    assert.match(stop.raw, /"receiptId":600000000000000911,"cancelCount":1/);
    assert.equal((await call('GET', `/api/orders/${cCancel.id}`)).status, 'CANCELED');

    // 쿠팡 반품: 입고 확인 → 반품 승인
    r = await call('POST', `/api/orders/${cReturn.id}/claim`, { type: 'RETURN' });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(mock.state.coupang.calls.returnActions.slice(-2).map((a) => a.action), ['receiveConfirmation', 'approval']);
    assert.equal((await call('GET', `/api/orders/${cReturn.id}`)).status, 'RETURNED');

    // 다음 수집에도 그대로 (마켓 상태와 일치)
    await call('POST', '/api/sync', {});
    assert.equal((await orderByNo('2026112590000901')).status, 'CANCELED');
    assert.equal((await orderByNo('2026112590000902')).status, 'RETURNED');
    assert.equal((await orderByNo('9200000911')).status, 'CANCELED');
    assert.equal((await orderByNo(BIG_ORDER)).status, 'RETURNED');

    // 요청이 없는 주문 / 지원하지 않는 마켓은 안내
    await assert.rejects(call('POST', `/api/orders/${nCancel.id}/claim`, { type: 'CANCEL' }), /요청이 들어온 상품이 없습니다/);
    const el = (await call('GET', '/api/orders?tab=all&q=202611220001')).orders[0];
    await assert.rejects(call('POST', `/api/orders/${el.id}/claim`, { type: 'CANCEL' }), /지원하지 않습니다/);
    await assert.rejects(call('POST', `/api/orders/${el.id}/claim`, { type: 'EXCHANGE' }), /취소\/반품/);
  });

  await t.test('신규주문 상품 링크: 판매 페이지 · 도매매 상품 (목록·상세·알림 버튼)', async () => {
    naverAddOrder(mock.state, { productOrderId: '2026112500000951', orderId: '2026112590000951', name: '링크고객', productId: '6597568247', code: 'dmm41674420' });
    coupangAddSheet(mock.state, { shipmentBoxId: '700000000951', orderId: '9200000951', vendorItemId: '951', name: '쿠팡링크', productId: '307227331' });
    const before = mock.state.telegram.messages.length;
    await call('POST', '/api/sync', {});
    const nv = (await call('GET', '/api/orders?tab=new&q=2026112590000951')).orders[0];
    assert.equal(nv.items[0].product_url, 'https://smartstore.naver.com/main/products/6597568247');
    assert.equal(nv.items[0].supplier_name, '도매매');
    assert.equal(nv.items[0].supplier_url, 'https://domeme.domeggook.com/s/41674420');
    assert.equal(nv.items[0].extra, undefined, '목록에는 내부 정보(extra)를 내보내지 않음');
    const cp = (await call('GET', '/api/orders?tab=new&q=9200000951')).orders[0];
    assert.equal(cp.items[0].product_url, 'https://www.coupang.com/vp/products/307227331?vendorItemId=951');
    const detail = await call('GET', `/api/orders/${nv.id}`);
    assert.equal(detail.items[0].product_url, 'https://smartstore.naver.com/main/products/6597568247');
    // 텔레그램 신규주문 알림: [주문 보기] + [판매 페이지] [도매매 상품] 버튼
    const msg = mock.state.telegram.messages.slice(before).find((m) => /링크고객/.test(m.text));
    assert.ok(msg, '신규주문 알림');
    const buttons = msg.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map((b) => b.text), ['주문 보기', '판매 페이지', '도매매 상품']);
    assert.equal(buttons[1].url, 'https://smartstore.naver.com/main/products/6597568247');
    assert.equal(buttons[2].url, 'https://domeme.domeggook.com/s/41674420');
  });

  await t.test('11번가가 잘 되다가 접속을 막으면: 원인 안내 + 자동 수집 간격 늘림 + 복구', async () => {
    const eleven = (await call('GET', '/api/stores')).stores.find((s) => s.type === 'elevenst');
    // 정상 수집 때 서버 IP 기록
    setCachedPublicIp('203.0.113.7');
    await call('POST', '/api/sync', { storeId: eleven.id });
    mock.state.eleven.reset = true; // 11번가 방화벽이 연결을 끊음
    await app.sync.runAll({ manual: false });
    let s = (await call('GET', '/api/stores')).stores.find((x) => x.id === eleven.id);
    assert.match(s.lastError, /11번가가 이 서버의 접속을 막았습니다 \(마지막 정상 수집 .*서버 IP 203\.0\.113\.7 그대로\)/);
    assert.match(s.lastError, /솔루션 업체 선택/);
    assert.match(s.lastError, /203\.0\.113\.7 가 아직 있는지/);
    assert.ok(s.retryAt, '자동 재시도 간격 늘림');
    // 다음 자동 수집은 건너뜀 (11번가에 계속 두드리지 않음), [지금 수집]은 바로 시도
    const qnaCalls = mock.state.eleven.calls.qna.length;
    const auto = await app.sync.runAll({ manual: false });
    assert.match(auto.stores.find((x) => x.storeId === eleven.id).skipped, /접속이 막혀/);
    const manual = await call('POST', '/api/sync', { storeId: eleven.id });
    assert.equal(manual.errors, 1);
    assert.equal(mock.state.eleven.calls.qna.length, qnaCalls);
    // 서버 IP 가 바뀐 경우는 그렇게 안내
    setCachedPublicIp('203.0.113.99');
    await call('POST', '/api/sync', { storeId: eleven.id });
    s = (await call('GET', '/api/stores')).stores.find((x) => x.id === eleven.id);
    assert.match(s.lastError, /서버 IP가 바뀌어서 11번가가 접속을 막았습니다 \(전: 203\.0\.113\.7 → 지금: 203\.0\.113\.99\)/);
    // 연결 테스트 진단에도 서버 IP·마지막 정상 수집
    const diag = await call('POST', `/api/stores/${eleven.id}/test`, {}, { raw: true });
    const dj = await diag.json();
    assert.match(dj.diagnostic, /이 서버 IP: 203\.0\.113\.99/);
    assert.match(dj.diagnostic, /11번가 마지막 정상 수집: .*그때 서버 IP 203\.0\.113\.7 → 지금과 다름!/);
    assert.match(dj.diagnostic, /연결됨 \(IPv4\)/);
    // 다시 열리면 정상화 + 재시도 간격 원래대로
    mock.state.eleven.reset = false;
    setCachedPublicIp('203.0.113.7');
    await call('POST', '/api/sync', { storeId: eleven.id });
    s = (await call('GET', '/api/stores')).stores.find((x) => x.id === eleven.id);
    assert.equal(s.lastError, null);
    assert.equal(s.retryAt, null);
    setCachedPublicIp(null);
  });

  await t.test('11번가 반품요청: 사유로 반품배송비 부담 안내, 목록에서 빠지면 요청 표시 해제', async () => {
    const eleven = (await call('GET', '/api/stores')).stores.find((s) => s.type === 'elevenst');
    // 반품요청 목록은 30분마다(6번에 1번) 확인 → 나올 때까지 수집
    const fetchReturns = async () => {
      const n = mock.state.eleven.calls.returns.length;
      for (let i = 0; i < 7 && mock.state.eleven.calls.returns.length === n; i++) await call('POST', '/api/sync', { storeId: eleven.id });
      assert.ok(mock.state.eleven.calls.returns.length > n, '반품요청 목록 조회');
    };
    mock.state.eleven.returns.push({ ordNo: '202611220001', ordPrdSeq: '1', clmReqRsn: '상품 불량', clmReqCont: '박스가 찌그러져 왔어요', clmReqQty: '1', reqDt: '2026-11-25 10:00:00' });
    await fetchReturns();
    // 28일을 7일씩 4번
    const calls = mock.state.eleven.calls.returns.slice(-4);
    assert.equal(calls.length, 4);
    let o = await orderByNo('202611220001');
    assert.equal(o.claim, 'RETURN');
    let d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.items[0].claim_summary.text, '사유: 상품 불량 "박스가 찌그러져 왔어요" → 반품배송비 판매자 부담 (판매자 책임 사유)');
    // 처리되거나 철회되어 목록에서 빠지면 요청 표시만 지움 (사유는 기록으로 남김)
    mock.state.eleven.returns.length = 0;
    await fetchReturns();
    o = await orderByNo('202611220001');
    assert.equal(o.claim, null);
    d = await call('GET', `/api/orders/${o.id}`);
    assert.equal(d.items[0].claim_info.reason, '상품 불량');
    assert.equal(d.items[0].claim_summary, null, '요청이 끝나면 화면에는 안 보임');
  });

  await t.test('안 팔린 상품 정리: 1년 판매 기록 → 상품 목록 → 판매중지·삭제 (스마트스토어·쿠팡·11번가)', async () => {
    const wait = async (fn) => {
      for (let i = 0; i < 400; i++) {
        const v = await fn();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error('시간 초과');
    };
    // 맡긴 작업이 다 끝날 때까지 기다렸다가 마지막 작업 결과
    const waitJob = () => wait(async () => {
      const w = (await call('GET', '/api/products/job')).work;
      return !w.running.length && !w.waiting.length && w.latest && !w.latest.running ? w.latest : null;
    });
    const waitBackfill = () => wait(async () => {
      const b = (await call('GET', '/api/sales/backfill')).backfill;
      return b && !b.running ? b : null;
    });
    const stores = (await call('GET', '/api/stores')).stores;
    const naver = stores.find((s) => s.type === 'naver');
    const coupang = stores.find((s) => s.type === 'coupang');
    const eleven = stores.find((s) => s.type === 'elevenst');
    const old = '2025-01-10T10:00:00.000+09:00';
    const recent = new Date(Date.now() - 10 * 86400000).toISOString();
    const nvp = (no, ch, name, regDate, statusType = 'SALE', code = '') => ({ originProductNo: Number(no), channelProducts: [{ originProductNo: Number(no), channelProductNo: Number(ch), name, statusType, regDate, sellerManagementCode: code, salePrice: 10000, stockQuantity: 5 }] });
    mock.state.naver.products.push(
      nvp(9001, 6597568247, '최근에 팔린 손잡이', old), // 신규주문 상품 링크 테스트에서 팔림
      nvp(9002, 7700000002, '안 팔린 텀블러', old, 'SALE', 'dmm123'),
      nvp(9003, 7700000003, '새로 올린 상품', recent),
      nvp(9004, 7700000004, '이미 판매중지한 상품', old, 'SUSPENSION')
    );

    // 스토어 목록: 연결된 모든 마켓 (데모 제외), 기본 기간 1년
    let r = await call('GET', `/api/products?store=${naver.id}`);
    assert.deepEqual(r.stores.map((s) => s.type).sort(), ['coupang', 'elevenst', 'naver']);
    assert.equal(r.months, 12);
    assert.equal(r.coverage.needDays, 372);
    assert.deepEqual(r.actions, { suspend: '판매중지', delete: '삭제' });
    assert.equal(r.coverage.ok, false, '판매 기록이 1년 안 됨');
    // 판매 기록이 모자라면 정리 못 함
    await assert.rejects(call('POST', '/api/products/action', { storeId: naver.id, action: 'suspend', ids: [1] }), /판매 기록이/);
    // 1년치(372일) 주문 불러오기: 스토어 하나를 고르면 372일까지, 전체는 31일까지
    await assert.rejects(call('POST', '/api/sales/backfill', { days: 400, storeId: eleven.id }), /1~372일/);
    await assert.rejects(call('POST', '/api/sales/backfill', { days: 60 }), /1~31일/);
    await call('POST', '/api/sales/backfill', { days: r.coverage.needDays, storeId: naver.id });
    await waitBackfill();
    r = await call('GET', `/api/products?store=${naver.id}`);
    assert.equal(r.coverage.ok, true);
    assert.equal(r.fetchedAt, null);

    // 상품 목록 불러오기 (전체 상태)
    await call('POST', '/api/products/fetch', { storeId: naver.id });
    let job = await waitJob();
    assert.equal(job.error, null);
    assert.ok(mock.state.naver.calls.productSearch[0].productStatusTypes.includes('SUSPENSION'));
    r = await call('GET', `/api/products?store=${naver.id}`);
    assert.equal(r.total, 4);
    // 안 팔린 상품: 팔린 상품·새 상품 제외
    assert.deepEqual(r.candidates.map((c) => c.name).sort(), ['안 팔린 텀블러', '이미 판매중지한 상품']);
    // 왜 빠졌는지 집계 (등록 1년 안 됨 / 1년 안에 팔림 / 등록일 모름 / 안 팔림) + 가장 먼저 등록한 상품
    assert.deepEqual({ ...r.breakdown, oldestReg: undefined }, { total: 4, recent: 1, sold: 1, unknownReg: 0, unsold: 2, oldestReg: undefined });
    assert.equal(r.breakdown.oldestReg, '2025-01-10T01:00:00.000Z');
    const tumbler = r.candidates.find((c) => c.name === '안 팔린 텀블러');
    assert.equal(tumbler.url, 'https://smartstore.naver.com/main/products/7700000002');
    assert.equal(tumbler.code, 'dmm123');
    assert.equal(tumbler.last_sold_at, null);
    // 팔린 상품은 골라도 거절 (서버에서 다시 확인)
    const db = app.db;
    const soldId = db.get("SELECT id FROM products WHERE product_key = '9001'").id;
    await assert.rejects(call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: [soldId] }), /팔린 상품/);
    await assert.rejects(call('POST', '/api/products/action', { storeId: naver.id, action: 'archive', ids: [tumbler.id] }), /판매중지 또는 삭제/);
    // 고른 상품은 한 번에 5만 개까지 맡길 수 있음 (1000개 제한 없음)
    await assert.rejects(call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: Array.from({ length: 50001 }, (_, i) => i + 1) }), /50,000개까지/);

    // 판매중지
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'suspend', ids: [tumbler.id] });
    job = await waitJob();
    assert.equal(job.ok, 1);
    assert.deepEqual(mock.state.naver.calls.productStatus.at(-1), { no: '9002', statusType: 'SUSPENSION' });
    r = await call('GET', `/api/products?store=${naver.id}`);
    assert.equal(r.candidates.find((c) => c.id === tumbler.id).status_label, '판매중지');
    // 삭제 (두 개)
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: r.candidates.map((c) => c.id) });
    job = await waitJob();
    assert.equal(job.ok, 2);
    assert.deepEqual(mock.state.naver.calls.productDelete.sort(), ['9002', '9004']);
    r = await call('GET', `/api/products?store=${naver.id}`);
    assert.equal(r.candidates.length, 0);
    assert.equal(r.total, 2);

    // ---------- 쿠팡: 주문의 등록상품ID로 판매 여부, 삭제는 옵션 전부 판매중지 후 ----------
    coupangAddSheet(mock.state, { shipmentBoxId: '700000000971', orderId: '9200000971', vendorItemId: '971', name: '팔린쿠팡', sellerProductId: '5001' });
    await call('POST', '/api/sync', {});
    mock.state.coupang.products.push(
      { sellerProductId: 5001, sellerProductName: '팔린 쿠팡 상품', statusName: '승인완료', createdAt: '2025-02-01T10:00:00', productId: 307000001, items: [{ vendorItemId: 971, name: '실버' }] },
      { sellerProductId: 5002, sellerProductName: '안 팔린 쿠팡 장갑', statusName: '승인완료', createdAt: '2025-02-01T10:00:00', productId: 307000002, items: [{ vendorItemId: 880001, name: 'M' }, { vendorItemId: 880002, name: 'L' }] },
      { sellerProductId: 5003, sellerProductName: '안 팔린 쿠팡 의자', statusName: '승인완료', createdAt: '2025-03-01T10:00:00', items: [{ vendorItemId: 880003, name: '카키' }] }
    );
    const kst = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
    const listBefore = mock.state.coupang.calls.list.length;
    await call('POST', '/api/sales/backfill', { days: 372, storeId: coupang.id });
    await waitBackfill();
    // 쿠팡 발주서는 최근 약 180일까지만 주므로 불러오기도 187일까지만 (오래된 기간은 헛걸음)
    const oldestAsked = mock.state.coupang.calls.list.slice(listBefore).map((c) => c.from).sort()[0];
    assert.ok(oldestAsked >= kst(Date.now() - 188 * 86400000), `가장 오래된 조회 ${oldestAsked}`);
    await call('POST', '/api/products/fetch', { storeId: coupang.id });
    await waitJob();
    assert.ok(mock.state.coupang.calls.productList.length >= 2, 'nextToken 으로 다음 페이지');
    r = await call('GET', `/api/products?store=${coupang.id}`);
    // 1년 기준: 판매 기록이 180일치뿐이라 '충분해요'가 아님 → 오더허브가 계속 모으면 되는 날 안내
    assert.equal(r.coverage.ok, false);
    assert.equal(r.coverage.limited.days, 180);
    assert.equal(r.coverage.from, kst(Date.now() - 180 * 86400000));
    assert.equal(r.coverage.limited.readyOn, kst(Date.parse(r.coverage.from) + 365 * 86400000));
    await assert.rejects(call('POST', '/api/products/action', { storeId: coupang.id, action: 'suspend', ids: [1] }), /최근 180일 주문만/);
    // 6개월(180일) 기준은 됨
    r = await call('GET', `/api/products?store=${coupang.id}&months=6`);
    assert.equal(r.coverage.ok, true);
    assert.equal(r.coverage.limited, null);
    assert.deepEqual(r.candidates.map((c) => c.name).sort(), ['안 팔린 쿠팡 의자', '안 팔린 쿠팡 장갑']);
    const gloves = r.candidates.find((c) => c.name === '안 팔린 쿠팡 장갑');
    assert.equal(gloves.url, 'https://www.coupang.com/vp/products/307000002');
    const chair = r.candidates.find((c) => c.name === '안 팔린 쿠팡 의자');
    await call('POST', '/api/products/action', { storeId: coupang.id, action: 'suspend', ids: [chair.id], months: 6 });
    job = await waitJob();
    assert.equal(job.ok, 1);
    assert.deepEqual(mock.state.coupang.calls.itemStop, ['880003']);
    await call('POST', '/api/products/action', { storeId: coupang.id, action: 'delete', ids: [gloves.id], months: 6 });
    job = await waitJob();
    assert.equal(job.ok, 1, JSON.stringify(job.failed));
    assert.deepEqual(mock.state.coupang.calls.itemStop.slice(1), ['880001', '880002'], '삭제 전에 옵션 전부 판매중지');
    assert.deepEqual(mock.state.coupang.calls.productDelete, ['5002']);
    r = await call('GET', `/api/products?store=${coupang.id}&months=6`);
    assert.deepEqual(r.candidates.map((c) => c.name), ['안 팔린 쿠팡 의자']);
    // 쿠팡 목록엔 판매중지 여부가 안 나오니, 다시 불러와도 오더허브에서 판매중지한 기록은 남김
    await call('POST', '/api/products/fetch', { storeId: coupang.id });
    await waitJob();
    r = await call('GET', `/api/products?store=${coupang.id}&months=6`);
    const chair2 = r.candidates.find((c) => c.name === '안 팔린 쿠팡 의자');
    assert.equal(chair2.status_label, '승인완료');
    assert.ok(chair2.suspended_at, '판매중지한 때');
    // 1.10.0 에서 372일 불러와 판매 기록 시작일이 실제보다 길게 저장된 쿠팡 스토어도 바로잡아 보여줌
    const cst = JSON.parse(app.db.get('SELECT state FROM stores WHERE id = ?', coupang.id).state);
    delete cst.coverageCapped;
    cst.coverageFrom = kst(Date.now() - 372 * 86400000);
    app.db.run('UPDATE stores SET state = ? WHERE id = ?', JSON.stringify(cst), coupang.id);
    r = await call('GET', `/api/products?store=${coupang.id}`);
    assert.equal(r.coverage.from, kst(Date.parse(cst.backfilledAt) - 180 * 86400000));
    assert.equal(r.coverage.ok, false);
    const sales = await call('GET', `/api/sales?from=${kst(Date.now() - 30 * 86400000)}&to=${kst(Date.now())}`);
    assert.equal(sales.stores.find((s) => s.id === coupang.id).coverageFrom, r.coverage.from, '매출 화면도 같은 시작일');
    // 지워진(꺼진) 스토어를 고르면 첫 스토어로
    r = await call('GET', '/api/products?store=99999');
    assert.equal(r.storeId, naver.id);

    // ---------- 11번가: 판매중지(전시중지)만, 상품 삭제 API 없음 ----------
    mock.state.eleven.reset = false;
    const ymd = (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10).replace(/-/g, '/');
    elevenAddOrder(mock.state, { ordNo: '2026112700099', dlvNo: '9000099', state: 'DECIDED', prdNo: '8800000004' });
    mock.state.eleven.products.push(
      { prdNo: '8800000001', prdNm: '안 팔린 11번가 우산', selStatCd: '103', selStatNm: '판매중', sellerPrdCd: 'dmm777', aplBgnDy: '2025/01/10' },
      { prdNo: '8800000002', prdNm: '11번가 품절 상품', selStatCd: '104', selStatNm: '품절', createDt: '2025-02-10 10:00:00' },
      { prdNo: '8800000003', prdNm: '등록일 모르는 상품', selStatCd: '103', selStatNm: '판매중' },
      { prdNo: '8800000004', prdNm: '팔린 11번가 상품', selStatCd: '103', selStatNm: '판매중', aplBgnDy: '2025/01/01' },
      { prdNo: '8800000005', prdNm: '새로 올린 11번가 상품', selStatCd: '103', selStatNm: '판매중', aplBgnDy: ymd(Date.now() - 10 * 86400000) },
      { prdNo: '8800000006', prdNm: '판매종료 상품', selStatCd: '106', selStatNm: '판매종료', aplBgnDy: '2024/01/01' }
    );
    // 지난 주문 불러오기가 일부(구매확정 목록) 실패하면 판매 기록을 믿을 수 없어 정리 금지
    mock.state.eleven.failList = 'completed';
    await call('POST', '/api/sales/backfill', { days: 372, storeId: eleven.id });
    let bf = await waitBackfill();
    assert.ok(bf.results[0].warnings?.length, '일부 실패 경고');
    r = await call('GET', `/api/products?store=${eleven.id}`);
    assert.equal(r.coverage.ok, false);
    assert.ok(r.coverage.incomplete);
    assert.deepEqual(r.actions, { suspend: '판매중지(전시중지)', delete: null });
    assert.match(r.guide, /삭제가 없/);
    // 다시 문제없이 불러오면 풀림
    mock.state.eleven.failList = null;
    await call('POST', '/api/sales/backfill', { days: 372, storeId: eleven.id });
    bf = await waitBackfill();
    assert.equal(bf.results[0].warnings, null);
    await call('POST', '/api/products/fetch', { storeId: eleven.id });
    job = await waitJob();
    assert.equal(job.error, null);
    // 103·104·105 상태별로, 2개씩 페이지를 넘겨 조회 (105 는 '조회된 데이터가 없습니다')
    const lists = mock.state.eleven.calls.productList;
    assert.deepEqual([...new Set(lists.map((x) => x.selStatCd))], ['103', '104', '105']);
    assert.ok(lists.some((x) => x.selStatCd === '103' && x.start === '3'), '다음 페이지');
    r = await call('GET', `/api/products?store=${eleven.id}`);
    assert.equal(r.coverage.ok, true);
    assert.equal(r.total, 5, '판매종료(106)는 뺌');
    assert.equal(r.unknownReg, 1);
    assert.deepEqual(r.candidates.map((c) => c.name).sort(), ['11번가 품절 상품', '안 팔린 11번가 우산']);
    const umbrella = r.candidates.find((c) => c.name === '안 팔린 11번가 우산');
    assert.equal(umbrella.url, 'https://www.11st.co.kr/products/8800000001');
    assert.equal(umbrella.code, 'dmm777');
    await assert.rejects(call('POST', '/api/products/action', { storeId: eleven.id, action: 'delete', ids: [umbrella.id] }), /삭제할 수 없어요/);
    await call('POST', '/api/products/action', { storeId: eleven.id, action: 'suspend', ids: [umbrella.id] });
    job = await waitJob();
    assert.equal(job.ok, 1, JSON.stringify(job.failed));
    assert.equal(job.label, '판매중지(전시중지)');
    assert.deepEqual(mock.state.eleven.calls.stopDisplay, ['8800000001']);
    r = await call('GET', `/api/products?store=${eleven.id}`);
    assert.equal(r.candidates.find((c) => c.id === umbrella.id).status, 'SUSPENSION');
    // 이미 전시중지된 상품은 다시 요청하지 않음
    await call('POST', '/api/products/action', { storeId: eleven.id, action: 'suspend', ids: [umbrella.id] });
    job = await waitJob();
    assert.equal(job.ok, 1);
    assert.equal(mock.state.eleven.calls.stopDisplay.length, 1);
  });

  await t.test('상품 작업 맡기기: 스토어마다 동시에 · 같은 스토어는 차례로 · 멈추기 · 다시 시작해도 이어서 · 통째로 맡기기 · 끊기면 다시', async () => {
    const wait = async (fn, n = 800) => {
      for (let i = 0; i < n; i++) {
        const v = await fn();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error('시간 초과');
    };
    const work = async () => (await call('GET', '/api/products/job')).work;
    const idle = () => wait(async () => {
      const w = await work();
      return !w.running.length && !w.waiting.length ? w : null;
    });
    const stores = (await call('GET', '/api/stores')).stores;
    const naver = stores.find((s) => s.type === 'naver');
    const coupang = stores.find((s) => s.type === 'coupang');
    const eleven = stores.find((s) => s.type === 'elevenst');
    const old = '2025-01-10T10:00:00.000+09:00';
    const nvp = (no, name) => ({ originProductNo: no, channelProducts: [{ originProductNo: no, channelProductNo: no + 100000, name, statusType: 'SALE', regDate: old, salePrice: 1000, stockQuantity: 1 }] });
    for (let i = 1; i <= 12; i++) mock.state.naver.products.push(nvp(9100 + i, `정리할 상품 ${i}`));
    mock.state.coupang.products.push(
      { sellerProductId: 5101, sellerProductName: '쿠팡 정리 1', statusName: '승인완료', createdAt: '2025-02-01T10:00:00', items: [{ vendorItemId: 881001, name: 'A' }] },
      { sellerProductId: 5102, sellerProductName: '쿠팡 정리 2', statusName: '승인완료', createdAt: '2025-02-02T10:00:00', items: [{ vendorItemId: 881002, name: 'A' }] }
    );
    await call('POST', '/api/products/fetch', { storeId: naver.id });
    // 다른 스토어(쿠팡) 목록 불러오기는 기다리지 않고 동시에
    assert.equal((await call('POST', '/api/products/fetch', { storeId: coupang.id })).started, true);
    await idle();
    let r = await call('GET', `/api/products?store=${naver.id}`);
    const ids = r.candidates.map((c) => c.id);
    assert.equal(ids.length, 12);
    assert.deepEqual(r.queued, []);

    // 한 스토어 안에서도 마켓 한도 안에서 여러 개를 동시에 (스마트스토어 3개씩)
    mock.state.naver.gate = makeGate(); // 확인하는 동안 마켓이 답을 안 주고 붙잡고 있음
    mock.state.coupang.gate = makeGate();
    mock.state.naver.maxInFlight = 0;
    let res = await call('POST', '/api/products/action', { storeId: naver.id, action: 'suspend', ids: ids.slice(0, 6) });
    assert.equal(res.started, true);
    // 같은 스토어에 또 맡기면 기다렸다가 차례로 (이미 맡긴 상품은 빼고)
    res = await call('POST', '/api/products/fetch', { storeId: naver.id });
    assert.equal(res.started, false);
    await assert.rejects(call('POST', '/api/products/fetch', { storeId: naver.id }), /이미 상품 목록 불러오기를 맡겨/);
    res = await call('POST', '/api/products/action', { storeId: naver.id, action: 'suspend', ids: ids.slice(4, 9) });
    assert.deepEqual([res.started, res.count, res.dup], [false, 3, 2]);
    await assert.rejects(call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: ids.slice(0, 2) }), /이미 맡긴 작업/);
    // 다른 스토어(쿠팡)는 기다리지 않고 동시에
    r = await call('GET', `/api/products?store=${coupang.id}&months=6`);
    const cids = r.candidates.filter((c) => c.name.startsWith('쿠팡 정리')).map((c) => c.id);
    res = await call('POST', '/api/products/action', { storeId: coupang.id, action: 'suspend', ids: cids, months: 6 });
    assert.equal(res.started, true);
    let w = res.work;
    assert.deepEqual(w.running.map((j) => j.storeId).sort(), [naver.id, coupang.id].sort());
    assert.deepEqual(w.waiting.map((x) => [x.type, x.after, x.up, x.down]), [['fetch', true, false, true], ['suspend', true, true, false]]);
    // 같은 스토어의 기다리는 작업끼리 순서 바꾸기
    w = (await call('POST', '/api/products/queue/move', { id: w.waiting[1].id, dir: -1 })).work;
    assert.deepEqual(w.waiting.map((x) => x.type), ['suspend', 'fetch']);
    // 화면: 맡긴 상품은 다시 못 고르게
    r = await call('GET', `/api/products?store=${naver.id}`);
    assert.deepEqual(r.queued.sort((a, b) => a - b), ids.slice(0, 9));
    // 맡긴 작업은 DB 에 저장 (서버가 다시 시작돼도 이어서): 진행 중인 것 먼저, 그다음 기다리는 순서대로
    const savedTasks = app.db.getSetting('product_tasks');
    assert.deepEqual(savedTasks.filter((x) => x.storeId === naver.id).map((x) => x.type), ['suspend', 'suspend', 'fetch']);
    await wait(async () => mock.state.naver.inFlight >= 3);
    mock.state.naver.gate.release();
    mock.state.coupang.gate.release();
    mock.state.naver.gate = mock.state.coupang.gate = null;
    w = await idle();
    assert.equal(mock.state.naver.maxInFlight, 3, '동시에 3개까지만');
    assert.deepEqual(app.db.getSetting('product_tasks'), []);
    assert.equal(w.done.find((j) => j.storeId === naver.id).type, 'fetch', '순서를 바꾼 대로 목록 불러오기가 마지막');
    assert.equal(w.done.find((j) => j.storeId === coupang.id).ok, 2);
    r = await call('GET', `/api/products?store=${naver.id}`);
    assert.equal(r.candidates.filter((c) => c.status === 'SUSPENSION').length, 9);

    // 멈추기: 마켓에 보내 둔 것만 끝내고 멈춤, 남은 상품은 그대로 (다시 시작해도 하지 않음)
    mock.state.naver.gate = makeGate(3); // 세 개는 바로 되고 그다음부터 붙잡힘
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids });
    await wait(async () => ((await work()).running[0]?.done || 0) >= 3);
    w = (await call('POST', '/api/products/stop', { storeId: naver.id })).work;
    assert.equal(w.running[0].stopping, true);
    assert.deepEqual(app.db.getSetting('product_tasks'), [], '멈춘 작업은 다시 시작하지 않음');
    mock.state.naver.gate.release();
    mock.state.naver.gate = null;
    w = await idle();
    let job = w.done.find((j) => j.storeId === naver.id);
    assert.equal(job.stopped, true);
    assert.ok(job.ok >= 3 && job.ok <= 6, `${job.ok}개 하고 멈춤 (보내 둔 것까지만)`);
    const deleted = job.ok;

    // 서버가 다시 시작되면: 저장돼 있던 작업을 이어받아 남은 것만 (꺼지기 전에 지운 상품은 다시 안 보내고 '성공'에 넣음)
    const remain = (await call('GET', `/api/products?store=${naver.id}`)).candidates.filter((c) => ids.includes(c.id)).length;
    assert.equal(remain, 12 - deleted);
    const now = new Date().toISOString();
    app.db.setSetting('product_tasks', [{ id: 'resume01', storeId: naver.id, type: 'delete', label: '삭제', months: 12, picked: true, ids, addedAt: now, startedAt: now }]);
    const { ProductService } = require('../src/products');
    const svc2 = new ProductService({ db: app.db, products: app.products.products, sync: app.sync });
    assert.equal(svc2.work().paused, true, '서버가 다 뜰 때까지 기다림');
    assert.equal(svc2.resume(), 1);
    await wait(async () => svc2.latest && !svc2.latest.running);
    job = svc2.jobView(svc2.latest);
    assert.deepEqual([job.resumed, job.total, job.ok, job.skipped, job.error], [true, 12, 12, 0, null]);
    assert.equal(ids.length - deleted, remain);
    assert.equal(new Set(mock.state.naver.calls.productDelete).size, mock.state.naver.calls.productDelete.length, '같은 상품을 두 번 지우지 않음');
    assert.deepEqual(app.db.getSetting('product_tasks'), []);

    // 여러 스토어를 통째로 한 번에: 쿠팡은 1년 기록이 없어 6개월로, 11번가는 삭제가 없어 빠짐
    const sent = [];
    app.products.notifier = { send: async (m) => sent.push(m) };
    for (let i = 13; i <= 15; i++) mock.state.naver.products.push(nvp(9100 + i, `정리할 상품 ${i}`));
    app.db.run('UPDATE products SET fetched_at = ? WHERE store_id = ?', new Date(Date.now() - 7 * 3600000).toISOString(), naver.id);
    const ov = (await call('GET', '/api/products/overview?months=12')).stores;
    assert.deepEqual(ov.map((s) => s.id).sort(), [naver.id, coupang.id, eleven.id].sort());
    assert.equal(ov.find((s) => s.id === naver.id).coverage.ok, true);
    const ovC = ov.find((s) => s.id === coupang.id);
    assert.ok(ovC.coverage.limited);
    assert.equal(ovC.six.ok, true);
    assert.equal(ovC.six.unsold, 3);
    assert.deepEqual(ov.find((s) => s.id === eleven.id).actions.delete, null);
    const stopsBefore = mock.state.coupang.calls.itemStop.length;
    res = await call('POST', '/api/products/bulk', { action: 'delete', storeIds: [naver.id, coupang.id, eleven.id], months: 12, fallback6: true });
    assert.deepEqual(res.added.map((a) => [a.storeId, a.months]), [[naver.id, 12], [coupang.id, 6]]);
    assert.equal(res.skipped.length, 1);
    assert.match(res.skipped[0].reason, /삭제할 수 없어요/);
    assert.match((await call('POST', '/api/products/bulk', { action: 'delete', storeIds: [naver.id], months: 12 })).skipped[0].reason, /이미 통째로/);
    w = await idle();
    // 목록이 오래돼(6시간 넘음) 새로 불러온 뒤 그때 안 팔린 상품 전부 (새로 올라온 13~15 포함)
    r = await call('GET', `/api/products?store=${naver.id}`);
    assert.equal(r.candidates.length, 0);
    assert.ok(['9113', '9114', '9115'].every((k) => mock.state.naver.calls.productDelete.includes(k)));
    assert.equal(w.done.find((j) => j.storeId === naver.id).all, true);
    // 쿠팡: 오더허브에서 판매중지한 상품이라 옵션 판매중지 없이 바로 삭제
    assert.equal(mock.state.coupang.calls.itemStop.length, stopsBefore);
    assert.ok(['5003', '5101', '5102'].every((k) => mock.state.coupang.calls.productDelete.includes(k)));
    // 끝나면 스토어마다 휴대폰 알림
    assert.equal(sent.length, 2);
    assert.ok(sent.every((m) => m.type === 'product' && /삭제 끝났어요/.test(m.title) && m.url === '/#/products'));
    assert.match(sent.at(-1).body, /맡긴 작업을 모두 마쳤어요/);

    // 판매 기록이 모자란 스토어를 통째로 맡기면 지난 주문부터 불러온 뒤 정리
    const est = JSON.parse(app.db.get('SELECT state FROM stores WHERE id = ?', eleven.id).state);
    est.coverageFrom = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
    app.db.run('UPDATE stores SET state = ? WHERE id = ?', JSON.stringify(est), eleven.id);
    assert.equal((await call('GET', `/api/products?store=${eleven.id}`)).coverage.ok, false);
    await assert.rejects(call('POST', '/api/products/action', { storeId: eleven.id, action: 'suspend', ids: [1] }), /판매 기록이/);
    res = await call('POST', '/api/products/bulk', { action: 'suspend', storeIds: [eleven.id], months: 12 });
    assert.equal(res.added[0].backfill, true);
    w = await idle();
    job = w.done.find((j) => j.storeId === eleven.id);
    assert.equal(job.error, null, job.error);
    assert.equal(app.sync.backfillState.storeId, eleven.id);
    assert.equal(app.sync.backfillState.days, 372);
    assert.ok(mock.state.eleven.calls.stopDisplay.includes('8800000002'));
    assert.equal(mock.state.eleven.calls.stopDisplay.filter((k) => k === '8800000001').length, 1, '이미 판매중지한 상품은 다시 안 보냄');

    // 연결이 끊기면 조금 뒤 한 번 더, 그래도 안 되면 멈췄다가 나중에(테스트는 30ms 뒤) 남은 것부터 다시
    for (let i = 16; i <= 18; i++) mock.state.naver.products.push(nvp(9100 + i, `정리할 상품 ${i}`));
    await call('POST', '/api/products/fetch', { storeId: naver.id });
    await idle();
    sent.length = 0;
    mock.state.naver.dropProducts = 6;
    await call('POST', '/api/products/bulk', { action: 'delete', storeIds: [naver.id], months: 12 });
    w = await idle();
    job = w.done.find((j) => j.storeId === naver.id);
    assert.deepEqual([job.error, job.ok, mock.state.naver.dropProducts], [null, 3, 0]);
    const ev = app.db.all("SELECT message FROM events WHERE type = 'product' ORDER BY id DESC LIMIT 6").map((e) => e.message);
    assert.ok(ev.some((m) => /잠시 멈춤/.test(m) && /남은 것부터 다시/.test(m)), ev.join('\n'));
    assert.equal(sent.length, 1, '다시 해서 끝났을 때만 알림');

    // 전부 멈추기: 기다리는 작업은 취소, 진행 중인 작업은 멈춤
    for (let i = 19; i <= 24; i++) mock.state.naver.products.push(nvp(9100 + i, `정리할 상품 ${i}`));
    await call('POST', '/api/products/fetch', { storeId: naver.id });
    await idle();
    mock.state.naver.gate = makeGate();
    await call('POST', '/api/products/bulk', { action: 'suspend', storeIds: [naver.id], months: 12 });
    await call('POST', '/api/products/fetch', { storeId: naver.id });
    w = (await call('POST', '/api/products/stop', { all: true })).work;
    assert.equal(w.waiting.length, 0);
    mock.state.naver.gate.release();
    mock.state.naver.gate = null;
    w = await idle();
    assert.equal(w.done.find((j) => j.storeId === naver.id).stopped, true);
    // 끝난 작업 결과 지우기
    w = (await call('POST', '/api/products/done/clear', {})).work;
    assert.equal(w.done.length, 0);
  });

  await t.test('상품 작업을 맡겨 두고 자리를 비워도: 마켓 점검이면 멈췄다 이어서 · 권한 오류면 바로 중단 · 한 상품만 안 되면 넘어감 · 주문 수집이 멈춰 있으면 안 지움', async () => {
    const wait = async (fn, n = 800) => {
      for (let i = 0; i < n; i++) {
        const v = await fn();
        if (v) return v;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error('시간 초과');
    };
    const work = async () => (await call('GET', '/api/products/job')).work;
    const idle = () => wait(async () => {
      const w = await work();
      return !w.running.length && !w.waiting.length ? w : null;
    });
    const nst = mock.state.naver;
    const naver = (await call('GET', '/api/stores')).stores.find((s) => s.type === 'naver');
    const old = '2025-01-10T10:00:00.000+09:00';
    const add = async (from, to) => {
      for (let no = from; no <= to; no++) nst.products.push({ originProductNo: no, channelProducts: [{ originProductNo: no, channelProductNo: no + 100000, name: `상품 ${no}`, statusType: 'SALE', regDate: old, salePrice: 1000, stockQuantity: 1 }] });
      await call('POST', '/api/products/fetch', { storeId: naver.id });
      await idle();
      const c = (await call('GET', `/api/products?store=${naver.id}`)).candidates;
      return c.filter((x) => Number(x.key) >= from && Number(x.key) <= to).map((x) => x.id);
    };
    const sent = [];
    app.products.notifier = { send: async (m) => sent.push(m) };
    const RETRY = app.products.sync.config.productRetryMs;
    await call('POST', '/api/products/done/clear', {});

    // 1) 하는 중에 마켓 시스템 점검(503): 남은 상품을 '실패'로 쌓지 않고 멈췄다가, 점검이 끝나면 남은 것부터. 결과는 합쳐서
    let ids = await add(9201, 9220);
    app.products.sync.config.productRetryMs = 60000; // 저절로 다시 하지 않게 (여기선 [지금 다시]로)
    nst.gate = makeGate(5); // 다섯 개는 바로 되고 그다음부터 붙잡힘
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids });
    await wait(async () => ((await work()).running[0]?.done || 0) >= 5);
    app.products.sync.config.productRetryMs = 20; // 바로 한 번 더 보내 보는 간격은 짧게
    nst.productDown = true;
    nst.gate.release();
    nst.gate = null;
    let w = await wait(async () => {
      const x = await work();
      return x.waiting[0]?.retryAt || (!x.running.length && !x.waiting.length) ? x : null;
    });
    // 점검 중에는 여러 번 다시 해도 실패로 남지 않음 (맨 뒤로 돌려가며)
    const paused = w.waiting[0] || w.running[0];
    assert.ok(paused, '점검 중에는 끝나지 않고 기다림');
    assert.ok(w.done.every((d) => d.type !== 'delete'), '멈춘 동안은 끝난 작업에 없음');
    app.products.sync.config.productRetryMs = 60000;
    w = await wait(async () => {
      const x = await work();
      return x.waiting[0]?.retryAt && Date.parse(x.waiting[0].retryAt) - Date.now() > 5000 ? x : null;
    });
    assert.ok(w.waiting[0].done >= 5 && w.waiting[0].done < 20, `${w.waiting[0].done}개 하고 멈춤`);
    assert.equal(w.waiting[0].total, 20);
    assert.ok(w.waiting[0].reason, '왜 멈췄는지 보임');
    // 멈춘 동안 서버가 다시 시작돼도: 남은 상품과 지금까지의 결과가 저장돼 있음
    const saved = app.db.getSetting('product_tasks')[0];
    assert.equal(saved.ids.length, 20 - w.waiting[0].done);
    assert.equal(saved.total, 20);
    assert.equal(sent.length, 0, '다시 할 거라 알림은 아직');
    // 점검 끝 → [지금 다시]
    nst.productDown = false;
    app.products.sync.config.productRetryMs = RETRY;
    await call('POST', '/api/products/queue/now', { id: w.waiting[0].id });
    w = await idle();
    let job = w.done[0];
    assert.deepEqual([job.type, job.total, job.done, job.ok + job.failedCount, job.left, job.error], ['delete', 20, 20, 20, 0, null]);
    assert.equal(sent.length, 1);
    assert.match(sent[0].title, /삭제 끝났어요/);

    // 2) 권한이 없으면(403): 만 개를 다 보내 보지 않고 바로 중단하고 이유를 알림. 남은 상품은 실패로 안 침
    ids = await add(9301, 9330);
    sent.length = 0;
    nst.productCalls = 0;
    nst.productDenied = true;
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'suspend', ids });
    w = await idle();
    job = w.done[0];
    assert.match(job.error, /상품 API 권한이 없습니다/);
    assert.deepEqual([job.ok, job.failedCount, job.left], [0, 0, 30]);
    assert.ok(nst.productCalls <= 6, `${nst.productCalls}번만 보내고 멈춤`);
    assert.match(sent[0].title, /중단됐어요/);
    assert.match(sent[0].body, /못 한 것 30개/);
    nst.productDenied = false;

    // 3) 한 상품만 계속 응답이 없으면(504): 나머지는 다 하고, 그 상품은 세 번 해 본 뒤 실패로
    nst.productTimeoutKeys = new Set(['9305']);
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'suspend', ids });
    w = await idle();
    job = w.done[0];
    assert.deepEqual([job.ok, job.failedCount, job.left, job.error], [29, 1, 0, null]);
    assert.equal(job.failed[0].name, '상품 9305');
    nst.productTimeoutKeys = null;
    // 같은 스토어의 앞 결과도 그대로 남아 있음 (삭제 → 판매중지 중단 → 판매중지)
    assert.deepEqual(w.done.filter((d) => d.storeId === naver.id && d.type !== 'fetch').map((d) => d.type), ['suspend', 'suspend', 'delete']);
    // 서버가 다시 시작돼도 결과를 볼 수 있음
    const { ProductService } = require('../src/products');
    const svc2 = new ProductService({ db: app.db, products: app.products.products, sync: app.sync });
    assert.equal(svc2.work().done[0].id, job.id);

    // 4) 이 스토어의 주문 수집이 6시간 넘게 멈춰 있으면: 그 사이 팔렸는지 몰라서 지우지 않고 기다림 → 수집되면 이어서
    const okAt = app.db.get('SELECT last_success_at AS at FROM stores WHERE id = ?', naver.id).at;
    app.db.run('UPDATE stores SET last_success_at = ? WHERE id = ?', new Date(Date.now() - 7 * 3600000).toISOString(), naver.id);
    app.products.sync.config.productRetryMs = 60000;
    nst.productCalls = 0;
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: ids.slice(0, 5) });
    w = await wait(async () => {
      const x = await work();
      return x.waiting[0]?.retryAt ? x : null;
    });
    assert.match(w.waiting[0].reason, /주문 수집이 6시간 넘게 안 돼서/);
    assert.equal(nst.productCalls, 0, '마켓에 아무것도 안 보냄');
    app.db.run('UPDATE stores SET last_success_at = ? WHERE id = ?', okAt, naver.id);
    app.products.sync.config.productRetryMs = RETRY;
    await call('POST', '/api/products/queue/now', { id: w.waiting[0].id });
    w = await idle();
    assert.deepEqual([w.done[0].type, w.done[0].ok, w.done[0].error], ['delete', 5, null]);

    // 상품 한 개만 맡겨도 (동시에 하는 일꾼 수보다 적은 개수)
    for (const n of [1, 2]) {
      await call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: ids.slice(5 + n * 2, 5 + n * 3) });
      w = await idle();
      assert.deepEqual([w.done[0].total, w.done[0].ok, w.done[0].error], [n, n, null]);
    }

    // 실제 마켓 응답으로: 지워졌는데 답만 못 받은 상품(다시 보내면 404)은 성공, 인증 서버가 잠깐 안 되는 것(500)은 키 문제가 아니라 잠시 멈춤
    ids = await add(9401, 9406);
    nst.dropAfterDelete = 1;
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: ids.slice(0, 3) });
    w = await idle();
    assert.deepEqual([w.done[0].ok, w.done[0].failedCount, w.done[0].skipped, w.done[0].error], [3, 0, 0, null]);
    app.products.sync.config.productRetryMs = 3000;
    nst.tokens.clear();
    nst.tokenDown = true;
    await call('POST', '/api/products/action', { storeId: naver.id, action: 'delete', ids: ids.slice(3) });
    w = await wait(async () => {
      const x = await work();
      return x.waiting[0]?.retryAt || x.done[0]?.error ? x : null;
    });
    assert.match(w.waiting[0].reason, /인증 서버 오류/);
    nst.tokenDown = false;
    app.products.sync.config.productRetryMs = RETRY;
    await call('POST', '/api/products/queue/now', { id: w.waiting[0].id });
    w = await idle();
    assert.deepEqual([w.done[0].ok, w.done[0].failedCount, w.done[0].error], [3, 0, null]);

    // 쿠팡: 윙에서 이미 삭제한 상품은 실패가 아니라 '이미 없어짐'
    const cp = mock.state.coupang;
    const coupang = (await call('GET', '/api/stores')).stores.find((s) => s.type === 'coupang');
    for (const no of [5901, 5902]) cp.products.push({ sellerProductId: no, sellerProductName: `쿠팡 상품 ${no}`, statusName: '승인완료', createdAt: '2025-02-01T10:00:00', items: [{ vendorItemId: 890000 + no, name: '기본' }] });
    await call('POST', '/api/products/fetch', { storeId: coupang.id });
    await idle();
    const cids = (await call('GET', `/api/products?store=${coupang.id}&months=6`)).candidates.filter((x) => ['5901', '5902'].includes(x.key)).map((x) => x.id);
    assert.equal(cids.length, 2);
    cp.products.find((p) => p.sellerProductId === 5902).statusName = '상품삭제';
    await call('POST', '/api/products/action', { storeId: coupang.id, action: 'delete', ids: cids, months: 6 });
    w = await idle();
    assert.deepEqual([w.done[0].ok, w.done[0].skipped, w.done[0].failedCount, w.done[0].error], [1, 1, 0, null]);
    cp.products = cp.products.filter((p) => ![5901, 5902].includes(p.sellerProductId));

    // 5) 11번가 스토어끼리는 같은 중계 서버를 쓰니 합쳐서 한 빠르기로 (둘이 동시에 몰려 접속이 막히지 않게). 스마트스토어는 스토어마다 따로
    const { getConnector } = require('../src/connectors');
    const conf = { productPerSec: null };
    const lim = (type) => app.products.limiterFor(getConnector(type), conf);
    assert.equal(lim('elevenst'), lim('elevenst'));
    assert.equal(lim('lotteon'), lim('lotteon'));
    assert.notEqual(lim('elevenst'), lim('lotteon'));
    assert.notEqual(lim('naver'), lim('naver'));
    app.products.limiters.clear();
  });

  await t.test('수집 오류 알림은 한 번만, 복구되면 정상화 알림', async () => {
    mock.state.coupang.rejectAuth = true;
    const before = mock.state.telegram.messages.length;
    const r1 = await call('POST', '/api/sync', {});
    assert.equal(r1.errors, 1);
    await call('POST', '/api/sync', {});
    const errMsgs = mock.state.telegram.messages.slice(before).filter((m) => /수집 오류/.test(m.text));
    assert.equal(errMsgs.length, 1);
    const stores = (await call('GET', '/api/stores')).stores;
    assert.match(stores.find((s) => s.type === 'coupang').lastError, /인증 실패/);
    mock.state.coupang.rejectAuth = false;
    await call('POST', '/api/sync', {});
    assert.ok(mock.state.telegram.messages.slice(before).some((m) => /정상화/.test(m.text)));
  });

  await t.test('11번가 시스템 점검(503 안내 페이지): 점검 안내만 보이고 휴대폰 알림 없음, 끝나면 조용히 정상화', async () => {
    const st = async () => (await call('GET', '/api/stores')).stores.find((s) => s.type === 'elevenst');
    const before = mock.state.telegram.messages.length;
    mock.state.eleven.maintenance = true;
    try {
      await call('POST', '/api/sync', {});
      const err = (await st()).lastError;
      assert.match(err, /^11번가가 지금 시스템 점검 중입니다 \(HTTP 503\)/);
      assert.doesNotMatch(err, /DOCTYPE|<html|<meta/, 'HTML 원문을 그대로 보여주지 않음');
      await call('POST', '/api/sync', {});
      // 연결 테스트도 점검 안내
      await assert.rejects(call('POST', '/api/stores/test', { type: 'elevenst', credentials: ELEVEN }), /시스템 점검 중/);
    } finally {
      mock.state.eleven.maintenance = false;
    }
    await call('POST', '/api/sync', {});
    assert.equal((await st()).lastError, null);
    const sent = mock.state.telegram.messages.slice(before).map((m) => m.text);
    assert.ok(!sent.some((x) => /수집 오류/.test(x) && /11번가/.test(x)), `점검으로 오류 알림을 보내지 않음: ${sent.join(' | ')}`);
    assert.ok(!sent.some((x) => /정상화/.test(x)), '정상화 알림도 없음');
    // 점검이 끝난 뒤 진짜 오류가 나면 그때는 알림
    mock.state.eleven.maintenance = true;
    await call('POST', '/api/sync', {});
    mock.state.eleven.maintenance = false;
    mock.state.eleven.reset = true;
    try {
      await call('POST', '/api/sync', {});
    } finally {
      mock.state.eleven.reset = false;
    }
    assert.ok(mock.state.telegram.messages.slice(before).some((m) => /수집 오류/.test(m.text) && /11번가/.test(m.text)), '점검 뒤 다른 오류는 알림');
    await call('POST', '/api/sync', {});
  });

  await t.test('되돌리기 / 이력 / 기기 관리', async () => {
    naverAddOrder(mock.state, { productOrderId: '2026112200000401', orderId: '2026112290000031', name: '되돌림' });
    await call('POST', '/api/sync', {});
    const o = await orderByNo('2026112290000031');
    await call('POST', '/api/orders/purchase', { ids: [o.id] });
    const rv = await call('POST', `/api/orders/${o.id}/revert`, {});
    assert.equal(rv.status, 'NEW');
    const ev = await call('GET', '/api/events?limit=50');
    assert.ok(ev.events.length > 5);

    // 기기 목록: 이 기기 하나 (등록은 닫혀 있음)
    let dv = await call('GET', '/api/auth/devices');
    assert.equal(dv.enrollOpenUntil, null);
    assert.equal(dv.devices.filter((d) => d.current).length, 1);
    // 등록이 닫혀 있으면 새 기기는 못 들어옴
    const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    assert.equal((await anon('/api/auth/device', { body: '{}', headers: { 'User-Agent': UA } })).status, 401);
    // [새 기기 등록 열기] → 10분 동안 한 대
    const op = await call('POST', '/api/auth/devices/open', {});
    assert.ok(Date.parse(op.openUntil) > Date.now() + 9.9 * 60000 && Date.parse(op.openUntil) < Date.now() + 10.1 * 60000);
    // 이미 쓰던 기기가 다시 들어와도(알림 등록) 열어 둔 등록은 그대로
    await call('POST', '/api/push/subscribe', { subscription: MY_PUSH });
    assert.equal((await anon('/api/auth/device', { body: JSON.stringify({ push: MY_PUSH }) })).status, 200);
    assert.ok((await call('GET', '/api/auth/devices')).enrollOpenUntil);
    const tgBefore = mock.state.telegram.messages.length;
    const nd = await anon('/api/auth/device', { body: '{}', headers: { 'User-Agent': UA } });
    assert.equal(nd.status, 200);
    assert.equal((await nd.json()).via, 'new');
    const other = nd.headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(base + '/api/orders/counts', { headers: { Cookie: other } })).status, 200);
    // 새 기기 등록 알림 (기기 이름 포함)
    assert.ok(mock.state.telegram.messages.slice(tgBefore).some((m) => /새 기기가 등록됐어요/.test(m.text) && /iPhone · 홈 화면 앱/.test(m.text)), tgTexts().slice(-3).join(' | '));
    // 한 대 들어오면 닫힘
    assert.equal((await anon('/api/auth/device', { body: '{}' })).status, 401);
    dv = await call('GET', '/api/auth/devices');
    assert.equal(dv.enrollOpenUntil, null);
    assert.ok(dv.devices.some((d) => !d.current && d.device === 'iPhone · 홈 화면 앱'));
    // 다른 기기가 알림을 켰다면 그 등록으로 다시 들어오지 못하게 함께 지움
    const OTHER_PUSH = { endpoint: 'https://web.push.apple.com/other-002', keys: { p256dh: 'C'.repeat(87), auth: 'otherSecret00002' } };
    await fetch(base + '/api/push/subscribe', { method: 'POST', headers: { Cookie: other, 'X-OrderHub': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ subscription: OTHER_PUSH }) });
    // [다른 기기 모두 내보내기]: 이 기기만 남김 (이 기기 알림 등록은 유지)
    const rm = await call('POST', '/api/auth/devices/remove-others', { keepEndpoint: MY_PUSH.endpoint });
    assert.ok(rm.sessions >= 2, JSON.stringify(rm));
    assert.equal(rm.push, 1);
    assert.equal((await fetch(base + '/api/orders/counts', { headers: { Cookie: other } })).status, 401);
    assert.equal((await anon('/api/auth/device', { body: JSON.stringify({ push: OTHER_PUSH }) })).status, 401);
    assert.ok((await call('GET', '/api/orders/counts')).all > 0);
    dv = await call('GET', '/api/auth/devices');
    assert.deepEqual(dv.devices.map((d) => d.current), [true]);
    assert.equal(app.db.get('SELECT COUNT(*) AS n FROM push_subscriptions').n, 1);
    await call('POST', '/api/push/unsubscribe', { endpoint: MY_PUSH.endpoint });
    app.auth.attempts.clear();
  });

  await t.test('서버를 다시 켜도 처음 등록은 다시 열리지 않음 / 복구용으로 다시 열면 알림 켜는 순간 닫힘', async () => {
    const { Auth } = require('../src/auth');
    const again = new Auth(app.db, {});
    assert.equal(again.enrollOpenUntil(), null);
    assert.equal(app.db.getSetting('admin_password'), null);
    // 복구: 처음 등록 표시를 바꿔 배포한 것처럼 → 24시간 다시 열림
    app.db.run("DELETE FROM settings WHERE key = 'device_bootstrap_1'");
    const boot = new Auth(app.db, {});
    assert.ok(Date.parse(boot.enrollOpenUntil()) > Date.now() + 23.9 * 3600000);
    // 내 기기가 알림을 켜면 바로 닫힘
    await call('POST', '/api/push/subscribe', { subscription: MY_PUSH });
    assert.equal(app.auth.enrollOpenUntil(), null);
    // 다시 열린 상태에서 알림이 등록된 내 기기가 들어와도 닫힘
    app.db.run("DELETE FROM settings WHERE key = 'device_bootstrap_1'");
    new Auth(app.db, {});
    assert.ok(app.auth.enrollOpenUntil());
    assert.equal((await anon('/api/auth/device', { body: JSON.stringify({ push: MY_PUSH }) })).status, 200);
    assert.equal(app.auth.enrollOpenUntil(), null);
    await call('POST', '/api/push/unsubscribe', { endpoint: MY_PUSH.endpoint });
  });
});
