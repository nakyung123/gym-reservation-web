import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { getReservationActiveKey } from "@/lib/reservation-repository";
import { E2E_GYM } from "./support/data";
import { createUser, kstParts, login, prisma } from "./support/fixtures";

// 예약 상세 "결제 내역"이 결제 상태를 보여 주는지 본다.
// E2E는 결제를 끈 채(PAYMENT_PROVIDER=none) 돌므로, 체크인 시나리오처럼 예약과 결제 기록을 DB에 바로 넣는다.

type PaymentState = "paid" | "refund_pending" | "refunded";

function tomorrow(): string {
  return kstParts(new Date(Date.now() + 24 * 60 * 60 * 1000)).date;
}

async function seedReservation(
  userId: string,
  time: string,
  payment: PaymentState | null,
): Promise<string> {
  const data = {
    id: randomUUID(),
    userId,
    gymId: E2E_GYM.id,
    sport: "배드민턴",
    date: tomorrow(),
    time,
    price: 12000,
    // 환불이 끝난 결제의 예약은 취소돼 있다.
    status: payment === "refunded" ? "cancelled" : "reserved",
    paymentMethod: "card",
    phone: "010-1234-5678",
  };
  const activeKey = getReservationActiveKey(data);
  // 취소된 예약은 중복 예약 잠금(lock)이 없다.
  await prisma.reservation.create({
    data:
      data.status === "reserved"
        ? { ...data, activeKey, lock: { create: { activeKey, status: "reserved" } } }
        : { ...data, activeKey },
  });
  if (payment) {
    const now = new Date();
    await prisma.payment.create({
      data: {
        id: randomUUID().replace(/-/g, ""),
        userId,
        gymId: data.gymId,
        sport: data.sport,
        date: data.date,
        time: data.time,
        people: 1,
        phone: data.phone,
        paymentMethod: data.paymentMethod,
        amount: 15000,
        orderName: "E2E 결제 상태",
        status: payment,
        provider: "toss",
        providerPaymentKey: `e2e_pk_${randomUUID()}`,
        reservationId: data.id,
        expiresAt: now,
        paidAt: now,
        refundedAt: payment === "refunded" ? now : null,
      },
    });
  }
  return data.id;
}

async function openDetail(page: Page, reservationId: string) {
  await page.goto(`/reservations/${reservationId}/detail`);
  await expect(page.getByRole("heading", { name: "예약 상세 내역" })).toBeVisible();
  await expect(page.getByText("결제 수단")).toBeVisible({ timeout: 20_000 });
}

test("예약 상세 결제 내역: 현장 결제, 결제 완료, 환불 처리 중, 환불 완료", async ({ page }, testInfo) => {
  const user = await createUser();
  const onsite = await seedReservation(user.uid, "18:00", null);
  const paid = await seedReservation(user.uid, "19:00", "paid");
  const refundPending = await seedReservation(user.uid, "20:00", "refund_pending");
  const refunded = await seedReservation(user.uid, "21:00", "refunded");
  await login(page, user, "/mypage");

  const refundNotice = page.getByRole("status").filter({ hasText: "환불이 아직 끝나지 않아" });

  // 결제 없이 만든 예약은 지금처럼 현장 결제 예정 금액(예약 가격)을 보여 준다.
  await openDetail(page, onsite);
  await expect(page.getByText("현장 결제 예정 금액")).toBeVisible();
  await expect(page.getByText("결제 상태")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("1-onsite.png"), fullPage: true });

  // 온라인 결제 예약은 결제 상태와 결제 기록의 금액을 보여 준다.
  await openDetail(page, paid);
  await expect(page.getByText("결제 완료")).toBeVisible();
  await expect(page.getByText("결제 금액", { exact: true })).toBeVisible();
  await expect(page.getByText("현장 결제 예정 금액")).toHaveCount(0);
  await expect(refundNotice).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("2-paid.png"), fullPage: true });

  // 환불 대기는 예약이 유지된다는 안내와 함께, 다시 취소할 수 있게 취소 버튼을 둔다.
  await openDetail(page, refundPending);
  await expect(page.getByText("환불 처리 중")).toBeVisible();
  await expect(refundNotice).toBeVisible();
  await expect(page.getByRole("button", { name: "예약 취소" })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("3-refund-pending.png"), fullPage: true });

  await openDetail(page, refunded);
  await expect(page.getByText("환불 완료")).toBeVisible();
  await expect(refundNotice).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("4-refunded.png"), fullPage: true });
});
