// E2E 고정 데이터. e2e/seed.mjs 와 같은 값을 써야 한다(시설 ID·이름).
export const E2E_GYM = {
  id: "e2e-gym-reserve",
  name: "E2E 예약 체육관",
  region: "서울 E2E구",
} as const;

export const E2E_CHECKIN_GYM = {
  id: "e2e-gym-checkin",
  name: "E2E 체크인 체육관",
  region: "서울 E2E구",
} as const;

// 예약 흐름에서 고르는 시각. 내일 이 시각이라 취소 가능 기한(시작 2시간 전) 안이다.
export const RESERVE_TIME = "21:00";

// 관리자 페이지 1차 잠금(Basic Auth). CI env 와 같은 값.
export const ADMIN_PAGE_CREDENTIALS = {
  username: process.env.ADMIN_PAGE_USER ?? "e2e-admin",
  password: process.env.ADMIN_PAGE_PASSWORD ?? "e2e-admin-password",
};
