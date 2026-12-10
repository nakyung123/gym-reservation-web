import "server-only";
import { revalidateTag, unstable_cache } from "next/cache";
import type { GymRepository } from "@/lib/gym-repository";
import { gymRepository } from "@/lib/gym-repository-provider";

// 화면(Server Component) 전용 체육관 읽기 캐시.
//
// 체육관 정보는 관리자가 고칠 때만 바뀌는데, 사용자 화면(홈·시설 목록·상세·예약·마이페이지 등)이
// 페이지를 열 때마다 DB를 다시 읽고 있었다. 화면 읽기만 캐시해 페이지 이동 시 DB 왕복을 없앤다.
//
// - 저장소 선택은 그대로 gym-repository-provider(SSOT)를 거친다. 여기서는 감싸기만 한다.
// - Route Handler(예약 생성·결제 확정·슬롯 조회 등)의 검증용 조회는 캐시하지 않는다.
//   거기서는 계속 gymRepository를 써서 항상 DB 최신값으로 판단한다.
// - 관리자 시설 생성·수정 Route Handler가 성공하면 invalidateGymCache()로 즉시 만료시킨다.
// - 앱 밖에서 DB를 바꾸는 스크립트(seed, db:times 등)는 만료 신호를 못 보내므로,
//   GYM_CACHE_REVALIDATE_SECONDS 뒤에는 저절로 다시 읽게 한다.
export const GYM_CACHE_TAG = "gyms";
export const GYM_CACHE_REVALIDATE_SECONDS = 300;

const cacheOptions = {
  tags: [GYM_CACHE_TAG],
  revalidate: GYM_CACHE_REVALIDATE_SECONDS,
};

const listCached = unstable_cache(
  () => gymRepository.list(),
  ["gym-repository:list"],
  cacheOptions,
);

const findByIdCached = unstable_cache(
  (gymId: string) => gymRepository.findById(gymId),
  ["gym-repository:find-by-id"],
  cacheOptions,
);

export const cachedGymRepository: GymRepository = {
  list: () => listCached(),
  findById: (gymId) => findByIdCached(gymId),
};

// 관리자 시설 변경이 DB에 반영된 "뒤에" 호출한다.
// 다음 방문자가 옛 값을 한 번 더 보지 않도록 stale-while-revalidate("max") 대신 즉시 만료시킨다.
//
// 만료 실패를 throw하지 않는 이유: 이 시점엔 DB 쓰기가 이미 끝났다. 여기서 500을 주면
// 관리자는 실패로 알고 다시 시도하고(생성은 409 duplicate), 실제 데이터와 응답이 어긋난다.
// 대신 stderr에 남기고, 화면은 최대 GYM_CACHE_REVALIDATE_SECONDS 안에 저절로 최신값이 된다.
export function invalidateGymCache(): void {
  try {
    revalidateTag(GYM_CACHE_TAG, { expire: 0 });
  } catch (error) {
    console.error(
      `[gym-cache] 체육관 캐시 만료에 실패했습니다. 화면 반영이 최대 ${GYM_CACHE_REVALIDATE_SECONDS}초 늦어질 수 있습니다.`,
      error,
    );
  }
}
