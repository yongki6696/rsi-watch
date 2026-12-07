// 아이폰 스크립트(Userscripts) 시험용 "가짜 네이버 모바일" 화면. 실제 네이버가 아니라 이 PC 안에서만 뜬다.
// 실제 화면 구조는 모르므로, 리뷰 작성 화면이 뜨는 흔한 방식 네 가지를 흉내 낸다.
//   /m/naver/history?mode=page   [리뷰쓰기] 링크 → 같은 탭에서 작성 화면 → 등록하면 완료 화면 (텀블러는 [더보기] 뒤에 숨어 있음)
//   /m/naver/history?mode=popup  [리뷰쓰기] → 새 창(window.open) → 등록할지 묻고(confirm), 알림 뒤 창이 닫힘 (목록은 그대로)
//   /m/naver/history?mode=modal  [리뷰쓰기] → 목록 위 창: 별점부터 고르면 별이 다시 그려지고 글칸이 나옴 → 등록하면 창이 닫히고 알림
//   /m/naver/history?mode=frame  [리뷰쓰기] → 목록 위 창 안의 안쪽 창(iframe) 작성 화면, 별점은 라디오 버튼
// 이어폰(m2)·맨투맨(m6)은 사이트가 묻는 필수 질문(착용감·사이즈)이 있다. 빠진 칸은 알림창 대신 화면 안 빨간 글로 알려 준다.
// 적립 포인트: 이어폰 작성 화면에는 '텍스트 리뷰 50원' 안내가, 고구마를 올린 뒤 완료 화면에는 '50원이 적립될 예정이에요'가 나온다.
// 목록 모양 (list=)
//   없음      위 네 상품. page 모드에서는 텀블러가 [더보기] 뒤에 숨어 있다
//   scroll    일곱 상품, 끝까지 내리면 더 나온다 (처음 4개)
//   pages     일곱 상품, 페이지 번호(1 2 3 4 다음) · 주소의 p=로 페이지가 바뀐다 (한 페이지 2개)
//   spapages  일곱 상품, 페이지 번호 · 주소는 그대로이고 화면만 다시 그린다
//             start=3 처음부터 3페이지를 보여 준다 · latepager=1 페이지 번호는 화면을 내려야 그린다 (늦게 뜨는 페이지 번호)
//   realpages 실제 네이버페이처럼 주소는 그대로, 한 페이지에 한 상품(일곱 페이지). 번호는 다섯 개씩 보이고 앞뒤에 글자도 이름표도 없는
//             화살표 단추. 지금 페이지는 글자 굵기·색으로만 보인다 (curstyle=none이면 그것도 없어서 누른 번호로만 안다)
//             clickmode=pointer 번호가 click에는 반응하지 않고 손가락을 뗄 때(pointerup)만 넘어간다 · clickmode=touch 터치(touchend)만
//             clickmode=none 번호를 눌러도 아무 일도 없다 (넘어가지 않는 페이지 번호) · start=3 처음부터 3페이지를 보여 준다
//   realmore  실제 네이버페이 결제내역(v1.3.6 진단)처럼 페이지 번호 없이 목록 아래 [더보기]로 3개씩 더 불러온다.
//             화면 전체가 아니라 안쪽 칸(#app)이 스크롤되고 상품 카드는 li가 아닌 div. 맨 위 메뉴 단추와 카드마다 있는 점 세 개 단추는
//             글자 없이 '더보기'라는 숨은 이름표만 있다. 위쪽 혜택 배너에 이름표만 있는 이전·다음 화살표 (칸 class에 paging)
//             moreev=pointer [더보기]가 손가락을 뗄 때(pointerup)만 반응 · moreev=none 눌러도 아무 일도 없다
//             inf=1 [더보기] 없이 안쪽 칸을 끝까지 내리면 더 나온다
// ticker=1   목록 위에 0.7초마다 바뀌는 '실시간 혜택' 글자 (목록 밖 글자가 바뀌어도 페이지가 넘어간 것으로 치면 안 된다)
// pre=m1,m2  그 상품들은 이미 리뷰를 쓴 것처럼 보인다 (앞쪽 페이지는 다 써서 리뷰쓰기 버튼이 없는 결제내역)
// fakepager=1 목록 위에 페이지 번호처럼 생긴 이벤트 배너 번호(1~5, 지금 것은 굵게). 누르면 배너 글만 바뀌고 목록은 그대로
// 그 밖에: slow=1 목록을 1.8초 늦게 그린다 · flaky=m4 두 번째로 목록을 그릴 때만 그 상품이 빠진다 (다시 해 보기 시험)
//   label=mix 실제 네이버페이 결제내역처럼 상품 하나 건너 버튼 글자가 '리뷰쓰고 최대+150원'(텀블러는 '한달리뷰쓰고 최대 +300원'), 옆 버튼은 '다시 담기'
// 작성 화면 form=scale: 실제 네이버 화장품 리뷰처럼 동그라미 세 개(○─○─○)로 고르는 질문 여럿 (아래 SCALE_QS)
// page 모드의 등록 완료 화면에는 '다른 상품도 리뷰를 남겨 주세요'(이어폰 리뷰쓰기)가 나온다 (목록이 아닌데 리뷰쓰기 버튼이 있는 화면)

