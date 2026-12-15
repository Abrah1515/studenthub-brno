import { getListingViewer, listingReadError } from "@/lib/listing-visibility";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { defaultCitySlug } from "@/lib/cities";
import { getPublishedCity } from "@/lib/city-data";
import { deleteRecord, insertRecord, listRecords, updateRecord } from "@/lib/data-store";
import { filterMarketplaceListings } from "@/lib/marketplace-public";
import { cleanMarketplaceText, consumeMarketplaceLimit, getOwnedMarketplaceListings, getPublicMarketplaceListings, marketplaceAbuseBlocked, marketplaceDuplicateFingerprint, marketplaceHash, prohibitedMarketplaceReason, recordMarketplaceHistory, removeMarketplacePhotos, sanitizeAndUploadMarketplacePhoto } from "@/lib/marketplace-server";
import { requestFingerprint } from "@/lib/rate-limit";
import { marketplaceListingSchema } from "@/lib/schemas";
import { isSupabaseConfigured } from "@/lib/supabase-server";
import { getCurrentAccount } from "@/lib/user-auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  try {
    const source = new URL(request.url); const cityId = source.searchParams.get("city") || defaultCitySlug;
    if (!await getPublishedCity(cityId)) return NextResponse.json({ message: "Město není aktivní." }, { status: 404 });
    const viewer = await getListingViewer(); const mine = source.searchParams.get("scope") === "mine";
    if (mine && !viewer) return NextResponse.json({ message: "Pro zobrazení vlastních inzerátů se přihlaste." }, { status: 401 });
    const items = mine ? await getOwnedMarketplaceListings(viewer!.id, cityId) : await getPublicMarketplaceListings(cityId, viewer?.id);
    const number = (key: string) => { const value = source.searchParams.get(key); return value && /^\d+$/.test(value) ? Number(value) : undefined; };
    const filtered = filterMarketplaceListings(items, { q: source.searchParams.get("q") || undefined, listingType: source.searchParams.get("type") || undefined, category: source.searchParams.get("category") || undefined, university: source.searchParams.get("university") || undefined, faculty: source.searchParams.get("faculty") || undefined, subject: source.searchParams.get("subject") || undefined, teacher: source.searchParams.get("teacher") || undefined, year: number("year"), format: source.searchParams.get("format") || undefined, condition: source.searchParams.get("condition") || undefined, status: source.searchParams.get("status") || undefined, minPrice: number("minPrice"), maxPrice: number("maxPrice"), location: source.searchParams.get("location") || undefined, sort: source.searchParams.get("sort") || undefined });
    return NextResponse.json({ items: filtered }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) { return listingReadError(error); }
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) return NextResponse.json({ message: "Vytvoření inzerátu vyžaduje připojený Supabase Auth." }, { status: 503 });
  const account = await getCurrentAccount(); if (!account) return NextResponse.json({ message: "Pro vložení inzerátu se přihlaste." }, { status: 401 });
  if (account.accountStatus !== "active") return NextResponse.json({ message: "Váš účet má publikování pozastavené." }, { status: 403 });
  if (!account.complete) return NextResponse.json({ message: "Před vložením inzerátu doplňte profil a přijměte pravidla komunity.", profileRequired: true }, { status: 428 });
  const creationLimit = await consumeMarketplaceLimit(request, "create", 3, 24 * 60 * 60, account.id);
  if (creationLimit.status === "error") { console.error("marketplace_rate_limit_failed", { action: "create", code: creationLimit.code }); return NextResponse.json({ message: "Ochranu proti spamu se nepodařilo ověřit. Zkuste to prosím později." }, { status: 503 }); }
  if (creationLimit.status === "limited") return NextResponse.json({ message: "Denní limit inzerátů byl vyčerpán. Zkuste to později." }, { status: 429 });
  const form = await request.formData().catch(() => null); if (!form) return NextResponse.json({ message: "Formulář se nepodařilo přečíst." }, { status: 422 });
  const optionalNumber = (key: string) => { const value = String(form.get(key) || "").trim(); return value ? Number(value) : undefined; }; const priceMode = String(form.get("priceMode") || "fixed");
  const parsed = marketplaceListingSchema.safeParse({ listingType: form.get("listingType"), category: form.get("category"), title: form.get("title"), shortDescription: form.get("shortDescription"), description: form.get("description"), priceMode, priceAmount: priceMode === "free" ? 0 : optionalNumber("priceAmount"), priceScope: form.get("priceScope"), universityId: form.get("universityId") || "", facultyId: form.get("facultyId") || "", studyProgram: form.get("studyProgram") || "", subjectName: form.get("subjectName") || "", subjectCode: form.get("subjectCode") || "", teacherName: form.get("teacherName") || "", recommendedYear: optionalNumber("recommendedYear"), semester: form.get("semester"), academicYear: form.get("academicYear") || "", materialFormat: form.get("materialFormat"), itemCondition: form.get("itemCondition") || "", handoffMethod: form.get("handoffMethod"), handoffLocation: form.get("handoffLocation") || "", copyrightConfirmed: String(form.get("copyrightConfirmed")) === "true", ownNotesConfirmed: String(form.get("ownNotesConfirmed")) === "true", company: form.get("company") || "", cityId: form.get("cityId") || defaultCitySlug });
  if (!parsed.success) return NextResponse.json({ message: "Zkontrolujte vyplněné údaje.", issues: parsed.error.flatten().fieldErrors }, { status: 422 });
  const city = await getPublishedCity(parsed.data.cityId || defaultCitySlug); if (!city) return NextResponse.json({ message: "Město není aktivní." }, { status: 422 });
  const photos = form.getAll("photos").filter((value): value is File => value instanceof File && value.size > 0); if (photos.length > 3) return NextResponse.json({ message: "Lze přidat nejvýše tři fotografie." }, { status: 422 });
  const clean = { title: cleanMarketplaceText(parsed.data.title), shortDescription: cleanMarketplaceText(parsed.data.shortDescription), description: cleanMarketplaceText(parsed.data.description, true), studyProgram: cleanMarketplaceText(parsed.data.studyProgram || ""), subjectName: cleanMarketplaceText(parsed.data.subjectName || ""), subjectCode: cleanMarketplaceText(parsed.data.subjectCode || ""), teacherName: cleanMarketplaceText(parsed.data.teacherName || ""), handoffLocation: cleanMarketplaceText(parsed.data.handoffLocation || "") };
  const sellerEmail = account.email.toLowerCase(); const sellerEmailHash = marketplaceHash(sellerEmail); const requestHash = requestFingerprint(request);
  if (await marketplaceAbuseBlocked(sellerEmailHash, requestHash)) return NextResponse.json({ message: "Z tohoto účtu nyní nelze zveřejnit další inzerát." }, { status: 403 });
  const duplicateFingerprint = marketplaceDuplicateFingerprint({ title: clean.title, category: parsed.data.category, subjectCode: clean.subjectCode });
  const duplicate = (await listRecords("marketplace_listings")).some((row) => row.seller_id === account.id && row.duplicate_fingerprint === duplicateFingerprint && ["active", "reserved", "hidden"].includes(String(row.status)));
  if (duplicate) return NextResponse.json({ message: "Stejný inzerát už jste vytvořili." }, { status: 409 });
  const id = randomUUID(); const now = new Date().toISOString(); const rejection = prohibitedMarketplaceReason(clean);
  const base = { id, seller_id: account.id, city_id: city.id, listing_type: parsed.data.listingType, category: parsed.data.category, title: clean.title, short_description: clean.shortDescription, description: clean.description, price_mode: parsed.data.priceMode, price_amount: parsed.data.priceMode === "free" ? 0 : parsed.data.priceAmount ?? null, price_scope: parsed.data.priceScope, university_id: parsed.data.universityId || account.universityId || null, faculty_id: parsed.data.facultyId || account.facultyId || null, study_program: clean.studyProgram || null, subject_name: clean.subjectName || null, subject_code: clean.subjectCode || null, teacher_name: clean.teacherName || null, recommended_year: parsed.data.recommendedYear || null, semester: parsed.data.semester, academic_year: parsed.data.academicYear || null, material_format: parsed.data.materialFormat, item_condition: parsed.data.materialFormat === "digital" ? null : parsed.data.itemCondition, handoff_method: parsed.data.handoffMethod, handoff_location: clean.handoffLocation || null, public_alias: account.displayName, seller_email: sellerEmail, seller_email_hash: sellerEmailHash, request_fingerprint: requestHash, email_verified_at: now, duplicate_fingerprint: duplicateFingerprint, copyright_confirmed: true, own_notes_confirmed: parsed.data.category === "own_notes" ? parsed.data.ownNotesConfirmed : false, privacy_consent_at: now, status: rejection ? "rejected" : "active", automated_rejection_reason: rejection, published_at: rejection ? null : now, expires_at: rejection ? null : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() };
  const saved = await insertRecord("marketplace_listings", base); await recordMarketplaceHistory(id, rejection ? "rejected" : "created", null, base.status, "seller", rejection ? { reason: rejection } : { account: true });
  if (rejection) return NextResponse.json({ message: rejection }, { status: 422 });
  const uploaded: Record<string, unknown>[] = [];
  try { for (let index = 0; index < photos.length; index += 1) uploaded.push(await sanitizeAndUploadMarketplacePhoto(photos[index], id, index)); for (const photo of uploaded) await insertRecord("marketplace_listing_photos", photo); }
  catch (error) { await removeMarketplacePhotos(uploaded.map((photo) => photo.storage_path)); for (const photo of uploaded) await deleteRecord("marketplace_listing_photos", String(photo.id)).catch(() => null); await updateRecord("marketplace_listings", id, { status: "rejected", automated_rejection_reason: "Fotografie neprošla bezpečnostní kontrolou." }); await recordMarketplaceHistory(id, "rejected", "active", "rejected", "system", { reason: "unsafe_image" }); return NextResponse.json({ message: error instanceof Error ? error.message : "Fotografie neprošla bezpečnostní kontrolou." }, { status: 422 }); }
  return NextResponse.json({ id: String(saved.id), href: `/${city.slug}/burza/${saved.id}`, message: "Inzerát je zveřejněný a můžete jej spravovat ze svého profilu." }, { status: 201 });
}
