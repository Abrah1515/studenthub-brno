import { NextResponse } from "next/server";
import { changeSavedRecord, insertUniqueRecord, listRecords, listWatcherRecords, updateRecord } from "@/lib/data-store";
import { ensureInstallation, installationCookie } from "@/lib/installation";
import { allowRequest, requestFingerprint } from "@/lib/rate-limit";
import { savedItemSchema, watcherMutedCategoriesSchema } from "@/lib/schemas";
import { getAcademicEvents, getCommunityEvents } from "@/lib/public-data";
import { materializeWatcherReminder } from "@/lib/watcher-notifications";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const { identity, row: installation } = await ensureInstallation(request);
  const saved = await listWatcherRecords("saved_items", { installation_id: String(installation.id) });
  await Promise.all(saved.map((item) => materializeWatcherReminder(String(installation.id), item)));
  const [notifications, academic, community] = await Promise.all([
    listWatcherRecords("internal_notifications", { installation_id: String(installation.id) }), getAcademicEvents(String(installation.city_id || "brno")), getCommunityEvents(String(installation.city_id || "brno")),
  ]);
  const availableIds = new Set([...academic.map((item) => item.id), ...community.map((item) => item.id)]);
  const response = NextResponse.json({
    items: saved.map((item) => ({ id: item.id, targetType: item.target_type, targetId: item.target_id, favorite: item.is_favorite, watched: item.is_watched, reminderDays: item.reminder_days, snapshot: item.snapshot, available: availableIds.has(String(item.target_id)) })).sort((a, b) => String((a.snapshot as Record<string, unknown>)?.start || "").localeCompare(String((b.snapshot as Record<string, unknown>)?.start || ""))),
    notifications: notifications.filter((item) => item.installation_id === installation.id && new Date(String(item.available_at)).getTime() <= Date.now()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map((item) => ({ id: item.id, kind: item.kind, title: item.title, body: item.body, url: item.destination_url, createdAt: item.created_at, read: Boolean(item.read_at) })),
    mutedCategories: Array.isArray(installation.muted_categories) ? installation.muted_categories : [],
  }, { headers: { "Cache-Control": "private, no-store" } });
  installationCookie(response, identity); return response;
}

export async function POST(request: Request) {
  if (!allowRequest(`watcher:${requestFingerprint(request)}`, 80, 60 * 60 * 1000)) return NextResponse.json({ message: "Příliš mnoho změn. Zkuste to později." }, { status: 429 });
  const parsed = savedItemSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ message: "Neplatné nastavení Hlídače.", issues: parsed.error.flatten().fieldErrors }, { status: 422 });
  const input = parsed.data; const { identity, row: installation } = await ensureInstallation(request, input.preference);
  const key = { installation_id: String(installation.id), target_type: input.targetType, target_id: input.targetId };
  // A concurrent request can win between the read and the write. Re-read its flags before retrying.
  for (let attempt = 0; attempt < 5; attempt++) {
    const existing = (await listRecords("saved_items", key))[0];
    const favorite = input.favorite ?? Boolean(existing?.is_favorite);
    const watched = input.watched ?? Boolean(existing?.is_watched);
    const values = {
      is_favorite: favorite, is_watched: watched, snapshot: input.snapshot, event_starts_at: input.snapshot.start,
      ...(input.reminderDays ? { reminder_days: input.reminderDays } : {}),
    };
    if (existing) {
      const match = { id: String(existing.id), is_favorite: Boolean(existing.is_favorite), is_watched: Boolean(existing.is_watched) };
      if (!await changeSavedRecord(match, favorite || watched ? values : null)) continue;
    } else if (favorite || watched) {
      if (!await insertUniqueRecord("saved_items", key, { reminder_days: [7, 3, 1, 0], ...values })) continue;
    }
    const response = NextResponse.json({ favorite, watched });
    installationCookie(response, identity);
    return response;
  }
  return NextResponse.json({ message: "Položka byla mezitím změněna. Zkuste to znovu." }, { status: 409 });
}

export async function PATCH(request: Request) {
  if (!allowRequest(`watcher-settings:${requestFingerprint(request)}`, 80, 60 * 60 * 1000)) return NextResponse.json({ message: "Příliš mnoho změn. Zkuste to později." }, { status: 429 });
  const body = await request.json().catch(() => null) as { notificationId?: string; read?: boolean; mutedCategories?: unknown } | null;
  if (body && "mutedCategories" in body) {
    const parsed = watcherMutedCategoriesSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ message: "Neplatné kategorie upozornění." }, { status: 422 });
    const { identity, row: installation } = await ensureInstallation(request);
    await updateRecord("anonymous_installations", String(installation.id), { muted_categories: [...new Set(parsed.data.mutedCategories)] });
    const response = NextResponse.json({ mutedCategories: parsed.data.mutedCategories }); installationCookie(response, identity); return response;
  }
  if (!body?.notificationId || typeof body.read !== "boolean") return NextResponse.json({ message: "Neplatná změna oznámení." }, { status: 422 });
  const { identity, row: installation } = await ensureInstallation(request);
  const notification = (await listRecords("internal_notifications", { id: body.notificationId, installation_id: String(installation.id) }))[0];
  if (!notification) return NextResponse.json({ message: "Oznámení nebylo nalezeno." }, { status: 404 });
  await updateRecord("internal_notifications", String(notification.id), { read_at: body.read ? new Date().toISOString() : null });
  const response = NextResponse.json({ ok: true }); installationCookie(response, identity); return response;
}
