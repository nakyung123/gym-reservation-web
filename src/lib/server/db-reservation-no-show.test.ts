import { describe, expect, it } from "vitest";
import {
  confirmPaymentInDb,
  preparePaymentInDb,
} from "@/lib/server/db-payment-repository";
import {
  cancelReservationInDb,
  createReservationInDb,
  markNoShowReservationsInDb,
  markReservationUsedInDb,
} from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { createFakePaymentProvider } from "@tests/fake-payment-provider";
import { TEST_GYM, futureDate } from "@tests/setup-db";

// 미이용(노쇼) 정리: 체크인 마감(이용 시작 + 1시간)이 지난 "예약 완료" 예약만 no_show로 바꾼다.
// 예약은 futureDate()(7일 뒤)에 만들고, 정리 함수에 그날 KST 시각을 now로 넘겨 시간을 흉내 낸다.

function kst(hhmm: string, date = futureDate()) {
  return new Date(`${date}T${hhmm}:00+09:00`);
}

async function createReservation(userId: string, time = "10:00", date = futureDate()) {
  const created = await createReservationInDb({
    userId,
    draft: { gymId: TEST_GYM.id, sport: "배드민턴", date, time },
    gym: TEST_GYM,
  });
  if (!created.ok) throw new Error(`예약 생성 실패: ${created.status}`);
  return created.reservation;
}

async function statusOf(id: string) {
  return (await prisma.reservation.findUniqueOrThrow({ where: { id } })).status;
}

async function lockCountOf(reservationId: string) {
  return prisma.reservationLock.count({ where: { reservationId } });
}

describe("markNoShowReservationsInDb", () => {
  it("체크인 마감이 지난 예약 완료 예약을 미이용으로 바꾸고 중복 방지 잠금을 푼다", async () => {
    const reservation = await createReservation("no-show-user");
    expect(await lockCountOf(reservation.id)).toBe(1);

    const result = await markNoShowReservationsInDb({ now: kst("11:00") });

    expect(result.markedCount).toBe(1);
    expect(await statusOf(reservation.id)).toBe("no_show");
    expect(await lockCountOf(reservation.id)).toBe(0);
  });

  it("체크인 마감 전(이용 중)이나 아직 오지 않은 예약은 바꾸지 않는다", async () => {
    const inProgress = await createReservation("no-show-user", "10:00");
    const later = await createReservation("no-show-user", "12:00");

    const result = await markNoShowReservationsInDb({ now: kst("10:59") });

    expect(result.markedCount).toBe(0);
    expect(await statusOf(inProgress.id)).toBe("reserved");
    expect(await statusOf(later.id)).toBe("reserved");
  });

  it("이용 완료·취소된 예약은 건드리지 않는다", async () => {
    const used = await createReservation("no-show-user", "10:00");
    const cancelled = await createReservation("no-show-user", "11:00");
    expect((await markReservationUsedInDb(used.id)).ok).toBe(true);
    expect((await cancelReservationInDb("no-show-user", cancelled.id)).ok).toBe(true);

    const result = await markNoShowReservationsInDb({ now: kst("23:00") });

    expect(result.markedCount).toBe(0);
    expect(await statusOf(used.id)).toBe("used");
    expect(await statusOf(cancelled.id)).toBe("cancelled");
  });

  it("환불 진행 중인 예약은 미이용으로 바꾸지 않는다(환불이 끝나면 취소로 닫힌다)", async () => {
    const fake = createFakePaymentProvider();
    const prepared = await preparePaymentInDb({
      userId: "no-show-refund-user",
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
    if (!prepared.ok) throw new Error(`prepare 실패: ${prepared.status}`);
    const confirmed = await confirmPaymentInDb({
      userId: "no-show-refund-user",
      orderId: prepared.payment.orderId,
      paymentKey: `pk_${prepared.payment.orderId}`,
      amount: prepared.payment.amount,
      provider: fake,
    });
    if (!confirmed.ok) throw new Error(`confirm 실패: ${confirmed.status}`);
    await prisma.payment.update({
      where: { id: prepared.payment.orderId },
      data: { status: "refund_pending" },
    });

    const result = await markNoShowReservationsInDb({ now: kst("23:00") });

    expect(result.markedCount).toBe(0);
    expect(await statusOf(confirmed.reservation.id)).toBe("reserved");
  });

  it("userId 범위를 주면 그 사용자의 예약만 바꾼다", async () => {
    const mine = await createReservation("no-show-me", "10:00");
    const other = await createReservation("no-show-other", "11:00");

    const result = await markNoShowReservationsInDb({
      now: kst("23:00"),
      userId: "no-show-me",
    });

    expect(result.markedCount).toBe(1);
    expect(await statusOf(mine.id)).toBe("no_show");
    expect(await statusOf(other.id)).toBe("reserved");
  });

  it("dates 범위는 오늘(KST) 이후 날짜를 건너뛴다", async () => {
    const day = futureDate();
    const reservation = await createReservation("no-show-dates", "10:00", day);

    // 예약일의 전날 시각 기준이면 예약일은 '미래'라 대상이 아니다.
    const before = await markNoShowReservationsInDb({
      now: kst("23:00", futureDate(6)),
      dates: [day],
    });
    expect(before.markedCount).toBe(0);

    const after = await markNoShowReservationsInDb({ now: kst("23:00", day), dates: [day] });
    expect(after.markedCount).toBe(1);
    expect(await statusOf(reservation.id)).toBe("no_show");
  });

  it("같은 시각으로 다시 불러도 결과가 같다(멱등)", async () => {
    await createReservation("no-show-idempotent");

    expect((await markNoShowReservationsInDb({ now: kst("23:00") })).markedCount).toBe(1);
    expect((await markNoShowReservationsInDb({ now: kst("23:00") })).markedCount).toBe(0);
  });
});

describe("markReservationUsedInDb (미이용 바로잡기)", () => {
  it("미이용 예약을 관리자가 이용 완료로 바꿀 수 있다", async () => {
    const reservation = await createReservation("no-show-fix-user");
    await markNoShowReservationsInDb({ now: kst("23:00") });
    expect(await statusOf(reservation.id)).toBe("no_show");

    const result = await markReservationUsedInDb(reservation.id);

    expect(result.ok).toBe(true);
    expect(result.ok && result.status).toBe("used");
    expect(await statusOf(reservation.id)).toBe("used");
  });

  it("취소된 예약은 여전히 이용 완료로 바꿀 수 없다", async () => {
    const reservation = await createReservation("no-show-fix-user");
    expect((await cancelReservationInDb("no-show-fix-user", reservation.id)).ok).toBe(true);

    const result = await markReservationUsedInDb(reservation.id);

    expect(result.ok).toBe(false);
    expect(await statusOf(reservation.id)).toBe("cancelled");
  });
});
