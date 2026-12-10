import type { ErrorEvent } from "@sentry/nextjs";

// Sentry 초기화 옵션(서버·엣지 공통). 이 파일은 SENTRY_DSN이 있을 때만 instrumentation에서 불러온다.
//
// - 오류만 모은다. 성능 추적(트레이싱)은 끈다(tracesSampleRate 0). 무료 플랜 한도와 콜드 스타트를 아끼기 위해서다.
// - 개인정보는 보내지 않는다. 쿠키·인증 헤더·사용자 IP/이메일을 지우고, 메시지 속 메일 주소를 가린다.

const EMAIL_PATTERN = /[^\s@()<>"']+@[^\s@()<>"']+\.[^\s@()<>"']+/g;
const SENSITIVE_HEADERS = new Set(["authorization", "cookie", "x-forwarded-for", "x-real-ip"]);

export function scrubSentryEvent(event: ErrorEvent): ErrorEvent {
  if (event.request) {
    delete event.request.cookies;
    delete event.request.data;
    if (event.request.headers) {
      for (const key of Object.keys(event.request.headers)) {
        if (SENSITIVE_HEADERS.has(key.toLowerCase())) {
          delete event.request.headers[key];
        }
      }
    }
  }
  if (event.user) {
    // 어느 사용자에게 난 오류인지는 uid(id)만 남긴다.
    event.user = event.user.id ? { id: event.user.id } : {};
  }
  if (event.message) {
    event.message = event.message.replace(EMAIL_PATTERN, "<email>");
  }
  for (const exception of event.exception?.values ?? []) {
    if (exception.value) {
      exception.value = exception.value.replace(EMAIL_PATTERN, "<email>");
    }
  }
  return event;
}

export function sentryInitOptions() {
  return {
    dsn: process.env.SENTRY_DSN,
    environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
    tracesSampleRate: 0,
    sendDefaultPii: false,
    beforeSend: scrubSentryEvent,
  };
}
