import { expect, test } from "@playwright/test";
import { E2E_CHECKIN_GYM, E2E_GYM } from "./support/data";

test("시설 찾기: 목록에서 시설을 골라 상세로 들어간다", async ({
  page,
}) => {
  await page.goto("/gyms");
  await expect(page.getByRole("heading", { name: "시설 찾기" })).toBeVisible();
  await expect(page.getByRole("heading", { name: E2E_GYM.name })).toBeVisible();
  await expect(page.getByRole("heading", { name: E2E_CHECKIN_GYM.name })).toBeVisible();

  // 검색바: 체육관을 고른 뒤 '시설 검색'을 누르면 상세로 이동한다.
  await page.getByRole("button", { name: "체육관", exact: true }).click();
  await page.getByRole("option", { name: E2E_GYM.name }).click();
  await page.getByRole("button", { name: "시설 검색" }).click();

  await expect(page).toHaveURL(new RegExp(`/gyms/${E2E_GYM.id}`));
  await expect(page.getByRole("heading", { level: 1, name: E2E_GYM.name })).toBeVisible();
  await expect(page.getByText("배드민턴").filter({ visible: true }).first()).toBeVisible();
});
