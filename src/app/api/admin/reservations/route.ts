import type { NextRequest } from "next/server";
import { isReservationStatus } from "@/lib/domain-constants";
import { isValidReservationDateValue } from "@/lib/reservation-rules";
import { verifyAdminTokenFromRequest } from "@/lib/server/admin-auth";
import { serverErrorResponse } from "@/lib/server/api-error-response";
import { sweepNoShowsBeforeRead } from "@/lib/server/no-show-sweep";
import { listAdminReservations } from "@/lib/server/db-reservation-repository";
import {
  checkRateLimit,
  extractClientIp,
  rateLimitedJsonResponse,
} from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

function parseLimit(value: string | null): number | undefined {
  if (!value) return undefined;

  const normalizedValue = value.trim();
  if (!/^\d+$/.test(normalizedValue)) {
    throw new Error("limit은 1 이상 200 이하의 정수여야 합니다.");
  }

  const limit = Number(normalizedValue);
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new Error("limit은 1 이상 200 이하의 정수여야 합니다.");
  }
  return limit;
}

export async function GET(request: NextRequest) {
  const ipLimit = await checkRateLimit({
    scope: "admin-api:ip",
    identifier: extractClientIp(request.headers),
    limit: 60,
    windowMs: 60_000,
  });
  if (!ipLimit.ok) return rateLimitedJsonResponse(ipLimit);

  const auth = await verifyAdminTokenFromRequest(request);
  if (!auth.ok) {
    return Response.json({ message: auth.message }, { status: auth.status });
  }

  const status = request.nextUrl.searchParams.get("status");
  const gymId = request.nextUrl.searchParams.get("gymId");
  const date = request.nextUrl.searchParams.get("date");
  const userId = request.nextUrl.searchParams.get("userId");

  if (status !== null && !isReservationStatus(status)) {
    return Response.json(
      { message: "status는 reserved, cancelled, used, no_show 중 하나여야 합니다." },
      { status: 400 },
    );
  }

  if (date !== null && !isValidReservationDateValue(date)) {
    return Response.json(
      { message: "date는 YYYY-MM-DD 형식이어야 합니다." },
      { status: 400 },
    );
  }

  let limit: number | undefined;
  try {
    limit = parseLimit(request.nextUrl.searchParams.get("limit"));
  } catch (error) {
    return Response.json(
      {
        message:
          error instanceof Error
            ? error.message
            : "limit 형식이 올바르지 않습니다.",
      },
      { status: 400 },
    );
  }

  // 체크인 마감이 지난 예약을 먼저 미이용으로 바꿔, 관리자 목록 상태를 지금 기준으로 맞춘다.
  await sweepNoShowsBeforeRead({}, "admin reservations");

  let reservations: Awaited<ReturnType<typeof listAdminReservations>>;
  try {
    reservations = await listAdminReservations({
      status: status ?? undefined,
      gymId: gymId ?? undefined,
      date: date ?? undefined,
      userId: userId ?? undefined,
      limit,
    });
  } catch (error) {
    return serverErrorResponse(
      "관리자 예약 목록을 불러오지 못했습니다.",
      "Failed to list admin reservations",
      error,
    );
  }

  return Response.json({ reservations });
}
