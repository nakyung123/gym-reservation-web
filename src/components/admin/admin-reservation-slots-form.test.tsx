// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AdminReservationSlotsForm } from "@/components/admin/admin-reservation-slots-form";
import type { Gym, ReservationSlotAvailability } from "@/types/domain";

// 관리자 슬롯 관리 화면의 사용자 흐름 회귀 테스트.
// API client만 대역으로 바꾸고 화면은 실제로 그린다(조회 → 행 저장 → 일괄 적용, 경쟁 상태).

const { fetchReservationSlots, updateReservationSlotPolicy, bulkUpdateReservationSlotPolicy } =
  vi.hoisted(() => ({
    fetchReservationSlots: vi.fn(),
    updateReservationSlotPolicy: vi.fn(),
    bulkUpdateReservationSlotPolicy: vi.fn(),
  }));

vi.mock("@/lib/reservation-slot-availability", () => ({ fetchReservationSlots }));
vi.mock("@/lib/admin/admin-reservation-slot-client", () => ({
  updateReservationSlotPolicy,
  bulkUpdateReservationSlotPolicy,
}));
// 조회 날짜 기본값(오늘)을 고정한다.
vi.mock("@/lib/admin/admin-date-format", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin/admin-date-format")>()),
  getTodayValue: () => "2026-12-20",
}));

const GYM = { id: "gym-a", name: "테스트 체육관", sports: ["배드민턴", "탁구"] } as unknown as Gym;
const DATE = "2026-12-20";

