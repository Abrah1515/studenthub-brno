"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Bell, BookOpen, BriefcaseBusiness, Building2, CalendarDays, Clock3, Home, MapPinned, Menu, MessageCircle, Monitor, Moon, Palette, Settings, ShoppingBag, Sun, Users, X } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";
import { calendarCityHref } from "@/lib/calendar-city-link";
import { listingDetailRoute } from "@/lib/platform-routing";
import { RouteLoading } from "@/components/route-loading";
import { createPortal } from "react-dom";
import { brand } from "@/lib/brand";
import type { City } from "@/lib/cities";
import { classNames } from "@/lib/format";
import type { AcademicCatalog } from "@/lib/types";
import { AcademicCatalogProvider, useAcademicCatalog } from "@/components/academic-catalog-provider";
import { SelectedStudyContext } from "@/components/selected-study-context";
import { calendarPreferenceRequestedEvent, useStudentPreference } from "@/lib/client-preferences";
import { useModalDialog } from "@/lib/use-modal-dialog";
import { PwaInstallButton } from "@/components/pwa-install";
import { InviteButton } from "@/components/invite-classmate";
import { openTutorialEvent, tutorialMenuEvent, tutorialResetUiEvent } from "@/lib/tutorial";
import { retryPendingWatcherItems } from "@/lib/watcher-client";
import { featureFlags } from "@/lib/feature-flags";
import { WatcherBadge } from "@/components/watcher-badge";
import { ChatBadge } from "@/components/chat-badge";
import { ChatDock } from "@/components/chat-dock";
import { BrandHorizontalLogo, BrandSymbol } from "@/components/brand-logo";
import { LegalLinks } from "@/components/legal-links";
import { FeatureTutorial } from "@/components/feature-tutorial";
import { CityProvider } from "@/components/city-context";
import { isCityModuleEnabled, type CityModule } from "@/lib/cities";

function navigationFor(city: City) {
  const citySlug = city.slug; const cityName = city.name;
  const cityBase = `/${citySlug}`;
  const item = (module: CityModule | null, href: string, label: string, short: string, icon: typeof Home, tourId: string) => ({ module, href, label, short, icon, tourId });
  return [
    item(null, cityBase, "Přehled", "Přehled", Home, "overview-navigation"),
    item("calendar", `${cityBase}/kalendar`, "Kalendář", "Termíny", CalendarDays, "calendar-navigation"),
    item("places", `${cityBase}/mam-volno`, "Mám volno", "Mám volno", Clock3, "break-navigation"),
    item("watcher", `${cityBase}/hlidac`, "Hlídač", "Hlídač", Bell, "watcher-navigation"),
    item("chat", `${cityBase}/chat`, "Chat", "Chat", MessageCircle, "chat-navigation"),
    item("places", `${cityBase}/mista`, `Místa – ${cityName}`, "Místa", MapPinned, "places-navigation"),
    item("community", `${cityBase}/komunita`, "Studentská komunita", "Komunita", MessageCircle, "community-navigation"),
    item("buddy", `${cityBase}/partak`, "Hledám parťáka", "Parťák", Users, "buddy-navigation"),
    item("jobs", `${cityBase}/brigady`, "Brigády", "Brigády", BriefcaseBusiness, "jobs-navigation"),
    ...(featureFlags.offersEnabled ? [item("offers", `${cityBase}/nabidky`, "Nabídky a slevy", "Slevy", CalendarDays, "offers-navigation")] : []),
    item("marketplace", `${cityBase}/burza`, "Studentská burza", "Burza", ShoppingBag, "marketplace-navigation"),
    item("housing", `${cityBase}/bydleni`, "Bydlení", "Bydlení", Building2, "housing-navigation"),
    item(null, `${cityBase}/odpocinek`, "Odpočinek", "Odpočinek", Palette, "rest-navigation"),
    item("settings", `${cityBase}/nastaveni`, "Moje škola a profil", "Profil", Settings, "settings-navigation"),
  ].filter((entry) => entry.module === null || isCityModuleEnabled(city, entry.module));
}
type Theme = "system" | "light" | "dark";
const themePreferenceChangedEvent = "studenthub-theme-preference-changed";
function applied(theme: Theme) { return theme === "system" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme; }
function applyTheme(theme: Theme) { const value = applied(theme); document.documentElement.dataset.theme = value; document.documentElement.dataset.themePreference = theme; document.querySelector('meta[name="theme-color"]')?.setAttribute("content", value === "dark" ? brand.colors.darkTheme : brand.colors.lightTheme); }
function useThemePreference() {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    const stored = localStorage.getItem("studenthub-theme") as Theme | null;
    const initial = stored && ["system", "light", "dark"].includes(stored) ? stored : "system";
    setTheme(initial);
    applyTheme(initial);
    const media = matchMedia("(prefers-color-scheme: dark)");
    const updateSystemTheme = () => (localStorage.getItem("studenthub-theme") || "system") === "system" && applyTheme("system");
    const syncPreference = (event: Event) => setTheme((event as CustomEvent<Theme>).detail);
    media.addEventListener("change", updateSystemTheme);
    window.addEventListener(themePreferenceChangedEvent, syncPreference);
    return () => { media.removeEventListener("change", updateSystemTheme); window.removeEventListener(themePreferenceChangedEvent, syncPreference); };
  }, []);
  const selectTheme = (value: Theme) => { setTheme(value); localStorage.setItem("studenthub-theme", value); applyTheme(value); window.dispatchEvent(new CustomEvent<Theme>(themePreferenceChangedEvent, { detail: value })); };
  return [theme, selectTheme] as const;
}

