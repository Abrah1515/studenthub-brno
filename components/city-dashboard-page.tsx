import { CityDashboardContent } from "@/components/city-dashboard-content";
import type { City } from "@/lib/cities";
import { getAcademicEvents, getOffers, getPlaces } from "@/lib/public-data";
import { getJobIndex } from "@/lib/job-catalog-server";
import type { Job } from "@/lib/types";
import { featureFlags } from "@/lib/feature-flags";
import { getCityDashboardPreviews } from "@/lib/city-dashboard-server";

export async function CityDashboard({ city }: { city: City }) {
  const [events, places, offers, jobs, previews] = await Promise.all([getAcademicEvents(city.id), getPlaces(city.id, { includeMapUtilities: false }), featureFlags.offersEnabled ? getOffers(city.id) : Promise.resolve([]), getJobIndex(city.id), getCityDashboardPreviews(city.id)]);
  // Three candidates per audience suffice for the three visible job previews,
  // including when a returning student changes faculty on this device.
  const counts = new Map<string, number>();
  const previewJobs = jobs.slice().sort((a,b) => Date.parse(b.lastVerifiedAt) - Date.parse(a.lastVerifiedAt) || a.id.localeCompare(b.id)).filter(job => {
    const key = JSON.stringify([job.universityIds, job.facultyIds]);
    const count = counts.get(key) || 0;
    counts.set(key, count + 1);
    return count < 3;
  }).map((job): Job => ({ ...job, description: "" }));
  return <CityDashboardContent city={city} events={events} places={places} offers={offers} jobs={previewJobs} previews={previews} />;
}
