import { describe, expect, it } from "vitest";
import type { ErrorEvent } from "@sentry/nextjs";
import { scrubSentryEvent, sentryInitOptions } from "@/lib/server/sentry-options";

// Sentry로 나가는 이벤트에서 개인정보를 지우는지 본다. 네트워크 무관.

describe("scrubSentryEvent", () => {
  it("쿠키·요청 본문·인증/IP 헤더를 지우고 나머지 헤더는 둔다", () => {
    const event = {
      type: undefined,
      request: {
        url: "https://example.app/api/reservations",
        cookies: { session: "secret" },
        data: { phone: "010-1234-5678" },
        headers: {
          Authorization: "Bearer token",
          cookie: "a=b",
          "x-forwarded-for": "1.2.3.4",
          "user-agent": "Mozilla",
        },
      },
    } as ErrorEvent;

    const scrubbed = scrubSentryEvent(event);

    expect(scrubbed.request?.cookies).toBeUndefined();
    expect(scrubbed.request?.data).toBeUndefined();
    expect(scrubbed.request?.headers).toEqual({ "user-agent": "Mozilla" });
  });

  it("사용자는 uid만 남기고, 메시지·예외 값의 메일 주소를 가린다", () => {
    const event = {
      type: undefined,
      user: { id: "uid-1", email: "a@example.com", ip_address: "1.2.3.4" },
      message: "send failed for a@example.com",
      exception: { values: [{ type: "Error", value: "owner b.c@mail.example.org rejected" }] },
    } as ErrorEvent;

    const scrubbed = scrubSentryEvent(event);

    expect(scrubbed.user).toEqual({ id: "uid-1" });
    expect(scrubbed.message).toBe("send failed for <email>");
    expect(scrubbed.exception?.values?.[0]?.value).toBe("owner <email> rejected");
  });

  it("오류만 모으고 트레이싱은 끈다", () => {
    expect(sentryInitOptions()).toMatchObject({ tracesSampleRate: 0, sendDefaultPii: false });
  });
});
