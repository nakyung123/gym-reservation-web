"use client";

import { AdminButtonSpinner } from "@/components/admin/admin-async-state";
import {
  ADMIN_CONTROL_CLASS,
  ADMIN_FIELD_LABEL_CLASS,
} from "@/components/admin/admin-ui";
import { Button } from "@/components/ui/app-button";
import { SelectMenu } from "@/components/ui/select-menu";
import {
  ADMIN_SLOT_BULK_WEEK_PRESETS,
  type AdminSlotEditor,
  type BulkClosedMode,
} from "@/hooks/use-admin-slot-editor";
import {
  ADMIN_RESERVATION_SLOT_BULK_TARGET_LIMIT,
  ADMIN_SLOT_CAPACITY_MAX,
  ADMIN_SLOT_CAPACITY_MIN,
} from "@/lib/admin/admin-reservation-slot-policy";

// 슬롯 관리 화면의 "일괄 적용" 상자: 적용 날짜(추가·주 단위 빠른 추가·제거),
// 정원·마감 옵션, 적용 버튼, 검증·결과(성공·오류·충돌) 문구.

// 일괄 적용의 마감 옵션. SelectMenu(공용 드롭다운)에 그대로 넘긴다.
const BULK_CLOSED_MODE_OPTIONS: { value: BulkClosedMode; label: string }[] = [
  { value: "none", label: "변경 안 함" },
  { value: "close", label: "마감 적용" },
  { value: "open", label: "마감 해제" },
];

type AdminSlotBulkPanelProps = {
  bulk: AdminSlotEditor["bulk"];
  isSavingSlotChange: boolean;
};

