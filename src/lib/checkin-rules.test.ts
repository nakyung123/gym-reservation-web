import { describe, expect, it } from "vitest";
import {
  checkCheckinWindow,
  getCheckinWindow,
  isCheckinCode,
  isCheckinCredentials,
  looksLikeCheckinToken,
  normalizeCheckinCode,
} from "@/lib/checkin-rules";

// 예약 date·time은 KST 벽시계다. 2026-12-10 10:00 KST = 01:00 UTC.
const reservation = { date: "2026-12-10", time: "10:00" };

describe("checkin window (KST)", () => {
  it("시작 30분 전에 열리고 시작+1시간에 닫힌다", () => {
    expect(getCheckinWindow(reservation)).toEqual({
      opensAt: new Date("2026-12-10T00:30:00.000Z"),
      closesAt: new Date("2026-12-10T02:00:00.000Z"),
    });
  });

  it("경계: 여는 시각은 포함, 닫는 시각은 제외", () => {
    expect(checkCheckinWindow(reservation, new Date("2026-12-10T00:29:59.999Z"))).toMatchObject({
      ok: false,
      reason: "too-early",
    });
    expect(checkCheckinWindow(reservation, new Date("2026-12-10T00:30:00.000Z")).ok).toBe(true);
    expect(checkCheckinWindow(reservation, new Date("2026-12-10T01:59:59.999Z")).ok).toBe(true);
    expect(checkCheckinWindow(reservation, new Date("2026-12-10T02:00:00.000Z"))).toMatchObject({
      ok: false,
      reason: "too-late",
    });
  });

  it("자정 직후 시작 예약은 전날 밤부터 열린다", () => {
    const window = getCheckinWindow({ date: "2026-12-11", time: "00:00" });
    // 2026-12-11 00:00 KST = 2026-12-10 15:00 UTC → 30분 전 = 14:30 UTC (KST 12-10 23:30)
    expect(window?.opensAt).toEqual(new Date("2026-12-10T14:30:00.000Z"));
  });

  it("날짜·시간 형식이 틀리면 체크인할 수 없다", () => {
    expect(checkCheckinWindow({ date: "2026-13-40", time: "25:00" })).toEqual({
      ok: false,
      reason: "invalid-schedule",
    });
  });
});

describe("code & token shape", () => {
  it("코드는 숫자 6자리만 받고, 공백·하이픈은 지워서 비교한다", () => {
    expect(isCheckinCode("123456")).toBe(true);
    expect(isCheckinCode("12345")).toBe(false);
    expect(isCheckinCode("12345a")).toBe(false);
    expect(normalizeCheckinCode(" 123 456 ")).toBe("123456");
    expect(normalizeCheckinCode("123-456")).toBe("123456");
  });

  it("체크인 토큰 앞머리만 보고 다른 QR을 거른다", () => {
    expect(looksLikeCheckinToken("GCK1.1.sig.id")).toBe(true);
    expect(looksLikeCheckinToken("https://example.com")).toBe(false);
    expect(looksLikeCheckinToken("RESERVATIO")).toBe(false);
  });

  it("발급 응답 형식을 검사한다", () => {
    const valid = {
      token: "GCK1.1.sig.id",
      code: "123456",
      issuedAt: "2026-12-10T00:30:00.000Z",
      refreshAt: "2026-12-10T00:30:30.000Z",
      expiresAt: "2026-12-10T00:31:00.000Z",
      window: { opensAt: "2026-12-10T00:30:00.000Z", closesAt: "2026-12-10T02:00:00.000Z" },
    };
    expect(isCheckinCredentials(valid)).toBe(true);
    expect(isCheckinCredentials({ ...valid, code: "12" })).toBe(false);
    expect(isCheckinCredentials({ ...valid, issuedAt: "nope" })).toBe(false);
    expect(isCheckinCredentials({ ...valid, window: undefined })).toBe(false);
  });
});
