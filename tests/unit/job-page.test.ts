import { expect, it } from "vitest";
import { selectJobPage } from "@/lib/job-page";
import type { Job } from "@/lib/types";

const jobs: Job[] = Array.from({ length: 1051 }, (_, index) => ({
  id: String(index).padStart(5,"0"), title: index % 2 ? "Kurýr" : "Recepce", location: "Brno-střed",
  status: "approved", field: "Ostatní", type: "Brigáda", description: "", featured: false,
  lastVerifiedAt: "2026-11-01", universityIds: index === 0 ? ["vut"] : undefined,
}));
it("při stejném datu ověření vrátí přes stránky všechna ID právě jednou", () => {
  const first = selectJobPage(jobs, new URLSearchParams());
  const ids = Array.from({length:first.pageCount}, (_, i) =>
    selectJobPage(jobs, new URLSearchParams({ page: String(i + 1) })).items.map(job => job.id)).flat();
  expect(ids).toEqual(jobs.map(job => job.id));
});
it("vyhledává bez diakritiky a najde sdílený cíl na poslední stránce", () => {
  const find = (q: string) => selectJobPage(jobs, new URLSearchParams({ q, locality: "stred" }));
  expect(find("kuryr")).toEqual(find("kurýr"));
  expect(find("kuryr").total).toBe(525);
  const target = selectJobPage(jobs, new URLSearchParams({ target: "01050" }));
  expect(target.page).toBe(target.pageCount);
  expect(target.items.at(-1)?.id).toBe("01050");
  expect(selectJobPage(jobs,new URLSearchParams({ university:"muni", target:"00000" })).targetMissing).toBe(true);
});
