import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildNaverAuthorizeUrl,
  exchangeNaverCode,
  fetchNaverUserInfo,
  normalizeNaverUserInfo,
} from "@/lib/server/oauth/naver-provider";

describe("buildNaverAuthorizeUrl", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.NAVER_CLIENT_ID = "test-client-id";
    process.env.NAVER_CLIENT_SECRET = "test-secret";
    process.env.NAVER_REDIRECT_URI =
      "http://localhost:3000/api/auth/naver/callback";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("필수 파라미터를 포함한 authorize URL을 만든다", () => {
    const url = new URL(buildNaverAuthorizeUrl({ state: "abc" }));
    expect(url.origin + url.pathname).toBe(
      "https://nid.naver.com/oauth2.0/authorize",
    );
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("client_id")).toBe("test-client-id");
    expect(url.searchParams.get("redirect_uri")).toBe(
      "http://localhost:3000/api/auth/naver/callback",
    );
    expect(url.searchParams.get("state")).toBe("abc");
  });

  it("환경 변수가 비어 있으면 오류를 던진다", () => {
    delete process.env.NAVER_CLIENT_ID;
    expect(() => buildNaverAuthorizeUrl({ state: "abc" })).toThrow(/설정/);
  });
});

describe("normalizeNaverUserInfo", () => {
  it("response.id를 string으로 정규화하고 email을 평탄화한다", () => {
    const profile = normalizeNaverUserInfo({
      resultcode: "00",
      message: "success",
      response: {
        id: "abc-9999",
        email: "user@example.com",
      },
    });
    expect(profile.providerUserId).toBe("abc-9999");
    expect(profile.email).toBe("user@example.com");
  });

  it("id 양옆 공백을 제거한다", () => {
    const profile = normalizeNaverUserInfo({
      resultcode: "00",
      response: { id: "  trim-me  " },
    });
    expect(profile.providerUserId).toBe("trim-me");
  });

  it("email이 비어 있으면 null로 반환한다", () => {
    const profile = normalizeNaverUserInfo({
      resultcode: "00",
      response: { id: "1" },
    });
    expect(profile.email).toBeNull();
  });

  it("resultcode가 00이 아니면 오류로 던진다", () => {
    expect(() =>
      normalizeNaverUserInfo({
        resultcode: "024",
        message: "Authentication failed",
        response: {},
      }),
    ).toThrow(/오류/);
  });

  it("response 본문이 없으면 오류", () => {
    expect(() => normalizeNaverUserInfo({ resultcode: "00" })).toThrow(/본문/);
  });

  it("id가 없으면 오류", () => {
    expect(() =>
      normalizeNaverUserInfo({ resultcode: "00", response: {} }),
    ).toThrow(/id/);
    expect(() =>
      normalizeNaverUserInfo({
        resultcode: "00",
        response: { id: "   " },
      }),
    ).toThrow(/id/);
  });

  it("객체가 아닌 응답은 오류", () => {
    expect(() => normalizeNaverUserInfo(null)).toThrow(/응답/);
    expect(() => normalizeNaverUserInfo("text")).toThrow(/응답/);
  });
});

describe("exchangeNaverCode", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.NAVER_CLIENT_ID = "c";
    process.env.NAVER_CLIENT_SECRET = "s";
    process.env.NAVER_REDIRECT_URI = "http://localhost/cb";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("정상 응답을 NaverTokenSet으로 변환한다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        access_token: "AT",
        refresh_token: "RT",
        expires_in: 3600,
        token_type: "bearer",
      }),
    }) as unknown as typeof fetch;

    const result = await exchangeNaverCode("code-123", "state-xyz");
    expect(result).toEqual({
      accessToken: "AT",
      refreshToken: "RT",
      expiresIn: 3600,
      tokenType: "bearer",
    });
  });

  it("expires_in이 string으로 와도 number로 정규화한다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ access_token: "AT", expires_in: "3600" }),
    }) as unknown as typeof fetch;
    const result = await exchangeNaverCode("c", "s");
    expect(result.expiresIn).toBe(3600);
  });

  it("ok=false 응답은 오류", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({}),
    }) as unknown as typeof fetch;
    await expect(exchangeNaverCode("bad", "s")).rejects.toThrow(/토큰 발급/);
  });

  it("응답에 error 필드가 있으면 오류로 던진다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ error: "invalid_request" }),
    }) as unknown as typeof fetch;
    await expect(exchangeNaverCode("c", "s")).rejects.toThrow(/오류/);
  });

  it("access_token이 없으면 오류", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ expires_in: 100 }),
    }) as unknown as typeof fetch;
    await expect(exchangeNaverCode("c", "s")).rejects.toThrow(/응답/);
  });
});

