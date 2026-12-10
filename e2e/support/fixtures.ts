import { randomBytes, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { expect, type Page } from "@playwright/test";
import { getApps, initializeApp, type App } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getReservationActiveKey } from "@/lib/reservation-repository";

// E2E 시나리오가 직접 만드는 사용자·예약. 실제 Firebase가 아니라 Auth 에뮬레이터에 만든다.

export const prisma = new PrismaClient();

function adminApp(): App {
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) {
    throw new Error("E2E는 FIREBASE_AUTH_EMULATOR_HOST(Auth 에뮬레이터)가 필요합니다.");
  }
  const projectId = process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID;
  if (!projectId?.startsWith("demo-")) {
    // demo- 프로젝트는 에뮬레이터 전용이라 실수로 실제 프로젝트에 계정을 만들 수 없다.
    throw new Error("E2E의 NEXT_PUBLIC_FIREBASE_PROJECT_ID는 demo- 로 시작해야 합니다.");
  }
  return getApps().find((app) => app.name === "e2e") ?? initializeApp({ projectId }, "e2e");
}

export type E2EUser = { uid: string; email: string; password: string; name: string };

export async function createUser({ admin = false } = {}): Promise<E2EUser> {
  const suffix = randomBytes(4).toString("hex");
  const user: E2EUser = {
    uid: `e2e-${suffix}`,
    email: `e2e-${suffix}@example.com`,
    password: `E2e-${randomBytes(6).toString("hex")}!`,
    name: admin ? "E2E관리자" : "E2E사용자",
  };
  const auth = getAuth(adminApp());
  await auth.createUser({
    uid: user.uid,
    email: user.email,
    password: user.password,
    emailVerified: true,
  });
  if (admin) await auth.setCustomUserClaims(user.uid, { admin: true });

  // 로그인 화면은 가입을 마친 계정(아이디가 있는 프로필)만 들여보낸다.
  await prisma.userProfile.create({
    data: {
      userId: user.uid,
      loginId: `e2e${suffix}`,
      nickname: `e2e${suffix}`,
      provider: "password",
      name: user.name,
      phone: "010-1234-5678",
      preferredSports: [],
    },
  });
  return user;
}

// KST 기준 날짜·시각. 서버 판정(체크인 시간, 지난 시간)이 KST 벽시계라 맞춘다.
export function kstParts(date = new Date()) {
  const kst = new Date(date.getTime() + 9 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    year: kst.getUTCFullYear(),
    month: kst.getUTCMonth() + 1,
    day: kst.getUTCDate(),
    date: `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())}`,
    hour: kst.getUTCHours(),
    minute: kst.getUTCMinutes(),
    hhmm: (minute: number) => `${pad(kst.getUTCHours())}:${pad(minute)}`,
  };
}

// 지금 체크인할 수 있는 예약을 DB에 바로 만든다.
// 시작 시각을 "지금(5분 단위 내림)"으로 두면 체크인 가능 구간(시작 30분 전 ~ 시작 60분 후) 안에 있다.
// 예약 화면으로 만들면 지난 시각이라 거절되므로, 체크인 시나리오는 이렇게 준비한다.
export async function seedCheckinReservation(userId: string, gymId: string) {
  const now = kstParts();
  const time = now.hhmm(now.minute - (now.minute % 5));
  const data = {
    id: randomUUID(),
    userId,
    gymId,
    sport: "배드민턴",
    date: now.date,
    time,
    price: 12000,
    status: "reserved",
    paymentMethod: "card",
    phone: "010-1234-5678",
  };
  const activeKey = getReservationActiveKey(data);
  await prisma.reservation.create({
    data: { ...data, activeKey, lock: { create: { activeKey, status: "reserved" } } },
  });
  return data;
}

export async function reservationStatus(id: string) {
  return (await prisma.reservation.findUniqueOrThrow({ where: { id } })).status;
}

// 이메일 + 비밀번호로 로그인한다(아이디 대신 이메일을 넣으면 클라이언트가 Firebase로 바로 로그인한다).
export async function login(page: Page, user: E2EUser, from = "/") {
  await page.goto(`/login?from=${encodeURIComponent(from)}`);
  await page.getByPlaceholder("아이디").fill(user.email);
  await page.getByPlaceholder("비밀번호").fill(user.password);
  await page.getByRole("button", { name: "로그인", exact: true }).click();
  await expect(page).not.toHaveURL(/\/login/, { timeout: 20_000 });
}
