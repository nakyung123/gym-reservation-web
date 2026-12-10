import { expect, test, type Browser, type Page } from "@playwright/test";
import { ADMIN_PAGE_CREDENTIALS, E2E_CHECKIN_GYM } from "./support/data";
import { showQrToCamera, attachFakeCamera } from "./support/fake-camera";
import {
  createUser,
  login,
  reservationStatus,
  seedCheckinReservation,
  type E2EUser,
} from "./support/fixtures";

// 고객 화면(마이페이지 QR)과 직원 화면(관리자 체크인)을 서로 다른 브라우저 컨텍스트로 띄운다.

async function openCustomerQr(browser: Browser, customer: E2EUser): Promise<Page> {
  const context = await browser.newContext();
  const page = await context.newPage();
  await login(page, customer, "/mypage");
  await page.goto("/mypage");
  await page.getByRole("button", { name: "QR코드 보기" }).click();
  await expect(page.getByRole("img", { name: "입장 QR 코드" })).toBeVisible();
  return page;
}

async function openAdminCheckin(browser: Browser, admin: E2EUser): Promise<Page> {
  const context = await browser.newContext({ httpCredentials: ADMIN_PAGE_CREDENTIALS });
  const page = await context.newPage();
  await attachFakeCamera(page);
  await login(page, admin, "/mypage");
  const response = await page.goto("/admin/checkin");
  try {
    await expect(page.getByRole("button", { name: "카메라 켜기" })).toBeVisible({
      timeout: 30_000,
    });
  } catch (error) {
    // CI 로그만으로 원인을 볼 수 있게 응답 코드와 화면 글자를 남긴다(예: Basic Auth rate limit 429, 권한 게이트).
    const text = (await page.locator("body").innerText().catch(() => "")).slice(0, 600);
    throw new Error(
      `관리자 체크인 화면이 열리지 않았습니다. status=${response?.status()} body=${text}`,
      { cause: error },
    );
  }
  return page;
}

test("QR 체크인: 고객 QR을 직원 카메라로 스캔하면 이용 완료가 된다", async ({ browser }) => {
  const customer = await createUser();
  const admin = await createUser({ admin: true });
  const reservation = await seedCheckinReservation(customer.uid, E2E_CHECKIN_GYM.id);

  const customerPage = await openCustomerQr(browser, customer);
  const adminPage = await openAdminCheckin(browser, admin);

  // QR은 30초마다 바뀌므로 스캔 직전에 가져온다.
  const svg = await customerPage
    .getByRole("img", { name: "입장 QR 코드" })
    .evaluate((element) => element.outerHTML);
  await showQrToCamera(adminPage, svg);
  await adminPage.getByRole("button", { name: "카메라 켜기" }).click();

  const result = adminPage.getByRole("status").filter({ hasText: "체크인 완료" });
  await expect(result).toBeVisible({ timeout: 20_000 });
  await expect(result).toContainText(E2E_CHECKIN_GYM.name);
  expect(await reservationStatus(reservation.id)).toBe("used");
});

test("코드 체크인: 고객 화면의 6자리 코드를 입력하면 이용 완료가 된다", async ({ browser }) => {
  const customer = await createUser();
  const admin = await createUser({ admin: true });
  const reservation = await seedCheckinReservation(customer.uid, E2E_CHECKIN_GYM.id);

  const customerPage = await openCustomerQr(browser, customer);
  const adminPage = await openAdminCheckin(browser, admin);

  // 잘못된 형식은 서버에 보내기 전에 막는다.
  const codeInput = adminPage.getByPlaceholder("123 456");
  await codeInput.fill("12");
  await adminPage.getByRole("button", { name: "체크인", exact: true }).click();
  await expect(adminPage.getByText("숫자 6자리를 입력해 주세요.")).toBeVisible();

  const code = (await customerPage.getByText(/^\d{3} \d{3}$/).textContent())?.trim() ?? "";
  expect(code).toMatch(/^\d{3} \d{3}$/);
  await codeInput.fill(code);
  await adminPage.getByRole("button", { name: "체크인", exact: true }).click();

  await expect(adminPage.getByRole("status").filter({ hasText: "체크인 완료" })).toBeVisible();
  expect(await reservationStatus(reservation.id)).toBe("used");

  // 같은 예약을 다시 체크인하면 중복 처리 없이 '이미 체크인된 예약'으로 알려준다.
  // 코드는 현재·직전 주기(최대 60초)까지 받으므로 방금 쓴 코드를 그대로 다시 보낸다.
  await codeInput.fill(code);
  await adminPage.getByRole("button", { name: "체크인", exact: true }).click();
  await expect(adminPage.getByRole("status").first()).toContainText(
    /이미 체크인된 예약|체크인 불가/,
  );
  expect(await reservationStatus(reservation.id)).toBe("used");
});
