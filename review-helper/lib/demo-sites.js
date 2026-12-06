// 체험(데모)과 자동 테스트에 쓰는 "가짜 쇼핑몰" 페이지.
// 실제 네이버가 아니라 이 PC 안에서만 뜨는 연습용 페이지이고, 구조만 비슷하게 흉내 낸다.
// 실제 화면 구조는 모르고 바뀌기도 하므로, 여러 가지 흔한 모양을 골고루 만들어 둔다.
//  - /naver/...      : 주문 목록의 [리뷰쓰기] → 새 창(팝업)으로 작성 화면, 별점 버튼에 aria-label, [더보기]
//  - /naver/store/...: 주문 목록의 [리뷰 작성하기] 링크 → 같은 탭 이동, 글자 없는 별 5개, 필수 설문, 한줄요약, 사진 1장씩
//  - /odd/...        : 화면 위 작성창, 캔버스로 그린 별점 (자동으로 못 누름 → 직접 마무리 흐름 확인용)
//  - /naver/plain    : 리뷰 쓰기 버튼이 없는 화면 (못 찾았을 때 진단 문구 확인용)
//  - /m/naver/...    : 아이폰 스크립트 시험용 모바일 결제내역 (demo-mobile.js)
import http from 'node:http';
import { MOBILE_ITEMS, handleMobile } from './demo-mobile.js';

const ITEMS = {
  naver: [
    { id: 'n1', store: '햇살농장', name: '[무료배송] 국내산 햇 꿀고구마 3kg 한입 사이즈', option: '중량: 3kg / 1개', price: '15,900원', date: '2026.11.28.', color: '#c9773f', glyph: '고' },
    { id: 'n2', store: '사운드랩', name: '무선 블루투스 이어폰 노이즈캔슬링 화이트', option: '색상: 화이트 / 1개', price: '39,800원', date: '2026.11.25.', color: '#7f97a8', glyph: '이' },
    { id: 'n3', store: '포근침구', name: '극세사 겨울 차렵이불 퀸', option: '사이즈: 퀸 / 그레이', price: '45,000원', date: '2026.11.10.', color: '#9a8cb6', glyph: '불', reviewed: true },
    { id: 'n4', store: '데일리홈', name: '스테인리스 텀블러 600ml 보온보냉', option: '색상: 블랙 / 1개', price: '12,800원', date: '2026.10.30.', color: '#4f5d63', glyph: '텀', more: true, kind: '한달사용 리뷰쓰기' },
  ],
  store: [
    { id: 's1', order: '2026113012345678', orderDate: '2026. 11. 30', name: '무농약 양배추 1통', price: '1개 · 2,980원', arrival: '구매확정 12/2(화)', color: '#79ad62', glyph: '양', survey: { q: '맛은 어떤가요?', opts: ['생각보다 맛있어요', '적당해요', '생각보다 별로예요'] } },
    { id: 's2', order: '2026113012345678', orderDate: '2026. 11. 30', name: '수분 가득 물티슈 캡형 100매, 10팩', price: '1개 · 12,900원', arrival: '구매확정 12/2(화)', color: '#5aa9cf', glyph: '물', survey: { q: '두께는 어떤가요?', opts: ['두꺼워요', '적당해요', '얇아요'] } },
    { id: 's3', order: '2026111800000001', orderDate: '2026. 11. 18', name: '논슬립 옷걸이 50개 세트', price: '1개 · 9,990원', arrival: '구매확정 11/20(목)', color: '#cf9d9d', glyph: '옷', reviewed: true },
  ],
  odd: [
    { id: 'o1', name: '손잡이 접이식 장바구니 대형', option: '색상: 네이비', color: '#3d5a80', glyph: '장' },
  ],
};

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function svgImage(item) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160" viewBox="0 0 160 160"><rect width="160" height="160" fill="${item.color}"/><text x="80" y="104" font-size="72" text-anchor="middle" fill="#fff" font-family="sans-serif">${esc(item.glyph)}</text></svg>`;
}

