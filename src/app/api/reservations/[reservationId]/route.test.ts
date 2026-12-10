import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET } from "@/app/api/reservations/[reservationId]/route";
import {
  confirmPaymentInDb,
  preparePaymentInDb,
} from "@/lib/server/db-payment-repository";
import { createReservationInDb } from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { TEST_GYM, futureDate } from "@tests/setup-db";
import {
  createFakePaymentProvider,
  UNKNOWN_FAILURE,
  type FakePaymentProvider,
} from "@tests/fake-payment-provider";

const { verifyIdToken, notifyReservationEvent, notifyPaymentAttention, fakeHolder } =
  vi.hoisted(() => ({
    verifyIdToken: vi.fn(),
    notifyReservationEvent: vi.fn(),
    notifyPaymentAttention: vi.fn(),
    fakeHolder: { current: null as FakePaymentProvider | null },
  }));

vi.mock("@/lib/server/firebase-admin", () => ({
  getAdminAuth: () => ({ verifyIdToken }),
}));

// 결제된 예약의 환불은 실제 토스 대신 가짜 PG로 보낸다. 결제 없는 예약 취소는 이 함수를 부르지 않는다.
vi.mock("@/lib/server/payment/payment-config", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/server/payment/payment-config")>();
  return {
    ...actual,
    getPaymentProviderByName: () => {
      if (!fakeHolder.current) throw new Error("가짜 PG가 준비되지 않았다");
      return fakeHolder.current;
    },
  };
});

// 결제(가짜 PG 승인)를 거쳐 만든 예약.
async function createPaidReservation(userId: string, fake: FakePaymentProvider) {
  return createPaidReservationAt(userId, fake, "10:00");
}

async function createPaidReservationAt(
  userId: string,
  fake: FakePaymentProvider,
  time: string,
) {
  const prepared = await preparePaymentInDb({
    userId,
    draft: {
      gymId: TEST_GYM.id,
      sport: "배드민턴",
      date: futureDate(),
      time,
      paymentMethod: "card",
      phone: null,
    },
    gym: TEST_GYM,
    provider: "toss",
  });
  if (!prepared.ok) throw new Error(`prepare 실패: ${prepared.status}`);
  const confirmed = await confirmPaymentInDb({
    userId,
    orderId: prepared.payment.orderId,
    paymentKey: `pk_${prepared.payment.orderId}`,
    amount: prepared.payment.amount,
    provider: fake,
  });
  if (!confirmed.ok) throw new Error(`confirm 실패: ${confirmed.status}`);
  return { orderId: prepared.payment.orderId, reservation: confirmed.reservation };
}

vi.mock("@/lib/server/reservation-notify", () => ({ notifyReservationEvent }));
vi.mock("@/lib/server/payment-attention-notify", () => ({ notifyPaymentAttention }));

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

function requestFor(
  reservationId: string,
  idToken = "test-id-token",
  method = "GET",
) {
  return new NextRequest(
    `http://localhost:3000/api/reservations/${encodeURIComponent(reservationId)}`,
    {
      method,
      headers: { Authorization: `Bearer ${idToken}` },
    },
  );
}

function contextFor(reservationId: string) {
  return { params: Promise.resolve({ reservationId }) };
}

