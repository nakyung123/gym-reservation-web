import { Prisma } from "@prisma/client";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/reservations/route";
import { gymRepository } from "@/lib/gym-repository-provider";
import { updateAdminGym } from "@/lib/server/db-gym-admin-repository";
import { createReservationInDb } from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { TEST_GYM, futureDate } from "@tests/setup-db";

const { verifyIdToken, notifyReservationEvent } = vi.hoisted(() => ({
  verifyIdToken: vi.fn(),
  notifyReservationEvent: vi.fn(),
}));

vi.mock("@/lib/server/firebase-admin", () => ({
  getAdminAuth: () => ({ verifyIdToken }),
}));

vi.mock("@/lib/server/reservation-notify", () => ({ notifyReservationEvent }));

// after()를 즉시 실행으로 대체 → 응답 후 콜백(알림)을 테스트에서 동기로 관찰한다.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (fn: () => unknown) => {
      void fn();
    },
  };
});

function authHeaders(idToken = "test-id-token") {
  return { Authorization: `Bearer ${idToken}` };
}

function getRequest(idToken = "test-id-token") {
  return new NextRequest("http://localhost:3000/api/reservations", {
    headers: authHeaders(idToken),
  });
}

function getRequestWithQuery(query: string, idToken = "test-id-token") {
  return new NextRequest(`http://localhost:3000/api/reservations?${query}`, {
    headers: authHeaders(idToken),
  });
}