const page = (title, body, style = '') => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:system-ui,-apple-system,'Malgun Gothic',sans-serif;margin:0;background:#f4f5f7;color:#222}header.fake{background:#333;color:#fff;padding:10px 16px;font-size:14px}header.fake b{font-size:16px}main{max-width:860px;margin:0 auto;padding:16px}button,a.btn{font:inherit;cursor:pointer}.demo-note{font-size:12px;color:#888;margin:6px 0 14px}${style}</style></head>
<body>${body}</body></html>`;

function naverOrders(state) {
  const rows = ITEMS.naver.map((it) => {
    const reviewed = it.reviewed || state.reviewed.has(it.id);
    const btn = reviewed
      ? '<button type="button" class="btn_sub">리뷰보기</button>'
      : `<button type="button" class="btn_review" onclick="openReview('${it.id}')">${esc(it.kind || '리뷰쓰기')} <em class="point">최대 150원</em></button>`;
    return `<li class="order_item${it.more ? ' more_item' : ''}"${it.more ? ' hidden' : ''}>
      <div class="order_head"><span class="store">${esc(it.store)}</span><span class="date">${esc(it.date)} 결제</span></div>
      <div class="product"><img src="/img/${it.id}.svg" alt="${esc(it.name)}" width="84" height="84">
        <div class="info"><span class="status">구매확정완료</span><a class="product_name" href="#">${esc(it.name)}</a><p class="option">${esc(it.option)}</p><p class="price">${esc(it.price)}</p></div></div>
      <div class="btn_area">${btn}<button type="button" class="btn_sub">재구매</button><button type="button" class="btn_sub">배송조회</button></div></li>`;
  }).join('');
  return page('주문내역 (체험용 가짜 페이지)', `<header class="fake"><b>N 페이 (체험용 가짜 페이지)</b> · 주문내역</header><main>
    <p class="demo-note">리뷰 도우미 체험용으로 이 PC에서만 열리는 가짜 페이지예요.</p>
    <ul class="order_list">${rows}</ul><button type="button" class="btn_more" onclick="document.querySelectorAll('.more_item').forEach(e=>e.hidden=false);this.remove()">더보기</button></main>
    <script>function openReview(id){window.open('/naver/review/write?item='+id,'reviewWrite','width=600,height=900')}</script>`,
  `.order_list{list-style:none;padding:0;margin:0}.order_item{background:#fff;border-radius:10px;padding:14px;margin-bottom:12px}.order_head{font-size:13px;color:#666;display:flex;gap:10px;margin-bottom:8px}.product{display:flex;gap:12px}.product img{border-radius:8px}.info{display:flex;flex-direction:column;gap:3px}.status{font-size:12px;color:#03a94d;font-weight:700}.product_name{color:#222;text-decoration:none;font-weight:600}.option,.price{margin:0;font-size:13px;color:#666}.btn_area{display:flex;gap:6px;margin-top:10px}.btn_review{background:#03c75a;color:#fff;border:0;border-radius:6px;padding:8px 12px}.point{font-style:normal;font-size:11px;opacity:.85}.btn_sub{background:#fff;border:1px solid #ddd;border-radius:6px;padding:8px 12px}.btn_more{width:100%;padding:12px;border:1px solid #ddd;background:#fff;border-radius:8px}`);
}

