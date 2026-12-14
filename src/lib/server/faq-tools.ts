import "server-only";
import type Anthropic from "@anthropic-ai/sdk";
import { listUserReservations } from "@/lib/server/db-reservation-repository";
import { gymRepository } from "@/lib/gym-repository-provider";
import {
  getReservationStartInstant,
  getUserReservationCancellationDeadline,
} from "@/lib/reservation-rules";
import { isReservationStatus, KO_WEEKDAYS, KST_OFFSET_MS } from "@/lib/domain-constants";
import type { ReservationStatus } from "@/types/domain";
// 예약 상태의 국문 이름은 화면과 같은 번역 파일을 기준으로 쓴다(봇은 한국어로만 답한다).
import koMessages from "../../../messages/ko.json";

// FAQ 안내봇이 쓰는 조회 전용 도구.
//
// 보안 핵심: **어떤 도구도 userId를 파라미터로 받지 않는다.** 대상 사용자는 서버가
// 검증된 ID 토큰에서 주입한다. 모델이 대상을 고를 수 없으므로, 프롬프트 인젝션이
// 성공하더라도 호출자 본인의 데이터 밖으로는 나갈 수 없다.
//
// 쓰기 도구는 의도적으로 없다. 예약 취소는 확인 단계가 있는 기존 화면에서만 한다.

/**
 * 한 번의 사용자 턴에서 허용하는 최대 도구 호출 수.
 *
 * 실사용은 예약 조회 1회면 끝나므로 2로 충분하다. 질문당 LLM 왕복이
 * 최대 (이 값 + 1)회이므로, 이 값이 곧 비용의 꼬리를 결정한다.
 * 모델이 루프를 돌며 비용을 태우는 것도 여기서 끊는다.
 */
export const MAX_TOOL_CALLS = 2;

/**
 * 도구 결과에서 다가오는 예약 수를 알리는 줄의 앞부분. faq-bot.ts 의 system "답 길이" 규칙이
 * 이 문구를 그대로 가리키므로 두 곳이 같은 상수를 쓴다.
 */
export const UPCOMING_COUNT_LABEL = "다가오는 예약(예약 완료이고 아직 시작 전)";

/** 봇이 한 번에 안내할 예약 수 상한. 응답이 길어져 비용·환각이 늘어나는 것을 막는다. */
const MAX_RESERVATIONS_IN_RESULT = 5;

export const FAQ_TOOLS: Anthropic.Tool[] = [
  {
    name: "get_my_reservations",
    description: [
      "로그인한 본인의 예약 내역을 조회한다.",
      "'내 예약 언제야', '예약 확인해줘', '취소할 수 있어?' 같은 본인 예약 관련 질문에만 사용한다.",
      "시설의 일반 정보(가격·운영시간)는 이 도구로 알 수 없다.",
    ].join(" "),
    input_schema: {
      type: "object",
      properties: {
        status: {
          type: "string",
          enum: ["reserved", "cancelled", "used", "no_show"],
          description:
            "특정 상태만 보려면 지정한다. 생략하면 최근 예약을 상태 구분 없이 가져온다. 보통 'reserved'로 다가오는 예약을 본다.",
        },
      },
      required: [],
    },
  },
];

export type FaqToolContext = {
  /** 검증된 ID 토큰에서 온 uid. 비로그인이면 null(도구를 아예 제공하지 않는다). */
  userId: string | null;
};

type ToolOutcome = { ok: true; text: string } | { ok: false; text: string };

// 모델이 넘긴 status는 신뢰하지 않는다. 도메인 상수로 좁혀 통과시킨다.
function isReservationStatusInput(value: unknown): value is ReservationStatus {
  return isReservationStatus(value);
}

type ToolReservation = Awaited<ReturnType<typeof listUserReservations>>[number];

const STATUS_LABELS: Record<ReservationStatus, string> = koMessages.Reservation.status;

