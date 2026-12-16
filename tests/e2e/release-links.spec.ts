import { test, expect, type Page } from "@playwright/test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const storePath = resolve(".data", process.env.LOCAL_STORE_FILE_NAME || "e2e-test-store.json");
const prefix = "release-pagination-test-";
async function store() {
  try { return JSON.parse(await readFile(storePath,"utf8")); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return {}; throw error; }
}

test("brigády zachovají ID přes stránky, filtr i sdílený odkaz na poslední nabídku", async ({ page, browser, baseURL }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile-390");
  if (!baseURL || !["127.0.0.1","localhost"].includes(new URL(baseURL).hostname)) throw new Error("Tento scénář vyžaduje místní testovací server.");
  const fixture = Array.from({length: 55}, (_,index) => ({
    id: prefix + String(index).padStart(3,"0"), title: "Testovací kurýr " + (index + 1), city_id:"brno",
    field:"Ostatní", work_type:"Brigáda", location:"Brno-střed", description:"Testovací nabídka",
    status:"approved", verification_status:"verified", is_demo:false, last_verified_at:"2026-11-12",
  }));
  const excluded = [
    { status: "archived" }, { status: "pending" }, { verification_status: "unverified" },
    { is_demo: true }, { expires_at: "2020-01-01T00:00:00Z" }, { city_id: "praha" },
  ].map((change, index) => ({ ...fixture[0], ...change, id: prefix + "excluded-" + index }));
  await mkdir(".data",{recursive:true});
  const before = await store();
  expect((before.jobs || []).some((job: {id:string}) => job.id.startsWith(prefix))).toBe(false);
  await writeFile(storePath,JSON.stringify({...before,jobs:[...(before.jobs || []),...fixture,...excluded]}),"utf8");
  try {
    await page.goto("/brno/brigady?q=testovaci+kuryr");
    await page.getByRole("button",{name:"Odmítnout volitelné"}).click();
    const cards = page.locator("article.job-card");
    await expect(cards).toHaveCount(24);
    const ids = await cards.evaluateAll(rows=>rows.map(row=>row.id));
    const next = page.getByRole("navigation",{name:"Stránky brigád"}).getByRole("button",{name:"Další"});
    await next.click(); await expect(page.getByText("Strana 2 z 3")).toBeVisible();
    ids.push(...await cards.evaluateAll(rows=>rows.map(row=>row.id)));
    await next.click(); await expect(cards).toHaveCount(7);
    ids.push(...await cards.evaluateAll(rows=>rows.map(row=>row.id)));
    expect(ids).toEqual(fixture.map(job=>job.id));
    await page.reload(); await expect(cards).toHaveCount(7);
    const last = fixture.at(-1)!;
    await page.goto("/brno/brigady#"+last.id);
    await expect(page.locator("[id='"+last.id+"']")).toBeInViewport();
    await expect(page.getByText("Strana 3 z 3")).toBeVisible();
    await disableSystemSharing(page);
    const card = page.locator("article").filter({ has: page.getByRole("heading", { name: last.title, exact: true }) });
    await card.getByRole("button", { name: "Sdílet", exact: true }).click();
    const shared = await card.getByLabel("Odkaz ke zkopírování").inputValue();
    const recipient = await browser.newContext();
    try {
      const secondPage = await recipient.newPage();
      await secondPage.goto(shared);
      await secondPage.getByRole("button", { name: "Odmítnout volitelné" }).click();
      await expect(secondPage.getByRole("heading", { name: last.title, exact: true })).toBeInViewport();
    } finally { await recipient.close(); }
    const after = await store();
    expect(after.jobs.filter((job: { id: string }) => job.id.startsWith(prefix))).toEqual([...fixture, ...excluded]);
  } finally {
    const current = await store();
    await writeFile(storePath,JSON.stringify({...current,jobs:(current.jobs || []).filter((job:{id:string}) => !job.id.startsWith(prefix))}),"utf8");
  }
});

test("příjemce otevře konkrétní místo a přečte si jeho detail bez polohy", async ({ page, browser }, info) => {
  test.skip(info.project.name !== "mobile-390");
  await page.goto("/brno/mista?q=knihovna");
  await page.getByRole("button", { name: "Odmítnout volitelné" }).click();
  const first = page.locator("article.place-card").first();
  const id = await first.getAttribute("id");
  await first.locator("button.place-card-main").click();
  await disableSystemSharing(page);
  await first.getByRole("button", { name: "Sdílet", exact: true }).click();
  const shared = await first.getByLabel("Odkaz ke zkopírování").inputValue();
  const recipient = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const other = await recipient.newPage();
    await other.goto(shared);
    await other.getByRole("button", { name: "Odmítnout volitelné" }).click();
    const card = other.locator("article[id='" + id + "']");
    await expect(card.locator(".place-card-main")).toHaveAttribute("aria-expanded", "true");
    await expect(card.getByRole("link", { name: "Navigovat" })).toBeVisible();
  } finally { await recipient.close(); }
});