function naverWrite(item) {
  const stars = [1, 2, 3, 4, 5].map((n) => `<button type="button" class="star_btn" aria-label="별점 ${n}점"><svg width="34" height="34" viewBox="0 0 24 24"><path d="M12 2l3 7h7l-5.5 4.5 2 7.5-6.5-4.5-6.5 4.5 2-7.5L2 9h7z"/></svg></button>`).join('');
  return page('리뷰 쓰기 (체험용)', `<main class="write">
    <h1>리뷰 쓰기</h1>
    <div class="prod"><img src="/img/${item.id}.svg" width="56" height="56" alt=""><div><b>${esc(item.name)}</b><p>${esc(item.option)}</p></div></div>
    <div class="star_area"><p class="q">상품은 만족하셨나요?</p><div class="stars">${stars}</div><p class="star_txt">별점을 선택해 주세요</p></div>
    <div class="text_area"><textarea id="content" placeholder="다른 구매자에게 도움이 되도록 솔직한 리뷰를 남겨주세요."></textarea>
      <div class="cnt"><span id="cnt">0</span>/5,000</div><p class="guide">최소 10자 이상 작성해 주세요.</p></div>
    <div class="photo_area"><label for="photo" class="btn_photo">사진/동영상 첨부하기</label><input type="file" id="photo" accept="image/*" multiple style="display:none">
      <div id="thumbs"></div><p class="guide">사진은 최대 10장까지 첨부할 수 있어요.</p></div>
    <div class="bottom"><button type="button" class="btn_cancel" onclick="window.close()">취소</button><button type="button" id="submit" class="btn_submit">등록</button></div>
  </main>
  <script>
  const item=${JSON.stringify(item.id)};let rating=0;const labels=['','별로예요','그저 그래요','보통이에요','좋아요','최고예요'];
  const stars=[...document.querySelectorAll('.star_btn')];
  stars.forEach((b,i)=>b.addEventListener('click',()=>{rating=i+1;stars.forEach((s,j)=>s.classList.toggle('on',j<=i));document.querySelector('.star_txt').textContent=labels[rating];}));
  const ta=document.getElementById('content');ta.addEventListener('input',()=>{document.getElementById('cnt').textContent=ta.value.length});
  const files=[];document.getElementById('photo').addEventListener('change',e=>{for(const f of e.target.files){files.push({name:f.name,size:f.size,type:f.type});const img=document.createElement('img');img.src=URL.createObjectURL(f);img.className='thumb';document.getElementById('thumbs').appendChild(img);}e.target.value='';});
  document.getElementById('submit').addEventListener('click',async()=>{
    if(!rating){alert('별점을 선택해주세요.');return;}
    if(ta.value.trim().length<10){alert('리뷰는 최소 10자 이상 작성해주세요.');return;}
    if(!confirm('리뷰를 등록하시겠습니까?'))return;
    await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({site:'naver',item,rating,content:ta.value,photos:files})});
    alert('리뷰가 등록되었습니다. 감사합니다.');window.close();
  });
  </script>`,
  `.write{background:#fff;min-height:100vh;max-width:none}.prod{display:flex;gap:10px;align-items:center}.prod p{margin:2px 0;color:#777;font-size:13px}.star_area{text-align:center;margin:18px 0}.q{font-weight:700}.star_btn{background:none;border:0;padding:2px}.star_btn svg{fill:#ddd}.star_btn.on svg{fill:#03c75a}.star_txt{color:#666;font-size:14px}textarea{width:100%;height:180px;box-sizing:border-box;padding:12px;border:1px solid #ddd;border-radius:8px;font:inherit}.cnt{text-align:right;font-size:12px;color:#999}.guide{font-size:12px;color:#999;margin:4px 0}.btn_photo{display:inline-block;border:1px solid #03c75a;color:#03c75a;padding:8px 12px;border-radius:6px;cursor:pointer}.thumb{width:64px;height:64px;object-fit:cover;margin:6px 6px 0 0;border-radius:6px}.bottom{display:flex;gap:8px;margin-top:18px}.bottom button{flex:1;padding:14px;border-radius:8px;border:1px solid #ddd;background:#fff}.btn_submit{background:#03c75a!important;color:#fff;border:0!important}`);
}

function storeOrders(state) {
  const groups = new Map();
  for (const it of ITEMS.store) {
    if (!groups.has(it.order)) groups.set(it.order, []);
    groups.get(it.order).push(it);
  }
  const html = [...groups.entries()].map(([order, list]) => `<section class="order-group">
    <div class="order-head"><b>${esc(list[0].orderDate)} 주문</b><span class="order-no">주문번호 ${esc(order)}</span><a href="#" class="detail">주문 상세보기</a></div>
    ${list.map((it) => {
      const reviewed = it.reviewed || state.reviewed.has(it.id);
      const btn = reviewed ? '<a class="btn btn-line" href="#">리뷰 보기</a>' : `<a class="btn btn-review" href="/naver/store/review/write?item=${it.id}">리뷰 작성하기</a>`;
      return `<div class="order-item"><img src="/img/${it.id}.svg" width="72" height="72" alt="">
        <div class="item-info"><div class="arrival">${esc(it.arrival)}</div><a class="item-name" href="#">${esc(it.name)}</a><div class="item-price">${esc(it.price)}</div></div>
        <div class="item-actions"><a class="btn btn-line" href="#">배송조회</a><a class="btn btn-line" href="#">교환, 반품 신청</a>${btn}</div></div>`;
    }).join('')}
  </section>`).join('');
  return page('주문목록 (체험용 가짜 페이지)', `<header class="fake"><b>N 스토어 (체험용 가짜 페이지)</b> · 주문목록</header><main><p class="demo-note">리뷰 도우미 체험용으로 이 PC에서만 열리는 가짜 페이지예요.</p>${html}</main>`,
    `.order-group{background:#fff;border:1px solid #e5e5e5;margin-bottom:14px}.order-head{display:flex;gap:12px;align-items:center;padding:12px 14px;border-bottom:1px solid #eee}.order-no{color:#888;font-size:13px}.detail{margin-left:auto;font-size:13px;color:#346aff}.order-item{display:flex;gap:12px;padding:14px;align-items:center;border-bottom:1px solid #f2f2f2}.item-info{flex:1;display:flex;flex-direction:column;gap:4px}.arrival{font-weight:700;color:#00891a}.item-name{color:#111;text-decoration:none}.item-price{color:#555;font-size:14px}.item-actions{display:flex;flex-direction:column;gap:6px;width:150px}.btn{display:block;text-align:center;padding:8px;border:1px solid #ccc;color:#333;text-decoration:none;font-size:13px}.btn-review{border-color:#346aff;color:#346aff;font-weight:700}`);
}