function Brand({ href, compact = false, tourId, editionName }: { href: string; compact?: boolean; tourId?: string; editionName: string }) { return <Link href={href} className="brand" aria-label={`${editionName} – přehled`} data-tour-id={tourId}>{compact ? <BrandSymbol priority /> : <BrandHorizontalLogo priority />}</Link>; }
function ThemeToggle() {
  const [theme, selectTheme] = useThemePreference();
  const options: Array<{ value: Theme; label: string; icon: typeof Monitor }> = [{ value: "system", label: "Podle zařízení", icon: Monitor }, { value: "light", label: "Světlý režim", icon: Sun }, { value: "dark", label: "Tmavý režim", icon: Moon }];
  return <div className="theme-switcher topbar-theme" role="radiogroup" aria-label="Barevný režim" data-tour-id="appearance-navigation-topbar">{options.map(({ value, label, icon: Icon }) => <button key={value} type="button" role="radio" className={theme === value ? "active" : ""} aria-checked={theme === value} aria-label={label} title={label} onClick={() => selectTheme(value)}><Icon size={17} /></button>)}</div>;
}
function ThemeSettings() {
  const [theme, selectTheme] = useThemePreference();
  const options: Array<{ value: Theme; label: string; icon: typeof Monitor }> = [{ value: "system", label: "Podle zařízení", icon: Monitor }, { value: "light", label: "Světlý režim", icon: Sun }, { value: "dark", label: "Tmavý režim", icon: Moon }];
  return <div className="theme-settings" role="radiogroup" aria-label="Nastavení vzhledu">{options.map(({ value, label, icon: Icon }) => <button key={value} type="button" role="radio" data-theme-option={value} className={theme === value ? "active" : ""} aria-checked={theme === value} onClick={() => selectTheme(value)}><Icon size={17} /><span>{label}</span></button>)}</div>;
}

function isActive(pathname: string, href: string) {
  const cityPrefix = href.match(/^\/[a-z0-9-]+/)?.[0] || "";
  const effectivePathname = cityPrefix && !pathname.startsWith(`${cityPrefix}/`) && pathname !== cityPrefix ? `${cityPrefix}${pathname}` : pathname;
  return effectivePathname === href || (["/komunita", "/chat", "/profil", "/odpocinek"].some((suffix) => href.endsWith(suffix)) && effectivePathname.startsWith(`${href}/`));
}
function CitySwitcher({ cities, pathname }: { cities: City[]; pathname: string }) {
  const catalog = useAcademicCatalog();
  const current = cities.find(city => pathname === `/${city.slug}` || pathname.startsWith(`/${city.slug}/`)) || cities[0];
  function switchTo(slug: string) {
    const target = cities.find(city => city.slug === slug);
    if (!target) return;
    const section = pathname.startsWith(`/${current.slug}/`) ? pathname.slice(current.slug.length + 1) : "";
    const path = `/${target.slug}${section}`;
    if (section !== "/kalendar") { window.location.assign(path); return; }
    window.location.assign(calendarCityHref(target, new URLSearchParams(window.location.search), catalog));
  }
  return <label className="city-switcher"><span>Město</span>
    <select aria-label="Změnit město" value={current?.slug || ""} onChange={event => switchTo(event.target.value)}>
      {cities.map(city => <option key={city.id} value={city.slug}>{city.name}</option>)}
    </select></label>;
}

