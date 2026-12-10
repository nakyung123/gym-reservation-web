import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/cron/no-show-sweep/route";
import { createReservationInDb } from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { TEST_GYM, futureDate } from "@tests/setup-db";

const SECRET = "test-cron-secret";

function request(authorization?: string): Request {
  return new Request("http://localhost/api/cron/no-show-sweep", {
    headers: authorization ? { authorization } : {},
  });
}

async function createReservation() {
  const created = await createReservationInDb({
    userId: "cron-no-show-user",
    draft: { gymId: TEST_GYM.id, sport: "배드민턴", date: futureDate(), time: "10:00" },
    gym: TEST_GYM,
  });
  if (!created.ok) throw new Error(`예약 생성 실패: ${created.status}`);
  return created.reservation;
}

describe("GET /api/cron/no-show-sweep", () => {
  const originalSecret = process.env.CRON_SECRET;

  beforeEach(() => {
    process.env.CRON_SECRET = SECRET;
  });

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.CRON_SECRET;
    } else {
      process.env.CRON_SECRET = originalSecret;
    }
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("CRON_SECRET이 없으면 500이고 정리를 하지 않는다", async () => {
    delete process.env.CRON_SECRET;
    vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await GET(request(`Bearer ${SECRET}`));

    expect(response.status).toBe(500);
  });

  it("인증 헤더가 틀리면 401", async () => {
    const response = await GET(request("Bearer wrong"));
    expect(response.status).toBe(401);
  });

  it("체크인 마감이 지난 예약을 미이용으로 바꾸고 건수를 알려준다", async () => {
    const reservation = await createReservation();
    // 예약일 23:00(KST)으로 시계를 옮긴다. DB 호출을 막지 않게 Date 만 바꾼다.
    const at = new Date(`${futureDate()}T23:00:00+09:00`);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);

    const response = await GET(request(`Bearer ${SECRET}`));
    const body = (await response.json()) as { ok?: unknown; markedCount?: unknown };

    expect(response.status).toBe(200);
    expect(body).toEqual({ ok: true, markedCount: 1 });
    expect(
      (await prisma.reservation.findUniqueOrThrow({ where: { id: reservation.id } })).status,
    ).toBe("no_show");
  });
});
