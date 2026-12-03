import "server-only";
import { cache } from "react";
import { createServiceClient, isSupabaseConfigured } from "@/lib/supabase-server";
import { getJobs, jobFromRow } from "@/lib/public-data";
import { selectJobPage } from "@/lib/job-page";
import type { Job } from "@/lib/types";

const indexColumns = "id,city_id,title,company_name,position_label,field,work_type,location,workload,reward_amount,reward_min,reward_max,reward_currency,reward_period,last_verified_at,updated_at,university_id,faculty_id,status";

function visibleJobs(cityId: string, now: string, columns: string) {
  return createServiceClient().from("jobs").select(columns)
    .eq("city_id", cityId).eq("status", "approved").eq("is_demo", false).eq("verification_status", "verified")
    .or(`expires_at.is.null,expires_at.gte.${now}`);
}

// Only the lightweight search index crosses the database boundary for all rows.
// Seek by immutable ID so catalogues larger than the API's row limit remain searchable.
export const getJobIndex = cache(async (cityId: string): Promise<Job[]> => {
  if (!isSupabaseConfigured()) return getJobs(cityId);
  const rows: Job[] = [];
  const now = new Date().toISOString();
  let cursor: string | undefined;
  while (true) {
    let query = visibleJobs(cityId, now, indexColumns).order("id").limit(500);
    if (cursor) query = query.gt("id", cursor);
    const { data, error } = await query;
    if (error) throw error;
    if (!data?.length) return rows;
    const batch = (data as unknown as Record<string, unknown>[]).map(jobFromRow);
    rows.push(...batch);
    cursor = batch[batch.length - 1].id;
  }
});

export async function getJobPage(cityId: string, query: URLSearchParams) {
  const page = selectJobPage(await getJobIndex(cityId), query);
  if (!isSupabaseConfigured() || !page.items.length) return page;
  const ids = page.items.map(job => job.id);
  const { data, error } = await visibleJobs(cityId, new Date().toISOString(), "*").in("id", ids);
  if (error) throw error;
  const byId = new Map((data as unknown as Record<string, unknown>[]).map(row => [String(row.id), jobFromRow(row)]));
  return { ...page, items: ids.flatMap(id => byId.get(id) || []) };
}
