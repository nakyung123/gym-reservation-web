import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildKakaoAuthorizeUrl,
  exchangeKakaoCode,
  fetchKakaoUserInfo,
  normalizeKakaoUserInfo,
} from "@/lib/server/oauth/kakao-provider";

describe("buildKakaoAuthorizeUrl", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.KAKAO_REST_API_KEY = "test-rest-key";
    process.env.KAKAO_REDIRECT_URI = "http://localhost:3000/api/auth/kakao/callback";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("필수 파라미터를 포함한 authorize URL을 만든다", () => {
    const url = new URL(buildKakaoAuthorizeUrl({ state: "abc" }));
    expect(url.origin + url.pathname).toBe(
      "https://kauth.kakao.com/oauth/authorize",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("test-rest-key");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/auth/kakao/callback",
    );
    expect(url.searchParams.get("state")).toBe("abc");
  });

  it("scope가 주어지면 URL에 포함된다", () => {
    const url = new URL(
      buildKakaoAuthorizeUrl({ state: "abc", scope: "profile_nickname account_email" }),
    );
    expect(url.searchParams.get("scope")).toBe(
      "profile_nickname account_email",
    );
  });

  it("환경 변수가 비어 있으면 오류를 던진다", () => {
    delete process.env.KAKAO_REST_API_KEY;
    expect(() => buildKakaoAuthorizeUrl({ state: "abc" })).toThrow(
      /환경 변수/,
    );
  });
});

describe("normalizeKakaoUserInfo", () => {
  it("number id를 string으로 정규화하고 kakao_account 필드를 평탄화한다", () => {
    const profile = normalizeKakaoUserInfo({
      id: 123456789,
      kakao_account: {
        email: "user@example.com",
        is_email_valid: true,
        is_email_verified: true,
        email_needs_agreement: false,
      },
    });
    expect(profile.providerUserId).toBe("123456789");
    expect(profile.email).toBe("user@example.com");
    expect(profile.isEmailValid).toBe(true);
    expect(profile.isEmailVerified).toBe(true);
    expect(profile.emailNeedsAgreement).toBe(false);
  });

  it("id가 string으로 와도 그대로 정규화한다", () => {
    const profile = normalizeKakaoUserInfo({ id: "  9876  " });
    expect(profile.providerUserId).toBe("9876");
  });

  it("kakao_account가 비어 있으면 모든 옵셔널 필드는 null/false 기본값", () => {
    const profile = normalizeKakaoUserInfo({ id: 1 });
    expect(profile.email).toBeNull();
    expect(profile.isEmailValid).toBe(false);
    expect(profile.isEmailVerified).toBe(false);
    expect(profile.emailNeedsAgreement).toBe(false);
  });

  it("id 누락은 오류", () => {
    expect(() => normalizeKakaoUserInfo({})).toThrow(/id/);
    expect(() => normalizeKakaoUserInfo({ id: "  " })).toThrow(/id/);
  });

  it("객체가 아닌 응답은 오류", () => {
    expect(() => normalizeKakaoUserInfo(null)).toThrow(/응답/);
    expect(() => normalizeKakaoUserInfo("string")).toThrow(/응답/);
  });
});

describe("exchangeKakaoCode", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.KAKAO_REST_API_KEY = "k";
    process.env.KAKAO_REDIRECT_URI = "http://localhost/cb";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("정상 응답을 KakaoTokenSet으로 변환한다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: "AT",
        refresh_token: "RT",
        expires_in: 3600,
        token_type: "bearer",
      }),
    }) as unknown as typeof fetch;

    const result = await exchangeKakaoCode("code-123");
    expect(result).toEqual({
      accessToken: "AT",
      refreshToken: "RT",
      expiresIn: 3600,
      tokenType: "bearer",
    });
  });

  it("ok=false 응답은 오류로 던진다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({}),
    }) as unknown as typeof fetch;
    await expect(exchangeKakaoCode("bad")).rejects.toThrow(/토큰 발급/);
  });

  it("access_token이 없으면 오류로 던진다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ expires_in: 100 }),
    }) as unknown as typeof fetch;
    await expect(exchangeKakaoCode("c")).rejects.toThrow(/응답/);
  });
});

describe("fetchKakaoUserInfo", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("정상 응답을 KakaoProfile로 정규화한다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          id: 42,
          kakao_account: { email: "a@b.com" },
        }),
    }) as unknown as typeof fetch;
    const profile = await fetchKakaoUserInfo("AT");
    expect(profile.providerUserId).toBe("42");
    expect(profile.email).toBe("a@b.com");
  });

  it("ok=false 응답은 오류로 던진다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => "",
    }) as unknown as typeof fetch;
    await expect(fetchKakaoUserInfo("AT")).rejects.toThrow(/사용자 정보/);
  });

  it("JSON 파싱 실패는 명확한 오류로 던진다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "not-json",
    }) as unknown as typeof fetch;
    await expect(fetchKakaoUserInfo("AT")).rejects.toThrow(/해석/);
  });
});

