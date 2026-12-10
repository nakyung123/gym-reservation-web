"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  bulkUpdateReservationSlotPolicy,
  updateReservationSlotPolicy,
  type AdminBulkUpdateSlotInput,
} from "@/lib/admin/admin-reservation-slot-client";
import { getTodayValue } from "@/lib/admin/admin-date-format";
import {
  addAdminBulkSlotDate,
  addDaysToDateValue,
  getAdminBulkSlotTargetCount,
  isAdminBulkSlotDateValue,
  isAdminBulkSlotTargetOverLimit,
  isValidAdminSlotCapacity,
  normalizeAdminBulkSlotDates,
} from "@/lib/admin/admin-reservation-slot-policy";
import { isAbortError } from "@/lib/async-error";
import { fetchReservationSlots } from "@/lib/reservation-slot-availability";
import type { Gym, ReservationSlotAvailability, Sport } from "@/types/domain";

// 관리자 슬롯 관리 화면(admin-reservation-slots-form)의 상태와 동작.
//
// 화면 조각(조회 조건·일괄 적용·시간대 표)은 이 훅이 돌려주는 값만 그린다.
// 비동기 요청 경쟁을 여기서 한 번에 다룬다:
// - 조회 조건(체육관·종목·날짜)이 바뀌면 진행 중인 조회·저장 요청을 모두 중단하고 화면을 비운다.
// - 응답이 도착했을 때 조건이 이미 바뀌었으면(queryKeyRef 비교) 그 응답은 버린다.
// - 행 저장과 일괄 적용은 동시에 돌지 않는다. 저장 중에는 조건 변경·선택 변경도 막는다.

export const ADMIN_SLOT_BULK_DEFAULT_CAPACITY = 10;
export const ADMIN_SLOT_BULK_WEEK_PRESETS = [1, 2, 3, 4] as const;

export type BulkClosedMode = "none" | "close" | "open";

export type BulkSaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "success"; updatedCount: number }
  | { status: "error"; message: string }
  | {
      status: "conflict";
      message: string;
      conflicts: ReservationSlotAvailability[];
    };

export type SlotsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; slots: ReservationSlotAvailability[] }
  | { status: "error"; message: string };

export type RowDraft = { capacity: number; isClosed: boolean };

export type RowSaveState =
  | { status: "saving" }
  | { status: "success" }
  | { status: "error"; message: string };

export type BulkDateNotice = { tone: "error" | "info"; message: string };

// 이전 일괄 적용 결과(성공·실패·충돌) 문구를 지운다. 저장 중 상태는 건드리지 않는다.
function clearBulkResult(prev: BulkSaveState): BulkSaveState {
  return prev.status === "idle" || prev.status === "saving"
    ? prev
    : { status: "idle" };
}

