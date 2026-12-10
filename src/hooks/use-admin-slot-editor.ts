"use client";

import {
  useSlotBulkActions,
  useSlotBulkState,
} from "@/hooks/use-slot-bulk";
import { useSlotQueryActions, useSlotQueryState } from "@/hooks/use-slot-query";
import { useSlotRequestGuard } from "@/hooks/use-slot-request-guard";
import { useSlotRowActions, useSlotRowState } from "@/hooks/use-slot-rows";
import type { Gym } from "@/types/domain";

// 관리자 슬롯 관리 화면(admin-reservation-slots-form)의 상태와 동작을 조립한다.
//
// 영역마다 "상태" 훅과 "동작" 훅을 나눠 두었다(use-slot-query / use-slot-rows / use-slot-bulk).
// 행 저장과 일괄 적용은 서로의 "저장 중" 여부를 봐야 해서, 상태를 먼저 모두 만든 뒤
// 저장 중 여부를 계산하고 그다음 동작 훅에 넘긴다. 이 순서 덕분에 훅끼리 순환하지 않는다.
//
// 비동기 요청 경쟁(조건 변경 시 중단, 늦은 응답 버리기)은 use-slot-request-guard가 맡는다.

export {
  ADMIN_SLOT_BULK_DEFAULT_CAPACITY,
  ADMIN_SLOT_BULK_WEEK_PRESETS,
  type BulkClosedMode,
  type BulkDateNotice,
  type BulkSaveState,
} from "@/hooks/use-slot-bulk";
export type { SlotsState } from "@/hooks/use-slot-query";
export type { RowDraft, RowSaveState } from "@/hooks/use-slot-rows";

export function useAdminSlotEditor(gyms: Gym[]) {
  // 1) 상태
  const queryState = useSlotQueryState(gyms);
  const guard = useSlotRequestGuard(queryState.queryKey);
  const rowState = useSlotRowState();
  const bulkState = useSlotBulkState(queryState.selectedDate);

  // 2) 행 저장이나 일괄 적용이 진행 중이면 조건 변경·편집·선택을 막는다.
  const isSavingSlotChange = rowState.hasRowSaving || bulkState.isBulkSaving;

  // 3) 동작
  const actionInput = {
    query: queryState,
    rows: rowState,
    bulk: bulkState,
    guard,
    isSavingSlotChange,
  };
  const queryActions = useSlotQueryActions(actionInput);
  const rowActions = useSlotRowActions(actionInput);
  const bulkActions = useSlotBulkActions(actionInput);

  return {
    isSavingSlotChange,
    query: {
      gyms,
      selectedGym: queryState.selectedGym,
      selectedGymId: queryState.selectedGymId,
      selectedSport: queryState.selectedSport,
      selectedDate: queryState.selectedDate,
      isLoading: queryState.slotsState.status === "loading",
      canQuery: queryActions.canQuery,
      onGymChange: queryActions.onGymChange,
      onSportChange: queryActions.onSportChange,
      onDateChange: queryActions.onDateChange,
      onQuery: queryActions.onQuery,
    },
    slotsState: queryState.slotsState,
    rows: {
      rowDrafts: rowState.rowDrafts,
      rowSaveStates: rowState.rowSaveStates,
      hasRowSaving: rowState.hasRowSaving,
      isBulkSaving: bulkState.isBulkSaving,
      isRowDirty: rowState.isRowDirty,
      onDraftChange: rowActions.onDraftChange,
      onSaveRow: rowActions.onSaveRow,
    },
    selection: {
      selectedTimes: bulkState.selectedTimes,
      isAllSelected: bulkActions.isAllSelected,
      onToggleRow: bulkActions.onToggleRow,
      onToggleAll: bulkActions.onToggleAll,
    },
    bulk: {
      selectedDate: queryState.selectedDate,
      selectedTimeCount: bulkState.selectedTimes.size,
      targetDates: bulkState.targetDates,
      additionalDates: bulkState.bulkAdditionalDates,
      targetCount: bulkState.targetCount,
      dateInput: bulkState.bulkDateInput,
      dateNotice: bulkState.bulkDateNotice,
      capacityEnabled: bulkState.bulkCapacityEnabled,
      capacity: bulkState.bulkCapacity,
      closedMode: bulkState.bulkClosedMode,
      saveState: bulkState.bulkSaveState,
      hasChange: bulkState.hasChange,
      hasInvalidTargetDate: bulkState.hasInvalidTargetDate,
      isCapacityValid: bulkState.isCapacityValid,
      isOverLimit: bulkState.isOverLimit,
      canApply: bulkActions.canApply,
      setDateInput: bulkActions.setDateInput,
      setCapacityEnabled: bulkState.setBulkCapacityEnabled,
      setCapacity: bulkState.setBulkCapacity,
      setClosedMode: bulkState.setBulkClosedMode,
      onAddDate: bulkActions.onAddDate,
      onAddWeekPreset: bulkActions.onAddWeekPreset,
      onRemoveDate: bulkActions.onRemoveDate,
      onApply: bulkActions.onApply,
    },
  };
}

export type AdminSlotEditor = ReturnType<typeof useAdminSlotEditor>;
