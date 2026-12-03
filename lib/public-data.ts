import "server-only";
import { unstable_noStore as noStore } from "next/cache";
import type { AcademicEvent, CommunityEvent, Job, Offer, Place } from "@/lib/types";
import { facultyById, universityById } from "@/lib/universities";
import { createServiceClient, isSupabaseConfigured } from "@/lib/supabase-server";
import { verifiedFallbackData } from "@/lib/verified-data";
import { defaultCitySlug } from "@/lib/cities";
import { academicEventMatchesSelection, type StudySelection } from "@/lib/academic-events";
import { currentAcademicYear, isStudyYear } from "@/lib/study-years";
import { listRecords, updateRecord } from "@/lib/data-store";
import { deduplicatePlaces } from "@/lib/places";
import { legacyProfileIdentity, publicIdentityForRows } from "@/lib/profile-server";
import { fajnBenefits, fajnEducation, fajnSuitability, labelsFor } from "@/lib/job-feed/catalogs";
import { databasePlaceCategoryLabels, placeCategoryCodes, type PlaceCategoryCode } from "@/lib/place-community";
import { signedPlacePhotos } from "@/lib/place-community-server";

function fallbackAllowed() { return process.env.NODE_ENV !== "production" || process.env.ALLOW_VERIFIED_FALLBACK === "true"; }
const eventCategories: Record<string, AcademicEvent["category"]> = { semester_start: "Začátek semestru", semester_end: "Konec semestru", teaching: "Výuka", course_registration: "Registrace předmětů", course_enrollment: "Zápis předmětů", seminar_enrollment: "Zápis do seminárních skupin", enrollment_changes: "Změny zápisu", timetable_release: "Zveřejnění rozvrhu", exam: "Zkouškové období", final_exam_application: "Přihlášky ke státním zkouškám", holiday: "Prázdniny", dean_rector_leave: "Děkanské a rektorské volno", final_exam: "Státní závěrečné zkoušky", thesis_deadline: "Odevzdání závěrečných prací", matriculation: "Imatrikulace", graduation: "Promoce", internship: "Praxe", faculty_event: "Fakultní akce", registration: "Registrace předmětů", other: "Ostatní" };

export function eventFromRow(row: Record<string, unknown>): AcademicEvent {
  const universityId = row.university_id ? String(row.university_id) : undefined;
  const facultyId = row.faculty_id ? String(row.faculty_id) : undefined;
  const studyYears = Array.isArray(row.study_years) ? row.study_years.map(Number).filter(isStudyYear) : undefined;
  return { id: String(row.id), externalId: row.external_id ? String(row.external_id) : undefined, title: String(row.title), description: String(row.description || ""), category: eventCategories[String(row.category)] || "Ostatní", school: universityById(universityId)?.shortName || String(row.school || "Městská událost"), faculty: facultyById(facultyId)?.shortName || String(row.faculty || "Všechny fakulty"), start: String(row.starts_at), end: row.ends_at ? String(row.ends_at) : undefined, allDay: Boolean(row.all_day), timezone: String(row.timezone || "Europe/Prague"), academicYear: row.academic_year ? String(row.academic_year) : undefined, studyYears: studyYears?.length ? studyYears : undefined, source: String(row.source_name || "Veřejný zdroj"), sourceId: row.source_id ? String(row.source_id) : undefined, sourceUrl: String(row.source_url || ""), sourceDocumentTitle: row.source_document_title ? String(row.source_document_title) : undefined, sourcePage: row.source_page == null ? undefined : Number(row.source_page), sourceUpdatedAt: row.source_updated_at ? String(row.source_updated_at) : undefined, updatedAt: String(row.updated_at || row.source_updated_at || row.last_verified_at), lastVerifiedAt: String(row.last_verified_at || row.source_updated_at || row.updated_at), confidence: row.confidence == null ? undefined : Number(row.confidence), status: String(row.status || "approved") as AcademicEvent["status"], changeState: Boolean(row.is_cancelled) ? "cancelled" : String(row.change_state || "unchanged") as AcademicEvent["changeState"], revisionSequence: Number(row.revision_sequence || 0), previousVerifiedData: row.previous_verified_data && typeof row.previous_verified_data === "object" ? row.previous_verified_data as AcademicEvent["previousVerifiedData"] : undefined, changedAt: row.changed_at ? String(row.changed_at) : undefined, scope: String(row.scope_type || "city") as AcademicEvent["scope"], cityId: row.city_id ? String(row.city_id) : undefined, universityId, facultyId, programmeId: row.programme_id ? String(row.programme_id) : undefined };
}

