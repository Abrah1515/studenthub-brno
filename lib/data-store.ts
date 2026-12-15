import "server-only";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { createServiceClient, isSupabaseConfigured } from "@/lib/supabase-server";
import { recordOrderColumn } from "@/lib/data-store-order";

export type TableName = "cities" | "campuses" | "service_requests" | "submissions" | "outbound_clicks" | "page_views" | "academic_events" | "community_events" | "places" | "offers" | "jobs" | "content_sources" | "source_sync_runs" | "source_review_queue" | "link_checks" | "content_publication_events" | "buddy_posts" | "buddy_join_requests" | "content_reports" | "contact_messages" | "academic_event_conflicts" | "community_profiles" | "community_posts" | "community_comments" | "community_reactions" | "community_reports" | "community_moderation_history" | "community_moderation_settings" | "anonymous_installations" | "saved_items" | "internal_notifications" | "push_subscriptions" | "calendar_subscriptions" | "community_event_interests" | "place_live_reports" | "academic_event_changes" | "notification_deliveries" | "moderation_actions" | "marketplace_listings" | "marketplace_listing_photos" | "marketplace_messages" | "marketplace_reports" | "marketplace_history" | "marketplace_moderation_actions" | "marketplace_abuse_blocks" | "marketplace_rate_limits" | "chat_conversations" | "chat_conversation_members" | "chat_messages" | "chat_message_reports" | "chat_moderation_actions" | "chat_rate_limits";
type RecordValue = Record<string, unknown>;
type LocalStore = Record<TableName, RecordValue[]>;
const dataDirectory = path.join(process.cwd(), ".data");
const requestedStoreFile = process.env.LOCAL_STORE_FILE_NAME || "local-test-store.json";
const localStoreFile = /^[a-z0-9][a-z0-9.-]*\.json$/i.test(requestedStoreFile) ? requestedStoreFile : "local-test-store.json";
const dataFile = path.join(dataDirectory, localStoreFile);
let localMutationQueue: Promise<void> = Promise.resolve();