type AuxiliaryNavigationVariant = "desktop" | "tablet" | "menu";
const auxiliaryTourIds = {
  desktop: { changeCity: "change-city-navigation-desktop", about: "about-navigation-desktop", install: "install-navigation-desktop", contact: "contact-navigation-desktop", admin: "admin-navigation-desktop" },
  tablet: { changeCity: "change-city-navigation-tablet", about: "about-navigation-tablet", install: "install-navigation-tablet", contact: "contact-navigation-tablet", admin: "admin-navigation-tablet" },
  menu: { changeCity: "change-city-navigation-menu", about: "about-navigation-menu", install: "install-navigation-menu", contact: "contact-navigation-menu", admin: "admin-navigation-menu" },
} satisfies Record<AuxiliaryNavigationVariant, Record<"changeCity" | "about" | "install" | "contact" | "admin", string>>;
function CalendarCitySelectionLink({ close, tourId }: { close?: () => void; tourId: string }) {
  const query = useSearchParams();
  const href = "/?" + new URLSearchParams({ calendar: query.toString() });
  return <Link href={href} onClick={close} data-tour-id={tourId}><MapPinned size={15} aria-hidden="true" /><span>Změnit město</span></Link>;
}

function AuxiliaryNavigation({ variant, close, returnFocus, className }: { variant: AuxiliaryNavigationVariant; close?: () => void; returnFocus?: () => HTMLElement | null; className?: string }) {
  const tourIds = auxiliaryTourIds[variant];
  const calendar = usePathname().endsWith("/kalendar");
  return <div className={classNames("sidebar-utility", className)}>
    <div className="sidebar-actions">
      <InviteButton primary onBeforeOpen={close} returnFocus={returnFocus} />
      <PwaInstallButton placement="action" onBeforeOpen={close} returnFocus={returnFocus} tourId={tourIds.install} />
    </div>
    <nav className="sidebar-helpers" aria-label="Pomocné odkazy">
    {calendar ? <Suspense fallback={null}><CalendarCitySelectionLink close={close} tourId={tourIds.changeCity} /></Suspense>
      : <Link href="/" onClick={close} data-tour-id={tourIds.changeCity}><MapPinned size={15} aria-hidden="true" /><span>Změnit město</span></Link>}
    <button type="button" onClick={() => { close?.(); window.dispatchEvent(new Event(openTutorialEvent)); }}><BookOpen size={15} aria-hidden="true" /><span>Návod</span></button>
    </nav>
    <nav className="sidebar-information" aria-label="Informační odkazy">
      <Link href="/o-projektu" onClick={close} data-tour-id={tourIds.about}>O projektu</Link>
      <Link href="/kontakt" onClick={close} data-tour-id={tourIds.contact}>Kontakt</Link>
      <Link className="sidebar-utility-admin" href="/admin" onClick={close} data-tour-id={tourIds.admin}>Administrace</Link>
    </nav>
  </div>;
}

type NavigationItem = ReturnType<typeof navigationFor>[number];
function PreferenceAwareNavLink({ item, pathname, cityRoot, close, compact = false, tourVariant }: { item: NavigationItem; pathname: string; cityRoot: string; close?: () => void; compact?: boolean; tourVariant?: "desktop" | "menu" | "bottom" }) {
  const catalog = useAcademicCatalog();
  const preference = useStudentPreference(catalog);
  const active = isActive(pathname, item.href);
  let href = item.href;
  if (item.href === `${cityRoot}/kalendar` && preference.cityId === cityRoot.slice(1) && (preference.universityId || preference.studyYear)) {
    const query = new URLSearchParams();
    if (preference.universityId) query.set("university", preference.universityId);
    if (preference.facultyId) query.set("faculty", preference.facultyId);
    if (preference.studyYear) query.set("year", String(preference.studyYear));
    href = `${item.href}?${query}`;
  }
  function navigate() {
    close?.();
    if (item.href === `${cityRoot}/kalendar` && preference.cityId === cityRoot.slice(1) && (preference.universityId || preference.studyYear)) {
      window.dispatchEvent(new CustomEvent(calendarPreferenceRequestedEvent, { detail: { universityId: preference.universityId || "", facultyId: preference.facultyId || "", studyYear: preference.studyYear || undefined } }));
    }
  }
  const Icon = item.icon;
  return <Link href={href} onClick={navigate} className={compact ? classNames(active && "active") : classNames("nav-link", active && "nav-link-active")} aria-current={active ? "page" : undefined} data-tour-id={tourVariant ? `${item.tourId}-${tourVariant}` : undefined}><Icon size={compact ? 20 : 19} aria-hidden="true" /><span>{compact ? item.short : item.label}</span>{item.href.endsWith("/hlidac") && <WatcherBadge />}{item.href.endsWith("/chat") && <ChatBadge compact={compact} />}</Link>;
}

