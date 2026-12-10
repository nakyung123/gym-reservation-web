import { after, type NextRequest } from "next/server";
import { createUserReservationDetail } from "@/lib/reservation-detail";
import { serverErrorResponse } from "@/lib/server/api-error-response";
import { verifyIdTokenFromRequest } from "@/lib/server/auth";
import { sweepNoShowsBeforeRead } from "@/lib/server/no-show-sweep";
import {
  cancelReservationInDb,
  getReservationPayment,
  getUserReservationDetailById,
} from "@/lib/server/db-reservation-repository";
import { gymRepository } from "@/lib/gym-repository-provider";
import { notifyReservationEvent } from "@/lib/server/reservation-notify";
import { notifyPaymentAttention } from "@/lib/server/payment-attention-notify";
import type { ReservationPayment } from "@/lib/payment";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ reservationId: string }> };

export async function GET(request: NextRequest, ctx: Context) {
  const auth = await verifyIdTokenFromRequest(request);
  if (!auth.ok) {
    return Response.json({ message: auth.message }, { status: auth.status });
  }

  const { reservationId } = await ctx.params;
  await sweepNoShowsBeforeRead({ userId: auth.uid }, "user reservation detail");
  let record: Awaited<ReturnType<typeof getUserReservationDetailById>>;
  // 온라인 결제 예약이면 결제 상태(결제 완료·환불 처리 중·환불 완료)를 같이 내려준다. 현장 결제 예약은 null.
  let payment: ReservationPayment | null = null;
  try {
    record = await getUserReservationDetailById(auth.uid, reservationId);
    if (record) payment = await getReservationPayment(record.reservation.id);
  } catch (error) {
    return serverErrorResponse(
      "예약 상세를 불러오지 못했습니다.",
      "Failed to fetch user reservation detail",
      error,
    );
  }
  if (!record) {
    return Response.json(
      { message: "예약을 찾을 수 없습니다." },
      { status: 404 },
    );
  }

  return Response.json({
    reservation: record.reservation,
    detail: createUserReservationDetail(record.reservation, {
      refundPending: payment?.status === "refund_pending",
    }),
    gym: record.gym,
    payment,
  });
}

export async function DELETE(request: NextRequest, ctx: Context) {
  const auth = await verifyIdTokenFromRequest(request);
  if (!auth.ok) {
    return Response.json({ message: auth.message }, { status: auth.status });
  }

  const { reservationId } = await ctx.params;
  let result: Awaited<ReturnType<typeof cancelReservationInDb>>;
  try {
    result = await cancelReservationInDb(auth.uid, reservationId);
  } catch (error) {
    return serverErrorResponse(
      "예약을 취소하지 못했습니다.",
      "Failed to cancel user reservation",
      error,
    );
  }

  if (result.ok) {
    if (result.status === "cancelled") {
      // 실제 취소(상태 변경)일 때만 알림. unchanged(이미 취소된 건 재취소)엔 안 보낸다(멱등).
      // 시설명은 best-effort 조회 — 못 구하면 gymId로 폴백한다(알림이 예약 흐름을 못 깬다).
      // (시설명 조회는 빠른 PK 조회라 응답 전에 끝내고, 느린 외부 Slack POST만 after로 분리.)
      const reservation = result.reservation;
      let gymName = reservation.gymId;
      try {
        const gym = await gymRepository.findById(reservation.gymId);
        if (gym) gymName = gym.name;
      } catch (error) {
        console.error("[reservation cancel] 시설명 조회 실패(알림 라벨 폴백)", error);
      }
      // 알림은 사이드이펙트라 응답 후(after)에 실행 → 사용자 응답 지연 0.
      after(() =>
        notifyReservationEvent({
          kind: "cancelled",
          gymName,
          sport: reservation.sport,
          date: reservation.date,
          time: reservation.time,
          reservation,
        }),
      );
    }
    return Response.json({
      status: result.status,
      reservation: result.reservation,
      detail: createUserReservationDetail(result.reservation),
      message: result.message,
    });
  }

  if (result.status === "not-found") {
    return Response.json({ message: result.message }, { status: 404 });
  }
  if (result.status === "auth-required") {
    return Response.json({ message: result.message }, { status: 403 });
  }
  if (result.status === "refund-failed") {
    // 결제가 환불 대기로 남는다. 운영자에게 알린다(응답 뒤에 보내고, 알림 실패는 응답에 영향 없음).
    after(() =>
      notifyPaymentAttention({ kind: "refund-failed", reservationId }),
    );
    // 결제된 예약의 환불이 실패했다. 예약은 그대로이며, 같은 요청을 다시 보내면 같은 멱등키로 재시도된다.
    return Response.json(
      { status: result.status, message: result.message },
      { status: 502 },
    );
  }
  return Response.json(
    {
      status: result.status,
      reservation: result.reservation,
      detail: result.reservation
        ? createUserReservationDetail(result.reservation)
        : null,
      message: result.message,
    },
    { status: 409 },
  );
}
