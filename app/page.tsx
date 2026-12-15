import type { Metadata } from "next";
import { getAcademicCatalog } from "@/lib/academic-catalog";
import { getPublishedCities } from "@/lib/city-data";
import { calendarCityHref } from "@/lib/calendar-city-link";
import { CitySelectorPage } from "@/components/city-selector-page";

export const metadata: Metadata = {
  title: { absolute: "StudentHub | Studentský život ve tvém městě" },
  description: "Vyber si město a otevři studentské termíny, užitečná místa, komunitu a praktické služby ve StudentHubu.",
  alternates: { canonical: "/" },
  openGraph: {
    title: "StudentHub | Studentský život ve tvém městě",
    description: "StudentHub spojuje studentské termíny, místa, komunitu a praktické služby podle města.",
    url: "/",
    images: [{ url: "/brand/cities/studenthub-cities-og-v1.png", width: 1200, height: 630, alt: "StudentHub Brno, Praha, Ostrava a Olomouc" }],
  },
};

export default async function PlatformHomePage({ searchParams }: { searchParams: Promise<{ calendar?: string | string[] }> }) {
  const { calendar } = await searchParams;
  if (typeof calendar !== "string") return <CitySelectorPage />;
  const [cities, catalog] = await Promise.all([getPublishedCities(), getAcademicCatalog()]);
  const source = new URLSearchParams(calendar);
  const destinations = Object.fromEntries(cities.filter(city => city.modules.calendar).map(city => [city.slug, calendarCityHref(city, source, catalog)]));
  return <CitySelectorPage destinations={destinations} />;
}
