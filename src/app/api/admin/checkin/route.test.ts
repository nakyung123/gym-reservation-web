import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/admin/checkin/route";
import { verifyAdminTokenFromRequest } from "@/lib/server/admin-auth";
import { issueCheckinCredentials } from "@/lib/server/checkin-token";
import {
  cancelReservationInDb,
  createReservationInDb,
} from "@/lib/server/db-reservation-repository";
import { prisma } from "@/lib/server/prisma-client";
import { TEST_GYM, futureDate } from "@tests/setup-db";

vi.mock("@/lib/server/admin-auth", () => ({
  verifyAdminTokenFromRequest: vi.fn(),
}));

const SECRET = "test-checkin-secret-at-least-32-characters";
const USER = "admin-checkin-user";

function postRequest(body: unknown) {
  return new NextRequest("http://localhost:3000/api/admin/checkin", {
    method: "POST",
    headers: { "Content-Type": "application/json", authorization: "Bearer admin" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

async function createReservation(time = "10:00", userId = USER) {
  const created = await createReservationInDb({
    userId,
    draft: { gymId: TEST_GYM.id, sport: "배드민턴", date: futureDate(), time },
    gym: TEST_GYM,
  });
  if (!created.ok) throw new Error(`예약 생성 실패: ${created.status}`);
  return created.reservation;
}

function kst(hhmm: string) {
  return new Date(`${futureDate()}T${hhmm}:00+09:00`);
}

// 예약일(KST)의 특정 시각으로 시계를 옮긴다. DB 호출을 막지 않게 Date 만 바꾼다.
function setKstTime(hhmm: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(kst(hhmm));
}

async function statusOf(reservationId: string) {
  return (await prisma.reservation.findUniqueOrThrow({ where: { id: reservationId } })).status;
}

type CheckinBody = {
  status?: unknown;
  message?: unknown;
  reservation?: { id?: unknown; status?: unknown } | null;
  gymName?: unknown;
};

describe("POST /api/admin/checkin", () => {
  beforeEach(() => {
    vi.stubEnv("CHECKIN_TOKEN_SECRET", SECRET);
    vi.mocked(verifyAdminTokenFromRequest).mockResolvedValue({
      ok: true,
      uid: "admin-test-uid",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("체크인 시간 안의 QR 토큰이면 이용 완료로 바꾸고 감사 로그를 남긴다", async () => {
    const reservation = await createReservation();
    setKstTime("09:45");
    const { token } = issueCheckinCredentials(reservation.id);

    const response = await POST(postRequest({ token }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(200);
    expect(body.status).toBe("checked-in");
    expect(body.reservation?.id).toBe(reservation.id);
    expect(body.gymName).toBe(TEST_GYM.name);
    expect(await statusOf(reservation.id)).toBe("used");

    const logs = await prisma.auditLog.findMany({
      where: { targetType: "reservation", targetId: reservation.id },
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]?.action).toBe("reservation.checkin");
    expect(logs[0]?.adminUid).toBe("admin-test-uid");
  });

  it("같은 QR을 다시 스캔하면 이미 체크인됨으로 답하고 로그를 더 남기지 않는다(멱등)", async () => {
    const reservation = await createReservation();
    setKstTime("09:45");
    const { token } = issueCheckinCredentials(reservation.id);

    expect((await POST(postRequest({ token }))).status).toBe(200);
    const again = await POST(postRequest({ token }));
    const body = (await again.json()) as CheckinBody;

    expect(again.status).toBe(200);
    expect(body.status).toBe("already-checked-in");
    expect(
      await prisma.auditLog.count({ where: { targetType: "reservation", targetId: reservation.id } }),
    ).toBe(1);
  });

  it("60초가 지난 토큰(캡처한 화면)은 만료로 거절하고 상태를 바꾸지 않는다", async () => {
    const reservation = await createReservation();
    const { token } = issueCheckinCredentials(reservation.id, kst("09:40"));
    setKstTime("09:42");

    const response = await POST(postRequest({ token }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(400);
    expect(body.status).toBe("expired");
    expect(await statusOf(reservation.id)).toBe("reserved");
  });

  it("예약번호만 바꾼 위조 토큰은 거절한다", async () => {
    const reservation = await createReservation();
    const other = await createReservation("11:00");
    setKstTime("09:45");
    const { token } = issueCheckinCredentials(reservation.id);
    const forged = token.replace(reservation.id, other.id);

    const response = await POST(postRequest({ token: forged }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(400);
    expect(body.status).toBe("invalid");
    expect(await statusOf(other.id)).toBe("reserved");
  });

  it("서명이 맞아도 체크인 시간 전이면 409 too-early", async () => {
    const reservation = await createReservation();
    setKstTime("09:00");
    const { token } = issueCheckinCredentials(reservation.id);

    const response = await POST(postRequest({ token }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(409);
    expect(body.status).toBe("too-early");
    expect(await statusOf(reservation.id)).toBe("reserved");
  });

  it("취소된 예약은 409 not-usable", async () => {
    const reservation = await createReservation();
    expect((await cancelReservationInDb(USER, reservation.id)).ok).toBe(true);
    setKstTime("09:45");
    const { token } = issueCheckinCredentials(reservation.id);

    const response = await POST(postRequest({ token }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(409);
    expect(body.status).toBe("not-usable");
    expect(await statusOf(reservation.id)).toBe("cancelled");
  });

  it("미이용(no_show)으로 정리된 예약은 409 too-late로 거절하고 상태를 바꾸지 않는다", async () => {
    const reservation = await createReservation();
    await prisma.reservation.update({
      where: { id: reservation.id },
      data: { status: "no_show" },
    });
    setKstTime("10:30");
    const { token } = issueCheckinCredentials(reservation.id);

    const response = await POST(postRequest({ token }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(409);
    expect(body.status).toBe("too-late");
    expect(await statusOf(reservation.id)).toBe("no_show");
  });

  it("6자리 코드로도 체크인한다(공백 허용)", async () => {
    const reservation = await createReservation();
    setKstTime("10:15");
    const { code } = issueCheckinCredentials(reservation.id);

    const response = await POST(postRequest({ code: `${code.slice(0, 3)} ${code.slice(3)}` }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(200);
    expect(body.status).toBe("checked-in");
    expect(body.reservation?.id).toBe(reservation.id);
    expect(await statusOf(reservation.id)).toBe("used");
  });

  it("체크인 시간 밖 예약의 코드는 찾지 않는다", async () => {
    // 10:00 예약의 구간은 09:30~11:00. 14:00 예약은 13:30부터라 10:15에는 후보가 아니다.
    const later = await createReservation("14:00");
    setKstTime("10:15");
    const { code } = issueCheckinCredentials(later.id);

    const response = await POST(postRequest({ code }));
    const body = (await response.json()) as CheckinBody;

    expect(response.status).toBe(400);
    expect(body.status).toBe("invalid");
    expect(await statusOf(later.id)).toBe("reserved");
  });

  it("코드가 숫자 6자리가 아니면 400", async () => {
    const response = await POST(postRequest({ code: "12ab" }));
    expect(response.status).toBe(400);
  });

  it("token과 code를 둘 다 보내거나 둘 다 없으면 400", async () => {
    expect((await POST(postRequest({ token: "GCK1.x", code: "123456" }))).status).toBe(400);
    expect((await POST(postRequest({}))).status).toBe(400);
    expect((await POST(postRequest("not-json"))).status).toBe(400);
  });

  it("관리자 인증에 실패하면 처리하지 않는다", async () => {
    vi.mocked(verifyAdminTokenFromRequest).mockResolvedValueOnce({
      ok: false,
      status: 403,
      message: "관리자 권한이 필요합니다.",
    });
    const reservation = await createReservation();
    setKstTime("09:45");
    const { token } = issueCheckinCredentials(reservation.id);

    const response = await POST(postRequest({ token }));

    expect(response.status).toBe(403);
    expect(await statusOf(reservation.id)).toBe("reserved");
  });
});
