import "server-only";
import {
  CHECKIN_OPENS_BEFORE_START_MS,
  RESERVATION_DURATION_MS,
  checkCheckinWindow,
  type CheckinFailureStatus,
  type CheckinResultStatus,
} from "@/lib/checkin-rules";
import { matchCheckinCode, verifyCheckinToken } from "@/lib/server/checkin-token";
import { kstDateString } from "@/lib/server/daily-report-format";
import {
  getAdminReservationById,
  listReservedReservationsOnDates,
  markReservationUsedInDb,
} from "@/lib/server/db-reservation-repository";
import type { Reservation } from "@/types/domain";

// 현장 체크인 처리: QR 토큰 또는 6자리 코드 → 예약 확인 → 체크인 구간 확인 → 이용 완료 처리.
// 이용 완료 처리는 기존 markReservationUsedInDb(트랜잭션·멱등·환불 중 거부)를 그대로 쓴다.

export type CheckinOutcome =
  | {
      ok: true;
      status: CheckinResultStatus;
      reservation: Reservation;
      message: string;
    }
  | {
      ok: false;
      status: CheckinFailureStatus;
      reservation?: Reservation;
      message: string;
    };

const failureMessages: Record<CheckinFailureStatus, string> = {
  invalid: "올바른 체크인 QR이나 코드가 아닙니다.",
  expired: "만료된 QR입니다. 고객 화면의 새 QR로 다시 스캔해 주세요.",
  "not-found": "체크인할 예약을 찾을 수 없습니다.",
  ambiguous:
    "같은 코드를 가진 예약이 여러 건이라 확인할 수 없습니다. QR로 스캔해 주세요.",
  "too-early": "아직 체크인 시간이 아닙니다. 이용 시작 30분 전부터 체크인할 수 있습니다.",
  "too-late": "체크인 시간이 지났습니다(이용 종료 시각 이후).",
  "not-usable": "예약 완료 상태의 예약만 체크인할 수 있습니다.",
};

function fail(
  status: CheckinFailureStatus,
  reservation?: Reservation,
  message: string = failureMessages[status],
): CheckinOutcome {
  return { ok: false, status, reservation, message };
}

async function checkInReservation(
  reservationId: string,
  now: Date,
): Promise<CheckinOutcome> {
  const reservation = await getAdminReservationById(reservationId);
  if (!reservation) return fail("not-found");

  // 이미 체크인된 예약은 구간과 상관없이 그 사실을 알려준다(재스캔 멱등).
  if (reservation.status === "used") {
    return {
      ok: true,
      status: "already-checked-in",
      reservation,
      message: "이미 체크인된 예약입니다.",
    };
  }
  // 체크인 마감이 지나 미이용 처리된 예약은 "시간 지남"으로 알린다(관리자 예약 관리에서 이용 완료로 바로잡을 수 있다).
  if (reservation.status === "no_show") return fail("too-late", reservation);
  if (reservation.status !== "reserved") return fail("not-usable", reservation);

  const window = checkCheckinWindow(reservation, now);
  if (!window.ok) {
    return fail(
      window.reason === "invalid-schedule" ? "not-usable" : window.reason,
      reservation,
    );
  }

  const result = await markReservationUsedInDb(reservation.id);
  if (!result.ok) {
    // not-usable에는 환불 진행 중 같은 구체 사유가 담겨 오므로 그 문구를 그대로 쓴다.
    return fail(result.status, result.reservation ?? reservation, result.message);
  }
  return {
    ok: true,
    status: result.status === "used" ? "checked-in" : "already-checked-in",
    reservation: result.reservation,
    message:
      result.status === "used" ? "체크인되었습니다." : "이미 체크인된 예약입니다.",
  };
}

export async function checkInWithToken(
  token: string,
  now: Date = new Date(),
): Promise<CheckinOutcome> {
  const verified = verifyCheckinToken(token, now);
  if (!verified.ok) return fail(verified.reason);
  return checkInReservation(verified.reservationId, now);
}

export async function checkInWithCode(
  code: string,
  now: Date = new Date(),
): Promise<CheckinOutcome> {
  // 지금 체크인 구간에 들어 있을 수 있는 예약: 시작이 (지금-이용시간, 지금+30분] 사이.
  // 그 양 끝의 KST 날짜만 조회하면 자정을 넘는 경우까지 덮는다.
  const dates = [
    ...new Set([
      kstDateString(new Date(now.getTime() - RESERVATION_DURATION_MS)),
      kstDateString(new Date(now.getTime() + CHECKIN_OPENS_BEFORE_START_MS)),
    ]),
  ];
  const candidates = (await listReservedReservationsOnDates(dates)).filter(
    (reservation) => checkCheckinWindow(reservation, now).ok,
  );

  const matches = matchCheckinCode(
    code,
    candidates.map((reservation) => reservation.id),
    now,
  );
  if (matches.length === 0) {
    return fail(
      "invalid",
      undefined,
      "코드가 맞지 않거나 만료되었습니다. 이미 체크인된 예약이면 코드로는 찾을 수 없습니다.",
    );
  }
  if (matches.length > 1) return fail("ambiguous");
  return checkInReservation(matches[0], now);
}
