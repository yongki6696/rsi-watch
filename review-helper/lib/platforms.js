// 사이트 정보 (네이버만): 리뷰 버튼이 있을 만한 목록 주소(차례로 시도), 로그인 주소.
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
      // 2026년 12월 기준 결제내역 주소: PC는 pay.naver.com/pc/history (모바일은 pay.naver.com/history)
      candidates: [
        'https://pay.naver.com/pc/history',
        'https://new-m.pay.naver.com/pcpay?page=1',
        'https://order.pay.naver.com/home',
      ],
      loginUrl: 'https://nid.naver.com/nidlogin.login?url=' + encodeURIComponent('https://pay.naver.com/pc/history'),
      loginHelp: 'PC에 뜬 브라우저 창에서 네이버에 로그인해 주세요. 로그인한 뒤 [작성할 리뷰 찾기]를 누르면 돼요.',
      isLoginUrl: (u) => /(^|\.)nid\.naver\.com$/i.test(host(u)),
      owns: (u) => /(^|\.)naver\.com$/i.test(host(u)),
    },
  };
}

/** 체험(데모)·테스트용: 이 PC에서 띄운 가짜 네이버 페이지를 쓴다. */
export function demoPlatforms(base, { naverCandidates } = {}) {
  const b = base.replace(/\/$/, '');
  return {
    naver: {
      id: 'naver',
      label: '네이버',
      candidates: naverCandidates || [`${b}/naver/orders`],
      loginUrl: `${b}/naver/login`,
      loginHelp: 'PC에 뜬 브라우저 창에서 네이버(체험)에 로그인해 주세요.',
      isLoginUrl: (u) => u.startsWith(b) && path(u).startsWith('/naver/login'),
      owns: (u) => u.startsWith(b) && path(u).startsWith('/naver/'),
    },
  };
}
