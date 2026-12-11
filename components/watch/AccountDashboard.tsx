"use client";
// A signed-in customer's own dashboard: their sites, their verdicts, their plan.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, clearTrial, readTrial, supabase, type Feed, type WatchEventRow } from "./client";
import { Dashboard, HeaderButton, Logo, type PendingRow } from "./Dashboard";

const PLAN_NAMES: Record<string, string> = { free: "Free", starter: "Starter", pro: "Pro", agency: "Agency" };
const compact = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k` : String(n));

export function AccountDashboard() {
  const [feed, setFeed] = useState<Feed | null>(null);
  const [ready, setReady] = useState(false);
  const [pending, setPending] = useState<PendingRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [planting, setPlanting] = useState(false);
  const [notice, setNotice] = useState("");
  const [addUrl, setAddUrl] = useState("");
  const [adding, setAdding] = useState(false);
  const booted = useRef(false);

  const load = useCallback(async () => {
    const f = await api<Feed>("/api/watch/feed");
    if (f.status === 401) {
      window.location.replace("/login");
      return null;
    }
    if (f.ok) setFeed(f.data);
    return f.ok ? f.data : null;
  }, []);

  const runAll = useCallback(async (siteId: string, watchers: PendingRow[]) => {
    setBusy(true);
    setPending(watchers);
    for (const w of watchers) {
      const r = await api<{ event: WatchEventRow }>("/api/watch/run", { body: { siteId, watcherId: w.id } });
      setPending((p) => p.filter((x) => x.id !== w.id));
      if (r.ok && r.data.event) setFeed((f) => (f ? { ...f, events: [r.data.event, ...f.events] } : f));
      else if (r.status === 429) {
        setNotice(r.data.error ?? "Check limit reached.");
        break;
      }
    }
    setPending([]);
    setBusy(false);
    await load();
  }, [load]);

  const addSite = useCallback(async (url: string) => {
    setAdding(true);
    setNotice("");
    const s = await api<{ site: { id: string }; watchers: PendingRow[] }>("/api/watch/start", { body: { url } });
    setAdding(false);
    if (!s.ok) {
      setNotice(s.data.error ?? "That address could not be watched.");
      return;
    }
    setAddUrl("");
    await load();
    await runAll(s.data.site.id, s.data.watchers);
  }, [load, runAll]);

  useEffect(() => {
    if (booted.current) return;
    booted.current = true;
    (async () => {
      const { data } = await supabase().auth.getSession();
      if (!data.session) {
        window.location.replace("/login");
        return;
      }
      const params = new URLSearchParams(window.location.search);
      // Keep the trial the visitor started before signing up.
      const trial = readTrial();
      if (trial) {
        await api("/api/watch/claim", { body: {}, trial: trial.token });
        clearTrial();
      }
      const f = await load();
      setReady(true);
      if (params.get("upgraded")) setNotice("Thank you. Your plan is being switched on; it can take a few seconds to show here.");
      const add = params.get("add");
      if (add && f && f.sites.length < f.limits.sites) await addSite(add);
      if (params.size) window.history.replaceState(null, "", "/app");
    })();
  }, [load, addSite]);

  // Scheduled checks land in the background; keep the feed fresh.
  useEffect(() => {
    const t = setInterval(() => {
      if (!busy && document.visibilityState === "visible") void load();
    }, 30_000);
    return () => clearInterval(t);
  }, [busy, load]);

  if (!ready || !feed) return <div className="min-h-screen bg-stage" />;

  const site = feed.sites[0] ?? null;
  const planName = PLAN_NAMES[feed.plan] ?? "Free";
  const canAdd = feed.sites.length < feed.limits.sites;

  const signOut = async () => {
    await supabase().auth.signOut();
    window.location.assign("/");
  };
  const plant = async () => {
    if (!site || planting) return;
    setPlanting(true);
    const r = await api<{ event: WatchEventRow }>("/api/watch/run", { body: { siteId: site.id, planted: true } });
    if (r.ok && r.data.event) setFeed((f) => (f ? { ...f, events: [r.data.event, ...f.events], kpis: { ...f.kpis, verified_24h: f.kpis.verified_24h + 1, failures_24h: f.kpis.failures_24h + 1 } } : f));
    else setNotice(r.data.error ?? "The test could not be run.");
    setPlanting(false);
  };
  const runNow = async () => {
    for (const s of feed.sites) {
      await runAll(s.id, feed.watchers.filter((w) => w.site_id === s.id).map((w) => ({ id: w.id, workflow: w.workflow, target: w.target })));
    }
  };
  const removeSite = async (id: string, host: string) => {
    if (!window.confirm(`Stop watching ${host} and delete its history?`)) return;
    await api(`/api/watch/site?id=${id}`, { method: "DELETE" });
    await load();
  };
  const manageBilling = async () => {
    const r = await api<{ url: string }>("/api/billing/portal", { body: {} });
    if (r.ok && r.data.url) window.location.assign(r.data.url);
    else setNotice(r.data.error ?? "The billing page could not be opened.");
  };

  if (!feed.sites.length) {
    return (
      <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center gap-6 px-5 py-16">
        <Logo />
        <h1 className="text-3xl font-extrabold tracking-[-0.02em]">Add your site</h1>
        <p className="text-[15px] text-[#CBD5E1]">Enter a website or API address. Noticer sets up the watchers and your dashboard fills with real verdicts in about a minute.</p>
        <AddForm value={addUrl} onChange={setAddUrl} onSubmit={() => addSite(addUrl)} busy={adding} label="Start watching" />
        {notice && <p role="alert" className="text-[13px] text-[#FCA5A5]">{notice}</p>}
        <button type="button" onClick={signOut} className="self-start text-[13px] text-[#94A3B8] underline underline-offset-4 hover:text-white">Sign out</button>
      </main>
    );
  }

  return (
    <Dashboard
      subject={feed.sites.length === 1 ? site!.host : `${feed.sites.length} sites`}
      live
      events={feed.events}
      pending={pending}
      kpis={{ verified: feed.kpis.verified_24h, failures: feed.kpis.failures_24h, latencyMs: feed.kpis.median_latency_ms }}
      usage={{ label: "Plan usage", value: `${compact(feed.checks_this_month)} / ${compact(feed.limits.checks)}`, note: `checks this month · ${planName} plan` }}
      emptyText="Your first verdicts are on their way."
      actions={
        <>
          <HeaderButton onClick={runNow} disabled={busy}>{busy ? "Checking…" : "Run checks now"}</HeaderButton>
          <HeaderButton tone="danger" onClick={plant} disabled={planting || busy}>{planting ? "Running…" : "Run a test failure"}</HeaderButton>
          {feed.plan === "free" ? (
            <Link href="/pricing" className="inline-flex items-center rounded-md border border-gold bg-gold px-3 py-1.5 text-[12px] font-bold text-ink transition-all hover:bg-[#f0d070]">Upgrade</Link>
          ) : (
            <HeaderButton onClick={manageBilling}>Billing</HeaderButton>
          )}
          <HeaderButton onClick={signOut}>Sign out</HeaderButton>
        </>
      }
      banner={
        <div className="hairline-b flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 bg-[#0C1322] px-5 py-2.5 sm:px-6">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {feed.sites.map((s) => (
              <span key={s.id} className="hairline-all inline-flex items-center gap-2 rounded-md bg-[#0F172A] py-1 pl-2.5 pr-1 font-mono text-[12px] text-[#E2E8F0]">
                {s.host}
                <span className="text-[#64748B]">every {s.interval_minutes >= 60 ? `${s.interval_minutes / 60}h` : `${s.interval_minutes}m`}</span>
                <button type="button" onClick={() => removeSite(s.id, s.host)} aria-label={`Stop watching ${s.host}`} className="cursor-pointer rounded px-1.5 text-[#94A3B8] hover:bg-white/10 hover:text-white">×</button>
              </span>
            ))}
          </div>
          {canAdd ? (
            <div className="min-w-[260px] flex-1 sm:max-w-md">
              <AddForm value={addUrl} onChange={setAddUrl} onSubmit={() => addSite(addUrl)} busy={adding} label="Add site" small />
            </div>
          ) : (
            feed.plan !== "agency" && (
              <Link href="/pricing" className="text-[12.5px] font-semibold text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold">
                Upgrade to watch more sites, more often
              </Link>
            )
          )}
          {notice && <p role="status" className="w-full text-[12.5px] text-[#FCD34D]">{notice}</p>}
        </div>
      }
    />
  );
}

function AddForm({ value, onChange, onSubmit, busy, label, small }: { value: string; onChange: (v: string) => void; onSubmit: () => void; busy: boolean; label: string; small?: boolean }) {
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (value.trim() && !busy) onSubmit();
      }}
    >
      <label htmlFor="add-site" className="sr-only">Website or API address</label>
      <input
        id="add-site"
        type="text"
        inputMode="url"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="yourstore.com"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`hairline-all min-w-0 flex-1 rounded-md bg-[#0F172A] font-mono text-white placeholder:text-[#64748B] focus:border-gold focus:outline-none ${small ? "px-3 py-1.5 text-[12.5px]" : "px-4 py-3 text-[14px]"}`}
      />
      <button type="submit" disabled={busy} className={`cursor-pointer rounded-md border border-gold bg-gold font-bold text-ink transition-all hover:bg-[#f0d070] disabled:opacity-50 ${small ? "px-3 py-1.5 text-[12px]" : "px-5 py-3 text-[14px]"}`}>
        {busy ? "Reading…" : label}
      </button>
    </form>
  );
}
