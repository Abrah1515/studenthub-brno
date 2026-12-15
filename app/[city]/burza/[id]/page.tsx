import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MarketplaceDetail } from "@/components/marketplace-detail";
import { getPublishedCityModule } from "@/lib/city-data";
import { getPublicMarketplaceListing } from "@/lib/marketplace-server";
import { getListingViewer } from "@/lib/listing-visibility";
import { cache } from "react";

type Props = { params: Promise<{ city: string; id: string }> };
const readDetail = cache(async (slug: string, id: string) => {
  const city = await getPublishedCityModule(slug, "marketplace");
  if (!city) notFound();
  const viewer = await getListingViewer();
  const item = await getPublicMarketplaceListing(id, viewer?.id, city.id);
  if (!item) notFound();
  return { city, item };
});

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { city: slug, id } = await params;
  const { city, item } = await readDetail(slug, id);
  return { title: `${item.title} · Studentská burza`, description: item.shortDescription, alternates: { canonical: `/${city.slug}/burza/${item.id}` } };
}
export default async function MarketplaceDetailPage({ params }: Props) {
  const { city: slug, id } = await params;
  const { city, item } = await readDetail(slug, id);
  return <MarketplaceDetail item={item} citySlug={city.slug} />;
}
