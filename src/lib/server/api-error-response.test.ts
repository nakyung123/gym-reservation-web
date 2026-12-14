import { Prisma } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isDatabaseBusyError,
  serverErrorOrBusyResponse,
  serverErrorResponse,
} from "./api-error-response";

// Prisma 6.19.3 엔진이 내는 문장(query_engine 파일에서 확인). 앞에 호출 위치가 붙는 경우를 흉내 낸다.
const TX_START_TIMEOUT =
  "Transaction API error: Unable to start a transaction in the given time.";
const TX_EXPIRED =
  "Transaction API error: Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5123 ms passed since the start of the transaction. Consider increasing the interactive transaction timeout or doing less work in the transaction.";
const POOL_TIMEOUT =
  "Timed out fetching a new connection from the connection pool. More info: http://pris.ly/d/connection-pool (Current connection pool timeout: 10, connection limit: 13)";

function prismaError(code: string, message: string) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: "6.19.3",
  });
}

function withInvocationPrefix(engineMessage: string) {
  return [
    "",
    "Invalid `prisma.reservation.findMany()` invocation:",
    "",
    '{ where: { phone: "010-1234-5678" } }',
    "",
    engineMessage,
  ].join("\n");
}

describe("serverErrorResponse", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("500 응답에는 원문 오류 메시지를 노출하지 않고 서버 로그에는 안전한 진단 정보만 남긴다", async () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const rawError = new Error("raw database secret") as Error & {
      code: string;
    };
    rawError.code = "P2002";

    const response = serverErrorResponse(
      "잠시 후 다시 시도해 주세요.",
      "[profile] update failed",
      rawError,
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      message: "잠시 후 다시 시도해 주세요.",
    });
    expect(errorSpy).toHaveBeenCalledWith("[profile] update failed", {
      errorType: "Error",
      name: "Error",
      code: "P2002",
    });
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain("raw database");
  });

  it("Firebase Admin SDK 의 앱 오류 코드(app/...)는 서버 로그에 남긴다", () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const adminError = new Error("raw network detail") as Error & { code: string };
    adminError.name = "FirebaseAppError";
    adminError.code = "app/network-timeout";

    const response = serverErrorResponse(
      "로그인 처리 중 오류가 발생했습니다. 다시 시도해 주세요.",
      "[login-id] Firebase 사용자 조회 실패",
      adminError,
      502,
    );

    expect(response.status).toBe(502);
    expect(errorSpy).toHaveBeenCalledWith("[login-id] Firebase 사용자 조회 실패", {
      errorType: "Error",
      name: "FirebaseAppError",
      code: "app/network-timeout",
    });
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain("raw network");
  });

  it("허용된 오류 코드 형태가 아니면 code도 서버 로그에 남기지 않는다", () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    const rawError = new Error("raw database secret") as Error & {
      code: string;
    };
    rawError.code = "secretLikeTokenValue1234567890";

    serverErrorResponse(
      "잠시 후 다시 시도해 주세요.",
      "[profile] update failed",
      rawError,
    );

    expect(errorSpy).toHaveBeenCalledWith("[profile] update failed", {
      errorType: "Error",
      name: "Error",
    });
    expect(errorSpy.mock.calls.flat().join(" ")).not.toContain(
      "secretLikeTokenValue",
    );
  });

  it.each([
    ["P2028", TX_START_TIMEOUT, "Unable to start a transaction in the given time."],
    [
      "P2028",
      TX_EXPIRED,
      "Transaction already closed: A query cannot be executed on an expired transaction. The timeout for this transaction was 5000 ms, however 5123 ms passed since the start of the transaction. Consider increasing the interactive transaction timeout or doing less work in the transaction.".slice(
        0,
        300,
      ),
    ],
    [
      "P2024",
      POOL_TIMEOUT,
      "Timed out fetching a new connection from the connection pool. More info: http://pris.ly/d/connection-pool (Current connection pool timeout: 10, connection limit: 13)",
    ],
  ])(
    "%s 시간 초과는 엔진 문장 부분만 detail 로 남겨 원인을 나눈다",
    (code, engineMessage, expectedDetail) => {
      const errorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      serverErrorResponse(
        "예약 요청을 처리하지 못했습니다.",
        "Failed to create reservation",
        prismaError(code, withInvocationPrefix(engineMessage)),
      );

      expect(errorSpy).toHaveBeenCalledWith("Failed to create reservation", {
        errorType: "Error",
        name: "PrismaClientKnownRequestError",
        code,
        detail: expectedDetail,
      });
      // 호출 위치 앞부분에 붙은 값(연락처)은 로그에 남지 않는다.
      const logged = JSON.stringify(errorSpy.mock.calls);
      expect(logged).not.toContain("010-1234-5678");
      expect(logged).not.toContain("invocation");
    },
  );

  it("P2024·P2028 이 아닌 Prisma 오류는 detail 을 남기지 않는다", () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    serverErrorResponse(
      "잠시 후 다시 시도해 주세요.",
      "[profile] update failed",
      prismaError("P2002", withInvocationPrefix(TX_START_TIMEOUT)),
    );

    expect(errorSpy).toHaveBeenCalledWith("[profile] update failed", {
      errorType: "Error",
      name: "PrismaClientKnownRequestError",
      code: "P2002",
    });
  });

  it("P2028 이라도 알려진 엔진 문장이 없으면 detail 을 남기지 않는다", () => {
    const errorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);

    serverErrorResponse(
      "잠시 후 다시 시도해 주세요.",
      "[profile] update failed",
      prismaError("P2028", "Transaction API error: something new 010-1234-5678"),
    );

    expect(errorSpy).toHaveBeenCalledWith("[profile] update failed", {
      errorType: "Error",
      name: "PrismaClientKnownRequestError",
      code: "P2028",
    });
  });
});

