import { expect, test, type Page } from "@playwright/test";

async function prepareBreakPage(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("studenthub-consent", JSON.stringify({ analytics: false, marketing: false }));
    localStorage.setItem("studenthub-preference-v4", JSON.stringify({ version: 4, cityId: "brno", universityId: null, facultyId: null, studyYear: null, studyYearCycleStart: null, completed: true }));
    localStorage.setItem("studenthub-tutorial-state", JSON.stringify({ tutorialVersion: 3, introConfirmed: true, status: "completed", lastCompletedStep: "complete" }));
    Object.defineProperty(navigator, "share", {
      configurable: true, value: async (data: { url: string }) => sessionStorage.setItem("qa-break-shared", data.url),
    });
  });
}
test.beforeEach(async ({ page }) => prepareBreakPage(page));

test("naplánuje volno od aktuální polohy a dovolí bezpečně sdílet společný plán", async ({ page, context, browser }) => {
  await context.grantPermissions(["geolocation"]);
  await context.setGeolocation({ latitude: 49.2267, longitude: 16.5757, accuracy: 10 });
  await page.goto("/brno");
  await page.getByRole("link", { name: "Máš chvíli volna?" }).click();
  await expect(page.getByRole("heading", { name: "Mám volno", exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/brno\/mam-volno$/);
  await page.getByRole("button", { name: "Použít moji polohu" }).click();
  await expect(page.getByText(/Poloha připravena/)).toBeVisible();
  await page.getByRole("button", { name: "Chvíli studovat" }).click();
  await page.clock.setFixedTime(new Date(Date.now() + 10_000));
  await page.getByLabel("Kolik máš času?").fill("180");
  await page.getByRole("button", { name: "Najít, co stihnu" }).click();
  const myPlans = page.locator(".break-plan-card");
  await expect(myPlans.first()).toBeVisible();
  await expect(myPlans.first().getByText("Rezerva", { exact: true })).toBeVisible();
  await page.getByLabel("Sdílený výchozí bod").selectOption("place:place-vut-fekt-library");
  await page.locator(".break-share").getByRole("button", { name: "Pozvat spolužáka" }).click();
  const shared = await page.evaluate(() => sessionStorage.getItem("qa-break-shared"));
  expect(shared).toBeTruthy();
  const inviteUrl = new URL(shared!);
  expect(inviteUrl.pathname).toBe("/brno/mam-volno");
  expect(inviteUrl.searchParams.get("from")).toBe("place:place-vut-fekt-library");
  expect([...inviteUrl.searchParams.keys()]).toEqual(["from", "to", "until", "activity"]);
  expect(shared).not.toContain("49.2267");

  const guestContext = await browser.newContext({ viewport: page.viewportSize() || { width: 390, height: 844 } });
  try {
    const guest = await guestContext.newPage();
    await prepareBreakPage(guest);
    const oldInviteUrl = new URL(inviteUrl.href);
    oldInviteUrl.pathname = "/brno/mam-okno";
    await guest.goto(oldInviteUrl.href);
    await expect(guest).toHaveURL(inviteUrl.href);
    await expect(guest.getByRole("heading", { name: "Volno se spolužákem" })).toBeVisible();
    await guest.getByLabel("Odkud vyrážíš?").selectOption("place:place-vut-fekt-library");
    await guest.getByRole("button", { name: "Najít společný plán" }).click();
    const proposal = guest.locator(".break-plan-card").first();
    await expect(proposal).toBeVisible();
    await proposal.getByRole("button", { name: "Poslat návrh setkání" }).click();
    const meeting = await guest.evaluate(() => sessionStorage.getItem("qa-break-shared"));
    const meetingUrl = new URL(meeting!);
    expect(meetingUrl.pathname).toBe("/brno/mam-volno");
    expect([...meetingUrl.searchParams.keys()]).toEqual(["meet", "at", "until"]);
    await page.goto(meetingUrl.href);
  } finally {
    await guestContext.close();
  }
  await expect(page.getByRole("heading", { name: "Návrh setkání" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("funguje z vybraného veřejného místa a rozpozná chybějící typ míst", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
      value: (_success: unknown, failure: (error: { code: number }) => void) => failure({ code: 1 }),
    });
  });
  await page.goto("/brno/mam-volno");
  await page.getByRole("button", { name: "Použít moji polohu" }).click();
  await expect(page.getByText(/Polohu se nepodařilo zjistit/)).toBeVisible();
  await page.getByLabel("Odkud vyrážíš?").selectOption("place:place-vut-fekt-library");
  await page.getByRole("button", { name: "Dát si kávu" }).click();
  await page.getByRole("button", { name: "Najít, co stihnu" }).click();
  await expect(page.getByRole("heading", { name: "Tento typ místa teď v katalogu chybí" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Prohlédnout místa" })).toHaveAttribute("href", "/brno/mista");
  await expect(page.locator(".break-plan-card")).toHaveCount(0);
});
