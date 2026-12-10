import "server-only";
import { reportServerError } from "@/lib/server/error-reporting";
import { notifySlack } from "@/lib/server/notify-slack";

// 운영자가 직접 봐야 하는 결제 건을 Slack으로 알린다. 이전에는 서버 로그에만 남아 아무도 보지 못했다.
//
// - refund-failed: 사용자가 결제된 예약을 취소했는데 PG 환불이 실패했다. 예약은 그대로이고 결제는
//   환불 대기(refund_pending)로 남는다. 정리 cron이 같은 멱등키로 다시 시도한다.
// - manual-refund-required: 닫힌 결제(만료·실패)에 늦게 승인이 와서 환불을 시도했는데 실패했다.
//   정리 cron 대상이 아니라 토스 관리자 화면에서 사람이 환불해야 한다.
// - canceled-at-pg: 우리 쪽은 결제 완료인데 토스에서 취소됐다(관리자 화면에서 직접 취소한 경우).
//   예약을 자동으로 지우지 않으므로 사람이 정리해야 한다.
//
// 사이드이펙트 격리(best-effort): reservation-notify와 같다. 알림 실패가 결제·예약 응답을 깨면 안 되므로
// throw하지 않고 로그와 Sentry로만 남긴다.
// 개인정보 미포함: 결제 id, 예약 id, 사유 코드만 넣는다.
export type PaymentAttentionKind =
  | "refund-failed"
  | "manual-refund-required"
  | "canceled-at-pg";

export type PaymentAttentionInput = {
  kind: PaymentAttentionKind;
  paymentId?: string | null;
  reservationId?: string | null;
  reason?: string | null;
};

const TITLES: Record<PaymentAttentionKind, string> = {
  "refund-failed": "예약 취소 중 환불 실패: 예약은 유지, 결제는 환불 대기(정리 작업이 다시 시도)",
  "manual-refund-required": "닫힌 결제의 환불 실패: 토스 관리자 화면에서 직접 환불 필요",
  "canceled-at-pg": "토스에서 직접 취소된 결제: 예약은 그대로라 정리 필요",
};

export function buildPaymentAttentionText(input: PaymentAttentionInput): string {
  const lines = [`⚠️ 결제 확인 필요: ${TITLES[input.kind]}`];
  if (input.paymentId) lines.push(`결제 id: ${input.paymentId}`);
  if (input.reservationId) lines.push(`예약 id: ${input.reservationId}`);
  if (input.reason) lines.push(`사유: ${input.reason}`);
  return lines.join("\n");
}

export async function notifyPaymentAttention(
  input: PaymentAttentionInput,
  send: (text: string) => Promise<void> = notifySlack,
): Promise<void> {
  try {
    await send(buildPaymentAttentionText(input));
  } catch (error) {
    console.error("[payment-attention] Slack 알림 실패(결제 흐름엔 영향 없음)", {
      kind: input.kind,
      paymentId: input.paymentId ?? null,
      reservationId: input.reservationId ?? null,
      name: error instanceof Error ? error.name : typeof error,
    });
    reportServerError(error, `payment-attention ${input.kind}`);
  }
}