// 응답하지 않는 카카오 서버를 흉내 낸다. 가짜 fetch 는 받은 signal 이 끊길 때 그 이유로 reject 하고,
// 그 전에는 끝나지 않는다. signal 을 받지 못하면 영원히 끝나지 않는다.
// vitest 가짜 타이머는 AbortSignal.timeout 을 움직이지 못해(Node 24 에서 확인) AbortSignal.timeout 을
// 테스트가 쥔 AbortController 의 signal 로 바꾸고, 시간 초과는 그 controller 를 직접 끊어 일으킨다.
function stubHangingFetch() {
  const controller = new AbortController();
  const timeoutSpy = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(controller.signal);
  const fetchMock = vi.fn(
    (_url: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        signal?.addEventListener("abort", () => reject(signal.reason));
      }),
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return {
    timeoutSpy,
    fetchMock,
    fireTimeout: () =>
      controller.abort(
        new DOMException("The operation was aborted due to timeout", "TimeoutError"),
      ),
  };
}

// 끝났는지 표시하는 변수를 달아 둔다. 끊기 전에 끝나지 않았는지 보기 위해서다.
function track<T>(promise: Promise<T>) {
  const state = { settled: false };
  const tracked = promise.finally(() => {
    state.settled = true;
  });
  // 끊기 전 단언이 실패해도 처리되지 않은 reject 경고가 나지 않게 한다.
  tracked.catch(() => {});
  return { state, tracked };
}

describe("카카오 요청 시간 제한", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.KAKAO_REST_API_KEY = "k";
    process.env.KAKAO_REDIRECT_URI = "http://localhost/cb";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("토큰 교환은 5초 시간 제한 신호를 fetch 에 넘기고, 시간이 넘으면 오류로 끝난다", async () => {
    const { timeoutSpy, fetchMock, fireTimeout } = stubHangingFetch();

    const { state, tracked } = track(exchangeKakaoCode("c"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeoutSpy.mock.results[0].value);
    expect(state.settled).toBe(false);

    fireTimeout();
    await expect(tracked).rejects.toMatchObject({ name: "OAuthProviderError", kind: "timeout" });
  });

  it("사용자 정보 조회는 5초 시간 제한 신호를 fetch 에 넘기고, 시간이 넘으면 오류로 끝난다", async () => {
    const { timeoutSpy, fetchMock, fireTimeout } = stubHangingFetch();

    const { state, tracked } = track(fetchKakaoUserInfo("AT"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeoutSpy.mock.results[0].value);
    expect(state.settled).toBe(false);

    fireTimeout();
    await expect(tracked).rejects.toMatchObject({ name: "OAuthProviderError", kind: "timeout" });
  });
});

// callback 로그가 실패 원인을 남길 수 있게, 실패마다 단계·종류·상태 코드를 담아 던지는지 본다.
describe("카카오 호출 실패의 단계·종류", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.KAKAO_REST_API_KEY = "k";
    process.env.KAKAO_REDIRECT_URI = "http://localhost/cb";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it("토큰 교환이 HTTP 오류면 rejected + 상태 코드", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    await expect(exchangeKakaoCode("c")).rejects.toMatchObject({
      name: "OAuthProviderError",
      step: "token",
      kind: "rejected",
      status: 500,
    });
  });

  it("토큰 교환 연결이 실패하면 network", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(exchangeKakaoCode("c")).rejects.toMatchObject({ step: "token", kind: "network" });
  });

  it("토큰 응답 본문을 해석하지 못하면 invalid-response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 200 })));
    await expect(exchangeKakaoCode("c")).rejects.toMatchObject({
      step: "token",
      kind: "invalid-response",
    });
  });

  it("토큰 응답이 200 인데 본문을 읽다 시간 제한에 끊기면 invalid-response 가 아니라 timeout", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(
          new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        );
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));
    await expect(exchangeKakaoCode("c")).rejects.toMatchObject({ step: "token", kind: "timeout" });
  });

  it("환경 변수가 없으면 토큰 교환은 config", async () => {
    delete process.env.KAKAO_REST_API_KEY;
    await expect(exchangeKakaoCode("c")).rejects.toMatchObject({ step: "token", kind: "config" });
  });

  it("사용자 정보가 HTTP 오류면 userinfo 단계의 rejected + 상태 코드", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 401 })));
    await expect(fetchKakaoUserInfo("AT")).rejects.toMatchObject({
      step: "userinfo",
      kind: "rejected",
      status: 401,
    });
  });

  it("사용자 정보에 id 가 없으면 userinfo 단계의 invalid-response", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    await expect(fetchKakaoUserInfo("AT")).rejects.toMatchObject({
      step: "userinfo",
      kind: "invalid-response",
    });
  });
});