function slot(
  time: string,
  overrides: Partial<ReservationSlotAvailability> = {},
): ReservationSlotAvailability {
  return {
    gymId: GYM.id,
    sport: "배드민턴",
    date: DATE,
    time,
    capacity: 10,
    reservedCount: 2,
    remaining: 8,
    isClosed: false,
    status: "available",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function rowOf(time: string) {
  const row = screen.getByText(time).closest("tr");
  if (!row) throw new Error(`${time} 행이 없다`);
  return row;
}

async function renderAndQuery(slots = [slot("10:00"), slot("11:00")]) {
  fetchReservationSlots.mockResolvedValueOnce({ ok: true, slots });
  render(<AdminReservationSlotsForm gyms={[GYM]} />);
  fireEvent.click(screen.getByRole("button", { name: "조회" }));
  await screen.findByText("10:00");
}

beforeEach(() => {
  fetchReservationSlots.mockReset();
  updateReservationSlotPolicy.mockReset();
  bulkUpdateReservationSlotPolicy.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("AdminReservationSlotsForm", () => {
  it("첫 체육관·첫 종목·오늘 날짜로 조회해 시간대 표를 그린다", async () => {
    await renderAndQuery();

    expect(fetchReservationSlots).toHaveBeenCalledWith(
      expect.objectContaining({ gymId: "gym-a", sport: "배드민턴", date: DATE }),
    );
    expect(within(rowOf("10:00")).getByText("2팀 / 잔여 8팀")).toBeTruthy();
    expect(within(rowOf("10:00")).getByText("예약 가능")).toBeTruthy();
    expect(within(rowOf("10:00")).getByRole("button", { name: "변경 없음" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("조회 실패는 오류 문구로 보여준다", async () => {
    fetchReservationSlots.mockResolvedValueOnce({ ok: false, message: "슬롯 조회 실패(500)" });
    render(<AdminReservationSlotsForm gyms={[GYM]} />);
    fireEvent.click(screen.getByRole("button", { name: "조회" }));

    expect((await screen.findByRole("alert")).textContent).toContain("슬롯 조회 실패(500)");
  });

  it("행의 정원을 바꿔 저장하면 그 값으로 요청하고 저장 완료를 표시한다", async () => {
    await renderAndQuery();
    updateReservationSlotPolicy.mockResolvedValueOnce({
      ok: true,
      slot: slot("10:00", { capacity: 12, remaining: 10 }),
    });

    fireEvent.change(within(rowOf("10:00")).getByRole("spinbutton"), {
      target: { value: "12" },
    });
    fireEvent.click(within(rowOf("10:00")).getByRole("button", { name: "저장" }));

    expect(await within(rowOf("10:00")).findByText("저장 완료")).toBeTruthy();
    expect(updateReservationSlotPolicy).toHaveBeenCalledWith(
      {
        gymId: "gym-a",
        sport: "배드민턴",
        date: DATE,
        time: "10:00",
        capacity: 12,
        isClosed: false,
      },
      expect.any(AbortSignal),
    );
    expect(within(rowOf("10:00")).getByText("2팀 / 잔여 10팀")).toBeTruthy();
  });

  it("정원이 범위를 벗어나면 행에 오류를 보여주고 저장할 수 없다", async () => {
    await renderAndQuery();

    fireEvent.change(within(rowOf("10:00")).getByRole("spinbutton"), {
      target: { value: "0" },
    });

    expect(within(rowOf("10:00")).getByText("정원은 1~999팀이어야 합니다.")).toBeTruthy();
    expect(within(rowOf("10:00")).getByRole("button", { name: "저장" })).toHaveProperty(
      "disabled",
      true,
    );
  });

  it("행 저장 중에는 조회 조건을 바꿀 수 없다고 알리고 입력을 막는다", async () => {
    await renderAndQuery();
    const pending = deferred<unknown>();
    updateReservationSlotPolicy.mockReturnValueOnce(pending.promise);

    fireEvent.change(within(rowOf("10:00")).getByRole("spinbutton"), {
      target: { value: "12" },
    });
    fireEvent.click(within(rowOf("10:00")).getByRole("button", { name: "저장" }));

    expect(screen.getByText("저장이 끝난 뒤 조회 조건을 변경할 수 있습니다.")).toBeTruthy();
    expect(screen.getByLabelText("날짜")).toHaveProperty("disabled", true);
    expect(within(rowOf("10:00")).getByRole("button", { name: "저장 중" })).toBeTruthy();

    await act(async () => {
      pending.resolve({ ok: true, slot: slot("10:00", { capacity: 12 }) });
    });
    expect(screen.getByLabelText("날짜")).toHaveProperty("disabled", false);
  });

  it("선택한 시간들에 정원을 일괄 적용하고 결과 건수를 보여준다", async () => {
    await renderAndQuery();
    bulkUpdateReservationSlotPolicy.mockResolvedValueOnce({
      ok: true,
      updatedCount: 2,
      slots: [slot("10:00", { capacity: 5 }), slot("11:00", { capacity: 5 })],
    });

    fireEvent.click(screen.getByLabelText("10:00 일괄 선택"));
    fireEvent.click(screen.getByLabelText("11:00 일괄 선택"));
    fireEvent.click(screen.getByLabelText("정원 변경"));
    const bulkCapacity = screen
      .getByLabelText("정원 변경")
      .closest("div")
      ?.querySelector('input[type="number"]');
    if (!bulkCapacity) throw new Error("일괄 정원 입력이 없다");
    fireEvent.change(bulkCapacity, { target: { value: "5" } });

    expect(screen.getByText(/선택된 시간 2개 · 적용 날짜 1개 · 대상 2건/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "일괄 적용" }));

    expect(await screen.findByText("2건이 반영되었습니다.")).toBeTruthy();
    expect(bulkUpdateReservationSlotPolicy).toHaveBeenCalledWith(
      { gymId: "gym-a", sport: "배드민턴", dates: [DATE], times: ["10:00", "11:00"], capacity: 5 },
      expect.any(AbortSignal),
    );
    // 적용 뒤 선택이 풀린다.
    expect(screen.getByLabelText("10:00 일괄 선택")).toHaveProperty("checked", false);
  });

  it("+1주 빠른 추가로 같은 요일을 적용 날짜에 넣고, 마감 적용 요청에 함께 보낸다", async () => {
    await renderAndQuery();
    bulkUpdateReservationSlotPolicy.mockResolvedValueOnce({ ok: true, updatedCount: 2, slots: [] });

    fireEvent.click(screen.getByLabelText("10:00 일괄 선택"));
    fireEvent.click(screen.getByRole("button", { name: "+1주 같은 요일" }));

    expect(screen.getByText("2026-12-27 날짜가 추가되었습니다.")).toBeTruthy();
    expect(screen.getByLabelText("2026-12-27 적용 날짜 제거")).toBeTruthy();
    expect(screen.getByText(/적용 날짜 2개 · 대상 2건/)).toBeTruthy();

    // 같은 날짜를 또 넣으면 거절한다.
    fireEvent.click(screen.getByRole("button", { name: "+1주 같은 요일" }));
    expect(screen.getByRole("alert").textContent).not.toBe("");

    fireEvent.click(screen.getByRole("button", { name: "마감" }));
    fireEvent.click(await screen.findByRole("option", { name: "마감 적용" }));
    fireEvent.click(screen.getByRole("button", { name: "일괄 적용" }));

    await waitFor(() =>
      expect(bulkUpdateReservationSlotPolicy).toHaveBeenCalledWith(
        {
          gymId: "gym-a",
          sport: "배드민턴",
          dates: [DATE, "2026-12-27"],
          times: ["10:00"],
          isClosed: true,
        },
        expect.any(AbortSignal),
      ),
    );
  });

  it("일괄 적용 충돌이면 충돌 시간과 예약 수를 보여주고 적용하지 않았다고 알린다", async () => {
    await renderAndQuery();
    bulkUpdateReservationSlotPolicy.mockResolvedValueOnce({
      ok: false,
      kind: "conflict",
      status: 409,
      message: "예약이 있는 시간은 정원을 줄일 수 없습니다.",
      conflicts: [slot("10:00", { reservedCount: 3 })],
    });

    fireEvent.click(screen.getByLabelText("10:00 일괄 선택"));
    fireEvent.click(screen.getByLabelText("정원 변경"));
    fireEvent.click(screen.getByRole("button", { name: "일괄 적용" }));

    expect(await screen.findByText("2026-12-20 10:00 · 예약 3건")).toBeTruthy();
    expect(
      screen.getByText(/이번 일괄 변경은 적용되지 않았습니다/),
    ).toBeTruthy();
  });

  it("조회 응답이 오기 전에 날짜를 바꾸면 늦게 온 응답을 새 화면에 그리지 않는다", async () => {
    const pending = deferred<unknown>();
    fetchReservationSlots.mockReturnValueOnce(pending.promise);
    render(<AdminReservationSlotsForm gyms={[GYM]} />);

    fireEvent.click(screen.getByRole("button", { name: "조회" }));
    expect(screen.getByRole("button", { name: "조회 중" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("날짜"), { target: { value: "2026-12-21" } });

    await act(async () => {
      pending.resolve({ ok: true, slots: [slot("10:00")] });
    });

    expect(screen.queryByText("10:00")).toBeNull();
    expect(screen.getByText("아직 슬롯을 조회하지 않았습니다")).toBeTruthy();
  });
});
