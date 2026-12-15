import type { City } from "@/lib/cities";
import type { AcademicCatalog } from "@/lib/types";
import { academicCatalogForCity, resolveStudySelection } from "@/lib/universities";

export function calendarCityHref(target: Pick<City, "slug" | "id">, source: URLSearchParams, catalog: AcademicCatalog): `/${string}` {
  const filters = new URLSearchParams();
  for (const key of ["view", "time", "price", "q", "category", "attendance", "sort", "ended", "year", "scope", "filters"]) {
    const value = source.get(key);
    if (value) filters.set(key, value);
  }
  const school = resolveStudySelection(source.get("university"), source.get("faculty"), academicCatalogForCity(target.id, catalog));
  if (school.universityId) filters.set("university", school.universityId);
  if (school.facultyId) filters.set("faculty", school.facultyId);
  if (source.has("university") && !school.universityId) filters.set("filters", "all");
  return `/${target.slug}/kalendar${filters.size ? "?" + filters : ""}`;
}
