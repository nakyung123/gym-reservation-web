// 부하 테스트 대상 슬롯 준비 / 정합성 검증 / 정리.
//
//   node load-test/setup/slot.mjs prepare [정원] > load-test/target.json   → 정원을 빼면 10
//   node load-test/setup/slot.mjs verify    → 실제 DB 상태로 불변식 검사(핵심 검증)
//   node load-test/setup/slot.mjs clean     → 테스트가 만든 예약 삭제 + 슬롯 카운터 복구
//
// 대상 슬롯은 활성 체육관 중 첫 번째의 첫 종목·첫 시간대, 14일 뒤 날짜로 고른다.
// 휴관일에 걸리면 예약이 전부 거부되므로 결과가 0건으로 나온다(그때는 날짜를 조정할 것).

import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
const prisma = new PrismaClient();

// 부하 테스트가 만든 예약은 이 prefix의 userId를 가진다 → clean이 정확히 이것만 지운다.
const UID_PREFIX = "k6load-";

// prepare 의 정원 인자를 뺐을 때의 정원(2026-11-23 측정과 같음). 정원 3·10 전후 비교(2026-12-08)에서는 3 을 넘긴다.
const DEFAULT_CAPACITY = 10;

function parseCapacity(arg) {
  if (arg === undefined) return DEFAULT_CAPACITY;
  const n = Number(arg);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`정원은 1 이상의 정수여야 합니다: ${arg}`);
  }
  return n;
}

async function pickTarget(capacity = DEFAULT_CAPACITY) {
  const gym = await prisma.gym.findFirst({
    where: { isActive: true },
    include: { sports: true },
  });
  if (!gym) throw new Error("활성 체육관이 없습니다. db:seed를 먼저 실행하세요.");
  const sport = gym.sports[0]?.sport;
  if (!sport) throw new Error(`${gym.id}에 종목이 없습니다.`);

  const times = Array.isArray(gym.availableTimes) ? gym.availableTimes : [];
  const time = times[0];
  if (!time) throw new Error(`${gym.id}에 예약 가능 시간이 없습니다.`);

  // 휴관일/과거시간 룰을 피하려고 넉넉히 미래로 잡되, 폼 상한(약 2개월) 안쪽으로 둔다.
  const d = new Date();
  d.setDate(d.getDate() + 14);
  const date = d.toISOString().slice(0, 10);

  return { gymId: gym.id, sport, date, time, capacity };
}

async function prepare() {
  const t = await pickTarget(parseCapacity(process.argv[3]));
  await prisma.reservationSlot.upsert({
    where: {
      gymId_sport_date_time: {
        gymId: t.gymId,
        sport: t.sport,
        date: t.date,
        time: t.time,
      },
    },
    create: { ...t, reservedCount: 0, isClosed: false },
    update: { capacity: t.capacity, reservedCount: 0, isClosed: false },
  });
  // 이전 회차 잔여물 제거
  await prisma.reservation.deleteMany({
    where: { userId: { startsWith: UID_PREFIX } },
  });
  console.log(JSON.stringify(t));
}

async function verify() {
  const t = await pickTarget();
  const [slot, reservations, locks] = await Promise.all([
    prisma.reservationSlot.findUnique({
      where: {
        gymId_sport_date_time: {
          gymId: t.gymId,
          sport: t.sport,
          date: t.date,
          time: t.time,
        },
      },
    }),
    prisma.reservation.findMany({
      where: {
        gymId: t.gymId,
        sport: t.sport,
        date: t.date,
        time: t.time,
        status: "reserved",
      },
      select: { id: true, userId: true, activeKey: true },
    }),
    prisma.reservationLock.count(),
  ]);

  const uniqueUsers = new Set(reservations.map((r) => r.userId)).size;
  const uniqueKeys = new Set(reservations.map((r) => r.activeKey)).size;

  console.log(
    JSON.stringify(
      {
        capacity: slot?.capacity ?? null,
        reservedCount: slot?.reservedCount ?? null,
        actualReservations: reservations.length,
        uniqueUsers,
        uniqueActiveKeys: uniqueKeys,
        totalLocks: locks,
      },
      null,
      2,
    ),
  );
}

async function clean() {
  const t = await pickTarget();
  const del = await prisma.reservation.deleteMany({
    where: { userId: { startsWith: UID_PREFIX } },
  });
  await prisma.reservationSlot.updateMany({
    where: { gymId: t.gymId, sport: t.sport, date: t.date, time: t.time },
    data: { reservedCount: 0 },
  });
  console.log(`테스트 예약 ${del.count}건 삭제, 슬롯 카운터 0으로 복구`);
}

// ── 여러 슬롯(분산) 시나리오 ──────────────────────────────────────────
//
//   node load-test/setup/slot.mjs prepare-many > load-test/target.json   → 대상 슬롯 배열 출력
//   node load-test/setup/slot.mjs verify-many                            → 슬롯별·전체 불변식 검사
//   node load-test/setup/slot.mjs clean-many                             → 예약 삭제 + 대상 슬롯 행 삭제
//
// 대상 = 활성 체육관마다 첫 종목 × 모든 예약 시간 × MANY_DATES.
// MANY_DATES 는 2026-12 의 화·수·목이며 공휴일이 없다. 체육관 휴관일 규칙(월·일요일·주말·공휴일 계열)에
// 걸리지 않는 날만 골랐다. 날짜가 지나면 past-time 으로 거절되니 그때 바꾼다.
// DB 에 이미 있는 슬롯은 대상에서 뺀다. 그래야 clean-many 가 이 테스트가 만든 행만 정확히 지울 수 있다.
const MANY_DATES = [
  "2026-12-01", "2026-12-02", "2026-12-03",
  "2026-12-08", "2026-12-09", "2026-12-10",
  "2026-12-15", "2026-12-16", "2026-12-17",
];
const MANY_CAPACITY = 10;