function postRequest(body: unknown, idToken = "test-id-token") {
  return new NextRequest("http://localhost:3000/api/reservations", {
    method: "POST",
    headers: {
      ...authHeaders(idToken),
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

describe("GET /api/reservations", () => {
  beforeEach(() => {
    verifyIdToken.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("로그인한 사용자의 예약만 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-user-a" });
    const date = futureDate();
    const own = await createReservationInDb({
      userId: "route-user-a",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    const other = await createReservationInDb({
      userId: "route-user-b",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(own.ok).toBe(true);
    expect(other.ok).toBe(true);
    if (!own.ok || !other.ok) return;

    const response = await GET(getRequest());
    const body = (await response.json()) as {
      reservations?: Array<{ id?: unknown; userId?: unknown }>;
    };

    expect(response.status).toBe(200);
    expect(body.reservations).toEqual([
      expect.objectContaining({
        id: own.reservation.id,
        userId: "route-user-a",
      }),
    ]);
  });

  // 예약 폼이 쓰는 슬롯 단위 필터. 전체 목록을 받지 않고 판정에 필요한 범위만 받는다.
  it("gymId·sport·date 필터로 해당 범위의 예약만 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-filter-user" });
    const date = futureDate();
    const otherDate = futureDate(5);

    const target = await createReservationInDb({
      userId: "route-filter-user",
      draft: { gymId: TEST_GYM.id, sport: "배드민턴", date, time: "10:00" },
      gym: TEST_GYM,
    });
    const otherDay = await createReservationInDb({
      userId: "route-filter-user",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: otherDate,
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(target.ok).toBe(true);
    expect(otherDay.ok).toBe(true);
    if (!target.ok || !otherDay.ok) return;

    const response = await GET(
      getRequestWithQuery(
        `status=reserved&gymId=${TEST_GYM.id}&sport=${encodeURIComponent("배드민턴")}&date=${date}`,
      ),
    );
    const body = (await response.json()) as {
      reservations?: Array<{ id?: unknown }>;
    };

    expect(response.status).toBe(200);
    // 다른 날짜 예약은 제외된다.
    expect(body.reservations).toEqual([
      expect.objectContaining({ id: target.reservation.id }),
    ]);
  });

  it("필터 없이 호출하면 기존처럼 전체 목록을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-nofilter-user" });
    const date = futureDate();
    const first = await createReservationInDb({
      userId: "route-nofilter-user",
      draft: { gymId: TEST_GYM.id, sport: "배드민턴", date, time: "10:00" },
      gym: TEST_GYM,
    });
    const second = await createReservationInDb({
      userId: "route-nofilter-user",
      draft: { gymId: TEST_GYM.id, sport: "배드민턴", date, time: "11:00" },
      gym: TEST_GYM,
    });
    expect(first.ok && second.ok).toBe(true);

    const response = await GET(getRequest());
    const body = (await response.json()) as { reservations?: unknown[] };

    expect(response.status).toBe(200);
    expect(body.reservations).toHaveLength(2);
  });

  it("sport 값이 올바르지 않으면 400을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-bad-sport-user" });

    const response = await GET(getRequestWithQuery("sport=수영구"));

    expect(response.status).toBe(400);
  });

  it("date 형식이 올바르지 않으면 400을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-bad-date-user" });

    const response = await GET(getRequestWithQuery("date=2026-13-45"));

    expect(response.status).toBe(400);
  });

  it("page를 주면 페이지 단위로 자르고 전체 건수를 함께 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-page-user" });
    const date = futureDate();
    // RESERVATION_PAGE_SIZE(10)보다 많은 12건을 만든다.
    for (let i = 0; i < 12; i += 1) {
      await prisma.reservation.create({
        data: {
          id: `route-page-${i}`,
          userId: "route-page-user",
          gymId: TEST_GYM.id,
          sport: TEST_GYM.sports[0],
          date,
          time: "10:00",
          price: 10000,
          status: "reserved",
          activeKey: `route-page-${i}-key`,
          createdAt: new Date(Date.now() - i * 60000),
        },
      });
    }

    const first = await GET(getRequestWithQuery("page=1"));
    const firstBody = (await first.json()) as {
      reservations?: unknown[];
      total?: number;
    };
    expect(first.status).toBe(200);
    expect(firstBody.reservations).toHaveLength(10);
    expect(firstBody.total).toBe(12);

    const second = await GET(getRequestWithQuery("page=2"));
    const secondBody = (await second.json()) as {
      reservations?: unknown[];
      total?: number;
    };
    expect(second.status).toBe(200);
    expect(secondBody.reservations).toHaveLength(2);
    expect(secondBody.total).toBe(12);
  });

  it("범위를 넘는 page는 마지막 페이지로 클램프한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-clamp-user" });
    const date = futureDate();
    for (let i = 0; i < 12; i += 1) {
      await prisma.reservation.create({
        data: {
          id: `route-clamp-${i}`,
          userId: "route-clamp-user",
          gymId: TEST_GYM.id,
          sport: TEST_GYM.sports[0],
          date,
          time: "10:00",
          price: 10000,
          status: "reserved",
          activeKey: `route-clamp-${i}-key`,
          createdAt: new Date(Date.now() - i * 60000),
        },
      });
    }

    // 12건 → 2페이지가 마지막. 99를 요청해도 빈 표가 아니라 마지막 페이지가 온다.
    const response = await GET(getRequestWithQuery("page=99"));
    const body = (await response.json()) as {
      reservations?: unknown[];
      total?: number;
    };

    expect(response.status).toBe(200);
    expect(body.total).toBe(12);
    expect(body.reservations).toHaveLength(2);
  });

  it("예약이 하나도 없으면 범위 밖 page도 빈 목록을 준다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-empty-clamp-user" });

    const response = await GET(getRequestWithQuery("page=5"));
    const body = (await response.json()) as {
      reservations?: unknown[];
      total?: number;
    };

    expect(response.status).toBe(200);
    expect(body.total).toBe(0);
    expect(body.reservations).toHaveLength(0);
  });

  it("page가 1 미만이거나 정수가 아니면 400을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "route-bad-page-user" });

    expect((await GET(getRequestWithQuery("page=0"))).status).toBe(400);
    expect((await GET(getRequestWithQuery("page=-1"))).status).toBe(400);
    expect((await GET(getRequestWithQuery("page=abc"))).status).toBe(400);
    expect((await GET(getRequestWithQuery("page=1.5"))).status).toBe(400);
  });

  it("Authorization 헤더가 없으면 401을 반환한다", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/reservations"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toEqual(expect.any(String));
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it("ID 토큰 검증에 실패하면 401을 반환한다", async () => {
    verifyIdToken.mockRejectedValue(new Error("expired token"));

    const response = await GET(getRequest());
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toBe("ID 토큰 검증에 실패했습니다.");
  });

  it("예약 목록 조회 중 서버 오류가 발생하면 500을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "list-error-route-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    // DB가 계속 응답하지 않는 상황. 조회 전 미이용 정리도 같은 호출을 쓰므로 한 번만 실패시키면
    // 정리 단계가 그 실패를 가져가(정리 실패는 조회를 막지 않음) 목록은 성공해 버린다.
    vi.spyOn(prisma.reservation, "findMany").mockRejectedValue(
      new Error("database offline"),
    );

    const response = await GET(getRequest());
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(500);
    expect(body.message).toBe("예약 목록을 불러오지 못했습니다.");
  });
});

