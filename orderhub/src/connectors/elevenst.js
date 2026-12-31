'use strict';
// 11번가 - 셀러 Open API (https://openapi.11st.co.kr)
// 인증: 요청 헤더 openapikey / 응답: XML (EUC-KR)
// 주문 수집: 결제완료(발주확인할 내역) / 배송준비중(발송처리할 내역) / 취소요청 목록
//   + 30분마다 배송중·배송완료 목록, 지난 주문 불러오기는 구매확정까지 (조회기간은 최대 7일씩)
const net = require('node:net');
const tls = require('node:tls');
const nodeHttp = require('node:http');
const { request, decodeText, openTunnel, parseProxy, htmlNotice, maintenanceError, troubleOf, itemFailure } = require('./http');
const { kstCompact, toIso, toInt, str, sleep } = require('../util');
const { courierCode } = require('../couriers');
const { isNoData, dateRanges, compact, plainText } = require('./inquiry-util');
const { encodeXmlEucKr, escapeXml } = require('./euckr');
const { cachedPublicIp } = require('../publicip');
const { faultFromText } = require('../claims');

// 11번가 호출 간격 (한꺼번에 몰아서 부르지 않도록, API 키별)
const lastCall = new Map();
async function pace(ctx, key) {
  const gap = ctx.config.elevenstGapMs ?? 700;
  if (!gap) return;
  const at = Math.max(Date.now(), (lastCall.get(key) || 0) + gap);
  lastCall.set(key, at);
  if (at > Date.now()) await sleep(at - Date.now());
}

