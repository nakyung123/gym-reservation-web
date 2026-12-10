"use client";

import { useCallback, useMemo, useState } from "react";
import { getTodayValue } from "@/lib/admin/admin-date-format";
import { isAbortError } from "@/lib/async-error";
import { fetchReservationSlots } from "@/lib/reservation-slot-availability";
import type { SlotBulkState } from "@/hooks/use-slot-bulk";
import { slotQueryKey, type SlotRequestGuard } from "@/hooks/use-slot-request-guard";
import type { SlotRowState } from "@/hooks/use-slot-rows";
import type { Gym, ReservationSlotAvailability, Sport } from "@/types/domain";

// 슬롯 관리 화면의 조회 조건(체육관·종목·날짜)과 조회 결과.

export type SlotsState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; slots: ReservationSlotAvailability[] }
  | { status: "error"; message: string };

export function useSlotQueryState(gyms: Gym[]) {
  const initialGym = gyms[0] ?? null;
  const [selectedGymId, setSelectedGymId] = useState<string>(
    initialGym?.id ?? "",
  );
  const [selectedSport, setSelectedSport] = useState<Sport | "">(
    initialGym?.sports[0] ?? "",
  );
  const [selectedDate, setSelectedDate] = useState<string>(getTodayValue);
  const [slotsState, setSlotsState] = useState<SlotsState>({ status: "idle" });

  const selectedGym = useMemo(
    () => gyms.find((gym) => gym.id === selectedGymId) ?? null,
    [gyms, selectedGymId],
  );

  return {
    gyms,
    selectedGym,
    selectedGymId,
    setSelectedGymId,
    selectedSport,
    setSelectedSport,
    selectedDate,
    setSelectedDate,
    slotsState,
    setSlotsState,
    queryKey: slotQueryKey(selectedGymId, selectedSport, selectedDate),
  };
}

export type SlotQueryState = ReturnType<typeof useSlotQueryState>;

type SlotQueryActionsInput = {
  query: SlotQueryState;
  rows: SlotRowState;
  bulk: SlotBulkState;
  guard: SlotRequestGuard;
  // 행 저장·일괄 적용 중이면 조건 변경과 조회를 막는다.
  isSavingSlotChange: boolean;
};

export function useSlotQueryActions({
  query,
  rows,
  bulk,
  guard,
  isSavingSlotChange,
}: SlotQueryActionsInput) {
  const { gyms, selectedGym, selectedSport, selectedDate, setSlotsState } = query;
  const { abortSlotRequests, queryAbortRef, queryKeyRef } = guard;
  const { setRowDrafts, setRowSaveStates } = rows;
  const { resetBulk, setSelectedTimes, setBulkSaveState } = bulk;

  // 조건이 바뀌면 진행 중인 요청을 모두 끊고 화면을 처음 상태로 비운다.
  const resetSlotState = useCallback(() => {
    abortSlotRequests();
    setSlotsState({ status: "idle" });
    setRowDrafts(new Map());
    setRowSaveStates(new Map());
    resetBulk();
  }, [abortSlotRequests, setSlotsState, setRowDrafts, setRowSaveStates, resetBulk]);

  const handleGymChange = (gymId: string) => {
    if (isSavingSlotChange) return;
    query.setSelectedGymId(gymId);
    const nextGym = gyms.find((gym) => gym.id === gymId) ?? null;
    query.setSelectedSport(nextGym?.sports[0] ?? "");
    resetSlotState();
  };

  const handleSportChange = (sport: Sport) => {
    if (isSavingSlotChange) return;
    query.setSelectedSport(sport);
    resetSlotState();
  };

  const handleDateChange = (date: string) => {
    if (isSavingSlotChange) return;
    query.setSelectedDate(date);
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
    queryAbortRef,
    queryKeyRef,
    selectedGym,
    selectedSport,
    selectedDate,
    setSlotsState,
    setRowDrafts,
    setRowSaveStates,
    setSelectedTimes,
    setBulkSaveState,
  ]);

  return {
    canQuery,
    onGymChange: handleGymChange,
    onSportChange: handleSportChange,
    onDateChange: handleDateChange,
    onQuery: handleQuery,
  };
}