// 요일을 붙여 넘긴다. 날짜만 주면 모델이 요일을 스스로 계산하다 틀렸다(2026-12-20 일요일을 "토" 로 씀).
// 예약 날짜 문자열("YYYY-MM-DD", 한국 날짜)에 요일을 붙인다.
// 형식이 다르거나 달력에 없는 날짜(2026-02-31 등)면 그대로 둔다. Date.UTC 는 없는 날짜를 다음 달로 넘긴다.
function withWeekday(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return date;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return date;
  }
  return `${date}(${KO_WEEKDAYS[parsed.getUTCDay()]})`;
}

// 시각을 한국 시간 "YYYY-MM-DD(요일) HH:mm" 으로 쓴다.
// toISOString() 은 UTC 라서, 07:00 예약의 마감(05:00)이 "전날 20:00Z" 로 넘어가
// 모델이 9시간 틀린 시각을 안내할 수 있었다.
function formatKstDateTime(instant: Date): string {
  const kst = new Date(instant.getTime() + KST_OFFSET_MS);
  const pad = (value: number) => String(value).padStart(2, "0");
  return (
    `${kst.getUTCFullYear()}-${pad(kst.getUTCMonth() + 1)}-${pad(kst.getUTCDate())}` +
    `(${KO_WEEKDAYS[kst.getUTCDay()]}) ${pad(kst.getUTCHours())}:${pad(kst.getUTCMinutes())}`
  );
}

// 예약 1건을 봇이 그대로 읽어줄 수 있는 짧은 문장으로 만든다.
// 결제/환불처럼 데모인 항목은 넣지 않는다(system 가드의 결제 정직성과 충돌 방지).
function describeReservation(reservation: ToolReservation, gymName: string): string {
  const parts = [
    `${withWeekday(reservation.date)} ${reservation.time}`,
    gymName,
    reservation.sport,
    `상태: ${STATUS_LABELS[reservation.status]}`,
  ];

  if (reservation.status === "reserved") {
    const deadline = getUserReservationCancellationDeadline(reservation);
    if (deadline) {
      parts.push(`취소 가능: ${formatKstDateTime(deadline)}까지`);
    }
  }

  return parts.join(" / ");
}

// 다가오는 예약(예약 완료 + 시작 전)을 시작이 가까운 순으로 먼저 두고, 나머지는 받은 순서(최근 생성순)를 지킨다.
// 받은 순서대로 앞의 몇 건만 자르면, 일찍 만들어 둔 다가오는 예약이 빠질 수 있었다.
// 다가오는 예약 수도 같이 돌려준다. 전체 건수만 주면 모델이 그것을 다가오는 예약 수로 읽었다.
function upcomingFirst(
  reservations: ToolReservation[],
  now: Date,
): { ordered: ToolReservation[]; upcomingCount: number } {
  const upcoming: { reservation: ToolReservation; start: number }[] = [];
  const rest: ToolReservation[] = [];
  for (const reservation of reservations) {
    const start = getReservationStartInstant(reservation.date, reservation.time);
    if (reservation.status === "reserved" && start && start.getTime() > now.getTime()) {
      upcoming.push({ reservation, start: start.getTime() });
    } else {
      rest.push(reservation);
    }
  }
  upcoming.sort((a, b) => a.start - b.start);
  return {
    ordered: [...upcoming.map((item) => item.reservation), ...rest],
    upcomingCount: upcoming.length,
  };
}

