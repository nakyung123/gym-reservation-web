import { getReservationStartInstant } from "@/lib/reservation-rules";
import type { Reservation } from "@/types/domain";

// 현장 QR 체크인 규칙의 SSOT.
// 사용자 QR 화면(브라우저)과 토큰 발급·검증(서버)이 같은 값을 쓴다. 서버 전용 의존이 없다.

// 이용 시간은 슬롯 길이 데이터가 없어 시작+1시간으로 고정한다(사용자 확정값).
export const RESERVATION_DURATION_MS = 60 * 60 * 1000;

// 체크인은 이용 시작 30분 전부터 종료 시각까지 받는다.
export const CHECKIN_OPENS_BEFORE_START_MS = 30 * 60 * 1000;

// QR 토큰과 6자리 코드는 30초마다 바뀐다.
// 검증은 현재 주기와 바로 앞 주기까지 받는다(최대 60초). 화면 갱신과 스캔 사이 지연을 흡수한다.
export const CHECKIN_STEP_SECONDS = 30;
export const CHECKIN_ACCEPTED_PAST_STEPS = 1;

export const CHECKIN_CODE_LENGTH = 6;

// QR 토큰 앞머리. 스캐너가 다른 QR(결제·홍보물 등)을 서버로 보내기 전에 걸러낸다.
// 서명 검증은 서버(checkin-token.ts)만 한다.
export const CHECKIN_TOKEN_PREFIX = "GCK1";

export function looksLikeCheckinToken(value: string): boolean {
  return value.startsWith(`${CHECKIN_TOKEN_PREFIX}.`);
}

export type CheckinWindow = {
  opensAt: Date;
  closesAt: Date;
};

export type CheckinWindowCheck =
  | { ok: true; window: CheckinWindow }
  | { ok: false; reason: "too-early" | "too-late"; window: CheckinWindow }
  | { ok: false; reason: "invalid-schedule" };

// 예약의 체크인 가능 구간. date·time은 KST 벽시계로 해석한다(reservation-rules와 동일).
export function getCheckinWindow(
  reservation: Pick<Reservation, "date" | "time">,
): CheckinWindow | null {
  const start = getReservationStartInstant(reservation.date, reservation.time);
  if (!start) return null;
  return {
    opensAt: new Date(start.getTime() - CHECKIN_OPENS_BEFORE_START_MS),
    closesAt: new Date(start.getTime() + RESERVATION_DURATION_MS),
  };
}

export function checkCheckinWindow(
  reservation: Pick<Reservation, "date" | "time">,
  now: Date = new Date(),
): CheckinWindowCheck {
  const window = getCheckinWindow(reservation);
  if (!window) return { ok: false, reason: "invalid-schedule" };
  const at = now.getTime();
  if (at < window.opensAt.getTime()) {
    return { ok: false, reason: "too-early", window };
  }
  if (at >= window.closesAt.getTime()) {
    return { ok: false, reason: "too-late", window };
  }
  return { ok: true, window };
}

// 직원이 입력하는 코드 형식 검사(숫자 6자리). 공백·하이픈은 호출 측에서 지우고 넘긴다.
export function isCheckinCode(value: unknown): value is string {
  return (
    typeof value === "string" &&
    new RegExp(`^\\d{${CHECKIN_CODE_LENGTH}}$`).test(value)
  );
}

export function normalizeCheckinCode(value: string): string {
  return value.replace(/[\s-]/g, "");
}

// GET /api/reservations/[id]/checkin-token 응답 본문.
export type CheckinCredentials = {
  token: string;
  code: string;
  // 서버가 발급한 시각. 화면은 이 값과 refreshAt의 차이만큼 기다린다(기기 시계가 틀려도 주기가 맞도록).
  issuedAt: string;
  // 이 시각에 새 토큰을 받아 교체한다(다음 주기 시작).
  refreshAt: string;
  // 이 토큰을 서버가 더는 받지 않는 시각.
  expiresAt: string;
  window: { opensAt: string; closesAt: string };
};

function isIsoString(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

export function isCheckinCredentials(value: unknown): value is CheckinCredentials {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  const w = v.window as Record<string, unknown> | undefined;
  return (
    typeof v.token === "string" &&
    v.token.length > 0 &&
    isCheckinCode(v.code) &&
    isIsoString(v.issuedAt) &&
    isIsoString(v.refreshAt) &&
    isIsoString(v.expiresAt) &&
    !!w &&
    isIsoString(w.opensAt) &&
    isIsoString(w.closesAt)
  );
}

// 체크인 처리 결과(관리자 스캔 API 응답의 status).
export type CheckinResultStatus =
  | "checked-in"
  | "already-checked-in";

export type CheckinFailureStatus =
  | "invalid"
  | "expired"
  | "not-found"
  | "ambiguous"
  | "too-early"
  | "too-late"
  | "not-usable";
