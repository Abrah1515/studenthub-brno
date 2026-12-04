"use client";

import { Share2 } from "lucide-react";
import { useState } from "react";

export function ShareItem({ href, title, label = "Sdílet", className = "button button-secondary" }: {
  href: string;
  title: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const [manualUrl, setManualUrl] = useState("");
  async function share() {
    const url = new URL(href, window.location.href).href;
    setCopied(false);
    setManualUrl("");
    if (navigator.share) {
      try {
        await navigator.share({ title, url });
        return;
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setManualUrl(url);
    }
  }
  return <>
    <button className={className} type="button" onClick={share} title={`Sdílet: ${title}`}>
      <Share2 size={16} aria-hidden="true" /><span>{label}</span>
    </button>
    {copied && <small role="status">Odkaz zkopírován</small>}
    {manualUrl && <label>Odkaz ke zkopírování<input readOnly value={manualUrl} onFocus={event => event.currentTarget.select()} /></label>}
  </>;
}
