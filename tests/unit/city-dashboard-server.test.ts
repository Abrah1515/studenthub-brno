import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CityDashboardActivitySections } from "@/components/city-dashboard-activity-sections";
import { brnoCity } from "@/lib/cities";
import { createClient } from "@supabase/supabase-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getPublicMarketplaceListing, getPublicMarketplaceListings } from "@/lib/marketplace-server";
import { getPublicHousingListing, getPublicHousingListings } from "@/lib/housing-server";
import { getListingViewer, listingBlockedProfiles, listingReadError, ListingVisibilityUnavailable } from "@/lib/listing-visibility";
import { getCityDashboardPreviews } from "@/lib/city-dashboard-server";
import { createServiceClient } from "@/lib/supabase-server";
import { getCurrentUser } from "@/lib/user-auth";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase-server", () => ({ createServiceClient: vi.fn(), isSupabaseConfigured: () => true }));
vi.mock("@/lib/user-auth", () => ({ getCurrentUser: vi.fn() }));

const now = "2026-12-03T12:00:00.000Z";
const before = "2026-12-02T18:00:00.000Z";
const after = "2026-12-04T18:00:00.000Z";
type Row = Record<string, string | null>;
const blocks = [{ blocker_id: "student", blocked_id: "blocked" }, { blocker_id: "reverse", blocked_id: "student" }];
const listings = ["blocked", "reverse", "open"].map(owner => ({
  id: owner, author_id: owner, seller_id: owner, owner_id: owner, city_id: "brno", title: owner, status: "active",
  expires_at: after, created_at: now, published_at: now, starts_at: after, moderation_status: "approved",
}));
function event(id: string, owner: string | null, start: string, end: string | null): Row {
  return { id, author_id: owner, starts_at: start, ends_at: end, title: id, city_id: "brno", status: "published" };
}
const past = Array.from({ length: 12 }, (_, i) => event("past-" + i, null, before, null));
const hidden = Array.from({ length: 26 }, (_, i) => event("hidden-" + i, "blocked", before, after));
const tables: Record<string, Row[]> = {
  profile_blocks: blocks,
  community_events: [...past, ...hidden, event("ongoing", null, before, after), event("tomorrow", "open", after, null)],
  community_posts: listings, marketplace_listings: listings, housing_listings: listings, buddy_posts: listings,
};

function setup(viewer: string | null, fail?: string) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  vi.mocked(getCurrentUser).mockResolvedValue(viewer ? { id: viewer, email: "", verified: true, provider: "email", lastSignInAt: null } : null);
  const requests: URL[] = [];
  const client = createClient("https://supabase.test", "test", { global: { fetch: async input => {
    const url = new URL(String(input));
    requests.push(url);
    const table = url.pathname.split("/").at(-1)!;
    const params = url.searchParams;
    if (fail === table) return Response.json({ code: "42501" }, { status: 403 });
    let rows = tables[table];
    for (const [key, condition] of params) {
      if (condition.startsWith("eq.")) rows = rows.filter(row => row[key] === condition.slice(3));
    }
    if (table === "community_events" && params.get("or") === `(ends_at.gte.${now},and(ends_at.is.null,starts_at.gte.${now}))`) {
      rows = rows.filter(row => (row.ends_at || row.starts_at)! >= now);
    }
    const offset = Number(params.get("offset") || 0);
    const page = rows.slice(offset, offset + Number(params.get("limit") || rows.length));
    return Response.json(page, { headers: { "content-range": `*/${rows.length}` } });
  } } });
  vi.mocked(createServiceClient).mockReturnValue(client);
  return requests;
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
describe("serverový výběr pro městský přehled", () => {
  it("najde probíhající i zítřejší akci za 12 skončenými a další stránkou blokovaných", async () => {
    const requests = setup("student");
    const result = await getCityDashboardPreviews("brno");
    expect(result.communityEvents.map(item => item.id)).toEqual(["ongoing", "tomorrow"]);
    expect(requests.some(url => url.pathname.endsWith("/community_events") && url.searchParams.get("offset") === "24")).toBe(true);
    for (const items of [result.communityPosts, result.marketplaceListings, result.buddyPosts]) {
      expect(items.map(item => item.id)).toEqual(["reverse", "open"]);
    }
    expect(result.housingListings.map(item => item.id)).toEqual(["open"]);
    expect(result.unavailable).toEqual([]);
    setup("another-student");
    const other = await getCityDashboardPreviews("brno");
    expect(other.communityEvents[0].id).toBe("hidden-0");
    expect(other.housingListings.map(item => item.id)).toContain("blocked");
  });

  it("při výpadku sekce zachová ostatní náhledy", async () => {
    const requests = setup(null, "community_events");
    const result = await getCityDashboardPreviews("brno");
    expect(result.unavailable).toEqual(["communityEvents"]);
    expect(result.communityPosts).toHaveLength(3);
    expect(requests.some(url => url.pathname.endsWith("/profile_blocks"))).toBe(false);
    const html = renderToStaticMarkup(createElement(CityDashboardActivitySections, { city: brnoCity, previews: result }));
    expect(html).toContain("Akce se teď nepodařilo načíst.");
    expect(html).toContain('href="/brno/kalendar?view=community"');
    expect(html).toContain("Otevřít kalendář");
  });

  it("při nedostupných blokacích nezobrazí neprověřené náhledy přihlášenému uživateli", async () => {
    setup("student", "profile_blocks");
    const result = await getCityDashboardPreviews("brno");
    expect(result.unavailable).toHaveLength(5);
    for (const key of result.unavailable) expect(result[key]).toEqual([]);
  });
});

describe("viditelnost inzerátů ve stejném městě", () => {
  it("odliší směry blokace na Burze a v Bydlení a čistý profil druhého studenta", async () => {
    setup("student");
    expect(await listingBlockedProfiles("student", "marketplace")).toEqual(new Set(["blocked"]));
    expect(await listingBlockedProfiles("student", "housing")).toEqual(new Set(["blocked", "reverse"]));
    expect(await listingBlockedProfiles("other", "housing")).toEqual(new Set());
  });

  it("při nedostupné blokaci zastaví seznamy i detaily před vrácením položky", async () => {
    const id = "8f59455c-fe63-4873-8dac-282d16c48271";
    const requests = setup("student", "profile_blocks");
    const row = { ...listings[0], id };
    listings.push(row);
    try {
      for (const load of [
        () => getPublicMarketplaceListings("brno", "student"), () => getPublicHousingListings("brno", "student"),
        () => getPublicMarketplaceListing(id, "student", "brno"), () => getPublicHousingListing(id, "student", "brno"),
      ]) await expect(load()).rejects.toBeInstanceOf(ListingVisibilityUnavailable);
      expect(requests.some(url => url.pathname.endsWith("_photos"))).toBe(false);
      const response = listingReadError(new ListingVisibilityUnavailable());
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toContain("no-store");
    } finally { listings.pop(); }
  });

  it("při výpadku ověření účtu nerozpozná přihlášeného studenta jako hosta", async () => {
    vi.mocked(getCurrentUser).mockRejectedValueOnce(new Error("offline"));
    await expect(getListingViewer()).rejects.toBeInstanceOf(ListingVisibilityUnavailable);
  });
});
