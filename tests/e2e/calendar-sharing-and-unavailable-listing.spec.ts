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

test("přepnutí města zachová komunitní víkend a cenu, nepřenese cizí fakultu", async ({ page }) => {
  await calendar(page);
  await page.goto("/brno/kalendar?view=community&price=free&time=weekend&university=vut&faculty=vut-fekt");
  const switcher = page.getByRole("combobox", { name: "Změnit město" });
  if (await switcher.isVisible()) await switcher.selectOption("praha");
  else {
    await page.getByRole("button", { name: "Otevřít nabídku" }).click();
    await page.getByRole("link", { name: "Změnit město" }).filter({ visible: true }).click();
    await page.getByRole("link", { name: "Otevřít StudentHub Praha" }).click();
  }
  await expect(page).toHaveURL(url => url.pathname === "/praha/kalendar" && url.searchParams.get("price") === "free"
    && url.searchParams.get("time") === "weekend" && !url.searchParams.has("university") && !url.searchParams.has("faculty"));
  await expect(page.getByRole("tab", { name: "Co se děje" })).toHaveAttribute("aria-selected", "true");
});

test("Moje při chybě přihlášení neukazuje veřejné akce a vrací na vlastní kalendář", async ({ page }) => {
  await calendar(page);
  await page.route("**/api/community-events?*scope=mine*", route => route.fulfill({ status: 401, json: {} }));
  await page.goto("/brno/kalendar?view=community");
  const card = page.locator("article.community-event-card");
  await expect(card.first()).toBeVisible();
  await page.getByRole("button", { name: "Moje", exact: true }).click();
  await expect(page.getByText("Pro zobrazení vlastních akcí se přihlaste.")).toBeVisible();
  await expect(card).toHaveCount(0);
  const login = page.locator(".community-events").getByRole("link", { name: "Přihlásit se", exact: true });
  await login.click();
  await expect(page).toHaveURL(url => url.pathname === "/ucet/prihlaseni" && url.searchParams.has("next"));
  const next = new URL(page.url()).searchParams.get("next");
  expect(next).toBe("/brno/kalendar?view=community&scope=mine");
  await page.unroute("**/api/community-events?*scope=mine*");
  await page.route("**/api/community-events?*scope=mine*", route => route.fulfill({ json: { items: [] } }));
  await page.goto(next!);
  await expect(page.getByRole("button", { name: "Moje", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("Nemáte žádnou vlastní akci")).toBeVisible();
});

test("výpadek zájmu zachová stav, opakování a obnovení načte potvrzenou volbu", async ({ page }) => {
  await calendar(page);
  let available = false;
  let interested = false;
  await page.route("**/api/community-events?*", route => route.fulfill({ json: { items: [{
    id: "interest-qa", title: "Test zájmu", description: "Testovací akce", category: "Kultura", venue: "Klub",
    startsAt: "2026-12-06T15:00:00Z", isFree: true, interested, interestCount: Number(interested),
  }] } }));
  await page.route("**/api/community-events/interest-qa/interest", route => {
    if (!available) return route.fulfill({ status: 503, json: {} });
    interested = route.request().postDataJSON().interested;
    return route.fulfill({ json: { interested, count: Number(interested), growth: Number(interested) } });
  });
  await page.goto("/brno/kalendar?view=community");
  const button = page.getByRole("button", { name: /Mám zájem/ });
  await button.click();
  await expect(page.locator("article.community-event-card").getByRole("alert")).toContainText("Změnu zájmu");
  await expect(button).toHaveAttribute("aria-pressed", "false");
  await expect(button).toContainText("0");
  available = true;
  await page.getByRole("button", { name: "Zkusit znovu" }).click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(button).toHaveAttribute("aria-pressed", "true");
  await expect(button).toContainText("1");
  available = false;
  await button.click();
  await expect(page.locator("article.community-event-card").getByRole("alert")).toContainText("Změnu zájmu");
  await expect(button).toHaveAttribute("aria-pressed", "true");
});
