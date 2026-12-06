// 사이트별 정보: 리뷰 버튼이 있을 만한 목록 주소(차례로 시도), 로그인 주소.
// 주소는 사이트 개편으로 바뀔 수 있다. 그래서
//   1) 설정에서 직접 정한 주소 → 2) 지난번에 찾았던 주소 → 3) 아래 후보
// 순서로 시도하고, 그래도 못 찾으면 사용자가 브라우저에서 목록을 연 뒤 "지금 화면에서 찾기"를 누르면 된다.

const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const path = (u) => { try { return new URL(u).pathname; } catch { return ''; } };

export function realPlatforms() {
  return {
    naver: {
      id: 'naver',
      label: '네이버',
      candidates: [
        'https://new-m.pay.naver.com/pcpay?page=1',
        'https://pay.naver.com/pc/history',
        'https://order.pay.naver.com/home',
      ],
      loginUrl: 'https://nid.naver.com/nidlogin.login?url=' + encodeURIComponent('https://new-m.pay.naver.com/pcpay?page=1'),
      isLoginUrl: (u) => /(^|\.)nid\.naver\.com$/i.test(host(u)),
      owns: (u) => /(^|\.)naver\.com$/i.test(host(u)),
    },
    coupang: {
      id: 'coupang',
      label: '쿠팡',
      candidates: [
        'https://mc.coupang.com/ssr/desktop/order/list',
        'https://my.coupang.com/purchase/list',
      ],
      loginUrl: 'https://login.coupang.com/login/login.pang',
      isLoginUrl: (u) => /(^|\.)login\.coupang\.com$/i.test(host(u)),
      owns: (u) => /(^|\.)coupang\.com$/i.test(host(u)),
    },
  };
}

/** 체험(데모)·테스트용: 이 PC에서 띄운 가짜 네이버/쿠팡 페이지를 쓴다. */
export function demoPlatforms(base, { naverCandidates, coupangCandidates } = {}) {
  const b = base.replace(/\/$/, '');
  const mk = (id, label, candidates) => ({
    id,
    label,
    candidates: candidates || [`${b}/${id}/orders`],
    loginUrl: `${b}/${id}/login`,
    isLoginUrl: (u) => u.startsWith(b) && path(u).startsWith(`/${id}/login`),
    owns: (u) => u.startsWith(b) && path(u).startsWith(`/${id}/`),
  });
  return {
    naver: mk('naver', '네이버', naverCandidates),
    coupang: mk('coupang', '쿠팡', coupangCandidates),
  };
}
