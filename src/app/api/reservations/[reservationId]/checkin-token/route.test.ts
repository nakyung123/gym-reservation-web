import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/reservations/[reservationId]/checkin-token/route";
import { isCheckinCredentials } from "@/lib/checkin-rules";
import { verifyCheckinToken } from "@/lib/server/checkin-token";
import {
  cancelReservationInDb,
  createReservationInDb,
} from "@/lib/server/db-reservation-repository";
import { TEST_GYM, futureDate } from "@tests/setup-db";

const { verifyIdToken } = vi.hoisted(() => ({ verifyIdToken: vi.fn() }));

vi.mock("@/lib/server/firebase-admin", () => ({
  getAdminAuth: () => ({ verifyIdToken }),
}));

const SECRET = "test-checkin-secret-at-least-32-characters";
const OWNER = "checkin-token-owner";

function requestFor(reservationId: string, idToken: string | null = "test-id-token") {
  return new NextRequest(
    `http://localhost:3000/api/reservations/${encodeURIComponent(reservationId)}/checkin-token`,
    { headers: idToken ? { Authorization: `Bearer ${idToken}` } : {} },
  );
}

function contextFor(reservationId: string) {
  return { params: Promise.resolve({ reservationId }) };
}

async function createReservation(userId = OWNER, time = "10:00") {
  const created = await createReservationInDb({
    userId,
    draft: { gymId: TEST_GYM.id, sport: "배드민턴", date: futureDate(), time },
    gym: TEST_GYM,
  });
  if (!created.ok) throw new Error(`예약 생성 실패: ${created.status}`);
  return created.reservation;
}

// 예약일(KST)의 특정 시각으로 시계를 옮긴다. DB 호출을 막지 않게 Date 만 바꾼다.
function setKstTime(hhmm: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${futureDate()}T${hhmm}:00+09:00`));
}

describe("GET /api/reservations/[reservationId]/checkin-token", () => {
  beforeEach(() => {
    vi.stubEnv("CHECKIN_TOKEN_SECRET", SECRET);
    verifyIdToken.mockReset();
    verifyIdToken.mockResolvedValue({ uid: OWNER });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it("체크인 시간 안이면 본인 예약의 서명된 토큰과 6자리 코드를 준다", async () => {
    const reservation = await createReservation();
    setKstTime("09:40");

    const response = await GET(requestFor(reservation.id), contextFor(reservation.id));
    const body: unknown = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(isCheckinCredentials(body)).toBe(true);
    if (!isCheckinCredentials(body)) return;
    expect(verifyCheckinToken(body.token)).toEqual({ ok: true, reservationId: reservation.id });
    expect(Date.parse(body.refreshAt)).toBeGreaterThan(Date.parse(body.issuedAt));
    expect(Date.parse(body.expiresAt)).toBeGreaterThan(Date.parse(body.refreshAt));
  });

  it("시작 30분 전보다 이르면 409 too-early와 체크인 가능 시간을 준다", async () => {
    const reservation = await createReservation();
    // 기대값은 시계를 옮기기 전에 계산한다(옮긴 뒤 futureDate()를 부르면 날짜가 한 번 더 밀린다).
    const expectedOpensAt = new Date(`${futureDate()}T09:30:00+09:00`).toISOString();
    const expectedClosesAt = new Date(`${futureDate()}T11:00:00+09:00`).toISOString();
    setKstTime("09:29");

    const response = await GET(requestFor(reservation.id), contextFor(reservation.id));
    const body = (await response.json()) as {
      status?: unknown;
      window?: { opensAt?: unknown; closesAt?: unknown };
    };

    expect(response.status).toBe(409);
    expect(body.status).toBe("too-early");
    expect(body.window?.opensAt).toBe(expectedOpensAt);
    expect(body.window?.closesAt).toBe(expectedClosesAt);
  });

  it("이용 종료 시각부터는 409 too-late로 거절한다", async () => {
    const reservation = await createReservation();
    setKstTime("11:00");

    const response = await GET(requestFor(reservation.id), contextFor(reservation.id));
    const body = (await response.json()) as { status?: unknown };

    expect(response.status).toBe(409);
    expect(body.status).toBe("too-late");
  });

  it("남의 예약은 404로 숨긴다", async () => {
    const reservation = await createReservation("someone-else");
    setKstTime("09:40");

    const response = await GET(requestFor(reservation.id), contextFor(reservation.id));
    expect(response.status).toBe(404);
  });

  it("취소된 예약에는 발급하지 않는다", async () => {
    const reservation = await createReservation();
    const cancelled = await cancelReservationInDb(OWNER, reservation.id);
    expect(cancelled.ok).toBe(true);
    setKstTime("09:40");

    const response = await GET(requestFor(reservation.id), contextFor(reservation.id));
    const body = (await response.json()) as { status?: unknown };

    expect(response.status).toBe(409);
    expect(body.status).toBe("not-usable");
  });

  it("인증 헤더가 없으면 401", async () => {
    const reservation = await createReservation();
    const response = await GET(requestFor(reservation.id, null), contextFor(reservation.id));
    expect(response.status).toBe(401);
  });

  it("서명 키가 없으면 다른 키로 대신하지 않고 500으로 알린다", async () => {
    const reservation = await createReservation();
    setKstTime("09:40");
    vi.stubEnv("CHECKIN_TOKEN_SECRET", "");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const response = await GET(requestFor(reservation.id), contextFor(reservation.id));
    const body = (await response.json()) as { message?: unknown; token?: unknown };

    expect(response.status).toBe(500);
    expect(body.token).toBeUndefined();
    expect(String(body.message)).not.toContain("CHECKIN_TOKEN_SECRET");
    errorSpy.mockRestore();
  });
});
