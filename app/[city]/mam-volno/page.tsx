import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getPublishedCityModule } from "@/lib/city-data";
import { getPlaces } from "@/lib/public-data";
import { createServiceClient, isSupabaseConfigured } from "@/lib/supabase-server";
import { breakCandidatePlaces, hasValidCoordinates, parseBreakRequest, type BreakPoint } from "@/lib/student-break";
import { StudentBreakPlanner } from "@/components/student-break-planner";
import "./planner.css";

type Props = {
  params: Promise<{ city: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function campusPoints(cityId: string): Promise<BreakPoint[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await createServiceClient().from("campuses")
    .select("id,name,university_id,latitude,longitude")
    .eq("city_id", cityId).eq("enabled", true).order("name");
  if (error) return [];
  return (data || []).map((row): BreakPoint => ({
    id: `campus:${row.id}`,
    kind: "campus",
    label: [row.university_id?.toUpperCase(), row.name].filter(Boolean).join(" · "),
    lat: Number(row.latitude),
    lng: Number(row.longitude),
  })).filter(hasValidCoordinates);
}

export async function generateMetadata({ params, searchParams }: Props): Promise<Metadata> {
  const city = await getPublishedCityModule((await params).city, "places");
  if (!city) notFound();
  const query = await searchParams;
  return {
    title: `Mám volno · ${city.name}`,
    description: "Naplánujte pauzu mezi přednáškami podle času, chůze a cíle další výuky.",
    alternates: { canonical: `/${city.slug}/mam-volno` },
    ...(query.until !== undefined ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function Page({ params, searchParams }: Props) {
  const city = await getPublishedCityModule((await params).city, "places");
  if (!city) notFound();
  const [allPlaces, campuses, query] = await Promise.all([
    getPlaces(city.id, { includeMapUtilities: false }),
    campusPoints(city.id),
    searchParams,
  ]);
  const places = breakCandidatePlaces(allPlaces);
  const points: BreakPoint[] = [
    ...campuses,
    ...places.map((place): BreakPoint => ({
      id: `place:${place.id}`, kind: "place", label: place.name, lat: place.lat, lng: place.lng,
    })).sort((a, b) => a.label.localeCompare(b.label, "cs-CZ")),
  ];
  const share = parseBreakRequest(query, places, points);
  return <StudentBreakPlanner key={JSON.stringify([city.id, share.invite, share.meeting, share.invalidInvite])}
    city={city} places={places} points={points} {...share} />;
}
