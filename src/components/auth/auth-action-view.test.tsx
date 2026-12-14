// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AuthActionView, LOGIN_ID_LOAD_FAILED_MESSAGE } from "@/components/auth/auth-action-view";

// 비밀번호 재설정 화면(mode=resetPassword)에서 아이디 조회 결과에 따라 아이디 칸이 어떻게 보이는지 본다.
// Firebase·서버를 부르지 않는다. firebase/auth, 아이디 조회 helper, next 라우터를 대역으로 바꾼다.
// (vitest.unit.config.ts include 대상)
const { fetchLoginIdByResetCode, verifyPasswordResetCode, confirmPasswordReset } = vi.hoisted(() => ({
  fetchLoginIdByResetCode: vi.fn(),
  verifyPasswordResetCode: vi.fn(),
  confirmPasswordReset: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("mode=resetPassword&oobCode=oob-1"),
}));

vi.mock("firebase/auth", () => ({
  applyActionCode: vi.fn(),
  confirmPasswordReset,
  verifyPasswordResetCode,
}));

vi.mock("@/lib/firebase-client", () => ({
  getFirebaseClient: () => ({ auth: {} }),
}));

vi.mock("@/lib/find-account-client", () => ({
  fetchLoginIdByResetCode,
}));

const SOCIAL_ACCOUNT_TEXT = "설정된 아이디가 없습니다 (소셜 로그인 계정)";

describe("AuthActionView 비밀번호 재설정의 아이디 칸", () => {
  afterEach(() => {
    cleanup();
    vi.resetAllMocks();
  });

  it("아이디 조회가 실패하면 소셜 계정이라고 보이지 않고 실패 안내를 보이며, 비밀번호 재설정 칸은 그대로 있다", async () => {
    verifyPasswordResetCode.mockResolvedValue("u@example.com");
    fetchLoginIdByResetCode.mockResolvedValue({
      ok: false,
      message: "아이디를 조회하지 못했습니다. 잠시 후 다시 시도해 주세요.",
    });

    render(<AuthActionView />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(LOGIN_ID_LOAD_FAILED_MESSAGE);
    expect(LOGIN_ID_LOAD_FAILED_MESSAGE).toBe(
      "아이디를 불러오지 못했습니다. 잠시 후 이 페이지를 새로 고쳐 주세요. 비밀번호는 지금 재설정할 수 있습니다.",
    );
    expect(screen.queryByText(SOCIAL_ACCOUNT_TEXT)).toBeNull();
    expect(screen.getByPlaceholderText(/비밀번호 \(영문 소문자/)).toBeTruthy();
  });

  it("아이디 조회가 실패한 채 비밀번호 변경도 실패하면, 다시 보이는 폼에서도 소셜 계정이라고 보이지 않는다", async () => {
    verifyPasswordResetCode.mockResolvedValue("u@example.com");
    fetchLoginIdByResetCode.mockResolvedValue({ ok: false, message: "실패" });
    confirmPasswordReset.mockRejectedValue(Object.assign(new Error("x"), { code: "auth/network-request-failed" }));

    render(<AuthActionView />);
    await screen.findByText(LOGIN_ID_LOAD_FAILED_MESSAGE);

    fireEvent.change(screen.getByPlaceholderText(/비밀번호 \(영문 소문자/), {
      target: { value: "abcd123!" },
    });
    fireEvent.change(screen.getByPlaceholderText("비밀번호를 확인해 주세요."), {
      target: { value: "abcd123!" },
    });
    fireEvent.submit(screen.getByPlaceholderText(/비밀번호 \(영문 소문자/).closest("form")!);

    expect(await screen.findByText("비밀번호 변경에 실패했습니다. 다시 시도해 주세요.")).toBeTruthy();
    expect(confirmPasswordReset).toHaveBeenCalledTimes(1);
    expect(screen.getByText(LOGIN_ID_LOAD_FAILED_MESSAGE)).toBeTruthy();
    expect(screen.queryByText(SOCIAL_ACCOUNT_TEXT)).toBeNull();
  });

  it("조회에 성공했는데 아이디가 없으면 지금처럼 소셜 계정 문구를 보인다", async () => {
    verifyPasswordResetCode.mockResolvedValue("u@example.com");
    fetchLoginIdByResetCode.mockResolvedValue({ ok: true, loginId: null });

    render(<AuthActionView />);

    expect(await screen.findByText(SOCIAL_ACCOUNT_TEXT)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("조회에 성공하면 아이디를 보인다", async () => {
    verifyPasswordResetCode.mockResolvedValue("u@example.com");
    fetchLoginIdByResetCode.mockResolvedValue({ ok: true, loginId: "myloginid" });

    render(<AuthActionView />);

    expect(await screen.findByText("myloginid")).toBeTruthy();
    expect(screen.queryByText(SOCIAL_ACCOUNT_TEXT)).toBeNull();
  });
});
