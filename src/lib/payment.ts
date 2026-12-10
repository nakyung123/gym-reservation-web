// 결제 관련 공유 타입과 응답 type guard. 서버·클라이언트 모두 import할 수 있다(server-only 아님).

// 결제창을 띄운 뒤 승인되지 않으면 슬롯 선점을 풀어 주는 시간.
export const PAYMENT_HOLD_TTL_MS = 15 * 60 * 1000;

// 서버가 화면에 내려주는 결제 설정.
export type PublicPaymentConfig =
  | { mode: "none" }
  | { mode: "toss"; clientKey: string };

// POST /api/payments/prepare 성공 응답.
export type PreparedPayment = {
  orderId: string;
  amount: number;
  orderName: string;
  expiresAt: string;
};

export function isPreparedPayment(value: unknown): value is PreparedPayment {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.orderId === "string" &&
    typeof record.amount === "number" &&
    typeof record.orderName === "string" &&
    typeof record.expiresAt === "string"
  );
}

// 예약에 연결된 결제의 상태. 예약이 확정될 때 결제는 paid가 되고, 취소하면 refund_pending을 거쳐 refunded가 된다.
// 예약에 연결되지 않은 결제(pending·confirming·failed·expired)는 예약 화면에 나오지 않는다.
export const RESERVATION_PAYMENT_STATUSES = [
  "paid",
  "refund_pending",
  "refunded",
] as const;
export type ReservationPaymentStatus =
  (typeof RESERVATION_PAYMENT_STATUSES)[number];

// 예약 상세 화면의 결제 상태 문구(SSOT).
export const RESERVATION_PAYMENT_STATUS_LABELS: Record<
  ReservationPaymentStatus,
  string
> = {
  paid: "결제 완료",
  refund_pending: "환불 처리 중",
  refunded: "환불 완료",
};

// GET /api/reservations/[reservationId] 응답의 payment(온라인 결제 예약만. 현장 결제 예약은 null).
export type ReservationPayment = {
  status: ReservationPaymentStatus;
  amount: number;
  paidAt: string | null;
  refundedAt: string | null;
};

export function isReservationPaymentStatus(
  value: unknown,
): value is ReservationPaymentStatus {
  return (
    typeof value === "string" &&
    (RESERVATION_PAYMENT_STATUSES as readonly string[]).includes(value)
  );
}

export function isReservationPayment(
  value: unknown,
): value is ReservationPayment {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (
    isReservationPaymentStatus(record.status) &&
    typeof record.amount === "number" &&
    (record.paidAt === null || typeof record.paidAt === "string") &&
    (record.refundedAt === null || typeof record.refundedAt === "string")
  );
}
