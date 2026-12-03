"use client";

import { savedEventsChanged, writeSavedEvent, type LocalSavedItem } from "@/lib/saved-events";

export type WatcherClientState = {
  items: unknown[];
  notifications: Array<{ read: boolean }>;
  mutedCategories: string[];
};

let request: Promise<WatcherClientState | null> | null = null;
let requestedAt = 0;

// Navigace obsahuje více vizuálních instancí odznaku. Sdílený požadavek brání
// souběžnému založení několika anonymních instalací před uložením httpOnly cookie.
export function fetchWatcherState(force = false) {
  const now = Date.now();
  if (force || !request || now - requestedAt > 1_500) {
    requestedAt = now;
    request = fetch("/api/watcher", { cache: "no-store" }).then((response) => response.ok ? response.json() as Promise<WatcherClientState> : null).catch(() => null);
  }
  return request;
}

export function invalidateWatcherState() { request = null; requestedAt = 0; }

const pendingPrefix = "studenthub-watcher-pending:";
let writes: Promise<unknown> = Promise.resolve();
type WatcherPreference = { cityId: string; universityId?: string | null; facultyId?: string | null; studyYear?: number | null };

function pendingKeys() {
  try { return Object.keys(localStorage).filter(key => key.startsWith(pendingPrefix)); }
  catch { return []; }
}
export function hasPendingWatcherItem(item: Pick<LocalSavedItem, "targetType" | "targetId">) {
  return localStorage.getItem(pendingPrefix + item.targetType + ":" + item.targetId) !== null;
}

function sendPending(key: string) {
  const send = async () => {
    const body = localStorage.getItem(key);
    if (!body) return "saved" as const;
    const response = await fetch("/api/watcher", { method: "POST", headers: { "content-type": "application/json" }, body }).catch(() => null);
    if (!response?.ok && response?.status !== 422) return "pending" as const;
    if (localStorage.getItem(key) === body) localStorage.removeItem(key);
    invalidateWatcherState();
    window.dispatchEvent(new Event(savedEventsChanged));
    return response.ok ? "saved" as const : "local" as const;
  };
  const operation = writes.then(() => navigator.locks ? navigator.locks.request(key, send) : send());
  writes = operation.catch(() => undefined);
  return operation;
}

export function saveWatcherItem(item: LocalSavedItem, preference?: WatcherPreference) {
  const key = pendingPrefix + item.targetType + ":" + item.targetId;
  localStorage.setItem(key, JSON.stringify({ ...item, preference }));
  writeSavedEvent(item);
  return sendPending(key);
}

export function retryPendingWatcherItems() {
  for (const key of pendingKeys()) void sendPending(key).catch(() => undefined);
}