function localStoreAllowed() { return process.env.DEMO_MODE === "true" && process.env.ALLOW_LOCAL_FILE_STORE === "true"; }
function emptyStore(): LocalStore { return { cities: [], campuses: [], service_requests: [], submissions: [], outbound_clicks: [], page_views: [], academic_events: [], community_events: [], places: [], offers: [], jobs: [], content_sources: [], source_sync_runs: [], source_review_queue: [], link_checks: [], content_publication_events: [], buddy_posts: [], buddy_join_requests: [], content_reports: [], contact_messages: [], academic_event_conflicts: [], community_profiles: [], community_posts: [], community_comments: [], community_reactions: [], community_reports: [], community_moderation_history: [], community_moderation_settings: [], anonymous_installations: [], saved_items: [], internal_notifications: [], push_subscriptions: [], calendar_subscriptions: [], community_event_interests: [], place_live_reports: [], academic_event_changes: [], notification_deliveries: [], moderation_actions: [], marketplace_listings: [], marketplace_listing_photos: [], marketplace_messages: [], marketplace_reports: [], marketplace_history: [], marketplace_moderation_actions: [], marketplace_abuse_blocks: [], marketplace_rate_limits: [], chat_conversations: [], chat_conversation_members: [], chat_messages: [], chat_message_reports: [], chat_moderation_actions: [], chat_rate_limits: [] }; }
async function readLocalStore(): Promise<LocalStore> {
  try {
    return { ...emptyStore(), ...JSON.parse(await readFile(dataFile, "utf8")) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw error;
  }
}
async function writeLocalStore(store: LocalStore) {
  await mkdir(dataDirectory, { recursive: true });
  const temporary = dataFile + "." + crypto.randomUUID() + ".tmp";
  await writeFile(temporary, JSON.stringify(store, null, 2), "utf8");
  await rename(temporary, dataFile);
}
function assertStorage() { if (!localStoreAllowed()) throw new Error("Produkční úložiště není nakonfigurované. Nastavte Supabase."); }
async function mutateLocalStore<T>(mutation: (store: LocalStore) => T | Promise<T>) {
  const operation = localMutationQueue.then(async () => { const store = await readLocalStore(); const result = await mutation(store); await writeLocalStore(store); return result; });
  localMutationQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

export async function insertRecord(table: TableName, record: RecordValue) {
  if (isSupabaseConfigured()) { const { data, error } = await createServiceClient().from(table).insert(record).select().single(); if (error) throw error; return data as RecordValue; }
  assertStorage(); return mutateLocalStore((store) => { const saved = { id: record.id || crypto.randomUUID(), created_at: new Date().toISOString(), ...record }; store[table].push(saved); return saved; });
}
type RecordMatch = Record<string, string | boolean>;
function matches(row: RecordValue, match: RecordMatch) {
  return Object.entries(match).every(([key, value]) => row[key] === value);
}

// These columns have unique constraints in the existing watcher schema.
export async function insertUniqueRecord(
  table: "anonymous_installations" | "saved_items" | "internal_notifications",
  key: RecordMatch, values: RecordValue,
): Promise<RecordValue | null> {
  const record = { ...values, ...key };
  if (isSupabaseConfigured()) {
    const { data, error } = await createServiceClient().from(table)
      .upsert(record, { onConflict: Object.keys(key).join(","), ignoreDuplicates: true }).select().maybeSingle();
    if (error) throw error;
    return data as RecordValue | null;
  }
  assertStorage();
  return mutateLocalStore(store => {
    if (store[table].some(row => matches(row, key))) return null;
    const saved = { id: crypto.randomUUID(), created_at: new Date().toISOString(), ...record };
    store[table].push(saved);
    return saved;
  });
}

// Guard both flags to preserve a simultaneous change in another tab.
export async function changeSavedRecord(match: RecordMatch, values: RecordValue | null) {
  if (isSupabaseConfigured()) {
    const table = createServiceClient().from("saved_items");
    const { data, error } = await (values ? table.update(values) : table.delete()).match(match).select("id");
    if (error) throw error;
    return Boolean(data?.length);
  }
  assertStorage();
  return mutateLocalStore(store => {
    const index = store.saved_items.findIndex(row => matches(row, match));
    if (index < 0) return false;
    if (values) Object.assign(store.saved_items[index], values);
    else store.saved_items.splice(index, 1);
    return true;
  });
}

// Keep the vote and its counters in the same transaction in both storage modes.
export async function setCommunityEventInterest(eventId: string, installationId: string, interested: boolean) {
  type Result = { interested: boolean; count: number; growth: number };
  if (isSupabaseConfigured()) {
    const { data, error } = await createServiceClient().rpc("set_community_event_interest", {
      p_event_id: eventId, p_installation_id: installationId, p_interested: interested,
    }).maybeSingle<Result>();
    if (error) throw error;
    return data;
  }

  assertStorage();
  return mutateLocalStore(store => {
    const now = Date.now();
    const event = store.community_events.find(row => row.id === eventId && row.status === "published"
      && Date.parse(String(row.ends_at || row.starts_at)) >= now);
    if (!event) return null;
    const records = store.community_event_interests;
    const key = { event_id: eventId, installation_id: installationId };
    const index = records.findIndex(row => matches(row, key));
    if (interested && index < 0) records.push({ id: crypto.randomUUID(), created_at: new Date(now).toISOString(), ...key });
    if (!interested && index >= 0) records.splice(index, 1);
    const votes = records.filter(row => row.event_id === eventId);
    const growth = votes.filter(row => Date.parse(String(row.created_at)) >= now - 86_400_000).length;
    event.interest_count = votes.length;
    event.interest_last_24h = growth;
    return { interested, count: votes.length, growth };
  });
}

export async function listRecords(table: TableName, match: RecordMatch = {}) {
  if (isSupabaseConfigured()) { const { data, error } = await createServiceClient().from(table).select("*").match(match).order(recordOrderColumn(table), { ascending: false }); if (error) throw error; return data as RecordValue[]; }
  if (!localStoreAllowed()) return []; await localMutationQueue; return (await readLocalStore())[table].filter(row => matches(row, match));
}
export async function listWatcherRecords(table: "saved_items" | "internal_notifications" | "community_event_interests", match: RecordMatch) {
  if (!isSupabaseConfigured()) return listRecords(table, match);
  const records: RecordValue[] = [];
  const client = createServiceClient();
  let cursor: string | undefined;
  while (true) {
    let query = client.from(table).select("*").match(match).order("id").limit(500);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query;
    if (error) throw error;
    if (!data?.length) return records;
    records.push(...data);
    cursor = String(data[data.length - 1].id);
  }
}
export async function updateRecord(table: TableName, id: string, changes: RecordValue) {
  if (isSupabaseConfigured()) { const { data, error } = await createServiceClient().from(table).update(changes).eq("id", id).select().single(); if (error) throw error; return data as RecordValue; }
  assertStorage(); return mutateLocalStore((store) => { const index = store[table].findIndex((record) => String(record.id) === id); if (index < 0) throw new Error("Záznam nebyl nalezen."); store[table][index] = { ...store[table][index], ...changes, updated_at: new Date().toISOString() }; return store[table][index]; });
}
export async function deleteRecord(table: TableName, id: string) {
  if (isSupabaseConfigured()) { const { error } = await createServiceClient().from(table).delete().eq("id", id); if (error) throw error; return; }
  assertStorage(); await mutateLocalStore((store) => { store[table] = store[table].filter((record) => String(record.id) !== id); });
}
