"use client";

import { ShareItem } from "@/components/share-item";

import { zodResolver } from "@hookform/resolvers/zod";
import { BadgeCheck, CalendarPlus, ChevronDown, ExternalLink, Flag, ImagePlus, MapPin, Pencil, RotateCcw, Search, ShieldAlert, Ticket, Trash2, Users, X } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import type { CommunityEvent, CommunityEventCategory } from "@/lib/types";
import { useModalDialog } from "@/lib/use-modal-dialog";
import { SavedEventActions } from "@/components/saved-event-actions";
import { EventInterestButton } from "@/components/event-interest-button";
import { ProfileIdentity } from "@/components/profile-identity";
import { UserLoginForm } from "@/components/user-login-form";
import { LegalNotice } from "@/components/legal-links";
import { MobileFilterDialog, MobileFilterToolbar } from "@/components/mobile-filter-toolbar";
import { OwnerScopeTabs } from "@/components/owner-scope-tabs";
import { communityEventCategories } from "@/lib/community-event-categories";
import { includesFolded } from "@/lib/search";
import { universitiesForCity } from "@/lib/universities";
import { useAcademicCatalog } from "@/components/academic-catalog-provider";
import { resolveSchoolFiltersForCity, useStudentPreference } from "@/lib/client-preferences";

