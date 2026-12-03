"use client";

import Image from "next/image";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BookOpenText, Calculator, Filter, Heart, Plus, RotateCcw, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { PageHeading } from "@/components/page-heading";
import { ProfileIdentity } from "@/components/profile-identity";
import { useAcademicCatalog } from "@/components/academic-catalog-provider";
import { MobileFilterButton, MobileFilterDialog } from "@/components/mobile-filter-toolbar";
import { OwnerScopeTabs } from "@/components/owner-scope-tabs";
import type { City } from "@/lib/cities";
import { resolveSchoolFiltersForCity, useStudentPreference } from "@/lib/client-preferences";
import { filterMarketplaceListings } from "@/lib/marketplace-public";
import { marketplaceCategories, marketplaceConditions, marketplaceFormats, marketplaceLabels, marketplaceListingTypes, marketplacePriceLabel, marketplaceStatuses, type MarketplaceListing } from "@/lib/marketplace-types";
import { universitiesForCity } from "@/lib/universities";

const favoritesKey = "studenthub-marketplace-favorites-v1";
const emptyFilters = { q: "", listingType: "", category: "", university: "", faculty: "", subject: "", teacher: "", year: "", format: "", condition: "", status: "", minPrice: "", maxPrice: "", location: "", sort: "newest" };

