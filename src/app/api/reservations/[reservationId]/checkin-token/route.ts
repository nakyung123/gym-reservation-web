import type { NextRequest } from "next/server";
import { checkCheckinWindow, type CheckinCredentials } from "@/lib/checkin-rules";
import { serverErrorResponse } from "@/lib/server/api-error-response";
import { verifyIdTokenFromRequest } from "@/lib/server/auth";
import { issueCheckinCredentials } from "@/lib/server/checkin-token";
import {
  getUserReservationDetailById,
  hasPendingRefund,
} from "@/lib/server/db-reservation-repository";
import { checkRateLimit, rateLimitedJsonResponse } from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ reservationId: string }> };

// 본인 예약의 현장 체크인 QR 토큰·6자리 코드를 발급한다.
// 화면은 30초마다 다시 부른다. 체크인 구간(시작 30분 전~종료) 밖이면 발급하지 않는다.
export async function GET(request: NextRequest, ctx: Context) {
  const auth = await verifyIdTokenFromRequest(request);
  if (!auth.ok) {
    return Response.json({ message: auth.message }, { status: auth.status });
  }

  // 정상 사용은 1분에 2~3번이다. 반복 호출만 막는다.
  const limit = await checkRateLimit({
    scope: "checkin-token:uid",
    identifier: auth.uid,
    limit: 20,
    windowMs: 60_000,
  });
  if (!limit.ok) return rateLimitedJsonResponse(limit);

  const { reservationId } = await ctx.params;
  let record: Awaited<ReturnType<typeof getUserReservationDetailById>>;
  let refundPending = false;
  try {
    record = await getUserReservationDetailById(auth.uid, reservationId);
    if (record) refundPending = await hasPendingRefund(record.reservation.id);
  } catch (error) {
    return serverErrorResponse(
      "체크인 QR을 준비하지 못했습니다.",
      "Failed to load reservation for checkin token",
      error,
    );
  }
  if (!record) {
    return Response.json({ message: "예약을 찾을 수 없습니다." }, { status: 404 });
  }

  const { reservation } = record;
  if (reservation.status !== "reserved") {
    return Response.json(
      {
        status: "not-usable",
        message:
          reservation.status === "used"
            ? "이미 체크인된 예약입니다."
            : reservation.status === "no_show"
              ? "체크인 시간이 지나 미이용 처리된 예약입니다."
              : "취소된 예약은 체크인할 수 없습니다.",
      },
      { status: 409 },
    );
  }
  if (refundPending) {
    return Response.json(
      {
        status: "not-usable",
        message: "환불 처리 중인 예약이라 체크인할 수 없습니다.",
      },
      { status: 409 },
    );
  }

  const window = checkCheckinWindow(reservation);
  if (!window.ok) {
    if (window.reason === "invalid-schedule") {
      return Response.json(
        { status: "not-usable", message: "예약 시간 정보가 올바르지 않습니다." },
        { status: 409 },
      );
    }
    return Response.json(
      {
        status: window.reason,
        message:
          window.reason === "too-early"
            ? "체크인은 이용 시작 30분 전부터 할 수 있습니다."
            : "체크인 시간이 지났습니다.",
        window: {
          opensAt: window.window.opensAt.toISOString(),
          closesAt: window.window.closesAt.toISOString(),
        },
      },
      { status: 409 },
    );
  }

  const now = new Date();
  let issued: ReturnType<typeof issueCheckinCredentials>;
  try {
    issued = issueCheckinCredentials(reservation.id, now);
  } catch (error) {
    // CHECKIN_TOKEN_SECRET 미설정 등 서버 설정 문제. 비밀 값은 응답·로그에 넣지 않는다.
    return serverErrorResponse(
      "체크인 QR을 준비하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      "Failed to issue checkin token",
      error,
    );
  }

  const body: CheckinCredentials = {
    token: issued.token,
    code: issued.code,
    issuedAt: now.toISOString(),
    refreshAt: issued.refreshAt.toISOString(),
    expiresAt: issued.expiresAt.toISOString(),
    window: {
      opensAt: window.window.opensAt.toISOString(),
      closesAt: window.window.closesAt.toISOString(),
    },
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store" } });
}
