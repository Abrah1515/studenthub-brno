// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { MarketplaceListingForm } from "@/components/marketplace-listing-form";
import { brnoCity, prahaCity, type City } from "@/lib/cities";

afterEach(() => { vi.unstubAllGlobals(); });
it("obnoví i nedopsaný inzerát pouze správnému účtu a městu a umožní jeho zahození", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const open = async (ownerId: string, city: City) => {
    await act(async () => root.render(createElement(MarketplaceListingForm, { key: ownerId + city.id, ownerId, city })));
  };
  const button = (label: string) => Array.from(container.querySelectorAll("button")).find(el => el.textContent === label);
  const title = () => container.querySelector<HTMLInputElement>("input[name=title]")!;
  try {
    await open("a", brnoCity);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(title(), "Ab");
      title().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await open("b", brnoCity);
    expect(title().value).toBe("");
    expect(button("Pokračovat v inzerátu")).toBeUndefined();
    await open("a", prahaCity);
    expect(button("Pokračovat v inzerátu")).toBeUndefined();
    await open("a", brnoCity);
    expect(button("Pokračovat v inzerátu")).toBeDefined();
    await act(async () => button("Pokračovat v inzerátu")!.click());
    expect(title().value).toBe("Ab");
    await open("b", brnoCity);
    await open("a", brnoCity);
    await act(async () => button("Zahodit koncept")!.click());
    expect(title().value).toBe("");
    await open("b", brnoCity);
    await open("a", brnoCity);
    expect(button("Pokračovat v inzerátu")).toBeUndefined();
  } finally { await act(async () => root.unmount()); container.remove(); }
});
