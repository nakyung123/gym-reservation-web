import "server-only";
import {
  OAuthProviderError,
  type OAuthProviderStep,
  transportError,
} from "@/lib/server/oauth/provider-error";

// 네이버 로그인 REST API 흐름의 서버 측 구현.
// authorize URL 생성 → code ↔ token 교환 → user info 조회.
// 응답의 id는 항상 string이지만 외부 가정 변동을 흡수하기 위해 String()으로 정규화한다.
// 이메일은 네이버에서 별도 검수 없이 받을 수 있어 동의 항목으로 요청한다.
// 토큰 교환·사용자 정보 조회의 실패는 OAuthProviderError(단계·종류·상태 코드)로 던진다(callback 로그용).

const NAVER_AUTHORIZE_URL = "https://nid.naver.com/oauth2.0/authorize";
const NAVER_TOKEN_URL = "https://nid.naver.com/oauth2.0/token";
const NAVER_USER_INFO_URL = "https://openapi.naver.com/v1/nid/me";
// 네이버가 응답하지 않으면 로그인 요청이 함수 실행 한도까지 멈춘다. 이를 막는 시간 제한이다.
// AbortSignal.timeout 은 응답 헤더와 본문 읽기를 모두 끊는다. 5초는 잰 값이 아니라 추정이다.
const NAVER_REQUEST_TIMEOUT_MS = 5_000;

export type NaverTokenSet = {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  tokenType: string;
};

export type NaverProfile = {
  providerUserId: string;
  email: string | null;
};

// step 을 주면(토큰 교환) 설정 오류를 OAuthProviderError 로 던진다. authorize URL 만들기는 일반 Error.
function requireEnv(step?: OAuthProviderStep): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = process.env.NAVER_CLIENT_ID;
  const clientSecret = process.env.NAVER_CLIENT_SECRET;
  const redirectUri = process.env.NAVER_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) {
    const message =
      "NAVER_CLIENT_ID, NAVER_CLIENT_SECRET, NAVER_REDIRECT_URI 중 하나 이상이 설정되어 있지 않습니다.";
    throw step ? new OAuthProviderError(message, { step, kind: "config" }) : new Error(message);
  }
  return { clientId, clientSecret, redirectUri };
}

export function buildNaverAuthorizeUrl(params: { state: string }): string {
  const { clientId, redirectUri } = requireEnv();
  const url = new URL(NAVER_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", params.state);
  return url.toString();
}

export async function exchangeNaverCode(
  code: string,
  state: string,
): Promise<NaverTokenSet> {
  const { clientId, clientSecret, redirectUri } = requireEnv("token");

  // 네이버는 client_secret도 token 교환 시 필수.
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: redirectUri,
    code,
    state,
  });

  let response: Response;
  try {
    response = await fetch(NAVER_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(NAVER_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw transportError("네이버 토큰 발급 요청이 끝나지 않았습니다.", "token", error);
  }

  if (!response.ok) {
    throw new OAuthProviderError(
      `네이버 토큰 발급에 실패했습니다. status=${response.status}`,
      { step: "token", kind: "rejected", status: response.status },
    );
  }

  // 본문 해석 실패(SyntaxError)는 응답이 이상한 것이고, 그 밖의 실패는 본문을 읽다 끊긴 것이다.
  let data: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number | string;
    token_type?: string;
    error?: string;
  } | null;
  try {
    data = (await response.json()) as typeof data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw transportError("네이버 토큰 응답을 읽지 못했습니다.", "token", error);
    }
    data = null;
  }
  if (!data) {
    throw new OAuthProviderError("네이버 토큰 응답이 올바르지 않습니다.", {
      step: "token",
      kind: "invalid-response",
    });
  }

  if (data.error) {
    throw new OAuthProviderError(`네이버 토큰 발급 오류: ${data.error}`, {
      step: "token",
      kind: "rejected",
      status: response.status,
      providerCode: data.error,
    });
  }

  const expiresInRaw = data.expires_in;
  const expiresIn =
    typeof expiresInRaw === "number"
      ? expiresInRaw
      : typeof expiresInRaw === "string"
        ? Number.parseInt(expiresInRaw, 10)
        : NaN;

  if (!data.access_token || !Number.isFinite(expiresIn)) {
    throw new OAuthProviderError("네이버 토큰 응답이 올바르지 않습니다.", {
      step: "token",
      kind: "invalid-response",
    });
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresIn,
    tokenType: data.token_type ?? "bearer",
  };
}

export async function fetchNaverUserInfo(
  accessToken: string,
): Promise<NaverProfile> {
  let response: Response;
  try {
    response = await fetch(NAVER_USER_INFO_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(NAVER_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw transportError("네이버 사용자 정보 요청이 끝나지 않았습니다.", "userinfo", error);
  }

  if (!response.ok) {
    throw new OAuthProviderError(
      `네이버 사용자 정보 조회에 실패했습니다. status=${response.status}`,
      { step: "userinfo", kind: "rejected", status: response.status },
    );
  }

  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw transportError("네이버 사용자 정보 응답을 읽지 못했습니다.", "userinfo", error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OAuthProviderError("네이버 사용자 정보 응답을 해석하지 못했습니다.", {
      step: "userinfo",
      kind: "invalid-response",
    });
  }

  return normalizeNaverUserInfo(parsed);
}

function invalidUserInfo(message: string): OAuthProviderError {
  return new OAuthProviderError(message, { step: "userinfo", kind: "invalid-response" });
}

// 응답 normalization은 테스트가 쉽도록 export. 네이버 응답 구조는
// { resultcode, message, response: { id, email, ... } }. email만 사용한다.
export function normalizeNaverUserInfo(raw: unknown): NaverProfile {
  if (!raw || typeof raw !== "object") {
    throw invalidUserInfo("네이버 사용자 정보 응답이 올바르지 않습니다.");
  }

  const envelope = raw as {
    resultcode?: unknown;
    message?: unknown;
    response?: unknown;
  };

  if (envelope.resultcode !== undefined && envelope.resultcode !== "00") {
    const detail =
      typeof envelope.message === "string"
        ? envelope.message
        : String(envelope.resultcode);
    throw new OAuthProviderError(`네이버 사용자 정보 응답이 오류입니다: ${detail}`, {
      step: "userinfo",
      kind: "rejected",
      providerCode: typeof envelope.resultcode === "string" ? envelope.resultcode : undefined,
    });
  }

  const response = envelope.response;
  if (!response || typeof response !== "object") {
    throw invalidUserInfo("네이버 사용자 정보 본문이 비어 있습니다.");
  }

  const data = response as {
    id?: unknown;
    email?: unknown;
  };

  if (data.id === undefined || data.id === null) {
    throw invalidUserInfo("네이버 사용자 id가 비어 있습니다.");
  }

  const providerUserId = String(data.id).trim();
  if (providerUserId.length === 0) {
    throw invalidUserInfo("네이버 사용자 id가 비어 있습니다.");
  }

  return {
    providerUserId,
    email:
      typeof data.email === "string" && data.email.length > 0
        ? data.email
        : null,
  };
}