function MobileMenu({ open, close, navigation, pathname, cityRoot, editionName, returnFocus, tourMode }: { open: boolean; close: () => void; navigation: ReturnType<typeof navigationFor>; pathname: string; cityRoot: string; editionName: string; returnFocus: () => HTMLElement | null; tourMode: boolean }) {
  const ref = useModalDialog<HTMLElement>(open && !tourMode, close);
  const phoneExtraPaths = new Set([`${cityRoot}/mam-volno`, `${cityRoot}/chat`, `${cityRoot}/bydleni`, `${cityRoot}/hlidac`, `${cityRoot}/odpocinek`, `${cityRoot}/nastaveni`]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className={classNames("mobile-menu-layer", tourMode && "tutorial-menu-open")} data-modal-layer>
      <button className="mobile-menu-backdrop" data-modal-layer aria-label="Zavřít nabídku" onClick={close} tabIndex={tourMode ? -1 : undefined} />
      <aside ref={ref} tabIndex={-1} className="mobile-menu-panel" aria-label="Mobilní nabídka" aria-hidden={tourMode || undefined} inert={tourMode || undefined} role={tourMode ? undefined : "dialog"} aria-modal={tourMode ? undefined : true} data-modal-layer>
        <div className="sidebar-head"><Brand href={cityRoot} editionName={editionName} /><button className="icon-button" data-autofocus={!tourMode || undefined} aria-label="Zavřít nabídku" onClick={close} tabIndex={tourMode ? -1 : undefined}><X size={20} /></button></div>
        <nav className="desktop-nav tablet-full-nav" aria-label="Hlavní navigace">{navigation.map((item) => <PreferenceAwareNavLink key={item.href} item={item} pathname={pathname} cityRoot={cityRoot} close={close} tourVariant="menu" />)}</nav>
        <nav className="phone-extra-nav" aria-label="Doplňkové funkce">
          {navigation.filter((item) => phoneExtraPaths.has(item.href)).map((item) => <PreferenceAwareNavLink key={item.href} item={item} pathname={pathname} cityRoot={cityRoot} close={close} tourVariant="menu" />)}
          <div className="mobile-theme-block" data-tour-id="appearance-navigation-menu"><strong>Nastavení vzhledu</strong><ThemeSettings /></div>
        </nav>
        <AuxiliaryNavigation variant="menu" close={close} returnFocus={returnFocus} className="phone-menu-extras" />
        <AuxiliaryNavigation variant="tablet" close={close} returnFocus={returnFocus} className="tablet-menu-extras" />
      </aside>
    </div>,
    document.body,
  );
}