export function placeFromRow(row: Record<string, unknown>): Place {
  const rawCategory=String(row.category); const categoryCode=(placeCategoryCodes.includes(rawCategory as PlaceCategoryCode) ? rawCategory : rawCategory === "print" || rawCategory === "service" ? "student_service" : "other") as PlaceCategoryCode;
  return { id: String(row.id), cityId: String(row.city_id), name: String(row.name), category: databasePlaceCategoryLabels[rawCategory] || "Ostatní", categoryCode, subcategory: row.subcategory ? String(row.subcategory) : undefined, address: String(row.address), hours: row.opening_hours ? String(row.opening_hours) : undefined, openingExceptions: row.opening_exceptions ? String(row.opening_exceptions) : undefined, website: String(row.website_url || row.source_url), reservationUrl: row.reservation_url ? String(row.reservation_url) : undefined, sourceUrl: String(row.source_url || row.website_url), lastVerifiedAt: String(row.last_verified_at || row.updated_at), openingHoursVerifiedAt: row.opening_hours_verified_at ? String(row.opening_hours_verified_at) : undefined, verificationStatus: String(row.verification_status || "needs_review") as Place["verificationStatus"], sourceSyncStatus: String(row.source_sync_status || row.verification_status || "needs_review") as Place["sourceSyncStatus"], sourceCheckedAt: row.source_checked_at ? String(row.source_checked_at) : undefined, accessConditions: row.access_conditions ? String(row.access_conditions) : undefined, accessType: row.access_type ? String(row.access_type) as Place["accessType"] : undefined, isicRequired: row.isic_required == null ? undefined : Boolean(row.isic_required), libraryCardRequired: row.library_card_required == null ? undefined : Boolean(row.library_card_required), registrationRequired: row.registration_required == null ? undefined : Boolean(row.registration_required), osmId: row.osm_id ? String(row.osm_id) : undefined, lat: Number(row.latitude), lng: Number(row.longitude), note: String(row.description || ""), whyVisit: row.why_visit ? String(row.why_visit) : undefined, priceLevel: row.price_level ? String(row.price_level) : undefined, studentDiscount: row.student_discount ? String(row.student_discount) : undefined, universityIds: row.university_id ? [String(row.university_id)] : undefined, facultyIds: row.faculty_id ? [String(row.faculty_id)] : undefined, origin: row.origin === "community" ? "community" : "official", studySuitable: row.study_suitable == null ? undefined : Boolean(row.study_suitable), studyMode: row.study_mode ? String(row.study_mode) as Place["studyMode"] : undefined, wifiAvailable: row.wifi_available == null ? undefined : Boolean(row.wifi_available), eduroamAvailable: row.eduroam_available == null ? undefined : Boolean(row.eduroam_available), outletsAvailable: row.outlets_available == null ? undefined : Boolean(row.outlets_available), computersAvailable: row.computers_available == null ? undefined : Boolean(row.computers_available), printingAvailable: row.printing_available == null ? undefined : Boolean(row.printing_available), copyingAvailable: row.copying_available == null ? undefined : Boolean(row.copying_available), scanningAvailable: row.scanning_available == null ? undefined : Boolean(row.scanning_available), reservable: row.reservable == null ? undefined : Boolean(row.reservable), eveningAccess: row.evening_access == null ? undefined : Boolean(row.evening_access), nonstopAccess: row.nonstop_access == null ? undefined : Boolean(row.nonstop_access), temporaryStatus: row.temporary_status ? String(row.temporary_status) as Place["temporaryStatus"] : undefined, accessibility: row.accessibility ? String(row.accessibility) as Place["accessibility"] : undefined, publicAccess: row.public_access == null ? undefined : Boolean(row.public_access), studentOnly: row.student_only == null ? undefined : Boolean(row.student_only), sourceLicense: row.source_license ? String(row.source_license) : undefined } as Place;
}

