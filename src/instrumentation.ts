import type { Instrumentation } from "next";

// Next.js instrumentation: 서버 오류를 Sentry로 보낸다.
//
// SENTRY_DSN이 없으면 Sentry 코드를 아예 불러오지 않는다(콜드 스타트·번들에 영향 없음).
// 브라우저 쪽 Sentry(instrumentation-client)는 두지 않는다. 페이지 JS를 키우지 않기 위해서다.
// 라우트가 직접 잡아 500으로 바꾼 오류는 onRequestError까지 오지 않으므로
// serverErrorResponse·cron이 reportServerError(error-reporting.ts)로 따로 보낸다.

function isSentryEnabled() {
  return Boolean(process.env.SENTRY_DSN?.trim());
}

export async function register() {
  if (!isSentryEnabled()) return;
  if (process.env.NEXT_RUNTIME === "nodejs" || process.env.NEXT_RUNTIME === "edge") {
    const [Sentry, { sentryInitOptions }] = await Promise.all([
      import("@sentry/nextjs"),
      import("@/lib/server/sentry-options"),
    ]);
    Sentry.init(sentryInitOptions());
  }
}

export const onRequestError: Instrumentation.onRequestError = async (
  error,
  request,
  context,
) => {
  if (!isSentryEnabled()) return;
  const Sentry = await import("@sentry/nextjs");
  Sentry.captureRequestError(error, request, context);
  await Sentry.flush(2000);
};
