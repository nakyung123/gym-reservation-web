"use client";

import { AdminButtonSpinner } from "@/components/admin/admin-async-state";
import {
  ADMIN_CONTROL_CLASS,
  ADMIN_FIELD_LABEL_CLASS,
} from "@/components/admin/admin-ui";
import { Button } from "@/components/ui/app-button";
import { SelectMenu } from "@/components/ui/select-menu";
import type { AdminSlotEditor } from "@/hooks/use-admin-slot-editor";
import type { Sport } from "@/types/domain";

// 슬롯 관리 화면의 "조회 조건" 구역(체육관·종목·날짜 선택과 조회 버튼).

type AdminSlotQueryPanelProps = {
  query: AdminSlotEditor["query"];
  isSavingSlotChange: boolean;
};

export function AdminSlotQueryPanel({
  query,
  isSavingSlotChange,
}: AdminSlotQueryPanelProps) {
  const { gyms, selectedGym } = query;

  return (
    <section className="rounded-xl border border-line bg-white p-4 sm:p-5">
      <h2 className="mb-4 text-[15px] font-bold text-foreground">조회 조건</h2>
      <div className="grid gap-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className={ADMIN_FIELD_LABEL_CLASS}>체육관</span>
          <SelectMenu
            value={query.selectedGymId}
            options={gyms.map((gym) => ({
              value: gym.id,
              label: gym.name,
            }))}
            placeholder="체육관이 없습니다"
            ariaLabel="체육관"
            disabled={gyms.length === 0 || isSavingSlotChange}
            onChange={query.onGymChange}
            triggerClassName={ADMIN_CONTROL_CLASS}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <span className={ADMIN_FIELD_LABEL_CLASS}>종목</span>
          <SelectMenu
            value={query.selectedSport}
            options={
              selectedGym
                ? selectedGym.sports.map((sport) => ({
                    value: sport,
                    label: sport,
                  }))
                : []
            }
            placeholder="종목 없음"
            ariaLabel="종목"
            disabled={!selectedGym || isSavingSlotChange}
            onChange={(value) => query.onSportChange(value as Sport)}
            triggerClassName={ADMIN_CONTROL_CLASS}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor="slot-date" className={ADMIN_FIELD_LABEL_CLASS}>
            날짜
          </label>
          <input
            id="slot-date"
            type="date"
            value={query.selectedDate}
            onChange={(event) => query.onDateChange(event.target.value)}
            disabled={isSavingSlotChange}
            className={ADMIN_CONTROL_CLASS}
          />
        </div>
        <Button
          size="console"
          onClick={query.onQuery}
          disabled={!query.canQuery || query.isLoading}
        >
          {query.isLoading ? (
            <>
              <AdminButtonSpinner />
              조회 중
            </>
          ) : (
            "조회"
          )}
        </Button>
      </div>
      {isSavingSlotChange ? (
        <p className="mt-2 text-[13px] font-semibold text-warning">
          저장이 끝난 뒤 조회 조건을 변경할 수 있습니다.
        </p>
      ) : null}
    </section>
  );
}
