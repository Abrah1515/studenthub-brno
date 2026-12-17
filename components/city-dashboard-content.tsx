"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowRight, BriefcaseBusiness, CalendarClock, CalendarDays, ChevronRight, Clock3, MapPin, ShieldCheck, ShoppingBag } from "lucide-react";
import { useMemo } from "react";
import { AdSlot } from "@/components/ad-slot";
import { DashboardHeading, PersonalizedDashboard } from "@/components/personalized-dashboard";
import { useAcademicCatalog } from "@/components/academic-catalog-provider";
import type { City } from "@/lib/cities";
import type { AcademicEvent, Job, Offer, Place } from "@/lib/types";
import { useStudentPreference } from "@/lib/client-preferences";
import { daysUntil, formatDayNumber, formatShortDate, formatShortMonth } from "@/lib/format";
import { resolveStudySelection } from "@/lib/universities";
import { filterAcademicEvents, filterJobs, filterOffers, filterPlaces } from "@/lib/personalization";
import { parseStudyYear } from "@/lib/study-years";
import { formatJobReward } from "@/lib/job-rewards";
import { partitionAcademicEvents } from "@/lib/event-lifecycle";
import { featureFlags } from "@/lib/feature-flags";
import { CityDashboardActivitySections } from "@/components/city-dashboard-activity-sections";
import type { CityDashboardPreviews } from "@/lib/city-dashboard-previews";

function Empty({ children }: { children: React.ReactNode }) { return <div className="empty-state compact-empty"><p>{children}</p></div>; }

function OngoingDashboardEvents({ events, href }: { events: AcademicEvent[]; href: string }) {
  if (!events.length) return null;
  return <section className="dashboard-section"><div className="section-head"><div><span className="section-icon"><CalendarClock size={18} /></span><h2>Právě probíhá</h2></div><Link href={href}>Podrobnosti <ArrowRight size={16} /></Link></div><div className="timeline-list">{events.slice(0, 4).map((event) => <article key={event.id}><time dateTime={event.end || event.start}><strong>{formatDayNumber(event.end || event.start)}</strong><span>{formatShortMonth(event.end || event.start)}</span></time><div><span className="tag tag-green">{event.school}{event.facultyId ? ` · ${event.faculty}` : ""}</span><h3><Link href={`${href}#${event.id}`}>{event.title}</Link></h3><p>{event.end ? `Končí ${formatShortDate(event.end)}` : `Začátek ${formatShortDate(event.start)}`}</p></div><ChevronRight size={18} aria-hidden="true" /></article>)}</div></section>;
}

