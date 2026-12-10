import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/payments/webhook/route";
import {
  confirmPaymentInDb,
  preparePaymentInDb,
} from "@/lib/server/db-payment-repository";
import { cancelReservationInDb } from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { TEST_GYM, futureDate } from "@tests/setup-db";
import {
  createFakePaymentProvider,
  UNKNOWN_FAILURE,
  type FakePaymentProvider,
} from "@tests/fake-payment-provider";

const { notifyReservationEvent, notifyPaymentAttention, fakeHolder } = vi.hoisted(() => ({
  notifyReservationEvent: vi.fn(),
  notifyPaymentAttention: vi.fn(),
  fakeHolder: { current: null as FakePaymentProvider | null },
}));

vi.mock("@/lib/server/reservation-notify", () => ({ notifyReservationEvent }));
vi.mock("@/lib/server/payment-attention-notify", () => ({ notifyPaymentAttention }));

// after()를 즉시 실행으로 대체 → 응답 후 콜백(운영자 알림)을 테스트에서 동기로 관찰한다.
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return {
    ...actual,
    after: (fn: () => unknown) => {
      void fn();
    },
  };
});

// 실제 토스 대신 가짜 PG를 쓴다. 결제 모드 판단(getPaymentMode)은 실제 코드 그대로 둔다.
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

const USER = "webhook-route-user";

function fake(): FakePaymentProvider {
  if (!fakeHolder.current) throw new Error("가짜 PG가 준비되지 않았다");
  return fakeHolder.current;
}

async function prepare() {
  const result = await preparePaymentInDb({
    userId: USER,
    draft: {
      gymId: TEST_GYM.id,
      sport: "배드민턴",
      date: futureDate(),
      time: "10:00",
      paymentMethod: "card",
      phone: null,
    },
    gym: TEST_GYM,
    provider: "toss",
  });
  if (!result.ok) throw new Error(`prepare 실패: ${result.status}`);
  return result.payment;
}

async function prepareAndConfirm() {
  const prepared = await prepare();
  const result = await confirmPaymentInDb({
    userId: USER,
    orderId: prepared.orderId,
    paymentKey: `pk_${prepared.orderId}`,
    amount: prepared.amount,
    provider: fake(),
  });
  if (!result.ok) throw new Error(`confirm 실패: ${result.status}`);
  return { prepared, reservation: result.reservation };
}

async function reservedCount() {
  const slot = await prisma.reservationSlot.findUnique({
    where: {
      gymId_sport_date_time: {
        gymId: TEST_GYM.id,
        sport: "배드민턴",
        date: futureDate(),
        time: "10:00",
      },
    },
  });
  return slot?.reservedCount ?? 0;
}

async function paymentStatus(orderId: string) {
  return (await prisma.payment.findUniqueOrThrow({ where: { id: orderId } })).status;
}

