// E2E 전용 시설을 넣는다. 사용자·예약은 각 시나리오가 직접 만든다(e2e/support/fixtures.ts).
// 운영·개발 DB를 건드리지 않도록 DB 이름에 _e2e 가 있어야만 실행한다.
import { PrismaClient } from "@prisma/client";

const url = process.env.DATABASE_URL ?? "";
if (!/\/[^/?]*_e2e(\?|$)/.test(url)) {
  console.error("[e2e seed] DATABASE_URL 의 DB 이름에 _e2e 가 없어 중단합니다(운영·개발 DB 보호).");
  process.exit(1);
}

const prisma = new PrismaClient();

const base = {
  region: "서울 E2E구",
  address: "E2E로 1",
  officialUrl: "https://example.com",
  openHours: "06:00-23:00",
  basePrice: 10000,
  description: "E2E 테스트용 시설",
  latitude: 37.5665,
  longitude: 126.978,
  sportPrices: { 배드민턴: 12000, 농구: 15000 },
  facilities: ["주차장"],
  closedDays: [],
  isActive: true,
};

const gyms = [
  { id: "e2e-gym-reserve", name: "E2E 예약 체육관", availableTimes: ["10:00", "21:00"] },
  { id: "e2e-gym-checkin", name: "E2E 체크인 체육관", availableTimes: ["10:00"] },
];

try {
  for (const gym of gyms) {
    const fields = { ...base, name: gym.name, availableTimes: gym.availableTimes };
    await prisma.gym.upsert({
      where: { id: gym.id },
      create: {
        id: gym.id,
        ...fields,
        sports: { create: [{ sport: "배드민턴" }, { sport: "농구" }] },
      },
      update: fields,
    });
  }
  console.log(`[e2e seed] 시설 ${gyms.length}곳 준비 완료`);
} finally {
  await prisma.$disconnect();
}
