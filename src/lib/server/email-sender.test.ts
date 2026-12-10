import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isEmailEnabled, sendEmail } from "@/lib/server/email-sender";

// Resend HTTP 호출을 fetch 대역으로 검증한다. 네트워크·DB 무관.

const message = {
  to: "customer@example.com",
  subject: "예약이 확정되었습니다",
  html: "<p>hi</p>",
  text: "hi",
  idempotencyKey: "reservation-created/res-1",
};

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("sendEmail", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("RESEND_API_KEY", "re_test_key");
    vi.stubEnv("EMAIL_FROM", "");
    vi.stubEnv("EMAIL_REDIRECT_TO", "");
  });

  afterEach(() => {
    fetchMock.mockReset();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("키가 없으면 보내지 않고 disabled", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    expect(isEmailEnabled()).toBe(false);
    await expect(sendEmail(message)).resolves.toEqual({ status: "disabled" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Resend API로 보내고, 멱등 키·기본 발신 주소를 붙인다", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "email-1" }));

    await expect(sendEmail(message)).resolves.toEqual({ status: "sent", id: "email-1" });

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://api.resend.com/emails");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer re_test_key");
    expect(headers["Idempotency-Key"]).toBe("reservation-created/res-1");
    expect(JSON.parse(String(init.body))).toMatchObject({
      from: "서울체육예약 <onboarding@resend.dev>",
      to: ["customer@example.com"],
      subject: "예약이 확정되었습니다",
    });
  });

  it("EMAIL_REDIRECT_TO가 있으면 그 주소로 돌려 보내고 제목에 [테스트]를 붙인다", async () => {
    vi.stubEnv("EMAIL_REDIRECT_TO", "me@example.com");
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "email-2" }));

    await sendEmail(message);

    const body = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(body.to).toEqual(["me@example.com"]);
    expect(body.subject).toBe("[테스트] 예약이 확정되었습니다");
  });

  it("실패 응답은 failed로 돌려주고, 메시지 속 메일 주소는 가린다", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(403, {
        message: "You can only send testing emails to your own email address (owner@example.com).",
      }),
    );

    const result = await sendEmail(message);

    expect(result.status).toBe("failed");
    if (result.status !== "failed") return;
    expect(result.httpStatus).toBe(403);
    expect(result.message).toContain("<email>");
    expect(result.message).not.toContain("owner@example.com");
  });

  it("네트워크 오류도 throw하지 않고 failed", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(sendEmail(message)).resolves.toMatchObject({
      status: "failed",
      httpStatus: null,
    });
  });
});
