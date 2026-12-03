import { getPublishedCityModule } from "@/lib/city-data";
import { getJobPage } from "@/lib/job-catalog-server";

export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const city = await getPublishedCityModule(query.get("city") || "brno", "jobs");
  if (!city) return Response.json({ message: "Město není dostupné." }, { status: 404 });
  return Response.json(await getJobPage(city.id, query), { headers: { "Cache-Control": "private, no-store" } });
}
