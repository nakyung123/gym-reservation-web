import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/auth/login-id-by-email/route";

// DB·Firebase 를 부르지 않는다. 재설정 코드 확인·Admin 조회·프로필 조회·rate limit 을 모두 대역으로 바꾼다.
// (vitest.unit.config.ts include 대상)
const { verifyPasswordResetOobCode, getUserByEmail, getUserProfile, checkRateLimit } =
  vi.hoisted(() => ({
    verifyPasswordResetOobCode: vi.fn(),
    getUserByEmail: vi.fn(),
    getUserProfile: vi.fn(),
    checkRateLimit: vi.fn(),
  }));

vi.mock("@/lib/server/firebase-password-verify", () => ({
  verifyPasswordResetOobCode,
}));

vi.mock("@/lib/server/firebase-admin", () => ({
  getAdminAuth: () => ({ getUserByEmail }),
}));

vi.mock("@/lib/server/db-user-profile-repository", () => ({
  getUserProfile,
}));

vi.mock("@/lib/server/rate-limit", () => ({
  checkRateLimit,
  extractClientIp: () => "203.0.113.1",
  rateLimitedJsonResponse: () => Response.json({ message: "limited" }, { status: 429 }),
}));

function requestFor(body: unknown) {
  return new NextRequest("http://localhost:3000/api/auth/login-id-by-email", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/auth/login-id-by-email", () => {
  beforeEach(() => {
    checkRateLimit.mockResolvedValue({ ok: true, remaining: 19, resetAt: new Date() });
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
    vi.restoreAllMocks();
  });

  it("재설정 코드 확인이 장애(network)면 아이디 없음(null)이 아니라 502 와 다시 시도 안내를 준다", async () => {
    verifyPasswordResetOobCode.mockResolvedValue({ ok: false, reason: "network" });

    const response = await POST(requestFor({ oobCode: "oob-1" }));

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toEqual({
      message: "아이디를 조회하지 못했습니다. 잠시 후 다시 시도해 주세요.",
    });
    expect(getUserByEmail).not.toHaveBeenCalled();
  });

  it("재설정 코드 확인이 설정 오류(config)면 500 을 준다", async () => {
    verifyPasswordResetOobCode.mockResolvedValue({ ok: false, reason: "config" });

    const response = await POST(requestFor({ oobCode: "oob-1" }));

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      message: "아이디를 조회하지 못했습니다.",
    });
  });

  it("코드가 무효면 아무것도 드러내지 않고 200 null 을 준다", async () => {
    verifyPasswordResetOobCode.mockResolvedValue({ ok: false, reason: "invalid-code" });

    const response = await POST(requestFor({ oobCode: "oob-1" }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ loginId: null });
  });

  it("코드가 맞으면 그 계정의 아이디를 준다", async () => {
    verifyPasswordResetOobCode.mockResolvedValue({ ok: true, email: "u@example.com" });
    getUserByEmail.mockResolvedValue({ uid: "uid-1" });
    getUserProfile.mockResolvedValue({ loginId: "myloginid" });

    const response = await POST(requestFor({ oobCode: "oob-1" }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ loginId: "myloginid" });
    expect(getUserByEmail).toHaveBeenCalledWith("u@example.com");
    expect(getUserProfile).toHaveBeenCalledWith("uid-1");
  });

  it("Firebase 에 그 이메일의 사용자가 없으면 200 null 을 준다", async () => {
    verifyPasswordResetOobCode.mockResolvedValue({ ok: true, email: "gone@example.com" });
    getUserByEmail.mockRejectedValue(
      Object.assign(new Error("no user"), { code: "auth/user-not-found" }),
    );

    const response = await POST(requestFor({ oobCode: "oob-1" }));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ loginId: null });
  });

  it("로그에 재설정 코드를 남기지 않는다", async () => {
    verifyPasswordResetOobCode.mockResolvedValue({ ok: false, reason: "network" });

    await POST(requestFor({ oobCode: "secret-oob-code-123" }));

    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain(
      "secret-oob-code-123",
    );
  });
});