const categories: CommunityEventCategory[] = [...communityEventCategories];
const formSchema = z.object({ title: z.string().trim().min(4, "Doplňte název.").max(140), category: z.enum(communityEventCategories), startsAt: z.string().min(1, "Doplňte datum a čas."), endsAt: z.string().optional(), venue: z.string().trim().min(2, "Doplňte veřejné místo.").max(160), description: z.string().trim().min(20, "Popis musí mít alespoň 20 znaků.").max(2000), isFree: z.boolean(), priceAmount: z.string().optional(), eventUrl: z.string().refine((value) => !value || /^https:\/\//i.test(value), "Odkaz musí začínat https://."), publicVenueConsent: z.boolean().refine(Boolean, "Potvrďte veřejné místo."), company: z.string().max(0) }).superRefine((value, context) => { const start = new Date(value.startsAt).getTime(); const end = value.endsAt ? new Date(value.endsAt).getTime() : start; if (!Number.isFinite(start) || start <= Date.now()) context.addIssue({ code: "custom", path: ["startsAt"], message: "Začátek musí být v budoucnu." }); if (!Number.isFinite(end) || end < start || end > start + 7 * 86_400_000) context.addIssue({ code: "custom", path: ["endsAt"], message: "Konec musí být po začátku, nejvýše za 7 dní." }); if (!value.isFree && (!value.priceAmount || Number(value.priceAmount) < 0 || Number(value.priceAmount) > 100000)) context.addIssue({ code: "custom", path: ["priceAmount"], message: "U placené akce doplňte cenu." }); });
type FormValues = z.infer<typeof formSchema>;
const filterDefaults = { q: "", time: "all", price: "all", category: "", university: "", faculty: "", attendance: "", sort: "date" };
type Filters = typeof filterDefaults;
const filterKeys = Object.keys(filterDefaults) as (keyof Filters)[];
function choice(search: ReturnType<typeof useSearchParams>, name: string, values: readonly string[], fallback: string) {
  const value = search.get(name);
  return value && values.includes(value) ? value : fallback;
}
function filterHref(path: string, params: URLSearchParams, filters: Filters) {
  params.set("view", "community");
  params.delete("filters");
  for (const key of filterKeys) {
    if (filters[key] === filterDefaults[key]) params.delete(key);
    else params.set(key, filters[key]);
  }
  if (!filterKeys.some(key => params.has(key))) params.set("filters", "all");
  return `${path}?${params}`;
}
function subscribeToHash(update: () => void) {
  window.addEventListener("hashchange", update);
  window.addEventListener("popstate", update);
  return () => { window.removeEventListener("hashchange", update); window.removeEventListener("popstate", update); };
}

function formatVerified(value?: string) { return value ? new Intl.DateTimeFormat("cs-CZ", { dateStyle: "medium", timeZone: "Europe/Prague" }).format(new Date(value)) : "neuvedeno"; }
function localDateTime(date = new Date(Date.now() + 24 * 60 * 60 * 1000)) { const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000); return shifted.toISOString().slice(0, 16); }
const pragueDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Prague" });
function dayKey(value: Date) { return pragueDate.format(value); }
function CommunityDate({ start, end }: { start: string; end?: string }) {
  const [referenceTime] = useState(() => new Date());
  const starts = new Date(start); const ends = end ? new Date(end) : undefined; const today = dayKey(referenceTime); const tomorrow = dayKey(new Date(referenceTime.getTime() + 86_400_000)); const startDay = dayKey(starts); const near = startDay === today ? "Dnes" : startDay === tomorrow ? "Zítra" : "";
  const weekday = new Intl.DateTimeFormat("cs-CZ", { weekday: "long", timeZone: "Europe/Prague" }).format(starts); const day = new Intl.DateTimeFormat("cs-CZ", { day: "numeric", timeZone: "Europe/Prague" }).format(starts); const monthYear = new Intl.DateTimeFormat("cs-CZ", { month: "long", year: "numeric", timeZone: "Europe/Prague" }).format(starts); const clock = new Intl.DateTimeFormat("cs-CZ", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Prague" });
  const endText = ends ? startDay === dayKey(ends) ? `–${clock.format(ends)}` : `– ${new Intl.DateTimeFormat("cs-CZ", { weekday: "short", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Prague" }).format(ends)}` : "";
  return <time className="community-date-block" dateTime={start}>{near && <b>{near}</b>}<span>{weekday}</span><strong>{day}</strong><span>{monthYear}</span><small>{clock.format(starts)} {endText}</small></time>;
}

export function CommunityEventsExplorer({ initialItems, cityId }: { initialItems: CommunityEvent[]; cityId: string }) {
  const search = useSearchParams();
  const mine = search.get("scope") === "mine";
  return <EventScope key={`${cityId}:${mine}`} cityId={cityId} initialItems={mine ? [] : initialItems} mine={mine} />;
}

function EventScope({ initialItems, cityId, mine }: { initialItems: CommunityEvent[]; cityId: string; mine: boolean }) {
  const catalog = useAcademicCatalog();
  const preference = useStudentPreference(catalog);
  const search = useSearchParams();
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash, () => "");
  const explicitScope = Boolean(hash) || search.get("filters") === "all" || filterKeys.some(key => search.has(key));
  const { universityId, facultyId } = resolveSchoolFiltersForCity(preference, cityId, {
    university: search.get("university"), faculty: search.get("faculty"),
    explicitUniversity: explicitScope, explicitFaculty: explicitScope,
  }, catalog);
  const query = search.get("q") || "";
  const timeFilter = choice(search, "time", ["now", "today", "week", "weekend", "month"], "all");
  const priceFilter = choice(search, "price", ["free", "paid"], "all");
  const category = choice(search, "category", categories, "");
  const attendance = choice(search, "attendance", ["in_person", "online", "hybrid"], "");
  const sort = choice(search, "sort", ["interest", "growth"], "date");
  const filters = { q: query, time: timeFilter, price: priceFilter, category, university: universityId, faculty: facultyId, attendance, sort };
  const path = usePathname();
  const shareHref = filterHref(path, new URLSearchParams(), filters);
  function updateFilters(changes: Partial<Filters>, replace = false) {
    const href = filterHref(path, new URLSearchParams(window.location.search), { ...filters, ...changes });
    if (href === location.pathname + location.search + location.hash) return;
    if (replace) history.replaceState(null, "", href);
    else history.pushState(null, "", href);
  }
  const [items, setItems] = useState(initialItems);
  const [loadState, setLoadState] = useState<"loading" | "ready" | "login" | "error">("loading");
  const [attempt, setAttempt] = useState(0);
  function changeScope(next: boolean) {
    if (next === mine) return;
    const params = new URLSearchParams(location.search);
    if (next) params.set("scope", "mine");
    else params.delete("scope");
    history.pushState(null, "", `${path}?${params}`);
  }
  const loginReturn = `${path}?view=community&scope=mine`;
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [reporting, setReporting] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/community-events?city=${encodeURIComponent(cityId)}${mine ? "&scope=mine" : ""}`,
          { cache: "no-store", signal: controller.signal });
        if (controller.signal.aborted) return;
        if (mine && response.status === 401) { setLoadState("login"); return; }
        if (!response.ok) throw new Error();
        const payload = await response.json();
        if (!Array.isArray(payload.items)) throw new Error();
        if (!controller.signal.aborted) { setItems(payload.items); setLoadState("ready"); }
      } catch {
        if (!controller.signal.aborted) setLoadState("error");
      }
    }
    void load();
    return () => controller.abort();
  }, [cityId, mine, attempt]);
  async function removeOwnedEvent(id:string){if(!window.confirm("Opravdu chcete vlastní akci odstranit?"))return;const response=await fetch(`/api/community-events/${id}`,{method:"DELETE"});if(response.ok)setItems((current)=>current.filter((item)=>item.id!==id));else{const payload=await response.json().catch(()=>({}));setNotice(payload.message||"Akci se nepodařilo odstranit.")}}
  const filtered = useMemo(() => {
    const now = new Date();
    const today = dayKey(now);
    const sunday = new Date(`${today}T12:00:00Z`);
    sunday.setUTCDate(sunday.getUTCDate() + (7 - sunday.getUTCDay()) % 7);
    const saturday = new Date(sunday);
    saturday.setUTCDate(sunday.getUTCDate() - 1);
    const from = timeFilter === "weekend" ? dayKey(saturday) : today;
    const through = timeFilter === "today" ? today : timeFilter === "month" ? `${today.slice(0, 8)}31` : dayKey(sunday);
    return items.filter(item => {
      const starts = new Date(item.startsAt);
      const ends = new Date(item.endsAt || item.startsAt);
      const timeMatch = timeFilter === "all" || (timeFilter === "now" ? starts <= now && now <= ends
        : ends >= now && dayKey(ends) >= from && dayKey(starts) <= through);
      return timeMatch && includesFolded(`${item.title} ${item.description} ${item.venue} ${item.organizer || ""}`, query)
        && (!category || item.category === category) && (priceFilter === "all" || (priceFilter === "free") === item.isFree)
        && (!universityId || item.universityId === universityId) && (!facultyId || item.facultyId === facultyId)
        && (!attendance || item.attendanceMode === attendance);
    }).sort((a, b) => {
      const byDate = a.startsAt.localeCompare(b.startsAt);
      if (sort === "interest") return (b.interestCount || 0) - (a.interestCount || 0) || byDate;
      if (sort === "growth") return (b.interestLast24h || 0) - (a.interestLast24h || 0) || byDate;
      return byDate;
    });
  }, [attendance, category, facultyId, items, priceFilter, query, sort, timeFilter, universityId]);
  async function report(id: string, reason: string, detail: string) { const response = await fetch("/api/reports", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ targetType: "community_event", targetId: id, reason, detail, cityId }) }); const result = await response.json().catch(() => ({})); if (!response.ok) { setNotice(String(result.message || "Hlášení se nepodařilo odeslat.")); return; } setReporting(null); setNotice("Děkujeme. Hlášení jsme přijali k posouzení."); }
  const activeFilters = [query,timeFilter !== "all",priceFilter!=="all",category,universityId,facultyId,attendance,sort !== "date"].filter(Boolean).length;
  const resetFilters = () => updateFilters(filterDefaults);
   const filterControls = <>
     <label className="search-field"><span>Hledat akci</span><div><Search size={17} /><input value={query} onChange={(event)=>updateFilters({ q: event.target.value }, true)} placeholder="Název, místo, pořadatel…" /></div></label>
     <label><span>Období</span><div className="select-wrap"><select aria-label="Období" value={timeFilter} onChange={(event)=>updateFilters({ time: event.target.value })}><option value="all">Všechny nadcházející</option><option value="now">Probíhá právě teď</option><option value="today">Dnes</option><option value="week">Tento týden</option><option value="weekend">Tento víkend</option><option value="month">Tento měsíc</option></select><ChevronDown size={16} /></div></label>
     <label><span>Kategorie</span><div className="select-wrap"><select aria-label="Kategorie" value={category} onChange={(event)=>updateFilters({ category: event.target.value })}><option value="">Všechny kategorie</option>{categories.map((value)=><option key={value}>{value}</option>)}</select><ChevronDown size={16} /></div></label>
     <label><span>Univerzita</span><div className="select-wrap"><select aria-label="Univerzita" value={universityId} onChange={(event)=>updateFilters({ university: event.target.value, faculty: "" })}><option value="">Všechny školy</option>{universitiesForCity(cityId, catalog).map((item)=><option key={item.id} value={item.id}>{item.shortName}</option>)}</select><ChevronDown size={16} /></div></label>
     <label><span>Fakulta</span><div className="select-wrap"><select aria-label="Fakulta" value={facultyId} disabled={!universityId} onChange={(event)=>updateFilters({ faculty: event.target.value })}><option value="">Všechny fakulty</option>{catalog.faculties.filter((item)=>item.active&&item.universityId===universityId).map((item)=><option key={item.id} value={item.id}>{item.shortName}</option>)}</select><ChevronDown size={16} /></div></label>
     <label><span>Cena</span><div className="select-wrap"><select aria-label="Cena" value={priceFilter} onChange={(event)=>updateFilters({ price: event.target.value })}><option value="all">Zdarma i placené</option><option value="free">Zdarma</option><option value="paid">Placené / cena neuvedena</option></select><ChevronDown size={16} /></div></label>
     <label><span>Forma</span><div className="select-wrap"><select aria-label="Forma" value={attendance} onChange={(event)=>updateFilters({ attendance: event.target.value })}><option value="">Všechny formy</option><option value="in_person">Osobně</option><option value="online">Online</option><option value="hybrid">Hybridně</option></select><ChevronDown size={16} /></div></label>
     <label className="community-sort"><span>Řazení</span><div className="select-wrap"><select aria-label="Řazení" value={sort} onChange={(event) => updateFilters({ sort: event.target.value })}><option value="date">Podle data</option><option value="interest">Nejvíc zájmu</option><option value="growth">Právě roste</option></select><ChevronDown size={16} /></div></label>
     <div className="filter-actions"><button className="button button-secondary" type="button" onClick={resetFilters}><RotateCcw size={16} />Resetovat filtry</button></div>
   </>;
  return <div className="community-events">
    <div className="community-warning"><ShieldAlert size={19} /><p><strong>Rozlišujeme veřejné zdroje a komunitní příspěvky.</strong> Akce označené „Veřejný zdroj“ kontrolujeme proti webu pořadatele. Komunitní akce StudentHub předem neověřuje a lze je nahlásit.</p></div>
    <OwnerScopeTabs mine={mine} onChange={changeScope}/>
     <section className="filter-panel community-event-filters responsive-filter-desktop" aria-label="Filtry komunitních akcí">{filterControls}</section>
     <section className="community-toolbar" aria-label="Akce komunitního kalendáře"><MobileFilterToolbar open={filtersOpen} activeCount={activeFilters} onToggle={() => setFiltersOpen(true)} controlsId="community-events-mobile-filters" />{!mine && <ShareItem key={shareHref} label="Sdílet výběr" title="Výběr komunitních akcí" href={shareHref} />}<button className="button button-primary" data-tutorial="add-event" onClick={() => setFormOpen(true)}><CalendarPlus size={17} />Přidat akci</button></section>
    <MobileFilterDialog open={filtersOpen} activeCount={activeFilters} onClose={() => setFiltersOpen(false)} onReset={resetFilters} controlsId="community-events-mobile-filters" bodyClassName="community-events-mobile-filters" applyLabel={`Zobrazit ${filtered.length} akcí`}>{filterControls}</MobileFilterDialog>
    {notice && <div className="success-message" role="status">{notice}</div>}
    {loadState === "login" ? <div className="empty-state"><h2>Moje akce</h2><p>Pro zobrazení vlastních akcí se přihlaste.</p>
      <Link className="button button-primary" href={`/ucet/prihlaseni?next=${encodeURIComponent(loginReturn)}`}>Přihlásit se</Link></div>
    : loadState === "error" ? <div className="error-state" role="alert">Akce se teď nepodařilo načíst.{" "}
      <button type="button" className="button button-secondary" onClick={() => { setLoadState("loading"); setAttempt(n => n + 1); }}>Zkusit znovu</button></div>
    : loadState === "loading" && (mine || !items.length) ? <p role="status">Načítám akce…</p> : <>
    <div className="result-count"><strong>{filtered.length}</strong> aktuálních akcí</div>
    <section className="community-event-grid" aria-live="polite">{filtered.length === 0 ? <div className="empty-state"><CalendarPlus size={28} /><h2>{mine?"Nemáte žádnou vlastní akci":"Žádná aktuální akce neodpovídá filtrům"}</h2><p>{mine?"Přidejte akci a její stav i správu najdete zde.":"Zrušte některý filtr nebo přidejte veřejnou studentskou akci."}</p></div> : filtered.map((item) => { const publicSource = item.sourceType === "external"; const primaryUrl = publicSource ? item.sourceUrl || item.eventUrl : item.eventUrl; const priceLabel = item.isFree ? "Zdarma" : item.priceAmount == null ? "Cena dle pořadatele" : `${item.priceAmount.toLocaleString("cs-CZ")} Kč`; const popular = (item.interestCount || 0) >= 12; const growing = (item.interestLast24h || 0) >= 5 && (item.interestLast24h || 0) / Math.max(1, item.interestCount || 0) >= .25; return <article className="community-event-card" key={item.id} id={item.id}>{item.imageUrl && <div className="community-event-image"><Image src={item.imageUrl} alt="" fill sizes="(max-width: 700px) 100vw, 420px" unoptimized /></div>}<div className="result-labels"><span className="tag">{item.category}</span>{mine&&item.status&&<span className={`status-pill status-${item.status}`}>{item.status==="pending"?"Čeká na schválení":item.status==="published"?"Zveřejněná":item.status==="hidden"?"Skrytá":item.status==="archived"?"Archivovaná":item.status}</span>}{item.isFree && <span className="tag tag-green">ZDARMA</span>}{popular && <span className="tag tag-blue" title="Alespoň 12 unikátních zájemců">Populární</span>}{growing && <span className="tag tag-green" title="Alespoň 5 nových zájemců za 24 hodin">Právě roste</span>}<span className={publicSource ? "tag tag-blue" : "tag"}>{publicSource ? <><BadgeCheck size={13} />Veřejný zdroj</> : <><Users size={13} />Přidáno komunitou</>}</span></div><CommunityDate start={item.startsAt} end={item.endsAt} /><h2>{item.title}</h2>{!publicSource && item.author && <ProfileIdentity author={item.author} compact />}<p>{item.description}</p><div className="community-event-meta"><span><MapPin size={15} />{item.venue}</span><span><Ticket size={15} />{priceLabel}</span>{item.organizer && <span><Users size={15} />{item.organizer}</span>}{publicSource && <span><BadgeCheck size={15} />Ověřeno {formatVerified(item.lastVerifiedAt)}</span>}</div><div className="card-actions">{mine&&item.owned?<><Link className="button button-secondary" href={`/akce/sprava?id=${item.id}`}><Pencil size={16}/>Upravit</Link><button className="button button-quiet" onClick={()=>void removeOwnedEvent(item.id)}><Trash2 size={16}/>Odstranit</button></>:<><SavedEventActions targetType="community_event" targetId={item.id} snapshot={{ title: item.title, start: item.startsAt, end: item.endsAt, url: `/${cityId}/kalendar?view=community#${item.id}` }} /><ShareItem title={item.title} href={`/${cityId}/kalendar?view=community#${encodeURIComponent(item.id)}`} /><EventInterestButton eventId={item.id} count={item.interestCount || 0} interested={Boolean(item.interested)} disabled={loadState !== "ready"} onConfirmed={(interested, count, growth) => setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, interested, interestCount: count, interestLast24h: growth } : entry))} />{primaryUrl && <a className="button button-secondary" href={primaryUrl} target="_blank" rel="noopener noreferrer"><ExternalLink size={16} />{publicSource ? "Veřejný zdroj" : "Odkaz na akci"}</a>}<button className="button button-secondary" data-tutorial="report-event" onClick={() => setReporting(reporting === item.id ? null : item.id)}><Flag size={16} />Nahlásit</button></>}</div>{reporting === item.id && <ReportForm onCancel={() => setReporting(null)} onSubmit={(reason, detail) => report(item.id, reason, detail)} />}</article>; })}</section>
    </>}
    <CommunityEventForm open={formOpen} cityId={cityId} onClose={() => setFormOpen(false)} onCreated={(item) => { setItems((current) => [...current, item].sort((a, b) => a.startsAt.localeCompare(b.startsAt))); }} />
  </div>;
}

function ReportForm({ onCancel, onSubmit }: { onCancel: () => void; onSubmit: (reason: string, detail: string) => void }) { const [reason, setReason] = useState("spam"); const [detail, setDetail] = useState(""); return <div className="community-report-form"><label><span>Důvod hlášení</span><select value={reason} onChange={(event) => setReason(event.target.value)}><option value="spam">Spam</option><option value="harassment">Obtěžování</option><option value="illegal">Nelegální obsah</option><option value="privacy">Soukromé údaje</option><option value="outdated">Neaktuální</option><option value="other">Jiný důvod</option></select></label><label><span>Upřesnění (volitelné)</span><textarea value={detail} maxLength={800} onChange={(event) => setDetail(event.target.value)} /></label><div><button className="button button-primary" onClick={() => onSubmit(reason, detail)}>Odeslat hlášení</button><button className="button button-secondary" onClick={onCancel}>Zrušit</button></div></div>; }

function CommunityEventForm({ open, cityId, onClose, onCreated }: { open: boolean; cityId: string; onClose: () => void; onCreated: (item: CommunityEvent) => void }) {
  const dialogRef = useModalDialog<HTMLDivElement>(open, onClose); const [serverError, setServerError] = useState(""); const [result, setResult] = useState<{ message: string; published: boolean } | null>(null); const [imageFile, setImageFile] = useState<File | null>(null); const [viewer, setViewer] = useState<{ loggedIn: boolean; complete: boolean; trustedEventPublisher: boolean } | null>(null);
  const { register, handleSubmit, control, formState: { errors, isSubmitting }, reset } = useForm<FormValues>({ resolver: zodResolver(formSchema), defaultValues: { category: "Kultura", startsAt: localDateTime(), endsAt: "", isFree: true, eventUrl: "", priceAmount: "", publicVenueConsent: false, company: "" } }); const free = useWatch({ control, name: "isFree" }); const draft = useWatch({ control });
  useEffect(() => { if (!open) return; fetch("/api/auth/me", { cache: "no-store" }).then((response) => response.json()).then((data) => setViewer({ loggedIn: Boolean(data.user), complete: Boolean(data.profile?.complete), trustedEventPublisher: Boolean(data.profile?.trustedEventPublisher) })).catch(() => setViewer({ loggedIn: false, complete: false, trustedEventPublisher: false })); }, [open]);
  useEffect(() => { if (!open) return; const saved = sessionStorage.getItem("studenthub-community-event-draft"); if (saved) { try { reset(JSON.parse(saved)); } catch {} } }, [open, reset]);
  useEffect(() => { if (open && !result) sessionStorage.setItem("studenthub-community-event-draft", JSON.stringify(draft)); }, [draft, open, result]);
  async function submit(value: FormValues) { setServerError(""); const body = new FormData(); const startsAt = new Date(value.startsAt).toISOString(); const endsAt = value.endsAt ? new Date(value.endsAt).toISOString() : ""; Object.entries({ ...value, startsAt, endsAt, cityId, isFree: String(value.isFree), publicVenueConsent: String(value.publicVenueConsent) }).forEach(([key, item]) => body.set(key, String(item ?? ""))); if (imageFile && (imageFile.size > 5 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(imageFile.type))) { setServerError("Obrázek musí být JPEG, PNG nebo WebP a mít nejvýše 5 MB."); return; } if (imageFile) body.set("image", imageFile); const response = await fetch("/api/community-events", { method: "POST", body }); const payload = await response.json().catch(() => ({})); if (!response.ok) { setServerError(String(payload.message || "Akci se nepodařilo uložit.")); return; } sessionStorage.removeItem("studenthub-community-event-draft"); if (payload.published) onCreated(payload.item); setResult({ message: String(payload.message), published: Boolean(payload.published) }); setImageFile(null); reset(); }
  function close() { setResult(null); setServerError(""); setImageFile(null); onClose(); }
  if (!open) return null;
  return <div className="modal-backdrop" data-modal-layer><div ref={dialogRef} tabIndex={-1} className="community-event-modal" role="dialog" aria-modal="true" aria-labelledby="community-form-title" data-modal-layer><div className="modal-head"><div><span className="eyebrow">Komunitní kalendář</span><h2 id="community-form-title">Přidat akci</h2></div><button className="icon-button" aria-label="Zavřít formulář" onClick={close}><X size={20} /></button></div>{!viewer ? <div className="loading-inline">Načítám účet…</div> : !viewer.loggedIn ? <UserLoginForm next={`/${cityId}/kalendar?view=community`} description="Pro přidání akce se přihlaste; vyplněná data pak zůstanou v tomto zařízení." /> : !viewer.complete ? <div className="empty-state"><h3>Dokončete veřejný profil</h3><p>Stačí přezdívka, uživatelské jméno a souhlas s pravidly komunity.</p><Link className="button button-primary" href={`/${cityId}/nastaveni#profil`}>Doplnit profil</Link></div> : result ? <div className="success-state"><h3>{result.published ? "Akce je zveřejněná" : "Akce čeká na schválení"}</h3><p>{result.message}</p><p>Akci můžete upravit nebo zrušit ze sekce „Moje škola a profil“.</p><Link className="button button-primary" href={`/${cityId}/nastaveni#profil`}>Otevřít moje akce</Link></div> : <form onSubmit={handleSubmit(submit)}><div className="form-grid"><label className="form-span"><span>Název *</span><input {...register("title")} />{errors.title && <small className="field-error">{errors.title.message}</small>}</label><label><span>Kategorie *</span><select {...register("category")}>{categories.map((item) => <option key={item}>{item}</option>)}</select></label><label><span>Začátek *</span><input type="datetime-local" {...register("startsAt")} />{errors.startsAt && <small className="field-error">{errors.startsAt.message}</small>}</label><label><span>Konec</span><input type="datetime-local" {...register("endsAt")} />{errors.endsAt && <small className="field-error">{errors.endsAt.message}</small>}</label><label><span>Veřejné místo *</span><input {...register("venue")} placeholder="Např. park, klub, knihovna" />{errors.venue && <small className="field-error">{errors.venue.message}</small>}</label><label className="form-span"><span>Popis *</span><textarea rows={5} {...register("description")} />{errors.description && <small className="field-error">{errors.description.message}</small>}</label><label><span>Odkaz nebo Instagram</span><input type="url" {...register("eventUrl")} placeholder="https://…" />{errors.eventUrl && <small className="field-error">{errors.eventUrl.message}</small>}</label><label><span>Obrázek</span><span className="file-input"><ImagePlus size={16} /><input type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => setImageFile(event.target.files?.[0] || null)} /></span><small>JPEG, PNG nebo WebP, nejvýše 5 MB.</small></label><label><span>Cena v Kč</span><input type="number" min="0" max="100000" disabled={free} {...register("priceAmount")} />{errors.priceAmount && <small className="field-error">{errors.priceAmount.message}</small>}</label><label className="checkbox-field"><input type="checkbox" {...register("isFree")} /><span>Akce je zdarma</span></label><label className="checkbox-field form-span"><input type="checkbox" {...register("publicVenueConsent")} /><span>Potvrzuji, že uvádím pouze veřejné místo, ne soukromou adresu. *</span></label>{errors.publicVenueConsent && <small className="field-error">{errors.publicVenueConsent.message}</small>}<label className="honeypot" aria-hidden="true"><span>Firma</span><input tabIndex={-1} autoComplete="off" aria-hidden="true" {...register("company")} /></label></div>{serverError && <div className="error-state" role="alert">{serverError}</div>}<LegalNotice /><div className="form-footer"><span>{viewer.trustedEventPublisher ? "Akce se po kontrole údajů zveřejní ihned." : "Akce se po odeslání zařadí ke schválení."}</span><button className="button button-primary" disabled={isSubmitting}><CalendarPlus size={17} />{isSubmitting ? "Odesílám…" : viewer.trustedEventPublisher ? "Zveřejnit akci" : "Odeslat ke schválení"}</button></div></form>}</div></div>;
}
