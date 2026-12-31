'use strict';
// 테스트용 가짜 ESM(G마켓·옥션) / 롯데ON 서버 - 인증(JWT 서명, Bearer 키)을 실제처럼 검증
const crypto = require('node:crypto');

const ESM = { masterId: 'master01', secretKey: 'esm-secret', gmarketId: 'gseller', auctionId: 'aseller' };
const LOTTEON = { apiKey: 'lotteonKey', trNo: 'LO10012345' };
const ESM_COURIERS = new Set([10001, 10003, 10005, 10006, 10007, 10008, 10013]);
const LOTTEON_COURIERS = new Set(['0001', '0002', '0004', '0005', '0006']);

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function kstStamp(d = new Date()) {
  return new Date(d.getTime() + 9 * 3600000).toISOString().replace(/[-:T]/g, '').slice(0, 14);
}

function createEsmLotteonState() {
  return {
    esm: { orders: new Map(), qnas: [], goods: [], tokenSeq: 0, calls: { list: [], check: [], ship: [], qna: [], answers: [], goodsSearch: [], sellStatus: [], goodsDelete: [] }, minIntervalMs: 0, lastCall: new Map(), rateLimited: 0 },
    lotteon: { items: new Map(), qnas: [], sellerInquiries: [], products: [], calls: { orders: 0, progress: 0, inform: [], qna: [], sellerInquiry: [], productList: [], statusChange: [] } },
  };
}

// ---------- ESM ----------
// site: 'G' | 'A', status: 1 결제완료 / 2 배송준비중 / 3 배송중
function esmAddOrder(state, { orderNo, site = 'G', status = 1, name = '최지마', product = '무선 충전기', option = '화이트', qty = 1, price = 21000, goodsNo = 'B123456789' }) {
  state.esm.orders.set(String(orderNo), {
    site,
    status,
    data: {
      OrderNo: Number(orderNo),
      PayNo: Number(orderNo) - 1000,
      GroupNo: 0,
      GoodsNo: goodsNo,
      GoodsName: product,
      ItemOptionSelectList: [{ OptionName: '색상', OptionValue: option }],
      SalePrice: price,
      ContrAmount: qty,
      OrderAmount: price * qty,
      BuyerName: name,
      BuyerMobileTel: '010-5555-6666',
      ReceiverName: name,
      HpNo: '010-5555-6666',
      TelNo: '',
      ZipCode: '04783',
      DelFullAddress: '서울특별시 성동구 왕십리로 83-21 아크로서울포레스트 D동 101호',
      DelMemo: '경비실에 맡겨주세요',
      OrderDate: '2026-11-22 09:10:00',
      PaymentDate: '2026-11-22 09:11:00',
      TransDueDate: '2026-11-25',
      ShippingFee: 0,
    },
  });
}

function verifyEsmToken(req) {
  const m = String(req.headers.authorization || '').match(/^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/);
  if (!m) return { error: 'missing bearer token' };
  const header = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(m[2], 'base64url').toString('utf8'));
  const expected = crypto.createHmac('sha256', ESM.secretKey).update(`${m[1]}.${m[2]}`).digest('base64url');
  if (expected !== m[3]) return { error: 'invalid signature' };
  if (header.alg !== 'HS256' || header.kid !== ESM.masterId) return { error: 'invalid kid' };
  if (payload.aud !== 'sa.esmplus.com' || payload.sub !== 'sell' || !payload.iss) return { error: 'invalid claims' };
  const sm = String(payload.ssi || '').match(/^([AG]):(\w+)$/);
  if (!sm) return { error: 'invalid ssi' };
  const want = sm[1] === 'G' ? ESM.gmarketId : ESM.auctionId;
  if (sm[2] !== want) return { error: 'unknown seller' };
  return { site: sm[1], sellerId: sm[2] };
}

