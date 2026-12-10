import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// reportServerError: DSN이 없으면 Sentry를 불러오지 않고, 있으면 응답 뒤(after)에 보내고 flush한다.

const { captureException, flush, after } = vi.hoisted(() => ({
  captureException: vi.fn(),
  flush: vi.fn(async () => true),
  after: vi.fn(),
}));

vi.mock("@sentry/nextjs", () => ({ captureException, flush }));
vi.mock("next/server", () => ({ after }));

const { reportServerError, isErrorReportingEnabled } = await import(
  "@/lib/server/error-reporting"
);

describe("reportServerError", () => {
  beforeEach(() => {
    vi.stubEnv("SENTRY_DSN", "https://key@o0.ingest.sentry.io/0");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("SENTRY_DSN이 없으면 아무것도 하지 않는다", () => {
    vi.stubEnv("SENTRY_DSN", "");
    expect(isErrorReportingEnabled()).toBe(false);
    reportServerError(new Error("boom"), "ctx");
    expect(after).not.toHaveBeenCalled();
    expect(captureException).not.toHaveBeenCalled();
  });

  it("요청 안에서는 after로 응답 뒤에 보내고 flush를 기다린다", async () => {
    const error = new Error("boom");
    reportServerError(error, "Failed to list reservations");

    expect(after).toHaveBeenCalledTimes(1);
    expect(captureException).not.toHaveBeenCalled();

    const task = after.mock.calls[0][0] as () => Promise<void>;
    await task();
    expect(captureException).toHaveBeenCalledWith(error, {
      tags: { context: "Failed to list reservations" },
    });
    expect(flush).toHaveBeenCalled();
  });

  it("after를 쓸 수 없는 곳(요청 밖)에서는 바로 보낸다", async () => {
    after.mockImplementationOnce(() => {
      throw new Error("outside request scope");
    });
    reportServerError(new Error("boom"), "ctx");
    await vi.waitFor(() => expect(captureException).toHaveBeenCalledTimes(1));
  });

  it("Sentry 전송이 실패해도 throw하지 않는다", async () => {
    captureException.mockImplementationOnce(() => {
      throw new Error("sentry down");
    });
    reportServerError(new Error("boom"), "ctx");
    const task = after.mock.calls[0][0] as () => Promise<void>;
    await expect(task()).resolves.toBeUndefined();
  });
});
