import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { communityEventFingerprint, publicCommunityEvent, removeCommunityImage, sanitizeAndUploadCommunityImage, sanitizePlainText } from "@/lib/community-events";
import { defaultCitySlug } from "@/lib/cities";
import { getPublishedCity } from "@/lib/city-data";
import { installationIdentity } from "@/lib/installation";
import { insertRecord, listRecords, listWatcherRecords } from "@/lib/data-store";
import { legacyProfileIdentity, publicIdentityForRows } from "@/lib/profile-server";
import { getCommunityEvents } from "@/lib/public-data";
import { allowRequest, requestFingerprint } from "@/lib/rate-limit";
import { communityEventSchema } from "@/lib/schemas";
import { isSupabaseConfigured } from "@/lib/supabase-server";
import { getCurrentAccount } from "@/lib/user-auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const source = new URL(request.url); const cityId = source.searchParams.get("city") || defaultCitySlug; const mine = source.searchParams.get("scope") === "mine";
  if (!await getPublishedCity(cityId)) return NextResponse.json({ message: "Město není aktivní." }, { status: 404 });
  const viewer = await getCurrentAccount();
  if (mine) {
    if (!viewer) return NextResponse.json({ message: "Pro zobrazení vlastních akcí se přihlaste." }, { status: 401 });
    const rows = (await listRecords("community_events", { city_id: cityId, author_id: viewer.id })).filter(row => row.status !== "deleted");
    const identity = (await publicIdentityForRows([viewer.id], viewer.id)).get(viewer.id) || legacyProfileIdentity;
    return NextResponse.json({ items: rows.sort((a, b) => String(a.starts_at).localeCompare(String(b.starts_at))).map((row) => ({ ...publicCommunityEvent(row, identity), owned: true, status: row.status })) }, { headers: { "Cache-Control": "private, no-store" } });
  }
  const identity = installationIdentity(request);
  const [events, installations] = await Promise.all([
    getCommunityEvents(cityId, viewer?.id),
    identity.isNew ? [] : listRecords("anonymous_installations", { token_hash: identity.hash }),
  ]);
  const interests = installations[0] ? await listWatcherRecords("community_event_interests", { installation_id: String(installations[0].id) }) : [];
  const selected = new Set(interests.map(row => row.event_id));
  return NextResponse.json({ items: events.map(event => ({ ...event, interested: selected.has(event.id) })) },
    { headers: { "Cache-Control": "private, no-store" } });
}

export async function POST(request: Request) {
  if (!isSupabaseConfigured()) return NextResponse.json({ message: "Přidání akce vyžaduje připojený Supabase Auth." }, { status: 503 });
  const account = await getCurrentAccount(); if (!account) return NextResponse.json({ message: "Pro přidání akce se přihlaste." }, { status: 401 });
  if (account.accountStatus !== "active") return NextResponse.json({ message: "Váš účet má publikování pozastavené." }, { status: 403 });
  if (!account.complete) return NextResponse.json({ message: "Před přidáním akce doplňte profil a přijměte pravidla komunity.", profileRequired: true }, { status: 428 });
  if (!allowRequest(`community-event-ip:${requestFingerprint(request)}`, 5, 24 * 60 * 60 * 1000) || !allowRequest(`community-event-user:${account.id}`, 3, 24 * 60 * 60 * 1000)) return NextResponse.json({ message: "Denní limit přidaných akcí byl vyčerpán." }, { status: 429 });
  const form = await request.formData().catch(() => null); if (!form) return NextResponse.json({ message: "Formulář se nepodařilo přečíst." }, { status: 422 });
  const rawPrice = String(form.get("priceAmount") || "").trim();
  const parsed = communityEventSchema.safeParse({ title: form.get("title"), category: form.get("category"), startsAt: form.get("startsAt"), endsAt: form.get("endsAt") || "", venue: form.get("venue"), description: form.get("description"), isFree: String(form.get("isFree")) === "true", priceAmount: rawPrice || undefined, eventUrl: form.get("eventUrl") || "", publicVenueConsent: String(form.get("publicVenueConsent")) === "true", company: form.get("company") || "", cityId: form.get("cityId") || defaultCitySlug });
  if (!parsed.success) return NextResponse.json({ message: "Zkontrolujte vyplněné údaje.", issues: parsed.error.flatten().fieldErrors }, { status: 422 });
  const city = await getPublishedCity(parsed.data.cityId || defaultCitySlug); if (!city) return NextResponse.json({ message: "Město není aktivní." }, { status: 422 });
  const clean = { title: sanitizePlainText(parsed.data.title), venue: sanitizePlainText(parsed.data.venue), description: sanitizePlainText(parsed.data.description, true) };
  const fingerprint = communityEventFingerprint({ cityId: city.id, title: clean.title, startsAt: parsed.data.startsAt, venue: clean.venue });
  const duplicate = (await listRecords("community_events")).some((row) => row.author_id === account.id && row.city_id === city.id && row.duplicate_fingerprint === fingerprint && ["pending", "published", "hidden"].includes(String(row.status)));
  if (duplicate) return NextResponse.json({ message: "Stejná akce už byla přidána." }, { status: 409 });
  const id = randomUUID(); const image = form.get("image"); let imageUrl: string | undefined;
  try {
    if (image instanceof File && image.size) imageUrl = await sanitizeAndUploadCommunityImage(image, id);
    const saved = await insertRecord("community_events", { id, author_id: account.id, city_id: city.id, title: clean.title, category: parsed.data.category, starts_at: parsed.data.startsAt, ends_at: parsed.data.endsAt || null, venue: clean.venue, description: clean.description, is_free: parsed.data.isFree, price_amount: parsed.data.isFree ? null : parsed.data.priceAmount, currency: "CZK", event_url: parsed.data.eventUrl || null, image_url: imageUrl || null, organizer: account.displayName, source_type: "community", duplicate_fingerprint: fingerprint, status: account.trustedEventPublisher ? "published" : "pending", report_count: 0 }) as Record<string, unknown>;
    const identity = (await publicIdentityForRows([account.id], account.id)).get(account.id) || legacyProfileIdentity;
    const published = saved.status === "published";
    return NextResponse.json({ item: publicCommunityEvent(saved, identity), published, status: saved.status, message: published ? "Akce je zveřejněná a můžete ji spravovat ze svého profilu." : "Akce byla bezpečně uložena a čeká na schválení moderátorem." }, { status: 201 });
  } catch (error) {
    if (imageUrl) await removeCommunityImage(imageUrl); const duplicateError = typeof error === "object" && error && "code" in error && error.code === "23505";
    return NextResponse.json({ message: duplicateError ? "Stejná akce už byla přidána." : error instanceof Error ? error.message : "Akci se nepodařilo uložit." }, { status: duplicateError ? 409 : 422 });
  }
}
