"use client";

import Link from "next/link";
import { ArrowDownRight, ArrowRight, BookOpen, Clock3, Coffee, Footprints, LocateFixed, MapPin, Trees, Users, Utensils } from "lucide-react";
import { useState, type FormEvent } from "react";
import { PageHeading } from "@/components/page-heading";
import { ShareItem } from "@/components/share-item";
import type { City } from "@/lib/cities";
import { googleMapsDirectionsUrl, type ClientLocation } from "@/lib/places";
import type { Place } from "@/lib/types";
import {
  breakActivities, breakInviteUrl, breakMeetingUrl, breakMinute, breakPlacesForActivity, breakReserveMinutes,
  hasValidCoordinates, isBreakDuration, maxBreakMinutes, minBreakMinutes, planStudentBreak,
  type BreakActivity, type BreakInvite, type BreakMeeting, type BreakParticipant, type BreakPlan, type BreakPoint,
} from "@/lib/student-break";

const activityIcons = { food: Utensils, coffee: Coffee, study: BookOpen, rest: Trees };
const activityKeys = Object.keys(breakActivities) as BreakActivity[];
const clockFormatter = new Intl.DateTimeFormat("cs-CZ", { timeZone: "Europe/Prague", hour: "2-digit", minute: "2-digit" });
const formatTime = (time: number) => clockFormatter.format(new Date(time));

type Props = { city: City; places: Place[]; points: BreakPoint[]; invite: BreakInvite | null; meeting: BreakMeeting | null; invalidInvite: boolean };
type Result = { createdAt: number; until: number; activity: BreakActivity; plans: BreakPlan[]; hasCandidates: boolean };

function PointOptions({ points }: { points: BreakPoint[] }) {
  const campuses = points.filter(point => point.kind === "campus");
  const publicPlaces = points.filter(point => point.kind === "place");
  return <>
    {campuses.length > 0 && <optgroup label="Univerzitní areály">
      {campuses.map(point => <option key={point.id} value={point.id}>{point.label}</option>)}
    </optgroup>}
    {publicPlaces.length > 0 && <optgroup label="Veřejná místa">
      {publicPlaces.map(point => <option key={point.id} value={point.id}>{point.label}</option>)}
    </optgroup>}
  </>;
}

function PlanCard({ plan, index, city, shared }: { plan: BreakPlan; index: number; city: City; shared: boolean }) {
  const friend = plan.legs[1];
  const personal = plan.legs[0];
  return <article className="break-plan-card">
    <div className="break-plan-head">
      <div>
        <span className="tag">{plan.place.category}</span>
        <h3>{plan.place.name}</h3>
        {plan.place.address && <p className="break-address"><MapPin size={14} aria-hidden="true"/>{plan.place.address}</p>}
      </div>
      {index === 0 && <span className="break-plan-best">Nejlepší shoda</span>}
    </div>
    <div className="break-plan-time">
      <div><span>Čas na místě</span><strong>{plan.stayMinutes} <small>min</small></strong></div>
      <p><Clock3 size={16} aria-hidden="true"/> {formatTime(plan.arrival)}–{formatTime(plan.departure)}</p>
    </div>
    <dl className="break-legs">
      <div><dt>Chůze tam</dt><dd>{personal.outbound} min</dd></div>
      <div><dt>Chůze do cíle</dt><dd>{personal.returning} min</dd></div>
      <div><dt>Rezerva</dt><dd>{breakReserveMinutes} min</dd></div>
    </dl>
    {friend && <p className="break-friend-legs"><Users size={15} aria-hidden="true"/> Spolužák dorazí za odhadovaných {friend.outbound} min a do svého cíle půjde {friend.returning} min.</p>}
    <div className="break-hours">
      <p>{plan.hoursConfirmed ? "Navržený čas odpovídá uvedené otevírací době." : "Otevírací dobu a případná omezení vstupu si ověř na webu místa."}</p>
      {plan.place.hours && <small>{plan.place.hours}</small>}
      {plan.place.accessConditions && <small>{plan.place.accessConditions}</small>}
      {plan.place.libraryCardRequired && <small>Může být potřeba čtenářský průkaz.</small>}
      {plan.place.isicRequired && <small>Může být potřeba ISIC.</small>}
      {plan.place.registrationRequired && <small>Může být nutná registrace.</small>}
      {plan.place.studentOnly && <small>Místo je určené studentům.</small>}
    </div>
    <div className="break-plan-actions">
      <Link href={`/${city.slug}/mista#${plan.place.id}`} className="button button-secondary">Detail místa <ArrowRight size={15}/></Link>
      <a href={`${googleMapsDirectionsUrl(plan.place)}&travelmode=walking`} target="_blank" rel="noopener noreferrer" className="button button-primary"><Footprints size={16}/> Trasa pěšky</a>
    </div>
    {shared && <div className="break-plan-share"><ShareItem
      href={breakMeetingUrl(`/${city.slug}/mam-volno`, { placeId: plan.place.id, arrival: plan.arrival, departure: plan.departure })}
      title="Návrh společného setkání · StudentHub" label="Poslat návrh setkání"/></div>}
  </article>;
}