describe("fetchNaverUserInfo", () => {
  const originalFetch = global.fetch;

  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("정상 응답을 NaverProfile로 정규화한다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () =>
        JSON.stringify({
          resultcode: "00",
          response: {
            id: "user-1",
            email: "a@b.com",
          },
        }),
    }) as unknown as typeof fetch;
    const profile = await fetchNaverUserInfo("AT");
    expect(profile.providerUserId).toBe("user-1");
    expect(profile.email).toBe("a@b.com");
  });

  it("ok=false 응답은 오류", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => "",
    }) as unknown as typeof fetch;
    await expect(fetchNaverUserInfo("AT")).rejects.toThrow(/사용자 정보/);
  });

  it("JSON 파싱 실패는 명확한 오류로 던진다", async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      text: async () => "not-json",
    }) as unknown as typeof fetch;
    await expect(fetchNaverUserInfo("AT")).rejects.toThrow(/해석/);
  });
});

// 응답하지 않는 네이버 서버를 흉내 낸다. 가짜 fetch 는 받은 signal 이 끊길 때 그 이유로 reject 하고,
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

describe("네이버 요청 시간 제한", () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.NAVER_CLIENT_ID = "id";
    process.env.NAVER_CLIENT_SECRET = "secret";
    process.env.NAVER_REDIRECT_URI = "http://localhost/cb";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("토큰 교환은 5초 시간 제한 신호를 fetch 에 넘기고, 시간이 넘으면 오류로 끝난다", async () => {
    const { timeoutSpy, fetchMock, fireTimeout } = stubHangingFetch();

    const { state, tracked } = track(exchangeNaverCode("c", "s"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeoutSpy.mock.results[0].value);
    expect(state.settled).toBe(false);

    fireTimeout();
    await expect(tracked).rejects.toMatchObject({ name: "OAuthProviderError", kind: "timeout" });
  });

  it("사용자 정보 조회는 5초 시간 제한 신호를 fetch 에 넘기고, 시간이 넘으면 오류로 끝난다", async () => {
    const { timeoutSpy, fetchMock, fireTimeout } = stubHangingFetch();

    const { state, tracked } = track(fetchNaverUserInfo("AT"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeoutSpy.mock.results[0].value);
    expect(state.settled).toBe(false);

    fireTimeout();
    await expect(tracked).rejects.toMatchObject({ name: "OAuthProviderError", kind: "timeout" });
  });
});

// callback 로그가 실패 원인을 남길 수 있게, 실패마다 단계·종류·상태 코드·짧은 오류 코드를 담아 던지는지 본다.
describe("네이버 호출 실패의 단계·종류", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.NAVER_CLIENT_ID = "test-client-id";
    process.env.NAVER_CLIENT_SECRET = "test-secret";
    process.env.NAVER_REDIRECT_URI = "http://localhost/cb";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
  });

  it("토큰 응답의 error 값을 짧은 오류 코드로 담는다", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: "invalid_request", error_description: "no valid data in session" }), { status: 200 }),
      ),
    );
    const error = await exchangeNaverCode("c", "s").catch((e: unknown) => e);
    expect(error).toMatchObject({
      name: "OAuthProviderError",
      step: "token",
      kind: "rejected",
      providerCode: "invalid_request",
    });
    // provider 가 준 문장(error_description)은 오류 필드에 담지 않는다.
    expect(JSON.stringify({ ...(error as object) })).not.toContain("no valid data");
  });

  it("토큰 교환이 시간 제한 밖이면 timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }),
    );
    await expect(exchangeNaverCode("c", "s")).rejects.toMatchObject({ step: "token", kind: "timeout" });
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
    await expect(exchangeNaverCode("c", "s")).rejects.toMatchObject({ step: "token", kind: "timeout" });
  });

  it("사용자 정보 resultcode 가 00 이 아니면 rejected + resultcode", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ resultcode: "024", message: "Authentication failed" }), { status: 200 }),
      ),
    );
    await expect(fetchNaverUserInfo("AT")).rejects.toMatchObject({
      step: "userinfo",
      kind: "rejected",
      providerCode: "024",
    });
  });

  it("짧은 코드 형식이 아닌 값은 오류 코드로 담지 않는다", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "bad value with spaces" }), { status: 200 })),
    );
    const error = (await exchangeNaverCode("c", "s").catch((e: unknown) => e)) as { providerCode?: string };
    expect(error.providerCode).toBeUndefined();
  });
});
