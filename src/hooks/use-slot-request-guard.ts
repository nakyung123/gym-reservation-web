"use client";

import { useCallback, useEffect, useRef } from "react";

// 슬롯 관리 화면의 비동기 요청 경쟁을 막는 공용 장치.
//
// - queryKeyRef: 지금 화면의 조회 조건("체육관|종목|날짜"). 응답이 도착했을 때 요청 시점의 키와
//   다르면 사용자가 조건을 바꾼 것이므로 그 응답을 버린다. 커밋 뒤 useEffect에서 최신값으로 맞춘다.
// - 조회·행 저장·일괄 적용 요청마다 AbortController를 두고, 조건이 바뀌거나 화면을 떠나면 모두 중단한다.

export function useSlotRequestGuard(queryKey: string) {
  const queryKeyRef = useRef<string>("");
  const queryAbortRef = useRef<AbortController | null>(null);
  const rowSaveAbortRefs = useRef<Map<string, AbortController>>(new Map());
  const bulkAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    queryKeyRef.current = queryKey;
  }, [queryKey]);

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

  // 행 저장이나 일괄 적용 요청이 아직 살아 있는지. 상태 갱신보다 먼저 막아야 하는 이중 클릭 방지용.
  const hasPendingSave = useCallback(
    () => bulkAbortRef.current !== null || rowSaveAbortRefs.current.size > 0,
    [],
  );

  useEffect(() => {
    return () => {
      abortSlotRequests();
    };
  }, [abortSlotRequests]);

  return {
    queryKeyRef,
    queryAbortRef,
    rowSaveAbortRefs,
    bulkAbortRef,
    abortRowSaveRequests,
    abortSlotRequests,
    hasPendingSave,
  };
}

export type SlotRequestGuard = ReturnType<typeof useSlotRequestGuard>;

export function slotQueryKey(gymId: string, sport: string, date: string) {
  return `${gymId}|${sport}|${date}`;
}