export function useAdminSlotEditor(gyms: Gym[]) {
  const initialGym = gyms[0] ?? null;
  const [selectedGymId, setSelectedGymId] = useState<string>(
    initialGym?.id ?? "",
  );
  const [selectedSport, setSelectedSport] = useState<Sport | "">(
    initialGym?.sports[0] ?? "",
  );
  const [selectedDate, setSelectedDate] = useState<string>(getTodayValue);
  const [slotsState, setSlotsState] = useState<SlotsState>({ status: "idle" });
  const [rowDrafts, setRowDrafts] = useState<Map<string, RowDraft>>(new Map());
  const [rowSaveStates, setRowSaveStates] = useState<
    Map<string, RowSaveState>
  >(new Map());
  const [selectedTimes, setSelectedTimes] = useState<Set<string>>(new Set());
  const [bulkAdditionalDates, setBulkAdditionalDates] = useState<string[]>([]);
  const [bulkDateInput, setBulkDateInputState] = useState("");
  const [bulkDateNotice, setBulkDateNotice] =
    useState<BulkDateNotice | null>(null);
  const [bulkCapacityEnabled, setBulkCapacityEnabled] = useState(false);
  const [bulkCapacity, setBulkCapacity] = useState<number>(
    ADMIN_SLOT_BULK_DEFAULT_CAPACITY,
  );
  const [bulkClosedMode, setBulkClosedMode] = useState<BulkClosedMode>("none");
  const [bulkSaveState, setBulkSaveState] = useState<BulkSaveState>({
    status: "idle",
  });

  const selectedGym = useMemo(
    () => gyms.find((gym) => gym.id === selectedGymId) ?? null,
    [gyms, selectedGymId],
  );
  const hasRowSaving = useMemo(
    () =>
      [...rowSaveStates.values()].some((state) => state.status === "saving"),
    [rowSaveStates],
  );
  const isSavingSlotChange =
    hasRowSaving || bulkSaveState.status === "saving";

  // 비동기 응답이 도착했을 때 사용자가 이미 조회 조건을 바꿨는지 판정하기 위한 키.
  // 커밋 이후 useEffect에서 최신값으로 갱신해, 응답 처리 시점에 ref로 비교한다.
  const queryKeyRef = useRef<string>("");
  const queryAbortRef = useRef<AbortController | null>(null);
  const rowSaveAbortRefs = useRef<Map<string, AbortController>>(new Map());
  const bulkAbortRef = useRef<AbortController | null>(null);
  useEffect(() => {
    queryKeyRef.current = `${selectedGymId}|${selectedSport}|${selectedDate}`;
  }, [selectedGymId, selectedSport, selectedDate]);

  const abortRowSaveRequests = useCallback(() => {
    for (const controller of rowSaveAbortRefs.current.values()) {
      controller.abort();
    }
    rowSaveAbortRefs.current.clear();
  }, []);

  const abortSlotRequests = useCallback(() => {
    queryAbortRef.current?.abort();
    queryAbortRef.current = null;
    abortRowSaveRequests();
    bulkAbortRef.current?.abort();
    bulkAbortRef.current = null;
  }, [abortRowSaveRequests]);

  const resetSlotState = useCallback(() => {
    abortSlotRequests();
    setSlotsState({ status: "idle" });
    setRowDrafts(new Map());
    setRowSaveStates(new Map());
    setSelectedTimes(new Set());
    setBulkAdditionalDates([]);
    setBulkDateInputState("");
    setBulkDateNotice(null);
    setBulkSaveState({ status: "idle" });
  }, [abortSlotRequests]);

  useEffect(() => {
    return () => {
      abortSlotRequests();
    };
  }, [abortSlotRequests]);

  // --- 조회 조건 ------------------------------------------------------------

  const handleGymChange = (gymId: string) => {
    if (isSavingSlotChange) return;
    setSelectedGymId(gymId);
    const nextGym = gyms.find((gym) => gym.id === gymId) ?? null;
    setSelectedSport(nextGym?.sports[0] ?? "");
    resetSlotState();
  };

  const handleSportChange = (sport: Sport) => {
    if (isSavingSlotChange) return;
    setSelectedSport(sport);
    resetSlotState();
  };

  const handleDateChange = (date: string) => {
    if (isSavingSlotChange) return;
    setSelectedDate(date);
    resetSlotState();
  };

  const canQuery =
    selectedGym !== null &&
    selectedSport !== "" &&
    selectedDate.length === 10 &&
    !isSavingSlotChange;

  const handleQuery = useCallback(async () => {
    if (isSavingSlotChange) {
      return;
    }

    if (!selectedGym || !selectedSport || !selectedDate) {
      return;
    }

    // 응답 도착 시점에 체육관/종목/날짜가 바뀌었다면 이전 응답을 새 화면에 덮어쓰지 않는다.
    const requestKey = queryKeyRef.current;
    abortSlotRequests();
    const controller = new AbortController();
    queryAbortRef.current = controller;

    setSlotsState({ status: "loading" });
    setRowSaveStates(new Map());
    setSelectedTimes(new Set());
    setBulkSaveState({ status: "idle" });

    let result;
    try {
      result = await fetchReservationSlots({
        gymId: selectedGym.id,
        sport: selectedSport,
        date: selectedDate,
        signal: controller.signal,
      });
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      if (
        queryAbortRef.current === controller &&
        queryKeyRef.current === requestKey
      ) {
        queryAbortRef.current = null;
        setSlotsState({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "슬롯 정보를 불러오지 못했습니다.",
        });
      }
      return;
    }

    if (
      queryAbortRef.current !== controller ||
      queryKeyRef.current !== requestKey
    ) {
      return;
    }
    queryAbortRef.current = null;

    if (result.ok) {
      setSlotsState({ status: "ready", slots: result.slots });
      setRowDrafts(
        new Map(
          result.slots.map((slot) => [
            slot.time,
            { capacity: slot.capacity, isClosed: slot.isClosed },
          ]),
        ),
      );
    } else {
      setSlotsState({ status: "error", message: result.message });
      setRowDrafts(new Map());
    }
  }, [
    abortSlotRequests,
    isSavingSlotChange,
    selectedGym,
    selectedSport,
    selectedDate,
  ]);

  // --- 행 편집·저장 -----------------------------------------------------------

  const handleDraftChange = (time: string, partial: Partial<RowDraft>) => {
    if (isSavingSlotChange) return;
    setRowDrafts((prev) => {
      const current = prev.get(time);
      if (!current) {
        return prev;
      }
      const next = new Map(prev);
      next.set(time, { ...current, ...partial });
      return next;
    });
    // 변경 시 행의 이전 에러 메시지를 지운다.
    setRowSaveStates((prev) => {
      if (!prev.has(time)) return prev;
      const next = new Map(prev);
      next.delete(time);
      return next;
    });
  };

  const isRowDirty = (slot: ReservationSlotAvailability): boolean => {
    const draft = rowDrafts.get(slot.time);
    if (!draft) return false;
    return (
      draft.capacity !== slot.capacity || draft.isClosed !== slot.isClosed
    );
  };

  const handleSaveRow = async (slot: ReservationSlotAvailability) => {
    if (isSavingSlotChange) return;
    if (bulkAbortRef.current || rowSaveAbortRefs.current.size > 0) return;
    if (!selectedGym || !selectedSport) return;
    const draft = rowDrafts.get(slot.time);
    if (!draft) return;
    if (!isValidAdminSlotCapacity(draft.capacity)) {
      setRowSaveStates((prev) => {
        const next = new Map(prev);
        next.set(slot.time, {
          status: "error",
          message: "정원은 1팀 이상 999팀 이하의 정수여야 합니다.",
        });
        return next;
      });
      return;
    }

    const requestKey = `${selectedGym.id}|${selectedSport}|${selectedDate}`;
    rowSaveAbortRefs.current.get(slot.time)?.abort();
    const controller = new AbortController();
    rowSaveAbortRefs.current.set(slot.time, controller);

    setRowSaveStates((prev) => {
      const next = new Map(prev);
      next.set(slot.time, { status: "saving" });
      return next;
    });

    let result;
    try {
      result = await updateReservationSlotPolicy(
        {
          gymId: selectedGym.id,
          sport: selectedSport,
          date: selectedDate,
          time: slot.time,
          capacity: draft.capacity,
          isClosed: draft.isClosed,
        },
        controller.signal,
      );
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      if (rowSaveAbortRefs.current.get(slot.time) === controller) {
        rowSaveAbortRefs.current.delete(slot.time);
        setRowSaveStates((prev) => {
          const next = new Map(prev);
          next.set(slot.time, {
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : "슬롯 정책을 저장하지 못했습니다.",
          });
          return next;
        });
      }
      return;
    }

    // 응답이 도착한 시점에 조회 조건이 바뀌었다면 새 테이블에 옛 응답을 섞지 않는다.
    // resetSlotState가 rowSaveStates를 이미 비웠으므로 추가 정리는 불필요.
    if (
      rowSaveAbortRefs.current.get(slot.time) !== controller ||
      queryKeyRef.current !== requestKey
    ) {
      return;
    }
    rowSaveAbortRefs.current.delete(slot.time);

    if (result.ok) {
      setSlotsState((prev) => {
        if (prev.status !== "ready") return prev;
        return {
          status: "ready",
          slots: prev.slots.map((existing) =>
            existing.time === result.slot.time ? result.slot : existing,
          ),
        };
      });
      setRowDrafts((prev) => {
        const next = new Map(prev);
        next.set(result.slot.time, {
          capacity: result.slot.capacity,
          isClosed: result.slot.isClosed,
        });
        return next;
      });
      // 저장 성공을 사용자에게 알리는 짧은 상태. draft 재수정 또는 다음 저장 진입 시
      // 기존 정리 로직(handleDraftChange/handleSaveRow 진입부)에서 자연스럽게 사라진다.
      setRowSaveStates((prev) => {
        const next = new Map(prev);
        next.set(slot.time, { status: "success" });
        return next;
      });
    } else {
      setRowSaveStates((prev) => {
        const next = new Map(prev);
        next.set(slot.time, { status: "error", message: result.message });
        return next;
      });
    }
  };

  // --- 일괄 적용 대상 선택 -----------------------------------------------------

  const handleToggleRow = (time: string, checked: boolean) => {
    if (isSavingSlotChange) return;
    setSelectedTimes((prev) => {
      const next = new Set(prev);
      if (checked) {
        next.add(time);
      } else {
        next.delete(time);
      }
      return next;
    });
    // 선택 변경 시 이전 일괄 결과 메시지는 흐림.
    setBulkSaveState(clearBulkResult);
  };

  const handleToggleAll = (checked: boolean) => {
    if (isSavingSlotChange) return;
    if (slotsState.status !== "ready") return;
    setSelectedTimes(
      checked ? new Set(slotsState.slots.map((slot) => slot.time)) : new Set(),
    );
    setBulkSaveState(clearBulkResult);
  };

  const isAllSelected =
    slotsState.status === "ready" &&
    slotsState.slots.length > 0 &&
    slotsState.slots.every((slot) => selectedTimes.has(slot.time));

  // --- 일괄 적용 날짜 -----------------------------------------------------------

  const bulkTargetDates = useMemo(
    () => normalizeAdminBulkSlotDates([selectedDate, ...bulkAdditionalDates]),
    [selectedDate, bulkAdditionalDates],
  );
  const hasInvalidBulkTargetDate = !bulkTargetDates.every(
    isAdminBulkSlotDateValue,
  );
  const bulkTargetCount = getAdminBulkSlotTargetCount({
    dateCount: bulkTargetDates.length,
    timeCount: selectedTimes.size,
  });

  const setBulkDateInput = (value: string) => {
    setBulkDateInputState(value);
    setBulkDateNotice(null);
  };

  // 날짜 추가의 공통 경로. 같은 헬퍼(addAdminBulkSlotDate)를 거쳐 중복·형식·한도를 검증한다.
  const addBulkDate = (nextDate: string): boolean => {
    const result = addAdminBulkSlotDate(bulkTargetDates, nextDate);
    if (!result.ok) {
      setBulkDateNotice({ tone: "error", message: result.message });
      return false;
    }

    setBulkAdditionalDates(
      result.dates.filter((date) => date !== selectedDate),
    );
    setBulkDateNotice({
      tone: "info",
      message: `${nextDate} 날짜가 추가되었습니다.`,
    });
    setBulkSaveState(clearBulkResult);
    return true;
  };

  const handleAddBulkDate = () => {
    if (isSavingSlotChange) return;
    if (addBulkDate(bulkDateInput.trim())) {
      setBulkDateInputState("");
    }
  };

  // selectedDate 기준 N*7일 후 날짜를 추가 날짜 목록에 넣는다.
  const handleAddBulkWeekPreset = (weeks: number) => {
    if (isSavingSlotChange) return;

    const nextDate = addDaysToDateValue(selectedDate, weeks * 7);
    if (!nextDate) {
      setBulkDateNotice({
        tone: "error",
        message: "조회 날짜를 먼저 정확히 선택해주세요.",
      });
      return;
    }
    addBulkDate(nextDate);
  };

  const handleRemoveBulkDate = (date: string) => {
    if (isSavingSlotChange) return;
    setBulkAdditionalDates((prev) => prev.filter((item) => item !== date));
    setBulkDateNotice(null);
    setBulkSaveState(clearBulkResult);
  };

  // --- 일괄 적용 ------------------------------------------------------------------

  const hasBulkChange = bulkCapacityEnabled || bulkClosedMode !== "none";

  const isBulkCapacityValid =
    !bulkCapacityEnabled || isValidAdminSlotCapacity(bulkCapacity);

  const isOverBulkLimit = isAdminBulkSlotTargetOverLimit({
    dateCount: bulkTargetDates.length,
    timeCount: selectedTimes.size,
  });

  const canBulkApply =
    selectedTimes.size > 0 &&
    bulkTargetDates.length > 0 &&
    !hasInvalidBulkTargetDate &&
    !isOverBulkLimit &&
    isBulkCapacityValid &&
    hasBulkChange &&
    !hasRowSaving &&
    bulkSaveState.status !== "saving";

  const handleBulkApply = async () => {
    if (!selectedGym || !selectedSport) return;
    if (bulkAbortRef.current || rowSaveAbortRefs.current.size > 0) return;
    if (
      selectedTimes.size === 0 ||
      bulkTargetDates.length === 0 ||
      hasInvalidBulkTargetDate ||
      isOverBulkLimit ||
      !isBulkCapacityValid ||
      hasRowSaving ||
      !hasBulkChange
    ) {
      return;
    }

    const input: AdminBulkUpdateSlotInput = {
      gymId: selectedGym.id,
      sport: selectedSport,
      dates: bulkTargetDates,
      times: [...selectedTimes],
    };
    if (bulkCapacityEnabled) {
      input.capacity = bulkCapacity;
    }
    if (bulkClosedMode === "close") {
      input.isClosed = true;
    } else if (bulkClosedMode === "open") {
      input.isClosed = false;
    }

    const requestKey = `${selectedGym.id}|${selectedSport}|${selectedDate}`;
    abortRowSaveRequests();
    const controller = new AbortController();
    bulkAbortRef.current = controller;

    setBulkSaveState({ status: "saving" });
    setRowSaveStates(new Map());

    let result;
    try {
      result = await bulkUpdateReservationSlotPolicy(input, controller.signal);
    } catch (error) {
      if (isAbortError(error)) {
        return;
      }
      if (
        bulkAbortRef.current === controller &&
        queryKeyRef.current === requestKey
      ) {
        bulkAbortRef.current = null;
        setBulkSaveState({
          status: "error",
          message:
            error instanceof Error
              ? error.message
              : "슬롯 일괄 변경을 적용하지 못했습니다.",
        });
      }
      return;
    }

    // 응답 도착 시점에 조회 조건이 바뀌었다면 새 테이블에 이전 응답을 섞지 않는다.
    // resetSlotState가 bulkSaveState를 이미 idle로 만들었으므로 추가 정리는 불필요.
    if (
      bulkAbortRef.current !== controller ||
      queryKeyRef.current !== requestKey
    ) {
      return;
    }
    bulkAbortRef.current = null;

    if (result.ok) {
      // 응답에 다른 날짜가 섞여 와도 현재 조회 날짜만 반영.
      const relevant = result.slots.filter(
        (slot) => slot.date === selectedDate,
      );
      const updatedByTime = new Map(
        relevant.map((slot) => [slot.time, slot] as const),
      );

      setSlotsState((prev) => {
        if (prev.status !== "ready") return prev;
        return {
          status: "ready",
          slots: prev.slots.map(
            (existing) => updatedByTime.get(existing.time) ?? existing,
          ),
        };
      });
      setRowDrafts((prev) => {
        const next = new Map(prev);
        for (const updated of relevant) {
          next.set(updated.time, {
            capacity: updated.capacity,
            isClosed: updated.isClosed,
          });
        }
        return next;
      });
      setRowSaveStates((prev) => {
        if (relevant.length === 0) return prev;
        const next = new Map(prev);
        for (const updated of relevant) {
          next.delete(updated.time);
        }
        return next;
      });
      setSelectedTimes(new Set());
      setBulkSaveState({
        status: "success",
        updatedCount: result.updatedCount,
      });
      return;
    }

    if (result.kind === "conflict") {
      setBulkSaveState({
        status: "conflict",
        message: result.message,
        conflicts: result.conflicts,
      });
      return;
    }

    setBulkSaveState({ status: "error", message: result.message });
  };

  return {
    isSavingSlotChange,
    query: {
      gyms,
      selectedGym,
      selectedGymId,
      selectedSport,
      selectedDate,
      isLoading: slotsState.status === "loading",
      canQuery,
      onGymChange: handleGymChange,
      onSportChange: handleSportChange,
      onDateChange: handleDateChange,
      onQuery: handleQuery,
    },
    slotsState,
    rows: {
      rowDrafts,
      rowSaveStates,
      hasRowSaving,
      isBulkSaving: bulkSaveState.status === "saving",
      isRowDirty,
      onDraftChange: handleDraftChange,
      onSaveRow: handleSaveRow,
    },
    selection: {
      selectedTimes,
      isAllSelected,
      onToggleRow: handleToggleRow,
      onToggleAll: handleToggleAll,
    },
    bulk: {
      selectedDate,
      selectedTimeCount: selectedTimes.size,
      targetDates: bulkTargetDates,
      additionalDates: bulkAdditionalDates,
      targetCount: bulkTargetCount,
      dateInput: bulkDateInput,
      dateNotice: bulkDateNotice,
      capacityEnabled: bulkCapacityEnabled,
      capacity: bulkCapacity,
      closedMode: bulkClosedMode,
      saveState: bulkSaveState,
      hasChange: hasBulkChange,
      hasInvalidTargetDate: hasInvalidBulkTargetDate,
      isCapacityValid: isBulkCapacityValid,
      isOverLimit: isOverBulkLimit,
      canApply: canBulkApply,
      setDateInput: setBulkDateInput,
      setCapacityEnabled: setBulkCapacityEnabled,
      setCapacity: setBulkCapacity,
      setClosedMode: setBulkClosedMode,
      onAddDate: handleAddBulkDate,
      onAddWeekPreset: handleAddBulkWeekPreset,
      onRemoveDate: handleRemoveBulkDate,
      onApply: handleBulkApply,
    },
  };
}

export type AdminSlotEditor = ReturnType<typeof useAdminSlotEditor>;
