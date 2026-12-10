import { markNoShowReservationsInDb } from "@/lib/server/db-reservation-repository";
import { reportServerError } from "@/lib/server/error-reporting";
import { safeEqualToken } from "@/lib/server/oauth/oauth-state";

export const dynamic = "force-dynamic";

// 미이용(노쇼) 정리 cron. 체크인 없이 체크인 마감(이용 종료 시각)이 지난 "예약 완료" 예약을 no_show로 바꾼다.
// 인증은 다른 cron과 같다: Vercel Cron이 Authorization: Bearer <CRON_SECRET>를 붙인다.
// Hobby 크론은 하루 한 번이라, 낮 동안은 목록 조회 API가 범위만큼 먼저 정리한다(no-show-sweep.ts).
export async function GET(request: Request): Promise<Response> {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    console.error("[cron no-show-sweep] CRON_SECRET 미설정");
    return Response.json(
      { ok: false, message: "CRON_SECRET이 설정되어 있지 않습니다." },
      { status: 500 },
    );
  }

  const authorization = request.headers.get("authorization") ?? "";
  if (!safeEqualToken(authorization, `Bearer ${secret}`)) {
    return Response.json({ ok: false, message: "unauthorized" }, { status: 401 });
  }

  try {
    const { markedCount } = await markNoShowReservationsInDb();
    return Response.json({ ok: true, markedCount });
  } catch (error) {
    console.error("[cron no-show-sweep] failed", {
      name: error instanceof Error ? error.name : typeof error,
    });
    reportServerError(error, "cron no-show-sweep");
    return Response.json(
      { ok: false, message: "미이용 정리 작업에 실패했습니다." },
      { status: 500 },
    );
  }
}