export function MarketplaceExplorer({ city, initialItems }: { city: City; initialItems: MarketplaceListing[] }) {
  const catalog = useAcademicCatalog();
  const preference = useStudentPreference(catalog);
  const search = useSearchParams();
  const [favorites, setFavorites] = useState<string[]>([]);
  const filters = useMemo(() => {
    const values = { ...emptyFilters };
    const keys = Object.keys(values) as (keyof typeof values)[];
    const shared = keys.some(key => search.has(key)) || search.get("filters") === "all";
    for (const key of keys) values[key] = search.get(key) || emptyFilters[key];
    const scope = resolveSchoolFiltersForCity(preference, city.id, {
      university: values.university, faculty: values.faculty, studyYear: values.year,
      explicitUniversity: shared, explicitFaculty: shared, explicitStudyYear: shared,
    }, catalog);
    return { ...values, university: scope.universityId, faculty: scope.facultyId, year: scope.studyYear ? String(scope.studyYear) : "" };
  }, [catalog, city.id, preference, search]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [mine, setMine] = useState(false); const [sourceItems, setSourceItems] = useState(initialItems); const [scopeError, setScopeError] = useState(""); const [scopeLoading, setScopeLoading] = useState(false);
  useEffect(() => { try { setFavorites(JSON.parse(localStorage.getItem(favoritesKey) || "[]")); } catch { setFavorites([]); } }, []);

  const university = filters.university;
  const facultyOptions = catalog.faculties.filter((item) => item.universityId === university && item.active);
  useEffect(() => { if (!mine) { setScopeLoading(false); setSourceItems(initialItems); setScopeError(""); return; } let active = true; setScopeLoading(true); fetch(`/api/marketplace/listings?city=${city.id}&scope=mine`, { cache: "no-store" }).then(async (response) => ({ response, payload: await response.json().catch(() => ({})) })).then(({ response, payload }) => { if (!active) return; if (!response.ok) { setSourceItems([]); setScopeError(String(payload.message || "Vlastní inzeráty se nepodařilo načíst.")); } else { setSourceItems(payload.items || []); setScopeError(""); } }).catch(() => { if (active) { setScopeError("Vlastní inzeráty se nepodařilo načíst."); setSourceItems([]); } }).finally(() => active && setScopeLoading(false)); return () => { active = false; }; }, [city.id, initialItems, mine]);
  const items = useMemo(() => filterMarketplaceListings(sourceItems, { ...filters, year: filters.year ? Number(filters.year) : undefined, minPrice: filters.minPrice ? Number(filters.minPrice) : undefined, maxPrice: filters.maxPrice ? Number(filters.maxPrice) : undefined }, preference), [filters, preference, sourceItems]);
  function setFilterUrl(values: typeof emptyFilters) {
    const url = new URL(window.location.href);
    for (const key of Object.keys(values) as (keyof typeof values)[]) {
      if (values[key] && values[key] !== emptyFilters[key]) url.searchParams.set(key, values[key]);
      else url.searchParams.delete(key);
    }
    if (Object.keys(emptyFilters).some(key => url.searchParams.has(key))) url.searchParams.delete("filters");
    else url.searchParams.set("filters", "all");
    window.history.replaceState(null, "", url);
  }
  function change(key: keyof typeof filters, value: string) {
    setFilterUrl({ ...filters, [key]: value, ...(key === "university" ? { faculty: "" } : {}) });
  }
  function reset() { setFilterUrl(emptyFilters); }
  function toggleFavorite(id: string) { setFavorites((current) => { const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id]; localStorage.setItem(favoritesKey, JSON.stringify(next)); return next; }); }
  const activeFilters = Object.entries(filters).filter(([key, value]) => value && !(key === "sort" && value === "newest")).length;

  const filterControls = <div className="housing-filter-fields marketplace-filter-grid">
    <label><span>Typ</span><select value={filters.listingType} onChange={(event) => change("listingType", event.target.value)}><option value="">Vše</option>{marketplaceListingTypes.map((value) => <option key={value} value={value}>{marketplaceLabels.listingType[value]}</option>)}</select></label>
    <label><span>Kategorie</span><select value={filters.category} onChange={(event) => change("category", event.target.value)}><option value="">Vše</option>{marketplaceCategories.map((value) => <option key={value} value={value}>{marketplaceLabels.category[value]}</option>)}</select></label>
    <label><span>Univerzita</span><select value={filters.university} onChange={(event) => change("university", event.target.value)}><option value="">Všechny školy</option>{universitiesForCity(city.id, catalog).map((item) => <option key={item.id} value={item.id}>{item.shortName}</option>)}</select></label>
    <label><span>Fakulta</span><select value={filters.faculty} disabled={!university} onChange={(event) => change("faculty", event.target.value)}><option value="">Všechny fakulty</option>{facultyOptions.map((item) => <option key={item.id} value={item.id}>{item.shortName}</option>)}</select></label>
    <label><span>Předmět / kód</span><input value={filters.subject} onChange={(event) => change("subject", event.target.value)} /></label>
    <label><span>Vyučující</span><input value={filters.teacher} onChange={(event) => change("teacher", event.target.value)} /></label>
    <label><span>Ročník</span><select value={filters.year} onChange={(event) => change("year", event.target.value)}><option value="">Všechny</option>{[1, 2, 3, 4, 5, 6].map((value) => <option key={value} value={value}>{value}. ročník</option>)}</select></label>
    <label><span>Formát</span><select value={filters.format} onChange={(event) => change("format", event.target.value)}><option value="">Všechny</option>{marketplaceFormats.map((value) => <option key={value} value={value}>{marketplaceLabels.format[value]}</option>)}</select></label>
    <label><span>Stav předmětu</span><select value={filters.condition} onChange={(event) => change("condition", event.target.value)}><option value="">Všechny</option>{marketplaceConditions.map((value) => <option key={value} value={value}>{marketplaceLabels.condition[value]}</option>)}</select></label>
    <label><span>Dostupnost</span><select value={filters.status} onChange={(event) => change("status", event.target.value)}><option value="">Všechny</option>{marketplaceStatuses.map((value) => <option key={value} value={value}>{marketplaceLabels.status[value]}</option>)}</select></label>
    <label><span>Cena od</span><input type="number" min="0" value={filters.minPrice} onChange={(event) => change("minPrice", event.target.value)} /></label>
    <label><span>Cena do</span><input type="number" min="0" value={filters.maxPrice} onChange={(event) => change("maxPrice", event.target.value)} /></label>
    <label><span>Místo předání</span><input value={filters.location} onChange={(event) => change("location", event.target.value)} /></label>
  </div>;

  return <div className="page-stack marketplace-page">
    <PageHeading eyebrow={`Studium · ${city.name}`} title="Studentská burza" description="Učebnice, fyzická skripta, vlastní poznámky a studijní vybavení mezi studenty. StudentHub nezpracovává platby ani negarantuje obchod." actions={<Link className="button button-primary" href={`/${city.slug}/burza/novy`}><Plus size={18} />Vložit inzerát</Link>} />
    <OwnerScopeTabs mine={mine} onChange={setMine} />
    {scopeError && <div className="warning-state" role="status">{scopeError}{scopeError.includes("přihlaste") && <Link className="button button-primary" href={`/ucet/prihlaseni?next=${encodeURIComponent(`/${city.slug}/burza`)}`}>Přihlásit se</Link>}</div>}
    <div className="housing-layout marketplace-layout">
      <aside className="housing-filters-desktop marketplace-filter-sidebar">
        <h2><Filter size={17} />Filtry</h2>
        {filterControls}
        <button className="button button-secondary" type="button" onClick={reset}><RotateCcw size={16} />Vymazat filtry</button>
      </aside>
      <div className="marketplace-results">
        <section className="marketplace-toolbar">
          <label className="marketplace-search"><Search size={18} /><span className="sr-only">Hledat</span><input value={filters.q} onChange={(event) => change("q", event.target.value)} placeholder="Hledat učebnici, předmět nebo kód…" /></label>
          <MobileFilterButton className="housing-mobile-filter" open={filtersOpen} activeCount={activeFilters} onOpen={() => setFiltersOpen(true)} controlsId="marketplace-mobile-filters" />
          <label><span>Řazení</span><select value={filters.sort} onChange={(event) => change("sort", event.target.value)}><option value="newest">Nejnovější</option><option value="cheapest">Nejlevnější</option><option value="expensive">Nejdražší</option><option value="free">Zdarma</option><option value="relevant">Relevantní pro Moji školu</option></select></label>
        </section>
        <section aria-live="polite" aria-label="Inzeráty Studentské burzy">{scopeError ? null : scopeLoading ? <div className="loading-inline">Načítám vaše inzeráty…</div> : items.length === 0 ? <div className="empty-state marketplace-empty"><BookOpenText size={34} /><h2>{mine ? "Zatím nemáte vlastní inzerát" : initialItems.length ? "Žádný inzerát neodpovídá filtrům" : "Burza zatím čeká na první inzerát"}</h2><p>{mine ? "Vložte první inzerát a později jej zde upravte nebo změňte jeho stav." : initialItems.length ? "Zkuste filtry vymazat nebo upravit hledaný výraz." : "Máte učebnici, skripta nebo kalkulačku k předání? Přidejte první inzerát."}</p>{mine || !initialItems.length ? <Link className="button button-primary" href={`/${city.slug}/burza/novy`}>Vložit první inzerát</Link> : <button className="button button-secondary" onClick={reset}>Vymazat filtry</button>}</div> : <div className="marketplace-grid">{items.map((item) => {
          const school = catalog.universities.find((value) => value.id === item.universityId);
          const faculty = catalog.faculties.find((value) => value.id === item.facultyId);
          return <article className="marketplace-card" key={item.id}><Link href={mine ? `/${city.slug}/burza/sprava?id=${item.id}` : `/${city.slug}/burza/${item.id}`} className="marketplace-card-main">{item.photos[0] ? <span className="marketplace-photo"><Image src={item.photos[0].url} alt={`Fotografie: ${item.title}`} fill sizes="(max-width: 767px) 112px, 320px" unoptimized /></span> : <span className="marketplace-photo marketplace-placeholder">{item.category === "calculator_equipment" ? <Calculator size={30} /> : <BookOpenText size={30} />}</span>}<span className="marketplace-card-body"><span className="marketplace-badges"><b>{marketplaceLabels.listingType[item.listingType]}</b><i data-status={item.status}>{marketplaceLabels.status[item.status]}</i></span><h2>{item.title}</h2><ProfileIdentity author={item.author} compact /><strong className="marketplace-price">{marketplacePriceLabel(item)}</strong><p>{item.shortDescription}</p><small>{item.subjectName || marketplaceLabels.category[item.category]}{item.teacherName ? ` · ${item.teacherName}` : ""}</small><small>{faculty ? `${school?.shortName || item.universityId} · ${faculty.shortName}` : school?.shortName || city.name}{item.recommendedYear ? ` · ${item.recommendedYear}. ročník` : ""}</small><small>{marketplaceLabels.format[item.materialFormat]}{item.itemCondition ? ` · ${marketplaceLabels.condition[item.itemCondition]}` : ""}{item.handoffLocation ? ` · ${item.handoffLocation}` : ""}</small><small>{mine ? "Upravit a spravovat" : `Zveřejněno ${new Intl.DateTimeFormat("cs-CZ", { dateStyle: "medium", timeZone: "Europe/Prague" }).format(new Date(item.publishedAt))}`}</small></span></Link>{!mine && <button type="button" className={favorites.includes(item.id) ? "marketplace-favorite active" : "marketplace-favorite"} aria-pressed={favorites.includes(item.id)} aria-label={favorites.includes(item.id) ? "Odebrat z oblíbených" : "Uložit do oblíbených"} onClick={() => toggleFavorite(item.id)}><Heart size={19} fill={favorites.includes(item.id) ? "currentColor" : "none"} /></button>}</article>;
        })}</div>}</section>
      </div>
    </div>
    <MobileFilterDialog open={filtersOpen} activeCount={activeFilters} onClose={() => setFiltersOpen(false)} onReset={reset} controlsId="marketplace-mobile-filters" bodyClassName="marketplace-mobile-filter-body" applyLabel={`Zobrazit ${items.length} inzerátů`}>{filterControls}</MobileFilterDialog>
    <aside className="marketplace-disclaimer"><strong>Bez plateb přes StudentHub</strong><p>Domluva i předání probíhají mezi uživateli. Neposílejte zálohu neznámému člověku a u digitálních materiálů respektujte autorská práva a akademickou poctivost.</p></aside>
  </div>;
}
