import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/admin/reservations/route";
import { verifyAdminTokenFromRequest } from "@/lib/server/admin-auth";
import {
  cancelReservationAsAdminInDb,
  createReservationInDb,
  markReservationUsedInDb,
} from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { TEST_GYM, futureDate } from "@tests/setup-db";

vi.mock("@/lib/server/admin-auth", () => ({
  verifyAdminTokenFromRequest: vi.fn(),
}));

const ADMIN_BEARER = "Bearer admin-test-id-token";

function requestFor(params: Record<string, string> = {}, bearer = ADMIN_BEARER) {
  const url = new URL("http://localhost:3000/api/admin/reservations");
  Object.entries(params).forEach(([key, value]) => {
    url.searchParams.set(key, value);
  });

  return new NextRequest(url, {
    headers: { authorization: bearer },
  });
}

function setAdminAuthOk() {
  vi.mocked(verifyAdminTokenFromRequest).mockResolvedValue({
    ok: true,
    uid: "admin-test-uid",
  });
}

function setAdminAuthError(status: 401 | 403, message: string) {
  vi.mocked(verifyAdminTokenFromRequest).mockResolvedValueOnce({
    ok: false,
    status,
    message,
  });
}

async function createReservation({
  userId,
  date,
  time,
}: {
  userId: string;
  date: string;
  time: string;
}) {
  const created = await createReservationInDb({
    userId,
    draft: {
      gymId: TEST_GYM.id,
      sport: "배드민턴",
      date,
      time,
    },
    gym: TEST_GYM,
  });
  expect(created.ok).toBe(true);
  if (!created.ok) throw new Error(created.message);
  return created.reservation;
}

describe("GET /api/admin/reservations", () => {
  beforeEach(() => {
    setAdminAuthOk();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("관리자 인증이 있으면 필터 조건에 맞는 예약 목록을 반환한다", async () => {
    const date = futureDate();
    const target = await createReservation({
      userId: "admin-list-user-a",
      date,
      time: "10:00",
    });
    const used = await createReservation({
      userId: "admin-list-user-b",
      date,
      time: "11:00",
    });
    const otherDate = await createReservation({
      userId: "admin-list-user-a",
      date: futureDate(8),
      time: "10:00",
    });
    await markReservationUsedInDb(used.id);

    const response = await GET(
      requestFor({
        status: "reserved",
        gymId: TEST_GYM.id,
        date,
        userId: "admin-list-user-a",
        limit: "10",
      }),
    );
    const body = (await response.json()) as {
      reservations?: Array<{ id?: unknown; status?: unknown; userId?: unknown }>;
    };

    expect(response.status).toBe(200);
    expect(body.reservations).toEqual([
      expect.objectContaining({
        id: target.id,
        status: "reserved",
        userId: "admin-list-user-a",
      }),
    ]);
    expect(body.reservations).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: used.id }),
        expect.objectContaining({ id: otherDate.id }),
      ]),
    );
  });

  it("limit이 있으면 응답 개수를 제한한다", async () => {
    const date = futureDate();
    await createReservation({
      userId: "admin-limit-user-a",
      date,
      time: "10:00",
    });
    await createReservation({
      userId: "admin-limit-user-b",
      date,
      time: "11:00",
    });

    const response = await GET(requestFor({ limit: "1" }));
    const body = (await response.json()) as { reservations?: unknown[] };

    expect(response.status).toBe(200);
    expect(body.reservations).toHaveLength(1);
  });

  it("Authorization 헤더가 없으면 401을 반환한다", async () => {
    setAdminAuthError(401, "관리자 인증이 필요합니다.");

    const response = await GET(
      new NextRequest("http://localhost:3000/api/admin/reservations"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toBe("관리자 인증이 필요합니다.");
  });

  it("admin claim이 없으면 403을 반환한다", async () => {
    setAdminAuthError(403, "관리자 권한이 없습니다.");

    const response = await GET(requestFor());
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(403);
    expect(body.message).toBe("관리자 권한이 없습니다.");
  });

  it("status가 올바르지 않으면 400을 반환한다", async () => {
    const response = await GET(requestFor({ status: "pending" }));
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe(
      "status는 reserved, cancelled, used, no_show 중 하나여야 합니다.",
    );
  });

  it("date 형식이 올바르지 않으면 400을 반환한다", async () => {
    const response = await GET(requestFor({ date: "2026/05/13" }));
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe("date는 YYYY-MM-DD 형식이어야 합니다.");
  });

  it("존재하지 않는 날짜면 400을 반환한다", async () => {
    const response = await GET(requestFor({ date: "2026-02-30" }));
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe("date는 YYYY-MM-DD 형식이어야 합니다.");
  });

  it("limit이 정수 문자열이 아니면 400을 반환한다", async () => {
    const response = await GET(requestFor({ limit: "2abc" }));
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe("limit은 1 이상 200 이하의 정수여야 합니다.");
  });

  it("limit 범위를 벗어나면 400을 반환한다", async () => {
    const response = await GET(requestFor({ limit: "201" }));
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe("limit은 1 이상 200 이하의 정수여야 합니다.");
  });

  it("취소된 예약도 status 필터로 조회할 수 있다", async () => {
    const date = futureDate();
    const cancelled = await createReservation({
      userId: "admin-cancelled-list-user",
      date,
      time: "10:00",
    });
    await cancelReservationAsAdminInDb(cancelled.id);

    const response = await GET(requestFor({ status: "cancelled" }));
    const body = (await response.json()) as {
      reservations?: Array<{ id?: unknown; status?: unknown }>;
    };

    expect(response.status).toBe(200);
    expect(body.reservations).toEqual([
      expect.objectContaining({
        id: cancelled.id,
        status: "cancelled",
      }),
    ]);
  });

  it("관리자 예약 목록 조회 중 서버 오류가 발생하면 500을 반환한다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // DB가 계속 응답하지 않는 상황. 조회 전 미이용 정리도 같은 호출을 쓰므로 한 번만 실패시키면
    // 정리 단계가 그 실패를 가져가(정리 실패는 조회를 막지 않음) 목록은 성공해 버린다.
    vi.spyOn(prisma.reservation, "findMany").mockRejectedValue(
      new Error("database offline"),
    );

    const response = await GET(requestFor());
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(500);
    expect(body.message).toBe("관리자 예약 목록을 불러오지 못했습니다.");
  });
});