const fmtKst = (iso) => {
  const d = new Date(Date.parse(iso) + 9 * 3600000);
  return isNaN(d) ? '' : `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};

// 접속이 막혔을 때 원인 안내 (전에 잘 되던 곳인지, 서버 IP 가 바뀌었는지에 따라)
function blockedMessage(ctx, reason) {
  const ip = cachedPublicIp();
  const okIp = str(ctx.state?.okIp);
  const okAt = ctx.store?.last_success_at;
  const ipText = ip || '[스토어] 화면 맨 위의 서버 IP';
  if (ip && okIp && ip !== okIp) {
    return `서버 IP가 바뀌어서 11번가가 접속을 막았습니다 (전: ${okIp} → 지금: ${ip}). 11번가 OPEN API CENTER의 IP 칸 세 곳(그리고 다른 마켓의 IP 설정)에 새 IP ${ip} 를 등록해주세요. (${reason})`;
  }
  if (okAt) {
    return `11번가가 이 서버의 접속을 막았습니다 (마지막 정상 수집 ${fmtKst(okAt)}${okIp ? `, 서버 IP ${okIp} 그대로` : ''}). 잘 되다가 막혔다면 11번가 OPEN API CENTER → API 관리에서 ① 'IP 직접 입력' 세 칸(개발서버 IP·개발자 PC·상용서버 IP)에 ${ipText} 가 아직 있는지 (다른 프로그램(샵모아 등) 설정을 바꾸다 지워지거나 덮어써졌을 수 있어요) ② 연동 방식이 '솔루션 업체 선택'으로 바뀌지 않았는지 ③ API KEY를 새로 발급하지 않았는지 확인해주세요. 모두 그대로인데도 계속 막히면 11번가가 해외(오라클 일본) 서버 IP를 막은 것이라 '국내 중계 서버'가 필요합니다 (안내서 참고). (${reason})`;
  }
  return null;
}

function decodeEntities(s) {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

// 평평한 XML 요소(<a>값</a>)들을 객체로
function parseFlat(xml) {
  const obj = {};
  const re = /<(?:[A-Za-z0-9_]+:)?([A-Za-z0-9_]+)(?:\s[^>]*)?>([^<]*(?:<!\[CDATA\[[\s\S]*?\]\]>[^<]*)*)<\/(?:[A-Za-z0-9_]+:)?\1>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (!(m[1] in obj)) obj[m[1]] = decodeEntities(m[2]).trim();
  }
  return obj;
}

// 반복 요소(<ns2:order>…</ns2:order>) 추출
function parseList(xml, tag) {
  const out = [];
  const re = new RegExp(`<(?:[A-Za-z0-9_]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_]+:)?${tag}>`, 'g');
  let m;
  while ((m = re.exec(xml))) out.push(parseFlat(m[1]));
  return out;
}

function resultOf(xml) {
  const code = (xml.match(/<(?:[A-Za-z0-9_]+:)?result_code>\s*([^<]*?)\s*</) || [])[1];
  const text =
    (xml.match(/<(?:[A-Za-z0-9_]+:)?result_text>([\s\S]*?)</) || [])[1] ||
    (xml.match(/<(?:[A-Za-z0-9_]+:)?result_message>([\s\S]*?)</) || [])[1] ||
    '';
  return { code: code === undefined ? null : code, text: decodeEntities(text || '').trim() };
}

const ERROR_CODES = new Set(['-1', '2', '1000', '-1000']);

// opts: { method, body(Buffer) } - 기본은 GET (GET 에는 Content-Type 을 보내지 않음)
async function api(ctx, path, opts = {}, attempt = 0) {
  const key = ctx.creds.apiKey;
  if (!key) throw new Error('11번가 Open API Key를 입력해주세요');
  const proxy = str(ctx.creds.proxy) || undefined;
  const method = opts.method || 'GET';
  if (ctx.limiter) await ctx.limiter(); // 상품 정리: 11번가 스토어가 여러 개여도 합쳐서 이 빠르기로
  await pace(ctx, key);
  let res;
  try {
    res = await request(ctx.config.elevenstApiBase + path, {
      method,
      headers: { openapikey: key, Accept: 'application/xml, text/xml', ...(opts.body ? { 'Content-Type': 'text/xml; charset=euc-kr' } : {}) },
      body: opts.body,
      proxy,
    });
  } catch (e) {
    if (e.proxy) throw e; // 중계 서버 자체 문제는 그 안내 그대로
    // 11번가는 등록되지 않은 IP(또는 해외 IP)의 접속을 연결 단계에서 끊어버림 (HTTP 오류가 아니라 연결 끊김으로 나타남)
    if (e.network && /ECONNRESET|UND_ERR_SOCKET|ETIMEDOUT|CONNECT_TIMEOUT|ECONNREFUSED|EPIPE|TimeoutError/i.test(e.message)) {
      const relay = proxy ? parseProxy(proxy).host : null;
      const err = new Error(
        (!relay && blockedMessage(ctx, e.message)) ||
        (relay
          ? `11번가가 국내 중계 서버(${relay})의 접속을 막았습니다. 11번가 OPEN API CENTER → API 관리 → 'IP 직접 입력'의 개발서버 IP·개발자 PC·상용서버 IP 세 칸 모두에 중계 서버 IP ${relay} 를 세미콜론(;)으로 이어 적고 [수정하기]를 눌러주세요. 반영까지 시간이 걸릴 수 있습니다. (${e.message})`
          : `11번가가 이 서버의 접속을 막았습니다. 11번가 OPEN API CENTER → API 관리 → 'IP 직접 입력'의 세 칸(개발서버 IP·개발자 PC·상용서버 IP)에 [스토어] 화면 맨 위의 서버 IP를 띄어쓰기 없이 세미콜론(;)으로 이어 적고 [수정하기]를 눌러주세요. 오더허브 서버가 해외(예: 오라클 일본)에 있으면 11번가가 해외 IP를 막기 때문에 '국내 중계 서버'가 필요합니다 (안내서 참고). (${e.message})`)
      );
      err.network = true;
      throw err;
    }
    throw e;
  }
  const xml = decodeText(res.buffer, res.headers, 'euc-kr');
  if (res.status === 429 && attempt < 3) {
    await sleep(1500 * (attempt + 1));
    return api(ctx, path, opts, attempt + 1);
  }
  if (!res.ok) {
    // XML 대신 HTML 안내 페이지: 시스템 점검이면 점검 안내, 아니면 페이지 글자만 짧게
    const page = htmlNotice(xml);
    if (page?.maintenance) throw maintenanceError('11번가', res.status);
    if (page) throw Object.assign(new Error(`11번가 서버 오류 (HTTP ${res.status}): ${page.text} - 잠시 뒤 자동으로 다시 시도합니다`), { status: res.status });
    const r = resultOf(xml);
    const hint = res.status === 401 || res.status === 403 ? ' (API Key 또는 등록된 서버 IP를 확인해주세요)' : '';
    throw Object.assign(new Error(`11번가 API 오류 (HTTP ${res.status})${hint}: ${r.text || xml.slice(0, 200)}`), { httpStatus: res.status, answered: !!r.text }); // answered: 11번가가 이유를 적어 준 오류 (서버 장애가 아님)
  }
  const r = resultOf(xml);
  if (r.code !== null && ERROR_CODES.has(r.code)) {
    throw new Error(`11번가 API 오류 (${r.code}): ${r.text || '알 수 없는 오류'}`);
  }
  return xml;
}

// 연결이 끊길 때 어느 단계에서 막히는지 확인 (키는 보내지 않음)
function probeTcp(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port, timeout: 8000 });
    s.on('connect', () => {
      const fam = s.remoteFamily === 'IPv6' ? 'IPv6' : 'IPv4';
      s.destroy();
      resolve(`연결됨 (${fam})`);
    });
    s.on('timeout', () => (s.destroy(), resolve('시간 초과')));
    s.on('error', (e) => resolve(`실패 (${e.code || e.message})`));
  });
}
function probeTls(host, port) {
  return new Promise((resolve) => {
    const s = tls.connect({ host, port, servername: host, timeout: 8000 }, () => {
      const r = `성공 (${s.getProtocol()}, ${s.getCipher()?.name || '?'})`;
      s.destroy();
      resolve(r);
    });
    s.on('timeout', () => (s.destroy(), resolve('시간 초과')));
    s.on('error', (e) => resolve(`실패 (${e.code || e.message})`));
  });
}
function probeHttp(host, port, path) {
  return new Promise((resolve) => {
    const req = nodeHttp.request({ host, port, path, method: 'GET', timeout: 8000 }, (r) => {
      r.resume();
      resolve(`응답 있음 (HTTP ${r.statusCode})`);
    });
    req.on('timeout', () => (req.destroy(), resolve('시간 초과')));
    req.on('error', (e) => resolve(`실패 (${e.code || e.message})`));
    req.end();
  });
}
// 진단 결론: API 만 막혔는지(허용 IP 목록에서 빠짐), 11번가 전체가 이 서버를 막았는지(해외 IP 차단 등)
function blockConclusion({ tcp, apiTls, webTls }) {
  if (!tcp.startsWith('연결됨')) return '→ 11번가 서버까지 연결 자체가 안 됩니다. IP 차단 또는 네트워크 문제입니다.';
  if (apiTls.startsWith('성공')) return '→ 연결은 되지만 API 요청을 보내면 끊깁니다. 11번가가 IP를 확인하고 막은 것입니다 (IP 등록이 아직 반영되지 않음).';
  if (webTls && webTls.startsWith('성공')) {
    return '→ 11번가 쇼핑몰은 이 서버에서 열리는데 API만 막힙니다. 11번가 API 허용 IP 목록에 이 서버 IP가 없다는 뜻이에요. OPEN API CENTER → API 관리의 IP 칸 세 곳을 확인하고, 그대로 있어도 [수정하기]로 한 번 더 저장해주세요.';
  }
  if (webTls) return '→ 11번가 쇼핑몰(www)까지 이 서버 IP를 막고 있습니다. 11번가가 이 서버(해외 IP)를 통째로 막은 것으로 보여 IP 칸을 다시 저장해도 안 풀릴 수 있어요. 그러면 국내 중계 서버가 필요합니다 (안내서 참고).';
  return '→ 보안 연결 단계에서 끊깁니다. 11번가 방화벽이 이 서버 IP를 막고 있을 가능성이 큽니다.';
}

async function connectionReport(baseUrl, proxy, info = null) {
  const ip = cachedPublicIp();
  const u = new URL(baseUrl);
  const host = u.hostname;
  const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
  if (proxy) {
    const p = parseProxy(proxy);
    const lines = [`대상: ${host} (국내 중계 서버 ${p.label} 경유)`];
    const relayTcp = await probeTcp(p.host, p.port);
    lines.push(`① 중계 서버 연결(TCP ${p.port}): ${relayTcp}`);
    if (!relayTcp.startsWith('연결됨')) {
      lines.push('→ 중계 서버에 연결이 안 됩니다. 중계 서버 IP와 방화벽(포트), 서버가 켜져 있는지 확인해주세요.');
      return lines.join('\n');
    }
    let socket;
    try {
      socket = await openTunnel(p, host, port, 10000);
      lines.push('② 중계 서버 → 11번가 연결: 성공');
    } catch (e) {
      lines.push(`② 중계 서버 → 11번가 연결: 실패 (${e.proxyStatus ? `HTTP ${e.proxyStatus}` : e.code || e.message})`);
      lines.push(e.proxyStatus === 403 ? '→ 중계 서버가 이 오더허브 서버를 허용하지 않았습니다. 중계 서버 설치 때 넣은 오더허브 IP를 확인해주세요.' : '→ 중계 서버에서 11번가로 연결하지 못했습니다.');
      return lines.join('\n');
    }
    if (u.protocol === 'https:') {
      const tlsr = await new Promise((resolve) => {
        const s = tls.connect({ socket, servername: host, timeout: 8000 }, () => {
          const r = `성공 (${s.getProtocol()})`;
          s.destroy();
          resolve(r);
        });
        s.on('timeout', () => (s.destroy(), resolve('시간 초과')));
        s.on('error', (e) => resolve(`실패 (${e.code || e.message})`));
      });
      lines.push(`③ 보안 연결(TLS): ${tlsr}`);
      lines.push(tlsr.startsWith('성공') ? '→ 연결은 되는데 API 요청이 거부됩니다. 11번가 IP 칸에 중계 서버 IP가 등록·반영됐는지 확인해주세요.' : '→ 11번가가 중계 서버 IP를 막고 있습니다. 11번가 IP 칸에 중계 서버 IP를 등록하고 반영될 때까지 기다려주세요.');
    } else socket.destroy();
    return lines.join('\n');
  }
  const lines = [`대상: ${host}`];
  if (u.protocol === 'https:') {
    const port = Number(u.port) || 443;
    const tcp = await probeTcp(host, port);
    lines.push(`① 서버 연결(TCP ${port}): ${tcp}`);
    const tlsr = tcp.startsWith('연결됨') ? await probeTls(host, port) : '건너뜀';
    lines.push(`② 보안 연결(TLS): ${tlsr}`);
    lines.push(`③ HTTP 80 (키 없이): ${await probeHttp(host, 80, '/rest/')}`);
    if (tcp.includes('IPv6')) lines.push('※ IPv6 로 연결되고 있습니다. 11번가에는 IPv4 주소를 등록하므로 IPv6 연결은 막힐 수 있습니다.');
    // API 가 막혔으면 11번가 쇼핑몰(www)도 이 서버에서 열리는지 비교 → API 허용 IP 문제인지, 서버 IP 자체가 막혔는지
    const webHost = info?.webHost !== undefined ? info.webHost : host === 'api.11st.co.kr' ? 'www.11st.co.kr' : null;
    let webTls = null;
    if (webHost && tcp.startsWith('연결됨') && !tlsr.startsWith('성공')) {
      webTls = await probeTls(webHost, 443);
      lines.push(`④ 11번가 쇼핑몰(${webHost}) 보안 연결: ${webTls}`);
    }
    lines.push(blockConclusion({ tcp, apiTls: tlsr, webTls }));
  } else {
    lines.push(`서버 연결(TCP ${Number(u.port) || 80}): ${await probeTcp(host, Number(u.port) || 80)}`);
  }
  // 서버 IP 가 바뀌었는지, 전에 잘 되던 곳인지
  if (ip) lines.push(`이 서버 IP: ${ip} (11번가 IP 칸 세 곳에 이 IP가 있어야 합니다)`);
  if (info?.okAt) lines.push(`11번가 마지막 정상 수집: ${fmtKst(info.okAt)}${info.okIp ? ` (그때 서버 IP ${info.okIp}${ip && ip !== info.okIp ? ' → 지금과 다름!' : ''})` : ''}`);
  return lines.join('\n');
}

const pick = (o, ...keys) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== '' && o[k] !== 'null') return o[k];
  return '';
};

function findCustoms(o) {
  const direct = pick(o, 'psnCscUniqNo', 'prsnCstmsClrnNo', 'cstmsClrnNo', 'customsCode', 'psnCstmsUniqNo');
  if (direct) return direct;
  for (const v of Object.values(o)) if (/^P\d{12}$/.test(String(v))) return String(v);
  return '';
}

function normalizeOrder(o, state, label) {
  const ordNo = pick(o, 'ordNo');
  const seq = pick(o, 'ordPrdSeq');
  const realDlvNo = pick(o, 'dlvNo');
  const dlvNo = realDlvNo || `${ordNo}`;
  const qty = toInt(pick(o, 'ordQty', 'ordCnt'), 1);
  return {
    groupKey: String(dlvNo),
    orderNo: String(ordNo),
    orderedAt: toIso(pick(o, 'ordDt', 'ordStlDt')),
    paidAt: toIso(pick(o, 'ordStlEndDt', 'ordDt')),
    shipDue: toIso(pick(o, 'dlvSndDue', 'delaySendDt')),
    ordererName: pick(o, 'ordNm', 'memNm'),
    ordererPhone: pick(o, 'ordPrtblTel', 'ordTlphnNo'),
    receiverName: pick(o, 'rcvrNm'),
    receiverPhone: pick(o, 'rcvrPrtblNo', 'rcvrTlphn'),
    receiverPhone2: pick(o, 'rcvrPrtblNo') ? pick(o, 'rcvrTlphn') : '',
    zipcode: pick(o, 'rcvrMailNo'),
    address1: pick(o, 'rcvrBaseAddr'),
    address2: pick(o, 'rcvrDtlsAddr'),
    deliveryMemo: pick(o, 'ordDlvReqCont', 'dlvReqCont'),
    customsCode: findCustoms(o),
    shippingFee: toInt(pick(o, 'dlvCst'), 0),
    items: [
      {
        itemKey: `${ordNo}-${seq}`,
        orderNo: String(ordNo),
        productName: pick(o, 'prdNm'),
        optionName: pick(o, 'slctPrdOptNm', 'optNm'),
        quantity: qty,
        unitPrice: toInt(pick(o, 'selPrc')),
        amount: toInt(pick(o, 'ordPayAmt', 'ordAmt')),
        productCode: pick(o, 'sellerPrdCd', 'sellerStockCd'),
        productId: pick(o, 'prdNo'),
        marketState: state,
        marketStatus: label,
        claim: null,
        extra: {
          ordNo: String(ordNo),
          ordPrdSeq: String(seq),
          addPrdYn: pick(o, 'addPrdYn') || 'N',
          addPrdNo: pick(o, 'addPrdNo') || 'null',
          dlvNo: String(dlvNo),
          hasDlvNo: !!realDlvNo,
        },
        raw: o,
      },
    ],
  };
}

function mergeGroups(list) {
  const map = new Map();
  const partials = [];
  for (const g of list) {
    if (g.partial) {
      partials.push(g);
      continue;
    }
    if (!map.has(g.groupKey)) map.set(g.groupKey, { ...g, items: [] });
    const target = map.get(g.groupKey);
    for (const it of g.items) {
      const idx = target.items.findIndex((x) => x.itemKey === it.itemKey);
      if (idx >= 0) target.items[idx] = it;
      else target.items.push(it);
    }
  }
  return [...map.values(), ...partials];
}

// 상태별 주문 목록 (경로 · 상태 · 표시 이름)
const LISTS = {
  complete: ['NEW', '결제완료'],
  packaging: ['CONFIRMED', '배송준비중'],
  shipping: ['SHIPPED', '배송중'],
  dlvcompleted: ['DELIVERED', '배송완료'],
  completed: ['DELIVERED', '구매확정'],
};

// 최대 조회기간(7일) 이하 구간으로 나눔
function weekWindows(days, now = Date.now()) {
  const out = [];
  for (let back = days; back > 0; back -= 7) {
    const from = now - back * 86400000;
    const to = Math.min(now, from + 7 * 86400000 - 60000);
    out.push({ start: kstCompact(new Date(from)), end: kstCompact(new Date(to)) });
  }
  return out;
}

async function fetchStatusList(ctx, name, start, end) {
  const [state, label] = LISTS[name];
  const xml = await api(ctx, `/ordservices/${name}/${start}/${end}`);
  return parseList(xml, 'order').map((o) => {
    const g = normalizeOrder(o, state, label);
    // 배송중 목록처럼 상품·배송번호 없이 오는 목록은 이미 있는 주문의 상태만 갱신
    if (!pick(o, 'prdNm') || (name === 'shipping' && !pick(o, 'dlvNo'))) g.partial = true;
    return g;
  });
}

// 같은 상품이 여러 목록에 보이면 나중(더 진행된) 것으로, 묶음번호는 실제 배송번호를 우선
function collapse(list) {
  const latest = new Map();
  const realDlv = new Map();
  for (const g of list) {
    for (const it of g.items) {
      if (it.extra?.hasDlvNo) realDlv.set(it.itemKey, it.extra.dlvNo);
      latest.set(it.itemKey, { group: g, item: it });
    }
  }
  const out = new Map();
  const partials = [];
  for (const [key, { group, item }] of latest) {
    if (group.partial) {
      partials.push({ ...group, items: [item] });
      continue;
    }
    const gk = realDlv.get(key) || group.groupKey;
    if (!out.has(gk)) out.set(gk, { ...group, groupKey: gk, items: [] });
    out.get(gk).items.push({ ...item, extra: { ...item.extra, dlvNo: gk } });
  }
  return [...out.values(), ...partials];
}

// 지난 주문 불러오기: 결제완료~구매확정 목록을 7일씩 + 취소완료
async function backfill(ctx) {
  const state = { ...(ctx.state || {}) };
  const list = [];
  const warnings = [];
  const windows = weekWindows(ctx.backfillDays);
  for (const name of Object.keys(LISTS)) {
    try {
      for (const w of windows) list.push(...(await fetchStatusList(ctx, name, w.start, w.end)));
    } catch (e) {
      if (e.network || /HTTP 40[13]/.test(e.message)) throw e;
      warnings.push(`${LISTS[name][1]} 조회 실패: ${e.message}`);
    }
  }
  if (warnings.length === Object.keys(LISTS).length) throw new Error(warnings.join(' / '));
  try {
    for (const w of windows) {
      const xml = await api(ctx, `/claimservice/canceledorders/${w.start}/${w.end}`);
      for (const c of parseList(xml, 'order')) {
        const g = normalizeOrder(c, 'CANCELED', '취소완료');
        g.partial = true;
        list.push(g);
      }
    }
  } catch (e) {
    if (e.network) throw e;
    warnings.push(`취소완료 조회 실패: ${e.message}`);
  }
  return { groups: collapse(list), state, warnings };
}

// 상품 Q&A(상품문의): 조회기간 최대 7일, 답변상태 00 전체 · 01 답변완료 · 02 미답변
async function fetchQna(ctx) {
  const out = new Map();
  for (const w of dateRanges(ctx.inquiryDays || 7)) {
    let xml;
    try {
      xml = await api(ctx, `/prodqnaservices/prodqnalist/${compact(w.from)}/${compact(w.to)}/00`);
    } catch (e) {
      if (isNoData(e)) continue;
      throw e;
    }
    for (const q of parseList(xml, 'productQna')) {
      const no = str(pick(q, 'brdInfoNo'));
      if (!no || out.has(no)) continue;
      const answer = plainText(pick(q, 'answerCont', 'answerContent'));
      out.set(no, {
        key: `q-${no}`,
        kind: 'product',
        category: str(pick(q, 'qnaDtlsCdNm', 'qnaDtlsNm')),
        title: plainText(pick(q, 'brdInfoSbjct')),
        content: plainText(pick(q, 'brdInfoCont')),
        productName: plainText(pick(q, 'prdNm')),
        productId: str(pick(q, 'prdNo')),
        orderNo: str(pick(q, 'ordNoDe', 'ordNo')),
        writer: str(pick(q, 'memNM', 'memNm', 'memId')),
        askedAt: toIso(pick(q, 'createDt', 'regDt', 'brdInfoRegDt')),
        answered: str(pick(q, 'answerYn')).toUpperCase() === 'Y' || !!answer,
        answer,
        extra: { brdInfoNo: no, prdNo: str(pick(q, 'prdNo')) },
      });
    }
  }
  return [...out.values()];
}

// 상품 Q&A 답변 등록/수정: PUT /prodqnaservices/prodqnaanswer/{brdInfoNo}/{prdNo}
//   본문 <ProductQna><answerCont>…</answerCont></ProductQna> (EUC-KR), 응답 <ClientMessage> resultCode 200 = 성공
//   (답변하면 11번가가 고객에게 이메일로 알려줌)
async function answerQna(ctx, inquiry, text) {
  const e = inquiry.extra || {};
  if (!e.brdInfoNo || !e.prdNo) throw new Error('문의 번호·상품번호가 없어 11번가 셀러오피스에서 답변해주세요');
  const xml = `<?xml version="1.0" encoding="euc-kr"?><ProductQna><answerCont>${escapeXml(text)}</answerCont></ProductQna>`;
  const res = await api(ctx, `/prodqnaservices/prodqnaanswer/${encodeURIComponent(e.brdInfoNo)}/${encodeURIComponent(e.prdNo)}`, { method: 'PUT', body: encodeXmlEucKr(xml) });
  const code = (res.match(/<(?:[A-Za-z0-9_]+:)?resultCode>\s*([^<]*?)\s*</) || [])[1];
  const msg = decodeEntities((res.match(/<(?:[A-Za-z0-9_]+:)?(?:message|resultMessage)>([\s\S]*?)</) || [])[1] || '').trim();
  if (code !== undefined && !['200', '0'].includes(code)) throw new Error(`11번가 답변 등록 실패 (${code}): ${msg || res.replace(/\s+/g, ' ').slice(0, 200)}`);
  return { ok: true };
}

// 11번가 클레임 사유: 취소(ordCnRsnCd·ordCnDtlsRsn) / 반품(clmReqRsn·clmReqCont)
function claimInfoOf(row, type) {
  const code = str(pick(row, 'ordCnRsnCd', 'clmReqRsnCd', 'clmRsnCd'));
  const reasonText = str(pick(row, 'clmReqRsn', 'ordCnRsnNm', 'clmRsnNm'));
  const detail = str(pick(row, 'ordCnDtlsRsn', 'clmReqCont', 'clmDtlsRsn'));
  const reason = (reasonText && !/^\d+$/.test(reasonText) ? reasonText : '') || detail || (code ? `사유 코드 ${code}` : '');
  if (!reason) return undefined;
  return {
    market: 'elevenst',
    type,
    reasonCode: code,
    reason,
    detail: detail !== reason ? detail : '',
    fault: faultFromText(`${reasonText} ${detail}`),
    feeAmount: toInt(pick(row, 'clmDlvCst', 'rtnDlvCst', 'clmDlvCstAmt'), null),
    at: toIso(pick(row, 'createDt', 'reqDt', 'clmReqDt')),
  };
}

// 반품요청 목록 (최근 28일, 7일씩): 받은 주문에 반품요청 표시 + 목록에서 빠지면 표시만 지움
async function applyReturnRequests(ctx, state, groups) {
  const now = Date.now();
  const rows = [];
  for (let back = 28; back > 0; back -= 7) {
    const from = kstCompact(new Date(now - back * 86400000));
    const to = kstCompact(new Date(Math.min(now, now - (back - 7) * 86400000 - 60000)));
    rows.push(...parseList(await api(ctx, `/claimservice/returnorders/${from}/${to}`), 'order'));
  }
  const open = new Set();
  const extra = [];
  for (const r of rows) {
    const key = `${pick(r, 'ordNo')}-${pick(r, 'ordPrdSeq')}`;
    if (key === '-' || open.has(key)) continue;
    open.add(key);
    const info = claimInfoOf(r, 'RETURN');
    let found = false;
    for (const g of groups) {
      for (const it of g.items) {
        if (it.itemKey !== key) continue;
        found = true;
        it.claim = 'RETURN';
        if (!it.marketStatus.includes('반품요청')) it.marketStatus += ' · 반품요청';
        if (info) it.claimInfo = info;
      }
    }
    if (!found) extra.push({ groupKey: pick(r, 'dlvNo') || pick(r, 'ordNo'), partial: true, items: [{ itemKey: key, partial: true, claim: 'RETURN', marketStatus: '반품요청', ...(info ? { claimInfo: info } : {}) }] });
  }
  // 전에 반품요청이던 상품이 목록에서 빠짐 = 처리 끝났거나 고객이 철회 → 요청 표시만 지움
  for (const key of state.openReturns || []) {
    if (open.has(key) || groups.some((g) => g.items.some((it) => it.itemKey === key))) continue;
    extra.push({ groupKey: key.split('-')[0], partial: true, items: [{ itemKey: key, partial: true, claim: null, marketStatus: '반품요청 종료 (셀러오피스에서 결과 확인)' }] });
  }
  state.openReturns = [...open];
  return extra;
}

// ---------- 상품 (안 팔린 상품 정리) ----------
// 다중 상품 조회: POST /prodmarketservice/prodmarket (EUC-KR XML <SearchProduct>, limit 필수 · start/end 순번)
// 판매상태 103 판매중 · 104 품절 · 105 전시중지 만 (101·102 승인 전, 106 판매종료, 108 판매금지는 뺌)
// 판매중지 = 전시중지 PUT /prodstatservice/stat/stopdisplay/{상품번호}. 11번가 API 에는 상품 삭제가 없음
const PRODUCT_STATUS = { 103: ['SALE', '판매중'], 104: ['OUTOFSTOCK', '품절'], 105: ['SUSPENSION', '전시중지'] };
const PRODUCT_PAGE = 500;

async function fetchProducts(ctx, { onProgress } = {}) {
  const out = new Map();
  const size = ctx.config.elevenstProductPage || PRODUCT_PAGE;
  for (const code of Object.keys(PRODUCT_STATUS)) {
    for (let page = 0; page < 200; page++) {
      const start = page * size + 1;
      const body = `<?xml version="1.0" encoding="euc-kr"?><SearchProduct><selStatCd>${code}</selStatCd><limit>${size}</limit><start>${start}</start><end>${start + size - 1}</end></SearchProduct>`;
      let xml;
      try {
        xml = await api(ctx, '/prodmarketservice/prodmarket', { method: 'POST', body: encodeXmlEucKr(body) });
      } catch (e) {
        if (isNoData(e)) break; // 그 상태의 상품이 없음
        throw e;
      }
      const rows = parseList(xml, 'product');
      let fresh = 0;
      for (const p of rows) {
        const no = str(p.prdNo);
        const st = PRODUCT_STATUS[str(p.selStatCd) || code];
        if (!no || !st || out.has(no)) continue;
        fresh++;
        out.set(no, {
          key: no,
          name: str(p.prdNm),
          status: st[0],
          statusLabel: str(p.selStatNm) || st[1],
          code: str(p.sellerPrdCd),
          // 등록일 (없으면 판매시작일)
          regAt: toIso(pick(p, 'createDt', 'regDt')) || toIso(pick(p, 'aplBgnDy')),
          matchKeys: [no],
          extra: { price: toInt(p.selPrc) },
        });
      }
      onProgress?.(out.size);
      if (rows.length < size || !fresh) break; // 마지막 페이지 (같은 목록이 되풀이되면 멈춤)
    }
  }
  return [...out.values()];
}

async function stopDisplay(ctx, products) {
  const ok = [];
  const failed = [];
  for (const p of products) {
    try {
      const res = await api(ctx, `/prodstatservice/stat/stopdisplay/${encodeURIComponent(p.key)}`, { method: 'PUT' });
      const code = (res.match(/<(?:[A-Za-z0-9_]+:)?resultCode>\s*([^<]*?)\s*</) || [])[1];
      const msg = decodeEntities((res.match(/<(?:[A-Za-z0-9_]+:)?(?:message|resultMessage)>([\s\S]*?)</) || [])[1] || '').trim();
      if (code !== undefined && !['200', '0'].includes(code)) throw new Error(`11번가 전시중지 실패 (${code}): ${msg || '알 수 없는 오류'}`);
      ok.push(p.key);
    } catch (e) {
      if (troubleOf(e)) return { ok, failed, error: e }; // 마켓·연결·권한 문제는 상품 탓이 아님
      failed.push(itemFailure(p.key, e));
    }
  }
  return { ok, failed };
}

const meta = {
  type: 'elevenst',
  label: '11번가',
  short: '11',
  color: '#ff0038',
  beta: true,
  inquiries: true, // 상품 Q&A
  inquiryEvery: 6, // 11번가는 호출을 아끼려고 30분마다 (지금 수집을 누르면 바로)
  answerable: true, // 오더허브에서 답변 (11번가가 고객에게 이메일 발송)
  backfill: true,
  backfillMaxDays: 372,
  suspendLabel: '판매중지(전시중지)',
  // 안 팔린 상품 정리 속도: 한 개씩 0.7초마다. 11번가 스토어끼리는 같은 중계 서버(IP)를 써서 합쳐서 이만큼 (몰리면 11번가가 접속을 막고, 그러면 주문 수집까지 끊김)
  productSpeed: { perSec: 1 / 0.7, concurrency: 1, shared: true },
  productGuide: '11번가는 판매중지가 \'전시중지\'로 처리돼요 (셀러오피스에서 다시 전시할 수 있음). 11번가 API에는 상품 삭제가 없어서, 지우려면 셀러오피스에서 해주세요.',
  sellerCenter: 'https://soffice.11st.co.kr/',
  fields: [
    { key: 'apiKey', label: 'Open API Key', required: true, secret: true },
    { key: 'proxy', label: '국내 중계 서버 (오더허브 서버가 해외에 있을 때만)', placeholder: '중계 서버 IP (예: 3.35.123.45) - 국내 서버면 비워두세요' },
  ],
  guide: [
    '11번가 OPEN API CENTER(openapi.11st.co.kr) → API 관리에서 API KEY를 확인합니다. (샵모아 등에서 쓰는 키를 그대로 써도 됩니다)',
    "같은 화면 'IP 직접 입력'의 개발서버 IP·개발자 PC·상용서버 IP 세 칸 모두에 아래 표시된 이 서버의 IP를 추가하고 [수정하기]를 누릅니다. 이미 다른 IP가 있으면 띄어쓰기 없이 세미콜론(;)으로 이어 적습니다. 예) 1.2.3.4;5.6.7.8",
    '11번가는 IP가 등록되지 않으면 접속 자체를 끊습니다. 등록 후 반영까지 시간이 걸릴 수 있습니다.',
    '11번가는 해외 IP를 막습니다. 오더허브 서버가 해외(예: 오라클 일본)에 있으면 국내 중계 서버를 만들어 아래 \'국내 중계 서버\' 칸에 그 IP를 넣고, 11번가 IP 칸에도 중계 서버 IP를 등록하세요. (안내서의 \'11번가 국내 중계 서버\' 참고)',
    '발급받은 Open API Key를 아래에 입력하고 [연결 테스트]를 누릅니다.',
    '11번가 연동은 베타입니다. 처음 며칠은 셀러오피스 화면과 수집 결과를 함께 확인해주세요.',
  ],
};

module.exports = {
  ...meta,
  fetchProducts,
  suspendProducts: stopDisplay,
  productPageUrl: (p) => (p.product_key ? `https://www.11st.co.kr/products/${encodeURIComponent(p.product_key)}` : ''),

  async test(ctx) {
    const now = new Date();
    let xml;
    try {
      xml = await api(ctx, `/ordservices/complete/${kstCompact(new Date(now.getTime() - 86400000))}/${kstCompact(now)}`);
    } catch (e) {
      if (e.network) e.diagnostic = await connectionReport(ctx.config.elevenstApiBase, str(ctx.creds.proxy) || null, { okAt: ctx.store?.last_success_at, okIp: ctx.state?.okIp }).catch((x) => `진단 실패: ${x.message}`);
      throw e;
    }
    const orders = parseList(xml, 'order');
    return {
      ok: true,
      message: `11번가 연결 성공 · 최근 결제완료 주문 ${orders.length}건 확인`,
      diagnostic: orders.length ? `order 필드: ${Object.keys(orders[0]).join(', ')}` : `응답: ${xml.replace(/\s+/g, ' ').slice(0, 300)}`,
    };
  },

  // 상품 Q&A - 최근 7일 (처음·1시간마다 30일)
  async fetchInquiries(ctx) {
    return fetchQna(ctx);
  },

  // 답변할 수 없는 문의면 이유
  answerCheck(creds, inquiry) {
    const e = inquiry.extra || {};
    return e.brdInfoNo && e.prdNo ? null : '문의 번호·상품번호가 없어 셀러오피스에서 답변해주세요';
  },

  answerInquiry: answerQna,

  async fetch(ctx) {
    if (ctx.backfillDays) return backfill(ctx);
    const state = { ...(ctx.state || {}) };
    const runCount = (state.runCount || 0) + 1;
    state.runCount = runCount;
    const now = new Date();
    const start = kstCompact(new Date(now.getTime() - 7 * 86400000 + 60000)); // 최대 7일
    const end = kstCompact(now);
    const list = [];
    list.push(...(await fetchStatusList(ctx, 'complete', start, end)));
    list.push(...(await fetchStatusList(ctx, 'packaging', start, end)));
    // 30분마다(6회에 1번) 배송중·배송완료 목록도 확인 → 셀러오피스·다른 프로그램에서 발송한 주문, 배송완료 반영
    if (runCount % 6 === 1) {
      const errors = [];
      for (const name of ['shipping', 'dlvcompleted']) {
        try {
          list.push(...(await fetchStatusList(ctx, name, start, end)));
        } catch (e) {
          if (e.network) throw e;
          errors.push(`${LISTS[name][1]}: ${e.message}`);
        }
      }
      const msg = errors.length ? `11번가 배송 단계 조회 실패 (주문 수집은 정상): ${errors.join(' / ')}` : null;
      if (msg && msg !== state.listError) ctx.log?.(msg);
      if (msg) state.listError = msg;
      else delete state.listError;
    }

    const groups = collapse(list);
    // 취소요청 목록 → 해당 상품에 취소요청 표시
    try {
      const cancelXml = await api(ctx, `/claimservice/cancelorders/${start}/${end}`);
      const reqs = parseList(cancelXml, 'order');
      for (const c of reqs) {
        const key = `${pick(c, 'ordNo')}-${pick(c, 'ordPrdSeq')}`;
        const info = claimInfoOf(c, 'CANCEL');
        for (const g of groups) for (const it of g.items) if (it.itemKey === key) {
          it.claim = 'CANCEL';
          it.marketStatus += ' · 취소요청';
          if (info) it.claimInfo = info;
        }
      }
      // 목록에서 사라진 미처리 주문이 취소요청 목록에 있으면 표시용 그룹 생성
      const open = ctx.openGroups ? ctx.openGroups() : [];
      for (const c of reqs) {
        const key = `${pick(c, 'ordNo')}-${pick(c, 'ordPrdSeq')}`;
        const exists = groups.some((g) => g.items.some((it) => it.itemKey === key));
        if (!exists && open.some((g) => g.item_keys?.includes(key))) {
          const g = normalizeOrder(c, 'CONFIRMED', '취소요청');
          g.items[0].claim = 'CANCEL';
          const info = claimInfoOf(c, 'CANCEL');
          if (info) g.items[0].claimInfo = info;
          g.partial = true;
          groups.push(g);
        }
      }
    } catch (e) {
      ctx.log?.(`11번가 취소요청 조회 실패: ${e.message}`);
    }
    // 취소완료 목록 → 취소 상태 반영
    try {
      const doneXml = await api(ctx, `/claimservice/canceledorders/${start}/${end}`);
      const open = ctx.openGroups ? ctx.openGroups() : [];
      for (const c of parseList(doneXml, 'order')) {
        const key = `${pick(c, 'ordNo')}-${pick(c, 'ordPrdSeq')}`;
        if (!open.some((g) => g.item_keys?.includes(key))) continue;
        const g = normalizeOrder(c, 'CANCELED', '취소완료');
        g.partial = true;
        const info = claimInfoOf(c, 'CANCEL');
        if (info) for (const it of g.items) it.claimInfo = info;
        groups.push(g);
      }
    } catch (e) {
      ctx.log?.(`11번가 취소완료 조회 실패: ${e.message}`);
    }
    // 30분마다 반품요청 목록 (사유 포함)
    if (runCount % 6 === 1) {
      try {
        groups.push(...(await applyReturnRequests(ctx, state, groups)));
      } catch (e) {
        if (e.network) throw e;
        ctx.log?.(`11번가 반품요청 조회 실패: ${e.message}`);
      }
    }
    return { groups: mergeGroups(groups), state };
  },

  // 발주확인 (결제완료 → 배송준비중)
  async confirm(ctx, order, items) {
    const ok = [];
    const failed = [];
    for (const it of items) {
      const e = it.extra || {};
      try {
        const xml = await api(
          ctx,
          `/ordservices/reqpackaging/${encodeURIComponent(e.ordNo)}/${encodeURIComponent(e.ordPrdSeq)}/${encodeURIComponent(
            e.addPrdYn || 'N'
          )}/${encodeURIComponent(e.addPrdNo || 'null')}/${encodeURIComponent(e.dlvNo)}`
        );
        const r = resultOf(xml);
        if (r.code === null || r.code === '0' || r.code === '1' || r.code === '100' || r.code === '200') ok.push(it.itemKey);
        else failed.push({ itemKey: it.itemKey, message: `${r.text} (${r.code})` });
      } catch (err) {
        failed.push({ itemKey: it.itemKey, message: err.message });
      }
    }
    return { ok, failed };
  },

  // 발송처리 (배송번호 단위)
  async dispatch(ctx, order, items, { courierKey, trackingNo }) {
    const code = courierCode(courierKey, 'elevenst');
    if (!code) throw new Error('이 택배사는 11번가 코드가 없습니다. 택배사를 다시 선택하거나 직접 코드를 입력해주세요.');
    const dlvNos = [...new Set(items.map((i) => i.extra?.dlvNo).filter(Boolean))];
    const okDlv = new Set();
    const failMsg = new Map();
    for (const dlvNo of dlvNos) {
      try {
        const xml = await api(
          ctx,
          `/ordservices/reqdelivery/${kstCompact(new Date())}/01/${encodeURIComponent(code)}/${encodeURIComponent(
            String(trackingNo).trim()
          )}/${encodeURIComponent(dlvNo)}`
        );
        const r = resultOf(xml);
        if (r.code === null || r.code === '0' || r.code === '1' || r.code === '100' || r.code === '200') okDlv.add(dlvNo);
        else failMsg.set(dlvNo, `${r.text} (${r.code})`);
      } catch (err) {
        failMsg.set(dlvNo, err.message);
      }
    }
    return {
      ok: items.filter((i) => okDlv.has(i.extra?.dlvNo)).map((i) => i.itemKey),
      failed: items.filter((i) => !okDlv.has(i.extra?.dlvNo)).map((i) => ({ itemKey: i.itemKey, message: failMsg.get(i.extra?.dlvNo) || '발송처리 실패' })),
    };
  },

  _internal: {
    claimInfoOf,
    blockConclusion,
    weekWindows,
    collapse, parseList, parseFlat, resultOf, normalizeOrder },
};
