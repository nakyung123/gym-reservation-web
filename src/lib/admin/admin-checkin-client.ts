"use client";

import { getAdminAuthHeader } from "@/lib/admin/admin-auth-headers";
import { isAbortError } from "@/lib/async-error";
import type { CheckinFailureStatus, CheckinResultStatus } from "@/lib/checkin-rules";
import { isReservation } from "@/lib/reservation-repository";
import type { Reservation } from "@/types/domain";

// 관리자 현장 체크인(POST /api/admin/checkin) client 접근 계층.

export type AdminCheckinInput = { token: string } | { code: string };

export type AdminCheckinResult =
  | {
      ok: true;
      status: CheckinResultStatus;
      message: string;
      reservation: Reservation;
      gymName: string | null;
    }
  | {
      ok: false;
      // 서버가 알려준 사유. 네트워크·인증 등 서버 판단 이전의 실패는 "error".
      status: CheckinFailureStatus | "error";
      message: string;
      reservation: Reservation | null;
      gymName: string | null;
    };

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await response.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const FAILURE_STATUSES: readonly string[] = [
  "invalid",
  "expired",
  "not-found",
  "ambiguous",
  "too-early",
  "too-late",
  "not-usable",
] satisfies CheckinFailureStatus[];

export async function submitAdminCheckin(
  input: AdminCheckinInput,
  signal?: AbortSignal,
): Promise<AdminCheckinResult> {
  const auth = await getAdminAuthHeader();
  if (!auth.ok) {
    return { ok: false, status: "error", message: auth.message, reservation: null, gymName: null };
  }

  let response: Response;
  try {
    response = await fetch("/api/admin/checkin", {
      method: "POST",
      headers: { ...auth.headers, "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    return {
      ok: false,
      status: "error",
      message: "체크인 요청을 보내지 못했습니다. 인터넷 연결을 확인해 주세요.",
      reservation: null,
      gymName: null,
    };
  }

  const data = await readJson(response);
  const message =
    typeof data.message === "string" && data.message.trim()
      ? data.message
      : `체크인 처리 실패: status=${response.status}`;
  const reservation = isReservation(data.reservation) ? data.reservation : null;
  const gymName = typeof data.gymName === "string" ? data.gymName : null;

  if (
    response.ok &&
    reservation &&
    (data.status === "checked-in" || data.status === "already-checked-in")
  ) {
    return { ok: true, status: data.status, message, reservation, gymName };
  }
  if (response.ok) {
    return {
      ok: false,
      status: "error",
      message: "체크인 응답 형식이 올바르지 않습니다.",
      reservation: null,
      gymName: null,
    };
  }
  const status =
    typeof data.status === "string" && FAILURE_STATUSES.includes(data.status)
      ? (data.status as CheckinFailureStatus)
      : "error";
  return { ok: false, status, message, reservation, gymName };
}
