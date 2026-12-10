import type { NextRequest } from "next/server";
import { AUDIT_ACTIONS } from "@/lib/admin/audit-log";
import {
  isCheckinCode,
  normalizeCheckinCode,
  type CheckinFailureStatus,
} from "@/lib/checkin-rules";
import { gymRepository } from "@/lib/gym-repository-provider";
import { verifyAdminTokenFromRequest } from "@/lib/server/admin-auth";
import { serverErrorResponse } from "@/lib/server/api-error-response";
import {
  checkInWithCode,
  checkInWithToken,
  type CheckinOutcome,
} from "@/lib/server/checkin-service";
import { safeRecordAuditLog } from "@/lib/server/db-audit-repository";
import {
  checkRateLimit,
  extractClientIp,
  rateLimitedJsonResponse,
} from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

// QR 토큰은 수십 자, 예약 id(최대 64자)를 담는다. 그보다 훨씬 긴 값은 검증 전에 거절한다.
const MAX_TOKEN_LENGTH = 200;

const failureHttpStatus: Record<CheckinFailureStatus, number> = {
  invalid: 400,
  expired: 400,
  "not-found": 404,
  ambiguous: 409,
  "too-early": 409,
  "too-late": 409,
  "not-usable": 409,
};

type CheckinBody = { token?: unknown; code?: unknown };

// 현장 체크인: 관리자 화면이 스캔한 QR 토큰 또는 직원이 입력한 6자리 코드를 받아 이용 완료로 처리한다.
export async function POST(request: NextRequest) {
  // 현장에서 연속 스캔하므로 일반 관리자 API(60/분)보다 넉넉히 둔다. 6자리 코드 대입은 이 한도로 막는다.
  const ipLimit = await checkRateLimit({
    scope: "admin-checkin:ip",
    identifier: extractClientIp(request.headers),
    limit: 120,
    windowMs: 60_000,
  });
  if (!ipLimit.ok) return rateLimitedJsonResponse(ipLimit);

  const auth = await verifyAdminTokenFromRequest(request);
  if (!auth.ok) {
    return Response.json({ message: auth.message }, { status: auth.status });
  }

  let body: CheckinBody;
  try {
    body = (await request.json()) as CheckinBody;
  } catch {
    return Response.json(
      { message: "요청 본문이 JSON 형식이 아닙니다." },
      { status: 400 },
    );
  }

  const hasToken = typeof body.token === "string" && body.token.trim() !== "";
  const hasCode = typeof body.code === "string" && body.code.trim() !== "";
  if (hasToken === hasCode) {
    return Response.json(
      { message: "token 또는 code 중 하나만 보내 주세요." },
      { status: 400 },
    );
  }

  const code = hasCode ? normalizeCheckinCode(body.code as string) : null;
  if (code !== null && !isCheckinCode(code)) {
    return Response.json(
      { status: "invalid", message: "체크인 코드는 숫자 6자리입니다." },
      { status: 400 },
    );
  }
  const token = hasToken ? (body.token as string).trim() : null;
  if (token !== null && token.length > MAX_TOKEN_LENGTH) {
    return Response.json(
      { status: "invalid", message: "올바른 체크인 QR이나 코드가 아닙니다." },
      { status: 400 },
    );
  }

  let outcome: CheckinOutcome;
  try {
    outcome = token !== null ? await checkInWithToken(token) : await checkInWithCode(code!);
  } catch (error) {
    return serverErrorResponse(
      "체크인을 처리하지 못했습니다. 다시 시도해 주세요.",
      "Failed to process admin checkin",
      error,
    );
  }

  // 화면 표시용 시설명. 못 구해도 체크인 결과는 그대로 돌려준다(gymId로 대신 표시).
  let gymName: string | null = null;
  if (outcome.reservation) {
    try {
      gymName = (await gymRepository.findById(outcome.reservation.gymId))?.name ?? null;
    } catch (error) {
      console.error("[admin checkin] 시설명 조회 실패(화면은 gymId로 표시)", error);
    }
  }

  if (!outcome.ok) {
    return Response.json(
      {
        status: outcome.status,
        message: outcome.message,
        reservation: outcome.reservation ?? null,
        gymName,
      },
      { status: failureHttpStatus[outcome.status] },
    );
  }

  // 실제로 상태가 바뀐 경우에만 기록한다(이미 체크인된 예약 재스캔은 기록하지 않는다).
  if (outcome.status === "checked-in") {
    const { reservation } = outcome;
    await safeRecordAuditLog({
      adminUid: auth.uid,
      action: AUDIT_ACTIONS.reservationCheckin,
      targetType: "reservation",
      targetId: reservation.id,
      summary: `현장 체크인 (${reservation.gymId}/${reservation.sport} ${reservation.date} ${reservation.time})`,
      metadata: {
        reservationUserId: reservation.userId,
        gymId: reservation.gymId,
        sport: reservation.sport,
        date: reservation.date,
        time: reservation.time,
        method: token !== null ? "qr" : "code",
      },
    });
  }

  return Response.json({
    status: outcome.status,
    message: outcome.message,
    reservation: outcome.reservation,
    gymName,
  });
}
