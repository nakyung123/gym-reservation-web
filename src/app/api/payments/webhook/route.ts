import { after, type NextRequest } from "next/server";
import {
  handlePaymentWebhook,
  type PaymentWebhookOutcome,
} from "@/lib/server/db-payment-repository";
import { reportServerError } from "@/lib/server/error-reporting";
import { notifyPaymentAttention } from "@/lib/server/payment-attention-notify";
import { getPaymentMode } from "@/lib/server/payment/payment-config";
import {
  checkRateLimit,
  extractClientIp,
  rateLimitedJsonResponse,
} from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

// 토스페이먼츠 결제 상태 웹훅(PAYMENT_STATUS_CHANGED).
//
// 이 이벤트에는 서명이 없다. 그래서 본문은 "어느 주문을 다시 볼지"만 알려주는 신호로 쓰고,
// 실제 판단은 우리 orderId로 PG에 직접 조회한 결과로 한다(handlePaymentWebhook).
//
// 응답: 처리했거나 할 일이 없으면 200. 토스는 200이 아니면 받지 못한 것으로 보고
// 1·4·16·64·256·1024·4096분 간격으로 최대 7번 다시 보낸다. 그래서 "아직 처리하면 안 됨"(승인 요청 진행 중)과
// 일시 오류는 200이 아닌 응답을 줘서 나중에 다시 받는다.
//
// 토스 개발자센터 → 웹훅에 https://<운영 도메인>/api/payments/webhook 를 PAYMENT_STATUS_CHANGED로 등록한다.

const ORDER_ID_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;

const STATUS_BY_OUTCOME: Record<PaymentWebhookOutcome, number> = {
  processed: 200,
  ignored: 200,
  "needs-attention": 200,
  "retry-later": 503,
  error: 500,
};

// 200이 아닌 응답의 오류 메시지({ message } 형식 유지).
const FAILURE_MESSAGE: Partial<Record<PaymentWebhookOutcome, string>> = {
  "retry-later": "결제 승인이 아직 진행 중입니다. 잠시 후 다시 보내 주세요.",
  error: "결제 상태를 확인하지 못했습니다. 잠시 후 다시 보내 주세요.",
};

function readOrderId(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const { eventType, data } = body as { eventType?: unknown; data?: unknown };
  if (eventType !== "PAYMENT_STATUS_CHANGED") return null;
  if (!data || typeof data !== "object") return null;
  const orderId = (data as { orderId?: unknown }).orderId;
  return typeof orderId === "string" && ORDER_ID_PATTERN.test(orderId) ? orderId : null;
}

export async function POST(request: NextRequest) {
  // 결제를 쓰지 않는 모드면 할 일이 없다. 200으로 받아 토스가 계속 다시 보내지 않게 한다.
  if (getPaymentMode() !== "toss") {
    return Response.json({ ok: true, outcome: "ignored" });
  }

  // 조회를 반복시키는 남용만 막는다. 토스 재전송은 이 한도에 한참 못 미친다.
  const limit = await checkRateLimit({
    scope: "payment-webhook:ip",
    identifier: extractClientIp(request.headers),
    limit: 120,
    windowMs: 60_000,
  });
  if (!limit.ok) return rateLimitedJsonResponse(limit);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { ok: false, message: "요청 본문이 JSON 형식이 아닙니다." },
      { status: 400 },
    );
  }

  // 다른 이벤트(가상계좌 입금 등)나 우리 형식이 아닌 주문은 받기만 한다.
  const orderId = readOrderId(body);
  if (!orderId) {
    return Response.json({ ok: true, outcome: "ignored" });
  }

  let outcome: PaymentWebhookOutcome;
  try {
    outcome = await handlePaymentWebhook({ orderId });
  } catch (error) {
    console.error("[payment webhook] 처리 실패(토스가 다시 보낸다)", {
      orderId,
      name: error instanceof Error ? error.name : typeof error,
    });
    reportServerError(error, "payment webhook");
    outcome = "error";
  }

  if (outcome === "needs-attention") {
    // 예약을 자동으로 지우지 않는 건이라 운영자에게 알린다. 200으로 받으므로 토스가 다시 보내지 않아 한 번만 간다.
    after(() =>
      notifyPaymentAttention({ kind: "canceled-at-pg", paymentId: orderId }),
    );
  }

  const status = STATUS_BY_OUTCOME[outcome];
  const message = FAILURE_MESSAGE[outcome];
  return Response.json(
    message ? { ok: false, outcome, message } : { ok: true, outcome },
    {
      status,
      headers: outcome === "retry-later" ? { "Retry-After": "60" } : undefined,
    },
  );
}
