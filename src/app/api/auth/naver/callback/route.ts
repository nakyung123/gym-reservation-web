import { cookies } from "next/headers";
import type { NextRequest } from "next/server";
import { consumePendingAttempt } from "@/lib/server/oauth/attempt-store";
import { buildExternalAuthUid } from "@/lib/server/oauth/external-auth-uid";
import { oauthFailureLogDetail } from "@/lib/server/oauth/provider-error";
import {
  createTicket,
  HANDOVER_TICKET_TTL_MS,
  type HandoverProfilePayload,
} from "@/lib/server/oauth/handover-ticket";
import {
  exchangeNaverCode,
  fetchNaverUserInfo,
  type NaverProfile,
} from "@/lib/server/oauth/naver-provider";
import {
  generateOpaqueToken,
  OAUTH_ATTEMPT_COOKIE,
  OAUTH_HANDOVER_COOKIE,
  safeEqualToken,
} from "@/lib/server/oauth/oauth-state";
import {
  checkRateLimit,
  extractClientIp,
} from "@/lib/server/rate-limit";

export const dynamic = "force-dynamic";

const PROVIDER_OAUTH_ERROR_MESSAGE =
  "네이버 로그인 요청이 취소되었거나 실패했습니다.";

// 네이버에서 돌아오는 redirect callback. 카카오 callback과 동형 구조.
// Firebase user record는 만들지 않는다. Firebase 사용자는 클라이언트의 signInWithCustomToken 이
// 만든다. /finalize 는 provider 이메일이 있으면 updateUser 로 맞추고 ticket 을 finalized 로 닫는다.

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const state = params.get("state");
  const oauthError = params.get("error");
  const origin = request.nextUrl.origin;

  // callback은 provider redirect라 정상 사용자는 1~2회만 호출. IP 기반으로 폭주만 차단.
  const ipLimit = await checkRateLimit({
    scope: "oauth-callback:ip",
    identifier: extractClientIp(request.headers),
    limit: 30,
    windowMs: 60_000,
  });
  if (!ipLimit.ok) {
    return errorRedirect(
      origin,
      "rate_limited",
      "요청이 너무 많습니다. 잠시 후 다시 시도해 주세요.",
    );
  }

  const cookieStore = await cookies();
  const attemptCookie = cookieStore.get(OAUTH_ATTEMPT_COOKIE);
  if (attemptCookie) {
    cookieStore.delete(OAUTH_ATTEMPT_COOKIE);
  }
  cookieStore.delete(OAUTH_HANDOVER_COOKIE);

  if (oauthError) {
    return errorRedirect(
      origin,
      "naver_oauth_error",
      PROVIDER_OAUTH_ERROR_MESSAGE,
    );
  }
  if (!code || !state) {
    return errorRedirect(
      origin,
      "invalid_callback",
      "필수 파라미터가 누락됐습니다.",
    );
  }
  if (!attemptCookie) {
    return errorRedirect(
      origin,
      "missing_attempt",
      "로그인 attempt 쿠키가 없습니다.",
    );
  }

  const attempt = await consumePendingAttempt(attemptCookie.value);
  if (!attempt) {
    return errorRedirect(
      origin,
      "invalid_attempt",
      "유효하지 않은 로그인 attempt입니다.",
    );
  }
  if (!safeEqualToken(state, attempt.state)) {
    return errorRedirect(
      origin,
      "state_mismatch",
      "state 값이 일치하지 않습니다.",
    );
  }
  if (attempt.provider !== "naver") {
    return errorRedirect(
      origin,
      "provider_mismatch",
      "provider가 일치하지 않습니다.",
    );
  }

  let naverProfile: NaverProfile;
  try {
    // 네이버는 token 교환 시 state도 함께 요구한다.
    const tokenSet = await exchangeNaverCode(code, state);
    naverProfile = await fetchNaverUserInfo(tokenSet.accessToken);
  } catch (error) {
    // 실패 단계·종류·상태 코드만 남긴다. 인가 코드·state·토큰·사용자 정보는 남기지 않는다.
    console.error("[naver callback] token/userinfo failed", oauthFailureLogDetail(error));
    return errorRedirect(
      origin,
      "naver_api_failed",
      "네이버 인증에 실패했습니다.",
    );
  }

  const targetUid = buildExternalAuthUid("naver", naverProfile.providerUserId);
  const handoverNonce = generateOpaqueToken();
  const profilePayload = toProfilePayload(naverProfile);

  let ticket: Awaited<ReturnType<typeof createTicket>>;
  try {
    ticket = await createTicket({
      targetUid,
      provider: "naver",
      handoverNonce,
      profilePayload,
    });
  } catch {
    console.error("[naver callback] ticket creation failed");
    return errorRedirect(
      origin,
      "handover_ticket_failed",
      "로그인 티켓 발급에 실패했습니다.",
    );
  }

  cookieStore.set(OAUTH_HANDOVER_COOKIE, handoverNonce, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: Math.floor(HANDOVER_TICKET_TTL_MS / 1000),
    secure: process.env.NODE_ENV === "production",
  });

  const url = buildHandoverRedirect(origin, {
    ticket: ticket.ticketId,
    provider: "naver",
  });
  return Response.redirect(url, 302);
}

function toProfilePayload(profile: NaverProfile): HandoverProfilePayload | null {
  // email만 finalize에서 admin.updateUser에 쓰인다. provider의 nickname/name/사진은 동기화하지 않는다.
  if (!profile.email) return null;
  return { email: profile.email };
}

function buildHandoverRedirect(
  origin: string,
  params: Record<string, string>,
): URL {
  const url = new URL("/auth/handover", origin);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return url;
}

function errorRedirect(
  origin: string,
  code: string,
  description: string,
): Response {
  const url = buildHandoverRedirect(origin, {
    error: code,
    error_description: description,
    provider: "naver",
  });
  return Response.redirect(url, 302);
}
