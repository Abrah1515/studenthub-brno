import { includesFolded } from "@/lib/search";
import type { Job } from "@/lib/types";

export const jobsPerPage = 24;
export type JobPage = ReturnType<typeof selectJobPage>;
export type JobSearchParams = Record<string, string | string[] | undefined>;

export function jobQueryString(params: JobSearchParams) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === "string") query.set(key, value);
  }
  return query.toString();
}

export function selectJobPage(catalog: Job[], query: URLSearchParams) {
  const term = query.get("q")?.trim() || "";
  const locality = query.get("locality")?.trim() || "";
  const min = Number(query.get("min")) || 0;
  const unit = query.get("unit");
  const hourly = (job: Job) => job.rewardUnit === "hour" ? job.rewardMin ?? job.reward : undefined;
  const matches = catalog.filter(job =>
    (!query.get("university") || !job.universityIds?.length || job.universityIds.includes(query.get("university")!)) &&
    (!query.get("faculty") || !job.facultyIds?.length || job.facultyIds.includes(query.get("faculty")!)) &&
    (!query.get("field") || job.field === query.get("field")) &&
    (!query.get("type") || job.type === query.get("type")) &&
    (!query.get("workload") || job.workload === query.get("workload")) &&
    (!unit || (unit === "unspecified" ? !job.rewardUnit : job.rewardUnit === unit)) &&
    (!min || (hourly(job) == null ? query.get("unknown") !== "0" : hourly(job)! >= min)) &&
    includesFolded(job.location, locality) &&
    includesFolded([job.title, job.company, job.location, job.positionLabel].filter(Boolean).join(" "), term)
  ).sort((a, b) =>
    (query.get("sort") === "reward" ? (hourly(b) ?? -1) - (hourly(a) ?? -1) : 0) ||
    Date.parse(b.lastVerifiedAt) - Date.parse(a.lastVerifiedAt) || a.id.localeCompare(b.id)
  );
  const pageCount = Math.max(1, Math.ceil(matches.length / jobsPerPage));
  const targetIndex = query.get("target") ? matches.findIndex(job => job.id === query.get("target")) : -1;
  const requested = Math.floor(Number(query.get("page"))) || 1;
  const page = targetIndex >= 0 ? 1 + Math.floor(targetIndex / jobsPerPage) : Math.max(1, Math.min(requested, pageCount));
  const distinct = <T extends string>(values: (T | undefined)[]) =>
    [...new Set(values.filter((value): value is T => Boolean(value)))].sort();
  return {
    items: matches.slice((page - 1) * jobsPerPage, page * jobsPerPage), page, pageCount, total: matches.length,
    catalogCount: catalog.length, targetMissing: Boolean(query.get("target")) && targetIndex < 0,
    fields: distinct(catalog.map(j => j.field)), types: distinct(catalog.map(j => j.type)),
    workloads: distinct(catalog.map(j => j.workload)), units: distinct(catalog.map(j => j.rewardUnit)),
  };
}
