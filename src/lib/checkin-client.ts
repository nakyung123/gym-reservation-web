"use client";

import { isAbortError } from "@/lib/async-error";
import { isCheckinCredentials, type CheckinCredentials } from "@/lib/checkin-rules";
import { getFirebaseClient } from "@/lib/firebase-client";

// 사용자 QR 체크인 화면이 30초마다 부르는 토큰 발급 API의 client 접근 계층.

export type FetchCheckinCredentialsResult =
  | { ok: true; credentials: CheckinCredentials }
  | {
      ok: false;
      // unavailable: 체크인 시간이 아니거나(too-early/too-late) 체크인할 수 없는 예약(409).
      kind: "unavailable" | "auth-required" | "not-found" | "error";
      message: string;
      window?: { opensAt: string; closesAt: string };
    };

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const data: unknown = await response.json();
    return data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function messageOf(data: Record<string, unknown>, fallback: string): string {
  return typeof data.message === "string" && data.message.trim()
    ? data.message
    : fallback;
}

function windowOf(
  data: Record<string, unknown>,
): { opensAt: string; closesAt: string } | undefined {
  const w = data.window as Record<string, unknown> | undefined;
  return w && typeof w.opensAt === "string" && typeof w.closesAt === "string"
    ? { opensAt: w.opensAt, closesAt: w.closesAt }
    : undefined;
}

export async function fetchCheckinCredentials(
  reservationId: string,
  signal?: AbortSignal,
): Promise<FetchCheckinCredentialsResult> {
  let idToken: string;
  try {
    const { auth } = getFirebaseClient();
    if (!auth.currentUser) {
      return {
        ok: false,
        kind: "auth-required",
        message: "로그인 정보가 없어 체크인 QR을 불러올 수 없습니다.",
      };
    }
    idToken = await auth.currentUser.getIdToken();
  } catch {
    return {
      ok: false,
      kind: "error",
      message: "로그인 인증 정보를 확인하지 못했습니다. 다시 로그인해 주세요.",
    };
  }

  let response: Response;
  try {
    response = await fetch(
      `/api/reservations/${encodeURIComponent(reservationId)}/checkin-token`,
      { headers: { Authorization: `Bearer ${idToken}` }, cache: "no-store", signal },
    );
  } catch (error) {
    if (isAbortError(error)) throw error;
    return {
      ok: false,
      kind: "error",
      message: "체크인 QR을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.",
    };
  }

  const data = await readJson(response);
  if (response.ok) {
    return isCheckinCredentials(data)
      ? { ok: true, credentials: data }
      : { ok: false, kind: "error", message: "체크인 QR 응답 형식이 올바르지 않습니다." };
  }
  if (response.status === 409) {
    return {
      ok: false,
      kind: "unavailable",
      message: messageOf(data, "지금은 체크인할 수 없는 예약입니다."),
      window: windowOf(data),
    };
  }
  if (response.status === 404) {
    return { ok: false, kind: "not-found", message: messageOf(data, "예약을 찾을 수 없습니다.") };
  }
  if (response.status === 401 || response.status === 403) {
    return {
      ok: false,
      kind: "auth-required",
      message: messageOf(data, "다시 로그인한 뒤 시도해 주세요."),
    };
  }
  return {
    ok: false,
    kind: "error",
    message: messageOf(data, `체크인 QR을 불러오지 못했습니다(status=${response.status}).`),
  };
}