function offerFromRow(row: Record<string, unknown>): Offer {
  const cities = row.offer_cities as Array<{ city_id?: string }> | undefined;
  return { id: String(row.id), cityIds: cities?.map((item) => String(item.city_id)), title: String(row.title), category: String(row.category) as Offer["category"], partner: String(row.partner_name), discount: String(row.discount_label || "Studentská nabídka"), validTo: String(row.valid_to), conditions: String(row.conditions), url: String(row.destination_url), sourceUrl: String(row.source_url), lastVerifiedAt: String(row.last_verified_at || row.updated_at), requiresIsic: Boolean(row.requires_isic), sponsored: Boolean(row.is_sponsored), affiliate: Boolean(row.is_affiliate), featured: Boolean(row.is_featured), universityIds: row.university_id ? [String(row.university_id)] : undefined, facultyIds: row.faculty_id ? [String(row.faculty_id)] : undefined, lat: row.latitude == null ? undefined : Number(row.latitude), lng: row.longitude == null ? undefined : Number(row.longitude) };
}

export function jobFromRow(row: Record<string, unknown>): Job {
  const benefitCodes = Array.isArray(row.benefit_codes) ? row.benefit_codes.map(String) : [];
  const suitabilityCodes = Array.isArray(row.suitability_codes) ? row.suitability_codes.map(String) : [];
  const educationCode = row.minimum_education_external_id ? String(row.minimum_education_external_id) : undefined;
  const workload = String(row.workload || "");
  return { id: String(row.id), externalId: row.external_id ? String(row.external_id) : undefined, providerKey: row.provider_key ? String(row.provider_key) : undefined, cityId: row.city_id ? String(row.city_id) : undefined, locationMode: String(row.work_location_mode || "onsite") as Job["locationMode"], title: String(row.title), company: row.company_name ? String(row.company_name) : undefined, field: String(row.field) as Job["field"], type: String(row.work_type) as Job["type"], location: String(row.location), reward: row.reward_amount == null ? undefined : Number(row.reward_amount), rewardMin: row.reward_min == null ? undefined : Number(row.reward_min), rewardMax: row.reward_max == null ? undefined : Number(row.reward_max), rewardCurrency: row.reward_currency ? String(row.reward_currency) as Job["rewardCurrency"] : undefined, rewardUnit: row.reward_period ? String(row.reward_period) as Job["rewardUnit"] : undefined, workload: workload && workload !== "Neuvedeno" ? workload : undefined, contact: row.contact_public ? String(row.contact_public) : undefined, applyUrl: row.apply_url ? String(row.apply_url) : undefined, sourceUrl: row.source_url ? String(row.source_url) : undefined, sourceLabel: String(row.provider_key || "").startsWith("fajn-brigady") ? "Fajn-brigády.cz" : undefined, lastVerifiedAt: String(row.last_verified_at || row.updated_at), validTo: row.expires_at ? String(row.expires_at) : undefined, description: String(row.description || ""), featured: Boolean(row.is_featured), status: String(row.status) as Job["status"], universityIds: row.university_id ? [String(row.university_id)] : undefined, facultyIds: row.faculty_id ? [String(row.faculty_id)] : undefined, positionLabel: row.position_label ? String(row.position_label) : undefined, positionsCount: row.positions_count == null ? undefined : Number(row.positions_count), benefits: labelsFor(benefitCodes, fajnBenefits), suitability: labelsFor(suitabilityCodes, fajnSuitability), minimumEducation: educationCode ? fajnEducation[educationCode] : undefined };
}

async function universityIdsForCity(cityId: string) {
  const { data, error } = await createServiceClient().from("university_cities").select("university_id").eq("city_id", cityId);
  if (error) throw error;
  return (data || []).map((item) => String(item.university_id));
}