async function handleEsm(state, req, res, url) {
  const send = (status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(typeof obj === 'string' ? obj : JSON.stringify(obj));
  };
  const auth = verifyEsmToken(req);
  if (auth.error) return send(401, { ResultCode: 401, Message: auth.error });
  const raw = await readBody(req);
  const body = raw ? JSON.parse(raw) : {};
  let m;
  if (url.pathname === '/shipping/v1/Order/RequestOrders' && req.method === 'POST') {
    const key = `${auth.site}:${auth.sellerId}`;
    const last = state.esm.lastCall.get(key) || 0;
    if (Date.now() - last < state.esm.minIntervalMs) {
      state.esm.rateLimited++;
      return send(200, { ResultCode: 3000, Message: '주문 조회는 5초당 1회 호출 가능합니다.' });
    }
    state.esm.lastCall.set(key, Date.now());
    state.esm.calls.list.push({ site: auth.site, ...body });
    if ((auth.site === 'G' ? 2 : 1) !== body.siteType) return send(200, { ResultCode: 3000, Message: 'siteType 불일치' });
    if (!/^\d{4}-\d{2}-\d{2}/.test(body.requestDateFrom || '') || !/^\d{4}-\d{2}-\d{2}/.test(body.requestDateTo || '')) return send(200, { ResultCode: 3000, Message: '조회 기간 형식 오류' });
    const list = [...state.esm.orders.values()].filter((o) => o.site === auth.site && o.status === body.orderStatus).map((o) => o.data);
    // OrderNo 는 숫자로 내보냄 (실제 API 처럼)
    return send(200, { ResultCode: 0, Message: '성공', Data: { RequestOrders: list, TotalCount: list.length, PageIndex: body.pageIndex || 1, PageSize: body.pageSize || 100 } });
  }
  if ((m = url.pathname.match(/^\/shipping\/v1\/Order\/OrderCheck\/(\d+)$/)) && req.method === 'POST') {
    state.esm.calls.check.push(m[1]);
    const o = state.esm.orders.get(m[1]);
    if (!o || o.site !== auth.site) return send(200, { ResultCode: 3000, Message: '주문을 찾을 수 없습니다' });
    if (o.status !== 1) return send(200, { ResultCode: 3000, Message: '주문확인 대상이 아닙니다' });
    o.status = 2;
    return send(200, { ResultCode: 0, Message: '성공', Data: { OrderNo: Number(m[1]) } });
  }
  // ---- 상품 ----
  // goods: { goodsNo, name, created, code, sites: { gmkt: { no, sellerId, status('11'|'21'), price, stock } | null, iac: … } }
  const siteKey = auth.site === 'G' ? 'gmkt' : 'iac';
  if (url.pathname === '/item/v1/goods/search' && req.method === 'POST') {
    state.esm.calls.goodsSearch.push({ site: auth.site, ...body });
    const q = body.query || {};
    if (!(body.pageIndex >= 1) || !(body.pageSize >= 1 && body.pageSize <= 500)) return send(200, { resultCode: 1000, message: 'pageIndex/pageSize 오류' });
    if (!Array.isArray(q.siteId) || q.siteId[0] !== (auth.site === 'G' ? 2 : 1)) return send(200, { resultCode: 1000, message: 'siteId 오류' });
    const all = state.esm.goods.filter((g) => g.sites[siteKey] && (!q.siteSellerId || q.siteSellerId.includes(g.sites[siteKey].sellerId)));
    // 한 페이지 2개 (pageSize 무시하고 페이지 넘김 확인)
    const page = all.slice((body.pageIndex - 1) * 2, body.pageIndex * 2);
    return send(200, {
      totalItems: all.length,
      pageIndex: body.pageIndex,
      pageSize: 2,
      items: page.map((g, i) => ({
        no: i + 1,
        goodsNo: String(g.goodsNo),
        siteGoodsNo: { gmkt: g.sites.gmkt?.no || null, iac: g.sites.iac?.no || null },
        siteSellerId: { gmkt: g.sites.gmkt?.sellerId || null, iac: g.sites.iac?.sellerId || null },
        sellStatus: { gmkt: g.sites.gmkt?.status || null, iac: g.sites.iac?.status || null },
        price: { gmkt: g.sites.gmkt?.price || 0, iac: g.sites.iac?.price || 0 },
        managedCode: g.code || '',
        goodsName: g.name,
        createdDate: g.created,
      })),
    });
  }
  let gm;
  if ((gm = url.pathname.match(/^\/item\/v1\/goods\/(\d+)\/sell-status$/))) {
    const g = state.esm.goods.find((x) => String(x.goodsNo) === gm[1]);
    if (!g) return send(200, { resultCode: 1000, message: '해당 판매자의 상품이 아닙니다.' });
    const val = (f) => ({ gmkt: g.sites.gmkt ? f(g.sites.gmkt) : 0, iac: g.sites.iac ? f(g.sites.iac) : 0 });
    if (req.method === 'GET') {
      return send(200, { IsSell: { gmkt: g.sites.gmkt?.status === '11', iac: g.sites.iac?.status === '11' }, itemBasicInfo: { Price: val((s) => s.price), Stock: val((s) => s.stock), SellingPeriod: val(() => 20271231) } });
    }
    if (req.method === 'PUT') {
      state.esm.calls.sellStatus.push({ goodsNo: gm[1], site: auth.site, ...body });
      const isSell = body.isSell || {};
      if (typeof isSell.gmkt !== 'boolean' || typeof isSell.iac !== 'boolean') return send(200, { resultCode: 1000, message: 'isSell 은 필수입니다' });
      // 판매중으로 두는 사이트가 있으면 가격·재고·기간 필수 (0원 불가)
      for (const k of ['gmkt', 'iac']) {
        if (isSell[k] && g.sites[k]) {
          const info = body.itemBasicInfo || {};
          if (!(info.price?.[k] > 0) || !(info.stock?.[k] > 0) || info.sellingPeriod?.[k] === undefined) return send(200, { resultCode: 1000, message: `[InvalidApiRequestEx][${k.toUpperCase()}]0원 금액은 입력하실 수 없습니다.` });
        }
      }
      for (const k of ['gmkt', 'iac']) if (g.sites[k]) g.sites[k].status = isSell[k] ? '11' : '21';
      return send(200, { goodsNo: g.goodsNo, resultCode: 0, message: null });
    }
  }
  if ((gm = url.pathname.match(/^\/item\/v1\/goods\/(\d+)$/)) && req.method === 'DELETE') {
    state.esm.calls.goodsDelete.push(gm[1]);
    const i = state.esm.goods.findIndex((x) => String(x.goodsNo) === gm[1]);
    if (i < 0) return send(200, { resultCode: 1000, message: '상품이 없습니다.' });
    const g = state.esm.goods[i];
    if (['gmkt', 'iac'].some((k) => g.sites[k] && g.sites[k].status === '11')) return send(200, { resultCode: 1000, message: '상품삭제는 요청된 모든 상품이 [판매중지] 상태일 경우에만 가능합니다.' });
    state.esm.goods.splice(i, 1);
    return send(200, { goodsNo: g.goodsNo, resultCode: 0, message: null });
  }
  if (url.pathname === '/shipping/v1/Delivery/ShippingInfo' && req.method === 'POST') {
    state.esm.calls.ship.push(raw);
    if (!/"OrderNo":\d+/.test(raw)) return send(200, { ResultCode: 3000, Message: 'OrderNo 자릿수 오류' });
    const o = state.esm.orders.get(String(body.OrderNo));
    if (!o || o.site !== auth.site) return send(200, { ResultCode: 3000, Message: '주문을 찾을 수 없습니다' });
    if (o.status !== 2) return send(200, { ResultCode: 3000, Message: '발송처리 가능한 상태가 아닙니다 (주문확인 필요)' });
    if (!ESM_COURIERS.has(body.DeliveryCompanyCode)) return send(200, { ResultCode: 3000, Message: '택배사 코드 오류' });
    if (!/^\d{9,14}$/.test(body.InvoiceNo || '')) return send(200, { ResultCode: 3000, Message: '송장번호 규칙 오류' });
    o.status = 3;
    o.data.InvoiceNo = body.InvoiceNo;
    o.data.DeliveryCompanyCode = body.DeliveryCompanyCode;
    return send(200, { ResultCode: 0, Message: '성공', Data: { OrderNo: body.OrderNo } });
  }
  // 판매자 문의(게시판): 옥션 qnaType 1·2, G마켓 3 / 기간 7일 이내 / G마켓은 배열 그대로, 옥션은 Data 로 감싸서 (두 모양 모두 처리하는지 확인)
  if (url.pathname === '/item/v1/communications/customer/bulletin-board' && req.method === 'POST') {
    state.esm.calls.qna.push({ site: auth.site, ...body });
    const okType = auth.site === 'G' ? body.qnaType === 3 : [1, 2].includes(body.qnaType);
    if (!okType) return send(200, { ResultCode: 3000, Message: 'qnaType 이 올바르지 않습니다.' });
    if (body.status !== 1 || body.type !== 1) return send(200, { ResultCode: 3000, Message: 'status/type 오류' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(body.startDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(body.endDate || '')) return send(200, { ResultCode: 3000, Message: '조회 기간 형식 오류' });
    // 종료일은 마지막 날 + 1일 (당일 조회 = 시작일 + 1일), 7일 넘으면 오류
    if (Date.parse(body.endDate) - Date.parse(body.startDate) > 7 * 86400000) return send(400, { resultCode: 1000, message: '7일 기간이상 조회 요청이 불가능합니다.' });
    const found = state.esm.qnas.filter((q) => q.site === auth.site && q.qnaType === body.qnaType && q.day >= body.startDate && q.day < body.endDate);
    // 조회할 때마다 새 토큰 (답변은 가장 최근 토큰만 통과)
    for (const q of found) q.data.token = `tk-${q.data.messageNo ?? q.data.MessageNo}-${++state.esm.tokenSeq}`;
    // 실제 ESM 처럼: 조회 대상이 없으면 HTTP 400 + resultCode 1000
    if (!found.length) return send(400, { resultCode: 1000, message: '조회된 기간에 조회 대상이 없습니다' });
    const list = found.map((q) => q.data);
    return auth.site === 'G' ? send(200, list) : send(200, { ResultCode: 0, Message: '성공', Data: list });
  }
  // 판매자 문의 답변: messageNo + 최신 token + answerStatus(2 처리완료) + title + comments (실제 API 처럼 이름 대소문자 무시)
  if (url.pathname === '/item/v1/communications/customer/bulletin-board/qna' && req.method === 'POST') {
    const b = Object.fromEntries(Object.entries(body).map(([k, v]) => [k.toLowerCase(), v]));
    state.esm.calls.answers.push({ site: auth.site, ...body });
    const q = state.esm.qnas.find((x) => x.site === auth.site && String(x.data.messageNo ?? x.data.MessageNo) === String(b.messageno));
    if (!q || !b.token || b.token !== q.data.token) return send(200, { resultCode: 1000, message: `${auth.sellerId}는 token정보와 관련이 없습니다.` });
    if (b.answerstatus !== 2 || !b.title || !b.comments) return send(200, { resultCode: 1000, message: '필수 값 누락' });
    q.data.informStatus = '처리완료';
    q.data.answer = b.comments;
    return send(200, { messageNo: Number(b.messageno) });
  }
  return send(404, { ResultCode: 404, Message: `no route ${url.pathname}` });
}

// ---------- 롯데ON ----------
// 실제 API 처럼: 출고/회수지시 목록(209)에는 odSeq 가 없고 진행단계는 11 고정, 현재 단계·odSeq 는 배송상태 조회(140)로
function lotteonAddItem(state, { odNo, odSeq = 1, step = '11', name = '정롯데', product = '캠핑 랜턴', option = '블랙', qty = 1, price = 33000, linked = false, instructAt = new Date() }) {
  state.lotteon.items.set(`${odNo}-${odSeq}`, {
    step,
    odSeq: String(odSeq),
    linked, // 다른 프로그램이 연동완료 처리한 주문 (ifCplYN=Y 로만 조회됨)
    instructAt, // 출고지시 생성 시각
    returnInstructed: false,
    data: {
      odNo: String(odNo),
      procSeq: '1',
      spdNo: `LO${100000 + Number(odSeq)}`,
      sitmNo: `LO${100000 + Number(odSeq)}_1`,
      spdNm: product,
      sitmNm: option,
      odQty: qty,
      slPrc: price,
      actualAmt: price * qty,
      dvCst: 0,
      odrNm: name,
      mphnNo: '010-7777-8888',
      dvpCustNm: name,
      dvpMphnNo: '010-7777-8888',
      dvpZipNo: '07335',
      dvpStnmZipAddr: '서울특별시 영등포구 여의대로 108',
      dvpStnmDtlAddr: '파크원 타워1 20층',
      dvMsg: '문 앞에 놓아주세요',
      odAccpDttm: kstStamp(instructAt),
      odCmptDttm: kstStamp(instructAt),
      odTypCd: '10',
      odPrgsStepCd: '11',
    },
  });
}

function stampToDate(s) {
  return new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(8, 10)}:${s.slice(10, 12)}:${s.slice(12, 14)}+09:00`);
}

async function handleLotteon(state, req, res, url) {
  const send = (status, obj) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(obj));
  };
  // 앞단 보안(Imperva/Incapsula) 흉내: 'cookie' = 쿠키 없으면 같은 주소로 307 + 쿠키,
  //   'challenge' = 쿠키를 들고 와도 보안 확인 페이지(403)
  if (state.lotteon.incap) {
    const cookie = String(req.headers.cookie || '');
    (state.lotteon.incapHits ||= []).push(cookie ? 'with-cookie' : 'no-cookie');
    if (!/(^|; )incap_ses_1=ok(;|$)/.test(cookie) || !/visid_incap_1=v1/.test(cookie)) {
      res.writeHead(307, {
        Location: req.url,
        'Set-Cookie': ['visid_incap_1=v1; expires=Sat, 11 Dec 2027 07:26:40 GMT; HttpOnly; path=/; Domain=.lotteon.com', 'incap_ses_1=ok; path=/; Domain=.lotteon.com'],
        'X-Iinfo': '31-11294527-0 0NNN',
        'Content-Type': 'text/html',
      });
      return res.end('<html><body>redirect</body></html>');
    }
    if (state.lotteon.incap === 'challenge') {
      res.writeHead(403, { 'Content-Type': 'text/html', 'X-Iinfo': '31-11294527-0 0NNN' });
      return res.end('<html><head><script src="/_Incapsula_Resource?SWJIYLWA=abc"></script></head><body>Request unsuccessful. Incapsula incident ID: 123</body></html>');
    }
  }
  // 방화벽 흉내: 'node' = Node 기본 요청만 차단, 'all' = IP 미등록처럼 전부 차단 (빈 응답 403)
  const ua = req.headers['user-agent'] || '';
  const blocked = state.lotteon.block === 'all' || (state.lotteon.block === 'node' && (ua === 'node' || req.headers['sec-fetch-mode']));
  (state.lotteon.uas ||= []).push(ua);
  if (blocked) {
    res.writeHead(403, { Server: 'nginx' });
    return res.end();
  }
  if (req.headers.authorization !== `Bearer ${LOTTEON.apiKey}`) return send(401, { returnCode: '401', message: '등록되지 않은 OpenAPI Key 입니다.' });
  const raw = await readBody(req);
  const body = raw ? JSON.parse(raw) : {};
  const stamp = (v) => /^\d{14}$/.test(String(v || ''));
  const trOk = body.trGrpCd === 'SR' && body.trNo === LOTTEON.trNo;
  const trFail = () => send(200, { returnCode: '9001', message: '입력하신 API 인증키에서 확인된 거래처번호와 입력하신 거래처번호가 일치하지 않습니다.' });
  // 기간 조건 검사: 형식 + 1일 초과 불가
  const range = () => {
    if (!stamp(body.srchStrtDt) || !stamp(body.srchEndDt)) return { error: send(200, { returnCode: '9000', message: '검색일시 형식 오류' }) };
    const from = stampToDate(body.srchStrtDt);
    const to = stampToDate(body.srchEndDt);
    if (to - from > 86400000) return { error: send(200, { returnCode: '2003', message: '조회기간은 1일을 초과할 수 없습니다.' }) };
    return { from, to };
  };

  // 주문정보 조회는 일반 판매자 키로는 접근 거부
  if (url.pathname === '/v1/openapi/order/v1/getOrderList') {
    res.writeHead(403);
    return res.end();
  }
  if (url.pathname === '/v1/openapi/delivery/v1/SellerDeliveryOrdersSearch' && req.method === 'POST') {
    state.lotteon.calls.orders++;
    (state.lotteon.calls.orderBodies ||= []).push(body);
    if (!trOk) return trFail();
    const r = range();
    if (r.error) return r.error;
    const linkedOnly = body.ifCplYN === 'Y';
    const list = [];
    const sec = (d) => Math.floor(d.getTime() / 1000) * 1000; // 실제처럼 초 단위로 비교
    for (const it of state.lotteon.items.values()) {
      if (sec(it.instructAt) < r.from.getTime() || sec(it.instructAt) > r.to.getTime()) continue;
      if (linkedOnly !== !!it.linked) continue;
      list.push({ ...it.data });
      if (it.returnInstructed) list.push({ ...it.data, odTypCd: '40', odPrgsStepCd: '23', procSeq: '2' });
    }
    return send(200, { returnCode: '0000', message: '정상', data: { deliveryOrderList: list } });
  }
  if (url.pathname === '/v1/openapi/delivery/v1/SellerDeliveryProgressStateSearch' && req.method === 'POST') {
    state.lotteon.calls.progress++;
    (state.lotteon.calls.progressBodies ||= []).push(body);
    if (!trOk) return trFail();
    let items = [...state.lotteon.items.values()];
    if (body.odNo) items = items.filter((i) => i.data.odNo === String(body.odNo));
    else {
      const r = range();
      if (r.error) return r.error;
      const sec = (d) => Math.floor(d.getTime() / 1000) * 1000;
      items = items.filter((i) => sec(i.instructAt) >= r.from.getTime() && sec(i.instructAt) <= r.to.getTime());
    }
    return send(200, {
      returnCode: '0000',
      message: '정상',
      data: items.map((i) => ({
        odNo: i.data.odNo,
        odSeq: i.odSeq,
        procSeq: '1',
        spdNo: i.data.spdNo,
        sitmNo: i.data.sitmNo,
        odPrgsStepCd: i.step,
        dvTrcStatDttm: kstStamp(),
        dvCoCd: i.data.dvCoCd || '',
        invcNo: i.data.invcNo || '',
      })),
    });
  }
  if (url.pathname === '/v1/openapi/delivery/v1/SellerDeliveryProgressStateInform' && req.method === 'POST') {
    state.lotteon.calls.inform.push(body);
    const list = body.deliveryProgressStateList;
    if (!Array.isArray(list) || !list.length) return send(200, { returnCode: '9000', message: 'deliveryProgressStateList 필수' });
    const results = list.map((x) => {
      const it = state.lotteon.items.get(`${x.odNo}-${x.odSeq}`);
      const fail = (msg) => ({ odNo: x.odNo, odSeq: x.odSeq, spdNo: x.spdNo, resultCode: '9999', resultMessage: msg });
      if (!it) return fail('주문 없음');
      if (x.dvRtrvDvsCd !== 'DV' || !stamp(x.dvTrcStatDttm) || !x.procSeq) return fail('필수값 누락');
      if (x.spdNo !== it.data.spdNo || x.sitmNo !== it.data.sitmNo || !Number(x.slQty)) return fail('상품정보(spdNo/sitmNo/slQty) 불일치');
      if (x.odPrgsStepCd === '12') {
        if (it.step !== '11') return fail('출고지시 상태가 아님');
        it.step = '12';
      } else if (x.odPrgsStepCd === '13') {
        if (!['11', '12'].includes(it.step)) return fail('발송 가능 상태가 아님');
        if (!x.invcNbr || !LOTTEON_COURIERS.has(x.dvCoCd) || !x.invcNo) return fail('택배사/송장 필수');
        it.step = '13';
        it.data.invcNo = x.invcNo;
        it.data.dvCoCd = x.dvCoCd;
      } else return fail('지원하지 않는 단계');
      return { odNo: x.odNo, odSeq: x.odSeq, spdNo: x.spdNo, resultCode: '0000', resultMessage: '성공' };
    });
    return send(200, { returnCode: '0000', message: '정상', data: results });
  }
  // 상품 Q&A (apiNo 99): 거래처번호 + 등록일시(yyyyMMddHHmmss) + 처리상태 + 페이지
  if (url.pathname === '/v1/openapi/product/v1/product/qna/list' && req.method === 'POST') {
    state.lotteon.calls.qna.push(body);
    if (!trOk) return trFail();
    if (!stamp(body.regStrDttm) || !stamp(body.regEndDttm)) return send(200, { returnCode: '9000', message: '등록일시 형식 오류' });
    if (!['ALL', 'NPROC', 'PROC', 'CC_TCTL'].includes(body.qnaStatCd) || !(body.rowsPerPage > 0 && body.rowsPerPage <= 100) || !(body.pageNo >= 1)) return send(200, { returnCode: '9000', message: '조회 조건 오류' });
    const from = stampToDate(body.regStrDttm);
    const to = stampToDate(body.regEndDttm);
    if (to - from > 7 * 86400000) return send(200, { returnCode: '2003', message: '조회기간은 7일을 초과할 수 없습니다.' });
    const all = state.lotteon.qnas.filter((q) => stampToDate(q.regDttm) >= from && stampToDate(q.regDttm) <= to && (body.qnaStatCd === 'ALL' || q.qnaStatCd === body.qnaStatCd));
    return send(200, { returnCode: '0000', message: '정상', data: all.slice((body.pageNo - 1) * body.rowsPerPage, body.pageNo * body.rowsPerPage) });
  }
  // 상품 목록: 등록일 기간(14자리) 필수, rowsPerPage 최대 100 (2개씩 끊어서 페이지 넘김 확인), 목록엔 등록일 없음
  if (url.pathname === '/v1/openapi/product/v1/product/list' && req.method === 'POST') {
    state.lotteon.calls.productList.push(body);
    if (!trOk) return trFail();
    if (!stamp(body.regStrtDttm) || !stamp(body.regEndDttm) || !(body.pageNo >= 1) || !(body.rowsPerPage >= 1 && body.rowsPerPage <= 100)) return send(200, { returnCode: '9000', message: 'INVALID_INPUT' });
    const from = stampToDate(body.regStrtDttm);
    const to = stampToDate(body.regEndDttm);
    if (to - from > 366 * 86400000) return send(200, { returnCode: '2003', message: '조회기간은 1년을 초과할 수 없습니다.' });
    const all = state.lotteon.products.filter((x) => stampToDate(x.regDttm) >= from && stampToDate(x.regDttm) <= to);
    if (!all.length) return send(200, { returnCode: '9999', message: '조회된 데이터가 없습니다.' });
    const page = all.slice((body.pageNo - 1) * 2, body.pageNo * 2).map(({ regDttm, ...x }) => x);
    return send(200, { returnCode: '0000', message: '정상', dataCount: all.length, data: page });
  }
  // 판매상태 변경: spdLst[{ trGrpCd, trNo, spdNo, slStatCd }]
  if (url.pathname === '/v1/openapi/product/v1/product/status/change' && req.method === 'POST') {
    state.lotteon.calls.statusChange.push(body);
    const lst = Array.isArray(body.spdLst) ? body.spdLst : [];
    if (!lst.length) return send(200, { returnCode: '9000', message: 'spdLst 필수' });
    // 한 번에 보낼 수 있는 개수를 넘으면 요청 전체 실패 (실제 최대 개수는 문서를 못 구해 모름)
    if (state.lotteon.statusMax && lst.length > state.lotteon.statusMax) return send(200, { returnCode: '9000', message: `최대 ${state.lotteon.statusMax}건까지 요청할 수 있습니다` });
    const data = lst.map((x) => {
      if (x.trGrpCd !== 'SR' || x.trNo !== LOTTEON.trNo) return { spdNo: x.spdNo, resultCode: '9001', resultMessage: '거래처번호 불일치' };
      if (!['SALE', 'SOUT', 'STP', 'END'].includes(x.slStatCd)) return { spdNo: x.spdNo, resultCode: '9000', resultMessage: '판매상태 코드 오류' };
      const pd = state.lotteon.products.find((y) => y.spdNo === x.spdNo);
      if (!pd) return { spdNo: x.spdNo, resultCode: '9000', resultMessage: '상품이 존재하지 않습니다' };
      if (pd.slStatCd === 'END') return { spdNo: x.spdNo, resultCode: '9000', resultMessage: '판매종료된 상품은 변경할 수 없습니다' };
      pd.slStatCd = x.slStatCd;
      return { spdNo: x.spdNo, resultCode: '0000', resultMessage: '정상' };
    });
    // 상품별 결과 없이 성공만 알려주는 경우
    if (state.lotteon.statusNoRows) return send(200, { returnCode: '0000', message: '정상' });
    return send(200, { returnCode: '0000', message: '정상', data });
  }
  // 판매자 문의 (apiNo 179): 거래처번호 불필요, 접수일(yyyymmdd) / 없으면 '조회된 데이터가 없습니다' 오류 / deny 면 403
  if (url.pathname === '/v1/openapi/customer/v1/getSellerInquiryList' && req.method === 'POST') {
    state.lotteon.calls.sellerInquiry.push(body);
    if (state.lotteon.denySellerInquiry) {
      res.writeHead(403);
      return res.end();
    }
    if (!/^\d{8}$/.test(body.scStrtDt || '') || !/^\d{8}$/.test(body.scEndDt || '')) return send(200, { returnCode: '9000', message: '조회기간 형식 오류' });
    const list = state.lotteon.sellerInquiries.filter((q) => q.accpDttm.slice(0, 8) >= body.scStrtDt && q.accpDttm.slice(0, 8) <= body.scEndDt);
    if (!list.length) return send(200, { returnCode: '9999', message: '조회된 데이터가 없습니다.' });
    return send(200, { returnCode: '0000', message: '정상', data: { rsltList: list.slice((body.pageNo - 1) * body.rowsPerPage, body.pageNo * body.rowsPerPage), totCnt: list.length } });
  }
  return send(404, { returnCode: '404', message: `no route ${url.pathname}` });
}

module.exports = { createEsmLotteonState, handleEsm, handleLotteon, esmAddOrder, lotteonAddItem, ESM, LOTTEON };