describe("serverErrorOrBusyResponse", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["P2028 트랜잭션 시작 시간 초과", prismaError("P2028", TX_START_TIMEOUT)],
    ["P2028 트랜잭션 실행 시간 초과", prismaError("P2028", TX_EXPIRED)],
    ["P2024 연결 풀 대기 초과", prismaError("P2024", POOL_TIMEOUT)],
  ])(
    "%s 이면 503 busy 와 Retry-After 로 다시 시도를 안내한다",
    async (_label, error) => {
      const errorSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => undefined);

      expect(isDatabaseBusyError(error)).toBe(true);
      const response = serverErrorOrBusyResponse(
        "예약 요청을 처리하지 못했습니다.",
        "Failed to create reservation",
        error,
      );

      expect(response.status).toBe(503);
      expect(response.headers.get("Retry-After")).toBe("5");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      await expect(response.json()).resolves.toEqual({
        status: "busy",
        message:
          "지금 예약 요청이 많아 처리하지 못했습니다. 잠시 후 다시 시도해 주세요.",
      });
      // 바쁨 응답도 원인을 나눌 수 있게 같은 형식으로 로그를 남긴다.
      expect(errorSpy).toHaveBeenCalledWith(
        "Failed to create reservation",
        expect.objectContaining({ code: error.code, detail: expect.any(String) }),
      );
    },
  );

  it.each([
    ["P2002 고유 제약 위반", prismaError("P2002", "Unique constraint failed")],
    ["P2034 쓰기 충돌", prismaError("P2034", "Transaction failed due to a write conflict")],
    ["보통 Error", new Error("database offline")],
    ["code 가 P2028 인 보통 객체", Object.assign(new Error("x"), { code: "P2028" })],
    ["문자열", "boom"],
  ])("%s 는 바쁨이 아니라 지금처럼 500 을 준다", async (_label, error) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);

    expect(isDatabaseBusyError(error)).toBe(false);
    const response = serverErrorOrBusyResponse(
      "예약 요청을 처리하지 못했습니다.",
      "Failed to create reservation",
      error,
    );

    expect(response.status).toBe(500);
    expect(response.headers.get("Retry-After")).toBeNull();
    await expect(response.json()).resolves.toEqual({
      message: "예약 요청을 처리하지 못했습니다.",
    });
  });
});
