import "server-only";
import { Prisma } from "@prisma/client";
import { reportServerError } from "@/lib/server/error-reporting";

export function serverErrorResponse(
  userMessage: string,
  logContext: string,
  error: unknown,
  status = 500,
): Response {
  console.error(logContext, toSafeErrorLogDetail(error));
  // 5xx만 Sentry로 보낸다(이 함수는 4xx에도 쓰일 수 있다).
  if (status >= 500) reportServerError(error, logContext);
  return Response.json({ message: userMessage }, { status });
}

// 예약을 만드는 요청(예약 생성, 결제 준비)이 DB 연결을 기다리다 실패했을 때의 응답.
// 마감(409 full)·중복(409 duplicate)·규칙 거절(422)과 구분되게 503 + status "busy" 로 준다.
// 트랜잭션은 커밋되지 않았고, 같은 슬롯을 다시 눌러도 activeKey UNIQUE 잠금이 두 번째 예약을 막으므로
// 다시 시도를 안내해도 안전하다. 화면은 자동으로 다시 보내지 않는다(몰림을 키운다).
export const DATABASE_BUSY_MESSAGE =
  "지금 예약 요청이 많아 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.";
export const DATABASE_BUSY_RETRY_AFTER_SECONDS = 5;

// P2024: 보통 쿼리가 연결 풀에서 연결을 얻지 못함. P2028: 대화형 트랜잭션 시작·실행 시간 초과.
// 2026-11-23 로컬 부하 측정에서 서버가 바쁠 때 나온 500 은 모두 P2028 이었다
// (load-test/runs/2026-11-23-booking-stress.md). P2024 는 같은 연결 대기를 보통 쿼리에서 만난 경우다.
export function isDatabaseBusyError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    PRISMA_TIMEOUT_CODES.has(error.code)
  );
}

// 바쁨 오류면 503 busy, 아니면 serverErrorResponse 와 같은 500 응답. 로그는 두 경우 모두 같은 형식으로 남긴다.
export function serverErrorOrBusyResponse(
  userMessage: string,
  logContext: string,
  error: unknown,
): Response {
  if (!isDatabaseBusyError(error)) {
    return serverErrorResponse(userMessage, logContext, error);
  }

  console.error(logContext, toSafeErrorLogDetail(error));
  reportServerError(error, logContext);
  return Response.json(
    { status: "busy", message: DATABASE_BUSY_MESSAGE },
    {
      status: 503,
      headers: {
        "Retry-After": String(DATABASE_BUSY_RETRY_AFTER_SECONDS),
        "Cache-Control": "no-store",
      },
    },
  );
}

type SafeErrorLogDetail = {
  errorType: string;
  name?: string;
  code?: string;
  detail?: string;
};

function toSafeErrorLogDetail(error: unknown): SafeErrorLogDetail {
  const detail: SafeErrorLogDetail = { errorType: typeof error };

  if (error instanceof Error) {
    detail.errorType = "Error";
    detail.name = sanitizeErrorName(error.name);
  }

  const code = sanitizeErrorCode(readStringProperty(error, "code"));
  if (code) {
    detail.code = code;
  }

  const engineDetail = readPrismaTimeoutDetail(error);
  if (engineDetail) {
    detail.detail = engineDetail;
  }

  return detail;
}

// P2024(연결 풀 대기 초과)·P2028(트랜잭션 API 오류)은 같은 코드 안에 원인이 여럿이라 코드만으로는
// 구분되지 않는다(예: 트랜잭션 시작 시간 초과 / 실행 시간 초과). 그래서 이 두 코드일 때만
// Prisma 엔진이 정해 둔 문장 부분을 잘라 남긴다. 엔진 문장은 시간·연결 수만 담는다.
// 메시지 전체는 남기지 않는다. 호출 위치나 넘긴 값(예약자 연락처 등)이 붙을 수 있다.
const PRISMA_TIMEOUT_CODES = new Set(["P2024", "P2028"]);
const PRISMA_TIMEOUT_DETAIL_PATTERNS = [
  /Unable to start a transaction in the given time\./,
  /Transaction already closed: [ -~]*/,
  /Timed out fetching a new connection from the connection pool\.[ -~]*/,
];
const PRISMA_TIMEOUT_DETAIL_MAX_LENGTH = 300;

function readPrismaTimeoutDetail(error: unknown): string | undefined {
  if (
    !(error instanceof Prisma.PrismaClientKnownRequestError) ||
    !PRISMA_TIMEOUT_CODES.has(error.code)
  ) {
    return undefined;
  }

  for (const pattern of PRISMA_TIMEOUT_DETAIL_PATTERNS) {
    const matched = pattern.exec(error.message);
    if (matched) {
      return matched[0].slice(0, PRISMA_TIMEOUT_DETAIL_MAX_LENGTH);
    }
  }
  return undefined;
}

function readStringProperty(value: unknown, key: string): string | null {
  if (value === null || typeof value !== "object") {
    return null;
  }

  const field = (value as Record<string, unknown>)[key];
  if (typeof field !== "string") {
    return null;
  }

  return field;
}

function sanitizeErrorName(name: string): string | undefined {
  return /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : undefined;
}

function sanitizeErrorCode(code: string | null): string | undefined {
  if (!code) return undefined;

  // Prisma(P2002), Firebase(auth/..., app/...), Node.js(ECONNRESET)처럼 잘 알려진 오류 코드만 기록한다.
  // 원문 message/stack 및 임의 문자열은 비밀값일 수 있으므로 남기지 않는다.
  if (/^P\d{4}$/.test(code)) return code;
  if (/^auth\/[a-z0-9-]{1,64}$/.test(code)) return code;
  // Firebase Admin SDK 의 앱 오류(app/network-timeout, app/network-error 등). 네트워크 장애를 구분하는 데 쓴다.
  if (/^app\/[a-z0-9-]{1,64}$/.test(code)) return code;
  if (/^E[A-Z0-9_]{2,40}$/.test(code)) return code;
  return undefined;
}
