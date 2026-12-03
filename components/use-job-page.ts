"use client";
import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { resolveSchoolFiltersForCity, useStudentPreference } from "@/lib/client-preferences";
import type { JobPage } from "@/lib/job-page";

export function useJobPage(cityId: string, initialPage: JobPage, initialQuery: string) {
  const search = useSearchParams();
  const [hash, setHash] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState({ key: initialQuery, page: initialPage });
  const [failed, setFailed] = useState<string | null>(null);
  const preference = useStudentPreference();
  useEffect(() => {
    const sync = () => setHash(window.location.hash.slice(1));
    sync();
    window.addEventListener("hashchange", sync);
    window.addEventListener("popstate", sync);
    return () => { window.removeEventListener("hashchange", sync); window.removeEventListener("popstate", sync); };
  }, []);
  const query = new URLSearchParams(search.toString());
  const scope = resolveSchoolFiltersForCity(preference, cityId, {
    university: query.get("university"), faculty: query.get("faculty"),
    explicitUniversity: query.has("university"), explicitFaculty: query.has("faculty"),
    reset: query.get("filters") === "all" || ((Boolean(hash) || query.size > 0) && !query.has("university") && !query.has("faculty")),
  });
  if (scope.universityId) query.set("university", scope.universityId);
  if (scope.facultyId) query.set("faculty", scope.facultyId);
  if (hash && !query.has("target")) query.set("target", hash);
  const key = query.toString();
  const target = query.get("target");
  const page = key === initialQuery ? initialPage : result.page;
  const ready = key === initialQuery || result.key === key;
  useEffect(() => {
    if (key === initialQuery) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams(key);
        params.set("city", cityId);
        const response = await fetch(`/api/jobs/catalog?${params}`, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const data: JobPage = await response.json();
        if (!controller.signal.aborted) { setFailed(null); setResult({ key, page: data }); }
      } catch { if (!controller.signal.aborted) setFailed(key); }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [attempt, cityId, initialQuery, key]);
  useEffect(() => {
    if (ready && target) document.getElementById(target)?.scrollIntoView({ block: "center" });
  }, [ready, target, page]);

  function change(values: Record<string,string | undefined>, navigation = false) {
    const url = new URL(window.location.href);
    url.hash = ""; setHash(""); setFailed(null);
    url.searchParams.delete("target");
    if (!navigation) url.searchParams.delete("page");
    if (scope.universityId) url.searchParams.set("university", scope.universityId);
    if (scope.facultyId) url.searchParams.set("faculty", scope.facultyId);
    for (const [name,value] of Object.entries(values)) {
      if (value) url.searchParams.set(name,value); else url.searchParams.delete(name);
    }
    if (navigation) window.history.pushState(null,"",url);
    else window.history.replaceState(null,"",url);
  }
  return { search, page, scope, ready, failed: failed === key, retry: () => { setFailed(null); setAttempt(n => n+1); }, change };
}
