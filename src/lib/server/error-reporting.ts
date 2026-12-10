import "server-only";
import { after } from "next/server";

// 라우트·cron이 직접 잡아 처리한 서버 오류를 Sentry로 보낸다(SENTRY_DSN이 없으면 아무것도 안 함).
//
// 응답을 늦추지 않도록 요청 안에서는 after()로 응답 뒤에 보내고 flush까지 기다린다(서버리스가 먼저 멈추지 않게).
// 요청 밖(after를 쓸 수 없는 곳)에서는 기다리지 않고 보낸다. 보내기 실패는 조용히 넘긴다:
// 오류 보고가 원래 응답을 깨면 안 되고, 원래 오류는 호출 측이 이미 stderr에 남겼다.

export function isErrorReportingEnabled(): boolean {
  return Boolean(process.env.SENTRY_DSN?.trim());
}

export function reportServerError(error: unknown, context: string): void {
  if (!isErrorReportingEnabled()) return;

  const send = async () => {
    try {
      const Sentry = await import("@sentry/nextjs");
      Sentry.captureException(error, { tags: { context } });
      await Sentry.flush(2000);
    } catch {
      // 오류 보고 자체의 실패는 무시한다(위 설명).
    }
  };

  try {
    after(send);
  } catch {
    void send();
  }
}
