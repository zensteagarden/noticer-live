"use client";
// The agency dashboard: one place to add the proof step, see each client's workflows,
// and share each client's monthly proof report.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, supabase } from "@/components/watch/client";
import { ConnectN8n } from "./ConnectN8n";
import { n8nTemplate } from "./n8n";

type Verdict = "PROVED" | "DISPROVED" | "INCONCLUSIVE";

interface Feed {
  plan: "free" | "solo" | "agency" | "scale";
  plan_until: string | null;
  /** End of the free Agency trial, while it runs. */
  trial_until?: string | null;
  brand_name: string | null;
  brand_logo_url?: string | null;
  alerts?: { slack_set: boolean; slack_hint: string | null; email_on: boolean; email: string; alert_email?: string | null; alert_email_ready?: boolean };
  limits: { clients: number; workflows: number; checks: number; history_days: number; report_months: number; sweep_minutes: number; white_label: boolean };
  usage?: { month: string; checks: number };
  keys: { id: string; prefix: string; created_at: string; last_used_at: string | null }[];
  clients: { id: string; name: string; share_token: string }[];
  flows: { id: string; client_id: string; name: string; expected_every_minutes: number | null; last_claim_at: string | null; last_verdict: Verdict | null }[];
  claims: { id: string; flow_id: string; kind: "run" | "missed"; claimed_count: number | null; record_id: string | null; verdict: Verdict; finding: string; receipt_id: string | null; created_at: string }[];
}

