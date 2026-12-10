import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CheckinSecretMissingError,
  checkinStepAt,
  computeCheckinCode,
  issueCheckinCredentials,
  matchCheckinCode,
  verifyCheckinToken,
} from "@/lib/server/checkin-token";

const SECRET = "test-checkin-secret-at-least-32-characters";
// 주기(30초) 경계에서 시작하는 시각. 경계 계산을 눈으로 확인하기 쉽게 한다.
const T0 = new Date("2026-12-10T05:00:00.000Z");
const plusSeconds = (seconds: number) => new Date(T0.getTime() + seconds * 1000);

beforeEach(() => {
  vi.stubEnv("CHECKIN_TOKEN_SECRET", SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("issueCheckinCredentials", () => {
  it("다음 주기 시작에 갱신하고, 그 다음 주기 시작에 만료되는 토큰·코드를 만든다", () => {
    const issued = issueCheckinCredentials("res-1", plusSeconds(10));
    expect(issued.token.startsWith("GCK1.")).toBe(true);
    expect(issued.code).toMatch(/^\d{6}$/);
    expect(issued.refreshAt).toEqual(plusSeconds(30));
    expect(issued.expiresAt).toEqual(plusSeconds(60));
  });

  it("같은 주기 안에서는 같은 값을, 주기가 바뀌면 다른 값을 준다", () => {
    const a = issueCheckinCredentials("res-1", plusSeconds(1));
    const b = issueCheckinCredentials("res-1", plusSeconds(29));
    const c = issueCheckinCredentials("res-1", plusSeconds(31));
    expect(b.token).toBe(a.token);
    expect(c.token).not.toBe(a.token);
  });

  it("키가 없거나 32자보다 짧으면 다른 키로 대신하지 않고 명시적으로 실패한다", () => {
    vi.stubEnv("CHECKIN_TOKEN_SECRET", "");
    expect(() => issueCheckinCredentials("res-1", T0)).toThrow(CheckinSecretMissingError);
    vi.stubEnv("CHECKIN_TOKEN_SECRET", "short-secret");
    expect(() => issueCheckinCredentials("res-1", T0)).toThrow(CheckinSecretMissingError);
  });
});

describe("verifyCheckinToken", () => {
  it("현재 주기와 바로 앞 주기의 토큰을 받는다", () => {
    const { token } = issueCheckinCredentials("res-1", T0);
    expect(verifyCheckinToken(token, plusSeconds(5))).toEqual({ ok: true, reservationId: "res-1" });
    expect(verifyCheckinToken(token, plusSeconds(59))).toEqual({ ok: true, reservationId: "res-1" });
  });

  it("두 주기가 지나면 만료로 거절한다(캡처한 화면 재사용 차단)", () => {
    const { token } = issueCheckinCredentials("res-1", T0);
    expect(verifyCheckinToken(token, plusSeconds(60))).toEqual({ ok: false, reason: "expired" });
  });

  it("미래 주기 토큰은 받지 않는다", () => {
    const { token } = issueCheckinCredentials("res-1", plusSeconds(30));
    expect(verifyCheckinToken(token, T0)).toEqual({ ok: false, reason: "expired" });
  });

  it("예약 id나 주기를 바꾸면 서명이 맞지 않아 거절한다", () => {
    const { token } = issueCheckinCredentials("res-1", T0);
    const [prefix, step, signature] = token.split(".");
    expect(verifyCheckinToken(`${prefix}.${step}.${signature}.res-2`, T0)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      verifyCheckinToken(`${prefix}.${Number(step) + 1}.${signature}.res-1`, plusSeconds(30)),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("다른 키로 서명한 토큰은 거절한다", () => {
    vi.stubEnv("CHECKIN_TOKEN_SECRET", "another-secret-that-is-also-32-chars-long");
    const { token } = issueCheckinCredentials("res-1", T0);
    vi.stubEnv("CHECKIN_TOKEN_SECRET", SECRET);
    expect(verifyCheckinToken(token, T0)).toEqual({ ok: false, reason: "invalid" });
  });

  it("형식이 틀린 값(예전 예약번호 QR 포함)은 거절한다", () => {
    for (const value of ["", "RESERVATIO", "GCK1", "GCK1.1.sig", "XXX1.1.aaaaaaaaaaaaaaaaaaaaaa.res-1", "GCK1.abc.aaaaaaaaaaaaaaaaaaaaaa.res-1", "GCK1.1.short.res-1", "GCK1.1.aaaaaaaaaaaaaaaaaaaaaa."]) {
      expect(verifyCheckinToken(value, T0)).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("예약 id에 점이 있어도 해석한다", () => {
    const { token } = issueCheckinCredentials("demo.res.1", T0);
    expect(verifyCheckinToken(token, T0)).toEqual({ ok: true, reservationId: "demo.res.1" });
  });
});

describe("matchCheckinCode", () => {
  it("현재·직전 주기 코드가 맞는 예약만 돌려준다", () => {
    const step = checkinStepAt(T0);
    const code = computeCheckinCode("res-1", step);
    expect(matchCheckinCode(code, ["res-1", "res-2"], plusSeconds(45))).toEqual(["res-1"]);
    expect(matchCheckinCode(code, ["res-1", "res-2"], plusSeconds(60))).toEqual([]);
  });

  it("토큰 서명과 코드는 서로 다른 값이다(한쪽으로 다른 쪽을 만들 수 없음)", () => {
    const issued = issueCheckinCredentials("res-1", T0);
    expect(issued.token).not.toContain(issued.code);
  });
});
