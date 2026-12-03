import "server-only";

import { insertUniqueRecord, listWatcherRecords } from "@/lib/data-store";
import { dueReminderDay } from "@/lib/watcher-reminder-time";

export async function materializeWatcherReminder(installationId: string, row: Record<string, unknown>, now = new Date()) {
  if (!row.is_watched || !row.event_starts_at) return false;
  const configured = Array.isArray(row.reminder_days) ? row.reminder_days.map(Number) : [7, 3, 1, 0];
  const day = dueReminderDay(String(row.event_starts_at), configured, now);
  if (day === undefined) return false;
  const snapshot = row.snapshot as Record<string, unknown> | undefined;
  const targetId = String(row.target_id);
  const dedupe = `reminder:${row.target_type}:${targetId}:${day}`;
  const when = day === 0 ? "dnes" : day === 1 ? "zítra" : day === 3 ? "za tři dny" : "za týden";
  const created = await insertUniqueRecord("internal_notifications", { installation_id: installationId, dedupe_key: dedupe }, {
    target_type: row.target_type,
    target_id: targetId,
    kind: "reminder",
    title: `Sledovaná událost je ${when}`,
    body: String(snapshot?.title || "Blíží se uložená událost."),
    destination_url: String(snapshot?.url || "/brno/hlidac"),
    available_at: now.toISOString(),
  });
  return Boolean(created);
}

export async function materializeDueWatcherNotifications(now = new Date()) {
  const saved = await listWatcherRecords("saved_items", { is_watched: true });
  const created = await Promise.all(saved.map((item) => materializeWatcherReminder(String(item.installation_id), item, now)));
  return created.filter(Boolean).length;
}