export const MOBILE_ITEMS = [
  { id: 'm1', name: '[무료배송] 국내산 햇 꿀고구마 3kg 한입 사이즈', option: '중량: 3kg / 1개', price: '15,900원', date: '11.28.', color: '#c9773f', glyph: '고' },
  { id: 'm2', name: '무선 블루투스 이어폰 노이즈캔슬링 화이트', option: '색상: 화이트 / 1개', price: '39,800원', date: '11.25.', color: '#7f97a8', glyph: '이', question: { q: '착용감은 어떤가요?', opts: ['편해요', '보통이에요', '불편해요'] }, guide: '포토/동영상 리뷰 150원 · 텍스트 리뷰 50원 적립' },
  { id: 'm3', name: '극세사 겨울 차렵이불 퀸', option: '사이즈: 퀸 / 그레이', price: '45,000원', date: '11.10.', color: '#9a8cb6', glyph: '불', reviewed: true },
  { id: 'm4', name: '스테인리스 텀블러 600ml 보온보냉', option: '색상: 블랙 / 1개', price: '12,800원', date: '10.30.', color: '#4f5d63', glyph: '텀', more: true },
  // 아래 셋은 목록이 긴 화면(list=scroll·pages·spapages)에만 나온다
  { id: 'm5', name: '유기농 바나나 1.5kg 필리핀산', option: '중량: 1.5kg / 1송이', price: '6,900원', date: '10.21.', color: '#d9b92e', glyph: '바', extra: true },
  { id: 'm6', name: '남성 기모 맨투맨 오버핏 그레이 L', option: '사이즈: L / 그레이', price: '29,000원', date: '10.12.', color: '#8a8f99', glyph: '맨', extra: true, question: { q: '사이즈는 어떤가요?', opts: ['작아요', '잘 맞아요', '커요'] } },
  { id: 'm7', name: '프리미엄 원두커피 1kg 다크로스트', option: '분쇄: 홀빈 / 1개', price: '24,500원', date: '10.03.', color: '#6b4a32', glyph: '커', extra: true },
];

