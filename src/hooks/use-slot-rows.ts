"use client";

import { useCallback, useMemo, useState } from "react";
import { updateReservationSlotPolicy } from "@/lib/admin/admin-reservation-slot-client";
import { isValidAdminSlotCapacity } from "@/lib/admin/admin-reservation-slot-policy";
import { isAbortError } from "@/lib/async-error";
import type { SlotQueryState } from "@/hooks/use-slot-query";
import { slotQueryKey, type SlotRequestGuard } from "@/hooks/use-slot-request-guard";
import type { ReservationSlotAvailability } from "@/types/domain";

// 슬롯 표의 행별 편집값(정원·마감)과 행 저장.

export type RowDraft = { capacity: number; isClosed: boolean };

export type RowSaveState =
  | { status: "saving" }
  | { status: "success" }
  | { status: "error"; message: string };

export function useSlotRowState() {
  const [rowDrafts, setRowDrafts] = useState<Map<string, RowDraft>>(new Map());
  const [rowSaveStates, setRowSaveStates] = useState<
    Map<string, RowSaveState>
  >(new Map());

  const hasRowSaving = useMemo(
    () =>
      [...rowSaveStates.values()].some((state) => state.status === "saving"),
    [rowSaveStates],
  );

  const isRowDirty = (slot: ReservationSlotAvailability): boolean => {
    const draft = rowDrafts.get(slot.time);
    if (!draft) return false;
    return (
      draft.capacity !== slot.capacity || draft.isClosed !== slot.isClosed
    );
  };

  // 서버가 돌려준 슬롯들로 편집값을 맞추고, 그 행들의 저장 결과 문구를 지운다(일괄 적용 성공 뒤).
  const syncRowsFromSlots = useCallback(
    (updated: readonly ReservationSlotAvailability[]) => {
      setRowDrafts((prev) => {
        const next = new Map(prev);
        for (const slot of updated) {
          next.set(slot.time, {
            capacity: slot.capacity,
            isClosed: slot.isClosed,
          });
        }
        return next;
      });
      setRowSaveStates((prev) => {
        if (updated.length === 0) return prev;
        const next = new Map(prev);
        for (const slot of updated) {
          next.delete(slot.time);
        }
        return next;
      });
    },
    [],
  );

  return {
    rowDrafts,
    setRowDrafts,
    rowSaveStates,
    setRowSaveStates,
    hasRowSaving,
    isRowDirty,
    syncRowsFromSlots,
  };
}

export type SlotRowState = ReturnType<typeof useSlotRowState>;

function setRowSaveState(
  prev: Map<string, RowSaveState>,
  time: string,
  state: RowSaveState,
): Map<string, RowSaveState> {
  const next = new Map(prev);
  next.set(time, state);
  return next;
}

type SlotRowActionsInput = {
  query: SlotQueryState;
  rows: SlotRowState;
  guard: SlotRequestGuard;
  isSavingSlotChange: boolean;
};

export function useSlotRowActions({
  query,
  rows,
  guard,
  isSavingSlotChange,
}: SlotRowActionsInput) {
  const { selectedGym, selectedSport, selectedDate, setSlotsState } = query;
  const { rowDrafts, setRowDrafts, setRowSaveStates } = rows;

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

  const handleSaveRow = async (slot: ReservationSlotAvailability) => {
    if (isSavingSlotChange) return;
    if (guard.hasPendingSave()) return;
    if (!selectedGym || !selectedSport) return;
    const draft = rowDrafts.get(slot.time);
    if (!draft) return;
    if (!isValidAdminSlotCapacity(draft.capacity)) {
      setRowSaveStates((prev) =>
        setRowSaveState(prev, slot.time, {
          status: "error",
          message: "정원은 1팀 이상 999팀 이하의 정수여야 합니다.",
        }),
      );
      return;
    }

    const requestKey = slotQueryKey(selectedGym.id, selectedSport, selectedDate);
    const { rowSaveAbortRefs, queryKeyRef } = guard;
    rowSaveAbortRefs.current.get(slot.time)?.abort();
    const controller = new AbortController();
    rowSaveAbortRefs.current.set(slot.time, controller);

    setRowSaveStates((prev) =>
      setRowSaveState(prev, slot.time, { status: "saving" }),
    );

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
        setRowSaveStates((prev) =>
          setRowSaveState(prev, slot.time, {
            status: "error",
            message:
              error instanceof Error
                ? error.message
                : "슬롯 정책을 저장하지 못했습니다.",
          }),
        );
      }
      return;
    }

    // 응답이 도착한 시점에 조회 조건이 바뀌었다면 새 테이블에 옛 응답을 섞지 않는다.
    // 조건 변경(resetSlotState)이 rowSaveStates를 이미 비웠으므로 추가 정리는 불필요.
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
      // 저장 성공을 알리는 짧은 상태. draft 재수정 또는 다음 저장 진입 시 정리 로직에서 사라진다.
      setRowSaveStates((prev) =>
        setRowSaveState(prev, slot.time, { status: "success" }),
      );
    } else {
      setRowSaveStates((prev) =>
        setRowSaveState(prev, slot.time, {
          status: "error",
          message: result.message,
        }),
      );
    }
  };

  return {
    onDraftChange: handleDraftChange,
    onSaveRow: handleSaveRow,
  };
}