const PLAN_NAME = { free: "Free", solo: "Solo", agency: "Agency", scale: "Scale" } as const;
const WORD: Record<Verdict, string> = { PROVED: "Verified", DISPROVED: "Problem", INCONCLUSIVE: "Not certified" };
const PILL: Record<Verdict, string> = {
  PROVED: "bg-[#E7F6EF] text-[#047857]",
  DISPROVED: "bg-[#FDECEC] text-[#B91C1C]",
  INCONCLUSIVE: "bg-[#FDF4E3] text-[#A35A00]",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const when = (iso: string) => {
  const d = new Date(iso);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.toTimeString().slice(0, 5)}`;
};
const every = (m: number | null) => (m === null ? "no schedule set" : m < 60 ? `every ${m} min` : m % 1440 === 0 ? `every ${m / 1440} day${m === 1440 ? "" : "s"}` : `every ${Math.round(m / 60)} h`);

function Pill({ v }: { v: Verdict | null }) {
  if (!v) return <span className="rounded-full bg-[#F1F5F9] px-2.5 py-0.5 text-[13px] text-[#64748B]">No runs yet</span>;
  return <span className={`whitespace-nowrap rounded-full px-2.5 py-0.5 text-[13px] font-semibold ${PILL[v]}`}>{WORD[v]}</span>;
}

/** Checks used this month against the plan. Going over never stops anything. */
function UsageMeter({ used, limit }: { used: number; limit: number }) {
  const pct = limit > 0 ? used / limit : 0;
  const color = pct >= 1 ? "#FF3B30" : pct >= 0.8 ? "#FF9500" : "#34C759";
  return (
    <div className="mt-4">
      <div className="flex justify-between text-[13px] text-[#64748B]">
        <span>Checks this month</span>
        <span>{used.toLocaleString("en-US")} of {limit.toLocaleString("en-US")}</span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-[#F1F5F9]" role="progressbar" aria-valuemin={0} aria-valuemax={limit} aria-valuenow={used} aria-label="Checks used this month">
        <div className="h-full rounded-full" style={{ width: `${Math.min(100, pct * 100)}%`, background: color }} />
      </div>
      {pct >= 1 ? (
        <p className="mt-2 text-[13px] text-[#B91C1C]">You have used this month&apos;s checks. Nothing stops: checking carries on, and you can move up a plan for next month.</p>
      ) : pct >= 0.8 ? (
        <p className="mt-2 text-[13px] text-[#A35A00]">You have used {Math.floor(pct * 100)}% of this month&apos;s checks. Nothing stops if you go over.</p>
      ) : null}
    </div>
  );
}

export function AgencyDashboard() {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [email, setEmail] = useState("");
  const [notice, setNotice] = useState("");
  const [newKey, setNewKey] = useState<string | null>(null);
  const [clientLabel, setClientLabel] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [brand, setBrand] = useState("");
  const [logo, setLogo] = useState("");
  const [slack, setSlack] = useState("");
  const [alertTo, setAlertTo] = useState("");
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState("");
  const [origin, setOrigin] = useState("https://noticer-live.vercel.app");

  const load = useCallback(async () => {
    const r = await api<Feed>("/api/agency/feed");
    if (r.status === 401) {
      window.location.replace("/login?next=/app/agency");
      return;
    }
    if (!r.ok) {
      setNotice(r.data.error ?? "The dashboard could not be loaded.");
      return;
    }
    setFeed(r.data);
    setBrand((b) => b || r.data.brand_name || "");
    setLogo((l) => l || r.data.brand_logo_url || "");
  }, []);

  useEffect(() => {
    setOrigin(window.location.origin);
    (async () => {
      const { data } = await supabase().auth.getSession();
      if (!data.session) {
        window.location.replace("/login?next=/app/agency");
        return;
      }
      setEmail(data.session.user.email ?? "");
      const p = new URLSearchParams(window.location.search);
      if (p.get("upgraded")) setNotice("Thank you. Your plan is being switched on; it can take a few seconds to show here.");
      if (p.size) window.history.replaceState(null, "", "/app/agency");
      await load();
    })();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), 30_000);
    return () => clearInterval(t);
  }, [load]);

  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setTimeout(() => setCopied(""), 1800);
    } catch {
      /* clipboard blocked */
    }
  };

  const createKey = async () => {
    setBusy("key");
    const r = await api<{ key?: string }>("/api/agency/keys", { body: { action: "create" } });
    setBusy("");
    if (!r.ok || !r.data.key) return setNotice(r.data.error ?? "The key could not be created.");
    setNewKey(r.data.key);
    await load();
  };
  const disableKey = async (id: string, prefix: string) => {
    if (!window.confirm(`Turn off the key starting ${prefix}? Workflows using it will stop being checked.`)) return;
    await api("/api/agency/keys", { body: { action: "disable", id } });
    await load();
  };
  const saveBrand = async () => {
    setBusy("brand");
    const r = await api("/api/agency/brand", { body: { brand, logo } });
    setBusy("");
    setNotice(r.ok ? "Saved. Your name now appears on your clients' reports." : r.data.error ?? "That did not save.");
    await load();
  };
  const saveSlack = async (value: string) => {
    setBusy("slack");
    const r = await api<{ warning?: string }>("/api/agency/alerts", { body: { slack: value, test: Boolean(value) } });
    setBusy("");
    setNotice(!r.ok ? r.data.error ?? "That did not save." : r.data.warning ?? (value ? "Saved. A test message was sent to your alert link." : "Alerts to your link are turned off."));
    if (r.ok) setSlack("");
    await load();
  };
  const saveAlertEmail = async (value: string) => {
    setBusy("alert-email");
    const r = await api<{ sending?: boolean }>("/api/agency/alerts", { body: { email: value } });
    setBusy("");
    setNotice(
      !r.ok
        ? r.data.error ?? "That did not save."
        : !value
        ? "Email alerts turned off."
        : r.data.sending
        ? `Saved. Alerts will also go to ${value}.`
        : `Saved. Email sending is not switched on yet, so nothing goes to ${value} until it is.`,
    );
    if (r.ok) setAlertTo("");
    await load();
  };
  const checkout = async (plan: string, interval: "month" | "year" = "month") => {
    setBusy(interval === "year" ? `${plan}-year` : plan);
    const r = await api<{ url?: string }>("/api/agency/checkout", { body: { plan, interval } });
    setBusy("");
    if (r.ok && r.data.url) window.location.assign(r.data.url);
    else setNotice(r.data.error ?? "Checkout could not be started.");
  };
  const download = (key?: string) => {
    const data = JSON.stringify(n8nTemplate({ key, client: clientLabel.trim() || undefined, site: origin }), null, 2);
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([data], { type: "application/json" }));
    a.download = "noticer-proof-step.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const claims = useMemo(() => {
    if (!feed) return [];
    if (!selected) return feed.claims;
    const ids = new Set(feed.flows.filter((f) => f.client_id === selected).map((f) => f.id));
    return feed.claims.filter((c) => ids.has(c.flow_id));
  }, [feed, selected]);

  if (!feed) {
    return (
      <div className="board-page min-h-screen bg-[#F8F7F4] px-6 py-24 text-center text-[#64748B]">
        {notice || "Loading your dashboard…"}
      </div>
    );
  }

  const flowById = new Map(feed.flows.map((f) => [f.id, f]));
  const clientById = new Map(feed.clients.map((c) => [c.id, c]));
  const firstRun = feed.clients.length === 0;
  const curl = `curl -X POST ${origin}/api/v1/claims \\
  -H "Authorization: Bearer ${newKey ?? "nk_YOUR_KEY"}" \\
  -H "content-type: application/json" \\
  -d '{"client":"${clientLabel.trim() || "Acme Dental"}","workflow":"New leads to CRM","count":14,"expected_every_minutes":60}'`;

  const card = "rounded-2xl border border-[#E8E5DE] bg-white";
  const btn = "cursor-pointer rounded-full bg-[#0F172A] px-5 py-2.5 text-[15px] font-semibold text-white hover:bg-[#1E293B] disabled:opacity-60";
  const quiet = "cursor-pointer rounded-full border border-[#D9D4C7] bg-white px-4 py-2 text-[14px] text-[#334155] hover:border-[#0F172A]";

  return (
    <div className="board-page min-h-screen bg-[#F8F7F4] text-[#0F172A]">
      <header className="border-b border-[#E8E5DE]">
        <div className="mx-auto flex w-full max-w-[1100px] flex-wrap items-center justify-between gap-3 px-6 py-5">
          <div className="flex items-center gap-3">
            <Link href="/" className="text-[18px] font-extrabold tracking-[0.04em]">NOTICER</Link>
            <span className="rounded-full bg-[#0F172A] px-2.5 py-0.5 text-[12px] font-semibold text-white">{PLAN_NAME[feed.plan]}</span>
          </div>
          <div className="flex items-center gap-4 text-[14px] text-[#475569]">
            <span className="hidden sm:inline">{email}</span>
            <Link href="/app" className="hover:text-[#0F172A]">Site checks</Link>
            <button
              type="button"
              className="cursor-pointer hover:text-[#0F172A]"
              onClick={async () => {
                await supabase().auth.signOut();
                window.location.assign("/");
              }}
            >
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[1100px] space-y-8 px-6 py-10">
        {notice && (
          <p role="status" className="rounded-xl border border-[#E8D9A8] bg-[#FBF5E3] px-4 py-3 text-[15px] text-[#6B5414]">
            {notice} <button type="button" className="ml-2 cursor-pointer underline" onClick={() => setNotice("")}>Dismiss</button>
          </p>
        )}

        {/* Zero touch: connect n8n once, no step in any workflow */}
        <ConnectN8n onDone={() => void load()} />

        {/* Setup by hand: always available */}
        <section className={`${card} p-6 sm:p-8`}>
          <h1 className="text-[26px] font-bold tracking-[-0.01em]">{firstRun ? "Or add the proof step to a workflow by hand" : "Add the step to another workflow by hand"}</h1>
          <p className="mt-2 text-[16px] text-[#475569]">For Make, Zapier or any tool. It sends counts and ids only, and this way Noticer never connects to your account.</p>
          <ol className="mt-6 space-y-6">
            <li>
              <p className="font-semibold">1. Name the client (as you want it on their report)</p>
              <input
                value={clientLabel}
                onChange={(e) => setClientLabel(e.target.value)}
                placeholder="Acme Dental"
                maxLength={80}
                className="mt-2 w-full max-w-sm rounded-xl border border-[#D9D4C7] bg-white px-4 py-2.5 text-[16px] outline-none focus:border-[#0F172A]"
              />
            </li>
            <li>
              <p className="font-semibold">2. Get the step for n8n</p>
              {newKey ? (
                <div className="mt-2 space-y-3">
                  <p className="text-[15px] text-[#475569]">Your new API key. Copy it now: it is shown only once.</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <code className="max-w-full break-all rounded-lg bg-[#0F172A] px-3 py-2 font-mono text-[13px] text-[#E2E8F0]">{newKey}</code>
                    <button type="button" className={quiet} onClick={() => copy(newKey, "key")}>{copied === "key" ? "Copied ✓" : "Copy"}</button>
                  </div>
                  <button type="button" className={btn} onClick={() => download(newKey)}>Download the n8n step (key included)</button>
                </div>
              ) : (
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <button type="button" className={btn} disabled={busy === "key"} onClick={createKey}>{busy === "key" ? "Creating…" : "Create an API key and the step"}</button>
                  <button type="button" className={quiet} onClick={() => download()}>Download the step without a key</button>
                </div>
              )}
            </li>
            <li>
              <p className="font-semibold">3. In n8n, import the file and connect it after the workflow&rsquo;s last step</p>
              <p className="mt-1 text-[15px] text-[#475569]">
                Run the workflow once. The result appears below within seconds. Make, Zapier or anything else: send the same request from an HTTP or webhook step.
              </p>
              <details className="mt-3">
                <summary className="cursor-pointer text-[14px] font-medium text-[#334155]">Show the request</summary>
                <div className="mt-2 flex items-start gap-2">
                  <pre className="min-w-0 flex-1 overflow-x-auto rounded-xl bg-[#0F172A] p-4 font-mono text-[12.5px] leading-relaxed text-[#E2E8F0]">{curl}</pre>
                  <button type="button" className={quiet} onClick={() => copy(curl, "curl")}>{copied === "curl" ? "Copied ✓" : "Copy"}</button>
                </div>
                <p className="mt-2 text-[14px] text-[#64748B]">
                  Optional fields: <code>record_id</code>, <code>target_url</code> with <code>target_contains</code> (a page or API where the result can be read from outside), <code>expected_min</code>, <code>expected_max</code>. See <Link href="/docs#claims" className="underline">the docs</Link>.
                </p>
              </details>
            </li>
          </ol>
          <p className="mt-6 text-[14px] text-[#64748B]">Rather we set it up for you? Reply to any of our emails and we will write the step for your workflow.</p>
        </section>

        {/* Clients */}
        {feed.clients.length > 0 && (
          <section>
            <div className="flex flex-wrap items-end justify-between gap-3">
              <h2 className="text-[22px] font-bold">Clients</h2>
              <p className="text-[14px] text-[#64748B]">{feed.clients.length} of {feed.limits.clients} client{feed.limits.clients === 1 ? "" : "s"} · {feed.flows.length} workflow{feed.flows.length === 1 ? "" : "s"}</p>
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              {feed.clients.map((c) => {
                const flows = feed.flows.filter((f) => f.client_id === c.id);
                const link = `${origin}/report/${c.share_token}`;
                const bad = flows.filter((f) => f.last_verdict === "DISPROVED").length;
                return (
                  <article key={c.id} className={`${card} p-5 ${selected === c.id ? "ring-2 ring-[#E5C158]" : ""}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <h3 className="text-[18px] font-bold">{c.name}</h3>
                        <p className={`text-[14px] ${bad ? "text-[#B91C1C]" : "text-[#64748B]"}`}>{bad ? `${bad} workflow${bad === 1 ? "" : "s"} need attention` : "All workflows look right"}</p>
                      </div>
                      <button type="button" className="cursor-pointer text-[14px] text-[#334155] underline underline-offset-4" onClick={() => setSelected(selected === c.id ? null : c.id)}>
                        {selected === c.id ? "Show all runs" : "Show runs"}
                      </button>
                    </div>
                    <ul className="mt-4 divide-y divide-[#F1EFEA]">
                      {flows.map((f) => (
                        <li key={f.id} className="flex items-center justify-between gap-3 py-2.5">
                          <div className="min-w-0">
                            <p className="truncate font-medium">{f.name}</p>
                            <p className="text-[13px] text-[#64748B]">{every(f.expected_every_minutes)}{f.last_claim_at ? ` · last run ${when(f.last_claim_at)}` : ""}</p>
                          </div>
                          <Pill v={f.last_verdict} />
                        </li>
                      ))}
                    </ul>
                    <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-[#F1EFEA] pt-4">
                      <a href={link} target="_blank" rel="noreferrer" className={quiet}>Open this month&rsquo;s proof report</a>
                      <button type="button" className={quiet} onClick={() => copy(link, c.id)}>{copied === c.id ? "Link copied ✓" : "Copy link for the client"}</button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        )}

        {/* Runs */}
        {feed.claims.length > 0 && (
          <section>
            <h2 className="text-[22px] font-bold">{selected ? `Runs for ${clientById.get(selected)?.name ?? "this client"}` : "Latest runs"}</h2>
            <div className={`${card} mt-4 overflow-hidden`}>
              {claims.slice(0, 100).map((c) => {
                const f = flowById.get(c.flow_id);
                return (
                  <div key={c.id} className="border-b border-[#F1EFEA] px-5 py-4 last:border-b-0">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-medium">
                        {f?.name ?? "Workflow"} <span className="font-normal text-[#64748B]">· {f ? clientById.get(f.client_id)?.name : ""}</span>
                      </p>
                      <div className="flex items-center gap-3">
                        <span className="text-[13px] text-[#64748B]">{when(c.created_at)}</span>
                        <Pill v={c.verdict} />
                      </div>
                    </div>
                    <p className="mt-1 text-[15px] text-[#334155]">
                      {c.kind === "missed" || c.verdict === "PROVED" ? "" : c.claimed_count !== null ? `Claimed ${c.claimed_count} item${Number(c.claimed_count) === 1 ? "" : "s"}${c.record_id ? `, record ${c.record_id}` : ""}. ` : c.record_id ? `Claimed record ${c.record_id}. ` : ""}
                      {c.finding}
                      {c.receipt_id && <> <a href={`/receipts/${c.receipt_id}`} target="_blank" rel="noreferrer" className="text-[#64748B] underline underline-offset-4">receipt</a></>}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Settings and plan */}
        <section className="grid gap-4 md:grid-cols-2">
          <div className={`${card} p-6`}>
            <h2 className="text-[18px] font-bold">Your name and logo on client reports</h2>
            <p className="mt-1 text-[14px] text-[#64748B]">{feed.limits.white_label ? "Shown at the top of every client's proof report." : "Shown on reports with the Agency or Scale plan."}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <input value={brand} onChange={(e) => setBrand(e.target.value)} maxLength={80} placeholder="Your agency" className="min-w-0 flex-1 rounded-xl border border-[#D9D4C7] px-4 py-2.5 text-[16px] outline-none focus:border-[#0F172A]" />
              <button type="button" className={btn} disabled={busy === "brand"} onClick={saveBrand}>Save</button>
            </div>
            <input value={logo} onChange={(e) => setLogo(e.target.value)} maxLength={400} placeholder="Link to your logo image (https://…)" className="mt-2 w-full rounded-xl border border-[#D9D4C7] px-4 py-2.5 text-[15px] outline-none focus:border-[#0F172A]" />

            <h3 className="mt-6 text-[15px] font-semibold">Alerts in Slack or any webhook</h3>
            <p className="mt-1 text-[14px] text-[#64748B]">
              {feed.alerts?.slack_set ? `On: problems go to your alert link ending …${feed.alerts.slack_hint}.` : "Paste a Slack incoming-webhook link, or any https webhook address (n8n, Make, Zapier, Discord or your own service). You get a message when a workflow goes wrong, and when it works again."}
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              <input value={slack} onChange={(e) => setSlack(e.target.value)} placeholder="https://hooks.slack.com/services/… or any https webhook" className="min-w-0 flex-1 rounded-xl border border-[#D9D4C7] px-4 py-2.5 text-[15px] outline-none focus:border-[#0F172A]" />
              <button type="button" className={btn} disabled={busy === "slack" || !slack.trim()} onClick={() => saveSlack(slack.trim())}>Save and test</button>
            </div>
            {feed.alerts?.slack_set && (
              <button type="button" className="mt-2 cursor-pointer text-[14px] text-[#B91C1C] underline underline-offset-4" onClick={() => saveSlack("")}>Turn off alerts to this link</button>
            )}
            <p className="mt-1 text-[13px] text-[#94A3B8]">
              <a href="https://api.slack.com/messaging/webhooks" target="_blank" rel="noreferrer" className="underline">How to get a Slack webhook link</a> (about 2 minutes).
            </p>

            <h3 className="mt-6 text-[15px] font-semibold">Alerts by email</h3>
            <p className="mt-1 text-[14px] text-[#64748B]">
              {feed.alerts?.alert_email_ready === false
                ? "Email alerts are not switched on yet. Slack alerts work now."
                : feed.alerts?.alert_email
                ? `On: problems also go to ${feed.alerts.alert_email}.`
                : "Off. Add an address to get an email when a workflow goes wrong, and when it works again. It can be different from your sign-in email."}
            </p>
            {feed.alerts?.alert_email_ready !== false && (
              <>
                <div className="mt-2 flex flex-wrap gap-2">
                  <input type="email" value={alertTo} onChange={(e) => setAlertTo(e.target.value)} maxLength={254} placeholder="alerts@youragency.com" className="min-w-0 flex-1 rounded-xl border border-[#D9D4C7] px-4 py-2.5 text-[15px] outline-none focus:border-[#0F172A]" />
                  <button type="button" className={btn} disabled={busy === "alert-email" || !alertTo.trim()} onClick={() => saveAlertEmail(alertTo.trim())}>Save</button>
                </div>
                {feed.alerts?.alert_email && (
                  <button type="button" className="mt-2 cursor-pointer text-[14px] text-[#B91C1C] underline underline-offset-4" onClick={() => saveAlertEmail("")}>Turn off email alerts</button>
                )}
              </>
            )}

            {feed.keys.length > 0 && (
              <>
                <h3 className="mt-6 text-[15px] font-semibold">API keys</h3>
                <ul className="mt-2 space-y-2 text-[14px]">
                  {feed.keys.map((k) => (
                    <li key={k.id} className="flex items-center justify-between gap-3">
                      <span><code className="font-mono">{k.prefix}…</code> <span className="text-[#64748B]">{k.last_used_at ? `used ${when(k.last_used_at)}` : "not used yet"}</span></span>
                      <button type="button" className="cursor-pointer text-[#B91C1C] underline underline-offset-4" onClick={() => disableKey(k.id, k.prefix)}>Turn off</button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>

          <div id="plan" className={`${card} scroll-mt-6 p-6`}>
            <h2 className="text-[18px] font-bold">Plan: {PLAN_NAME[feed.plan]}</h2>
            <p className="mt-1 text-[14px] text-[#64748B]">
              {feed.limits.clients} client{feed.limits.clients === 1 ? "" : "s"}, {feed.limits.checks.toLocaleString("en-US")} checks a month, {feed.limits.history_days} days of history
              {feed.plan_until && feed.plan !== "free" && !feed.trial_until ? `, paid until ${when(feed.plan_until).split(",")[0]} ${new Date(feed.plan_until).getFullYear()}` : ""}.
            </p>
            {feed.trial_until && (
              <p className="mt-2 rounded-xl bg-[#EEF4FF] px-4 py-3 text-[14px] text-[#1E3A8A]">
                Free Agency trial until {when(feed.trial_until).split(",")[0]}. After that your account moves to the Free plan by itself. No card, nothing to cancel.
              </p>
            )}
            <UsageMeter used={feed.usage?.checks ?? 0} limit={feed.limits.checks} />
            {(feed.plan === "free" || feed.plan === "solo" || Boolean(feed.trial_until)) && (
              <div className="mt-4 rounded-xl bg-[#FBF5E3] p-4">
                <p className="font-semibold">Founding agencies: a full year of Agency for $199</p>
                <p className="mt-1 text-[14px] text-[#6B5414]">15 clients, 50,000 checks a month, reports with your logo. Normally $99 a month. First 10 agencies only.</p>
                <button type="button" className={`${btn} mt-3`} disabled={busy === "founding"} onClick={() => checkout("founding")}>{busy === "founding" ? "Opening…" : "Take a founding place"}</button>
              </div>
            )}
            <div className="mt-4 grid gap-2">
              {([
                ["solo", "Solo", "$29 a month, or $290 a year", "3 clients, about $9.67 a client. 10,000 checks a month, 30 days history"],
                ["agency", "Agency", "$99 a month, or $990 a year", "15 clients, $6.60 a client. 50,000 checks a month, your logo on reports"],
                ["scale", "Scale", "$299 a month, or $2,990 a year", "50 clients, about $5.98 a client. 250,000 checks a month, 24 months of reports"],
              ] as const).map(([id, name, price, what]) => (
                <div key={id} className="flex items-center justify-between gap-3 rounded-xl border border-[#F1EFEA] px-4 py-3">
                  <div>
                    <p className="font-semibold">{name} <span className="font-normal text-[#64748B]">· {price}</span></p>
                    <p className="text-[13px] text-[#64748B]">{what}</p>
                  </div>
                  {feed.plan === id && !feed.trial_until ? (
                    <span className="text-[14px] text-[#047857]">Current</span>
                  ) : (
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <button type="button" className={quiet} disabled={busy === id} onClick={() => checkout(id)}>{busy === id ? "Opening…" : "Monthly"}</button>
                      <button type="button" className="cursor-pointer text-[13px] text-[#0F172A] underline underline-offset-4" disabled={busy === `${id}-year`} onClick={() => checkout(id, "year")}>{busy === `${id}-year` ? "Opening…" : "Yearly, 2 months free"}</button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
