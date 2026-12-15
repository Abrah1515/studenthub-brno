import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HousingDetail } from "@/components/housing-detail";
import { getPublishedCityModule } from "@/lib/city-data";
import { getOwnedHousingListings, getPublicHousingListing } from "@/lib/housing-server";
import { getListingViewer } from "@/lib/listing-visibility";
import { cache } from "react";

type Props = { params: Promise<{ city: string; id: string }> };
const readDetail = cache(async (slug: string, id: string) => {
  const city = await getPublishedCityModule(slug, "housing");
  if (!city) notFound();
  const account = await getListingViewer();
  const item = await getPublicHousingListing(id, account?.id, city.id);
  return { city, account, item };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { city: slug, id } = await params;
  const { city, item } = await readDetail(slug, id);
  if (!item) return { title: "Inzerát bydlení", robots: { index: false, follow: false } };
  return {
    title: `${item.title} · Bydlení`, description: item.shortDescription,
    alternates: { canonical: `/${city.slug}/bydleni/${item.id}` },
    openGraph: { title: item.title, description: item.shortDescription, type: "article" },
  };
}

export default async function HousingDetailPage({ params }: Props) {
  const { city: slug, id } = await params;
  const { city, account, item } = await readDetail(slug, id);
  if (item) return <HousingDetail item={item} canShare />;
  const own = account && (await getOwnedHousingListings(account.id)).find(value => value.id === id && value.cityId === city.id);
  if (!own) notFound();
  return <HousingDetail item={own} canShare={false} />;
}