function storeWrite(item) {
  const spans = [1, 2, 3, 4, 5].map(() => '<span class="star-icon" style="color:#dddddd">★</span>').join('');
  const s = item.survey;
  const survey = s ? `<section class="survey-item"><h4>${esc(s.q)} <em class="req">(필수)</em></h4><div class="opts">${s.opts.map((o, i) => `<label><input type="radio" name="survey_1" value="${i + 1}"> ${esc(o)}</label>`).join('')}</div><p class="err" hidden>필수 항목을 선택해 주세요.</p></section>` : '';
  return page('상품 리뷰 작성 (체험용)', `<header class="fake"><b>N 스토어 (체험용 가짜 페이지)</b> · 리뷰 작성</header><main class="review-write">
    <div class="product"><img src="/img/${item.id}.svg" width="60" height="60" alt=""><div class="name">${esc(item.name)}</div></div>
    <section><h3>상품은 만족하셨나요?</h3><div class="rating-stars">${spans}</div><div class="rating-text"></div></section>
    ${survey}
    <section><h3>상세리뷰</h3><textarea name="review_content" rows="8" placeholder="다른 고객님에게 도움이 되도록 상품에 대한 솔직한 평가를 남겨주세요."></textarea><p class="guide">최소 10자 이상 입력해주세요</p></section>
    <section><h3>한줄요약</h3><input type="text" name="headline" placeholder="한줄 요약을 입력해주세요" maxlength="30"></section>
    <section><h3>사진첨부</h3><button type="button" class="btn-photo" onclick="document.getElementById('fileInput').click()">사진 첨부하기</button>
      <input type="file" id="fileInput" accept="image/*" style="position:absolute;left:-9999px"><ul class="thumbs" id="thumbs"></ul><p class="guide">사진은 최대 5장까지 첨부할 수 있어요</p></section>
    <div class="actions"><button type="button" class="btn-cancel" onclick="history.back()">취소하기</button><button type="button" class="btn-submit">등록하기</button></div>
  </main>
  <script>
  const item=${JSON.stringify(item.id)};let rating=0;const labels=['','별로예요','그냥 그래요','보통이에요','좋아요','최고예요'];
  const spans=[...document.querySelectorAll('.star-icon')];
  spans.forEach((sp,i)=>sp.addEventListener('click',()=>{rating=i+1;spans.forEach((x,j)=>{x.style.color=j<=i?'#f5a623':'#dddddd'});document.querySelector('.rating-text').textContent=labels[rating];}));
  const photos=[];document.getElementById('fileInput').addEventListener('change',e=>{const f=e.target.files[0];if(!f)return;if(photos.length>=5){alert('사진은 최대 5장까지 첨부할 수 있어요');return;}photos.push({name:f.name,size:f.size,type:f.type});const li=document.createElement('li');const img=document.createElement('img');img.src=URL.createObjectURL(f);li.appendChild(img);document.getElementById('thumbs').appendChild(li);e.target.value='';});
  document.querySelector('.btn-submit').addEventListener('click',async()=>{
    document.querySelectorAll('.err').forEach(e=>e.hidden=true);
    if(!rating){alert('별점을 선택해주세요.');return;}
    const missing=[...document.querySelectorAll('.survey-item')].filter(s=>!s.querySelector('input:checked'));
    if(missing.length){missing.forEach(s=>s.querySelector('.err').hidden=false);return;}
    const content=document.querySelector('textarea').value;
    if(content.trim().length<10){alert('상세리뷰를 10자 이상 입력해주세요.');return;}
    const answer=(document.querySelector('.survey-item input:checked')||{}).parentElement;
    await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({site:'store',item,rating,content,summary:document.querySelector('input[name=headline]').value,answers:answer?[answer.textContent.trim()]:[],photos})});
    location.href='/naver/store/review/done?item='+item;
  });
  </script>`,
  `.review-write{background:#fff;border:1px solid #e5e5e5}.product{display:flex;gap:10px;align-items:center;padding-bottom:12px;border-bottom:1px solid #eee}section{padding:12px 0;border-bottom:1px solid #f0f0f0}h3,h4{margin:0 0 8px}.req{color:#e52528;font-style:normal;font-size:12px}.rating-stars span{font-size:34px;cursor:pointer;padding:0 2px}.rating-text{color:#666;font-size:14px;min-height:18px}.opts{display:flex;gap:14px;flex-wrap:wrap}.err{color:#e52528;font-size:13px;margin:6px 0 0}textarea{width:100%;box-sizing:border-box;padding:10px;font:inherit;border:1px solid #ccc}input[type=text]{width:100%;box-sizing:border-box;padding:10px;font:inherit;border:1px solid #ccc}.guide{font-size:12px;color:#999;margin:4px 0}.btn-photo{padding:8px 14px;border:1px solid #346aff;color:#346aff;background:#fff}.thumbs{list-style:none;padding:0;display:flex;gap:6px}.thumbs img{width:64px;height:64px;object-fit:cover}.actions{display:flex;gap:8px;padding-top:14px}.actions button{flex:1;padding:14px;border:1px solid #ccc;background:#fff}.btn-submit{background:#346aff!important;color:#fff;border:0!important}`);
}

