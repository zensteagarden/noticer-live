"use client";
// Pause, resume and change limits without a code change. Every change is checked and audited on the server.
import { useState } from "react";
import type { CheckerConfig } from "@/lib/checker/types";

const FIELDS: { key: keyof CheckerConfig; label: string; step?: string }[] = [
  { key: "per_ip_hour", label: "Checks per visitor per hour" },
  { key: "per_ip_day", label: "Checks per visitor per day" },
  { key: "global_day", label: "Checks per day, everyone" },
  { key: "max_concurrent", label: "Checks running at once" },
  { key: "max_upload_mb", label: "Largest upload (MB, up to 4)" },
  { key: "daily_budget_usd", label: "Daily AI budget (USD)", step: "0.01" },
  { key: "monthly_budget_usd", label: "Monthly AI budget (USD)", step: "0.01" },
  { key: "alert_at_percent", label: "Warn at % of daily budget" },
  { key: "max_sources", label: "Sources per check (1 to 6)" },
];

export function AdminControls({ config }: { config: CheckerConfig }) {
  const [c, setC] = useState(config);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);

  async function send(patch: Record<string, unknown>) {
    setBusy(true);
    setMsg("");
    const r = await fetch("/api/check/admin/config", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => null);
    const data = (await r?.json().catch(() => null)) as { config?: CheckerConfig; error?: string } | null;
    setBusy(false);
    if (r?.ok && data?.config) {
      setC(data.config);
      setDraft({});
      setMsg("Saved.");
    } else setMsg(data?.error ?? "Could not save. Sign in again if your session ended.");
  }

  return (
    <div>
      <div className="nck-actions" style={{ marginTop: 0 }}>
        {c.paused ? (
          <button type="button" className="nck-btn is-primary" disabled={busy} onClick={() => send({ paused: false })}>Resume public checks</button>
        ) : (
          <button type="button" className="nck-btn is-primary" disabled={busy} onClick={() => send({ paused: true })}>Pause public checks</button>
        )}
        <button type="button" className="nck-btn" disabled={busy} onClick={() => send({ use_wikipedia: !c.use_wikipedia })}>
          {c.use_wikipedia ? "Stop using Wikipedia" : "Use Wikipedia"}
        </button>
      </div>
      <form
        className="nck-sec"
        onSubmit={(e) => {
          e.preventDefault();
          send(draft);
        }}
      >
        <div className="nck-form">
          {FIELDS.map((f) => (
            <label key={f.key}>
              {f.label}
              <input
                type="number"
                inputMode="decimal"
                step={f.step ?? "1"}
                min="0"
                value={draft[f.key] ?? String(c[f.key])}
                onChange={(e) => setDraft({ ...draft, [f.key]: e.target.value })}
              />
            </label>
          ))}
          <label>
            AI model
            <input value={draft.model ?? c.model} onChange={(e) => setDraft({ ...draft, model: e.target.value })} />
          </label>
          <label style={{ gridColumn: "1 / -1" }}>
            Message shown while paused
            <input value={draft.pause_message ?? c.pause_message} onChange={(e) => setDraft({ ...draft, pause_message: e.target.value })} />
          </label>
        </div>
        <button type="submit" className="nck-btn" style={{ marginTop: "1rem" }} disabled={busy || !Object.keys(draft).length}>Save limits</button>
      </form>
      <p className="nck-toast" role="status" aria-live="polite">{msg}</p>
    </div>
  );
}
