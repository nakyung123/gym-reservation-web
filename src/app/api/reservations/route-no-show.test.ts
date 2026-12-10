import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/reservations/route";
import { createReservationInDb } from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { TEST_GYM, futureDate } from "@tests/setup-db";

const { verifyIdToken } = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));

vi.mock("@/lib/server/firebase-admin", () => ({
  getAdminAuth: () => ({ verifyIdToken }),
}));

// 하루 한 번 크론을 기다리지 않고, 본인 예약 목록을 볼 때 체크인 마감이 지난 예약을 미이용으로 보여준다.
describe("GET /api/reservations 미이용 정리", () => {
  beforeEach(() => {
    verifyIdToken.mockReset();
    verifyIdToken.mockResolvedValue({ uid: "list-no-show-me" });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function create(userId: string, time: string) {
    const created = await createReservationInDb({
      userId,
      draft: { gymId: TEST_GYM.id, sport: "배드민턴", date: futureDate(), time },
      gym: TEST_GYM,
    });
    if (!created.ok) throw new Error(`예약 생성 실패: ${created.status}`);
    return created.reservation;
  }

  it("체크인 마감이 지난 본인 예약은 목록에서 미이용으로 나오고, 남의 예약은 건드리지 않는다", async () => {
    const past = await create("list-no-show-me", "10:00");
    const upcoming = await create("list-no-show-me", "14:00");
    const others = await create("list-no-show-other", "10:00");
    const at = new Date(`${futureDate()}T12:00:00+09:00`);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);

    const response = await GET(
      new NextRequest("http://localhost:3000/api/reservations", {
        headers: { Authorization: "Bearer test-id-token" },
      }),
    );
    const body = (await response.json()) as {
      reservations?: { id: string; status: string }[];
    };

    expect(response.status).toBe(200);
    const statusById = new Map(body.reservations?.map((r) => [r.id, r.status]));
    expect(statusById.get(past.id)).toBe("no_show");
    expect(statusById.get(upcoming.id)).toBe("reserved");
    expect(
      (await prisma.reservation.findUniqueOrThrow({ where: { id: others.id } })).status,
    ).toBe("reserved");
  });
});