test("odkaz mimo výřez mapy načte jednotlivý veřejný bod a rozliší zrušený odkaz", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop-1440");
  const id = "e461f63a-d9aa-4862-b538-6b18464c62ee";
  let visible = true;
  await page.route("**/api/places/map?*id=*", route => route.fulfill({
    status: visible ? 200 : 404, json: visible ? { item: {
      id, name: "Testovací pítko", category: "Pítka", categoryCode: "drinking_fountain",
      lat: 49.207, lng: 16.606, address: "Brno", note: "", lastVerifiedAt: "2026-11-12", hours: "",
    } } : { message: "Místo už není veřejné." },
  }));
  await page.goto("/brno/mista#" + id);
  await page.getByRole("button", { name: "Odmítnout volitelné" }).click();
  await expect(page.locator("article[id='" + id + "'] .place-card-main")).toHaveAttribute("aria-expanded", "true");
  visible = false;
  await page.reload();
  await expect(page.getByText("Sdílené místo už není veřejně dostupné.")).toBeVisible();
});

test("Hlídač při výpadku uloží volbu do zařízení a po návratu sítě ji doručí", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-390");
  const id = crypto.randomUUID();
  const event = {
    id, cityId: "brno", title: "Test doručení po připojení", category: "Kultura",
    startsAt: new Date(Date.now() + 86400000).toISOString(), isFree: true, sourceType: "community",
    venue: "Klub", description: "Testovací událost pro izolovaný kalendář.", currency: "CZK",
  };
  await page.route("**/api/community-events?*", route => route.fulfill({ json: { items: [event] } }));
  let disconnected = true;
  await page.route("**/api/watcher", route => disconnected && route.request().method() === "POST"
    ? route.abort("internetdisconnected") : route.continue());
  await page.goto("/brno/kalendar?view=community");
  await page.getByRole("button", { name: "Odmítnout volitelné" }).click();
  const card = page.locator("article[id='" + id + "']");
  await card.getByRole("button", { name: "Sledovat", exact: true }).click();
  await expect(card.getByRole("status")).toContainText("Po připojení");
  await page.reload();
  await expect(card.getByRole("button", { name: "Sleduji" })).toHaveAttribute("aria-pressed", "true");
  disconnected = false;
  const delivery = page.waitForResponse(r => r.url().endsWith("/api/watcher") && r.request().method() === "POST" && r.ok());
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await delivery;
  const state = await (await page.request.get("/api/watcher")).json();
  expect(state.items.filter((item: { targetId: string }) => item.targetId === id)).toEqual([
    expect.objectContaining({ watched: true }),
  ]);
});

test("Burza sdílí správný inzerát a veřejné čtení zachová archiv i expiraci", async ({ page, browser, request, baseURL }, info) => {
  test.skip(info.project.name !== "desktop-1440");
  if (!baseURL || !["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname)) throw new Error("Tento scénář vyžaduje místní server.");
  const now = new Date().toISOString();
  const published = {
    id: crypto.randomUUID(), city_id: "brno", title: "Testovací skripta", listing_type: "offer", category: "scripts",
    short_description: "Skripta ke zkoušce", description: "Testovací inzerát", price_mode: "free", price_scope: "item",
    material_format: "printed", status: "active", created_at: now, published_at: now, updated_at: now, handoff_method: "in_person",
  };
  const rows = [published, { ...published, id: crypto.randomUUID(), expires_at: "2020-01-01T00:00:00Z" },
    { ...published, id: crypto.randomUUID(), status: "archived" }, { ...published, id: crypto.randomUUID(), city_id: "praha" }];
  const ids = new Set(rows.map(row => row.id));
  const before = await store();
  await mkdir(".data", { recursive: true });
  await writeFile(storePath, JSON.stringify({ ...before, marketplace_listings: [...(before.marketplace_listings || []), ...rows] }));
  try {
    await page.goto("/brno/burza/" + published.id);
    await page.getByRole("button", { name: "Odmítnout volitelné" }).click();
    await disableSystemSharing(page);
    await page.getByRole("button", { name: "Sdílet", exact: true }).click();
    const shared = await page.getByLabel("Odkaz ke zkopírování").inputValue();
    const recipient = await browser.newContext();
    try {
      const other = await recipient.newPage();
      await other.goto(shared);
      await other.getByRole("button", { name: "Odmítnout volitelné" }).click();
      await expect(other.getByRole("heading", { name: published.title, exact: true })).toBeVisible();
    } finally { await recipient.close(); }
    for (const hidden of rows.slice(1)) expect((await request.get("/api/marketplace/listings/" + hidden.id)).status()).toBe(404);
    const after = await store();
    expect(after.marketplace_listings.filter((row: { id: string }) => ids.has(row.id))).toEqual(rows);
  } finally {
    const current = await store();
    await writeFile(storePath, JSON.stringify({ ...current, marketplace_listings: current.marketplace_listings.filter((row: { id: string }) => !ids.has(row.id)) }));
  }
});

async function disableSystemSharing(page: Page) {
  await page.evaluate(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  });
}

test("Burza zachová hledání i cenu při otevření odkazu studentem jiné fakulty", async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== "desktop-1440");
  await page.goto("/brno/burza");
  await page.getByRole("button", { name: "Odmítnout volitelné" }).click();
  await page.getByPlaceholder("Hledat učebnici, předmět nebo kód…").fill("matematika");
  await page.getByRole("spinbutton", { name: "Cena do" }).fill("350");
  const shared = page.url();
  const recipient = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
  try {
    await recipient.addInitScript(() => {
      localStorage.setItem("studenthub-consent", JSON.stringify({ analytics: false, marketing: false }));
      localStorage.setItem("studenthub-preference-v4", JSON.stringify({ version: 4, completed: true, cityId: "brno", universityId: "vut", facultyId: "vut-fekt", studyYear: 1, studyYearCycleStart: 2026 }));
    });
    const other = await recipient.newPage();
    await other.goto(shared);
    await expect(other.getByPlaceholder("Hledat učebnici, předmět nebo kód…")).toHaveValue("matematika");
    await expect(other.getByRole("spinbutton", { name: "Cena do" })).toHaveValue("350");
    await expect(other.getByRole("combobox", { name: "Univerzita" })).toHaveValue("");
    await other.reload();
    await expect(other.getByRole("spinbutton", { name: "Cena do" })).toHaveValue("350");
  } finally { await recipient.close(); }
});

