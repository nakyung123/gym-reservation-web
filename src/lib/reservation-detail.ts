import {
  getUserReservationCancellationDeadline,
  validateUserReservationCancellation,
  type ReservationCancellationRuleFailure,
} from "@/lib/reservation-rules";
import type { Reservation } from "@/types/domain";

export type ReservationCancellationUnavailableReason =
  | ReservationCancellationRuleFailure
  | "not-reserved";

export type UserReservationDetail = {
  cancellation: {
    canCancel: boolean;
    deadline: string | null;
    reason: ReservationCancellationUnavailableReason | null;
    message: string | null;
  };
};

const cancellationMessages: Record<
  Exclude<Reservation["status"], "reserved">,
  string
> = {
  cancelled: "이미 취소된 예약입니다.",
  used: "이미 이용 완료된 예약은 취소할 수 없습니다.",
  no_show: "이용 시간이 지나 미이용 처리된 예약은 취소할 수 없습니다.",
};

export function createUserReservationDetail(
  reservation: Reservation,
  {
    now = new Date(),
    refundPending = false,
  }: {
    now?: Date;
    // 결제가 환불 대기(refund_pending)다. 마감 전에 시작한 취소의 환불이 실패해 남은 것이라,
    // 취소 마감이 지났어도 같은 멱등키로 다시 취소할 수 있다(서버 cancelReservationInDb 와 같은 규칙).
    refundPending?: boolean;
  } = {},
): UserReservationDetail {
  if (reservation.status !== "reserved") {
    return {
      cancellation: {
        canCancel: false,
        deadline: null,
        reason: "not-reserved",
        message: cancellationMessages[reservation.status],
      },
    };
  }

  const deadline = getUserReservationCancellationDeadline(reservation);
  const validation = validateUserReservationCancellation({ reservation, now });

  if (refundPending) {
    return {
      cancellation: {
        canCancel: true,
        deadline: deadline ? deadline.toISOString() : null,
        reason: null,
        message: null,
      },
    };
  }

  return {
    cancellation: {
      canCancel: validation.ok,
      deadline: deadline ? deadline.toISOString() : null,
      reason: validation.ok ? null : validation.reason,
      message: validation.ok ? null : validation.message,
    },
  };
}

function isCancellationReason(
  value: unknown,
): value is ReservationCancellationUnavailableReason {
  return (
    value === null ||
    value === "not-reserved" ||
    value === "invalid-date-time" ||
    value === "past-time" ||
    value === "cancel-deadline-passed"
  );
}

export function isUserReservationDetail(
  value: unknown,
): value is UserReservationDetail {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const detail = value as {
    cancellation?: {
      canCancel?: unknown;
      deadline?: unknown;
      reason?: unknown;
      message?: unknown;
    };
  };

  return (
    typeof detail.cancellation?.canCancel === "boolean" &&
    (typeof detail.cancellation.deadline === "string" ||
      detail.cancellation.deadline === null) &&
    isCancellationReason(detail.cancellation.reason) &&
    (typeof detail.cancellation.message === "string" ||
      detail.cancellation.message === null)
  );
}
