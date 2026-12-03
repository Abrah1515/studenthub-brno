import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { allowRequest, requestFingerprint } from "@/lib/rate-limit";
import { insertRecord, listRecords } from "@/lib/data-store";
import { publicMarketplaceListing } from "@/lib/marketplace-public";
import type { MarketplaceListing } from "@/lib/marketplace-types";
import { legacyProfileIdentity, publicIdentityForRows } from "@/lib/profile-server";
import { createServiceClient, isSupabaseConfigured } from "@/lib/supabase-server";

export const marketplaceImageBucket = "marketplace-images";
const publicStatuses = new Set(["active", "reserved", "sold"]);

export function cleanMarketplaceText(value: string, multiline = false) {
  const clean = value.replace(/<[^>]*>/g, " ").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  return multiline ? clean.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim() : clean.replace(/\s+/g, " ").trim();
}

export function marketplaceHash(value: string) { return createHash("sha256").update(value).digest("hex"); }
export function marketplaceDuplicateFingerprint(input: { title: string; category: string; subjectCode?: string }) { return marketplaceHash([input.title, input.category, input.subjectCode || ""].map((value) => cleanMarketplaceText(value).normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase()).join("|")); }

export function prohibitedMarketplaceReason(input: { title: string; shortDescription: string; description: string }) {
  const text = `${input.title}\n${input.shortDescription}\n${input.description}`.normalize("NFKD").replace(/\p{Diacritic}/gu, "").toLowerCase();
  const patterns: Array<[RegExp, string]> = [
    [/naskenovan|scan(?:y|u|em)?\s+(?:ucebnice|skript)|pdf\s+(?:ucebnice|skript|knihy)|e-?knih.*(?:kopie|zdarma)/, "Nabídka pravděpodobně obsahuje nelegální digitální kopii."],
    [/(?:otazk|odpoved|reseni).{0,30}(?:zkous|testu|zapoctu)|vypracovan.{0,30}(?:zkous|test)/, "Nabídka pravděpodobně obsahuje zadání nebo odpovědi ke zkoušce."],
    [/(?:hotov|vyresen).{0,30}(?:ukol|projekt|semestr)|odevzdam za tebe|napisu za tebe/, "Nabídka pravděpodobně podporuje akademické podvádění."],
    [/nahravk.{0,20}prednask|material.{0,20}vyucujic.{0,20}bez/, "Nabídka pravděpodobně šíří materiál vyučujícího bez svolení."],
  ];
  return patterns.find(([pattern]) => pattern.test(text))?.[1] || null;
}

export function marketplaceEmailConfigured() { return Boolean(process.env.RESEND_API_KEY && (process.env.MARKETPLACE_FROM_EMAIL || process.env.CONTACT_FROM_EMAIL)); }
async function sendMarketplaceEmail(input: { to: string; subject: string; text: string; replyTo?: string }) {
  const apiKey = process.env.RESEND_API_KEY; const from = process.env.MARKETPLACE_FROM_EMAIL || process.env.CONTACT_FROM_EMAIL;
  if (!apiKey || !from) return { ok: false, reason: "missing_configuration" as const };
  const response = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" }, body: JSON.stringify({ from, to: [input.to], subject: input.subject, text: input.text, ...(input.replyTo ? { reply_to: input.replyTo } : {}) }), cache: "no-store" }).catch(() => null);
  if (!response?.ok) return { ok: false, reason: "delivery_failed" as const };
  const payload = await response.json().catch(() => ({})) as { id?: string };
  return { ok: true, id: payload.id || null } as const;
}

export async function relayMarketplaceContact(input: { sellerEmail: string; buyerEmail: string; title: string; message: string }) {
  return sendMarketplaceEmail({ to: input.sellerEmail, replyTo: input.buyerEmail, subject: `[StudentHub Burza] Zájem o: ${input.title}`, text: `Na váš inzerát ve Studentské burze přišla zpráva.\n\nE-mail zájemce: ${input.buyerEmail}\n\n${input.message}\n\nOdpovězte přímo na tento e-mail. StudentHub není stranou obchodu, nepřijímá platby a negarantuje předání.` });
}

export type MarketplaceLimitDecision =
  | { status: "allowed" }
  | { status: "limited" }
  | { status: "error"; code: string };

