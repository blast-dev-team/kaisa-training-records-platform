import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RouterProvider } from "react-router";
import { MaintenanceScreen } from "@/src/app/maintenance-screen";
import { Providers } from "@/src/app/providers";
import { ReviewPendingGate } from "@/src/app/review-pending-gate";
import { router } from "@/src/app/router";
import { getAccessGate } from "@/src/shared/api/get-access-gate";
import { initSentry } from "@/src/shared/lib/sentry";
import "@/src/styles/globals.css";

initSentry();

const root = document.getElementById("root");
if (!root) throw new Error("#root not found");
const reactRoot = createRoot(root);

// PROD 데이터 정정 작업 중 전체 접근 차단 — 서버 허용 IP(ACCESS_GATE_ALLOWED_IPS)만 실제 화면.
// 나머지는 라우터·세션 쿼리 없이 차단 화면만 렌더링한다. 공개 시 이 분기를 걷어내면 된다.
getAccessGate().then((allowed) => {
  reactRoot.render(
    <StrictMode>
      {allowed ? (
        <Providers>
          <ReviewPendingGate>
            <RouterProvider router={router} />
          </ReviewPendingGate>
        </Providers>
      ) : (
        <MaintenanceScreen />
      )}
    </StrictMode>,
  );
});
