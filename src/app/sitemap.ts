import type { MetadataRoute } from "next";
import { cachedGymRepository } from "@/lib/server/cached-gym-repository";
import { appBaseUrl } from "@/lib/server/reservation-email";

// 검색 엔진에 알려 줄 공개 화면 목록(/sitemap.xml).
// 로그인·예약·결제·관리자 화면은 넣지 않는다(robots.ts 가 막는다).
// 시설 목록은 DB 에서 읽고 1시간마다 다시 만든다. 사이트 주소를 모르면 빈 목록을 준다(주소 없는 항목은 쓸 수 없다).
export const revalidate = 3600;

const PUBLIC_PATHS = ["/", "/gyms", "/guide", "/about", "/notice", "/faq"];

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = appBaseUrl();
  if (!base) return [];

  const entries: MetadataRoute.Sitemap = PUBLIC_PATHS.map((path) => ({
    url: `${base}${path === "/" ? "" : path}`,
  }));

  try {
    const gyms = await cachedGymRepository.list();
    for (const gym of gyms) {
      entries.push({ url: `${base}/gyms/${encodeURIComponent(gym.id)}` });
    }
  } catch (error) {
    // 시설 목록을 못 읽어도 공개 화면 목록은 준다. 원인은 로그로 남긴다.
    console.error("[sitemap] 시설 목록 조회 실패", {
      name: error instanceof Error ? error.name : typeof error,
    });
  }

  return entries;
}
