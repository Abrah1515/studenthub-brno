import { expect, test, type Page } from "@playwright/test";

const sunday = new Date("2026-12-06T09:00:00Z");
async function calendar(page: Page, withPreference = false) {
  await page.addInitScript(preferred => {
    localStorage.setItem("studenthub-consent", JSON.stringify({ analytics: false, marketing: false }));
    if (preferred) localStorage.setItem("studenthub-preference-v4", JSON.stringify({
      version: 4, completed: true, cityId: "brno", universityId: "vut", facultyId: "vut-fekt", studyYear: 1, studyYearCycleStart: 2026,
    }));
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  }, withPreference);
  await page.clock.setFixedTime(sunday);
  const event = { id: "vikend", title: "Studentský festival", category: "Kultura", cityId: "brno", description: "Program pro studenty",
    venue: "Klub", startsAt: "2026-12-04T18:00:00Z", endsAt: "2026-12-06T18:00:00Z", isFree: true, attendanceMode: "in_person" };
  await page.route("**/api/community-events?*", route => route.fulfill({ json: { items: [
    event, { ...event, id: "placena", title: "Placená neděle", isFree: false },
    { ...event, id: "priste", title: "Koncert příští sobotu", startsAt: "2026-12-12T18:00:00Z", endsAt: null },
  ] } }));
}

test("výběr zdarma tento víkend přežije sdílení, jinou fakultu, historii a obnovení", async ({ page, browser, baseURL }, info) => {
  await calendar(page);
  await page.goto("/brno/kalendar?view=community");
  const mobile = info.project.name !== "desktop-1440";
  if (mobile) await page.getByRole("button", { name: /^Filtry/ }).click();
  await page.getByRole("combobox", { name: "Období" }).selectOption("weekend");
  await page.getByRole("combobox", { name: "Cena" }).selectOption("free");
  if (mobile) await page.getByRole("button", { name: /^Zobrazit .* akcí/ }).click();
  await expect(page.locator("article.community-event-card")).toHaveCount(1);
  await expect(page.getByRole("heading", { name: "Studentský festival" })).toBeVisible();
  await page.getByRole("button", { name: "Sdílet výběr" }).click();
  const url = await page.getByLabel("Odkaz ke zkopírování").inputValue();
  expect(new URL(url).searchParams.get("price")).toBe("free");
  expect(new URL(url).searchParams.get("time")).toBe("weekend");
  const recipient = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  try {
    const other = await recipient.newPage();
    await calendar(other, true);
    await other.goto(url);
    await expect(other.getByRole("combobox", { name: "Univerzita" })).toHaveValue("");
    await expect(other.locator("article.community-event-card")).toHaveCount(1);
    await other.reload();
    await expect(other.getByRole("heading", { name: "Studentský festival" })).toBeVisible();
    await other.getByRole("button", { name: "Resetovat filtry" }).click();
    await expect(other.locator("article.community-event-card")).toHaveCount(3);
    await other.goBack();
    await expect(other.getByRole("combobox", { name: "Cena" })).toHaveValue("free");
    await expect(other.locator("article.community-event-card")).toHaveCount(1);
    await other.goto("/brno/kalendar?view=community#vikend");
    await expect(other.getByRole("heading", { name: "Studentský festival" })).toBeVisible();
    await other.goto("/brno/kalendar?view=community");
    await expect(other.getByRole("combobox", { name: "Univerzita" })).toHaveValue("vut");
    await other.getByRole("combobox", { name: "Forma" }).selectOption("in_person");
    await other.getByRole("combobox", { name: "Kategorie" }).selectOption("Kultura");
    await other.getByRole("combobox", { name: "Řazení" }).selectOption("interest");
    const query = other.getByRole("textbox", { name: "Hledat akci" });
    await query.pressSequentially("festival");
    await expect(query).toHaveValue("festival");
    await other.getByRole("button", { name: "Sdílet výběr" }).click();
    const params = new URL(await other.getByLabel("Odkaz ke zkopírování").inputValue()).searchParams;
    expect(Object.fromEntries(params)).toMatchObject({
      view: "community", university: "vut", faculty: "vut-fekt", attendance: "in_person", category: "Kultura", sort: "interest", q: "festival",
    });
  } finally { await recipient.close(); }
});

test("stažený inzerát vede na další nabídky ve stejném městě", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("studenthub-consent", JSON.stringify({ analytics: false, marketing: false })));
  for (const [section, label] of [["/brno/burza", "Prohlédnout další inzeráty"], ["/praha/bydleni", "Prohlédnout další bydlení"]]) {
    const response = await page.goto(section + "/2b72d014-87c2-42b9-bbc2-b6d167240fea");
    expect(response?.status()).toBe(404);
    await expect(page.getByRole("heading", { name: "Tento inzerát už není dostupný" })).toBeVisible();
    const link = page.getByRole("link", { name: label });
    await expect(link).toHaveAttribute("href", section);
    await link.click();
    await expect(page).toHaveURL(url => url.pathname === section);
  }
});