describe("POST /api/reservations", () => {
  beforeEach(() => {
    verifyIdToken.mockReset();
    notifyReservationEvent.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("결제 모드(PAYMENT_PROVIDER=toss)에서는 결제 없이 예약을 만들지 않고 409 payment-required를 돌려준다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "create-route-user" });
    vi.stubEnv("PAYMENT_PROVIDER", "toss");
    try {
      const response = await POST(
        postRequest({
          gymId: TEST_GYM.id,
          sport: "배드민턴",
          date: futureDate(),
          time: "10:00",
        }),
      );
      const body = (await response.json()) as { status?: unknown };

      expect(response.status).toBe(409);
      expect(body.status).toBe("payment-required");
      expect(await prisma.reservation.count()).toBe(0);
      expect(await prisma.reservationSlot.count()).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("올바른 요청이면 예약을 생성하고 슬롯 카운터를 증가시킨다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "create-route-user" });
    const date = futureDate();

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "10:00",
      }),
    );
    const body = (await response.json()) as {
      status?: unknown;
      reservation?: { userId?: unknown; gymId?: unknown; price?: unknown };
    };

    expect(response.status).toBe(201);
    expect(body.status).toBe("created");
    expect(body.reservation).toMatchObject({
      userId: "create-route-user",
      gymId: TEST_GYM.id,
      price: 12000,
    });
    // 생성 성공 시 즉시 알림이 슬롯 정보로 호출된다(PII 없이).
    expect(notifyReservationEvent).toHaveBeenCalledWith({
      kind: "created",
      gymName: TEST_GYM.name,
      sport: "배드민턴",
      date,
      time: "10:00",
      // 고객 메일용 예약 본체도 함께 넘긴다.
      reservation: expect.objectContaining({ userId: expect.any(String) }),
    });

    const slot = await prisma.reservationSlot.findUniqueOrThrow({
      where: {
        gymId_sport_date_time: {
          gymId: TEST_GYM.id,
          sport: "배드민턴",
          date,
          time: "10:00",
        },
      },
    });
    expect(slot.reservedCount).toBe(1);
  });

  it("요청 본문에 price가 있어도 서버 기준 sport 가격으로 예약 금액을 저장한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "server-price-user" });
    const date = futureDate(1);

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "11:00",
        price: 1,
      }),
    );
    const body = (await response.json()) as {
      reservation?: { id?: unknown; price?: unknown };
    };

    expect(response.status).toBe(201);
    expect(body.reservation?.price).toBe(12000);

    const stored = await prisma.reservation.findUniqueOrThrow({
      where: { id: String(body.reservation?.id) },
    });
    expect(stored.price).toBe(12000);
  });

  it("people을 보내면 저장가 = 단가 × 인원으로 합산 저장된다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "people-route-user" });
    const date = futureDate(2);

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "11:00",
        people: 3,
      }),
    );
    const body = (await response.json()) as {
      reservation?: { id?: unknown; price?: unknown };
    };

    expect(response.status).toBe(201);
    // 배드민턴 단가 12000 × 3명
    expect(body.reservation?.price).toBe(36000);

    const stored = await prisma.reservation.findUniqueOrThrow({
      where: { id: String(body.reservation?.id) },
    });
    expect(stored.price).toBe(36000);
  });

  it("phone을 보내면 이 예약 건의 연락처로 저장된다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "phone-route-user" });
    const date = futureDate(4);

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "12:00",
        phone: "010-1234-5678",
      }),
    );
    const body = (await response.json()) as {
      reservation?: { id?: unknown; phone?: unknown };
    };

    expect(response.status).toBe(201);
    expect(body.reservation?.phone).toBe("010-1234-5678");

    const stored = await prisma.reservation.findUniqueOrThrow({
      where: { id: String(body.reservation?.id) },
    });
    expect(stored.phone).toBe("010-1234-5678");
  });

  it("phone 미전송 시 null로 저장된다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "phone-null-route-user" });
    const date = futureDate(4);

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "14:00",
      }),
    );
    const body = (await response.json()) as {
      reservation?: { id?: unknown; phone?: unknown };
    };

    expect(response.status).toBe(201);
    expect(body.reservation?.phone).toBeNull();

    const stored = await prisma.reservation.findUniqueOrThrow({
      where: { id: String(body.reservation?.id) },
    });
    expect(stored.phone).toBeNull();
  });

  it("형식이 잘못된 phone은 400으로 거부하고 예약을 만들지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "phone-invalid-route-user" });

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(4),
        time: "12:00",
        phone: "abc-123",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe(
      "연락처는 숫자와 하이픈(-)만, 숫자 9자리 이상이어야 합니다.",
    );
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("정원을 초과한 people은 422 rejected로 응답하고 예약을 만들지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "people-over-route-user" });
    const date = futureDate(3);

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "12:00",
        people: 5,
      }),
    );
    const body = (await response.json()) as { status?: unknown };

    expect(response.status).toBe(422);
    expect(body.status).toBe("rejected");
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("people이 number가 아니면 400으로 거부한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "people-bad-route-user" });
    const date = futureDate(4);

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "13:00",
        people: "3",
      }),
    );

    expect(response.status).toBe(400);
  });

  it("같은 사용자의 같은 활성 예약은 409 duplicate로 응답하고 슬롯을 다시 늘리지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "duplicate-route-user" });
    const date = futureDate();
    const body = {
      gymId: TEST_GYM.id,
      sport: "배드민턴",
      date,
      time: "10:00",
    };

    const firstResponse = await POST(postRequest(body));
    const secondResponse = await POST(postRequest(body));
    const secondBody = (await secondResponse.json()) as {
      status?: unknown;
      reservation?: { userId?: unknown };
    };

    expect(firstResponse.status).toBe(201);
    expect(secondResponse.status).toBe(409);
    expect(secondBody.status).toBe("duplicate");
    expect(secondBody.reservation).toMatchObject({
      userId: "duplicate-route-user",
    });
    // 첫 생성만 알림. duplicate(409)는 새 예약이 아니므로 알림이 추가로 가지 않는다.
    expect(notifyReservationEvent).toHaveBeenCalledTimes(1);

    const slot = await prisma.reservationSlot.findUniqueOrThrow({
      where: {
        gymId_sport_date_time: {
          gymId: TEST_GYM.id,
          sport: "배드민턴",
          date,
          time: "10:00",
        },
      },
    });
    expect(slot.reservedCount).toBe(1);
  });

  it("정원이 가득 찬 슬롯이면 409 full로 응답한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "full-route-user-e" });
    const date = futureDate();
    const draft = {
      gymId: TEST_GYM.id,
      sport: "배드민턴" as const,
      date,
      time: "10:00",
    };

    for (const userId of [
      "full-route-user-a",
      "full-route-user-b",
      "full-route-user-c",
      "full-route-user-d",
    ]) {
      const created = await createReservationInDb({
        userId,
        draft,
        gym: TEST_GYM,
      });
      expect(created.ok).toBe(true);
    }

    const response = await POST(postRequest(draft));
    const body = (await response.json()) as {
      status?: unknown;
      slot?: { status?: unknown; remaining?: unknown };
    };

    expect(response.status).toBe(409);
    expect(body.status).toBe("full");
    expect(body.slot).toMatchObject({
      status: "full",
      remaining: 0,
    });
  });

  it("본문 형식이 올바르지 않으면 400을 반환하고 예약을 만들지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "invalid-body-route-user" });

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "축구",
        date: futureDate(),
        time: "10:00",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe("요청 본문이 올바르지 않습니다.");
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("malformed JSON returns 400 and does not create a reservation", async () => {
    verifyIdToken.mockResolvedValue({ uid: "malformed-json-route-user" });

    const response = await POST(
      new NextRequest("http://localhost:3000/api/reservations", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "Content-Type": "application/json",
        },
        body: "{invalid-json",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(400);
    expect(body.message).toBe("요청 본문이 JSON 형식이 아닙니다.");
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("체육관이 없으면 404를 반환하고 예약을 만들지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "missing-gym-route-user" });

    const response = await POST(
      postRequest({
        gymId: "missing-gym",
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(404);
    expect(body.message).toBe("체육관 정보를 찾을 수 없습니다.");
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("비활성 체육관이면 404를 반환하고 예약을 만들지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "inactive-gym-route-user" });
    const updated = await updateAdminGym(TEST_GYM.id, {
      ...TEST_GYM,
      isActive: false,
    });
    expect(updated.ok).toBe(true);

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: TEST_GYM.sports[0],
        date: futureDate(),
        time: "10:00",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(404);
    expect(body.message).toBe("체육관 정보를 찾을 수 없습니다.");
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("존재하지 않는 날짜면 422를 반환하고 예약을 만들지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "invalid-date-route-user" });

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: TEST_GYM.sports[0],
        date: "2026-02-30",
        time: "10:00",
      }),
    );
    const body = (await response.json()) as {
      status?: unknown;
      message?: unknown;
    };

    expect(response.status).toBe(422);
    expect(body.status).toBe("rejected");
    expect(body.message).toBe(
      "예약 날짜 또는 시간 형식이 올바르지 않습니다.",
    );
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("체육관이 지원하지 않는 종목이면 422를 반환하고 예약을 만들지 않는다", async () => {
    // TEST_GYM은 배드민턴/농구만 지원하므로 "풋살"은 유효한 Sport지만
    // 해당 체육관 정책상 거부되어 sport-unavailable 분기로 들어가야 한다.
    verifyIdToken.mockResolvedValue({ uid: "sport-unavailable-route-user" });

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "풋살",
        date: futureDate(),
        time: "10:00",
      }),
    );
    const body = (await response.json()) as {
      status?: unknown;
      message?: unknown;
    };

    expect(response.status).toBe(422);
    expect(body.status).toBe("rejected");
    expect(body.message).toBe(
      "선택한 종목은 이 체육관에서 예약할 수 없습니다.",
    );
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("체육관 운영시간에 없는 시간대면 422를 반환하고 예약을 만들지 않는다", async () => {
    // TEST_GYM.availableTimes = [10:00, 11:00, 12:00, 14:00]
    // 13:00은 형식은 정상이지만 운영시간이 아니라 time-unavailable 분기로 가야 한다.
    verifyIdToken.mockResolvedValue({ uid: "time-unavailable-route-user" });

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: TEST_GYM.sports[0],
        date: futureDate(),
        time: "13:00",
      }),
    );
    const body = (await response.json()) as {
      status?: unknown;
      message?: unknown;
    };

    expect(response.status).toBe(422);
    expect(body.status).toBe("rejected");
    expect(body.message).toBe(
      "선택한 시간은 이 체육관에서 예약할 수 없습니다.",
    );
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("ID 토큰 검증에 실패하면 401을 반환하고 예약을 만들지 않는다", async () => {
    verifyIdToken.mockRejectedValue(new Error("expired token"));

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: TEST_GYM.sports[0],
        date: futureDate(),
        time: "10:00",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toBe("ID 토큰 검증에 실패했습니다.");
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("Authorization 헤더가 없으면 401을 반환하고 본문을 처리하지 않는다", async () => {
    const response = await POST(
      new NextRequest("http://localhost:3000/api/reservations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          gymId: TEST_GYM.id,
          sport: "배드민턴",
          date: futureDate(),
          time: "10:00",
        }),
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toEqual(expect.any(String));
    expect(verifyIdToken).not.toHaveBeenCalled();
    expect(await prisma.reservation.count()).toBe(0);
  });

  it("예약 생성 중 서버 오류가 발생하면 500을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "create-error-route-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma.reservation, "findMany").mockRejectedValueOnce(
      new Error("database offline"),
    );

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(500);
    expect(body.message).toBe("예약 요청을 처리하지 못했습니다.");
  });

  // 과부하: DB 연결을 기다리다 실패하면 마감·서버 오류와 구분되는 503 busy 로 다시 시도를 안내한다.
  // Prisma 6.19.3 엔진 문장(2026-11-23 부하 측정의 500 원인 코드 P2028).
  function busyError(code: "P2024" | "P2028", message: string) {
    return new Prisma.PrismaClientKnownRequestError(message, {
      code,
      clientVersion: "6.19.3",
    });
  }

  async function expectBusyResponse(response: Response) {
    const body = (await response.json()) as {
      status?: unknown;
      message?: unknown;
    };
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("5");
    expect(body).toEqual({
      status: "busy",
      message:
        "지금 예약 요청이 많아 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",
    });
    // 503 분기에서 route 가 예약·잠금·슬롯 카운터를 더 쓰지 않는다. 실패는 목으로 넣어 쿼리가 실행되지 않으므로
    // 롤백은 여기서 검사하지 않는다. 시간 초과 뒤 롤백의 근거는 load-test/runs/2026-12-08-booking-overload.md 재현 B·B2.
    expect(await prisma.reservation.count()).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
    expect(
      await prisma.reservationSlot.count({
        where: { reservedCount: { gt: 0 } },
      }),
    ).toBe(0);
    expect(notifyReservationEvent).not.toHaveBeenCalled();
  }

  it("예약 트랜잭션이 시작 시간 초과(P2028)로 실패하면 503 busy 를 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "busy-tx-route-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma, "$transaction").mockRejectedValueOnce(
      busyError(
        "P2028",
        "Transaction API error: Unable to start a transaction in the given time.",
      ),
    );

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      }),
    );

    await expectBusyResponse(response);
  });

  it("중복 확인 조회가 연결 풀 대기 초과(P2024)로 실패하면 503 busy 를 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "busy-pool-route-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma.reservation, "findMany").mockRejectedValueOnce(
      busyError(
        "P2024",
        "Timed out fetching a new connection from the connection pool. More info: http://pris.ly/d/connection-pool (Current connection pool timeout: 10, connection limit: 13)",
      ),
    );

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      }),
    );

    await expectBusyResponse(response);
  });

  it("체육관 조회가 연결 풀 대기 초과(P2024)로 실패하면 503 busy 를 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "busy-gym-route-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(gymRepository, "findById").mockRejectedValueOnce(
      busyError(
        "P2024",
        "Timed out fetching a new connection from the connection pool. More info: http://pris.ly/d/connection-pool (Current connection pool timeout: 10, connection limit: 13)",
      ),
    );

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      }),
    );

    await expectBusyResponse(response);
  });

  it("체육관 조회가 바쁨이 아닌 오류로 실패하면 지금처럼 500 을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "gym-error-route-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(gymRepository, "findById").mockRejectedValueOnce(
      new Error("database offline"),
    );

    const response = await POST(
      postRequest({
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      }),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(500);
    expect(body.message).toBe("체육관 정보를 불러오지 못했습니다.");
  });
});
