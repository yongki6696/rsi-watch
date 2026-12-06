// 사이트별 정보: 리뷰 버튼이 있을 만한 목록 주소(차례로 시도), 로그인 주소, 막혔을 때 안내.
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
      loginHelp: 'PC에 뜬 브라우저 창에서 네이버에 로그인해 주세요. 로그인한 뒤 [작성할 리뷰 찾기]를 누르면 돼요.',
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
      // 쿠팡은 로그인 화면을 바로 열면 막힐 때가 있어서, 첫 화면을 열고 사람이 [로그인]을 누르게 한다.
      // 이전 시도로 막힌 상태(쿠키)가 남아 있을 수 있어 쿠팡 기록을 지우고 연다.
      loginEntryUrl: 'https://www.coupang.com/',
      resetOnLogin: {
        cookieDomain: /(^|\.)coupang\.com$/i,
        origins: ['https://www.coupang.com', 'https://login.coupang.com', 'https://mc.coupang.com', 'https://my.coupang.com'],
      },
      loginHelp: 'PC 브라우저 창에 쿠팡 첫 화면을 열었어요. 화면 위쪽의 [로그인]을 눌러 직접 로그인해 주세요. (막힌 상태를 풀려고 쿠팡 방문 기록은 지웠어요)',
      blockedHelp: '쿠팡이 자동 접속으로 보고 막았어요 (Access Denied). [쿠팡 로그인]을 다시 눌러 로그인한 뒤, 그 브라우저 창에서 직접 마이쿠팡 → 주문목록을 열고 [지금 화면에서 찾기]를 눌러 보세요. 쿠팡을 쓰지 않으면 설정에서 "쿠팡도 찾기"를 꺼 두면 돼요.',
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
    loginHelp: `PC에 뜬 브라우저 창에서 ${label}(체험)에 로그인해 주세요.`,
    isLoginUrl: (u) => u.startsWith(b) && path(u).startsWith(`/${id}/login`),
    owns: (u) => u.startsWith(b) && path(u).startsWith(`/${id}/`),
  });
  return {
    naver: mk('naver', '네이버', naverCandidates),
    coupang: mk('coupang', '쿠팡', coupangCandidates),
  };
}