function webhookRequest(body: unknown) {
  return new NextRequest("http://localhost:3000/api/payments/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function statusChanged(orderId: string, status = "DONE") {
  // 본문 상태는 판단에 쓰지 않는다. 일부러 실제와 다른 값을 넣어도 결과가 같아야 한다.
  return { eventType: "PAYMENT_STATUS_CHANGED", data: { orderId, status } };
}

async function send(body: unknown) {
  const response = await POST(webhookRequest(body));
  const json = (await response.json()) as { ok?: unknown; outcome?: unknown };
  return { status: response.status, json, headers: response.headers };
}

describe("POST /api/payments/webhook", () => {
  beforeEach(() => {
    notifyReservationEvent.mockReset();
    notifyPaymentAttention.mockReset();
    fakeHolder.current = createFakePaymentProvider();
    vi.stubEnv("PAYMENT_PROVIDER", "toss");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fakeHolder.current = null;
  });

  it("결제를 쓰지 않는 모드면 PG를 조회하지 않고 200으로 받기만 한다", async () => {
    const prepared = await prepare();
    vi.stubEnv("PAYMENT_PROVIDER", "none");

    const result = await send(statusChanged(prepared.orderId));

    expect(result.status).toBe(200);
    expect(result.json.outcome).toBe("ignored");
    expect(fake().calls.getPaymentByOrderId).toHaveLength(0);
  });

  it("JSON이 아니면 400을 반환한다", async () => {
    const result = await send("not-json{");
    expect(result.status).toBe(400);
  });

  it("다른 이벤트나 형식이 틀린 orderId는 조회 없이 200 ignored", async () => {
    const other = await send({ eventType: "DEPOSIT_CALLBACK", data: { orderId: "order_123456" } });
    const badId = await send(statusChanged("../../etc"));

    expect(other).toMatchObject({ status: 200, json: { outcome: "ignored" } });
    expect(badId).toMatchObject({ status: 200, json: { outcome: "ignored" } });
    expect(fake().calls.getPaymentByOrderId).toHaveLength(0);
  });

  it("우리 쪽에 없는 주문은 200 ignored", async () => {
    const result = await send(statusChanged("order_does_not_exist"));
    expect(result).toMatchObject({ status: 200, json: { outcome: "ignored" } });
  });

  it("승인 요청이 방금 시작된 confirming은 건드리지 않고 503으로 다시 받는다", async () => {
    const prepared = await prepare();
    fake().nextConfirm = UNKNOWN_FAILURE;
    await confirmPaymentInDb({
      userId: USER,
      orderId: prepared.orderId,
      paymentKey: "pk_late",
      amount: prepared.amount,
      provider: fake(),
    });

    const result = await send(statusChanged(prepared.orderId));

    expect(result.status).toBe(503);
    expect(result.json.outcome).toBe("retry-later");
    expect(result.headers.get("Retry-After")).toBe("60");
    expect(await paymentStatus(prepared.orderId)).toBe("confirming");
    expect(fake().calls.getPaymentByOrderId).toHaveLength(0);
  });

  it("1분 넘게 멈춘 confirming은 PG 조회로 승인을 확인해 예약을 확정한다", async () => {
    const prepared = await prepare();
    fake().nextConfirm = UNKNOWN_FAILURE;
    await confirmPaymentInDb({
      userId: USER,
      orderId: prepared.orderId,
      paymentKey: "pk_late",
      amount: prepared.amount,
      provider: fake(),
    });
    fake().payments.set("pk_late", {
      paymentKey: "pk_late",
      orderId: prepared.orderId,
      totalAmount: prepared.amount,
      state: "done",
    });
    await prisma.payment.update({
      where: { id: prepared.orderId },
      data: { updatedAt: new Date(Date.now() - 2 * 60_000) },
    });

    const result = await send(statusChanged(prepared.orderId));

    expect(result).toMatchObject({ status: 200, json: { outcome: "processed" } });
    expect(await paymentStatus(prepared.orderId)).toBe("paid");
    expect(await prisma.reservation.count()).toBe(1);

    // 토스가 같은 웹훅을 다시 보내도 예약은 늘지 않는다.
    const again = await send(statusChanged(prepared.orderId));
    expect(again.status).toBe(200);
    expect(await prisma.reservation.count()).toBe(1);
  });

  it("결제창에서 중단된 pending은 선점 만료를 기다리지 않고 failed로 닫고 정원을 돌려준다", async () => {
    const prepared = await prepare();
    fake().payments.set("pk_aborted", {
      paymentKey: "pk_aborted",
      orderId: prepared.orderId,
      totalAmount: prepared.amount,
      state: "not-approved",
    });
    expect(await reservedCount()).toBe(1);

    const result = await send(statusChanged(prepared.orderId, "ABORTED"));

    expect(result).toMatchObject({ status: 200, json: { outcome: "processed" } });
    expect(await paymentStatus(prepared.orderId)).toBe("failed");
    expect(await reservedCount()).toBe(0);
  });

  it("PG에 아직 없는 pending(결제창 진행 중)은 그대로 두고 200 ignored", async () => {
    const prepared = await prepare();

    const result = await send(statusChanged(prepared.orderId));

    expect(result).toMatchObject({ status: 200, json: { outcome: "ignored" } });
    expect(await paymentStatus(prepared.orderId)).toBe("pending");
    expect(await reservedCount()).toBe(1);
  });

  it("환불 대기(refund_pending)는 같은 멱등키로 환불을 다시 시도해 예약을 취소한다", async () => {
    const { prepared, reservation } = await prepareAndConfirm();
    fake().nextCancel = UNKNOWN_FAILURE;
    await cancelReservationInDb(USER, reservation.id, { resolvePaymentProvider: () => fake() });
    expect(await paymentStatus(prepared.orderId)).toBe("refund_pending");

    const result = await send(statusChanged(prepared.orderId, "CANCELED"));

    expect(result).toMatchObject({ status: 200, json: { outcome: "processed" } });
    expect(await paymentStatus(prepared.orderId)).toBe("refunded");
    expect(
      (await prisma.reservation.findUniqueOrThrow({ where: { id: reservation.id } })).status,
    ).toBe("cancelled");
    expect(fake().calls.cancel.map((call) => call.idempotencyKey)).toEqual([
      `refund-${prepared.orderId}`,
      `refund-${prepared.orderId}`,
    ]);
  });

  it("결제 완료인데 PG에서 취소됐으면 예약은 그대로 두고 200 needs-attention", async () => {
    const { prepared, reservation } = await prepareAndConfirm();
    const key = `pk_${prepared.orderId}`;
    const existing = fake().payments.get(key);
    if (!existing) throw new Error("PG 결제가 없다");
    fake().payments.set(key, { ...existing, state: "canceled" });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await send(statusChanged(prepared.orderId, "CANCELED"));

    expect(result).toMatchObject({ status: 200, json: { outcome: "needs-attention" } });
    expect(notifyPaymentAttention).toHaveBeenCalledWith({
      kind: "canceled-at-pg",
      paymentId: prepared.orderId,
    });
    expect(await paymentStatus(prepared.orderId)).toBe("paid");
    expect(
      (await prisma.reservation.findUniqueOrThrow({ where: { id: reservation.id } })).status,
    ).toBe("reserved");
    expect(consoleError).toHaveBeenCalled();
  });

  it("PG 조회 결과를 모르면 500을 반환해 토스가 다시 보내게 한다", async () => {
    const prepared = await prepare();
    fake().getPaymentByOrderId = async (orderId) => {
      fake().calls.getPaymentByOrderId.push(orderId);
      return UNKNOWN_FAILURE;
    };

    const result = await send(statusChanged(prepared.orderId));

    expect(result.status).toBe(500);
    expect(result.json.outcome).toBe("error");
    expect(await paymentStatus(prepared.orderId)).toBe("pending");
  });
});
