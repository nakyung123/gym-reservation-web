import { expect, test } from "@playwright/test";
import { E2E_GYM, RESERVE_TIME } from "./support/data";
import { createUser, kstParts, login, prisma } from "./support/fixtures";

// 화면에 보이는(펼쳐진 단계의) '선택완료' 버튼. 접힌 단계에도 같은 이름 버튼이 남아 있을 수 있다.
function visibleButton(page: import("@playwright/test").Page, name: string) {
  return page.getByRole("button", { name, exact: true }).filter({ visible: true });
}

test("예약 만들기 → 예약 상세에서 취소", async ({ page }) => {
  const user = await createUser();
  await login(page, user);

  const today = kstParts();
  const tomorrow = kstParts(new Date(Date.now() + 24 * 60 * 60 * 1000));

  await page.goto(`/reserve/${E2E_GYM.id}`);
  await expect(page.getByRole("heading", { level: 1, name: E2E_GYM.name })).toBeVisible();

  // 1. 종목
  await page.getByRole("button", { name: /배드민턴/ }).click();
  await visibleButton(page, "선택완료").click();

  // 2. 날짜·시간: 내일 21:00
  await page.getByRole("button", { name: "달력 조회하기" }).click();
  if (tomorrow.month !== today.month) {
    await page.getByRole("button", { name: "다음 달" }).click();
  }
  await page
    .getByRole("button", {
      name: `${tomorrow.year}년 ${tomorrow.month}월 ${tomorrow.day}일`,
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: `${RESERVE_TIME} - 예약 가능` }).click();
  await visibleButton(page, "선택완료").click();

  // 3. 인원(기본 1명)
  await visibleButton(page, "선택완료").click();

  // 4. 예약자 정보: 연락처
  const phone = page.locator("input[inputmode=numeric]").filter({ visible: true });
  await phone.fill("010-1234-5678");
  await visibleButton(page, "입력완료").click();

  // 5. 약관 전체 동의 → 결제 수단 단계가 열린다
  await page.getByRole("button", { name: "약관 전체 동의" }).click();
  await page.getByRole("button", { name: "카드결제" }).click();

  // 6. 예약하기(결제 꺼진 모드라 바로 확정된다)
  await page.getByRole("button", { name: "예약하기", exact: true }).click();
  await expect(page.getByText("예약 신청 완료")).toBeVisible();

  const created = await prisma.reservation.findFirstOrThrow({
    where: { userId: user.uid, gymId: E2E_GYM.id },
  });
  expect(created).toMatchObject({
    status: "reserved",
    sport: "배드민턴",
    date: tomorrow.date,
    time: RESERVE_TIME,
  });

  // 예약 상세에서 취소(예약 내역 목록은 마이페이지로 합쳐졌고, 취소는 상세 화면에서 한다)
  await page.goto(`/reservations/${created.id}/detail`);
  await page.getByRole("button", { name: "예약 취소", exact: true }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "예약 취소", exact: true })
    .click();
  await expect(page.getByText("예약 취소가 완료되었습니다.")).toBeVisible();

  await expect
    .poll(async () =>
      (await prisma.reservation.findUniqueOrThrow({ where: { id: created.id } })).status,
    )
    .toBe("cancelled");
});