function oddOrders(state) {
  const it = ITEMS.odd[0];
  const reviewed = state.reviewed.has(it.id);
  return page('구매 목록 (체험용)', `<main><h1>구매 목록</h1><div class="card"><img src="/img/${it.id}.svg" width="70" height="70" alt=""><div><b class="title">${esc(it.name)}</b><p>${esc(it.option)}</p></div>
    ${reviewed ? '<span>리뷰 작성 완료</span>' : '<span class="act" role="button" tabindex="0" onclick="openLayer()">리뷰 작성</span>'}</div>
    <div id="layer" class="layer" hidden><div class="box"><h2>후기 남기기</h2><canvas id="stars" width="170" height="34"></canvas>
      <textarea id="t" placeholder="후기를 남겨주세요"></textarea><button type="button" onclick="closeLayer()">닫기</button><button type="button" id="go">등록</button></div></div></main>
  <script>
  let rating=0;const cv=document.getElementById('stars');const cx=cv.getContext('2d');
  function draw(){cx.clearRect(0,0,170,34);for(let i=0;i<5;i++){cx.fillStyle=i<rating?'#e9a100':'#ccc';cx.fillText('★',i*34+6,26);}}
  cx.font='28px sans-serif';draw();cv.addEventListener('click',e=>{rating=Math.min(5,Math.floor(e.offsetX/34)+1);draw();});
  function openLayer(){document.getElementById('layer').hidden=false}function closeLayer(){document.getElementById('layer').hidden=true}
  document.getElementById('go').addEventListener('click',async()=>{
    if(!rating){alert('별점을 선택해주세요.');return;}
    const content=document.getElementById('t').value;if(content.trim().length<5){alert('후기를 입력해주세요.');return;}
    await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({site:'odd',item:'o1',rating,content,photos:[]})});
    alert('후기가 등록되었습니다.');location.reload();
  });
  </script>`,
  `.card{display:flex;gap:12px;align-items:center;background:#fff;padding:14px;border-radius:8px}.card div{flex:1}.act{border:1px solid #333;padding:8px 12px;border-radius:6px;cursor:pointer}.layer{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:center;justify-content:center}.layer[hidden]{display:none}.box{background:#fff;padding:20px;border-radius:12px;width:420px}.box textarea{display:block;width:100%;height:120px;margin:10px 0;box-sizing:border-box}`);
}

