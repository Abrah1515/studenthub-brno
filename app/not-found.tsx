"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { listingDetailRoute } from "@/lib/platform-routing";
import { useCurrentCity } from "@/components/city-context";

export default function NotFound() {
  const city = useCurrentCity();
  const listing = listingDetailRoute(usePathname());
  if (listing && listing.slug === city.slug && city.modules[listing.section === "bydleni" ? "housing" : "marketplace"]) {
    const housing = listing.section === "bydleni";
    return <div className="empty-state">
      <h1>Tento inzerát už není dostupný</h1>
      <p>Další inzeráty najdete v sekci {housing ? "Bydlení" : "Burza"} pro město {city.name}.</p>
      <Link className="button button-primary" href={`/${listing.slug}/${listing.section}`}>{housing ? "Prohlédnout další bydlení" : "Prohlédnout další inzeráty"}</Link>
    </div>;
  }
  return <div className="empty-state">
    <h1>Tady nic není</h1><p>Odkaz mohl zestárnout nebo byl obsah odebrán.</p>
    <Link className="button button-primary" href="/">Vybrat město</Link>
  </div>;
}
