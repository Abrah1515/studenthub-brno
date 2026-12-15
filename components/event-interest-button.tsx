"use client";

import { Users } from "lucide-react";
import { useState } from "react";

type Props = {
  eventId: string;
  interested: boolean;
  count: number;
  disabled: boolean;
  onConfirmed: (interested: boolean, count: number, growth: number) => void;
};

export function EventInterestButton({ eventId, interested, count, disabled, onConfirmed }: Props) {
  const [busy, setBusy] = useState(false);
  const [failedChoice, setFailedChoice] = useState<boolean | null>(null);
  async function save(next: boolean) {
    setBusy(true);
    setFailedChoice(null);
    try {
      const response = await fetch(`/api/community-events/${eventId}/interest`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ interested: next }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      if (result.interested !== next || !Number.isFinite(result.count) || !Number.isFinite(result.growth)) throw new Error();
      onConfirmed(result.interested, result.count, result.growth);
    } catch {
      setFailedChoice(next);
    } finally { setBusy(false); }
  }
  return <>
    <button type="button" className={`button button-secondary ${interested ? "is-active" : ""}`}
      aria-pressed={interested} aria-busy={busy} disabled={disabled || busy} onClick={() => void save(!interested)}>
      <Users size={16} fill={interested ? "currentColor" : "none"} />Mám zájem
      <span aria-label={`${count} zájemců`}>{count}</span>
    </button>
    {failedChoice !== null && <div role="alert" className="error-state">Změnu zájmu se nepodařilo potvrdit.{" "}
      <button type="button" className="text-link" onClick={() => void save(failedChoice)}>Zkusit znovu</button>
    </div>}
  </>;
}
