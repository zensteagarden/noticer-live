"use client";
// Zero touch for n8n: connect once, and Noticer reads every workflow's runs. No step to add.
import { useState } from "react";
import { api } from "@/components/watch/client";

interface FirstLook {
  workflow: string;
  client: string;
  runs: number;
  errors: number;
  empty: number;
  last_run_at: string | null;
}

export function ConnectN8n({ onDone }: { onDone?: () => void }) {
  const [base, setBase] = useState("");
  const [key, setKey] = useState("");
  const [client, setClient] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [look, setLook] = useState<{ workflows: number; first_look: FirstLook[] } | null>(null);

  const connect = async () => {
    setBusy(true);
    setError("");
    const r = await api<{ error?: string; workflows: number; first_look: FirstLook[] }>("/api/v1/connections", {
      body: { provider: "n8n", base_url: base.trim(), api_key: key.trim(), client_label: client.trim() },
    });
    setBusy(false);
    if (!r.ok) return setError(r.data.error ?? "That did not connect.");
    setKey("");
    setLook({ workflows: r.data.workflows, first_look: r.data.first_look ?? [] });
    onDone?.();
  };

  const field = "min-w-0 rounded-xl border border-[#D9D4C7] px-4 py-2.5 text-[15px] outline-none focus:border-[#0F172A]";
  const flagged = look?.first_look.filter((w) => w.errors || w.empty) ?? [];

  return (
    <section className="rounded-2xl border border-[#E8E5DE] bg-white p-6 sm:p-8">
      <h2 className="text-[20px] font-bold">Connect your n8n once. Nothing to add to any workflow.</h2>
      <p className="mt-1 text-[15px] text-[#64748B]">
        Noticer reads the runs of every workflow, catches the ones that fail, put out nothing or go quiet, and signs a receipt for each. Read only: it changes nothing in your n8n.
      </p>
      {!look ? (
        <div className="mt-4 grid gap-2 sm:grid-cols-3">
          <input className={field} value={base} onChange={(e) => setBase(e.target.value)} placeholder="Your n8n address, https://…" />
          <input className={field} value={key} onChange={(e) => setKey(e.target.value)} placeholder="n8n API key" type="password" autoComplete="off" />
          <input className={field} value={client} onChange={(e) => setClient(e.target.value)} placeholder="Client name (optional)" />
          <p className="text-[13px] text-[#64748B] sm:col-span-2">
            The API key is in n8n under Settings, then n8n API. Workflows tagged client:Name go under that client.
          </p>
          <button type="button" className="cursor-pointer rounded-full bg-[#0F172A] px-5 py-2.5 text-[15px] font-semibold text-white disabled:opacity-60" disabled={busy || !base.trim() || !key.trim()} onClick={connect}>
            {busy ? "Connecting…" : "Connect n8n"}
          </button>
          {error && <p className="text-[14px] text-[#B91C1C] sm:col-span-3">{error}</p>}
        </div>
      ) : (
        <div className="mt-4">
          <p className="font-semibold">Connected. Watching {look.workflows} workflow{look.workflows === 1 ? "" : "s"} from now on.</p>
          <p className="mt-2 text-[14px] text-[#64748B]">First look at the runs your n8n still holds, from n8n&rsquo;s own run statuses (not yet signed by Noticer):</p>
          {flagged.length === 0 ? (
            <p className="mt-2 text-[15px]">No failed or empty runs found in that history.</p>
          ) : (
            <ul className="mt-2 grid gap-1 text-[15px]">
              {flagged.map((w) => (
                <li key={w.workflow}>
                  <b>{w.workflow}</b> ({w.client}): {w.errors} failed and {w.empty} empty out of {w.runs} runs
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