export function AdminSlotBulkPanel({
  bulk,
  isSavingSlotChange,
}: AdminSlotBulkPanelProps) {
  const { saveState, selectedTimeCount } = bulk;

  return (
    <div className="mt-3 rounded-xl border border-accent/20 bg-accent-tint p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-[13.5px] font-semibold text-foreground">일괄 적용</p>
        <p className="text-[13px] font-semibold text-muted">
          선택된 시간 {selectedTimeCount}개
          {selectedTimeCount > 0
            ? ` · 적용 날짜 ${bulk.targetDates.length}개 · 대상 ${bulk.targetCount}건`
            : ""}
        </p>
      </div>
      <div className="mt-4 rounded-xl border border-line bg-white p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
          <div className="flex flex-col gap-1.5 text-[12.5px] font-bold text-foreground">
            추가 날짜
            <input
              type="date"
              value={bulk.dateInput}
              onChange={(event) => bulk.setDateInput(event.target.value)}
              disabled={isSavingSlotChange}
              className={ADMIN_CONTROL_CLASS}
            />
          </div>
          <Button
            variant="outline"
            size="console"
            onClick={bulk.onAddDate}
            disabled={isSavingSlotChange}
          >
            날짜 추가
          </Button>
        </div>
        {/* 운영자가 매주 같은 요일에 동일 정책을 반영하는 반복 작업을 줄이기 위한 프리셋.
            조회 날짜(selectedDate)에 7·14·21·28일을 더해 같은 헬퍼를 거쳐 추가한다. */}
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <span className="text-[13px] font-semibold text-muted">빠른 추가</span>
          {ADMIN_SLOT_BULK_WEEK_PRESETS.map((weeks) => (
            <button
              key={weeks}
              type="button"
              onClick={() => bulk.onAddWeekPreset(weeks)}
              disabled={isSavingSlotChange}
              className="inline-flex h-9 items-center rounded-md border border-line-strong bg-white px-3 text-[13px] font-bold text-foreground transition hover:border-accent hover:text-accent-strong disabled:cursor-not-allowed disabled:border-line disabled:text-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
            >
              +{weeks}주 같은 요일
            </button>
          ))}
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <span className="inline-flex h-7 items-center rounded-full border border-accent/20 bg-accent-tint px-3 text-[12.5px] font-bold tabular-nums text-accent-strong">
            조회 날짜 {bulk.selectedDate}
          </span>
          {bulk.additionalDates.map((date) => (
            <span
              key={date}
              className="inline-flex h-7 items-center gap-2 rounded-full border border-line bg-surface-2 px-3 text-[12.5px] font-bold tabular-nums text-foreground"
            >
              {date}
              <button
                type="button"
                onClick={() => bulk.onRemoveDate(date)}
                disabled={isSavingSlotChange}
                aria-label={`${date} 적용 날짜 제거`}
                className="rounded text-muted transition hover:text-error disabled:cursor-not-allowed disabled:text-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              >
                ×
              </button>
            </span>
          ))}
        </div>
        {bulk.dateNotice ? (
          <p
            className={`mt-2 text-[13px] font-semibold ${
              bulk.dateNotice.tone === "error" ? "text-error" : "text-success"
            }`}
            role={bulk.dateNotice.tone === "error" ? "alert" : "status"}
          >
            {bulk.dateNotice.message}
          </p>
        ) : null}
      </div>
      <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="flex flex-col gap-1.5 text-[12.5px] font-bold text-foreground">
          <label className="inline-flex items-center gap-2">
            <input
              type="checkbox"
              checked={bulk.capacityEnabled}
              onChange={(event) => bulk.setCapacityEnabled(event.target.checked)}
              disabled={isSavingSlotChange}
              className="size-4 rounded border-line-strong"
            />
            정원 변경
          </label>
          <input
            type="number"
            min={ADMIN_SLOT_CAPACITY_MIN}
            max={ADMIN_SLOT_CAPACITY_MAX}
            step={1}
            value={bulk.capacity}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value, 10);
              if (!Number.isFinite(parsed)) return;
              bulk.setCapacity(parsed);
            }}
            disabled={!bulk.capacityEnabled || isSavingSlotChange}
            className={`${ADMIN_CONTROL_CLASS} w-24 tabular-nums`}
          />
        </div>
        <div className="flex min-w-40 flex-col gap-1.5">
          <span className={ADMIN_FIELD_LABEL_CLASS}>마감</span>
          <SelectMenu
            value={bulk.closedMode}
            options={BULK_CLOSED_MODE_OPTIONS}
            placeholder="변경 안 함"
            ariaLabel="마감"
            disabled={isSavingSlotChange}
            onChange={(value) => bulk.setClosedMode(value as BulkClosedMode)}
            triggerClassName={ADMIN_CONTROL_CLASS}
          />
        </div>
        <button
          type="button"
          onClick={bulk.onApply}
          disabled={!bulk.canApply}
          className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-[19px] text-[15.5px] font-bold text-accent-ink transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
        >
          {saveState.status === "saving" ? (
            <span className="inline-flex items-center gap-2">
              <AdminButtonSpinner />
              적용 중
            </span>
          ) : (
            "일괄 적용"
          )}
        </button>
      </div>
      {selectedTimeCount === 0 ? (
        <p className="mt-2 text-[13px] text-muted">
          아래 표에서 일괄 적용할 시간을 선택하세요.
        </p>
      ) : null}
      {!bulk.hasChange && selectedTimeCount > 0 ? (
        <p className="mt-2 text-[13px] text-muted">
          정원 변경 또는 마감 옵션 중 하나를 선택하세요.
        </p>
      ) : null}
      {bulk.hasInvalidTargetDate ? (
        <p className="mt-2 text-[13px] font-semibold text-error" role="alert">
          적용 날짜는 YYYY-MM-DD 형식이어야 합니다.
        </p>
      ) : null}
      {!bulk.isCapacityValid ? (
        <p className="mt-2 text-[13px] font-semibold text-error" role="alert">
          정원은 {ADMIN_SLOT_CAPACITY_MIN}팀 이상 {ADMIN_SLOT_CAPACITY_MAX}
          팀 이하의 정수여야 합니다.
        </p>
      ) : null}
      {bulk.isOverLimit ? (
        <p className="mt-2 text-[13px] font-semibold text-error" role="alert">
          현재 대상 {bulk.targetCount}건 · 한 번에 최대{" "}
          {ADMIN_RESERVATION_SLOT_BULK_TARGET_LIMIT}건까지만 적용할 수 있습니다.
          날짜나 시간을 줄여 다시 시도해주세요.
        </p>
      ) : null}
      {saveState.status === "success" ? (
        <p className="mt-2 text-[13px] font-semibold text-success" role="status">
          {saveState.updatedCount}건이 반영되었습니다.
        </p>
      ) : null}
      {saveState.status === "error" ? (
        <p
          className="mt-2 rounded-xl border border-error/30 bg-error/10 px-4 py-3 text-[13px] font-semibold text-error"
          role="alert"
        >
          {saveState.message}
        </p>
      ) : null}
      {saveState.status === "conflict" ? (
        <div
          className="mt-2 rounded-xl border border-error/30 bg-error/10 p-4"
          role="alert"
        >
          <p className="text-[13px] font-semibold text-error">
            {saveState.message}
          </p>
          <ul className="mt-2 flex flex-col gap-1 text-[13px] text-error">
            {saveState.conflicts.map((conflict) => (
              <li key={`${conflict.date}_${conflict.time}`}>
                {conflict.date} {conflict.time} · 예약{" "}
                {conflict.reservedCount}건
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[13px] text-error">
            이번 일괄 변경은 적용되지 않았습니다. 충돌 시간을 제외하고 다시
            적용해주세요.
          </p>
        </div>
      ) : null}
    </div>
  );
}
