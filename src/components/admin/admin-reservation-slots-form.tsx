"use client";

import {
  AdminEmptyState,
  AdminLoadingRow,
} from "@/components/admin/admin-async-state";
import { AdminSlotBulkPanel } from "@/components/admin/admin-slot-bulk-panel";
import { AdminSlotQueryPanel } from "@/components/admin/admin-slot-query-panel";
import { AdminSlotTable } from "@/components/admin/admin-slot-table";
import { useAdminSlotEditor } from "@/hooks/use-admin-slot-editor";
import type { Gym } from "@/types/domain";

// 관리자 예약 슬롯 관리 화면.
// 상태·요청 처리는 useAdminSlotEditor가, 각 구역은 조회 조건·일괄 적용·시간대 표 컴포넌트가 맡는다.
// 이 컴포넌트는 슬롯 조회 상태(대기·로딩·오류·빈 목록·목록)에 따라 구역을 배치만 한다.

type AdminReservationSlotsFormProps = {
  gyms: Gym[];
};

export function AdminReservationSlotsForm({
  gyms,
}: AdminReservationSlotsFormProps) {
  const editor = useAdminSlotEditor(gyms);
  const { slotsState, isSavingSlotChange } = editor;

  return (
    <div className="flex flex-col gap-6">
      <AdminSlotQueryPanel
        query={editor.query}
        isSavingSlotChange={isSavingSlotChange}
      />

      <section className="rounded-xl border border-line bg-white p-4 sm:p-5">
        <h2 className="mb-4 text-[15px] font-bold text-foreground">
          시간대 슬롯
        </h2>

        {slotsState.status === "idle" ? (
          <AdminEmptyState
            title="아직 슬롯을 조회하지 않았습니다"
            description="체육관·종목·날짜를 선택하고 조회를 누르면 시간대별 슬롯이 표시됩니다."
          />
        ) : null}

        {slotsState.status === "loading" ? (
          <AdminLoadingRow message="페이지를 불러오는 중입니다." />
        ) : null}

        {slotsState.status === "error" ? (
          <p
            className="mt-3 rounded-xl border border-error/30 bg-error/10 px-5 py-3.5 text-[13.5px] font-semibold text-error"
            role="alert"
          >
            {slotsState.message}
          </p>
        ) : null}

        {slotsState.status === "ready" ? (
          slotsState.slots.length === 0 ? (
            <AdminEmptyState
              title="등록된 시간대가 없습니다"
              description="선택한 체육관·종목·날짜에는 관리 가능한 시간대 슬롯이 없습니다."
            />
          ) : (
            <>
              <AdminSlotBulkPanel
                bulk={editor.bulk}
                isSavingSlotChange={isSavingSlotChange}
              />
              <div className="mt-4">
                <AdminSlotTable
                  slots={slotsState.slots}
                  rows={editor.rows}
                  selection={editor.selection}
                  isSavingSlotChange={isSavingSlotChange}
                />
              </div>
            </>
          )
        ) : null}
      </section>
    </div>
  );
}
