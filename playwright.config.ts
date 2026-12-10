import { defineConfig, devices } from "@playwright/test";

// E2E: 빌드한 앱(next start)을 띄우고 실제 브라우저로 사용자 흐름을 검증한다.
// 로그인은 Firebase Auth 에뮬레이터, DB는 E2E 전용 Postgres를 쓴다. 실행 방법은 e2e/README.md.
const PORT = Number(process.env.E2E_PORT ?? 3100);
const BASE_URL = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: "e2e",
  // 시나리오끼리 같은 DB·에뮬레이터를 쓰므로 순서대로 돌린다.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: { timeout: 15_000 },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]]
    : "list",
  use: {
    baseURL: BASE_URL,
    locale: "ko-KR",
    timezoneId: "Asia/Seoul",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npx next start -p ${PORT}`,
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
  },
});
