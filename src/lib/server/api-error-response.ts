import "server-only";
import { Prisma } from "@prisma/client";

export function serverErrorResponse(
  userMessage: string,
  logContext: string,
  error: unknown,
  status = 500,
): Response {
  console.error(logContext, toSafeErrorLogDetail(error));
  return Response.json({ message: userMessage }, { status });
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

  // Prisma(P2002), Firebase(auth/...), Node.js(ECONNRESET)처럼 잘 알려진 오류 코드만 기록한다.
  // 원문 message/stack 및 임의 문자열은 비밀값일 수 있으므로 남기지 않는다.
  if (/^P\d{4}$/.test(code)) return code;
  if (/^auth\/[a-z0-9-]{1,64}$/.test(code)) return code;
  if (/^E[A-Z0-9_]{2,40}$/.test(code)) return code;
  return undefined;
}
