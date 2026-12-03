import { createBrowserRouter } from 'react-router';

const CHUNK_RELOAD_KEY = 'kaisa:chunk-reloaded';

/**
 * 배포 직후 stale chunk 복구 — 새 배포로 파일 해시가 바뀌면 이미 열려 있던 탭이
 * 옛 청크를 요청해 404 가 나고 라우터 에러가 뜬다(새로고침하면 정상).
 * 지연 로딩 실패 시 새로고침을 1회 자동 수행한다. 성공하면 플래그를 지워
 * 다음 배포에서도 1회씩 동작하고, 실패가 이어지면 루프 없이 에러를 노출한다.
 */
function lazyPage<T>(load: () => Promise<T>): () => Promise<T> {
  return async () => {
    try {
      const mod = await load();
      sessionStorage.removeItem(CHUNK_RELOAD_KEY);
      return mod;
    } catch (error) {
      if (sessionStorage.getItem(CHUNK_RELOAD_KEY)) throw error;
      sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
      window.location.reload();
      // reload 진행 동안 라우터를 대기시킨다 — throw 하면 에러 화면이 반쯤 그려졌다
      // 새로고침으로 갈아엎어지며 에러가 번쩍 보인다. 끝나지 않는 await 로 그걸 막는다
      await new Promise<never>(() => {});
    }
    throw new Error('unreachable');
  };
}

// 라우트가 늘어나면 lazy import 로 코드 스플리팅한다.
export const router = createBrowserRouter([
  // 서비스 안내 (기본 페이지)
  {
    path: '/',
    lazy: lazyPage(async () => {
      const { IntroLayout } = await import('@/src/app/layouts/intro-layout');
      return { Component: IntroLayout };
    }),
    children: [
      {
        index: true,
        lazy: lazyPage(async () => {
          const { ServiceIntroPage } = await import('@/src/views/intro');
          return { Component: ServiceIntroPage };
        }),
      },
      {
        path: 'verification-no-auth',
        lazy: lazyPage(async () => {
          const { VerificationNoAuthPage } = await import('@/src/views/verification-no-auth');
          return { Component: VerificationNoAuthPage };
        }),
      },
      // 모바일 결제 복귀 — PortOne redirectUrl. confirm 후 교육이력으로 보낸다.
      // 인증 가드가 있는 MainLayout 밖에 둔다 — 카드앱 인증 중 세션이 끝나도 안내를 보여 준다
      {
        path: 'payment/complete',
        lazy: lazyPage(async () => {
          const { PaymentCompletePage } = await import('@/src/views/training-history');
          return { Component: PaymentCompletePage };
        }),
      },
      // 모바일 본인인증 복귀 — PortOne redirectUrl
      {
        path: 'auth/pass/complete',
        lazy: lazyPage(async () => {
          const { PassCompletePage } = await import('@/src/views/pass-complete');
          return { Component: PassCompletePage };
        }),
      },
      // 문의하기(비회원) — 로그인 상태면 회원 문의함(/inquiries)으로 보낸다
      {
        path: 'inquiry',
        lazy: lazyPage(async () => {
          const { GuestInquiryPage } = await import('@/src/views/inquiry');
          return { Component: GuestInquiryPage };
        }),
      },
      // 이용약관 — 별도 좌측 탭, ?tab= 으로 문서 전환
      {
        path: 'terms',
        lazy: lazyPage(async () => {
          const { TermsPage } = await import('@/src/views/terms');
          return { Component: TermsPage };
        }),
      },
    ],
  },
  // 인증 완료 후 — 좌측 사이드바 (교육이력 조회 · 발급 결제 내역 · 진위확인)
  {
    path: '/',
    lazy: lazyPage(async () => {
      const { MainLayout } = await import('@/src/app/layouts/main-layout');
      return { Component: MainLayout };
    }),
    children: [
      {
        path: "training-history",
        lazy: lazyPage(async () => {
          const { TrainingHistoryPage } = await import(
            "@/src/views/training-history"
          );
          return { Component: TrainingHistoryPage };
        }),
      },
      {
        path: 'payment-history',
        lazy: lazyPage(async () => {
          const { PaymentHistoryPage } = await import('@/src/views/payment-history');
          return { Component: PaymentHistoryPage };
        }),
      },
      {
        path: 'verify',
        lazy: lazyPage(async () => {
          const { VerificationPage } = await import('@/src/views/verification');
          return { Component: VerificationPage };
        }),
      },
      {
        path: 'inquiries',
        lazy: lazyPage(async () => {
          const { MemberInquiryPage } = await import('@/src/views/inquiry');
          return { Component: MemberInquiryPage };
        }),
      },
    ],
  },
  // 사이드바 없음 — 발급완료 (결제·발급은 목록의 모달로 대체됨)
  {
    path: '/training-history/:id',
    lazy: lazyPage(async () => {
      const { BareLayout } = await import('@/src/app/layouts/bare-layout');
      return { Component: BareLayout };
    }),
    children: [
      {
        path: 'complete',
        lazy: lazyPage(async () => {
          const { IssuanceCompletePage } = await import('@/src/views/issuance-complete');
          return { Component: IssuanceCompletePage };
        }),
      },
    ],
  },
  // 디자인 시스템 컴포넌트 갤러리 (테스트 페이지) — 로컬 dev 서버에서만 등록한다.
  // 운영에 노출되면 웹 취약점 진단에서 정보 누출로 지적된다(2026-12 진단).
  // VITE_ENV 로 거르지 않는 이유: edu·dev-edu 가 같은 빌드로 서빙돼 staging 판정이 운영에도 걸린다.
  ...(import.meta.env.DEV
    ? [
        {
          path: '/design-system',
          lazy: lazyPage(async () => {
            const { DesignSystemPage } = await import('@/src/views/design-system');
            return { Component: DesignSystemPage };
          }),
        },
      ]
    : []),
]);