async function publicRows(table: "academic_events" | "places" | "offers" | "jobs", cityId: string, options: { excludeMapUtilities?: boolean } = {}) {
  if (!isSupabaseConfigured()) return null;
  const client = createServiceClient();
  if (table === "academic_events") {
    const ids = await universityIdsForCity(cityId);
    const audience = [`city_id.eq.${cityId}`, "and(city_id.is.null,scope_type.eq.national)", ...(ids.length ? [`and(city_id.is.null,university_id.in.(${ids.join(",")}))`] : [])].join(",");
    const { data, error } = await client.from(table).select("*").eq("status", "approved").eq("is_demo", false).eq("verification_status", "verified").eq("is_cancelled", false).or(audience).order("starts_at");
    if (error) throw error; return data as Record<string, unknown>[];
  }
  if (table === "offers") {
    const { data, error } = await client.from(table).select("*,offer_cities!inner(city_id)").eq("status", "approved").eq("is_demo", false).eq("verification_status", "verified").eq("offer_cities.city_id", cityId).gte("valid_to", new Date().toISOString().slice(0, 10)).order("is_featured", { ascending: false });
    if (error) throw error; return data as Record<string, unknown>[];
  }
  if (table === "jobs") {
    const { data, error } = await client.from(table).select("*").eq("status", "approved").eq("is_demo", false).eq("verification_status", "verified").or(`expires_at.is.null,expires_at.gte.${new Date().toISOString()}`).eq("city_id", cityId).order("is_featured", { ascending: false });
    if (error) throw error; return data as Record<string, unknown>[];
  }
  let query = client.from(table).select("*").eq("status", "approved").eq("is_demo", false).eq("verification_status", "verified").eq("city_id", cityId);
  if (options.excludeMapUtilities) query = query.not("category", "in", "(public_toilet,drinking_fountain,bench)");
  const { data, error } = await query.order("name");
  if (error) throw error; return data as Record<string, unknown>[];
}

