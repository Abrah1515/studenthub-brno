import "server-only";

import { buildCityDashboardPreviews, emptyCityDashboardPreviews, type CityDashboardPreviewRows } from "@/lib/city-dashboard-previews";
import { createServiceClient, isSupabaseConfigured } from "@/lib/supabase-server";
import { getCurrentUser } from "@/lib/user-auth";

type Row = Record<string, unknown>;
type Source = keyof CityDashboardPreviewRows;
type PageReader = (from: number, to: number) => PromiseLike<{ data: Row[] | null; error: { code: string } | null }>;

async function readBlocks(client: ReturnType<typeof createServiceClient>, viewerId: string, incoming: boolean) {
  const match = incoming ? "blocked_id" : "blocker_id";
  const other = incoming ? "blocker_id" : "blocked_id";
  const ids = new Set<string>();
  for (let offset = 0; ; ) {
    const { data, error, count } = await client.from("profile_blocks").select(other, { count: "exact" })
      .eq(match, viewerId).order(other).range(offset, offset + 499);
    if (error || !data || count === null) return null;
    for (const row of data) ids.add(String((row as Row)[other]));
    offset += data.length;
    if (offset >= count) return ids;
    if (!data.length) return null;
  }
}

async function visiblePreview(ownerKey: string, blocked: Set<string> | null, readPage: PageReader) {
  if (!blocked) return null;
  const visible: Row[] = [];
  const pageSize = blocked.size ? 24 : 3;
  for (let offset = 0; visible.length < 3; offset += pageSize) {
    const { data, error } = await readPage(offset, offset + pageSize - 1);
    if (error || !data) return null;
    visible.push(...data.filter(row => !blocked.has(String(row[ownerKey]))));
    if (data.length < pageSize) break;
  }
  return visible.slice(0, 3);
}

export async function getCityDashboardPreviews(cityId: string) {
  if (!isSupabaseConfigured()) return emptyCityDashboardPreviews();
  const client = createServiceClient();
  const viewer = await getCurrentUser();
  const [outgoing, incoming] = viewer ? await Promise.all([
    readBlocks(client, viewer.id, false), readBlocks(client, viewer.id, true),
  ]) : [new Set<string>(), new Set<string>()];
  const housingBlocks = outgoing && incoming ? new Set([...outgoing, ...incoming]) : null;
  const now = new Date();
  const iso = now.toISOString();
  const newestFirst = { ascending: false, nullsFirst: false };
  const sources = {
    communityEvents: visiblePreview("author_id", outgoing, (from, to) => client.from("community_events")
      .select("id,author_id,city_id,title,starts_at,ends_at,venue,category,status").eq("city_id", cityId).eq("status", "published")
      .or(`ends_at.gte.${iso},and(ends_at.is.null,starts_at.gte.${iso})`).order("starts_at").order("id").range(from, to)),
    communityPosts: visiblePreview("author_id", outgoing, (from, to) => client.from("community_posts")
      .select("id,author_id,city_id,body,category,status,created_at").eq("city_id", cityId).eq("status", "active")
      .order("created_at", newestFirst).order("id").range(from, to)),
    marketplaceListings: visiblePreview("seller_id", outgoing, (from, to) => client.from("marketplace_listings")
      .select("id,seller_id,city_id,title,short_description,price_mode,price_amount,price_scope,status,published_at,created_at,expires_at")
      .eq("city_id", cityId).eq("status", "active").or(`expires_at.is.null,expires_at.gt.${iso}`)
      .order("published_at", newestFirst).order("id").range(from, to)),
    housingListings: visiblePreview("author_id", housingBlocks, (from, to) => client.from("housing_listings")
      .select("id,author_id,city_id,title,listing_type,locality,price_monthly,status,published_at,created_at,expires_at")
      .eq("city_id", cityId).eq("status", "active").gt("expires_at", iso)
      .order("published_at", newestFirst).order("id").range(from, to)),
    buddyPosts: visiblePreview("owner_id", outgoing, (from, to) => client.from("buddy_posts")
      .select("id,owner_id,city_id,title,activity_type,approximate_location,starts_at,expires_at,status,moderation_status")
      .eq("city_id", cityId).eq("status", "active").eq("moderation_status", "approved").gte("expires_at", iso)
      .order("starts_at").order("id").range(from, to)),
  };
  const rows: CityDashboardPreviewRows = { communityEvents: [], communityPosts: [], marketplaceListings: [], housingListings: [], buddyPosts: [] };
  const unavailable: Source[] = [];
  for (const [source, result] of await Promise.all((Object.keys(sources) as Source[]).map(async key => [key, await sources[key]] as const))) {
    if (result === null) {
      console.warn("dashboard_preview_query_failed", { source });
      unavailable.push(source);
    } else rows[source] = result;
  }
  return { ...buildCityDashboardPreviews(cityId, rows, now), unavailable };
}
