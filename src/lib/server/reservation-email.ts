import "server-only";
import { reservationDisplayNumber } from "@/components/reservation/reservation-ticket";
import { formatGymPrice } from "@/lib/gym-utils";
import { isEmailEnabled, sendEmail } from "@/lib/server/email-sender";
import { getAdminAuth } from "@/lib/server/firebase-admin";
import { prisma } from "@/lib/server/prisma-client";
import type { Reservation } from "@/types/domain";

// 고객에게 보내는 예약 메일(예약 확정 / 예약 취소·환불).
//
// best-effort: 예약 흐름의 부수효과라 실패해도 throw하지 않고 stderr에 남긴다(메일 주소·이름은 남기지 않는다).
// - 메일 기능이 꺼져 있으면(RESEND_API_KEY 없음) 아무것도 조회하지 않고 끝낸다.
// - 받는 주소는 Firebase 계정 이메일이다. 없으면(이메일 없이 가입한 카카오·네이버 계정 등) 건너뛴다.

export type ReservationEmailKind = "created" | "cancelled";

export type ReservationEmailInput = {
  kind: ReservationEmailKind;
  reservation: Reservation;
  gymName: string;
};

export type ReservationEmailOutcome =
  | "sent"
  | "disabled"
  | "no-recipient"
  | "failed";

type RefundInfo = { amount: number; refunded: boolean } | null;

// 사이트 주소(끝의 / 없음). 메일 속 링크와 sitemap·robots(src/app/sitemap.ts, robots.ts)가 같이 쓴다.
// APP_BASE_URL 을 먼저 쓰고, 비어 있으면 Vercel 운영 도메인, 둘 다 없으면 null.
export function appBaseUrl(): string | null {
  const explicit = process.env.APP_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  return vercel ? `https://${vercel}` : null;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

async function lookupRecipient(userId: string): Promise<string | null> {
  const user = await getAdminAuth().getUser(userId);
  return user.email?.trim() || null;
}

async function lookupRefund(reservationId: string): Promise<RefundInfo> {
  const payment = await prisma.payment.findUnique({
    where: { reservationId },
    select: { amount: true, status: true },
  });
  if (!payment) return null;
  return { amount: payment.amount, refunded: payment.status === "refunded" };
}

type Rendered = { subject: string; html: string; text: string };

export function renderReservationEmail(
  input: ReservationEmailInput,
  options: { baseUrl: string | null; refund: RefundInfo },
): Rendered {
  const { kind, reservation, gymName } = input;
  const number = reservationDisplayNumber(reservation);
  const when = `${reservation.date} ${reservation.time}`;
  const detailUrl = options.baseUrl
    ? `${options.baseUrl}/reservations/${encodeURIComponent(reservation.id)}/detail`
    : null;

  const rows: [string, string][] = [
    ["예약번호", number],
    ["시설", gymName],
    ["종목", reservation.sport],
    ["일시", when],
  ];

  let subject: string;
  let lead: string;
  const notes: string[] = [];

  if (kind === "created") {
    subject = `[서울체육예약] 예약이 확정되었습니다 (${when})`;
    lead = "예약이 확정되었습니다.";
    rows.push(["금액", formatGymPrice(reservation.price)]);
    notes.push(
      "이용 시작 30분 전부터 마이페이지 예약내역에서 체크인 QR을 열 수 있습니다.",
      "현장 직원에게 QR을 보여 주세요. QR은 30초마다 바뀌므로 캡처한 화면으로는 체크인할 수 없습니다.",
    );
  } else {
    subject = `[서울체육예약] 예약이 취소되었습니다 (${when})`;
    lead = "예약이 취소되었습니다.";
    if (options.refund) {
      rows.push([
        "환불",
        options.refund.refunded
          ? `${formatGymPrice(options.refund.amount)} 환불 완료`
          : `${formatGymPrice(options.refund.amount)} 환불 진행 중`,
      ]);
      notes.push("카드 환불은 카드사 사정에 따라 영업일 기준 3~5일이 걸릴 수 있습니다.");
    }
  }

  const text = [
    lead,
    "",
    ...rows.map(([label, value]) => `${label}: ${value}`),
    ...(notes.length ? ["", ...notes] : []),
    ...(detailUrl ? ["", `예약 상세: ${detailUrl}`] : []),
    "",
    "본 메일은 발신 전용입니다.",
  ].join("\n");

  const html = `<!doctype html>
<html lang="ko"><body style="margin:0;padding:24px;background:#f5f6f8;font-family:-apple-system,BlinkMacSystemFont,'Apple SD Gothic Neo','Malgun Gothic',sans-serif;color:#252525">
<div style="max-width:520px;margin:0 auto;background:#fff;border-radius:12px;padding:28px">
<p style="margin:0 0 4px;font-size:13px;color:#6b7280">서울체육예약</p>
<h1 style="margin:0 0 20px;font-size:20px">${escapeHtml(lead)}</h1>
<table style="width:100%;border-collapse:collapse;font-size:14px">
${rows
  .map(
    ([label, value]) =>
      `<tr><td style="padding:8px 0;color:#6b7280;width:88px">${escapeHtml(label)}</td><td style="padding:8px 0;font-weight:600">${escapeHtml(value)}</td></tr>`,
  )
  .join("\n")}
</table>
${notes.map((note) => `<p style="margin:16px 0 0;font-size:13px;color:#4b5563">${escapeHtml(note)}</p>`).join("\n")}
${detailUrl ? `<p style="margin:24px 0 0"><a href="${escapeHtml(detailUrl)}" style="display:inline-block;background:#1f2a5a;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-size:14px;font-weight:700">예약 상세 보기</a></p>` : ""}
<p style="margin:24px 0 0;font-size:12px;color:#9ca3af">본 메일은 발신 전용입니다.</p>
</div></body></html>`;

  return { subject, html, text };
}

export async function sendReservationEmail(
  input: ReservationEmailInput,
): Promise<ReservationEmailOutcome> {
  if (!isEmailEnabled()) return "disabled";
  const { kind, reservation } = input;

  try {
    const to = await lookupRecipient(reservation.userId);
    if (!to) return "no-recipient";
    const refund = kind === "cancelled" ? await lookupRefund(reservation.id) : null;
    const rendered = renderReservationEmail(input, { baseUrl: appBaseUrl(), refund });

    const result = await sendEmail({
      to,
      ...rendered,
      idempotencyKey: `reservation-${kind}/${reservation.id}`,
    });
    if (result.status === "failed") {
      console.error("[reservation-email] 발송 실패(예약 흐름엔 영향 없음)", {
        kind,
        reservationId: reservation.id,
        httpStatus: result.httpStatus,
        message: result.message,
      });
      return "failed";
    }
    return result.status === "sent" ? "sent" : "disabled";
  } catch (error) {
    console.error("[reservation-email] 준비 실패(예약 흐름엔 영향 없음)", {
      kind,
      reservationId: reservation.id,
      name: error instanceof Error ? error.name : typeof error,
    });
    return "failed";
  }
}
