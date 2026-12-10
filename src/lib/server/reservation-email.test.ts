import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Reservation } from "@/types/domain";

// 예약 메일: 내용 만들기(순수)와 발송 흐름(Firebase·DB·발송기는 대역). DB·네트워크 무관.

const { getUser, findPayment, sendEmail, isEmailEnabled } = vi.hoisted(() => ({
  getUser: vi.fn(),
  findPayment: vi.fn(),
  sendEmail: vi.fn(),
  isEmailEnabled: vi.fn(),
}));

vi.mock("@/lib/server/firebase-admin", () => ({ getAdminAuth: () => ({ getUser }) }));
vi.mock("@/lib/server/prisma-client", () => ({
  prisma: { payment: { findUnique: findPayment } },
}));
vi.mock("@/lib/server/email-sender", () => ({ sendEmail, isEmailEnabled }));

const { renderReservationEmail, sendReservationEmail } = await import(
  "@/lib/server/reservation-email"
);

const reservation: Reservation = {
  id: "res-1",
  userId: "user-1",
  gymId: "gym-a",
  sport: "배드민턴",
  date: "2026-12-20",
  time: "10:00",
  price: 12000,
  status: "reserved",
  paymentMethod: "card",
  phone: null,
  createdAt: "2026-12-10T00:00:00.000Z",
};

describe("renderReservationEmail", () => {
  it("확정 메일에 예약번호·시설·일시·금액·QR 안내와 상세 링크를 넣는다", () => {
    const mail = renderReservationEmail(
      { kind: "created", reservation, gymName: "테스트 체육관" },
      { baseUrl: "https://example.app", refund: null },
    );

    expect(mail.subject).toBe("[서울체육예약] 예약이 확정되었습니다 (2026-12-20 10:00)");
    expect(mail.text).toContain("시설: 테스트 체육관");
    expect(mail.text).toContain("금액: 12,000원");
    expect(mail.text).toContain("체크인 QR");
    expect(mail.text).toContain("https://example.app/reservations/res-1/detail");
    expect(mail.html).toContain("예약 상세 보기");
  });

  it("취소 메일에 환불 금액·상태를 넣고, 링크 주소가 없으면 링크를 빼고, 시설명은 HTML로 이스케이프한다", () => {
    const mail = renderReservationEmail(
      { kind: "cancelled", reservation, gymName: "<b>체육관</b>" },
      { baseUrl: null, refund: { amount: 12000, refunded: true } },
    );

    expect(mail.subject).toContain("예약이 취소되었습니다");
    expect(mail.text).toContain("환불: 12,000원 환불 완료");
    expect(mail.text).not.toContain("예약 상세:");
    expect(mail.html).toContain("&lt;b&gt;체육관&lt;/b&gt;");
    expect(mail.html).not.toContain("<b>체육관</b>");
  });

  it("결제 없는 예약의 취소 메일에는 환불 줄이 없다", () => {
    const mail = renderReservationEmail(
      { kind: "cancelled", reservation, gymName: "G" },
      { baseUrl: null, refund: null },
    );
    expect(mail.text).not.toContain("환불");
  });
});

describe("sendReservationEmail", () => {
  beforeEach(() => {
    isEmailEnabled.mockReturnValue(true);
    sendEmail.mockResolvedValue({ status: "sent", id: "email-1" });
    getUser.mockResolvedValue({ email: "customer@example.com" });
    findPayment.mockResolvedValue({ amount: 12000, status: "refunded" });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("메일 기능이 꺼져 있으면 사용자 조회도 하지 않는다", async () => {
    isEmailEnabled.mockReturnValue(false);
    await expect(
      sendReservationEmail({ kind: "created", reservation, gymName: "G" }),
    ).resolves.toBe("disabled");
    expect(getUser).not.toHaveBeenCalled();
  });

  it("계정 이메일로 보내고 예약·종류별 멱등 키를 쓴다", async () => {
    await expect(
      sendReservationEmail({ kind: "cancelled", reservation, gymName: "G" }),
    ).resolves.toBe("sent");

    expect(getUser).toHaveBeenCalledWith("user-1");
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "customer@example.com",
        idempotencyKey: "reservation-cancelled/res-1",
      }),
    );
  });

  it("이메일 없는 계정(카카오·네이버 등)은 건너뛴다", async () => {
    getUser.mockResolvedValue({ email: undefined });
    await expect(
      sendReservationEmail({ kind: "created", reservation, gymName: "G" }),
    ).resolves.toBe("no-recipient");
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it("조회·발송이 실패해도 throw하지 않고, 로그에 메일 주소를 남기지 않는다", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getUser.mockRejectedValueOnce(new Error("firebase down"));
    await expect(
      sendReservationEmail({ kind: "created", reservation, gymName: "G" }),
    ).resolves.toBe("failed");

    sendEmail.mockResolvedValueOnce({ status: "failed", httpStatus: 500, message: "boom" });
    await expect(
      sendReservationEmail({ kind: "created", reservation, gymName: "G" }),
    ).resolves.toBe("failed");

    expect(JSON.stringify(errorSpy.mock.calls)).not.toContain("customer@example.com");
    errorSpy.mockRestore();
  });
});