export function CityDashboardContent({ city, events, places, offers, jobs, previews }: { city: City; events: AcademicEvent[]; places: Place[]; offers: Offer[]; jobs: Job[]; previews: CityDashboardPreviews }) {
  const search = useSearchParams(); const catalog = useAcademicCatalog(); const preference = useStudentPreference(catalog);
  const explicitScope = search.has("university") || search.has("faculty"); const explicitYear = parseStudyYear(search.get("year"));
  const selection = useMemo(() => {
    const sameCity = preference.cityId === city.id;
    const resolved = explicitScope ? resolveStudySelection(search.get("university"), search.get("faculty"), catalog) : { universityId: sameCity ? preference.universityId || "" : "", facultyId: sameCity ? preference.facultyId || "" : "" };
    return { universityId: resolved.universityId || undefined, facultyId: resolved.facultyId || undefined, studyYear: explicitYear || (!explicitScope && sameCity ? preference.studyYear || undefined : undefined) };
  }, [catalog, city.id, explicitScope, explicitYear, preference.cityId, preference.facultyId, preference.studyYear, preference.universityId, search]);
  const showMarketplaceLink = previews.marketplaceListings.length > 0 || previews.unavailable.includes("marketplaceListings");
  const personalized = useMemo(() => { const eventGroups = partitionAcademicEvents(filterAcademicEvents(events, selection)); return { events: eventGroups.upcoming, ongoingEvents: eventGroups.ongoing, places: filterPlaces(places, selection), offers: filterOffers(offers, selection), jobs: filterJobs(jobs, selection) }; }, [events, jobs, offers, places, selection]);
  const upcoming = personalized.events;
  const exam = upcoming.find((event) => event.category.includes("Zkouš"));
  const nextEvent = upcoming.find((event) => event.id !== exam?.id);
  const showCountdown = Boolean(exam) || !nextEvent;
  const hasThreeCards = showCountdown && Boolean(nextEvent);
  const base = `/${city.slug}`;
  const calendarHref = scoped(`${base}/kalendar`);
  function scoped(path: string) { const query = new URLSearchParams(); if (selection.universityId) query.set("university", selection.universityId); if (selection.facultyId) query.set("faculty", selection.facultyId); if (selection.studyYear) query.set("year", String(selection.studyYear)); return `${path}${query.size ? `?${query}` : ""}`; }
  return <div className="page-stack"><DashboardHeading city={city} selection={selection} />
    {city.modules.places && <Link href={`${base}/mam-okno`} className="break-dashboard-entry">
      <span className="break-dashboard-icon"><Clock3 size={23} aria-hidden="true"/></span>
      <span className="break-dashboard-copy"><strong>Máš mezi přednáškami okno?</strong><small>Najdi, co stihneš v okolí, nebo se domluv se spolužákem.</small></span>
      <span className="break-dashboard-action">Mám okno <ArrowRight size={17} aria-hidden="true"/></span>
    </Link>}
    <PersonalizedDashboard events={personalized.events} offers={personalized.offers} jobs={personalized.jobs} city={city} selection={selection} />
    <OngoingDashboardEvents events={personalized.ongoingEvents} href={scoped(`${base}/kalendar`)} />
    <section className={hasThreeCards ? "hero-grid" : "hero-grid hero-grid-two-column"} aria-label="Nejdůležitější přehled">
      {showCountdown && <article className="countdown-card">
        <div className="card-kicker"><CalendarClock size={18} />{exam ? "Další zkouškové období" : "Ověřené termíny"}</div>
        {exam ? <>
          <div className="countdown-number"><strong>{Math.max(0, daysUntil(exam.start))}</strong><span>dní</span></div>
          <h2>{exam.title}</h2>
          <p>{exam.faculty || exam.school} · od {formatShortDate(exam.start)}</p>
        </> : <>
          <h2>Čekáme na další ověřený termín</h2>
          <p>Po kontrole veřejných zdrojů se objeví tady.</p>
        </>}
        <Link href={calendarHref} className="text-link">Zobrazit kalendář <ArrowRight size={16} /></Link>
      </article>}
      {nextEvent && <article className="next-card">
        <div className="card-kicker"><Clock3 size={18} />{exam?.id === upcoming[0]?.id ? "Nejbližší další termín" : "Nejbližší termín"}</div>
        <div className="date-tile"><strong>{formatDayNumber(nextEvent.start)}</strong><span>{formatShortMonth(nextEvent.start)}</span></div>
        <div>
          <span className="tag tag-blue">{nextEvent.category}</span>
          <h2><Link href={`${calendarHref}#${nextEvent.id}`}>{nextEvent.title}</Link></h2>
          <p>{nextEvent.faculty || nextEvent.school} · {formatShortDate(nextEvent.start)}</p>
        </div>
      </article>}
      <article className="help-card">
        <div className="help-icon"><ShoppingBag size={25} /></div>
        <div>
          <span className="tag tag-green">Studentská burza</span>
          <h2>Učebnice, technika a vybavení</h2>
          <p>{showMarketplaceLink ? "Objevte nabídky od ostatních studentů." : "Nabídněte věci, které se mohou hodit dalším studentům."}</p>
        </div>
        <Link href={showMarketplaceLink ? `${base}/burza` : `${base}/burza/novy`} className="button button-light">
          {showMarketplaceLink ? "Otevřít burzu" : "Přidat inzerát"} <ChevronRight size={17} />
        </Link>
      </article>
    </section>
    <section className="dashboard-section"><div className="section-head"><div><span className="section-icon"><CalendarDays size={18} /></span><h2>Nejbližší termíny</h2></div><Link href={scoped(`${base}/kalendar`)}>Celý kalendář <ArrowRight size={16} /></Link></div><div className="timeline-list">{upcoming.length ? upcoming.slice(0, 4).map((event) => <article key={event.id}><time dateTime={event.start}><strong>{formatDayNumber(event.start)}</strong><span>{formatShortMonth(event.start)}</span></time><div><span className="tag">{event.category}</span><h3><Link href={`${scoped(`${base}/kalendar`)}#${event.id}`}>{event.title}</Link></h3><p>{event.school} · ověřeno {formatShortDate(event.lastVerifiedAt)}</p></div><ChevronRight size={18} aria-hidden="true" /></article>) : <Empty>Zatím nemáme žádné ověřené budoucí termíny.</Empty>}</div></section>
    <div className={featureFlags.offersEnabled && personalized.offers.length ? "two-column-grid" : undefined}>{featureFlags.offersEnabled && personalized.offers.length > 0 && <section className="dashboard-section" data-testid="dashboard-offers"><div className="section-head"><div><span className="section-icon"><CalendarDays size={18} /></span><h2>Aktuální nabídky</h2></div><Link href={scoped(`${base}/nabidky`)}>Všechny <ArrowRight size={16} /></Link></div><div className="compact-list">{personalized.offers.slice(0, 3).map((offer) => <Link href={`${scoped(`${base}/nabidky`)}#${offer.id}`} key={offer.id} className="compact-row"><span className="offer-discount">{offer.discount}</span><div>{offer.sponsored && <small className="sponsored">SPONZOROVÁNO</small>}<h3>{offer.title}</h3><p>{offer.partner} · do {formatShortDate(offer.validTo)}</p></div><ChevronRight size={17} /></Link>)}</div></section>}<section className="dashboard-section"><div className="section-head"><div><span className="section-icon"><MapPin size={18} /></span><h2>Doporučená místa</h2></div><Link href={scoped(`${base}/mista`)}>Na mapu <ArrowRight size={16} /></Link></div><div className="compact-list">{personalized.places.length ? personalized.places.slice(0, 3).map((place) => <Link href={`${scoped(`${base}/mista`)}#${place.id}`} key={place.id} className="compact-row"><span className="place-index">{place.category.slice(0, 1)}</span><div><span className="tag">{place.category}</span><h3>{place.name}</h3><p>{place.address}</p></div><ChevronRight size={17} /></Link>) : <Empty>Zatím nemáme ověřená místa.</Empty>}</div></section></div>
    {city.modules.jobs && personalized.jobs.length > 0 && <section className="dashboard-section"><div className="section-head"><div><span className="section-icon"><BriefcaseBusiness size={18} /></span><h2>Nejnovější brigády</h2></div><Link href={scoped(`${base}/brigady`)}>Všechny brigády <ArrowRight size={16} /></Link></div><div className="jobs-preview">{personalized.jobs.slice(0, 3).map((job) => <Link key={job.id} href={`${scoped(`${base}/brigady`)}#${job.id}`}><div>{job.featured && <small className="sponsored">ZVÝRAZNĚNO</small>}<h3>{job.title}</h3>{job.company && <p>{job.company}</p>}</div><dl><div><dt>Odměna</dt><dd>{formatJobReward(job)}</dd></div>{job.workload && <div><dt>Rozsah</dt><dd>{job.workload}</dd></div>}</dl><span><MapPin size={15} />{job.location}</span></Link>)}</div></section>}<CityDashboardActivitySections city={city} previews={previews} /><AdSlot /><div className="trust-note"><ShieldCheck size={18} /><p>StudentHub nepřijímá platby ani negarantuje obchod. U inzerátu můžete jeho autorovi napsat soukromě, pokud má dostupný chat.</p></div>
  </div>;
}