async function manyCandidates() {
  const gyms = await prisma.gym.findMany({
    where: { isActive: true },
    include: { sports: true },
    orderBy: { id: "asc" },
  });
  const out = [];
  for (const gym of gyms) {
    const sport = gym.sports[0]?.sport;
    const times = Array.isArray(gym.availableTimes) ? gym.availableTimes : [];
    if (!sport) continue;
    for (const date of MANY_DATES) {
      for (const time of times) {
        out.push({ gymId: gym.id, sport, date, time });
      }
    }
  }
  return out;
}

function slotKeyString(s) {
  return `${s.gymId}|${s.sport}|${s.date}|${s.time}`;
}

async function existingSlotKeys() {
  const rows = await prisma.reservationSlot.findMany({
    where: { date: { in: MANY_DATES } },
    select: { gymId: true, sport: true, date: true, time: true },
  });
  return new Set(rows.map(slotKeyString));
}

async function prepareMany() {
  // 이전 회차 잔여물 제거(예약 → 이전 회차가 만든 슬롯 순).
  await prisma.reservation.deleteMany({
    where: { userId: { startsWith: UID_PREFIX } },
  });
  const existing = await existingSlotKeys();
  const targets = (await manyCandidates())
    .filter((s) => !existing.has(slotKeyString(s)))
    .map((s) => ({ ...s, capacity: MANY_CAPACITY }));
  await prisma.reservationSlot.createMany({
    data: targets.map((t) => ({ ...t, reservedCount: 0, isClosed: false })),
  });
  console.error(`대상 슬롯 ${targets.length}개 생성(이미 있던 슬롯 ${existing.size}개는 제외)`);
  console.log(JSON.stringify(targets));
}

function readTargets() {
  const raw = JSON.parse(
    readFileSync(new URL("../target.json", import.meta.url), "utf8"),
  );
  if (!Array.isArray(raw)) {
    throw new Error("target.json 이 배열이 아닙니다. prepare-many 출력이어야 합니다.");
  }
  return raw;
}

async function verifyMany() {
  const targets = readTargets();
  const keys = new Set(targets.map(slotKeyString));
  const [slots, reservations] = await Promise.all([
    prisma.reservationSlot.findMany({ where: { date: { in: MANY_DATES } } }),
    prisma.reservation.findMany({
      where: { userId: { startsWith: UID_PREFIX }, status: "reserved" },
      select: { userId: true, gymId: true, sport: true, date: true, time: true, activeKey: true },
    }),
  ]);
  const targetSlots = slots.filter((s) => keys.has(slotKeyString(s)));

  const countBySlot = new Map();
  for (const r of reservations) {
    const k = slotKeyString(r);
    countBySlot.set(k, (countBySlot.get(k) ?? 0) + 1);
  }

  let overCapacity = 0;
  let counterMismatch = 0;
  let fullSlots = 0;
  let reservedSum = 0;
  for (const s of targetSlots) {
    const actual = countBySlot.get(slotKeyString(s)) ?? 0;
    if (s.reservedCount > s.capacity) overCapacity += 1;
    if (s.reservedCount !== actual) counterMismatch += 1;
    if (s.reservedCount >= s.capacity) fullSlots += 1;
    reservedSum += s.reservedCount;
  }
  const outsideTargets = reservations.filter((r) => !keys.has(slotKeyString(r))).length;
  const uniqueActiveKeys = new Set(reservations.map((r) => r.activeKey)).size;
  const uniqueUserSlot = new Set(
    reservations.map((r) => `${r.userId}|${slotKeyString(r)}`),
  ).size;

  console.log(
    JSON.stringify(
      {
        targetSlots: targetSlots.length,
        fullSlots,
        reservedCountSum: reservedSum,
        actualReservations: reservations.length,
        overCapacitySlots: overCapacity,
        counterMismatchSlots: counterMismatch,
        reservationsOutsideTargets: outsideTargets,
        duplicateActiveKeys: reservations.length - uniqueActiveKeys,
        duplicateUserSlot: reservations.length - uniqueUserSlot,
      },
      null,
      2,
    ),
  );
}

async function cleanMany() {
  const targets = readTargets();
  const del = await prisma.reservation.deleteMany({
    where: { userId: { startsWith: UID_PREFIX } },
  });
  let slotDeleted = 0;
  for (const t of targets) {
    const r = await prisma.reservationSlot.deleteMany({
      where: { gymId: t.gymId, sport: t.sport, date: t.date, time: t.time },
    });
    slotDeleted += r.count;
  }
  console.log(`테스트 예약 ${del.count}건 삭제, 대상 슬롯 ${slotDeleted}개 삭제`);
}

const mode = process.argv[2];
try {
  if (mode === "prepare") await prepare();
  else if (mode === "verify") await verify();
  else if (mode === "clean") await clean();
  else if (mode === "prepare-many") await prepareMany();
  else if (mode === "verify-many") await verifyMany();
  else if (mode === "clean-many") await cleanMany();
  else {
    console.error(
      "사용법: node slot.mjs <prepare|verify|clean|prepare-many|verify-many|clean-many>",
    );
    process.exitCode = 1;
  }
} finally {
  await prisma.$disconnect();
}