export function marketplaceRateLimitKey(request: Request, accountId?: string) {
  const identity = accountId?.trim().toLowerCase();
  const scope = identity ? `account:${identity}` : `network:${requestFingerprint(request)}`;
  return marketplaceHash(`marketplace:${scope}`).slice(0, 24);
}

export async function consumeMarketplaceLimit(request: Request, action: string, limit: number, windowSeconds: number, accountId?: string): Promise<MarketplaceLimitDecision> {
  const keyHash = marketplaceRateLimitKey(request, accountId);
  if (!/^[a-f0-9]{24}$/.test(keyHash) || !/^[a-z][a-z0-9_-]{1,39}$/.test(action)) return { status: "error", code: "invalid_parameters" };
  if (!isSupabaseConfigured()) return { status: allowRequest(`marketplace:${action}:${keyHash}`, limit, windowSeconds * 1000) ? "allowed" : "limited" };
  const { data, error } = await createServiceClient().rpc("consume_marketplace_rate_limit", { p_key_hash: keyHash, p_action: action, p_limit: limit, p_window_seconds: windowSeconds });
  if (error) return { status: "error", code: error.code || "rpc_failed" };
  return { status: data === true ? "allowed" : "limited" };
}

function actualImageMime(bytes: Buffer) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))) return "image/png";
  if (bytes.length >= 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

export async function sanitizeAndUploadMarketplacePhoto(file: File, listingId: string, sortOrder: number) {
  if (file.size < 1 || file.size > 5 * 1024 * 1024) throw new Error("Každá fotografie může mít nejvýše 5 MB.");
  const bytes = Buffer.from(await file.arrayBuffer()); const detected = actualImageMime(bytes);
  if (!detected || !["image/jpeg", "image/png", "image/webp"].includes(detected) || file.type !== detected) throw new Error("Fotografie musí být skutečný JPEG, PNG nebo WebP. PDF, SVG a dokumenty nejsou povoleny.");
  if (!isSupabaseConfigured()) throw new Error("Nahrání fotografií vyžaduje připojené produkční úložiště.");
  const { createCanvas, loadImage } = await import("@napi-rs/canvas"); const source = await loadImage(bytes).catch(() => null);
  if (!source || source.width < 1 || source.height < 1 || source.width > 12000 || source.height > 12000) throw new Error("Fotografii se nepodařilo bezpečně přečíst.");
  const ratio = Math.min(1, 1600 / Math.max(source.width, source.height)); const width = Math.max(1, Math.round(source.width * ratio)); const height = Math.max(1, Math.round(source.height * ratio));
  const canvas = createCanvas(width, height); canvas.getContext("2d").drawImage(source, 0, 0, width, height); const encoded = await canvas.encode("webp", 82);
  if (encoded.length > 2 * 1024 * 1024) throw new Error("Výsledná fotografie je příliš velká.");
  const client = createServiceClient(); const path = `${listingId}/${randomUUID()}.webp`;
  const upload = await client.storage.from(marketplaceImageBucket).upload(path, encoded, { contentType: "image/webp", cacheControl: "3600", upsert: false });
  if (upload.error) throw new Error("Fotografii se nepodařilo bezpečně uložit.");
  return { id: randomUUID(), listing_id: listingId, storage_path: path, sort_order: sortOrder, width, height, mime_type: "image/webp", size_bytes: encoded.length };
}

export async function removeMarketplacePhotos(paths: unknown[]) {
  if (!isSupabaseConfigured()) return;
  const safe = paths.filter((path): path is string => typeof path === "string" && /^[a-f0-9-]{36}\/[a-f0-9-]{36}\.webp$/.test(path));
  if (safe.length) await createServiceClient().storage.from(marketplaceImageBucket).remove(safe);
}

async function photosWithSignedUrls(rows: Record<string, unknown>[]) {
  if (!rows.length || !isSupabaseConfigured()) return rows.map((row) => ({ ...row, signedUrl: undefined }));
  const paths = rows.map((row) => String(row.storage_path)); const { data } = await createServiceClient().storage.from(marketplaceImageBucket).createSignedUrls(paths, 60 * 60);
  const signed = new Map((data || []).map((item) => [item.path, item.signedUrl || undefined])); return rows.map((row): Record<string, unknown> & { signedUrl?: string } => ({ ...row, signedUrl: signed.get(String(row.storage_path)) }));
}

export async function getPublicMarketplaceListings(cityId = "brno", viewerId?: string, listingId?: string): Promise<MarketplaceListing[]> {
  const now = Date.now();
  let visible: Record<string, unknown>[];
  if (isSupabaseConfigured()) {
    if (listingId && !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(listingId)) return [];
    let query = createServiceClient().from("marketplace_listings").select("*").eq("city_id", cityId)
      .in("status", [...publicStatuses]).or(`expires_at.is.null,expires_at.gt.${new Date(now).toISOString()}`);
    if (listingId) query = query.eq("id", listingId);
    const { data, error } = await query.order("created_at", { ascending: false });
    if (error) throw error;
    visible = data || [];
  } else {
    const rows = await listRecords("marketplace_listings", { city_id: cityId, ...(listingId ? { id: listingId } : {}) });
    visible = rows.filter(row => publicStatuses.has(String(row.status)) && (!row.expires_at || new Date(String(row.expires_at)).getTime() > now));
  }
  if (!visible.length) return [];
  if (viewerId) { const { data: blocks } = await createServiceClient().from("profile_blocks").select("blocked_id").eq("blocker_id", viewerId); const blocked = new Set((blocks || []).map((row) => String(row.blocked_id))); visible = visible.filter((row) => !blocked.has(String(row.seller_id || ""))); }
  const ids = new Set(visible.map((row) => String(row.id))); const photoRows = (await listRecords("marketplace_listing_photos", listingId ? { listing_id: listingId } : {})).filter((row) => ids.has(String(row.listing_id))); const signedPhotos = await photosWithSignedUrls(photoRows);
  const identities = await publicIdentityForRows(visible.map((row) => row.seller_id), viewerId);
  const enriched = await Promise.all(visible.map(async (row) => { const item = publicMarketplaceListing(row, signedPhotos.filter((photo) => photo.listing_id === row.id)); return item ? { ...item, owned: Boolean(viewerId && row.seller_id === viewerId), chatAvailable: Boolean(row.seller_id && row.seller_id !== viewerId && ["active", "reserved"].includes(String(row.status))), author: row.seller_id ? identities.get(String(row.seller_id)) || legacyProfileIdentity : legacyProfileIdentity } : null; }));
  return enriched.filter((item): item is NonNullable<typeof item> => item !== null);
}

export async function getPublicMarketplaceListing(id: string, viewerId?: string, cityId = "brno") {
  return (await getPublicMarketplaceListings(cityId, viewerId, id))[0] || null;
}

export async function getOwnedMarketplaceListings(ownerId: string, cityId = "brno"): Promise<MarketplaceListing[]> {
  const rows = (await listRecords("marketplace_listings")).filter((row) => row.city_id === cityId && row.seller_id === ownerId && row.status !== "deleted");
  const ids = new Set(rows.map((row) => String(row.id)));
  const photoRows = (await listRecords("marketplace_listing_photos")).filter((row) => ids.has(String(row.listing_id)));
  const signedPhotos = await photosWithSignedUrls(photoRows);
  const identities = await publicIdentityForRows([ownerId], ownerId);
  const result: MarketplaceListing[] = [];
  for (const row of rows) {
    const item = publicMarketplaceListing(row, signedPhotos.filter((photo) => photo.listing_id === row.id), true);
    if (item) result.push({ ...item, owned: true, chatAvailable: false, author: identities.get(ownerId) || legacyProfileIdentity });
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function marketplaceAbuseBlocked(emailHash: string, requestHash: string) {
  return (await listRecords("marketplace_abuse_blocks")).some((row) => row.active && [emailHash, marketplaceHash(requestHash)].includes(String(row.identifier_hash)));
}

export async function recordMarketplaceHistory(listingId: string, eventType: string, previousStatus: unknown, newStatus: unknown, actorType: string, changes: Record<string, unknown> = {}) {
  return insertRecord("marketplace_history", { listing_id: listingId, event_type: eventType, previous_status: previousStatus || null, new_status: newStatus || null, actor_type: actorType, changes });
}
