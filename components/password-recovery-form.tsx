"use client";

import { KeyRound } from "lucide-react";
import { useState, type FormEvent } from "react";
import { LegalLinks } from "@/components/legal-links";

export function PasswordRecoveryForm() {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || message) return;
    setError("");
    if (password !== again) {
      setError("Hesla se neshodují.");
      return;
    }
    setPending(true);
    try {
      const response = await fetch("/api/auth/update-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(result.message || "Heslo se nepodařilo změnit.");
        return;
      }
      setMessage(result.message || "Heslo bylo změněno.");
      window.setTimeout(() => window.location.assign(result.next || "/brno/nastaveni"), 900);
    } catch {
      setError("Spojení se přerušilo. Zkuste změnu hesla odeslat znovu.");
    } finally {
      setPending(false);
    }
  }

  return <form className="form-card auth-card" onSubmit={submit}>
    <h2>Nové heslo</h2>
    <p>Odkaz je jednorázový a časově omezený. Po změně odhlásíme ostatní staré relace.</p>
    <label>
      <span>Nové heslo</span>
      <input type="password" autoComplete="new-password" minLength={10} maxLength={128}
        value={password} onChange={(event) => setPassword(event.target.value)} required />
    </label>
    <label>
      <span>Nové heslo znovu</span>
      <input type="password" autoComplete="new-password" minLength={10} maxLength={128}
        value={again} onChange={(event) => setAgain(event.target.value)} required />
    </label>
    {error && <p className="field-error" role="alert">{error}</p>}
    {message && <p className="success-message" role="status">{message}</p>}
    <button className="button button-primary" type="submit" disabled={pending || Boolean(message)}>
      <KeyRound size={17} />{pending ? "Ukládám…" : "Změnit heslo"}
    </button>
    <LegalLinks />
  </form>;
}
