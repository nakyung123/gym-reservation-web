"use client";

import { useCallback, useMemo, useState } from "react";
import {
  bulkUpdateReservationSlotPolicy,
  type AdminBulkUpdateSlotInput,
} from "@/lib/admin/admin-reservation-slot-client";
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
import type { SlotQueryState } from "@/hooks/use-slot-query";
import { slotQueryKey, type SlotRequestGuard } from "@/hooks/use-slot-request-guard";
import type { SlotRowState } from "@/hooks/use-slot-rows";
import type { ReservationSlotAvailability } from "@/types/domain";

// 일괄 적용: 표에서 고른 시간 × 적용 날짜에 정원·마감을 한 번에 바꾼다.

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

export type BulkDateNotice = { tone: "error" | "info"; message: string };

// 이전 일괄 적용 결과(성공·실패·충돌) 문구를 지운다. 저장 중 상태는 건드리지 않는다.
function clearBulkResult(prev: BulkSaveState): BulkSaveState {
  return prev.status === "idle" || prev.status === "saving"
    ? prev
    : { status: "idle" };
}

export function useSlotBulkState(selectedDate: string) {
  const [selectedTimes, setSelectedTimes] = useState<Set<string>>(new Set());
  const [bulkAdditionalDates, setBulkAdditionalDates] = useState<string[]>([]);
  const [bulkDateInput, setBulkDateInput] = useState("");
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

  // 조회 조건이 바뀌었을 때 비운다. 정원·마감 옵션은 다음 조회에도 쓰도록 남긴다.
  const resetBulk = useCallback(() => {
    setSelectedTimes(new Set());
    setBulkAdditionalDates([]);
    setBulkDateInput("");
    setBulkDateNotice(null);
    setBulkSaveState({ status: "idle" });
  }, []);

  const targetDates = useMemo(
    () => normalizeAdminBulkSlotDates([selectedDate, ...bulkAdditionalDates]),
    [selectedDate, bulkAdditionalDates],
  );
  const hasInvalidTargetDate = !targetDates.every(isAdminBulkSlotDateValue);
  const targetCount = getAdminBulkSlotTargetCount({
    dateCount: targetDates.length,
    timeCount: selectedTimes.size,
  });
  const hasChange = bulkCapacityEnabled || bulkClosedMode !== "none";
  const isCapacityValid =
    !bulkCapacityEnabled || isValidAdminSlotCapacity(bulkCapacity);
  const isOverLimit = isAdminBulkSlotTargetOverLimit({
    dateCount: targetDates.length,
    timeCount: selectedTimes.size,
  });

  return {
    selectedTimes,
    setSelectedTimes,
    bulkAdditionalDates,
    setBulkAdditionalDates,
    bulkDateInput,
    setBulkDateInput,
    bulkDateNotice,
    setBulkDateNotice,
    bulkCapacityEnabled,
    setBulkCapacityEnabled,
    bulkCapacity,
    setBulkCapacity,
    bulkClosedMode,
    setBulkClosedMode,
    bulkSaveState,
    setBulkSaveState,
    isBulkSaving: bulkSaveState.status === "saving",
    resetBulk,
    targetDates,
    hasInvalidTargetDate,
    targetCount,
    hasChange,
    isCapacityValid,
    isOverLimit,
  };
}

export type SlotBulkState = ReturnType<typeof useSlotBulkState>;

type SlotBulkActionsInput = {
  query: SlotQueryState;
  rows: SlotRowState;
  bulk: SlotBulkState;
  guard: SlotRequestGuard;
  isSavingSlotChange: boolean;
};

export function useSlotBulkActions({
  query,
  rows,
  bulk,
  guard,
  isSavingSlotChange,
}: SlotBulkActionsInput) {
  const { selectedGym, selectedSport, selectedDate, slotsState, setSlotsState } =
    query;
  const {
    selectedTimes,
    setSelectedTimes,
    setBulkSaveState,
    setBulkDateNotice,
    setBulkAdditionalDates,
    targetDates,
  } = bulk;

  // --- 대상 시간 선택 ---------------------------------------------------------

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

  // --- 적용 날짜 ----------------------------------------------------------------

  const setDateInput = (value: string) => {
    bulk.setBulkDateInput(value);
    setBulkDateNotice(null);
  };

  // 날짜 추가의 공통 경로. 같은 헬퍼(addAdminBulkSlotDate)로 중복·형식·한도를 검증한다.
  const addBulkDate = (nextDate: string): boolean => {
    const result = addAdminBulkSlotDate(targetDates, nextDate);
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
    if (addBulkDate(bulk.bulkDateInput.trim())) {
      bulk.setBulkDateInput("");
    }
  };

  // 조회 날짜 기준 N*7일 뒤(같은 요일)를 추가한다.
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

  // --- 적용 ---------------------------------------------------------------------

  const canApply =
    selectedTimes.size > 0 &&
    targetDates.length > 0 &&
    !bulk.hasInvalidTargetDate &&
    !bulk.isOverLimit &&
    bulk.isCapacityValid &&
    bulk.hasChange &&
    !rows.hasRowSaving &&
    !bulk.isBulkSaving;

  const handleBulkApply = async () => {
    if (!selectedGym || !selectedSport) return;
    if (guard.hasPendingSave()) return;
    if (
      selectedTimes.size === 0 ||
      targetDates.length === 0 ||
      bulk.hasInvalidTargetDate ||
      bulk.isOverLimit ||
      !bulk.isCapacityValid ||
      rows.hasRowSaving ||
      !bulk.hasChange
    ) {
      return;
    }

    const input: AdminBulkUpdateSlotInput = {
      gymId: selectedGym.id,
      sport: selectedSport,
      dates: targetDates,
      times: [...selectedTimes],
    };
    if (bulk.bulkCapacityEnabled) {
      input.capacity = bulk.bulkCapacity;
    }
    if (bulk.bulkClosedMode === "close") {
      input.isClosed = true;
    } else if (bulk.bulkClosedMode === "open") {
      input.isClosed = false;
    }

    const requestKey = slotQueryKey(selectedGym.id, selectedSport, selectedDate);
    const { bulkAbortRef, queryKeyRef } = guard;
    guard.abortRowSaveRequests();
    const controller = new AbortController();
    bulkAbortRef.current = controller;

    setBulkSaveState({ status: "saving" });
    rows.setRowSaveStates(new Map());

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
    // 조건 변경(resetSlotState)이 bulkSaveState를 이미 idle로 만들었으므로 추가 정리는 불필요.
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
      rows.syncRowsFromSlots(relevant);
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
    isAllSelected,
    canApply,
    onToggleRow: handleToggleRow,
    onToggleAll: handleToggleAll,
    setDateInput,
    onAddDate: handleAddBulkDate,
    onAddWeekPreset: handleAddBulkWeekPreset,
    onRemoveDate: handleRemoveBulkDate,
    onApply: handleBulkApply,
  };
}
