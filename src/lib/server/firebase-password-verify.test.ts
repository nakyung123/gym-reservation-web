import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  verifyEmailPassword,
  verifyPasswordResetOobCode,
} from "@/lib/server/firebase-password-verify";

// 실제 Firebase 로 요청을 보내지 않는다. fetch 대역으로 시간 제한만 검사한다.
//
// 응답하지 않는 Firebase 를 흉내 낸다. 가짜 fetch 는 받은 signal 이 끊길 때 그 이유로 reject 하고,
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
  vi.stubGlobal("fetch", fetchMock);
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
  tracked.catch(() => {});
  return { state, tracked };
}

describe("Firebase REST 요청 시간 제한", () => {
  beforeEach(() => {
    // 공개 값이지만 tests/setup-env.ts 가 지우므로 테스트에서 직접 넣는다.
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_API_KEY", "test-api-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("비밀번호 확인은 5초 시간 제한 신호를 fetch 에 넘기고, 시간이 넘으면 network 로 끝난다", async () => {
    const { timeoutSpy, fetchMock, fireTimeout } = stubHangingFetch();

    const { state, tracked } = track(verifyEmailPassword("a@b.com", "pw"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeoutSpy.mock.results[0].value);
    expect(state.settled).toBe(false);

    fireTimeout();
    // 비밀번호 오류(invalid-credentials)가 아니라 network 다. route 는 이것을 502 로 돌려준다.
    await expect(tracked).resolves.toEqual({ ok: false, reason: "network" });
  });

  it("재설정 코드 확인은 5초 시간 제한 신호를 fetch 에 넘기고, 시간이 넘으면 network 로 끝난다", async () => {
    const { timeoutSpy, fetchMock, fireTimeout } = stubHangingFetch();

    const { state, tracked } = track(verifyPasswordResetOobCode("oob-code"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(timeoutSpy).toHaveBeenCalledWith(5_000);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(timeoutSpy.mock.results[0].value);
    expect(state.settled).toBe(false);

    fireTimeout();
    await expect(tracked).resolves.toEqual({ ok: false, reason: "network" });
  });
});

describe("Firebase 비밀번호 확인 응답 구분", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_API_KEY", "test-api-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  function stubResponse(status: number, body: unknown = {}) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(body), { status })),
    );
  }

  it.each([500, 503])("Firebase 가 %i 로 답하면 비밀번호 오류가 아니라 unavailable 로 끝난다", async (status) => {
    stubResponse(status);
    await expect(verifyEmailPassword("u@example.com", "pw")).resolves.toEqual({
      ok: false,
      reason: "unavailable",
      status,
    });
  });

  it.each([400, 429])("Firebase 가 %i 로 답하면 invalid-credentials 로 묶는다(계정 존재를 드러내지 않는다)", async (status) => {
    stubResponse(status, { error: { message: "INVALID_LOGIN_CREDENTIALS" } });
    await expect(verifyEmailPassword("u@example.com", "pw")).resolves.toEqual({
      ok: false,
      reason: "invalid-credentials",
    });
  });
});

describe("재설정 코드 확인 응답 구분", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_FIREBASE_API_KEY", "test-api-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("200 뒤 본문을 읽다 시간 제한에 끊기면 무효 코드가 아니라 network 로 끝난다", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(
          new DOMException("The operation was aborted due to timeout", "TimeoutError"),
        );
      },
    });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 200 })));

    await expect(verifyPasswordResetOobCode("oob-code")).resolves.toEqual({
      ok: false,
      reason: "network",
    });
  });

  it("본문은 읽었는데 email 이 없으면 invalid-code 로 끝난다", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ requestType: "PASSWORD_RESET" }), { status: 200 })),
    );
    await expect(verifyPasswordResetOobCode("oob-code")).resolves.toEqual({
      ok: false,
      reason: "invalid-code",
    });
  });

  it("Firebase 가 400 으로 답하면 invalid-code 로 끝난다", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: { message: "INVALID_OOB_CODE" } }), { status: 400 })),
    );
    await expect(verifyPasswordResetOobCode("oob-code")).resolves.toEqual({
      ok: false,
      reason: "invalid-code",
    });
  });

  it("본문에 email 이 있으면 그 이메일을 돌려준다", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ email: "u@example.com" }), { status: 200 })),
    );
    await expect(verifyPasswordResetOobCode("oob-code")).resolves.toEqual({
      ok: true,
      email: "u@example.com",
    });
  });
});
