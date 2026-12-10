import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildPaymentAttentionText,
  notifyPaymentAttention,
} from "@/lib/server/payment-attention-notify";
import { reportServerError } from "@/lib/server/error-reporting";

// 보내기 함수를 인자로 넣어 DB·네트워크 없이 메시지와 best-effort 격리를 검증한다.
// vitest.unit.config.ts include 대상.
vi.mock("@/lib/server/notify-slack", () => ({ notifySlack: vi.fn() }));
vi.mock("@/lib/server/error-reporting", () => ({ reportServerError: vi.fn() }));

describe("buildPaymentAttentionText", () => {
  it("종류별 제목과 결제 id, 예약 id, 사유만 넣는다", () => {
    expect(
      buildPaymentAttentionText({
        kind: "refund-failed",
        reservationId: "res-1",
      }),
    ).toBe(
      "⚠️ 결제 확인 필요: 예약 취소 중 환불 실패: 예약은 유지, 결제는 환불 대기(정리 작업이 다시 시도)\n예약 id: res-1",
    );
    expect(
      buildPaymentAttentionText({
        kind: "manual-refund-required",
        paymentId: "pay-1",
        reason: "late-approval-refund-failed:UNKNOWN",
      }),
    ).toBe(
      "⚠️ 결제 확인 필요: 닫힌 결제의 환불 실패: 토스 관리자 화면에서 직접 환불 필요\n결제 id: pay-1\n사유: late-approval-refund-failed:UNKNOWN",
    );
    expect(
      buildPaymentAttentionText({ kind: "canceled-at-pg", paymentId: "pay-2" }),
    ).toBe(
      "⚠️ 결제 확인 필요: 토스에서 직접 취소된 결제: 예약은 그대로라 정리 필요\n결제 id: pay-2",
    );
  });
});

describe("notifyPaymentAttention", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(reportServerError).mockReset();
  });

  it("만든 메시지를 보낸다", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    await notifyPaymentAttention({ kind: "canceled-at-pg", paymentId: "pay-3" }, send);
    expect(send).toHaveBeenCalledWith(
      buildPaymentAttentionText({ kind: "canceled-at-pg", paymentId: "pay-3" }),
    );
    expect(reportServerError).not.toHaveBeenCalled();
  });

  it("보내기가 실패해도 throw하지 않고, 로그와 오류 보고로 남긴다", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("[notify-slack] Slack 전송 실패: HTTP 500");
    const send = vi.fn().mockRejectedValue(failure);

    await expect(
      notifyPaymentAttention({ kind: "refund-failed", reservationId: "res-2" }, send),
    ).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalledWith(
      "[payment-attention] Slack 알림 실패(결제 흐름엔 영향 없음)",
      { kind: "refund-failed", paymentId: null, reservationId: "res-2", name: "Error" },
    );
    expect(reportServerError).toHaveBeenCalledWith(
      failure,
      "payment-attention refund-failed",
    );
  });
});
