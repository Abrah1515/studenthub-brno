import { haversineDistanceKm, type ClientLocation } from "@/lib/places";
import { isPlaceOpenNow, placeCategoryCodes, placeCategoryLabels, type PlaceCategoryCode } from "@/lib/place-community";
import type { Place } from "@/lib/types";

export const breakMinute = 60_000;
export const breakReserveMinutes = 10;
export const maxBreakMinutes = 180;
export const minBreakMinutes = 15;
// Shared deadlines come from another device whose clock may be slightly ahead.
const sharedClockToleranceMs = breakMinute;

export const breakActivities = {
  food: { label: "Něco sníst", categories: ["restaurant", "fast_food", "canteen"], minStay: 20 },
  coffee: { label: "Dát si kávu", categories: ["cafe"], minStay: 10 },
  study: { label: "Chvíli studovat", categories: ["library", "study_room", "coworking"], minStay: 15 },
  rest: { label: "Vyvětrat hlavu", categories: ["park", "bench"], minStay: 10 },
} as const satisfies Record<string, { label: string; categories: readonly PlaceCategoryCode[]; minStay: number }>;

export type BreakActivity = keyof typeof breakActivities;
export type BreakPoint = ClientLocation & { id: string; label: string; kind: "campus" | "place" };
export type BreakParticipant = { from: ClientLocation; to: ClientLocation; until: number };
export type BreakInvite = { fromId: string; toId: string; until: number; activity: BreakActivity };
export type BreakMeeting = { placeId: string; arrival: number; departure: number };
export type BreakPlan = {
  place: Place;
  arrival: number;
  departure: number;
  stayMinutes: number;
  legs: { outbound: number; returning: number }[];
  hoursConfirmed: boolean;
};

export function isBreakActivity(value: string): value is BreakActivity {
  return Object.hasOwn(breakActivities, value);
}

export function isBreakDuration(value: number) {
  return Number.isInteger(value) && value >= minBreakMinutes && value <= maxBreakMinutes;
}

export function hasValidCoordinates(point: ClientLocation) {
  return Number.isFinite(point.lat) && Number.isFinite(point.lng)
    && Math.abs(point.lat) <= 90 && Math.abs(point.lng) <= 180;
}

function breakPlaceCategory(place: Place): PlaceCategoryCode {
  return place.categoryCode || placeCategoryCodes.find(code => placeCategoryLabels[code] === place.category) || "other";
}

export function breakCandidatePlaces(places: Place[]) {
  const categories = new Set<string>(Object.values(breakActivities).flatMap(activity => activity.categories));
  return places.filter(place => place.verificationStatus === "verified"
    && place.temporaryStatus !== "temporarily_closed"
    && hasValidCoordinates(place)
    && categories.has(breakPlaceCategory(place)));
}

export function breakPlacesForActivity(places: Place[], activity: BreakActivity) {
  const categories: readonly PlaceCategoryCode[] = breakActivities[activity].categories;
  return places.filter(place => categories.includes(breakPlaceCategory(place)));
}

export function estimateWalkingMinutes(from: ClientLocation, to: ClientLocation) {
  // Allow for detours in the street network and a walking pace of 4 km/h.
  return Math.ceil(haversineDistanceKm(from, to) * 1.3 / 4 * 60);
}

function reliablyFormattedHours(hours: string | undefined) {
  if (!hours) return false;
  const normalized = hours.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase();
  if (/^(?:24\s*\/\s*7|nonstop)$/.test(normalized)) return true;
  const day = "(?:po|ut|st|ct|pa|so|ne)";
  const time = "(?:[01]?\\d|2[0-3]):[0-5]\\d";
  const pattern = new RegExp(`^(?:denne|${day}(?:\\s*[–—-]\\s*${day})?)\\s+(${time})\\s*[–—-]\\s*(${time}|24:00)$`);
  return normalized.split(/[;\n]/).every(segment => {
    const match = segment.trim().match(pattern);
    if (!match) return false;
    const toMinutes = (value: string) => {
      const [hour, minute] = value.split(":").map(Number);
      return hour * 60 + minute;
    };
    return toMinutes(match[2]) > toMinutes(match[1]);
  });
}