// 리뷰 쓰기 버튼을 못 찾는 화면 (테스트용): '리뷰쓰기'는 누를 수 없는 글자로만 있고, 기간이 지난 상품과 '리뷰 관리' 링크가 있다.
// 이런 화면에서는 오류 문구에 진단(어떤 화면에서 '리뷰' 글자를 왜 버튼으로 안 봤는지)이 붙어야 한다.
function naverPlain() {
  return page('구매내역 (체험용)', `<main><h1>구매내역</h1>
    <p>최근 6개월 동안 구매한 상품이에요. 배송이 끝난 상품은 구매확정을 눌러 주세요.</p>
    <div class="row"><b>무선 충전기 15W</b> <div class="label">리뷰쓰기</div></div>
    <div class="row"><b>USB-C 케이블 1m</b> <span>리뷰작성 기간이 지났어요</span></div>
    <p><a href="#">리뷰 관리</a></p></main>`, '.row{background:#fff;padding:12px;border-radius:8px;margin-bottom:8px}.label{color:#999}');
}

function loginPage(site) {
  return page('로그인 (체험용)', `<main><h1>로그인 (체험용 가짜 페이지)</h1><form method="post" action="/${site}/login"><p><input name="id" placeholder="아이디"></p><p><input type="password" name="pw" placeholder="비밀번호"></p><button>로그인</button></form></main>`);
}

/**
 * @param {{port?:number, requireLogin?:{naver?:boolean}}} opts
 */
export function startDemoSites({ port = 0, requireLogin = {} } = {}) {
  const state = {
    received: [],
    reviewed: new Set(),
    loggedIn: { naver: !requireLogin.naver, odd: true },
  };
  const send = (res, status, body, type = 'text/html; charset=utf-8') => {
    res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    res.end(body);
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const item = (site) => ITEMS[site].find((i) => i.id === url.searchParams.get('item'));
    const m = p.match(/^\/img\/([a-z]\d)\.svg$/);
    if (m) {
      const it = [...ITEMS.naver, ...ITEMS.store, ...ITEMS.odd, ...MOBILE_ITEMS].find((i) => i.id === m[1]);
      return it ? send(res, 200, svgImage(it), 'image/svg+xml') : send(res, 404, 'not found');
    }
    const login = p.match(/^\/(naver)\/login$/);
    if (login) {
      if (req.method === 'POST') {
        state.loggedIn[login[1]] = true;
        res.writeHead(302, { Location: `/${login[1]}/orders` });
        return res.end();
      }
      return send(res, 200, loginPage(login[1]));
    }
    const site = (p.match(/^\/(naver|odd)\//) || [])[1];
    if (site && !state.loggedIn[site] && !p.startsWith(`/${site}/login`)) {
      res.writeHead(302, { Location: `/${site}/login` });
      return res.end();
    }
    if (p === '/naver/orders') return send(res, 200, naverOrders(state));
    if (p === '/naver/plain') return send(res, 200, naverPlain());
    if (p === '/naver/review/write' && item('naver')) return send(res, 200, naverWrite(item('naver')));
    if (p === '/naver/store/orders') return send(res, 200, storeOrders(state));
    if (p === '/naver/store/review/write' && item('store')) return send(res, 200, storeWrite(item('store')));
    if (p === '/naver/store/review/done') return send(res, 200, page('리뷰 등록 완료', '<main><h1>리뷰가 등록되었습니다.</h1><p>소중한 리뷰 감사합니다.</p><a href="/naver/store/orders">주문목록으로</a></main>'));
    if (p === '/odd/orders') return send(res, 200, oddOrders(state));
    if (p.startsWith('/m/naver/') && handleMobile(url, state, (status, body) => send(res, status, body))) return undefined;
    if (p === '/api/review' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
      req.on('end', () => {
        try {
          const r = JSON.parse(body);
          state.received.push({ ...r, at: Date.now() });
          state.reviewed.add(r.item);
          send(res, 200, '{"ok":true}', 'application/json');
        } catch {
          send(res, 400, '{"ok":false}', 'application/json');
        }
      });
      return undefined;
    }
    return send(res, 404, page('없는 페이지', '<main><h1>페이지를 찾을 수 없습니다.</h1></main>'));
  });

  return new Promise((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      const { port: actual } = server.address();
      resolve({
        url: `http://127.0.0.1:${actual}`,
        state,
        setLoggedIn(site, v) { state.loggedIn[site] = v; },
        reset() { state.received.length = 0; state.reviewed.clear(); },
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
