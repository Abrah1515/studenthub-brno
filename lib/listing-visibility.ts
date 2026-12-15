import "server-only";

import { getCurrentUser } from "@/lib/user-auth";
import { createServiceClient } from "@/lib/supabase-server";

export class ListingVisibilityUnavailable extends Error {
  constructor() { super("Viditelnost inzerátů se nepodařilo ověřit. Zkuste to znovu."); }
}

export async function getListingViewer() {
  try { return await getCurrentUser({ requireAvailable: true }); }
  catch { throw new ListingVisibilityUnavailable(); }
}

export function listingReadError(error: unknown): Response {
  if (!(error instanceof ListingVisibilityUnavailable)) throw error;
  return Response.json({ message: error.message }, { status: 503, headers: { "Cache-Control": "private, no-store" } });
}

export async function readProfileBlocks(client: ReturnType<typeof createServiceClient>, viewerId: string, direction: "outgoing" | "incoming") {
  const match = direction === "incoming" ? "blocked_id" : "blocker_id";
  const other = direction === "incoming" ? "blocker_id" : "blocked_id";
  const ids = new Set<string>();
  for (let offset = 0; ; ) {
    const { data, error, count } = await client.from("profile_blocks").select(other, { count: "exact" })
      .eq(match, viewerId).order(other).range(offset, offset + 499);
    if (error || !data || count === null) return null;
    for (const row of data) ids.add(String((row as Record<string, unknown>)[other]));
    offset += data.length;
    if (offset >= count) return ids;
    if (!data.length) return null;
  }
}

export async function listingBlockedProfiles(viewerId: string | undefined, section: "marketplace" | "housing") {
  if (!viewerId) return new Set<string>();
  const client = createServiceClient();
  const [outgoing, incoming] = await Promise.all([
    readProfileBlocks(client, viewerId, "outgoing"),
    section === "housing" ? readProfileBlocks(client, viewerId, "incoming") : [],
  ]);
  if (!outgoing || !incoming) throw new ListingVisibilityUnavailable();
  return new Set([...outgoing, ...incoming]);
}
