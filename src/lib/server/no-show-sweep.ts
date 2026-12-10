import "server-only";
import {
  markNoShowReservationsInDb,
  type MarkNoShowScope,
} from "@/lib/server/db-reservation-repository";

// 목록·요약 조회 직전에 부르는 미이용(노쇼) 정리.
//
// 조회 화면의 상태를 "지금" 기준으로 맞추려는 보조 장치다. 정리가 실패해도 조회 자체를 막지 않는다
// (사용자는 잠시 예전 상태를 볼 뿐이고, 하루 한 번 크론 /api/cron/no-show-sweep 가 다시 정리한다).
// 실패는 stderr에 남긴다. 크론에서는 이 함수가 아니라 markNoShowReservationsInDb를 직접 불러
// 실패를 실패로 응답한다.
export async function sweepNoShowsBeforeRead(
  scope: MarkNoShowScope,
  context: string,
): Promise<void> {
  try {
    await markNoShowReservationsInDb(scope);
  } catch (error) {
    console.error(`[no-show-sweep] ${context} 조회 전 미이용 정리 실패(조회는 계속)`, {
      name: error instanceof Error ? error.name : typeof error,
    });
  }
}
