"use client";

import {
  ADMIN_CONTROL_CLASS,
  AdminTable,
  AdminTd,
  AdminTr,
} from "@/components/admin/admin-ui";
import { Button } from "@/components/ui/app-button";
import type {
  AdminSlotEditor,
  RowDraft,
  RowSaveState,
} from "@/hooks/use-admin-slot-editor";
import {
  ADMIN_SLOT_CAPACITY_MAX,
  ADMIN_SLOT_CAPACITY_MIN,
  isValidAdminSlotCapacity,
} from "@/lib/admin/admin-reservation-slot-policy";
import type { ReservationSlotAvailability } from "@/types/domain";

// 슬롯 관리 화면의 시간대 표: 일괄 선택 체크박스, 행별 정원·마감 편집과 저장.

const STATUS_LABELS: Record<ReservationSlotAvailability["status"], string> = {
  available: "예약 가능",
  full: "마감 (정원)",
  closed: "마감 (관리자)",
};

const STATUS_BADGE_STYLES: Record<
  ReservationSlotAvailability["status"],
  string
> = {
  available: "bg-success/10 text-success border-success/30",
  full: "bg-warning/10 text-warning border-warning/30",
  closed: "bg-surface-2 text-foreground border-line-strong",
};

type AdminSlotTableProps = {
  slots: ReservationSlotAvailability[];
  rows: AdminSlotEditor["rows"];
  selection: AdminSlotEditor["selection"];
  isSavingSlotChange: boolean;
};

export function AdminSlotTable({
  slots,
  rows,
  selection,
  isSavingSlotChange,
}: AdminSlotTableProps) {
  return (
    <AdminTable
      minWidth="min-w-[860px]"
      columns={[
        {
          key: "select-all",
          width: "w-12",
          label: (
            <input
              type="checkbox"
              checked={selection.isAllSelected}
              onChange={(event) => selection.onToggleAll(event.target.checked)}
              disabled={isSavingSlotChange}
              aria-label="전체 선택"
              className="size-4 rounded border-line-strong"
            />
          ),
        },
        { label: "시간" },
        { label: "정원" },
        { label: "마감" },
        { label: "예약 / 잔여" },
        { label: "상태" },
        { label: "저장", align: "right" },
      ]}
    >
      {slots.map((slot) => (
        <AdminSlotRow
          key={slot.time}
          slot={slot}
          draft={
            rows.rowDrafts.get(slot.time) ?? {
              capacity: slot.capacity,
              isClosed: slot.isClosed,
            }
          }
          dirty={rows.isRowDirty(slot)}
          saveState={rows.rowSaveStates.get(slot.time)}
          // 다른 행이나 일괄 적용이 저장 중이면 이 행도 저장하지 않는다.
          otherSaveInProgress={rows.hasRowSaving || rows.isBulkSaving}
          selected={selection.selectedTimes.has(slot.time)}
          isSavingSlotChange={isSavingSlotChange}
          onToggle={(checked) => selection.onToggleRow(slot.time, checked)}
          onDraftChange={(partial) => rows.onDraftChange(slot.time, partial)}
          onSave={() => rows.onSaveRow(slot)}
        />
      ))}
    </AdminTable>
  );
}

type AdminSlotRowProps = {
  slot: ReservationSlotAvailability;
  draft: RowDraft;
  dirty: boolean;
  saveState: RowSaveState | undefined;
  otherSaveInProgress: boolean;
  selected: boolean;
  isSavingSlotChange: boolean;
  onToggle: (checked: boolean) => void;
  onDraftChange: (partial: Partial<RowDraft>) => void;
  onSave: () => void;
};

function AdminSlotRow({
  slot,
  draft,
  dirty,
  saveState,
  otherSaveInProgress,
  selected,
  isSavingSlotChange,
  onToggle,
  onDraftChange,
  onSave,
}: AdminSlotRowProps) {
  const isSaving = saveState?.status === "saving";
  const isSaveSuccess = saveState?.status === "success";
  const saveError = saveState?.status === "error" ? saveState.message : null;
  const rowCapacityIsValid = isValidAdminSlotCapacity(draft.capacity);
  const canSave = dirty && rowCapacityIsValid && !otherSaveInProgress && !isSaving;

  return (
    <AdminTr selected={isSaving} align="top">
      <AdminTd valign="top">
        <input
          type="checkbox"
          checked={selected}
          onChange={(event) => onToggle(event.target.checked)}
          disabled={isSavingSlotChange}
          aria-label={`${slot.time} 일괄 선택`}
          className="mt-1.5 size-4 rounded border-line-strong"
        />
      </AdminTd>
      <AdminTd valign="top" className="pt-4 font-semibold tabular-nums">
        {slot.time}
      </AdminTd>
      <AdminTd valign="top">
        <input
          type="number"
          min={ADMIN_SLOT_CAPACITY_MIN}
          max={ADMIN_SLOT_CAPACITY_MAX}
          step={1}
          value={draft.capacity}
          onChange={(event) => {
            const parsed = Number.parseInt(event.target.value, 10);
            if (!Number.isFinite(parsed)) return;
            onDraftChange({ capacity: parsed });
          }}
          disabled={isSavingSlotChange}
          className={`${ADMIN_CONTROL_CLASS} w-20 tabular-nums`}
        />
      </AdminTd>
      <AdminTd valign="top" className="pt-4">
        <label className="inline-flex items-center gap-2 text-[13px] text-muted">
          <input
            type="checkbox"
            checked={draft.isClosed}
            onChange={(event) => onDraftChange({ isClosed: event.target.checked })}
            disabled={isSavingSlotChange}
            className="size-4 rounded border-line-strong"
          />
          마감
        </label>
      </AdminTd>
      <AdminTd valign="top" className="pt-4 tabular-nums text-muted">
        {slot.reservedCount}팀 / 잔여 {slot.remaining}팀
      </AdminTd>
      <AdminTd valign="top" className="pt-3.5">
        <span
          className={`inline-flex h-6 items-center rounded-full border px-2 text-[11.5px] font-bold ${STATUS_BADGE_STYLES[slot.status]}`}
        >
          {STATUS_LABELS[slot.status]}
        </span>
      </AdminTd>
      <AdminTd valign="top" align="right">
        <div className="flex flex-col items-end gap-1">
          <Button size="xs" onClick={onSave} disabled={!canSave}>
            {isSaving ? "저장 중" : dirty ? "저장" : "변경 없음"}
          </Button>
          {isSaveSuccess ? (
            <p className="text-[12px] font-semibold text-success" role="status">
              저장 완료
            </p>
          ) : null}
          {saveError ? (
            <p
              className="text-right text-[12px] font-semibold text-error"
              role="alert"
            >
              {saveError}
            </p>
          ) : null}
          {!rowCapacityIsValid ? (
            <p
              className="text-right text-[12px] font-semibold text-error"
              role="alert"
            >
              정원은 1~999팀이어야 합니다.
            </p>
          ) : null}
        </div>
      </AdminTd>
    </AdminTr>
  );
}
