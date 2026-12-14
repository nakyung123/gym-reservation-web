import "server-only";

// 카카오·네이버 로그인(provider) 호출이 실패했을 때 던지는 오류.
// callback 이 실패 원인(어느 단계에서, 어떤 종류로)을 로그에 남길 수 있게 한다.
// 사용자에게 보이는 응답은 이 오류와 상관없이 그대로다(callback 이 같은 redirect 로 보낸다).
//
// 로그에 남기는 것은 단계·종류·HTTP 상태·provider 의 짧은 오류 코드뿐이다.
// 인가 코드·state·토큰·사용자 id·이메일, provider 가 준 문장(message, error_description)은 남기지 않는다.

export type OAuthProviderStep = "token" | "userinfo";

export type OAuthProviderFailureKind =
  // 시간 제한(AbortSignal.timeout)에 끊김
  | "timeout"
  // 그 밖의 연결·본문 읽기 실패
  | "network"
  // provider 가 거절: HTTP 오류 상태, 네이버 토큰 응답의 error, 네이버 사용자 정보 resultcode 가 00 이 아님
  | "rejected"
  // 본문을 해석하지 못했거나 필요한 필드가 없음
  | "invalid-response"
  // 환경 변수가 없음
  | "config";

type OAuthProviderErrorDetail = {
  step: OAuthProviderStep;
  kind: OAuthProviderFailureKind;
  status?: number;
  providerCode?: string;
  cause?: unknown;
};

export class OAuthProviderError extends Error {
  readonly step: OAuthProviderStep;
  readonly kind: OAuthProviderFailureKind;
  readonly status?: number;
  readonly providerCode?: string;

  constructor(message: string, detail: OAuthProviderErrorDetail) {
    super(message, detail.cause === undefined ? undefined : { cause: detail.cause });
    this.name = "OAuthProviderError";
    this.step = detail.step;
    this.kind = detail.kind;
    if (detail.status !== undefined) this.status = detail.status;
    const providerCode = safeProviderCode(detail.providerCode);
    if (providerCode !== undefined) this.providerCode = providerCode;
  }
}

// provider 가 준 짧은 오류 코드(네이버 error 값, resultcode)만 남긴다. 문장이나 긴 값은 버린다.
export function safeProviderCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Za-z0-9_]{1,40}$/.test(value)
    ? value
    : undefined;
}

// fetch 나 본문 읽기에서 난 오류를 timeout / network 로 감싼다.
export function transportError(
  message: string,
  step: OAuthProviderStep,
  cause: unknown,
): OAuthProviderError {
  const kind =
    cause instanceof Error && cause.name === "TimeoutError" ? "timeout" : "network";
  return new OAuthProviderError(message, { step, kind, cause });
}

// callback 로그에 남길 값. OAuthProviderError 가 아니면 오류 이름만 남긴다.
export function oauthFailureLogDetail(error: unknown): Record<string, string | number> {
  if (error instanceof OAuthProviderError) {
    const detail: Record<string, string | number> = {
      step: error.step,
      kind: error.kind,
    };
    if (error.status !== undefined) detail.status = error.status;
    if (error.providerCode !== undefined) detail.providerCode = error.providerCode;
    return detail;
  }
  const name = error instanceof Error ? error.name : typeof error;
  return { errorType: /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(name) ? name : "unknown" };
}
