import "server-only";
import {
  OAuthProviderError,
  type OAuthProviderStep,
  transportError,
} from "@/lib/server/oauth/provider-error";

// 카카오 로그인 REST API 흐름의 서버 측 구현.
// authorize URL 생성 → code ↔ token 교환 → user info 조회.
// user info의 id는 number 타입이지만 안전 정수 범위 이슈를 피하기 위해 항상 string으로 정규화한다.
// 토큰 교환·사용자 정보 조회의 실패는 OAuthProviderError(단계·종류·상태 코드)로 던진다(callback 로그용).

const KAKAO_AUTHORIZE_URL = "https://kauth.kakao.com/oauth/authorize";
const KAKAO_TOKEN_URL = "https://kauth.kakao.com/oauth/token";
const KAKAO_USER_INFO_URL = "https://kapi.kakao.com/v2/user/me";
// 카카오가 응답하지 않으면 로그인 요청이 함수 실행 한도까지 멈춘다. 이를 막는 시간 제한이다.
// AbortSignal.timeout 은 응답 헤더와 본문 읽기를 모두 끊는다. 5초는 잰 값이 아니라 추정이다.
const KAKAO_REQUEST_TIMEOUT_MS = 5_000;

export type KakaoTokenSet = {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number;
  tokenType: string;
};

export type KakaoProfile = {
  providerUserId: string;
  email: string | null;
  isEmailValid: boolean;
  isEmailVerified: boolean;
  emailNeedsAgreement: boolean;
};

// step 을 주면(토큰 교환) 설정 오류를 OAuthProviderError 로 던진다. authorize URL 만들기는 일반 Error.
function requireEnv(step?: OAuthProviderStep): { restApiKey: string; redirectUri: string } {
  const restApiKey = process.env.KAKAO_REST_API_KEY;
  const redirectUri = process.env.KAKAO_REDIRECT_URI;
  if (!restApiKey || !redirectUri) {
    const message =
      "KAKAO_REST_API_KEY 또는 KAKAO_REDIRECT_URI 환경 변수가 설정되어 있지 않습니다.";
    throw step ? new OAuthProviderError(message, { step, kind: "config" }) : new Error(message);
  }
  return { restApiKey, redirectUri };
}

export function buildKakaoAuthorizeUrl(params: {
  state: string;
  scope?: string;
}): string {
  const { restApiKey, redirectUri } = requireEnv();
  const url = new URL(KAKAO_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", restApiKey);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", params.state);
  if (params.scope) {
    url.searchParams.set("scope", params.scope);
  }
  return url.toString();
}

export async function exchangeKakaoCode(code: string): Promise<KakaoTokenSet> {
  const { restApiKey, redirectUri } = requireEnv("token");
  const clientSecret = process.env.KAKAO_CLIENT_SECRET;

  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: restApiKey,
    redirect_uri: redirectUri,
    code,
  });
  if (clientSecret) {
    body.set("client_secret", clientSecret);
  }

  let response: Response;
  try {
    response = await fetch(KAKAO_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
      },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(KAKAO_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw transportError("카카오 토큰 발급 요청이 끝나지 않았습니다.", "token", error);
  }

  if (!response.ok) {
    throw new OAuthProviderError(
      `카카오 토큰 발급에 실패했습니다. status=${response.status}`,
      { step: "token", kind: "rejected", status: response.status },
    );
  }

  // 본문 해석 실패(SyntaxError)는 응답이 이상한 것이고, 그 밖의 실패는 본문을 읽다 끊긴 것이다.
  let data: {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    token_type?: string;
  } | null;
  try {
    data = (await response.json()) as typeof data;
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw transportError("카카오 토큰 응답을 읽지 못했습니다.", "token", error);
    }
    data = null;
  }

  if (!data || !data.access_token || typeof data.expires_in !== "number") {
    throw new OAuthProviderError("카카오 토큰 응답이 올바르지 않습니다.", {
      step: "token",
      kind: "invalid-response",
    });
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? null,
    expiresIn: data.expires_in,
    tokenType: data.token_type ?? "bearer",
  };
}

export async function fetchKakaoUserInfo(
  accessToken: string,
): Promise<KakaoProfile> {
  let response: Response;
  try {
    response = await fetch(KAKAO_USER_INFO_URL, {
      method: "GET",
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(KAKAO_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw transportError("카카오 사용자 정보 요청이 끝나지 않았습니다.", "userinfo", error);
  }

  if (!response.ok) {
    throw new OAuthProviderError(
      `카카오 사용자 정보 조회에 실패했습니다. status=${response.status}`,
      { step: "userinfo", kind: "rejected", status: response.status },
    );
  }

  // raw text를 파싱한 뒤 id는 String()으로 정규화한다.
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    throw transportError("카카오 사용자 정보 응답을 읽지 못했습니다.", "userinfo", error);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new OAuthProviderError("카카오 사용자 정보 응답을 해석하지 못했습니다.", {
      step: "userinfo",
      kind: "invalid-response",
    });
  }

  return normalizeKakaoUserInfo(parsed);
}

function invalidUserInfo(message: string): OAuthProviderError {
  return new OAuthProviderError(message, { step: "userinfo", kind: "invalid-response" });
}

// 응답 normalization은 테스트가 쉽도록 export해 단위 테스트에서 직접 사용한다.
export function normalizeKakaoUserInfo(raw: unknown): KakaoProfile {
  if (!raw || typeof raw !== "object") {
    throw invalidUserInfo("카카오 사용자 정보 응답이 올바르지 않습니다.");
  }

  const data = raw as {
    id?: unknown;
    kakao_account?: {
      email?: unknown;
      is_email_valid?: unknown;
      is_email_verified?: unknown;
      email_needs_agreement?: unknown;
    };
  };

  if (data.id === undefined || data.id === null) {
    throw invalidUserInfo("카카오 사용자 id가 비어 있습니다.");
  }

  const providerUserId = String(data.id).trim();
  if (providerUserId.length === 0) {
    throw invalidUserInfo("카카오 사용자 id가 비어 있습니다.");
  }

  const account = data.kakao_account ?? {};

  return {
    providerUserId,
    email:
      typeof account.email === "string" && account.email.length > 0
        ? account.email
        : null,
    isEmailValid:
      typeof account.is_email_valid === "boolean"
        ? account.is_email_valid
        : false,
    isEmailVerified:
      typeof account.is_email_verified === "boolean"
        ? account.is_email_verified
        : false,
    emailNeedsAgreement:
      typeof account.email_needs_agreement === "boolean"
        ? account.email_needs_agreement
        : false,
  };
}