async function runGetMyReservations(
  input: unknown,
  context: FaqToolContext,
): Promise<ToolOutcome> {
  if (!context.userId) {
    // 비로그인 상태에서는 도구를 제공하지 않으므로 정상적으로는 도달하지 않는다.
    // 방어적으로 남겨 둔다 — 조용히 빈 배열을 주면 봇이 "예약이 없다"고 잘못 답한다.
    return {
      ok: false,
      text: "로그인하지 않은 사용자입니다. 예약 내역은 로그인 후 확인할 수 있다고 안내하세요.",
    };
  }

  const status =
    input && typeof input === "object" && "status" in input
      ? (input as { status?: unknown }).status
      : undefined;

  const statusFilter = isReservationStatusInput(status) ? status : undefined;
  const reservations = await listUserReservations(context.userId, {
    status: statusFilter,
  });

  // 모델은 오늘 날짜를 모른다. system 프롬프트에 넣으면 요청마다 달라져 캐시가 깨지므로 도구 결과에 넣는다.
  const now = new Date();
  const header = `조회 시각: ${formatKstDateTime(now)} (모든 시각은 한국 시간)`;

  if (reservations.length === 0) {
    return { ok: true, text: `${header}\n조회된 예약이 없습니다.` };
  }

  // 다가오는 예약 먼저, 상한만큼만. 시설명은 표시용이라 실패해도 id로 대체한다.
  const { ordered, upcomingCount } = upcomingFirst(reservations, now);
  const recent = ordered.slice(0, MAX_RESERVATIONS_IN_RESULT);
  const gymNames = new Map<string, string>();
  for (const reservation of recent) {
    if (gymNames.has(reservation.gymId)) continue;
    try {
      const gym = await gymRepository.findById(reservation.gymId);
      gymNames.set(reservation.gymId, gym?.name ?? reservation.gymId);
    } catch {
      gymNames.set(reservation.gymId, reservation.gymId);
    }
  }

  const lines = recent.map((reservation) =>
    describeReservation(
      reservation,
      gymNames.get(reservation.gymId) ?? reservation.gymId,
    ),
  );
  const omitted = reservations.length - recent.length;

  // 상태 조건이 예약 완료가 아니면(취소·이용 완료·미이용) 다가오는 예약은 결과에 들어오지 않는다.
  // 그때 "0건" 이라고 주면 실제로 있는 다가오는 예약을 없다고 답하게 되므로 알 수 없다고 쓴다.
  const countLine =
    statusFilter === undefined || statusFilter === "reserved"
      ? `${UPCOMING_COUNT_LABEL}: ${upcomingCount}건`
      : `다가오는 예약 수는 이 조회로 알 수 없습니다(상태 조건 '${STATUS_LABELS[statusFilter]}'로 조회함).`;
  const scope = statusFilter ? `상태가 '${STATUS_LABELS[statusFilter]}'인 예약` : "전체 예약";

  return {
    ok: true,
    text: [
      header,
      countLine,
      `${scope} ${reservations.length}건 중 ${recent.length}건을 보여 줍니다(다가오는 예약을 시작이 가까운 순으로 먼저, 그다음 나머지 예약을 최근에 만든 순으로):`,
      ...lines,
      omitted > 0
        ? `(나머지 ${omitted}건은 생략됨. 전체는 마이페이지에서 확인하도록 안내하세요.)`
        : "",
    ]
      .filter(Boolean)
      .join("\n"),
  };
}

/**
 * 모델이 요청한 도구를 실행하고 tool_result 블록을 만든다.
 *
 * 실패는 throw하지 않고 is_error로 돌려준다. 도구 하나가 실패했다고 대화 전체를
 * 끊으면 사용자는 아무 답도 못 받는다. 모델이 실패 사실을 알고 안내하게 한다.
 */
export async function runFaqTool(
  block: { id: string; name: string; input: unknown },
  context: FaqToolContext,
): Promise<Anthropic.ToolResultBlockParam> {
  let outcome: ToolOutcome;

  try {
    if (block.name === "get_my_reservations") {
      outcome = await runGetMyReservations(block.input, context);
    } else {
      outcome = {
        ok: false,
        text: `알 수 없는 도구입니다: ${block.name}`,
      };
    }
  } catch (error) {
    console.error("[faq-tools] 도구 실행 실패", block.name, error);
    outcome = {
      ok: false,
      text: "예약 정보를 조회하지 못했습니다. 사용자에게 잠시 후 다시 시도하거나 마이페이지에서 직접 확인하도록 안내하세요.",
    };
  }

  return {
    type: "tool_result",
    tool_use_id: block.id,
    content: outcome.text,
    ...(outcome.ok ? {} : { is_error: true }),
  };
}