describe("GET /api/reservations/[reservationId]", () => {
  beforeEach(() => {
    verifyIdToken.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("로그인한 사용자는 본인 예약 단건을 조회한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "detail-user-a" });
    const created = await createReservationInDb({
      userId: "detail-user-a",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const response = await GET(
      requestFor(created.reservation.id),
      contextFor(created.reservation.id),
    );
    const body = (await response.json()) as {
      reservation?: { id?: unknown; userId?: unknown };
      gym?: { id?: unknown; name?: unknown };
      detail?: {
        cancellation?: { canCancel?: unknown; deadline?: unknown };
      };
    };

    expect(response.status).toBe(200);
    expect(body.reservation).toMatchObject({
      id: created.reservation.id,
      userId: "detail-user-a",
    });
    expect(body.detail).toMatchObject({
      cancellation: {
        canCancel: true,
      },
    });
    expect(body.gym).toMatchObject({
      id: TEST_GYM.id,
      name: TEST_GYM.name,
    });
    expect(typeof body.detail?.cancellation?.deadline).toBe("string");
  });

  it("비활성 시설의 지난 예약도 체육관 정보를 함께 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "inactive-gym-detail-user" });
    const created = await createReservationInDb({
      userId: "inactive-gym-detail-user",
      draft: {
        gymId: TEST_GYM.id,
        sport: TEST_GYM.sports[0],
        date: futureDate(),
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await prisma.reservation.update({
      where: { id: created.reservation.id },
      data: { status: "cancelled" },
    });
    await prisma.gym.update({
      where: { id: TEST_GYM.id },
      data: { isActive: false },
    });

    const response = await GET(
      requestFor(created.reservation.id),
      contextFor(created.reservation.id),
    );
    const body = (await response.json()) as {
      reservation?: { id?: unknown; status?: unknown };
      gym?: { id?: unknown; name?: unknown };
    };

    expect(response.status).toBe(200);
    expect(body.reservation).toMatchObject({
      id: created.reservation.id,
      status: "cancelled",
    });
    expect(body.gym).toMatchObject({
      id: TEST_GYM.id,
      name: TEST_GYM.name,
    });
  });

  it("Authorization 헤더가 없으면 401을 반환한다", async () => {
    const response = await GET(
      new NextRequest("http://localhost:3000/api/reservations/reservation-a"),
      contextFor("reservation-a"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toEqual(expect.any(String));
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it("ID 토큰 검증에 실패하면 401을 반환한다", async () => {
    verifyIdToken.mockRejectedValue(new Error("expired token"));

    const response = await GET(
      requestFor("reservation-a"),
      contextFor("reservation-a"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toBe("ID 토큰 검증에 실패했습니다.");
  });

  it("다른 사용자의 예약은 404로 응답한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "detail-user-b" });
    const created = await createReservationInDb({
      userId: "detail-user-a",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const response = await GET(
      requestFor(created.reservation.id),
      contextFor(created.reservation.id),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(404);
    expect(body.message).toBe("예약을 찾을 수 없습니다.");
  });

  it("결제 상태를 같이 내려준다: 현장 결제는 null, 온라인 결제는 결제 완료, 환불 처리 중, 환불 완료", async () => {
    verifyIdToken.mockResolvedValue({ uid: "detail-payment-user" });
    const onsite = await createReservationInDb({
      userId: "detail-payment-user",
      draft: { gymId: TEST_GYM.id, sport: "배드민턴", date: futureDate(), time: "12:00" },
      gym: TEST_GYM,
    });
    if (!onsite.ok) throw new Error("현장 결제 예약 생성 실패");
    const onsiteBody = (await (
      await GET(requestFor(onsite.reservation.id), contextFor(onsite.reservation.id))
    ).json()) as { payment?: unknown };
    expect(onsiteBody.payment).toBeNull();

    const fake = createFakePaymentProvider();
    fakeHolder.current = fake;
    try {
      const { orderId, reservation } = await createPaidReservation("detail-payment-user", fake);
      type PaymentBody = {
        payment?: { status?: unknown; amount?: unknown; paidAt?: unknown; refundedAt?: unknown };
      };
      const readPayment = async () =>
        ((await (await GET(requestFor(reservation.id), contextFor(reservation.id))).json()) as PaymentBody)
          .payment;

      const amount = (await prisma.payment.findUniqueOrThrow({ where: { id: orderId } })).amount;
      const paid = await readPayment();
      expect(paid?.status).toBe("paid");
      expect(paid?.amount).toBe(amount);
      expect(typeof paid?.paidAt).toBe("string");
      expect(paid?.refundedAt).toBeNull();

      fake.nextCancel = UNKNOWN_FAILURE;
      await DELETE(requestFor(reservation.id, "test-id-token", "DELETE"), contextFor(reservation.id));
      expect((await readPayment())?.status).toBe("refund_pending");

      await DELETE(requestFor(reservation.id, "test-id-token", "DELETE"), contextFor(reservation.id));
      const refunded = await readPayment();
      expect(refunded?.status).toBe("refunded");
      expect(typeof refunded?.refundedAt).toBe("string");
    } finally {
      fakeHolder.current = null;
    }
  });

  it("예약에 연결된 결제의 상태가 예상 밖이면 현장 결제처럼 보이게 하지 않고 500을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "detail-payment-odd-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = createFakePaymentProvider();
    fakeHolder.current = fake;
    try {
      const { orderId, reservation } = await createPaidReservation("detail-payment-odd-user", fake);
      await prisma.payment.update({ where: { id: orderId }, data: { status: "confirming" } });

      const response = await GET(requestFor(reservation.id), contextFor(reservation.id));
      expect(response.status).toBe(500);
    } finally {
      fakeHolder.current = null;
    }
  });

  it("예약 상세 조회 중 서버 오류가 발생하면 500을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "detail-error-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma.reservation, "findFirst").mockRejectedValueOnce(
      new Error("database offline"),
    );

    const response = await GET(
      requestFor("reservation-error"),
      contextFor("reservation-error"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(500);
    expect(body.message).toBe("예약 상세를 불러오지 못했습니다.");
  });
});

describe("DELETE /api/reservations/[reservationId]", () => {
  beforeEach(() => {
    verifyIdToken.mockReset();
    notifyReservationEvent.mockReset();
    notifyPaymentAttention.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("본인 예약을 취소하고 같은 요청을 반복하면 unchanged로 응답한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "cancel-route-user-a" });
    const date = futureDate();
    const created = await createReservationInDb({
      userId: "cancel-route-user-a",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const firstResponse = await DELETE(
      requestFor(created.reservation.id, "test-id-token", "DELETE"),
      contextFor(created.reservation.id),
    );
    const firstBody = (await firstResponse.json()) as {
      status?: unknown;
      reservation?: { status?: unknown };
      detail?: {
        cancellation?: { canCancel?: unknown; reason?: unknown };
      };
    };

    expect(firstResponse.status).toBe(200);
    expect(firstBody.status).toBe("cancelled");
    expect(firstBody.reservation).toMatchObject({ status: "cancelled" });
    expect(firstBody.detail).toMatchObject({
      cancellation: {
        canCancel: false,
        reason: "not-reserved",
      },
    });

    const secondResponse = await DELETE(
      requestFor(created.reservation.id, "test-id-token", "DELETE"),
      contextFor(created.reservation.id),
    );
    const secondBody = (await secondResponse.json()) as {
      status?: unknown;
      reservation?: { status?: unknown };
      detail?: {
        cancellation?: { canCancel?: unknown; reason?: unknown };
      };
    };

    expect(secondResponse.status).toBe(200);
    expect(secondBody.status).toBe("unchanged");
    expect(secondBody.reservation).toMatchObject({ status: "cancelled" });
    expect(secondBody.detail).toMatchObject({
      cancellation: {
        canCancel: false,
        reason: "not-reserved",
      },
    });
    // 실제 취소(cancelled)에서만 한 번 알림. 재취소(unchanged)엔 알림이 가지 않는다(멱등).
    expect(notifyReservationEvent).toHaveBeenCalledTimes(1);
    expect(notifyReservationEvent).toHaveBeenCalledWith({
      kind: "cancelled",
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
    expect(slot.reservedCount).toBe(0);
    expect(await prisma.reservationLock.count()).toBe(0);
  });

  it("다른 사용자의 예약은 403으로 응답하고 변경하지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "cancel-route-user-b" });
    const created = await createReservationInDb({
      userId: "cancel-route-user-a",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const response = await DELETE(
      requestFor(created.reservation.id, "test-id-token", "DELETE"),
      contextFor(created.reservation.id),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(403);
    expect(body.message).toBe("다른 사용자의 예약은 취소할 수 없습니다.");
    // 거부된 취소는 상태 변경이 아니므로 알림이 가지 않는다.
    expect(notifyReservationEvent).not.toHaveBeenCalled();

    const row = await prisma.reservation.findUniqueOrThrow({
      where: { id: created.reservation.id },
    });
    expect(row.status).toBe("reserved");

    // 거부된 취소가 슬롯 카운터를 감소시키지 않는지 확인 (정합성 검증).
    const slot = await prisma.reservationSlot.findUniqueOrThrow({
      where: {
        gymId_sport_date_time: {
          gymId: created.reservation.gymId,
          sport: created.reservation.sport,
          date: created.reservation.date,
          time: created.reservation.time,
        },
      },
    });
    expect(slot.reservedCount).toBe(1);
  });

  it("이미 이용 완료된 예약은 409로 응답하고 변경하지 않는다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "used-cancel-route-user" });
    const created = await createReservationInDb({
      userId: "used-cancel-route-user",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    await prisma.reservation.update({
      where: { id: created.reservation.id },
      data: { status: "used" },
    });

    const response = await DELETE(
      requestFor(created.reservation.id, "test-id-token", "DELETE"),
      contextFor(created.reservation.id),
    );
    const body = (await response.json()) as {
      status?: unknown;
      reservation?: { status?: unknown };
      detail?: { cancellation?: { reason?: unknown } };
    };

    expect(response.status).toBe(409);
    expect(body.status).toBe("not-cancellable");
    expect(body.reservation).toMatchObject({ status: "used" });
    expect(body.detail).toMatchObject({
      cancellation: { reason: "not-reserved" },
    });

    // 거부된 취소가 슬롯 카운터를 감소시키지 않는지 확인 (정합성 검증).
    // 이용 완료 상태는 슬롯 카운터를 그대로 유지하므로 1이어야 한다.
    const slot = await prisma.reservationSlot.findUniqueOrThrow({
      where: {
        gymId_sport_date_time: {
          gymId: created.reservation.gymId,
          sport: created.reservation.sport,
          date: created.reservation.date,
          time: created.reservation.time,
        },
      },
    });
    expect(slot.reservedCount).toBe(1);
  });

  it("취소 마감 시간이 지난 예약은 409로 응답하고 슬롯을 변경하지 않는다", async () => {
    // 가짜 시간을 설정해 예약 생성 시점에는 충분히 미래, 취소 시점에는
    // 2시간 이내로 보이도록 만들어 cancel-deadline-passed 분기를 실제로 트리거한다.
    const fixedDate = "2026-12-01";
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-01T06:00:00+09:00"));
      verifyIdToken.mockResolvedValue({ uid: "deadline-cancel-route-user" });
      const created = await createReservationInDb({
        userId: "deadline-cancel-route-user",
        draft: {
          gymId: TEST_GYM.id,
          sport: "배드민턴",
          date: fixedDate,
          time: "10:00",
        },
        gym: TEST_GYM,
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;

      // 예약 시작(10:00) 약 1시간 59분 전 → 2시간 컷오프 내라 취소 불가.
      vi.setSystemTime(new Date("2026-12-01T08:01:00+09:00"));

      const response = await DELETE(
        requestFor(created.reservation.id, "test-id-token", "DELETE"),
        contextFor(created.reservation.id),
      );
      const body = (await response.json()) as {
        status?: unknown;
        reservation?: { status?: unknown };
        message?: unknown;
        detail?: { cancellation?: { canCancel?: unknown; reason?: unknown } };
      };

      expect(response.status).toBe(409);
      expect(body.status).toBe("not-cancellable");
      expect(body.message).toBe(
        "이용 시작 2시간 전까지만 취소할 수 있습니다.",
      );
      expect(body.reservation).toMatchObject({ status: "reserved" });
      expect(body.detail).toMatchObject({
        cancellation: { canCancel: false, reason: "cancel-deadline-passed" },
      });

      const row = await prisma.reservation.findUniqueOrThrow({
        where: { id: created.reservation.id },
      });
      expect(row.status).toBe("reserved");

      const slot = await prisma.reservationSlot.findUniqueOrThrow({
        where: {
          gymId_sport_date_time: {
            gymId: TEST_GYM.id,
            sport: "배드민턴",
            date: fixedDate,
            time: "10:00",
          },
        },
      });
      expect(slot.reservedCount).toBe(1);
      expect(await prisma.reservationLock.count()).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("결제된 예약의 환불이 실패하면 502이고 예약을 취소하지 않는다. 다시 취소하면 환불 후 취소된다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "paid-cancel-route-user" });
    const fake = createFakePaymentProvider();
    fakeHolder.current = fake;
    try {
      const { orderId, reservation } = await createPaidReservation(
        "paid-cancel-route-user",
        fake,
      );
      fake.nextCancel = UNKNOWN_FAILURE;

      const failed = await DELETE(
        requestFor(reservation.id, "test-id-token", "DELETE"),
        contextFor(reservation.id),
      );
      const failedBody = (await failed.json()) as { status?: unknown; message?: unknown };

      expect(failed.status).toBe(502);
      expect(failedBody.status).toBe("refund-failed");
      // 환불 대기로 남는 결제는 운영자에게 알린다(개인정보 없이 예약 id만).
      expect(notifyPaymentAttention).toHaveBeenCalledTimes(1);
      expect(notifyPaymentAttention).toHaveBeenCalledWith({
        kind: "refund-failed",
        reservationId: reservation.id,
      });
      expect(typeof failedBody.message).toBe("string");
      expect(
        (await prisma.reservation.findUniqueOrThrow({ where: { id: reservation.id } })).status,
      ).toBe("reserved");
      expect(
        (await prisma.payment.findUniqueOrThrow({ where: { id: orderId } })).status,
      ).toBe("refund_pending");

      const retried = await DELETE(
        requestFor(reservation.id, "test-id-token", "DELETE"),
        contextFor(reservation.id),
      );
      expect(retried.status).toBe(200);
      expect(
        (await prisma.payment.findUniqueOrThrow({ where: { id: orderId } })).status,
      ).toBe("refunded");
      // 환불에 성공한 재시도는 알리지 않는다.
      expect(notifyPaymentAttention).toHaveBeenCalledTimes(1);
    } finally {
      fakeHolder.current = null;
    }
  });

  it("환불이 실패해 환불 대기로 남은 결제된 예약은 취소 마감이 지나도 상세에서 취소할 수 있게 내려준다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "refund-pending-detail-user" });
    const fake = createFakePaymentProvider();
    fakeHolder.current = fake;
    try {
      const { reservation } = await createPaidReservation("refund-pending-detail-user", fake);
      fake.nextCancel = UNKNOWN_FAILURE;
      await DELETE(
        requestFor(reservation.id, "test-id-token", "DELETE"),
        contextFor(reservation.id),
      );
      const { reservation: other } = await createPaidReservationAt(
        "refund-pending-detail-user",
        fake,
        "11:00",
      );

      // 09:30 으로 시계를 옮긴다. 10:00(마감 08:00)·11:00(마감 09:00) 예약 모두 취소 마감이 지났다.
      // DB 호출을 막지 않게 Date 만 바꾼다.
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date(`${futureDate()}T09:30:00+09:00`));

        const pending = await GET(requestFor(reservation.id), contextFor(reservation.id));
        const pendingBody = (await pending.json()) as {
          detail?: { cancellation?: { canCancel?: unknown } };
        };
        expect(pending.status).toBe(200);
        expect(pendingBody.detail?.cancellation?.canCancel).toBe(true);

        // 환불이 시작되지 않은 결제된 예약은 지금처럼 마감 뒤 취소할 수 없다.
        const paid = await GET(requestFor(other.id), contextFor(other.id));
        const paidBody = (await paid.json()) as {
          detail?: { cancellation?: { canCancel?: unknown } };
        };
        expect(paidBody.detail?.cancellation?.canCancel).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    } finally {
      fakeHolder.current = null;
    }
  });

  it("예약이 없으면 404를 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "missing-cancel-route-user" });

    const response = await DELETE(
      requestFor("missing-reservation", "test-id-token", "DELETE"),
      contextFor("missing-reservation"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(404);
    expect(body.message).toBe("취소할 예약을 찾을 수 없습니다.");
  });

  it("ID 토큰 검증에 실패하면 401을 반환하고 예약을 취소하지 않는다", async () => {
    verifyIdToken.mockRejectedValue(new Error("expired token"));
    const date = futureDate();
    const created = await createReservationInDb({
      userId: "cancel-auth-failed-user",
      draft: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date,
        time: "10:00",
      },
      gym: TEST_GYM,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const response = await DELETE(
      requestFor(created.reservation.id, "test-id-token", "DELETE"),
      contextFor(created.reservation.id),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toBe("ID 토큰 검증에 실패했습니다.");

    const row = await prisma.reservation.findUniqueOrThrow({
      where: { id: created.reservation.id },
    });
    expect(row.status).toBe("reserved");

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
    expect(await prisma.reservationLock.count()).toBe(1);
  });

  it("Authorization 헤더가 없으면 401을 반환한다", async () => {
    const response = await DELETE(
      new NextRequest("http://localhost:3000/api/reservations/reservation-a", {
        method: "DELETE",
      }),
      contextFor("reservation-a"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(401);
    expect(body.message).toEqual(expect.any(String));
    expect(verifyIdToken).not.toHaveBeenCalled();
  });

  it("예약 취소 중 서버 오류가 발생하면 500을 반환한다", async () => {
    verifyIdToken.mockResolvedValue({ uid: "cancel-error-user" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(prisma.reservation, "findUnique").mockRejectedValueOnce(
      new Error("database offline"),
    );

    const response = await DELETE(
      requestFor("reservation-error", "test-id-token", "DELETE"),
      contextFor("reservation-error"),
    );
    const body = (await response.json()) as { message?: unknown };

    expect(response.status).toBe(500);
    expect(body.message).toBe("예약을 취소하지 못했습니다.");
  });
});
