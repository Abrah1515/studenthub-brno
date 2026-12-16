import { expect,test } from "@playwright/test";

test.beforeEach(async({page})=>{await page.addInitScript(()=>{localStorage.setItem("studenthub-consent",JSON.stringify({analytics:false,marketing:false}));localStorage.setItem("studenthub-preference-v4",JSON.stringify({version:4,cityId:"brno",universityId:"",facultyId:"",studyYear:null,studyYearCycleStart:null,completed:true}));localStorage.setItem("studenthub-tutorial-state",JSON.stringify({tutorialVersion:3,introConfirmed:true,status:"completed",lastCompletedStep:"complete"}))})});

async function openFilters(page:import("@playwright/test").Page){
  const button=page.locator("#hlavni-obsah").getByRole("button",{name:/^Filtry/}).first();
  if(await button.isVisible().catch(()=>false)){
    if(await button.getAttribute("aria-expanded")!=="true")await button.click();
    const dialog=page.getByRole("dialog",{name:"Filtry"});
    await expect(dialog).toBeVisible();
    return dialog;
  }
  return page.getByRole("region",{name:"Filtry míst"});
}

test("katalog nabízí všech 16 kategorií a komunitní filtry",async({page})=>{const response=await page.goto("/brno/mista");expect(response?.headers()["content-security-policy"]).toContain("https://tile.openstreetmap.org");const filters=await openFilters(page);await expect(filters).toBeVisible();const category=filters.locator("select").first();await expect(category.locator("option")).toHaveText(["Všechny","Restaurace","Kavárna","Hospoda a bar","Bistro a rychlé občerstvení","Menza","Knihovna","Studovna","Coworking","Veřejné toalety","Pítka","Sport a pohyb","Studentské služby","Poradenství a pomoc","Parky a zeleň","Lavičky a odpočinek","Ostatní"]);await expect(filters.getByLabel("Původ záznamu")).toBeVisible();await expect(filters.getByText("Aktuálně otevřeno",{exact:true})).toBeVisible();await expect(filters.getByText("Wi‑Fi",{exact:true})).toBeVisible();});

test("kolečko mění mapu bez posunu celé stránky",async({page},testInfo)=>{test.skip(testInfo.project.name==="mobile-390","Mobil používá dotykové pinch-zoom gesto, ne kolečko myši.");await page.goto("/brno/mista");const map=page.locator(".leaflet-host:visible").first();await expect(map).toBeVisible();await map.scrollIntoViewIfNeeded();const box=await map.boundingBox();expect(box).toBeTruthy();const before=await page.evaluate(()=>({scroll:window.scrollY,tiles:[...document.querySelectorAll<HTMLImageElement>(".leaflet-tile")].filter((image)=>image.offsetParent!==null).map((image)=>image.src).sort().join("|")}));if(box){await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.wheel(0,-620)}await expect.poll(async()=>page.evaluate(()=>[...document.querySelectorAll<HTMLImageElement>(".leaflet-tile")].filter((image)=>image.offsetParent!==null).map((image)=>image.src).sort().join("|"))).not.toBe(before.tiles);const afterScroll=await page.evaluate(()=>window.scrollY);expect(Math.abs(afterScroll-before.scroll)).toBeLessThanOrEqual(2);});

test("ověřený profil vyplní návrh, potvrdí mapu a odešle ho ke schválení",async({page})=>{await page.route("**/api/auth/me",(route)=>route.fulfill({status:200,contentType:"application/json",body:JSON.stringify({user:{id:"test",verified:true},profile:{complete:true}})}));let multipart="";let submissions=0;await page.route("**/api/place-suggestions",async(route)=>{if(route.request().method()!=="POST")return route.continue();submissions+=1;if(submissions===1)return route.abort("connectionreset");multipart=(await route.request().postDataBuffer())?.toString("utf8")||"";return route.fulfill({status:201,contentType:"application/json",body:JSON.stringify({id:"75111111-1111-4111-8111-111111111111",status:"pending",message:"Návrh je bezpečně uložený."})})});await page.goto("/brno/mista",{waitUntil:"domcontentloaded"});const suggest=page.locator('[data-testid="suggest-place"]:visible').first();await expect(suggest).toBeVisible();await suggest.click();const dialog=page.getByRole("dialog",{name:"Navrhnout nové místo"});await expect(dialog).toBeVisible();await expect(page.locator('[aria-modal="true"]')).toHaveCount(1);await dialog.getByLabel("Název *").fill("Nová studentská studovna");await dialog.getByLabel("Kategorie *").selectOption("study_room");await dialog.getByLabel("Bezpečný veřejný zdroj *").fill("https://example.com/studovna");await dialog.getByLabel("Popis *").fill("Veřejná studovna s pravidelnou otevírací dobou a klidným zázemím.");await dialog.getByLabel("Proč je místo užitečné studentům? *").fill("Nabízí klidné stoly blízko centra.");await dialog.getByLabel("Potvrzená veřejná adresa *").fill("Veveří 1, Brno");await dialog.getByLabel("Potvrzuji, že značka leží přesně u veřejného místa. *").check();await dialog.getByLabel(/Potvrzuji pravdivost údajů/).check();await dialog.getByLabel(/Potvrzuji, že mám právo zveřejnit/).check();const submit=dialog.getByRole("button",{name:"Odeslat ke schválení"});await submit.click();await expect(dialog.getByRole("alert")).toContainText("Spojení se přerušilo");await expect(dialog.getByLabel("Název *")).toHaveValue("Nová studentská studovna");await submit.click();await expect(dialog.getByRole("heading",{name:"Návrh je ve frontě"})).toBeVisible();expect(multipart).toContain("Nová studentská studovna");expect(multipart).toContain("study_room");expect(multipart).toContain("locationConfirmed");});

test("výpadek vyhledávání adres ponechá návrh a dovolí vyhledat znovu", async ({ page }) => {
  await page.route("**/api/auth/me", (route) => route.fulfill({
    json: { user: { id: "test", verified: true }, profile: { complete: true } },
  }));
  let requests = 0;
  await page.route("**/api/geocode?*", (route) => {
    requests += 1;
    return requests === 1 ? route.abort("connectionreset") : route.fulfill({
      json: { items: [{ id: "mock", label: "Veveří 1, Brno", latitude: 49.196, longitude: 16.601 }] },
    });
  });
  await page.goto("/brno/mista", { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="suggest-place"]:visible').first().click();
  const dialog = page.getByRole("dialog", { name: "Navrhnout nové místo" });
  await dialog.getByLabel("Název *").fill("Rozepsaná studovna");
  await dialog.getByLabel("Najít adresu").fill("Veveří 1");
  const search = dialog.getByRole("button", { name: "Vyhledat" });
  await search.click();
  await expect(dialog.getByRole("status")).toContainText("Vyhledávání adres je teď nedostupné");
  await expect(dialog.getByLabel("Název *")).toHaveValue("Rozepsaná studovna");
  await search.click();
  await dialog.getByRole("button", { name: "Veveří 1, Brno" }).click();
  await expect(dialog.getByLabel("Potvrzená veřejná adresa *")).toHaveValue("Veveří 1, Brno");
});
