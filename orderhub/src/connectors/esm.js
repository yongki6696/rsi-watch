'use strict';
// G마켓 / 옥션 - ESM Trading API (https://etapi.gmarket.com)
// 인증: JWT(HS256) 헤더 kid=ESM+ 마스터ID, 페이로드 ssi="G:판매자ID" 또는 "A:판매자ID", aud=sa.esmplus.com
// 주문조회(RequestOrders)는 판매자 ID별 5초당 1회 제한 → 호출 간격을 자동으로 맞춘다
const crypto = require('node:crypto');
const { request, parseJsonBig, stringifyBig, BIG, troubleOf, itemFailure } = require('./http');
const { pick, findArray, findCustomsCode, shape } = require('./fields');
const { kstDate, kstDateWindows, toIso, toInt, str, sleep } = require('../util');
const { courierCode } = require('../couriers');
const { isNoData, dateRanges, plainText } = require('./inquiry-util');

const QNA_PATH = '/item/v1/communications/customer/bulletin-board';
const QNA_ANSWER_PATH = '/item/v1/communications/customer/bulletin-board/qna';

const SITES = {
  auction: { code: 'A', siteType: 1, label: '옥션', short: 'A', color: '#f05a28', idLabel: '옥션 판매자 ID' },
  gmarket: { code: 'G', siteType: 2, label: 'G마켓', short: 'G', color: '#0f9d58', idLabel: 'G마켓 판매자 ID' },
};

// orderStatus: 1 결제완료(주문확인 전), 2 배송준비중(주문확인 완료), 3 배송중, 4 배송완료, 5 구매결정완료
const STATUS = {
  1: { state: 'NEW', label: '결제완료' },
  2: { state: 'CONFIRMED', label: '배송준비중' },
  3: { state: 'SHIPPED', label: '배송중' },
  4: { state: 'DELIVERED', label: '배송완료' },
  5: { state: 'DELIVERED', label: '구매결정완료' },
};

const lastOrderCall = new Map(); // "G:sellerId" -> ms

// 상품 판매상태: 11 판매중 · 21 판매중지 · 22 직권중지 · 31 SKU 품절 · 01 등록대기
const SELL_STATUS = { 11: ['SALE', '판매중'], 21: ['SUSPENSION', '판매중지'], 22: ['PROHIBITION', '직권중지'], 31: ['OUTOFSTOCK', '품절'], '01': ['WAIT', '등록대기'] };

function b64url(text) {
  return Buffer.from(text).toString('base64url');
}

function issuer(config) {
  try {
    if (config.publicUrl) return new URL(config.publicUrl).host;
  } catch {}
  return 'orderhub';
}