export function StudentBreakPlanner({ city, places, points, invite, meeting, invalidInvite }: Props) {
  const [activity, setActivity] = useState<BreakActivity>(invite?.activity || "food");
  const [duration, setDuration] = useState("45");
  const [startId, setStartId] = useState("current");
  const [returnId, setReturnId] = useState("same");
  const [location, setLocation] = useState<ClientLocation | null>(null);
  const [locating, setLocating] = useState(false);
  const [locationMessage, setLocationMessage] = useState("");
  const [formError, setFormError] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const [shareFrom, setShareFrom] = useState("");
  const [shareTo, setShareTo] = useState("same");
  const fromFriend = points.find(point => point.id === invite?.fromId);
  const toFriend = points.find(point => point.id === invite?.toId);
  const meetingPlace = places.find(place => place.id === meeting?.placeId);
  const path = `/${city.slug}/mam-volno`;

  function resetResult() {
    setResult(null);
    setFormError("");
  }

  function locate() {
    setStartId("current");
    resetResult();
    setLocation(null);
    setLocationMessage("");
    if (!("geolocation" in navigator)) {
      setLocationMessage("Prohlížeč polohu nepodporuje. Vyber univerzitní areál nebo veřejné místo.");
      return;
    }
    setLocating(true);
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      setLocating(false);
      const position = { lat: coords.latitude, lng: coords.longitude };
      if (!hasValidCoordinates(position) || coords.accuracy > 500) {
        setLocationMessage("Poloha je příliš nepřesná pro krátkou pauzu. Vyber raději veřejný výchozí bod.");
        return;
      }
      const [[south, west], [north, east]] = city.mapBounds;
      if (position.lat < south || position.lat > north || position.lng < west || position.lng > east) {
        setLocationMessage("Poloha je mimo vybrané město. K výpočtu vyber místní výchozí bod nebo změň město.");
        return;
      }
      setLocation(position);
      setLocationMessage(`Poloha připravena (přesnost přibližně ±${Math.max(1, Math.round(coords.accuracy))} m).`);
    }, () => {
      setLocating(false);
      setLocationMessage("Polohu se nepodařilo zjistit. Vyber výchozí bod ze seznamu nebo zkus polohu znovu.");
    }, { enableHighAccuracy: true, timeout: 12_000, maximumAge: 30_000 });
  }

  function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    resetResult();
    const minutes = Number(duration);
    if (!isBreakDuration(minutes)) {
      setFormError(`Zadej celkovou dobu pauzy od ${minBreakMinutes} do ${maxBreakMinutes} minut.`);
      return;
    }
    const from = startId === "current" ? location : points.find(point => point.id === startId);
    const to = returnId === "same" ? from : points.find(point => point.id === returnId);
    if (!from || !to) {
      setFormError("Použij aktuální polohu nebo vyber výchozí a cílové místo.");
      return;
    }
    const current = Date.now();
    const now = Math.ceil(current / breakMinute) * breakMinute;
    const until = current + minutes * breakMinute;
    const participants: BreakParticipant[] = [{ from, to, until }];
    if (invite) {
      if (!fromFriend || !toFriend || invite.until <= now) {
        setFormError("Společná pauza už skončila. Naplánuj si vlastní pauzu.");
        return;
      }
      participants.push({ from: fromFriend, to: toFriend, until: invite.until });
    }
    setResult({
      createdAt: now, until, activity,
      plans: planStudentBreak(places, activity, participants, now).slice(0, 3),
      hasCandidates: breakPlacesForActivity(places, activity).length > 0,
    });
    setShareFrom(startId === "current" ? "" : startId);
    setShareTo(returnId);
  }

  const invitation = result && shareFrom && points.some(point => point.id === shareFrom)
    && (shareTo === "same" || points.some(point => point.id === shareTo))
    ? breakInviteUrl(path, { fromId: shareFrom, toId: shareTo === "same" ? shareFrom : shareTo, until: result.until, activity: result.activity })
    : null;

  return <div className="page-stack break-page">
    <PageHeading eyebrow="Mezi přednáškami" title="Mám volno"
      description="Najdi, kam se stihneš vydat a kolik času budeš mít na místě." />

    {invalidInvite && <div className="break-notice" role="status">Pozvánka už není platná. Níže si můžeš naplánovat vlastní pauzu.</div>}
    {meeting && meetingPlace && <section className="break-incoming" aria-label="Návrh setkání">
      <MapPin size={24} aria-hidden="true"/>
      <div><h2>Návrh setkání</h2><p><strong>{meetingPlace.name}</strong> · {formatTime(meeting.arrival)}–{formatTime(meeting.departure)}</p>
        <p>{meetingPlace.address}</p>
        <div className="break-plan-actions"><Link className="button button-secondary" href={`/${city.slug}/mista#${meetingPlace.id}`}>Detail místa</Link>
          <a className="button button-primary" href={`${googleMapsDirectionsUrl(meetingPlace)}&travelmode=walking`} target="_blank" rel="noopener noreferrer"><Footprints size={16}/> Trasa pěšky</a></div>
      </div>
    </section>}
    {invite && fromFriend && toFriend && <section className="break-incoming" aria-label="Volno se spolužákem">
      <Users size={24} aria-hidden="true"/>
      <div><h2>Volno se spolužákem</h2><p>Spolužák má čas do <strong>{formatTime(invite.until)}</strong> a vychází od místa <strong>{fromFriend.label}</strong>. Cíl má u místa <strong>{toFriend.label}</strong>.</p>
        <Link className="text-link" href={path}>Naplánovat vlastní pauzu</Link></div>
    </section>}

    <div className={`break-workspace${invite ? "" : " has-share"}`}>
      <div className="break-main">
        <form className="break-form form-card" aria-label="Naplánovat volno" onSubmit={calculate} noValidate>
          <div className="break-place-fields">
            <div><label htmlFor="break-start">Odkud vyrážíš?</label>
              <select id="break-start" value={startId} onChange={event => { setStartId(event.target.value); resetResult(); }}>
                <option value="current">Aktuální poloha</option><PointOptions points={points}/>
              </select>
              {startId === "current" && <button className="button button-secondary break-locate" type="button" disabled={locating} onClick={locate}>
                <LocateFixed size={17} aria-hidden="true"/>{locating ? "Zjišťuji polohu…" : location ? "Aktualizovat polohu" : "Použít moji polohu"}
              </button>}
              {startId === "current" && <p className="break-field-note" role="status">{locationMessage || "Poloha zůstává v tomto prohlížeči."}</p>}
            </div>
            <div><label htmlFor="break-return">Kam se potřebuješ dostat?</label>
              <select id="break-return" value={returnId} onChange={event => { setReturnId(event.target.value); resetResult(); }}>
                <option value="same">Zpátky na výchozí místo</option><PointOptions points={points}/>
              </select>
              <p className="break-field-note">V plánu počítáme s {breakReserveMinutes} minutami rezervy před koncem pauzy.</p>
            </div>
          </div>
          <div className="break-time-picker">
            <label htmlFor="break-duration">Kolik máš času?</label>
            <div className="break-duration-input">
              <input id="break-duration" type="number" min={minBreakMinutes} max={maxBreakMinutes} inputMode="numeric"
                value={duration} onChange={event => { setDuration(event.target.value); resetResult(); }}/>
              <span>min</span>
            </div>
            <div className="break-quick-times" aria-label="Rychlý výběr času">
              {[30, 45, 60, 90].map(minutes => <button key={minutes} type="button" className="break-time-chip" aria-pressed={duration === String(minutes)}
                onClick={() => { setDuration(String(minutes)); resetResult(); }}>{minutes} min</button>)}
            </div>
          </div>
          <fieldset className="break-activity-picker">
            <legend>Co chceš stihnout?</legend>
            <div className="break-activities">
              {activityKeys.map(key => {
                const Icon = activityIcons[key];
                return <button type="button" className="break-activity" key={key} aria-pressed={key === activity}
                  onClick={() => { setActivity(key); resetResult(); }}>
                  <Icon size={22} aria-hidden="true"/><span>{breakActivities[key].label}</span>
                </button>;
              })}
            </div>
          </fieldset>
          {formError && <p className="field-error" role="alert">{formError}</p>}
          <button className="button button-primary break-submit" disabled={startId === "current" && locating} type="submit">
            {invite ? "Najít společný plán" : "Najít, co stihnu"}<ArrowRight size={18} aria-hidden="true"/>
          </button>
          <p className="break-method"><Footprints size={16} aria-hidden="true"/> Chůze je orientační odhad vzdálenosti s rezervou na ulicích. Před odchodem si ověř skutečnou trasu.</p>
        </form>

        {result && <section className="break-results" aria-labelledby="break-results-title">
          <div className="break-results-head">
            <div><h2 id="break-results-title">{invite ? "Kde se stihnete potkat" : "Co stihneš"}</h2><p>Plán od {formatTime(result.createdAt)} · konec tvého volna {formatTime(result.until)}</p></div>
            {!invite && <a className="button button-secondary break-results-share-link" href="#spolecne-volno"><Users size={16}/> Pozvat spolužáka</a>}
          </div>
          <p className="break-result-status" role="status">{result.plans.length > 0 ? `${result.plans.length} vhodných možností` : "Žádné vhodné místo pro tento čas"}</p>
          {result.plans.length ? <div className="break-plans">{result.plans.map((plan, index) => <PlanCard key={plan.place.id} plan={plan} index={index} city={city} shared={Boolean(invite)}/>)}</div>
            : <div className="break-empty">
              <ArrowDownRight size={28} aria-hidden="true"/>
              <div><h3>{result.hasCandidates ? "Zkus delší pauzu nebo bližší cíl" : "Tento typ místa teď v katalogu chybí"}</h3>
                <p>{result.hasCandidates ? "Do zadaného času se žádné vhodné místo s cestou a rezervou nevešlo." : "Vyber jiný způsob využití pauzy nebo prozkoumej dostupná místa."}</p>
                <Link href={`/${city.slug}/mista`} className="text-link">Prohlédnout místa <ArrowRight size={15}/></Link></div>
            </div>}
        </section>}

      </div>
      {!invite && <section id="spolecne-volno" className="break-share form-card" aria-labelledby="break-share-title">
        <div className="break-share-heading"><span className="break-share-icon"><Users size={23} aria-hidden="true"/></span><div>
          <h2 id="break-share-title">Volno se spolužákem</h2>
          <p>Pošli spolužákovi odkaz. Zadá vlastní trasu a najde místo, které stihnete oba.</p>
        </div></div>
        {result ? <>
          <p className="break-field-note">Pro pozvánku vyber veřejné body, které spolužák uvidí. Sdílený odkaz platí do {formatTime(result.until)}.</p>
          <div className="break-place-fields">
            <div><label htmlFor="break-share-from">Sdílený výchozí bod</label><select id="break-share-from" value={shareFrom} onChange={event => setShareFrom(event.target.value)}>
              <option value="">Vyber veřejné místo</option><PointOptions points={points}/>
            </select></div>
            <div><label htmlFor="break-share-to">Sdílený cíl</label><select id="break-share-to" value={shareTo} onChange={event => setShareTo(event.target.value)}>
              <option value="same">Zpátky na sdílený výchozí bod</option><PointOptions points={points}/>
            </select></div>
          </div>
          {invitation ? <div className="break-share-actions"><ShareItem key={invitation} href={invitation} title="Máme společné volno? · StudentHub" label="Pozvat spolužáka" className="button button-primary"/></div>
            : <p className="break-field-note">Vyber veřejný výchozí bod, abys mohl pozvánku sdílet.</p>}
        </> : <p className="break-field-note">Nejdřív nahoře naplánuj svoji pauzu.</p>}
      </section>}
    </div>
  </div>;
}
