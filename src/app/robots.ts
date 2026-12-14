import type { MetadataRoute } from "next";
import { appBaseUrl } from "@/lib/server/reservation-email";

// 검색 엔진 수집 규칙(/robots.txt). 공개 화면만 수집하게 하고,
// 로그인·회원·예약·결제·관리자 화면과 API 는 막는다. 사이트 주소를 알면 sitemap 위치를 알린다.
const DISALLOW = [
  "/admin",
  "/api/",
  "/auth/",
  "/login",
  "/signup",
  "/reset-password",
  "/verify-email",
  "/mypage",
  "/reserve",
  "/reservations",
];

export default function robots(): MetadataRoute.Robots {
  const base = appBaseUrl();
  return {
    rules: { userAgent: "*", allow: "/", disallow: DISALLOW },
    ...(base ? { sitemap: `${base}/sitemap.xml` } : {}),
  };
}