function makeToken({ masterId, secretKey, sellerId, siteCode, iss, now = Date.now() }) {
  const header = { alg: 'HS256', typ: 'JWT', kid: masterId };
  const payload = { iss, sub: 'sell', aud: 'sa.esmplus.com', ssi: `${siteCode}:${sellerId}`, iat: Math.floor(now / 1000) };
  const data = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
  const sig = crypto.createHmac('sha256', secretKey).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function friendlyError(status, json, text, site) {
  const msg = json?.Message || json?.message || text || '';
  if (status === 401 || status === 403) {
    return `${site.label} 인증 실패: 마스터 ID·판매자 ID·Secret Key와 ESM API 신청 시 등록한 서버 IP를 확인해주세요. (HTTP ${status} ${msg})`.trim();
  }
  if (/5초/.test(msg)) return `${site.label} 주문조회 호출 제한(5초당 1회)에 걸렸습니다. 다음 수집 때 자동으로 다시 시도합니다.`;
  const rc = json?.ResultCode ?? json?.resultCode;
  return `${site.label} API 오류${status ? ` (HTTP ${status})` : ''}${rc !== undefined && rc !== null ? ` [${rc}]` : ''}: ${msg}`;
}

function makeConnector(type) {
  const site = SITES[type];

  function creds(ctx) {
    const { masterId, sellerId, secretKey } = ctx.creds || {};
    if (!masterId || !sellerId || !secretKey) throw new Error(`ESM+ 마스터 ID, ${site.idLabel}, Secret Key를 모두 입력해주세요`);
    return { masterId: String(masterId).trim(), sellerId: String(sellerId).trim(), secretKey: String(secretKey).trim() };
  }

  async function api(ctx, method, path, body) {
    const c = creds(ctx);
    const token = makeToken({ ...c, siteCode: site.code, iss: issuer(ctx.config) });
    const res = await request(ctx.config.esmApiBase + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body !== undefined ? stringifyBig(body) : method === 'POST' ? '{}' : undefined,
    });
    const text = res.buffer.toString('utf8');
    let json = null;
    try {
      json = text ? parseJsonBig(text) : null;
    } catch {}
    if (!res.ok) throw Object.assign(new Error(friendlyError(res.status, json, text.slice(0, 200), site)), { status: res.status, body: json });
    const rc = json?.ResultCode ?? json?.resultCode;
    if (rc !== undefined && rc !== null && !['0', '0000', '200', 'SUCCESS'].includes(String(rc).toUpperCase())) {
      throw Object.assign(new Error(friendlyError(0, json, '', site)), { resultCode: rc, body: json });
    }
    return json;
  }

  // 주문조회 (5초당 1회 제한 준수). range: 최근 N일(숫자) 또는 { from, to } (yyyy-MM-dd)
  async function requestOrders(ctx, orderStatus, range) {
    const c = creds(ctx);
    const key = `${site.code}:${c.sellerId}`;
    const gap = ctx.config.esmOrderIntervalMs ?? 5200;
    const wait = (lastOrderCall.get(key) || 0) + gap - Date.now();
    if (wait > 0) await sleep(wait);
    const now = Date.now();
    const plusDay = (d) => kstDate(new Date(Date.parse(`${d}T12:00:00+09:00`) + 86400000));
    // 오늘 주문까지 포함되도록 종료일은 하루 뒤로
    const dateFrom = typeof range === 'object' ? range.from : kstDate(new Date(now - range * 86400000));
    const dateTo = typeof range === 'object' ? plusDay(range.to) : kstDate(new Date(now + 86400000));
    const all = [];
    let lastJson = null;
    for (let page = 1; page <= 5; page++) {
      if (page > 1) await sleep(gap);
      let json;
      for (let attempt = 0; ; attempt++) {
        lastOrderCall.set(key, Date.now());
        try {
          json = await api(ctx, 'POST', '/shipping/v1/Order/RequestOrders', {
            siteType: site.siteType,
            orderStatus,
            requestDateType: 2, // 결제완료일 기준
            requestDateFrom: dateFrom,
            requestDateTo: dateTo,
            pageIndex: page,
            pageSize: 100,
          });
          break;
        } catch (e) {
          // 다른 프로그램(샵모아 등)이 같은 판매자 ID로 방금 조회했으면 잠깐 기다렸다 다시 시도
          if (attempt < 2 && /5초당 1회/.test(e.message)) {
            await sleep(gap + 300);
            continue;
          }
          throw e;
        }
      }
      lastJson = json;
      const data = json?.Data ?? json?.data ?? json;
      const list = findArray(data, ['RequestOrders', 'requestOrders', 'Orders']);
      all.push(...list);
      const total = Number(pick(data || {}, ['TotalCount', 'totalCount'])) || 0;
      if (!total || all.length >= total || list.length === 0) break;
    }
    return { list: all, json: lastJson };
  }

  function optionText(o) {
    for (const [k, v] of Object.entries(o)) {
      if (/option/i.test(k) && Array.isArray(v) && v.length) {
        return v
          .map((x) => (typeof x === 'object' ? [pick(x, ['OptionName', 'Name', 'ItemOptionName']), pick(x, ['OptionValue', 'Value', 'ItemOptionValue', 'Text'])].filter(Boolean).join(': ') : String(x)))
          .filter(Boolean)
          .join(' / ');
      }
    }
    return str(pick(o, ['ItemOptionSelect', 'SelectedOption', 'OptionName', 'ItemOption', 'OptionValue', 'Option'], [/option/i]));
  }

  function normalize(o, orderStatus) {
    const st = STATUS[orderStatus] || STATUS[1];
    const orderNo = str(pick(o, ['OrderNo', 'orderNo']));
    const qty = toInt(pick(o, ['ContrAmount', 'OrderQty', 'OrderQuantity', 'Quantity', 'Qty', 'ItemQty', 'BuyCount'], [/qty|quantity/i]), 1) || 1;
    const unit = toInt(pick(o, ['SalePrice', 'UnitPrice', 'ItemPrice', 'Price']));
    const amount = toInt(pick(o, ['OrderAmount', 'TotalAmount', 'PayAmount', 'SettlementPrice', 'OrderPrice', 'BuyerPayAmount'], [/(order|pay|total|settle).*(amount|price)/i]));
    let address1 = str(pick(o, ['DelFullAddress', 'FullAddress', 'ReceiverAddress', 'DelAddress', 'Address', 'ReceiverAddr', 'AddressRoadName'], [/addr/i]));
    let address2 = str(pick(o, ['DelAddressDetail', 'AddressDetail', 'DetailAddress', 'ReceiverAddressDetail', 'Address2', 'DelAddress2'], [/(detail|dtl)/i]));
    if (address2 && address1.includes(address2)) address2 = '';
    const memo = str(pick(o, ['DelMemo', 'DeliveryMemo', 'ShippingMemo', 'DelMessage', 'DeliveryMessage', 'ReceiverMemo'], [/memo|deliverymsg|delmsg/i]));
    const trackingNo = str(pick(o, ['InvoiceNo', 'InvoiceNumber']));
    return {
      groupKey: orderNo,
      orderNo,
      orderedAt: toIso(pick(o, ['OrderDate', 'OrderDt', 'OrderDateTime'])),
      paidAt: toIso(pick(o, ['PaymentDate', 'PayDate', 'PaidDate', 'PaymentDt', 'SettleDate'], [/pay.*(date|dt)/i])) || toIso(pick(o, ['OrderDate'])),
      shipDue: toIso(pick(o, ['TransDueDate', 'ShippingDueDate', 'DeliveryDueDate'])),
      ordererName: str(pick(o, ['BuyerName', 'OrdererName'], [/buyer.*name/i])),
      ordererPhone: str(pick(o, ['BuyerMobileTel', 'BuyerHpNo', 'BuyerCp', 'BuyerTel', 'BuyerPhone'], [/buyer.*(mobile|hp|cp|tel|phone)/i])),
      receiverName: str(pick(o, ['ReceiverName', 'RecvName', 'RcvName', 'ReceiveName', 'DelName'], [/(receiver|recv|rcv).*name/i])),
      receiverPhone: str(pick(o, ['ReceiverMobileTel', 'ReceiverHpNo', 'HpNo', 'ReceiverCp', 'ReceiverPhone', 'DelHpNo'], [/(receiver|recv|rcv|del).*(mobile|hp|cp)/i])),
      receiverPhone2: str(pick(o, ['ReceiverTel', 'ReceiverTelNo', 'TelNo', 'DelTelNo'], [/(receiver|recv|rcv|del).*tel/i])),
      zipcode: str(pick(o, ['ZipCode', 'DelZipCode', 'ReceiverZipCode', 'PostNo', 'Zipcode'], [/zip|postno|postcode/i])),
      address1,
      address2,
      deliveryMemo: memo,
      customsCode: findCustomsCode(o),
      shippingFee: toInt(pick(o, ['ShippingFee', 'DeliveryFee', 'ShippingCost']), 0),
      marketTrackingNo: trackingNo,
      marketCourierCode: str(pick(o, ['DeliveryCompanyCode', 'DeliveryCompCode'])),
      items: [
        {
          itemKey: orderNo,
          orderNo,
          productName: str(pick(o, ['GoodsName', 'ItemName', 'ProductName'], [/goodsname|itemname/i])),
          optionName: optionText(o),
          quantity: qty,
          unitPrice: unit ?? (amount && qty ? Math.round(amount / qty) : null),
          amount: amount ?? (unit ? unit * qty : null),
          productCode: str(pick(o, ['SellerManagementCode', 'SellerItemCode', 'OutGoodsNo', 'SellerCode', 'SellerGoodsCode'], [/seller.*(code|cd)/i])),
          productId: str(pick(o, ['SiteGoodsNo', 'GoodsNo', 'ItemNo'])),
          marketState: st.state,
          marketStatus: st.label,
          claim: null,
          extra: { orderNo, site: site.code },
          raw: o,
        },
      ],
    };
  }

  // 지난 주문 불러오기: 결제완료~구매결정 전 단계를 7일씩 나눠 조회 (5초당 1회 제한 때문에 몇 분 걸릴 수 있음)
  async function backfill(ctx) {
    const state = { ...(ctx.state || {}) };
    const groups = new Map();
    const warnings = [];
    let okStatuses = 0;
    for (const s of [1, 2, 3, 4, 5]) {
      try {
        for (const w of kstDateWindows(ctx.backfillDays, 7)) {
          const { list } = await requestOrders(ctx, s, w);
          for (const o of list) {
            const g = normalize(o, s);
            // 같은 주문이 여러 단계에 보이면 더 진행된 단계(나중에 조회한 것)로
            if (g.groupKey) groups.set(g.groupKey, g);
          }
        }
        okStatuses++;
      } catch (e) {
        if (e.status === 401 || e.status === 403 || e.network) throw e;
        warnings.push(`${STATUS[s].label} 조회 실패: ${e.message}`);
      }
    }
    if (!okStatuses) throw new Error(warnings.join(' / '));
    return { groups: [...groups.values()], state, warnings };
  }

  // ---------- 상품 (안 팔린 상품 정리) ----------
  // 목록: POST /item/v1/goods/search (분당 20회 제한 → 3.2초 간격, 한 번에 500개). 상품 단위는 마스터번호(goodsNo)
  // 판매중지: PUT /item/v1/goods/{마스터번호}/sell-status (이 사이트만 isSell=false, 다른 사이트는 그대로)
  // 삭제: DELETE /item/v1/goods/{마스터번호} - G마켓·옥션 동시 등록 상품은 둘 다 지워지고, 둘 다 판매중지 상태여야 함
  const siteKey = site.code === 'G' ? 'gmkt' : 'iac';
  const otherSite = site.code === 'G' ? SITES.auction : SITES.gmarket;
  const otherKey = site.code === 'G' ? 'iac' : 'gmkt';

  async function searchGoods(ctx, body) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await api(ctx, 'POST', '/item/v1/goods/search', body);
      } catch (e) {
        // 분당 20회를 넘으면 1분 쉬었다가 다시
        if (attempt < 2 && /1분에\s*\d+회|분당/.test(e.message)) {
          await sleep(ctx.config.esmProductGapMs === 0 ? 0 : 61000);
          continue;
        }
        throw e;
      }
    }
  }

  async function fetchProducts(ctx, { onProgress } = {}) {
    const c = creds(ctx);
    const out = [];
    const seen = new Set();
    let got = 0;
    for (let page = 1; page <= 1000; page++) {
      if (page > 1) await sleep(ctx.config.esmProductGapMs ?? 3200);
      const r = await searchGoods(ctx, { query: { siteId: [site.siteType], siteSellerId: [c.sellerId] }, pageIndex: page, pageSize: 500, sortField: 0, sortOrder: 0 });
      const items = findArray(r, ['items', 'Items']);
      got += items.length;
      for (const it of items) {
        const goodsNo = str(it.goodsNo);
        const siteNo = str(it.siteGoodsNo?.[siteKey]);
        if (!goodsNo || !siteNo || seen.has(goodsNo)) continue;
        seen.add(goodsNo);
        const code = str(it.sellStatus?.[siteKey]);
        const [status, label] = SELL_STATUS[code] || [code, code || '-'];
        const otherNo = str(it.siteGoodsNo?.[otherKey]);
        out.push({
          key: goodsNo,
          name: str(it.goodsName),
          status,
          statusLabel: label,
          code: str(it.managedCode),
          regAt: toIso(it.createdDate),
          matchKeys: [goodsNo, siteNo],
          extra: {
            siteGoodsNo: siteNo,
            price: toInt(it.price?.[siteKey]),
            other: otherNo ? { siteGoodsNo: otherNo, sellerId: str(it.siteSellerId?.[otherKey]), status: str(it.sellStatus?.[otherKey]), label: otherSite.label } : null,
          },
        });
      }
      const total = toInt(r?.totalItems, 0);
      onProgress?.(out.length, total);
      if (!items.length || (total ? got >= total : items.length < 500)) break;
    }
    return out;
  }

  // 지금 판매상태·가격·재고 (판매중인 다른 사이트는 이 값을 그대로 다시 보내야 함)
  async function sellStatus(ctx, goodsNo) {
    const r = (await api(ctx, 'GET', `/item/v1/goods/${encodeURIComponent(goodsNo)}/sell-status`)) || {};
    const get = (o, k) => (o ? (o[k] ?? o[k.charAt(0).toUpperCase() + k.slice(1)]) : undefined);
    const isSell = get(r, 'isSell') || {};
    const info = get(r, 'itemBasicInfo') || {};
    const price = get(info, 'price') || {};
    const stock = get(info, 'stock') || {};
    const both = (o, fn) => ({ gmkt: fn(get(o, 'gmkt')), iac: fn(get(o, 'iac')) });
    return { isSell: both(isSell, (v) => v === true), price: both(price, (v) => toInt(v, 0)), stock: both(stock, (v) => toInt(v, 0)) };
  }

  // sites: 판매중지할 사이트 ('gmkt' / 'iac')
  async function stopSelling(ctx, goodsNo, sites) {
    const cur = await sellStatus(ctx, goodsNo);
    if (sites.every((s) => !cur.isSell[s])) return; // 이미 판매중지
    const isSell = { ...cur.isSell };
    for (const s of sites) isSell[s] = false;
    const body = { isSell };
    // 다른 사이트가 계속 판매중이면 가격·재고·판매기간(0 = 기존 유지)을 함께 보내야 함
    if (isSell.gmkt || isSell.iac) body.itemBasicInfo = { price: cur.price, stock: cur.stock, sellingPeriod: { gmkt: 0, iac: 0 } };
    await api(ctx, 'PUT', `/item/v1/goods/${encodeURIComponent(goodsNo)}/sell-status`, body);
  }

  async function productAction(ctx, products, action) {
    const ok = [];
    const failed = [];
    for (const p of products) {
      try {
        if (action === 'suspend') await stopSelling(ctx, p.key, [siteKey]);
        else {
          // 다른 사이트에도 등록된 상품은 오더허브가 다른 사이트 판매 기록까지 확인한 경우(both)에만
          if (p.extra?.other && !p.both) throw new Error(`${otherSite.label}에도 같이 등록된 상품이라 삭제하지 않았어요`);
          await stopSelling(ctx, p.key, p.both ? ['gmkt', 'iac'] : [siteKey]);
          await api(ctx, 'DELETE', `/item/v1/goods/${encodeURIComponent(p.key)}`);
        }
        ok.push(p.key);
      } catch (e) {
        if (troubleOf(e)) return { ok, failed, error: e }; // 마켓·연결·권한 문제는 상품 탓이 아님
        failed.push(itemFailure(p.key, e));
      }
    }
    return { ok, failed };
  }

  // 판매자 문의(게시판) 한 건 → 오더허브 문의 (실제 응답은 camelCase, 문서 표기 PascalCase 도 받음)
  function normalizeQna(q, qnaType) {
    const no = str(pick(q, ['messageNo', 'MessageNo']));
    if (!no) return null;
    const st = str(pick(q, ['informStatus', 'InformStatus']));
    const answer = plainText(pick(q, ['answerDetails', 'AnswerDetails', 'answerContents', 'AnswerContents', 'replyContents', 'ReplyContents', 'answer', 'Answer']));
    const answeredAt = pick(q, ['answerDate', 'AnswerDate']);
    const type = str(pick(q, ['contractType', 'ContractType', 'inquiryType', 'InquiryType']));
    const goodsNo = str(pick(q, ['siteGoodsNo', 'SiteGoodsNo', 'goodsNo', 'GoodsNo']));
    return {
      key: `b-${no}`,
      kind: /상품/.test(type) ? 'product' : 'customer',
      category: [type, qnaType === 2 ? '비밀글' : '', q.reAsking === true || q.ReAsking === true ? '재문의' : ''].filter(Boolean).join(' · '),
      title: plainText(pick(q, ['title', 'Title'])),
      content: plainText(pick(q, ['details', 'Details', 'contents', 'Contents'])),
      productName: plainText(pick(q, ['goodsName', 'GoodsName', 'siteGoodsName', 'itemName', 'ItemName'])),
      productId: goodsNo,
      // 주문 없는 문의는 옥션 "0", G마켓 "-" 로 옴
      orderNo: ['0', '-'].includes(str(pick(q, ['orderNo', 'OrderNo']))) ? '' : str(pick(q, ['orderNo', 'OrderNo', 'contrNo', 'ContrNo'])),
      writer: str(pick(q, ['inquirerName', 'InquirerName', 'buyerName', 'BuyerName'])),
      askedAt: toIso(pick(q, ['receiveDate', 'ReceiveDate', 'regDate', 'RegDate'])),
      // 미처리 / 처리중 / 처리완료 …
      answered: st ? /완료/.test(st) && !/미/.test(st) : !!(answer || answeredAt),
      answer,
      // 답변할 때 문의번호와 함께 보내야 하는 토큰
      extra: { messageNo: no, siteGoodsNo: goodsNo, qnaType, token: str(pick(q, ['token', 'Token'])) },
    };
  }

  // 문의 조회 결과 없음: ESM 은 resultCode 1000 '조회된 기간에 조회 대상이 없습니다' (HTTP 400) 로 돌려줌 → 오류 아님
  //   같은 1000 이라도 '7일 기간이상 조회 요청이 불가능합니다' 는 진짜 오류
  const qnaEmpty = (e) => {
    if (isNoData(e)) return true;
    const rc = String(e.body?.resultCode ?? e.body?.ResultCode ?? '');
    const msg = String(e.body?.message ?? e.body?.Message ?? '');
    return rc === '1000' && !/기간\s*이상|초과|불가/.test(msg);
  };

  // 판매자 문의 한 구간 조회 (호출 제한에 걸리면 잠깐 기다렸다 다시)
  async function qnaList(ctx, qnaType, from, to) {
    const plusDay = (d) => kstDate(new Date(Date.parse(`${d}T12:00:00+09:00`) + 86400000));
    for (let attempt = 0; ; attempt++) {
      try {
        const json = await api(ctx, 'POST', QNA_PATH, { qnaType, status: 1, type: 1, startDate: from, endDate: plusDay(to) });
        return findArray(json?.Data ?? json?.data ?? json, ['BulletinBoards', 'bulletinBoards', 'Items', 'items', 'List', 'list']);
      } catch (e) {
        if (qnaEmpty(e)) return [];
        if (attempt < 2 && (e.status === 429 || /5초|초당|잠시 후/.test(e.message))) {
          await sleep(5300);
          continue;
        }
        throw e;
      }
    }
  }

  // 판매자 문의 조회: 옥션은 일반(1)·비밀글(2)을 각각, G마켓은 전체(3) / 7일씩 / status 1 전체 · type 1 접수일 기준
  async function fetchQna(ctx) {
    const types = site.code === 'A' ? [1, 2] : [3];
    const gap = Math.min(ctx.config.esmOrderIntervalMs ?? 1000, 1000);
    const out = new Map();
    let calls = 0;
    for (const w of dateRanges(ctx.inquiryDays || 7)) {
      for (const qnaType of types) {
        if (calls++) await sleep(gap);
        const list = await qnaList(ctx, qnaType, w.from, w.to);
        for (const q of list) {
          const n = normalizeQna(q, qnaType);
          if (n && !out.has(n.key)) out.set(n.key, n);
        }
      }
    }
    return [...out.values()];
  }

  // 답변 직전에 그 문의를 다시 조회해서 최신 토큰 받기 (조회 때 받은 토큰이 만료됐을 수 있음)
  async function freshToken(ctx, inquiry) {
    const e = inquiry.extra || {};
    const types = e.qnaType ? [Number(e.qnaType)] : site.code === 'A' ? [1, 2] : [3];
    const asked = inquiry.asked_at ? new Date(inquiry.asked_at) : null;
    const ranges = asked && !isNaN(asked) ? [{ from: kstDate(new Date(asked.getTime() - 86400000)), to: kstDate(asked) }] : dateRanges(7);
    for (const r of ranges) {
      for (const t of types) {
        for (const q of await qnaList(ctx, t, r.from, r.to)) {
          if (str(pick(q, ['messageNo', 'MessageNo'])) === String(e.messageNo)) return str(pick(q, ['token', 'Token']));
        }
      }
    }
    return '';
  }

  // 판매자 문의 답변: POST bulletin-board/qna { messageNo, token, answerStatus(2 처리완료), title, comments }
  //   성공 응답 { messageNo }, 실패 { resultCode: 1000, message } / 같은 문의에 다시 보내면 답변 수정
  async function answerQna(ctx, inquiry, text) {
    const e = inquiry.extra || {};
    if (!e.messageNo) throw new Error('문의 번호가 없어 ESM PLUS에서 답변해주세요');
    let token = '';
    try {
      token = await freshToken(ctx, inquiry);
    } catch (err) {
      if (err.network) throw err;
    }
    token = token || str(e.token);
    if (!token) throw new Error(`${site.label} 문의 토큰을 받지 못했습니다. 잠시 후 다시 시도하거나 ESM PLUS에서 답변해주세요`);
    const title = (inquiry.title ? `RE: ${inquiry.title}` : '문의하신 내용에 대한 답변입니다').slice(0, 100);
    await api(ctx, 'POST', QNA_ANSWER_PATH, { title, messageNo: String(e.messageNo), comments: text, token, answerStatus: 2 });
    return { ok: true };
  }

  const meta = {
    type,
    label: site.label,
    short: site.short,
    color: site.color,
    beta: true,
    inquiries: true, // 판매자 문의
    answerable: true, // 오더허브에서 답변 (처리완료로 등록)
    backfill: true,
    backfillMaxDays: 372,
    linkedType: type === 'gmarket' ? 'auction' : 'gmarket', // 한 상품을 두 사이트에 같이 올릴 수 있음
    // 상품 정리 작업 줄: 같은 ESM 마스터 계정의 G마켓·옥션은 호출 한도를 같이 써서 동시에 하지 않고 차례로
    productLane: (ctx) => `esm:${str(ctx.creds?.masterId).toLowerCase()}`,
    productGuide: `G마켓·옥션은 판매중지 상태로 1개월이 지나면 ESM이 상품을 자동으로 삭제해요 (최근 3년 안에 상품평이 있는 상품은 제외). 판매중지는 ${site.label}에서만 멈춰요. ${otherSite.label}에도 같이 등록된 상품은 삭제하면 ${otherSite.label} 상품도 지워져서, 오더허브에 연결된 ${otherSite.label} 스토어에서도 안 팔린 경우에만 삭제해요.`,
    sellerCenter: 'https://www.esmplus.com/',
    fields: [
      { key: 'masterId', label: 'ESM+ 마스터 ID', placeholder: 'ESM PLUS 로그인 마스터 ID', required: true },
      { key: 'sellerId', label: site.idLabel, placeholder: `${site.label} 판매자 아이디`, required: true },
      { key: 'secretKey', label: 'Secret Key', placeholder: 'ESM API 신청 후 받은 키', required: true, secret: true },
    ],
    guide: [
      'G마켓·옥션은 ESM Trading API를 씁니다. ESM API 센터(etapi.gmarket.com)의 [API 시작하기]에서 이용 신청을 합니다.',
      '신청 시 ESM+ 마스터 ID, 사용할 API(주문·배송, 문의 답변은 CS, 안 팔린 상품 정리는 상품 관리), 호출 IP(아래 표시된 이 서버 IP)를 제출하면 검토 후 Secret Key를 받습니다.',
      `${site.label} 판매자 ID와 함께 아래에 입력하고 [연결 테스트]를 누릅니다. (G마켓·옥션을 모두 쓰면 스토어를 각각 연결하세요. 같은 Secret Key를 써도 됩니다)`,
      '주문조회는 마켓 정책상 5초에 1번만 가능해서, 수집할 때 자동으로 간격을 두고 조회합니다.',
      '베타 연동입니다. 처음 며칠은 ESM PLUS 화면과 수집 결과를 함께 확인해주세요.',
    ],
  };

  return {
    ...meta,
    fetchProducts,
    suspendProducts: (ctx, products) => productAction(ctx, products, 'suspend'),
    deleteProducts: (ctx, products) => productAction(ctx, products, 'delete'),
    productPageUrl: (p) => {
      const no = str(p.extra?.siteGoodsNo);
      if (!no) return '';
      return site.code === 'G' ? `https://item.gmarket.co.kr/Item?goodscode=${encodeURIComponent(no)}` : `https://itempage3.auction.co.kr/DetailView.aspx?itemno=${encodeURIComponent(no)}`;
    },

    async test(ctx) {
      const { list, json } = await requestOrders(ctx, 1, 2);
      return {
        ok: true,
        message: `${site.label} 연결 성공 · 최근 결제완료 주문 ${list.length}건 확인`,
        diagnostic: shape(json),
      };
    },

    async fetch(ctx) {
      if (ctx.backfillDays) return backfill(ctx);
      const state = { ...(ctx.state || {}) };
      const runCount = (state.runCount || 0) + 1;
      state.runCount = runCount;
      const firstSync = !ctx.state?._syncedOnce;
      const days = firstSync ? Math.max(ctx.initialDays || 7, 3) : 7;
      const groups = new Map();
      const load = async (s) => {
        const { list } = await requestOrders(ctx, s, s === 3 ? 14 : days);
        for (const o of list) {
          const g = normalize(o, s);
          if (g.groupKey) groups.set(g.groupKey, g);
        }
      };
      await load(1);
      await load(2);
      // 처음 연결할 때는 배송완료·구매결정 주문도 가져와서 매출에 포함
      if (firstSync) {
        await load(4);
        await load(5);
      }
      const open = ctx.openGroups ? ctx.openGroups() : [];
      // 30분마다, 또는 목록에서 사라진 미처리 주문이 있으면(ESM PLUS 에서 직접 발송했을 수 있음) 배송중 목록도 확인
      if (runCount % 6 === 1 || open.some((g) => !groups.has(g.group_key))) await load(3);
      // 결제완료/배송준비중/배송중 어디에도 없는 미처리 주문 → 두 번 연속이면 취소 확인 필요로 표시
      const missing = { ...(state.missing || {}) };
      for (const g of open) {
        if (groups.has(g.group_key)) {
          delete missing[g.group_key];
          continue;
        }
        missing[g.group_key] = (missing[g.group_key] || 0) + 1;
        if (missing[g.group_key] >= 2) {
          groups.set(g.group_key, {
            groupKey: g.group_key,
            partial: true,
            items: (g.item_keys || []).map((k) => ({ itemKey: k, claim: 'CANCEL', marketStatus: '주문 목록에서 사라짐 · ESM에서 취소 여부 확인' })),
          });
        }
      }
      for (const k of Object.keys(missing)) if (!open.some((g) => g.group_key === k)) delete missing[k];
      state.missing = missing;
      return { groups: [...groups.values()], state };
    },

    // 판매자 문의 - 최근 7일 (처음·1시간마다 30일)
    async fetchInquiries(ctx) {
      return fetchQna(ctx);
    },

    answerCheck(creds, inquiry) {
      return inquiry.extra?.messageNo ? null : '문의 번호가 없어 ESM PLUS에서 답변해주세요';
    },

    answerInquiry: answerQna,

    // 주문확인 (결제완료 → 배송준비중)
    async confirm(ctx, order, items) {
      const ok = [];
      const failed = [];
      for (const it of items) {
        const no = it.extra?.orderNo || it.itemKey;
        try {
          await api(ctx, 'POST', `/shipping/v1/Order/OrderCheck/${encodeURIComponent(no)}`, {});
          ok.push(it.itemKey);
        } catch (e) {
          failed.push({ itemKey: it.itemKey, message: e.message });
        }
      }
      return { ok, failed };
    },

    // 발송처리
    async dispatch(ctx, order, items, { courierKey, trackingNo }) {
      const code = courierCode(courierKey, type);
      if (!code) throw new Error(`이 택배사는 ${site.label} 코드가 없습니다. 택배사를 다시 선택하거나 직접 코드(5자리)를 입력해주세요.`);
      const ok = [];
      const failed = [];
      for (const it of items) {
        const no = it.extra?.orderNo || it.itemKey;
        try {
          await api(ctx, 'POST', '/shipping/v1/Delivery/ShippingInfo', {
            OrderNo: BIG(no),
            ShippingDate: kstDate(new Date()),
            DeliveryCompanyCode: Number(code),
            InvoiceNo: String(trackingNo).trim(),
          });
          ok.push(it.itemKey);
        } catch (e) {
          failed.push({ itemKey: it.itemKey, message: e.message });
        }
      }
      return { ok, failed };
    },

    _internal: { makeToken, normalize, issuer, normalizeQna },
  };
}

module.exports = { gmarket: makeConnector('gmarket'), auction: makeConnector('auction'), makeToken };
