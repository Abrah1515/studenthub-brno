import { expect, test } from "@playwright/test";

test("Přehled neopakuje nejbližší zkouškové období a nabízí přidání libovolného inzerátu", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00+01:00"));
  await page.addInitScript(() => {
    localStorage.setItem("studenthub-consent", JSON.stringify({ analytics: false, marketing: false }));
    localStorage.setItem("studenthub-preference-v4", JSON.stringify({
      version: 4, cityId: "brno", universityId: null, facultyId: null, studyYear: null, studyYearCycleStart: null, completed: true,
    }));
    localStorage.setItem("studenthub-tutorial-state", JSON.stringify({
      tutorialVersion: 3, introConfirmed: true, status: "completed", lastCompletedStep: "complete",
    }));
  });

  await page.goto("/brno?university=vut&faculty=vut-fit", { waitUntil: "domcontentloaded" });
  const featured = page.getByRole("region", { name: "Nejdůležitější přehled" });
  await expect(featured.getByRole("heading", { name: "Zkouškové období zimního semestru FIT VUT", exact: true })).toHaveCount(1);
  await expect(featured.getByRole("heading", { name: "Učebnice, technika a vybavení" })).toBeVisible();
  await expect(featured.getByRole("link", { name: "Přidat inzerát" })).toHaveAttribute("href", "/brno/burza/novy");
  await expect(featured.getByRole("link", { name: "Zobrazit kalendář" })).toHaveAttribute("href", "/brno/kalendar?university=vut&faculty=vut-fit");
});