export async function getAcademicEvents(cityId = defaultCitySlug, selection: StudySelection = {}) { noStore(); const rows = await publicRows("academic_events", cityId); const events = rows ? rows.map(eventFromRow) : fallbackAllowed() && cityId === "brno" ? verifiedFallbackData.academic_events : []; const academicYear = currentAcademicYear(); return events.filter((event) => event.academicYear === academicYear && academicEventMatchesSelection(event, selection)); }
export async function getAcademicCalendarEvents(cityId = defaultCitySlug, selection: StudySelection = {}) {
  noStore();
  if (!isSupabaseConfigured()) return getAcademicEvents(cityId, selection);
  const ids = await universityIdsForCity(cityId);
  const audience = [`city_id.eq.${cityId}`, "and(city_id.is.null,scope_type.eq.national)", ...(ids.length ? [`and(city_id.is.null,university_id.in.(${ids.join(",")}))`] : [])].join(",");
  const { data, error } = await createServiceClient().from("academic_events").select("*").in("status", ["approved", "archived"]).eq("is_demo", false).eq("verification_status", "verified").or(audience).order("starts_at");
  if (error) throw error;
  const academicYear = currentAcademicYear();
  return (data || []).map((row) => eventFromRow(row as Record<string, unknown>))
    .filter((event) => event.academicYear === academicYear && (event.status === "approved" || event.changeState === "cancelled") && academicEventMatchesSelection(event, selection));
}
export async function archiveExpiredCommunityEvents() {
  const now = Date.now();
  const rows = await listRecords("community_events");
  const expired = rows.filter((row) => row.status === "published" && new Date(String(row.ends_at || row.starts_at)).getTime() < now);
  await Promise.all(expired.map((row) => updateRecord("community_events", String(row.id), { status: "archived", archived_at: new Date().toISOString() })));
  return expired.length;
}
export async function getCommunityEvents(cityId = defaultCitySlug, viewerId?: string): Promise<CommunityEvent[]> {
  noStore();
  const now = Date.now();
  const rows = await listRecords("community_events", { city_id: cityId, status: "published" });
  let visible = rows.filter((row) => row.city_id === cityId && row.status === "published" && new Date(String(row.ends_at || row.starts_at)).getTime() >= now).sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at)));
  if (viewerId && isSupabaseConfigured()) { const { data: blocks } = await createServiceClient().from("profile_blocks").select("blocked_id").eq("blocker_id", viewerId); const blocked = new Set((blocks || []).map((row) => String(row.blocked_id))); visible = visible.filter((row) => !blocked.has(String(row.author_id || ""))); }
  const identities = await publicIdentityForRows(visible.map((row) => row.author_id));
  return visible.map((row) => ({ id: String(row.id), cityId: String(row.city_id), title: String(row.title), category: String(row.category) as CommunityEvent["category"], startsAt: String(row.starts_at), endsAt: row.ends_at ? String(row.ends_at) : undefined, venue: String(row.venue), description: String(row.description), isFree: Boolean(row.is_free), priceAmount: row.price_amount == null ? undefined : Number(row.price_amount), currency: "CZK", eventUrl: row.event_url ? String(row.event_url) : undefined, imageUrl: row.image_url ? String(row.image_url) : undefined, organizer: row.organizer ? String(row.organizer) : undefined, sourceType: row.source_type === "external" ? "external" as const : "community" as const, sourceUrl: row.source_url ? String(row.source_url) : undefined, sourceExternalId: row.source_external_id ? String(row.source_external_id) : undefined, lastVerifiedAt: row.last_verified_at ? String(row.last_verified_at) : undefined, universityId: row.university_id ? String(row.university_id) : undefined, facultyId: row.faculty_id ? String(row.faculty_id) : undefined, attendanceMode: row.attendance_mode ? String(row.attendance_mode) as CommunityEvent["attendanceMode"] : "in_person", createdAt: String(row.created_at), interestCount: Number(row.interest_count || 0), interestLast24h: Number(row.interest_last_24h || 0), author: row.source_type === "community" ? row.author_id ? identities.get(String(row.author_id)) || legacyProfileIdentity : legacyProfileIdentity : undefined }));
}
export async function getPlaces(cityId = defaultCitySlug, options: { includeMapUtilities?: boolean } = {}) { noStore(); const includeMapUtilities = options.includeMapUtilities !== false; const rows = await publicRows("places", cityId, { excludeMapUtilities: !includeMapUtilities }); if(rows){const submissionIds=[...new Set(rows.map((row)=>String(row.community_submission_id||"")).filter(Boolean))];const coverBySubmission=new Map<string,string>();if(submissionIds.length){const {data:photoRows}=await createServiceClient().from("place_submission_photos").select("submission_id,storage_path,sort_order").in("submission_id",submissionIds).eq("is_published",true).order("sort_order");const signed=await signedPlacePhotos((photoRows||[]) as Record<string,unknown>[]);for(const photo of signed)if(!coverBySubmission.has(String(photo.submission_id)))coverBySubmission.set(String(photo.submission_id),photo.url);}return deduplicatePlaces(rows.map((row)=>({...placeFromRow(row),coverImageUrl:coverBySubmission.get(String(row.community_submission_id||""))})));}const places=fallbackAllowed()&&cityId==="brno"?verifiedFallbackData.places:[];return deduplicatePlaces(includeMapUtilities?places:places.filter((place)=>!['public_toilet','drinking_fountain','bench'].includes(place.categoryCode||''))); }
export async function getOffers(cityId = defaultCitySlug) { noStore(); const rows = await publicRows("offers", cityId); return rows ? rows.map(offerFromRow) : fallbackAllowed() && cityId === "brno" ? verifiedFallbackData.offers.filter((item) => !item.cityIds?.length || item.cityIds.includes(cityId)) : []; }
export async function getJobs(cityId = defaultCitySlug) {
  noStore(); const rows = await publicRows("jobs", cityId); if (rows) return rows.map(jobFromRow);
  const localRows = await listRecords("jobs");
  if (localRows.length) return localRows.filter((row) => row.status === "approved" && row.verification_status === "verified" && !row.is_demo && (!row.expires_at || new Date(String(row.expires_at)).getTime() >= Date.now()) && row.city_id === cityId).map(jobFromRow);
  return fallbackAllowed() && cityId === "brno" ? verifiedFallbackData.jobs.filter((item) => item.cityId === cityId) : [];
}