const MODES = ['page', 'popup', 'modal', 'frame'];
const LISTS = ['scroll', 'pages', 'spapages', 'realpages', 'realmore'];
const PAGE_SIZE = 2;
const SCROLL_BATCH = 4;
const LABELS = ['', '별로예요', '그저 그래요', '보통이에요', '좋아요', '최고예요'];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const page = (title, body, style = '') => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${esc(title)}</title>
<style>body{font-family:-apple-system,system-ui,'Apple SD Gothic Neo',sans-serif;margin:0;background:#f2f3f5;color:#222;font-size:15px}
.top{position:sticky;top:0;background:#fff;border-bottom:1px solid #e5e5e5;padding:12px 16px;font-weight:700;z-index:5}.top small{font-weight:400;color:#999;margin-left:6px}
.btn{display:inline-block;font:inherit;font-size:14px;padding:8px 12px;border-radius:6px;border:1px solid #ddd;background:#fff;color:#333;text-decoration:none;cursor:pointer}
.btn.review{border-color:#03c75a;color:#03a94d;font-weight:700}
.err{color:#e52528;font-size:13px;margin:6px 0 0}.err[hidden]{display:none}
.toast{position:fixed;left:50%;bottom:40px;transform:translateX(-50%);background:rgba(0,0,0,.8);color:#fff;padding:10px 16px;border-radius:8px;font-size:14px;z-index:20}
${style}</style></head><body>${body}</body></html>`;

const POINTS = ['+150원', '+1,000원', '+1,150원'];

/**
 * mix: 실제 네이버페이 결제내역처럼 상품 하나 건너 '리뷰쓰고 최대+150원'(글자가 안쪽 칸 둘로 나뉨), 옆 버튼은 '다시 담기'.
 * 텀블러(m4)는 산 지 한 달이 지난 상품처럼 '한달리뷰쓰고 최대 +300원'.
 */
function listItem(it, state, mode, useMore, mix, pre) {
  const reviewed = it.reviewed || state.reviewed.has(it.id) || pre.has(it.id);
  const idx = MOBILE_ITEMS.indexOf(it);
  const label = !mix || idx % 2 === 0 ? '리뷰쓰기'
    : it.id === 'm4' ? '<span class="act_text"><span class="act_main">한달리뷰쓰고 최대</span><em class="act_point">+300원</em></span>'
      : `<span class="act_text"><span class="act_main">리뷰쓰고 최대</span><em class="act_point">${POINTS[Math.floor(idx / 2) % POINTS.length]}</em></span>`;
  let btn;
  if (reviewed) btn = '<button type="button" class="btn">리뷰보기</button>';
  else if (mode === 'page') btn = `<a class="btn review" href="/m/naver/review/write?item=${it.id}&amp;mode=page">${label}</a>`;
  else btn = `<button type="button" class="btn review" data-item="${it.id}">${label}</button>`;
  const hidden = it.more && useMore;
  return `<li class="pay_item${hidden ? ' more' : ''}"${hidden ? ' hidden' : ''} data-id="${it.id}">
    <div class="pay_date">${esc(it.date)} 결제 · <span class="state">구매확정</span></div>
    <div class="goods"><img src="/img/${it.id}.svg" alt="" width="64" height="64"><div class="goods_info"><strong class="goods_name">${esc(it.name)}</strong><p class="goods_opt">${esc(it.option)}</p><p class="goods_price">${esc(it.price)}</p></div></div>
    <div class="btns">${btn}<button type="button" class="btn">${mix ? '다시 담기' : '재구매'}</button></div></li>`;
}

const LIST_SCRIPT = {
  page: '',
  popup: `document.addEventListener('click',(e)=>{const b=e.target.closest('.btn.review');if(!b)return;window.open('/m/naver/review/write?item='+b.dataset.item+'&mode=popup','_blank');});`,
  // 별점을 처음 고르면 창 전체를 다시 그린다 (별 요소가 새로 만들어진다). 그다음부터는 별 색만 바꾼다.
  modal: `const names=${JSON.stringify(Object.fromEntries(MOBILE_ITEMS.map((i) => [i.id, i.name])))};const labels=${JSON.stringify(LABELS)};
let cur=null,rating=0;const L=document.getElementById('layer');
function starsHtml(){return [1,2,3,4,5].map(n=>'<button type="button" class="star'+(n<=rating?' on':'')+'" aria-label="'+n+'점">★</button>').join('');}
function render(){if(!cur){L.hidden=true;L.innerHTML='';return;}L.hidden=false;
 L.innerHTML='<div class="sheet"><div class="sheet_head"><b>리뷰 쓰기</b><button type="button" class="close">닫기</button></div><p class="gname">'+names[cur]+'</p>'
 +'<p class="ask">상품은 만족하셨나요?</p><div class="stars">'+starsHtml()+'</div><p class="star_txt">'+(rating?labels[rating]:'별점을 선택해 주세요')+'</p>'
 +(rating?'<textarea id="txt" placeholder="상품에 대한 솔직한 리뷰를 남겨 주세요."></textarea><p class="err" id="err" hidden></p><button type="button" class="submit">등록</button>':'')+'</div>';}
function toast(t){const d=document.createElement('div');d.className='toast';d.textContent=t;document.body.appendChild(d);setTimeout(()=>d.remove(),2500);}
document.addEventListener('click',async(e)=>{
 const b=e.target.closest('.btn.review');if(b){cur=b.dataset.item;rating=0;render();return;}
 if(e.target.closest('#layer .close')){cur=null;render();return;}
 const s=e.target.closest('#layer .star');if(s){const n=[...L.querySelectorAll('.star')].indexOf(s)+1;const first=!rating;rating=n;if(first)render();else{L.querySelectorAll('.star').forEach((x,i)=>x.classList.toggle('on',i<n));L.querySelector('.star_txt').textContent=labels[n];}return;}
 if(e.target.closest('#layer .submit')){const t=document.getElementById('txt').value.trim();const err=document.getElementById('err');
  if(t.length<10){err.textContent='리뷰를 10자 이상 입력해 주세요.';err.hidden=false;return;}
  await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({site:'mobile',mode:'modal',item:cur,rating,content:t,answers:[]})});
  const li=document.querySelector('.pay_item[data-id="'+cur+'"] .btn.review');if(li){li.outerHTML='<button type="button" class="btn">리뷰보기</button>';}
  cur=null;render();toast('리뷰가 등록되었습니다.');}
});`,
  frame: `const L=document.getElementById('layer');
function toast(t){const d=document.createElement('div');d.className='toast';d.textContent=t;document.body.appendChild(d);setTimeout(()=>d.remove(),2500);}
document.addEventListener('click',(e)=>{
 const b=e.target.closest('.btn.review');if(b){L.hidden=false;L.innerHTML='<div class="sheet frame"><div class="sheet_head"><b>리뷰 쓰기</b><button type="button" class="close">닫기</button></div><iframe src="/m/naver/review/write?item='+b.dataset.item+'&mode=frame" title="리뷰 쓰기"></iframe></div>';return;}
 if(e.target.closest('#layer .close')){L.hidden=true;L.innerHTML='';}
});
window.addEventListener('message',(e)=>{if(!e.data||e.data.type!=='review-done')return;
 const li=document.querySelector('.pay_item[data-id="'+e.data.item+'"] .btn.review');if(li){li.outerHTML='<button type="button" class="btn">리뷰보기</button>';}
 setTimeout(()=>{L.hidden=true;L.innerHTML='';toast('리뷰가 등록되었습니다.');},1200);});`,
};

/** 목록 부분: list= 모양에 따라 [더보기]·끝까지 내리기·페이지 번호 */
function listPart(state, mode, url) {
  const list = LISTS.includes(url.searchParams.get('list')) ? url.searchParams.get('list') : '';
  let items = list ? MOBILE_ITEMS : MOBILE_ITEMS.filter((i) => !i.extra);
  const flaky = url.searchParams.get('flaky');
  if (flaky) {
    state.flakyRenders = (state.flakyRenders || 0) + 1;
    if (state.flakyRenders === 2) items = items.filter((i) => i.id !== flaky); // 이번에만 목록에서 빠진다
  }
  const useMore = !list && mode === 'page';
  const mix = url.searchParams.get('label') === 'mix';
  const pre = new Set((url.searchParams.get('pre') || '').split(',').filter(Boolean));
  const rows = items.map((it) => listItem(it, state, mode, useMore, mix, pre));
  if (list === 'realpages') {
    const plain = url.searchParams.get('curstyle') === 'none';
    const WIN = 5;
    const ev = { pointer: 'pointerup', touch: 'touchend', none: '' }[url.searchParams.get('clickmode')] ?? 'click';
    const start = Math.max(1, Number(url.searchParams.get('start')) || 1);
    return {
      html: '<ul class="pay_list" id="plist"></ul><div class="Pg_wrap__k3" id="paging"></div>',
      script: `const ROWS=${JSON.stringify(rows)};const PAGES=ROWS.length,WIN=${WIN},PLAIN=${plain};let cur=Math.min(PAGES,${start});const ul=document.getElementById('plist'),pg=document.getElementById('paging');
const ARROW='<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="#555" fill="none"/></svg>';
function rows(){ul.innerHTML=ROWS[cur-1];}
function pager(){const a=Math.floor((cur-1)/WIN)*WIN+1,b=Math.min(PAGES,a+WIN-1);let h='';
if(cur>1)h+='<button type="button" class="Pg_nav__a1" data-go="prev" style="transform:scaleX(-1)">'+ARROW+'</button>';
h+='<span class="Pg_list__q2">';for(let n=a;n<=b;n++)h+='<button type="button" class="Pg_num__x7" data-p="'+n+'"'+(n===cur&&!PLAIN?' style="font-weight:700;color:#03c75a"':'')+'>'+n+'</button>';h+='</span>';
if(cur<PAGES)h+='<button type="button" class="Pg_nav__a1" data-go="next">'+ARROW+'</button>';pg.innerHTML=h;}
const EV=${JSON.stringify(ev)};if(EV)pg.addEventListener(EV,(e)=>{const b=e.target.closest('button');if(!b)return;const n=b.dataset.go==='next'?cur+1:b.dataset.go==='prev'?cur-1:+b.dataset.p;
if(!n||n<1||n>PAGES||n===cur)return;cur=n;ul.innerHTML='<li class="pay_loading">불러오는 중…</li>';setTimeout(()=>{rows();pager();window.scrollTo(0,0);},500);});
rows();pager();`,
    };
  }
  if (list === 'pages') {
    const pages = Math.ceil(rows.length / PAGE_SIZE);
    const p = Math.min(pages, Math.max(1, Number(url.searchParams.get('p')) || 1));
    const link = (n) => { const u = new URL(url.href); u.searchParams.set('p', String(n)); return esc(u.pathname + u.search); };
    const nums = Array.from({ length: pages }, (_, i) => i + 1).map((n) => (n === p ? `<strong class="on">${n}</strong>` : `<a href="${link(n)}">${n}</a>`)).join('');
    return {
      html: `<ul class="pay_list">${rows.slice((p - 1) * PAGE_SIZE, p * PAGE_SIZE).join('')}</ul>
        <div class="paging">${p > 1 ? `<a class="pg_prev" href="${link(p - 1)}">이전</a>` : ''}${nums}${p < pages ? `<a class="pg_next" href="${link(p + 1)}">다음</a>` : ''}</div>`,
      script: '',
    };
  }
  if (list === 'scroll') {
    return {
      html: '<ul class="pay_list" id="plist"></ul><p class="sentinel" id="sentinel"></p>',
      script: `const ROWS=${JSON.stringify(rows)};let shown=0,loading=false;const ul=document.getElementById('plist'),sen=document.getElementById('sentinel');
const io=new IntersectionObserver((es)=>{if(loading||!es.some((e)=>e.isIntersecting))return;loading=true;sen.textContent='불러오는 중…';setTimeout(()=>{loading=false;more();},600);});
function more(){ul.insertAdjacentHTML('beforeend',ROWS.slice(shown,shown+${SCROLL_BATCH}).join(''));shown=Math.min(ROWS.length,shown+${SCROLL_BATCH});if(shown>=ROWS.length){io.disconnect();sen.textContent='모든 내역을 불러왔어요';}else sen.textContent='';}
more();io.observe(sen);`,
    };
  }
  if (list === 'spapages') {
    const start = Math.max(1, Number(url.searchParams.get('start')) || 1);
    const late = url.searchParams.get('latepager') === '1';
    return {
      html: '<ul class="pay_list" id="plist"></ul><div class="paging" id="paging" role="navigation" aria-label="페이지"></div>',
      script: `const ROWS=${JSON.stringify(rows)};const SIZE=${PAGE_SIZE};const PAGES=Math.ceil(ROWS.length/SIZE);let cur=Math.min(PAGES,${start});const ul=document.getElementById('plist'),pg=document.getElementById('paging');
function rows(){ul.innerHTML=ROWS.slice((cur-1)*SIZE,cur*SIZE).join('');}
function pager(){let h=cur>1?'<button type="button" class="pg_prev">이전</button>':'';
for(let n=1;n<=PAGES;n++)h+='<button type="button" class="pg_num" data-p="'+n+'"'+(n===cur?' aria-current="page"':'')+'>'+n+'</button>';
if(cur<PAGES)h+='<button type="button" class="pg_next">다음</button>';pg.innerHTML=h;}
pg.addEventListener('click',(e)=>{const b=e.target.closest('button');if(!b)return;const n=b.classList.contains('pg_next')?cur+1:b.classList.contains('pg_prev')?cur-1:+b.dataset.p;
if(!n||n<1||n>PAGES||n===cur)return;cur=n;setTimeout(()=>{rows();pager();window.scrollTo(0,0);},400);});
rows();${late ? "window.addEventListener('scroll',pager,{once:true});" : 'pager();'}`,
    };
  }
  const more = useMore ? '<button type="button" class="btn more_btn" onclick="document.querySelectorAll(\'.pay_item.more\').forEach(e=>e.hidden=false);this.remove()">더보기</button>' : '';
  if (url.searchParams.get('slow') === '1') {
    // 목록을 늦게 그리는 화면 (돌아오자마자 '없다'고 치면 안 된다)
    return {
      html: '<ul class="pay_list" id="plist"><li class="pay_loading">불러오는 중…</li></ul><div id="after"></div>',
      script: `setTimeout(()=>{document.getElementById('plist').innerHTML=${JSON.stringify(rows.join(''))};document.getElementById('after').innerHTML=${JSON.stringify(more)};},1800);`,
    };
  }
  return { html: `<ul class="pay_list">${rows.join('')}</ul>${more}`, script: '' };
}

/** list=realmore: 실제 결제내역처럼 [더보기]로 더 불러오는 목록 (페이지 번호 없음, 안쪽 칸 스크롤, div 카드, 이름표만 있는 단추들) */
function realMorePage(state, mode, url) {
  const pre = new Set((url.searchParams.get('pre') || '').split(',').filter(Boolean));
  const mix = url.searchParams.get('label') === 'mix';
  const inf = url.searchParams.get('inf') === '1';
  const ev = { pointer: 'pointerup', none: '' }[url.searchParams.get('moreev')] ?? 'click';
  const BATCH = 3;
  const dots = '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="9" cy="3" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="9" cy="15" r="1.6"/></svg>';
  const arrow = (d) => `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="${d}" stroke="#555" fill="none"/></svg>`;
  const rows = MOBILE_ITEMS.map((it) => listItem(it, state, mode, false, mix, pre)
    .replace(/^<li class="pay_item/, '<div class="Card_item__c1 pay_item')
    .replace(/<\/li>$/, '</div>')
    .replace('<div class="btns">', `<button type="button" class="Card_more__o1"><span class="blind">더보기</span>${dots}</button><div class="btns">`));
  const chips = ['전체', '쇼핑', '예약', '콘텐츠'].map((t, i) => `<label class="Chip_item__k1"><input type="radio" class="hidden" name="chips-groupdjovd60ts2"${i === 0 ? ' checked' : ''}><span>${t}</span></label>`).join('');
  const body = `<div id="app" class="App_root__x1">
  <header class="Header_wrap__h1"><h1 class="Header_t">네이버페이 <small>체험용 가짜 결제내역 · ${mode}</small></h1><button type="button" class="Header_more__m2" id="hmore"><span class="blind">더보기</span>${dots}</button><div class="Header_menu" id="hmenu" hidden><a href="#">설정</a><a href="#">고객센터</a></div></header>
  <div class="Banner_wrap__b1"><p class="Banner_t" id="bt">연말 혜택 1/3</p><div class="Banner_paging__p1"><button type="button" class="Banner_btn" id="bp"><span class="blind">이전</span>${arrow('M9 2L4 7l5 5')}</button><button type="button" class="Banner_btn" id="bn"><span class="blind">다음</span>${arrow('M5 2l5 5-5 5')}</button></div></div>
  <div class="Chips_wrap__c2">${chips}</div>
  <div class="List_wrap__l1" id="plist"></div>
  ${inf ? '<p class="List_sentinel" id="sen">불러오는 중…</p>' : '<button type="button" class="List_more__lm" id="lmore">더보기</button>'}
  <div id="layer" class="layer" hidden></div>
</div>
<script>${LIST_SCRIPT[mode]}
const ROWS=${JSON.stringify(rows)};let shown=0,busy=false;const L=document.getElementById('plist');
function more(){L.insertAdjacentHTML('beforeend',ROWS.slice(shown,shown+${BATCH}).join(''));shown=Math.min(ROWS.length,shown+${BATCH});if(shown>=ROWS.length){const b=document.getElementById('lmore');if(b)b.remove();const s=document.getElementById('sen');if(s)s.textContent='모든 내역을 불러왔어요';}}
more();
${inf
    ? "const app=document.getElementById('app');const io=new IntersectionObserver((es)=>{if(busy||shown>=ROWS.length||!es.some((e)=>e.isIntersecting))return;busy=true;setTimeout(()=>{busy=false;more();},600);},{root:app});io.observe(document.getElementById('sen'));"
    : ev ? `document.getElementById('lmore').addEventListener(${JSON.stringify(ev)},()=>{if(busy)return;busy=true;setTimeout(()=>{busy=false;more();},600);});` : ''}
document.getElementById('hmore').addEventListener('click',()=>{const m=document.getElementById('hmenu');m.hidden=!m.hidden;});
let bi=1;const bt=document.getElementById('bt');
document.getElementById('bn').addEventListener('click',()=>{bi=bi%3+1;bt.textContent='연말 혜택 '+bi+'/3';});
document.getElementById('bp').addEventListener('click',()=>{bi=(bi+1)%3+1;bt.textContent='연말 혜택 '+bi+'/3';});
</script>`;
  return page('결제내역 - 네이버페이', body, `body{overflow:hidden}.App_root__x1{height:100vh;overflow-y:auto;-webkit-overflow-scrolling:touch}
  .Header_wrap__h1{display:flex;align-items:center;justify-content:space-between;background:#fff;padding:10px 12px;border-bottom:1px solid #eee}.Header_t{font-size:17px;margin:0}.Header_t small{font-size:12px;font-weight:400;color:#999}
  .Header_more__m2,.Card_more__o1{width:32px;height:32px;border:0;background:none;padding:0;display:flex;align-items:center;justify-content:center}.Header_menu{position:absolute;right:8px;top:50px;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.2);padding:8px;display:flex;flex-direction:column;gap:6px}.Header_menu[hidden]{display:none}
  .blind{position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0)}
  .Banner_wrap__b1{display:flex;align-items:center;justify-content:space-between;margin:8px;padding:12px;border-radius:12px;background:#fff7e0}.Banner_t{margin:0;font-weight:700}.Banner_paging__p1{display:flex;gap:4px}.Banner_btn{width:28px;height:28px;border:0;background:#fff;border-radius:14px;padding:0;display:flex;align-items:center;justify-content:center}
  .Chips_wrap__c2{display:flex;gap:6px;padding:0 8px 8px}.Chip_item__k1{padding:6px 12px;border-radius:16px;background:#fff;font-size:13px}.Chip_item__k1 .hidden{position:absolute;opacity:0;width:1px;height:1px}
  .List_wrap__l1{padding:0 8px}.Card_item__c1{position:relative;background:#fff;border-radius:12px;padding:14px;margin-bottom:8px;min-height:170px;box-sizing:border-box}.Card_item__c1 .Card_more__o1{position:absolute;right:8px;top:8px}
  .pay_date{font-size:13px;color:#888;margin-bottom:8px}.state{color:#03a94d;font-weight:700}.goods{display:flex;gap:12px}.goods img{border-radius:8px;flex:none}.goods_info{min-width:0}.goods_name{display:block;font-size:15px}.goods_opt,.goods_price{margin:3px 0 0;font-size:13px;color:#777}
  .btns{display:flex;gap:6px;margin-top:12px}.btns .btn{flex:1;text-align:center}.act_point{font-style:normal;margin-left:2px}
  .List_more__lm{display:block;width:calc(100% - 16px);margin:0 8px 24px;padding:12px;border:1px solid #ddd;border-radius:8px;background:#fff;font:inherit;font-size:14px;color:#333}
  .List_sentinel{text-align:center;color:#999;font-size:13px;min-height:24px;margin:0 0 24px}
  .layer{position:fixed;inset:0;background:rgba(0,0,0,.4);display:flex;align-items:flex-end;z-index:10}.layer[hidden]{display:none}`);
}

function historyPage(state, mode, url) {
  if (url.searchParams.get('list') === 'realmore') return realMorePage(state, mode, url);
  const part = listPart(state, mode, url);
  const fake = url.searchParams.get('fakepager') === '1';
  const ticker = url.searchParams.get('ticker') === '1';
  const banner = fake ? `<div class="evt" id="evt"><p class="evt_t">연말 이벤트 1</p><div class="evt_dots">${[1, 2, 3, 4, 5].map((n) => `<button type="button" class="evt_n" data-n="${n}"${n === 1 ? ' style="font-weight:700"' : ''}>${n}</button>`).join('')}</div></div>` : '';
  const bannerJs = fake ? "document.getElementById('evt').addEventListener('click',(e)=>{const b=e.target.closest('.evt_n');if(!b)return;document.querySelectorAll('.evt_n').forEach((x)=>{x.style.fontWeight=x===b?'700':'400';});document.querySelector('.evt_t').textContent='연말 이벤트 '+b.dataset.n;});" : '';
  return page('결제내역 (체험용 가짜 페이지)', `<div class="top">결제내역<small>체험용 가짜 화면 · ${mode}</small></div>
    ${ticker ? '<p class="tick" id="tick">실시간 혜택 알림 0</p>' : ''}${banner}${part.html}<div id="layer" class="layer" hidden></div>
    <script>${LIST_SCRIPT[mode]}\n${part.script}\n${bannerJs}${ticker ? "\nlet tk=0;setInterval(()=>{document.getElementById('tick').textContent='실시간 혜택 알림 '+(++tk);},700);" : ''}</script>`,
  `.pay_list{list-style:none;margin:0;padding:8px}.pay_item{background:#fff;border-radius:12px;padding:14px;margin-bottom:8px}.pay_item[hidden]{display:none}.pay_date{font-size:13px;color:#888;margin-bottom:8px}.state{color:#03a94d;font-weight:700}
  .goods{display:flex;gap:12px}.goods img{border-radius:8px;flex:none}.goods_info{min-width:0}.goods_name{display:block;font-size:15px}.goods_opt,.goods_price{margin:3px 0 0;font-size:13px;color:#777}
  .btns{display:flex;gap:6px;margin-top:12px}.btns .btn{flex:1;text-align:center}.act_point{font-style:normal;margin-left:2px}.more_btn{display:block;width:calc(100% - 16px);margin:0 8px 16px}
  .pay_loading{padding:40px;text-align:center;color:#999}.sentinel{text-align:center;color:#999;font-size:13px;min-height:20px;margin:0 0 20px}
  .paging{display:flex;justify-content:center;gap:4px;padding:8px 0 24px}.paging a,.paging strong,.paging button{min-width:32px;padding:6px 8px;border-radius:6px;text-align:center;font:inherit;font-size:14px;color:#333;text-decoration:none;border:1px solid #ddd;background:#fff}
  .paging strong,.paging button[aria-current]{background:#03c75a;color:#fff;border-color:#03c75a}
  .tick{margin:8px 8px 0;font-size:13px;color:#999}.evt{margin:8px;padding:12px;border-radius:12px;background:#fff7e0}.evt_t{margin:0 0 6px;font-weight:700}.evt_dots{display:flex;gap:4px}.evt_n{border:0;background:none;font:inherit;font-size:13px;color:#a67c00;padding:2px 6px}
  .Pg_wrap__k3{display:flex;justify-content:center;align-items:center;gap:2px;padding:8px 0 24px}.Pg_list__q2{display:flex;gap:2px}
  .Pg_num__x7,.Pg_nav__a1{min-width:32px;height:32px;border:0;background:none;font:inherit;font-size:14px;color:#666;padding:0}.Pg_nav__a1{display:flex;align-items:center;justify-content:center}
  .layer{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:flex-end;z-index:10}.layer[hidden]{display:none}
  .sheet{background:#fff;width:100%;border-radius:16px 16px 0 0;padding:16px;box-sizing:border-box;max-height:92vh;overflow:auto}.sheet_head{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px}
  .sheet .close{border:0;background:none;color:#666;font:inherit}.gname{font-size:14px;color:#555}.ask{font-weight:700;text-align:center;margin:14px 0 6px}
  .stars{display:flex;justify-content:center;gap:4px}.star{border:0;background:none;font-size:36px;color:#ddd;padding:0 2px}.star.on{color:#03c75a}.star_txt{text-align:center;color:#777;font-size:14px;margin:4px 0 10px}
  #txt{width:100%;height:120px;box-sizing:border-box;border:1px solid #ddd;border-radius:8px;padding:10px;font:inherit}.submit{width:100%;margin-top:10px;padding:14px;border:0;border-radius:8px;background:#03c75a;color:#fff;font:inherit;font-weight:700}
  .sheet.frame{height:88vh;display:flex;flex-direction:column}.sheet.frame iframe{flex:1;border:0;width:100%}`);
}

/**
 * form=scale: 실제 네이버 리뷰 화면(화장품)처럼 동그라미 세 개(○─○─○)로 고르는 질문 여럿.
 * 동그라미에는 글자가 없고 글자는 아랫줄에 따로 있다. 고르면 아랫줄에는 고른 글자만 남는다.
 * '(필수)' 표시는 없지만 다 골라야 [등록]이 눌린다. 질문들은 한 칸 안에 이어 있고, 첫 질문을 고르면 나머지가 조금 뒤에 나온다.
 * 아래에는 '(선택)'인 피부 타입·관심사 칸 (누르면 안 된다).
 */
const SCALE_QS = [
  { q: '촉촉함은 어떤가요?', opts: ['건조해요', '적당해요', '촉촉해요'] },
  { q: '트러블케어가 되었나요?', opts: ['별로예요', '잘모르겠어요', '아주좋아요'] },
  { q: '피부자극이 있나요?', opts: ['조금있었어요', '잘모르겠어요', '아주만족해요'] },
];
function scaleHtml() {
  const qs = SCALE_QS.map((s, i) => {
    const hide = i > 0 ? ' hidden' : '';
    return `<strong class="sv_title" data-q="${i}"${hide}>${esc(s.q)}</strong>
      <div class="sv_scale" data-q="${i}"${hide}><span class="sv_line"></span>${s.opts.map((_, j) => `<button type="button" class="sv_dot" data-q="${i}" data-o="${j}"><span class="sv_in"></span></button>`).join('')}</div>
      <div class="sv_labels" data-q="${i}"${hide}>${s.opts.map((o) => `<span>${esc(o)}</span>`).join('')}</div>`;
  }).join('');
  return `<section class="survey">${qs}</section>
    <section class="sv_extra"><p class="sv_extra_t">피부 타입 및 관심사를 알려주세요 <small>(선택)</small></p><p class="sv_extra_d">비슷한 조건의 리뷰와 잘 맞는 상품을 찾아드려요.</p>
    <div class="sv_sel"><button type="button" class="sv_drop">피부 타입</button><button type="button" class="sv_drop">피부 관심사(최대3개)</button></div></section>`;
}
const SCALE_SCRIPT = `const SV=${JSON.stringify(SCALE_QS.map((s) => s.opts))};const pickedQ=SV.map(()=>null);let dropOpened=false;
function svUpdate(){document.querySelector('.submit').disabled=!(rating>0&&document.getElementById('content').value.trim().length>=10&&pickedQ.every((v)=>v!==null));}
document.querySelector('.survey').addEventListener('click',(e)=>{const b=e.target.closest('.sv_dot');if(!b)return;const q=+b.dataset.q,o=+b.dataset.o;pickedQ[q]=o;
document.querySelectorAll('.sv_dot[data-q="'+q+'"]').forEach((d)=>d.classList.toggle('is_selected',+d.dataset.o===o));
const lab=document.querySelector('.sv_labels[data-q="'+q+'"]');lab.classList.add('picked');[...lab.children].forEach((s,j)=>{s.hidden=j!==o;});
if(q===0)setTimeout(()=>document.querySelectorAll('.survey > [hidden]').forEach((x)=>{x.hidden=false;}),450);svUpdate();});
document.querySelectorAll('.sv_drop').forEach((b)=>b.addEventListener('click',()=>{dropOpened=true;}));
document.addEventListener('click',()=>setTimeout(svUpdate,0));document.addEventListener('input',svUpdate);svUpdate();`;
const SCALE_STYLE = `.survey{border-top:1px solid #eee;padding:4px 0 8px}.sv_title{display:block;text-align:center;font-size:17px;margin:20px 0 10px}
  .sv_scale{position:relative;display:flex;justify-content:space-between;width:220px;margin:0 auto}.sv_line{position:absolute;left:22px;right:22px;top:21px;height:2px;background:#e5e5e5}
  .sv_dot{position:relative;width:44px;height:44px;border-radius:50%;border:1px solid #ddd;background:#f2f2f2;padding:0;display:flex;align-items:center;justify-content:center}.sv_in{width:14px;height:14px;border-radius:50%;background:#ccc}
  .sv_dot.is_selected{background:#000;border-color:#000}.sv_dot.is_selected .sv_in{background:#fff}
  .sv_labels{display:flex;justify-content:space-between;width:264px;margin:8px auto 0;color:#aaa;font-size:13px}.sv_labels.picked{justify-content:center;color:#222}
  .survey [hidden],.sv_labels span[hidden]{display:none}
  .sv_extra{background:#f7f8fa;margin:16px -16px;padding:16px;text-align:center}.sv_extra_t{font-weight:700;margin:0}.sv_extra small{color:#999;font-weight:400}.sv_extra_d{color:#999;font-size:13px;margin:4px 0 10px}
  .sv_sel{display:flex;flex-direction:column;gap:8px}.sv_drop{padding:12px 16px;border:1px solid #ddd;border-radius:24px;background:#fff;text-align:left;font:inherit}.submit:disabled{background:#ccc}`;

function writePage(item, mode, form = '') {
  const radios = mode === 'frame';
  const scale = form === 'scale';
  const stars = radios
    ? [1, 2, 3, 4, 5].map((n) => `<input type="radio" name="score" id="score${n}" value="${n}" class="score_input"><label for="score${n}" class="score_label">★<span class="blind">${n}점</span></label>`).join('')
    : [1, 2, 3, 4, 5].map((n) => `<button type="button" class="star_btn" aria-label="별점 ${n}점">★</button>`).join('');
  const q = scale ? null : item.question;
  const question = scale ? scaleHtml() : q ? `<section class="qbox"><p class="q_title">${esc(q.q)} <em>(필수)</em></p><div class="q_opts">${q.opts.map((o, i) => `<label><input type="radio" name="q1" value="${i + 1}"> ${esc(o)}</label>`).join('')}</div><p class="err" id="qerr" hidden></p></section>` : '';
  const after = {
    page: "location.replace('/m/naver/review/done?mode=page');",
    popup: "alert('리뷰가 등록되었습니다.');window.close();",
    frame: "document.body.innerHTML='<p class=\"done\">리뷰가 등록되었습니다.</p>';parent.postMessage({type:'review-done',item},'*');",
  }[mode];
  return page('리뷰 쓰기 (체험용)', `${mode === 'frame' ? '' : '<div class="top">리뷰 쓰기<small>체험용 가짜 화면</small></div>'}<main class="write">
    <div class="prod"><img src="/img/${item.id}.svg" width="52" height="52" alt=""><div><b>${esc(item.name)}</b><p>${esc(item.option)}</p></div></div>
    <section class="star_box"><p class="ask">상품은 만족하셨나요?</p><div class="stars">${stars}</div><p class="star_txt">별점을 선택해 주세요</p><p class="err" id="serr" hidden></p></section>
    ${question}
    ${item.guide ? `<p class="pt_guide">${esc(item.guide)}</p>` : ''}
    <section><textarea id="content" placeholder="다른 구매자에게 도움이 되도록 솔직한 리뷰를 남겨 주세요."></textarea><p class="guide">최소 10자 이상 작성해 주세요.</p><p class="err" id="terr" hidden></p></section>
    <button type="button" class="submit"${scale ? ' disabled' : ''}>등록</button>
  </main>
  <script>
  const item=${JSON.stringify(item.id)};const labels=${JSON.stringify(LABELS)};let rating=0;
  ${radios
    ? "document.querySelectorAll('.score_input').forEach(r=>r.addEventListener('change',()=>{rating=+r.value;document.querySelector('.star_txt').textContent=labels[rating];document.querySelectorAll('.score_label').forEach((l,i)=>l.classList.toggle('on',i<rating));}));"
    : "const stars=[...document.querySelectorAll('.star_btn')];stars.forEach((b,i)=>b.addEventListener('click',()=>{rating=i+1;stars.forEach((s,j)=>s.classList.toggle('on',j<=i));document.querySelector('.star_txt').textContent=labels[rating];}));"}
  ${scale ? SCALE_SCRIPT : ''}
  document.querySelector('.submit').addEventListener('click',async()=>{
    document.querySelectorAll('.err').forEach(e=>e.hidden=true);
    const show=(id,t)=>{const e=document.getElementById(id);e.textContent=t;e.hidden=false;};
    if(!rating)return show('serr','별점을 선택해 주세요.');
    const qa=document.querySelector('.qbox');const picked=qa?qa.querySelector('input:checked'):null;
    if(qa&&!picked)return show('qerr','필수 항목을 선택해 주세요.');
    const content=document.getElementById('content').value;
    if(content.trim().length<10)return show('terr','리뷰를 10자 이상 입력해 주세요.');
    ${mode === 'popup' ? "if(!confirm('리뷰를 등록하시겠습니까?'))return;" : ''}
    await fetch('/api/review',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({site:'mobile',mode:${JSON.stringify(mode)},item,rating,content,${scale ? 'answers:pickedQ.map((o,i)=>SV[i][o]),extra:dropOpened' : 'answers:picked?[picked.parentElement.textContent.trim()]:[]'}})});
    ${after}
  });
  </script>`,
  `.write{background:#fff;padding:16px;min-height:100vh;box-sizing:border-box}.prod{display:flex;gap:10px;align-items:center}.prod img{border-radius:8px}.prod p{margin:2px 0;color:#777;font-size:13px}
  .star_box{text-align:center;margin:16px 0}.ask{font-weight:700}.stars{display:flex;justify-content:center;gap:2px}.star_btn{border:0;background:none;font-size:36px;color:#ddd;padding:0 2px}.star_btn.on{color:#03c75a}
  .score_input{position:absolute;opacity:0;width:1px;height:1px}.score_label{font-size:36px;color:#ddd;padding:0 2px;cursor:pointer}.score_label.on{color:#03c75a}.blind{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
  .star_txt{color:#777;font-size:14px}.qbox{border-top:1px solid #eee;padding:12px 0}.q_title{font-weight:700;margin:0 0 8px}.q_title em{color:#e52528;font-style:normal;font-size:12px}.q_opts{display:flex;gap:12px;flex-wrap:wrap}
  #content{width:100%;height:160px;box-sizing:border-box;border:1px solid #ddd;border-radius:8px;padding:12px;font:inherit}.guide{font-size:12px;color:#999;margin:4px 0}
  .submit{width:100%;margin-top:14px;padding:15px;border:0;border-radius:8px;background:#03c75a;color:#fff;font:inherit;font-weight:700}.done{padding:40px 16px;text-align:center;font-weight:700}
  ${scale ? SCALE_STYLE : ''}`);
}

function donePage(state, mode) {
  // 아직 리뷰를 안 쓴 다른 상품을 권하는 칸 (리뷰쓰기 버튼이 있지만 목록 화면은 아니다)
  const m2 = MOBILE_ITEMS.find((i) => i.id === 'm2');
  const reco = state.reviewed.has(m2.id) ? '' : `<section class="reco"><h3>다른 상품도 리뷰를 남겨 주세요</h3>
    <div class="reco_item"><img src="/img/${m2.id}.svg" width="44" height="44" alt=""><span class="reco_name">${esc(m2.name)}</span><a class="btn review" href="/m/naver/review/write?item=${m2.id}&amp;mode=page">리뷰쓰기</a></div></section>`;
  // 고구마(m1)를 올린 뒤에는 받을 적립금도 알려 준다 (등록 뒤 알림에서 적립 포인트 읽기 시험)
  const last = state.received[state.received.length - 1];
  const earned = last && last.item === 'm1' ? '<p class="earned">50원이 적립될 예정이에요.</p>' : '';
  return page('리뷰 등록 완료 (체험용)', `<div class="top">리뷰 쓰기</div><main style="padding:40px 16px;text-align:center"><h2>리뷰가 등록되었습니다.</h2><p>소중한 리뷰 감사합니다.</p>${earned}<a class="btn" href="/m/naver/history?mode=${esc(mode)}">결제내역으로</a></main>${reco}`,
  '.reco{background:#fff;margin:0 12px;padding:14px;border-radius:12px}.reco h3{font-size:15px;margin:0 0 10px}.reco_item{display:flex;align-items:center;gap:10px}.reco_item img{border-radius:8px}.reco_name{flex:1;font-size:14px}');
}

/** /m/naver/... 요청을 처리했으면 true. */
export function handleMobile(url, state, send) {
  const p = url.pathname;
  const mode = MODES.includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'page';
  if (p === '/m/naver/history') { send(200, historyPage(state, mode, url)); return true; }
  if (p === '/m/naver/review/write') {
    const item = MOBILE_ITEMS.find((i) => i.id === url.searchParams.get('item'));
    if (!item || mode === 'modal') return false;
    send(200, writePage(item, mode, url.searchParams.get('form') || ''));
    return true;
  }
  if (p === '/m/naver/review/done') { send(200, donePage(state, mode)); return true; }
  return false;
}
