import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { listUserReservations, findById } = vi.hoisted(() => ({
  listUserReservations: vi.fn(),
  findById: vi.fn(),
}));

vi.mock("@/lib/server/db-reservation-repository", () => ({
  listUserReservations,
}));
vi.mock("@/lib/gym-repository-provider", () => ({
  gymRepository: { findById },
}));

import {
  FAQ_TOOLS,
  MAX_TOOL_CALLS,
  runFaqTool,
  UPCOMING_COUNT_LABEL,
} from "@/lib/server/faq-tools";

function reservation(overrides: Record<string, unknown> = {}) {
  return {
    id: "faq-tool-reservation",
    userId: "owner-uid",
    gymId: "gym-1",
    sport: "배드민턴",
    date: "2026-09-10",
    time: "10:00",
    price: 12000,
    status: "reserved",
    paymentMethod: null,
    phone: null,
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

afterEach(() => vi.clearAllMocks());

describe("FAQ 도구 정의", () => {
  // 보안 불변식: 도구가 대상 사용자를 입력으로 받으면 프롬프트 인젝션으로
  // 타인의 예약을 조회할 수 있다. 어떤 도구도 userId류 파라미터를 노출하면 안 된다.
  it("어떤 도구도 사용자 식별자를 파라미터로 받지 않는다", () => {
    for (const tool of FAQ_TOOLS) {
      const properties = Object.keys(
        (tool.input_schema.properties ?? {}) as Record<string, unknown>,
      );
      for (const key of properties) {
        expect(key.toLowerCase()).not.toContain("userid");
        expect(key.toLowerCase()).not.toContain("uid");
      }
    }
  });

  it("조회 전용이다 — 쓰기(취소·생성) 도구가 없다", () => {
    const names = FAQ_TOOLS.map((tool) => tool.name);
    for (const name of names) {
      expect(name).not.toMatch(/cancel|create|delete|update|취소/i);
    }
    expect(names).toContain("get_my_reservations");
  });

  it("도구 호출 상한이 유한하다", () => {
    expect(MAX_TOOL_CALLS).toBeGreaterThan(0);
    expect(MAX_TOOL_CALLS).toBeLessThanOrEqual(5);
  });
});

describe("runFaqTool: get_my_reservations", () => {
  it("컨텍스트의 uid로만 조회한다 (모델 입력으로 대상을 바꿀 수 없다)", async () => {
    listUserReservations.mockResolvedValue([reservation()]);
    findById.mockResolvedValue({ id: "gym-1", name: "테스트체육관" });

    // 모델이 남의 uid를 넣으려 시도하는 상황.
    await runFaqTool(
      {
        id: "tu_1",
        name: "get_my_reservations",
        input: { userId: "someone-else", uid: "someone-else" },
      },
      { userId: "owner-uid" },
    );

    expect(listUserReservations).toHaveBeenCalledTimes(1);
    expect(listUserReservations).toHaveBeenCalledWith("owner-uid", {
      status: undefined,
    });
  });

  it("모델이 준 status가 허용값이 아니면 무시한다", async () => {
    listUserReservations.mockResolvedValue([]);

    await runFaqTool(
      { id: "tu_2", name: "get_my_reservations", input: { status: "'; DROP--" } },
      { userId: "owner-uid" },
    );

    expect(listUserReservations).toHaveBeenCalledWith("owner-uid", {
      status: undefined,
    });
  });

  it("허용된 status는 그대로 전달한다", async () => {
    listUserReservations.mockResolvedValue([]);

    await runFaqTool(
      { id: "tu_3", name: "get_my_reservations", input: { status: "reserved" } },
      { userId: "owner-uid" },
    );

    expect(listUserReservations).toHaveBeenCalledWith("owner-uid", {
      status: "reserved",
    });
  });

  it("비로그인이면 조회하지 않고 is_error로 알린다", async () => {
    const result = await runFaqTool(
      { id: "tu_4", name: "get_my_reservations", input: {} },
      { userId: null },
    );

    expect(listUserReservations).not.toHaveBeenCalled();
    expect(result.is_error).toBe(true);
    // 조용히 빈 결과를 주면 봇이 "예약이 없다"고 잘못 답한다.
    expect(String(result.content)).toContain("로그인");
  });

  it("예약이 없으면 없다고 알린다", async () => {
    listUserReservations.mockResolvedValue([]);

    const result = await runFaqTool(
      { id: "tu_5", name: "get_my_reservations", input: {} },
      { userId: "owner-uid" },
    );

    expect(result.is_error).toBeUndefined();
    expect(String(result.content)).toContain("없습니다");
  });

  it("결과 건수를 상한으로 자르고 생략 사실을 알린다", async () => {
    listUserReservations.mockResolvedValue(
      Array.from({ length: 12 }, (_, i) =>
        reservation({ id: `r-${i}`, date: `2026-09-${10 + i}` }),
      ),
    );
    findById.mockResolvedValue({ id: "gym-1", name: "테스트체육관" });

    const result = await runFaqTool(
      { id: "tu_6", name: "get_my_reservations", input: {} },
      { userId: "owner-uid" },
    );

    const text = String(result.content);
    expect(text).toContain("전체 예약 12건 중 5건");
    expect(text).toContain("생략");
    expect(text).toContain("마이페이지");
  });

  it("조회가 실패해도 throw하지 않고 is_error로 돌려준다", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    listUserReservations.mockRejectedValue(new Error("db down"));

    const result = await runFaqTool(
      { id: "tu_7", name: "get_my_reservations", input: {} },
      { userId: "owner-uid" },
    );

    // 대화 전체를 끊지 않고 모델이 실패를 안내하게 한다.
    expect(result.is_error).toBe(true);
    expect(String(result.content)).toContain("조회하지 못했습니다");
  });

  describe("시각·상태·순서 (모델이 그대로 읽는 문장)", () => {
    // 2026-12-11 00:30 KST
    const NOW = new Date("2026-12-10T15:30:00.000Z");

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(NOW);
      findById.mockResolvedValue({ id: "gym-1", name: "테스트체육관" });
    });
    afterEach(() => vi.useRealTimers());

    async function runFor(list: unknown[], input: Record<string, unknown> = {}) {
      listUserReservations.mockResolvedValue(list);
      const result = await runFaqTool(
        { id: "tu_t", name: "get_my_reservations", input },
        { userId: "owner-uid" },
      );
      return String(result.content);
    }

    it("취소 마감을 한국 시간으로 쓴다 (UTC 로 쓰면 07:00 예약의 마감이 전날 20:00 으로 읽힌다)", async () => {
      const text = await runFor([reservation({ date: "2026-12-24", time: "07:00" })]);
      expect(text).toContain("취소 가능: 2026-12-24(목) 05:00까지");
      expect(text).not.toContain("2026-12-23");
      expect(text).not.toMatch(/\d{2}:\d{2}:\d{2}/); // ISO 형식이 남지 않는다
    });

    it("예약 날짜에 한국 날짜 기준 요일을 붙인다(모델이 요일을 스스로 계산하다 틀렸다)", async () => {
      const text = await runFor([
        reservation({ id: "sun", date: "2026-12-20", time: "10:00" }),
        reservation({ id: "mon", date: "2026-12-21", time: "00:30" }),
        reservation({ id: "leap", date: "2028-02-29", time: "23:30" }),
      ]);
      expect(text).toContain("2026-12-20(일) 10:00");
      expect(text).toContain("2026-12-21(월) 00:30");
      expect(text).toContain("2028-02-29(화) 23:30");
      // 00:30 예약의 마감은 전날 22:30 이고, 요일도 전날(일요일)이어야 한다.
      expect(text).toContain("취소 가능: 2026-12-20(일) 22:30까지");
    });

    it("조회 시각(오늘)을 한국 시간으로 알려 준다", async () => {
      const text = await runFor([]);
      expect(text).toContain("조회 시각: 2026-12-11(금) 00:30 (모든 시각은 한국 시간)");
      expect(text).toContain("조회된 예약이 없습니다");
    });

    it("예약 상태를 화면과 같은 국문으로 쓴다", async () => {
      const text = await runFor([
        reservation({ id: "a", status: "no_show", date: "2026-12-01" }),
        reservation({ id: "b", status: "used", date: "2026-11-30" }),
        reservation({ id: "c", status: "cancelled", date: "2026-11-29" }),
        reservation({ id: "d", status: "reserved", date: "2026-12-20" }),
      ]);
      expect(text).toContain("상태: 미이용");
      expect(text).toContain("상태: 이용 완료");
      expect(text).toContain("상태: 예약 취소");
      expect(text).toContain("상태: 예약 완료");
      expect(text).not.toMatch(/no_show|reserved|cancelled|used/);
    });

    it("다가오는 예약을 시작이 가까운 순으로 먼저 넣어, 최근에 만든 지난 예약에 밀려 잘리지 않는다", async () => {
      // 받은 순서 = 최근 생성순. 다가오는 예약 2건은 가장 오래전에 만들었다.
      const pastRecent = Array.from({ length: 6 }, (_, i) =>
        reservation({ id: `past-${i}`, status: "used", date: `2026-11-${String(10 + i)}` }),
      );
      const text = await runFor([
        ...pastRecent,
        reservation({ id: "far", date: "2026-12-30", time: "09:00" }),
        reservation({ id: "near", date: "2026-12-12", time: "18:00" }),
      ]);
      const lines = text.split("\n");
      const first = lines.findIndex((line) => line.startsWith("2026-12-12(토) 18:00"));
      const second = lines.findIndex((line) => line.startsWith("2026-12-30(수) 09:00"));
      expect(first).toBeGreaterThan(-1);
      expect(second).toBeGreaterThan(first);
      // 다가오는 예약 수를 전체 건수와 따로 준다. 전체(8건)만 주면 모델이 다가오는 수로 읽었다.
      expect(text).toContain("다가오는 예약(예약 완료이고 아직 시작 전): 2건");
      expect(text).toContain("전체 예약 8건 중 5건");
      expect(text).not.toContain("총 8건");
    });

    it("시작 시각이 지난 예약 완료 예약은 다가오는 예약으로 치지 않는다", async () => {
      const text = await runFor([
        reservation({ id: "new", status: "used", date: "2026-12-05" }),
        reservation({ id: "past-reserved", date: "2026-12-10", time: "23:00" }),
      ]);
      const lines = text.split("\n");
      // 받은 순서(최근 생성순)를 그대로 지킨다.
      expect(lines.findIndex((l) => l.startsWith("2026-12-05"))).toBeLessThan(
        lines.findIndex((l) => l.startsWith("2026-12-10(목) 23:00")),
      );
      // 이미 시작한 예약 완료 예약은 다가오는 예약 수에도 넣지 않는다.
      expect(text).toContain("다가오는 예약(예약 완료이고 아직 시작 전): 0건");
    });

    it("지금 막 시작하는 예약(시작 시각 = 조회 시각)은 다가오는 예약으로 치지 않는다", async () => {
      // NOW = 2026-12-11 00:30 KST
      const text = await runFor([reservation({ id: "now", date: "2026-12-11", time: "00:30" })]);
      expect(text).toContain(`${UPCOMING_COUNT_LABEL}: 0건`);
    });

    it("날짜·시각을 읽지 못한 예약은 요일을 붙이지 않고 다가오는 예약으로 치지 않는다", async () => {
      const text = await runFor([
        // 조회 시각(2026-12-11) 뒤의 없는 날짜. 다음 달(2027-03-02)로 넘겨 읽으면 다가오는 예약으로 세어진다.
        reservation({ id: "no-day", date: "2027-02-30", time: "10:00" }),
        reservation({ id: "bad-format", date: "2026/12/20", time: "10:00" }),
        reservation({ id: "bad-time", date: "2026-12-20", time: "aa:bb" }),
      ]);
      // 달력에 없는 날짜에 다음 달(3월 2일)의 요일을 붙이지 않는다.
      expect(text).toContain("2027-02-30 10:00");
      expect(text).not.toContain("2027-02-30(");
      expect(text).toContain("2026/12/20 10:00");
      expect(text).toContain(`${UPCOMING_COUNT_LABEL}: 0건`);
    });

    it("다가오는 예약이 표시 상한(5건)보다 많아도 다가오는 수는 전부 센다", async () => {
      const upcoming = Array.from({ length: 8 }, (_, i) =>
        reservation({ id: `up-${i}`, date: `2026-12-${String(20 + i)}` }),
      );
      const text = await runFor(upcoming);
      expect(text).toContain(`${UPCOMING_COUNT_LABEL}: 8건`);
      expect(text).toContain("전체 예약 8건 중 5건");
      expect(text).toContain("나머지 3건은 생략됨");
    });

    it("상태 조건(취소 등)으로 조회하면 다가오는 예약 수를 0건이라고 하지 않는다", async () => {
      // 모델이 status: cancelled 로 조회하면 다가오는 예약은 결과에 들어오지 않는다.
      // 그때 "다가오는 예약 0건" 을 주면 실제로 있는 다가오는 예약을 없다고 답한다.
      const text = await runFor(
        [reservation({ id: "c1", status: "cancelled", date: "2026-12-01" })],
        { status: "cancelled" },
      );
      expect(text).not.toContain(`${UPCOMING_COUNT_LABEL}: 0건`);
      expect(text).toContain("다가오는 예약 수는 이 조회로 알 수 없습니다");
      expect(text).toContain("상태가 '예약 취소'인 예약 1건 중 1건");
      expect(text).not.toContain("전체 예약");
    });

    it("예약 완료 상태로 조회하면 다가오는 예약 수를 그대로 준다", async () => {
      const text = await runFor(
        [
          reservation({ id: "u1", date: "2026-12-20" }),
          reservation({ id: "p1", date: "2026-12-01" }),
        ],
        { status: "reserved" },
      );
      expect(text).toContain(`${UPCOMING_COUNT_LABEL}: 1건`);
      expect(text).toContain("상태가 '예약 완료'인 예약 2건 중 2건");
    });
  });

  it("알 수 없는 도구 이름은 is_error로 거절한다", async () => {
    const result = await runFaqTool(
      { id: "tu_8", name: "cancel_my_reservation", input: {} },
      { userId: "owner-uid" },
    );

    expect(listUserReservations).not.toHaveBeenCalled();
    expect(result.is_error).toBe(true);
  });
});
