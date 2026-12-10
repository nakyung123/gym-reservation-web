import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  CHECKIN_ACCEPTED_PAST_STEPS,
  CHECKIN_CODE_LENGTH,
  CHECKIN_STEP_SECONDS,
  CHECKIN_TOKEN_PREFIX,
} from "@/lib/checkin-rules";

// 현장 체크인 QR 토큰·6자리 코드의 발급과 검증.
//
// 상태를 DB에 저장하지 않는다. 서버만 아는 키(CHECKIN_TOKEN_SECRET)로
// (예약 id, 30초 주기 번호)에 서명하므로, 예약 id만 알거나 오래된 화면을 캡처해서는 체크인할 수 없다.
// 같은 토큰을 60초 안에 두 번 스캔해도 이용 완료 처리가 멱등이라 두 번째는 "이미 체크인"이 된다.
//
// 토큰 형식: GCK1.<주기 번호>.<서명 22자(base64url)>.<예약 id>
// 예약 id를 맨 뒤에 둬서 id에 어떤 문자가 와도 앞 세 칸만 잘라 해석할 수 있다.

const TOKEN_PREFIX = CHECKIN_TOKEN_PREFIX;
const SIGNATURE_LENGTH = 22; // HMAC-SHA256 앞 16바이트의 base64url
const MIN_SECRET_LENGTH = 32;

export class CheckinSecretMissingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CheckinSecretMissingError";
  }
}

// 키가 없거나 짧으면 명시적으로 실패한다(No Silent Fallback). 다른 키로 대신하지 않는다.
function getSecret(): string {
  const secret = process.env.CHECKIN_TOKEN_SECRET?.trim();
  if (!secret) {
    throw new CheckinSecretMissingError(
      "[checkin] CHECKIN_TOKEN_SECRET 환경변수가 설정되어 있지 않습니다.",
    );
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    throw new CheckinSecretMissingError(
      `[checkin] CHECKIN_TOKEN_SECRET는 ${MIN_SECRET_LENGTH}자 이상이어야 합니다.`,
    );
  }
  return secret;
}

export function checkinStepAt(now: Date): number {
  return Math.floor(now.getTime() / 1000 / CHECKIN_STEP_SECONDS);
}

function stepStart(step: number): Date {
  return new Date(step * CHECKIN_STEP_SECONDS * 1000);
}

// 토큰 서명과 코드가 서로 바꿔 쓰이지 않도록 용도(kind)를 서명 입력에 넣는다.
function hmac(kind: "token" | "code", reservationId: string, step: number): Buffer {
  return createHmac("sha256", getSecret())
    .update(`${kind}|${reservationId}|${step}`)
    .digest();
}

function tokenSignature(reservationId: string, step: number): string {
  return hmac("token", reservationId, step)
    .subarray(0, 16)
    .toString("base64url");
}

export function computeCheckinCode(reservationId: string, step: number): string {
  const value = hmac("code", reservationId, step).readUInt32BE(0);
  return String(value % 10 ** CHECKIN_CODE_LENGTH).padStart(
    CHECKIN_CODE_LENGTH,
    "0",
  );
}

export type IssuedCheckinCredentials = {
  token: string;
  code: string;
  refreshAt: Date;
  expiresAt: Date;
};

export function issueCheckinCredentials(
  reservationId: string,
  now: Date = new Date(),
): IssuedCheckinCredentials {
  const step = checkinStepAt(now);
  return {
    token: `${TOKEN_PREFIX}.${step}.${tokenSignature(reservationId, step)}.${reservationId}`,
    code: computeCheckinCode(reservationId, step),
    refreshAt: stepStart(step + 1),
    expiresAt: stepStart(step + 1 + CHECKIN_ACCEPTED_PAST_STEPS),
  };
}

// 검증 가능한 주기 번호들(현재 → 과거 순).
function acceptedSteps(now: Date): number[] {
  const current = checkinStepAt(now);
  return Array.from(
    { length: CHECKIN_ACCEPTED_PAST_STEPS + 1 },
    (_, index) => current - index,
  );
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export type CheckinTokenVerification =
  | { ok: true; reservationId: string }
  | { ok: false; reason: "invalid" | "expired" };

export function verifyCheckinToken(
  token: string,
  now: Date = new Date(),
): CheckinTokenVerification {
  const parts = token.trim().split(".");
  if (parts.length < 4 || parts[0] !== TOKEN_PREFIX) {
    return { ok: false, reason: "invalid" };
  }
  const [, stepText, signature] = parts;
  const reservationId = parts.slice(3).join(".");
  if (
    !/^\d{1,15}$/.test(stepText) ||
    signature.length !== SIGNATURE_LENGTH ||
    reservationId.length === 0
  ) {
    return { ok: false, reason: "invalid" };
  }

  const step = Number(stepText);
  // 서명부터 확인한다. 서명이 틀린 토큰에는 만료 여부도 알려주지 않는다.
  if (!safeEqual(signature, tokenSignature(reservationId, step))) {
    return { ok: false, reason: "invalid" };
  }
  if (!acceptedSteps(now).includes(step)) {
    return { ok: false, reason: "expired" };
  }
  return { ok: true, reservationId };
}

// 후보 예약 중 지금 유효한 6자리 코드가 일치하는 예약 id를 돌려준다.
// 일치가 둘 이상이면 호출 측이 모호함으로 거부한다(엉뚱한 예약을 체크인하지 않도록).
export function matchCheckinCode(
  code: string,
  candidateReservationIds: readonly string[],
  now: Date = new Date(),
): string[] {
  const steps = acceptedSteps(now);
  return candidateReservationIds.filter((reservationId) =>
    steps.some((step) => safeEqual(computeCheckinCode(reservationId, step), code)),
  );
}