function availableStay(place: Place, arrival: number, minutes: number, minimum: number) {
  const confirmed = reliablyFormattedHours(place.hours) && !place.openingExceptions && place.temporaryStatus !== "limited";
  if (!confirmed) return { minutes, confirmed: false };
  // Check consecutive minutes through the visit so a lunch closure does not
  // accidentally count as uninterrupted opening time.
  let openMinutes = 0;
  while (openMinutes < minutes && isPlaceOpenNow(place.hours, new Date(arrival + openMinutes * breakMinute))) {
    openMinutes += 1;
  }
  return { minutes: openMinutes >= minimum ? openMinutes : 0, confirmed: true };
}

export function planStudentBreak(places: Place[], activity: BreakActivity, participants: BreakParticipant[], now: number): BreakPlan[] {
  const horizon = now + maxBreakMinutes * breakMinute;
  if (!participants.length || !Number.isFinite(now)
    || participants.some(person => !hasValidCoordinates(person.from) || !hasValidCoordinates(person.to)
      || !Number.isFinite(person.until) || person.until <= now || person.until > horizon + sharedClockToleranceMs)) return [];

  const minimum = breakActivities[activity].minStay;
  const candidates = breakPlacesForActivity(breakCandidatePlaces(places), activity);
  const plans: BreakPlan[] = [];
  for (const place of candidates) {
    const legs = participants.map(person => ({
      outbound: estimateWalkingMinutes(person.from, place),
      returning: estimateWalkingMinutes(place, person.to),
    }));
    const arrival = now + Math.max(...legs.map(leg => leg.outbound)) * breakMinute;
    const deadline = Math.min(...participants.map((person, index) => Math.min(person.until, horizon) - (legs[index].returning + breakReserveMinutes) * breakMinute));
    const possibleMinutes = Math.floor((deadline - arrival) / breakMinute);
    if (possibleMinutes < minimum) continue;

    const stay = availableStay(place, arrival, possibleMinutes, minimum);
    if (stay.minutes < minimum) continue;
    plans.push({ place, arrival, departure: arrival + stay.minutes * breakMinute, stayMinutes: stay.minutes, legs, hoursConfirmed: stay.confirmed });
  }
  return plans.sort((a, b) => Number(b.hoursConfirmed) - Number(a.hoursConfirmed)
    || b.stayMinutes - a.stayMinutes || a.place.name.localeCompare(b.place.name, "cs-CZ"));
}

export function breakInviteUrl(path: string, invite: BreakInvite) {
  const params = new URLSearchParams({
    from: invite.fromId, to: invite.toId, until: String(invite.until), activity: invite.activity,
  });
  return `${path}?${params}`;
}

export function parseBreakInvite(query: Record<string, string | string[] | undefined>, points: BreakPoint[], now: number): BreakInvite | null {
  const { from, to, until, activity } = query;
  if (typeof from !== "string" || typeof to !== "string" || typeof until !== "string"
    || typeof activity !== "string" || !isBreakActivity(activity) || !/^\d{13}$/.test(until)) return null;
  const expires = Number(until);
  if (expires <= now || expires > now + maxBreakMinutes * breakMinute + sharedClockToleranceMs
    || !points.some(point => point.id === from) || !points.some(point => point.id === to)) return null;
  return { fromId: from, toId: to, until: expires, activity };
}

export function breakMeetingUrl(path: string, meeting: BreakMeeting) {
  const params = new URLSearchParams({ meet: meeting.placeId, at: String(meeting.arrival), until: String(meeting.departure) });
  return `${path}?${params}`;
}

export function parseBreakMeeting(query: Record<string, string | string[] | undefined>, places: Place[], now: number): BreakMeeting | null {
  const { meet, at, until } = query;
  if (typeof meet !== "string" || typeof at !== "string" || typeof until !== "string"
    || !/^\d{13}$/.test(at) || !/^\d{13}$/.test(until) || !places.some(place => place.id === meet)) return null;
  const arrival = Number(at);
  const departure = Number(until);
  const horizon = maxBreakMinutes * breakMinute;
  if (departure <= now || departure > now + horizon + sharedClockToleranceMs || arrival < now - horizon || departure <= arrival || departure - arrival > horizon) return null;
  return { placeId: meet, arrival, departure };
}

export function parseBreakRequest(query: Record<string, string | string[] | undefined>, places: Place[], points: BreakPoint[], now = Date.now()) {
  const meeting = parseBreakMeeting(query, places, now);
  const invite = query.meet === undefined ? parseBreakInvite(query, points, now) : null;
  const hasSharedLink = query.until !== undefined || query.from !== undefined || query.meet !== undefined;
  return { meeting, invite, invalidInvite: hasSharedLink && !meeting && !invite };
}
