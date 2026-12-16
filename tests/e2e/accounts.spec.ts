import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("studenthub-consent", JSON.stringify({ analytics: false, marketing: false }));
    localStorage.setItem("studenthub-preference-v4", JSON.stringify({ version: 4, cityId: "brno", universityId: "vut", facultyId: "vut-fekt", studyYear: 2, studyYearCycleStart: 2026, completed: true }));
    localStorage.setItem("studenthub-tutorial-state", JSON.stringify({ tutorialVersion: 3, introConfirmed: true, status: "completed", lastCompletedStep: "complete" }));
  });
});

test("účet není nutný k prohlížení a veřejný adresář neodhaluje soukromé údaje", async ({ page, request }) => {
  await page.goto("/profily");
  await expect(page.getByRole("heading", { name: "Studentské profily" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Žádný odpovídající veřejný profil" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  expect((await request.get("/api/profiles")).status()).toBe(200);
  expect(JSON.stringify(await (await request.get("/api/profiles")).json())).not.toMatch(/email|phone|role|suspension_reason/i);
});

test("nastavení nabízí jen dokončený e-mailový účet s heslem a obnovou", async ({ page }) => {
  await page.goto("/nastaveni");
  await expect(page.getByRole("heading", { name: "Moje škola a profil" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Můj profil" })).toBeVisible();
  await expect(page.locator(".auth-card").getByRole("button", { name: "Přihlásit se e-mailem" }).last()).toBeVisible();
  await expect(page.getByRole("button", { name: /Google/i })).toHaveCount(0);
  await expect(page.getByText(/Google přihlášení/i)).toHaveCount(0);
  await page.getByRole("button", { name: "Vytvořit účet", exact: true }).click();
  await expect(page.getByLabel("Heslo")).toHaveAttribute("autocomplete", "new-password");
  await page.getByRole("button", { name: "Zapomenuté heslo?" }).click();
  await expect(page.getByRole("heading", { name: "Obnovit heslo" })).toBeVisible();
  await expect(page.locator('[role="dialog"][aria-modal="true"]')).toHaveCount(0);
});

test("přihlašovací tlačítko je na telefonu vidět bez posunu", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390");
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/ucet/prihlaseni");
  const submit = page.getByRole("button", { name: "Přihlásit se e-mailem", exact: true });
  await expect(submit).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Přihlásit se", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("registrace pravdivě zobrazí čekání, adresu a bezpečný resend s odpočtem", async ({ page }) => {
  await page.route("**/api/auth/signup", (route) => route.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ message: "Účet je založený a čeká na potvrzení e-mailu.", requiresEmailConfirmation: true, deliveryRequested: true }) }));
  await page.goto("/ucet/prihlaseni");
  await page.getByRole("button", { name: "Vytvořit účet", exact: true }).click();
  await page.getByLabel("E-mail").fill("nova.studentka@example.cz");
  await page.getByLabel("Heslo").fill("Bezpecne2026");
  await page.getByRole("button", { name: "Vytvořit účet e-mailem" }).last().click();
  await expect(page.getByText("Účet je založený a čeká na potvrzení e-mailu.")).toBeVisible();
  await expect(page.getByText("nova.studentka@example.cz")).toBeVisible();
  await expect(page.getByText(/Spam, Hromadné a Promo/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Poslat znovu za 60 s/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Změnit e-mailovou adresu" })).toBeVisible();
});

test("změnu hesla lze po výpadku spojení odeslat znovu", async ({ page }) => {
  let available = false;
  await page.route("**/api/auth/update-password", route => available
    ? route.fulfill({ json: { message: "Heslo bylo změněno.", next: "/brno/nastaveni" } })
    : route.abort("connectionreset"),
  );
  await page.goto("/ucet/obnova");
  await page.getByLabel("Nové heslo", { exact: true }).fill("NoveHeslo2026");
  await page.getByLabel("Nové heslo znovu", { exact: true }).fill("NoveHeslo2026");
  const submit = page.getByRole("button", { name: "Změnit heslo" });
  await submit.click();
  await expect(page.locator(".auth-card").getByRole("alert")).toContainText("Spojení se přerušilo");
  await expect(submit).toBeEnabled();
  available = true;
  await submit.click();
  await expect(page.getByText("Heslo bylo změněno.")).toBeVisible();
  await expect(page).toHaveURL(/\/brno\/nastaveni$/);
});

test("dokončený profil zobrazuje jen vlastní bezpečné ovládání a drží layout", async ({ page }) => {
  await page.route("**/api/profile", (route) => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ profile: { email: "owner@example.cz", username: "audit_student", displayName: "Audit Student", accountStatus: "active", cityId: "brno", universityId: "vut", facultyId: "vut-fekt", studyProgram: "Elektrotechnika", studyYear: 2, bio: "Student v Brně", interests: ["technika"], avatarUrl: null, profileVisibility: "public", showFaculty: true, showStudyProgram: true, showStudyYear: true, communityRulesAccepted: true, complete: true } }) }));
  await page.goto("/nastaveni#profil");
  await expect(page.getByText("owner@example.cz")).toBeVisible();
  await expect(page.getByLabel("Uživatelské jméno *")).toHaveValue("audit_student");
  await expect(page.getByRole("link", { name: "Zobrazit veřejný profil" })).toHaveAttribute("href", "/profil/audit_student");
  await expect(page.getByText(/service.role|SUPABASE_SERVICE_ROLE_KEY/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
});

test("auth endpointy validují vstup a odstraněné OAuth i OTP cesty neexistují", async ({ request }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop-1440");
  expect((await request.post("/api/auth/signup", { data: { email: "neni-email", password: "kratke" } })).status()).toBe(422);
  expect((await request.post("/api/auth/password", { data: { email: "neni-email", password: "kratke" } })).status()).toBe(422);
  expect((await request.post("/api/auth/google", { data: { next: "/nastaveni" } })).status()).toBe(404);
  expect((await request.post("/api/auth/resend", { data: { email: "neni-email" } })).status()).toBe(422);
  expect((await request.post("/api/auth/otp", { data: { email: "legacy@example.cz" } })).status()).toBe(404);
});

test("nepoužitelný potvrzovací odkaz zachová rozdělanou cestu a umožní vyžádat nový", async ({ page }) => {
  const next = "/brno/kalendar?view=community&scope=mine";
  let resendBody: unknown;
  await page.route("**/api/auth/resend", async (route) => {
    resendBody = route.request().postDataJSON();
    await route.fulfill({ json: { message: "Žádost o potvrzovací e-mail jsme přijali." } });
  });

  await page.goto(`/auth/callback?next=${encodeURIComponent(next)}`);
  expect(new URL(page.url()).searchParams.get("next")).toBe(next);
  const form = page.locator(".auth-card");
  await expect(form.getByRole("alert")).toContainText("Potvrzovací odkaz se nepodařilo použít");
  await form.getByLabel("E-mail").fill("studentka@example.cz");
  await form.getByRole("button", { name: "Poslat nový potvrzovací odkaz" }).click();
  await expect(form.getByRole("status")).toContainText("Žádost o potvrzovací e-mail jsme přijali");
  expect(resendBody).toEqual({ email: "studentka@example.cz", next });
});

test("nepoužitelný obnovovací odkaz otevře rovnou formulář pro nový odkaz", async ({ page }) => {
  await page.goto("/auth/callback?next=%2Fucet%2Fobnova");
  const form = page.locator(".auth-card");
  await expect(form.getByRole("alert")).toContainText("Odkaz pro obnovu hesla se nepodařilo použít");
  await expect(form.getByRole("button", { name: "Poslat obnovovací odkaz" })).toBeVisible();
  await expect(form.getByLabel("Heslo")).toHaveCount(0);
});