export function SiteShell({ children, cities, catalog }: { children: React.ReactNode; cities: City[]; catalog: AcademicCatalog }) {
  useEffect(() => {
    retryPendingWatcherItems();
    window.addEventListener("online", retryPendingWatcherItems);
    return () => window.removeEventListener("online", retryPendingWatcherItems);
  }, []);
  const pathname = usePathname(); const [menuOpen, setMenuOpen] = useState(false); const [tourMenuOpen, setTourMenuOpen] = useState(false); const menuTriggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { const close = () => setMenuOpen(false); window.addEventListener("popstate", close); return () => window.removeEventListener("popstate", close); }, []);
  useEffect(() => { const update = (event: Event) => setTourMenuOpen(Boolean((event as CustomEvent<{ open?: boolean }>).detail?.open)); window.addEventListener(tutorialMenuEvent, update); return () => window.removeEventListener(tutorialMenuEvent, update); }, []);
  useEffect(() => { const reset = () => { setMenuOpen(false); setTourMenuOpen(false); }; window.addEventListener(tutorialResetUiEvent, reset); return () => window.removeEventListener(tutorialResetUiEvent, reset); }, []);
  // A listing may return 404. Wait for its visibility check before streaming the page.
  const content = listingDetailRoute(pathname) ? children : <Suspense key={pathname} fallback={<RouteLoading />}>{children}</Suspense>;
  if (pathname.startsWith("/admin")) return <AcademicCatalogProvider catalog={catalog}>{content}</AcademicCatalogProvider>;
  if (pathname === "/") return <AcademicCatalogProvider catalog={catalog}>{content}</AcademicCatalogProvider>;
  const currentCity = cities.find((city) => pathname === `/${city.slug}` || pathname.startsWith(`/${city.slug}/`)) || cities[0];
  const citySlug = currentCity?.slug || "brno";
  const cityRoot = `/${citySlug}`;
  const editionName = String(currentCity?.brandConfig.editionName || `StudentHub ${currentCity?.name || "Brno"}`);
  const navigation = navigationFor(currentCity || cities[0]);
  const hasModule = (suffix: string) => navigation.some((item) => item.href === `${cityRoot}/${suffix}`);
  const chatConversationOpen = new RegExp(`^${cityRoot}/chat/[^/]+`).test(pathname);
  return <AcademicCatalogProvider catalog={catalog}><CityProvider city={currentCity || cities[0]}><div className={classNames("app-shell", chatConversationOpen && "chat-route-active")}>
    <aside className="sidebar desktop-sidebar" aria-label="Postranní panel"><div className="sidebar-head"><div className="brand-context"><Brand href={cityRoot} editionName={editionName} tourId="brand-desktop" /><SelectedStudyContext /></div></div><nav className="desktop-nav" aria-label="Hlavní navigace">{navigation.map((item) => <PreferenceAwareNavLink key={item.href} item={item} pathname={pathname} cityRoot={cityRoot} tourVariant="desktop" />)}</nav><AuxiliaryNavigation variant="desktop" /></aside>
    <MobileMenu open={menuOpen || tourMenuOpen} close={() => { setMenuOpen(false); setTourMenuOpen(false); }} navigation={navigation} pathname={pathname} cityRoot={cityRoot} editionName={editionName} returnFocus={() => menuTriggerRef.current} tourMode={tourMenuOpen && !menuOpen} />
    {cities.length > 1 && <CitySwitcher cities={cities} pathname={pathname} />}
    <div className="main-column"><header className="topbar"><button ref={menuTriggerRef} className="icon-button mobile-only" aria-label="Otevřít nabídku" data-tour-id="menu-trigger" onClick={() => setMenuOpen(true)}><Menu size={20} /></button><div className="mobile-brand"><Brand href={cityRoot} editionName={editionName} compact tourId="brand-compact" /></div><div className="topbar-spacer" />{hasModule("chat") && <Link href={`${cityRoot}/chat`} className="icon-button mobile-chat-link" aria-label="Chat" data-tour-id="chat-navigation-compact"><MessageCircle size={23} aria-hidden="true" /><ChatBadge compact /></Link>}<ThemeToggle />{hasModule("burza") && <Link href={`${cityRoot}/burza`} className="button button-primary topbar-help" aria-label="Studentská burza" data-tour-id="marketplace-navigation-topbar"><ShoppingBag size={18} /><span>Burza</span></Link>}</header><main id="hlavni-obsah" className="content">{content}</main><footer className="footer"><LegalLinks includeCookieSettings /></footer></div>
    <nav className="bottom-nav" aria-label="Mobilní navigace">{navigation.filter((item) => [cityRoot, `${cityRoot}/kalendar`, `${cityRoot}/mista`, `${cityRoot}/komunita`, `${cityRoot}/brigady`].includes(item.href)).map((item) => <PreferenceAwareNavLink key={item.href} item={item} pathname={pathname} cityRoot={cityRoot} compact tourVariant="bottom" />)}</nav>{hasModule("partak") && <Link href={`${cityRoot}/partak`} className="floating-help" title="Hledám parťáka" aria-label="Hledám parťáka" data-tour-id="buddy-navigation-floating"><Users size={22} /><span>Hledám parťáka</span></Link>}{hasModule("chat") && !pathname.startsWith(`${cityRoot}/chat`) && <ChatDock />}
  </div><FeatureTutorial /></CityProvider></AcademicCatalogProvider>;
}
