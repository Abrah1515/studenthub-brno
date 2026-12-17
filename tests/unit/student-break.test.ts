import { describe, expect, it } from "vitest";
import {
  breakCandidatePlaces, breakInviteUrl, breakMeetingUrl, breakMinute, estimateWalkingMinutes,
  parseBreakInvite, parseBreakMeeting, planStudentBreak, type BreakPoint,
} from "@/lib/student-break";
import type { Place } from "@/lib/types";

const now = Date.parse("2026-12-17T10:00:00+01:00");
const point = { lat: 49.2267, lng: 16.5757 };
const far = { lat: point.lat + 0.009, lng: point.lng };
const library: Place = {
  id: "library", cityId: "brno", name: "Knihovna", category: "Knihovna", address: "Technická",
  hours: "Po–Pá 9:00–18:00", website: "https://example.com", sourceUrl: "https://example.com",
  lastVerifiedAt: "2026-12-16", verificationStatus: "verified", note: "", ...point,
};
const participant = { from: point, to: point, until: now + 60 * breakMinute };
const publicPoints: BreakPoint[] = [
  { ...point, id: "campus:first", label: "Areál A", kind: "campus" },
  { ...far, id: "campus:other", label: "Areál B", kind: "campus" },
];

describe("Mám volno", () => {
  it("počítá obě pěší cesty, rezervu a dostatek času na samotnou aktivitu", () => {
    const time = estimateWalkingMinutes(far, point);
    expect(time).toBeGreaterThan(0);
    const [plan] = planStudentBreak([library], "study", [{ ...participant, from: far }], now);
    expect(plan.legs).toEqual([{ outbound: time, returning: 0 }]);
    expect(plan.stayMinutes).toBe(60 - time - 10);
    expect(plan.departure).toBe(participant.until - 10 * breakMinute);
    expect(planStudentBreak([library], "study", [{ ...participant, from: far, to: far, until: now + 30 * breakMinute }], now)).toEqual([]);
  });

  it("zkrátí návštěvu podle známé otevírací doby a vyřadí zavřená či neověřená místa", () => {
    const closeEarly = { ...library, hours: "Po–Pá 9:00–10:20" };
    const closed = { ...library, id: "closed", hours: "Po–Pá 11:00–18:00" };
    const unknown = { ...library, id: "unknown", hours: "Provoz se mění podle období." };
    const review = { ...library, id: "review", verificationStatus: "needs_review" as const };
    const temporary = { ...library, id: "temporary", temporaryStatus: "temporarily_closed" as const };
    expect(breakCandidatePlaces([review, temporary])).toEqual([]);
    const plans = planStudentBreak([closeEarly, closed, unknown], "study", [participant], now);
    expect(plans.map(plan => plan.place.id)).toEqual(["library", "unknown"]);
    expect(plans[0]).toMatchObject({ stayMinutes: 20, hoursConfirmed: true });
    expect(plans[1].hoursConfirmed).toBe(false);
    expect(planStudentBreak([library], "coffee", [participant], now)).toEqual([]);
  });

  it("najde čas setkání podle pozdějšího příchodu a dřívějšího odchodu obou studentů", () => {
    const [plan] = planStudentBreak([library], "study", [
      participant, { from: point, to: point, until: now + 35 * breakMinute },
    ], now);
    expect(plan.stayMinutes).toBe(25);
    expect(plan.legs).toHaveLength(2);
  });

  it("načte platnou pozvánku pouze pro existující veřejné body a platný čas", () => {
    const invite = { fromId: "campus:first", toId: "campus:other", until: now + 45 * breakMinute, activity: "study" as const };
    const url = new URL(breakInviteUrl("/brno/mam-volno", invite), "https://studenthub.invalid");
    const query = Object.fromEntries(url.searchParams);
    expect(parseBreakInvite(query, publicPoints, now)).toEqual(invite);
    expect(parseBreakInvite({ ...query, from: "current" }, publicPoints, now)).toBeNull();
    expect(parseBreakInvite({ ...query, until: String(now - 1) }, publicPoints, now)).toBeNull();
    expect(parseBreakInvite({ ...query, until: String(now + 182 * breakMinute) }, publicPoints, now)).toBeNull();
    expect([...url.searchParams.keys()]).toEqual(["from", "to", "until", "activity"]);
  });

  it("přijme tříhodinovou pozvánku z rychlejších hodin a zachová maximální délku plánu", () => {
    const until = now + 180 * breakMinute + 10_000;
    const invite = { from: publicPoints[0].id, to: publicPoints[0].id, until: String(until), activity: "study" };
    expect(parseBreakInvite(invite, publicPoints, now)?.until).toBe(until);
    const [plan] = planStudentBreak([library], "study", [{ from: point, to: point, until }], now);
    expect(plan.departure).toBe(now + 170 * breakMinute);
    expect(planStudentBreak([library], "study", [{ from: point, to: point, until: now + 182 * breakMinute }], now)).toEqual([]);
    expect(parseBreakMeeting({ meet: library.id, at: String(now + 10_000), until: String(until) }, [library], now)).not.toBeNull();
  });

  it("sdílený návrh setkání obsahuje jen veřejné místo a čas", () => {
    const meeting = { placeId: library.id, arrival: now + 5 * breakMinute, departure: now + 30 * breakMinute };
    const url = new URL(breakMeetingUrl("/brno/mam-volno", meeting), "https://studenthub.invalid");
    const query = Object.fromEntries(url.searchParams);
    expect(parseBreakMeeting(query, [library], now)).toEqual(meeting);
    expect(parseBreakMeeting(query, [], now)).toBeNull();
    expect(parseBreakMeeting(query, [library], meeting.departure)).toBeNull();
    expect([...url.searchParams.keys()]).toEqual(["meet", "at", "until"]);
  });
});