test("dvě souběžné volby Hlídače se zachovají a druhá instalace je nevidí", async ({ playwright, baseURL }, info) => {
  test.skip(info.project.name !== "desktop-1440");
  if (!baseURL || !["127.0.0.1", "localhost"].includes(new URL(baseURL).hostname)) throw new Error("Tento scénář vyžaduje místní server.");
  const owner = await playwright.request.newContext({ baseURL });
  const other = await playwright.request.newContext({ baseURL });
  const targetId = crypto.randomUUID();
  const common = {
    targetType: "academic_event", targetId,
    snapshot: { title: "Test příznaků", start: new Date().toISOString(), url: "/brno/kalendar#" + targetId },
  };
  try {
    expect((await owner.get("/api/watcher")).ok()).toBe(true);
    const writes = await Promise.all([
      owner.post("/api/watcher", { data: { ...common, favorite: true } }),
      owner.post("/api/watcher", { data: { ...common, watched: true } }),
    ]);
    expect(writes.map(r => r.status())).toEqual([200, 200]);
    const reads = await Promise.all([owner.get("/api/watcher"), owner.get("/api/watcher")]);
    for (const response of reads) {
      expect(response.status()).toBe(200);
      const data = await response.json();
      expect(data.items.filter((item: { targetId: string }) => item.targetId === targetId)).toEqual([
        expect.objectContaining({ favorite: true, watched: true }),
      ]);
      expect(data.notifications.filter((item: { url: string }) => item.url === common.snapshot.url)).toHaveLength(1);
    }
    const separate = await (await other.get("/api/watcher")).json();
    expect(separate.items).toHaveLength(0);
    expect(separate.notifications).toHaveLength(0);
  } finally { await owner.dispose(); await other.dispose(); }
});

test("průvodce spuštěný z menu vrátí studenta na adresu s dotazem i kotvou", async ({ page }, info) => {
  test.skip(info.project.name !== "mobile-390");
  const route = "/brno/mista?q=knihovna#vysledky";
  await page.goto(route);
  await page.getByRole("button", { name: "Odmítnout volitelné" }).click();
  await page.getByRole("button", { name: "Otevřít nabídku" }).click();
  await page.getByRole("button", { name: "Návod", exact: true }).click();
  await expect(page).toHaveURL(/\/brno$/);
  const tour = page.getByTestId("guided-tutorial");
  await expect(tour).toHaveAttribute("data-tour-transitioning", "false");
  await tour.getByRole("button", { name: "Přeskočit" }).click();
  await expect(page).toHaveURL(url => url.pathname + url.search + url.hash === route);
});

test("sdílený termín otevře stejnou událost a export vrátí kalendář", async ({ page, browser, request }, info) => {
  test.skip(info.project.name !== "tablet-768");
  await page.goto("/brno/kalendar?ended=1&filters=all");
  await page.getByRole("button", { name: "Odmítnout volitelné" }).click();
  const event = page.locator("article[id]").filter({ has: page.getByRole("button", { name: "Sdílet", exact: true }) }).first();
  const id = await event.getAttribute("id");
  const title = await event.getByRole("heading").first().innerText();
  await disableSystemSharing(page);
  await event.getByRole("button", { name: "Sdílet", exact: true }).click();
  const url = await event.getByLabel("Odkaz ke zkopírování").inputValue();
  const ics = await event.getByRole("link", { name: "Stáhnout .ics" }).getAttribute("href");
  const response = await request.get(ics!);
  expect(response.ok()).toBe(true);
  expect(await response.text()).toContain("BEGIN:VEVENT");
  const recipient = await browser.newContext();
  try {
    const other = await recipient.newPage();
    await other.goto(url);
    await other.getByRole("button", { name: "Odmítnout volitelné" }).click();
    await expect(other.locator("article[id='" + id + "']").getByRole("heading", { name: title })).toBeVisible();
    expect(new URL(other.url()).hash).toBe("#" + id);
  } finally { await recipient.close(); }
});
