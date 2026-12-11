"use client";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

// ---- types ---------------------------------------------------------------------------------

type Verdict = "PROVED" | "DISPROVED" | "INCONCLUSIVE";
type Filter = "ALL" | "DISPROVED" | "INCONCLUSIVE";
type Expectation = "valid_json" | "contains_text" | "no_redirect";

interface Receipt {
  id: string;
  source_type: "flagship_cron" | "public_try_it";
  workflow_name: string;
  target_url: string;
  claimed_state: string;
  observed_state: string;
  reported_status: string;
  verdict: Verdict;
  cause_summary: string;
  latency_ms: number | null;
  estimated_cost_usd: number | string;
  receipt_hash: string;
  signature: string;
  raw_receipt_json: Record<string, unknown>;
  created_at: string;
}

interface Stats {
  verified_24h: number;
  disproved_24h: number;
  inconclusive_24h: number;
  median_latency_ms: number | null;
  cost_24h_usd: number | string;
  last_at: string | null;
}

// ---- constants -----------------------------------------------------------------------------

const COST_PER_CHECK = "$0.000017";
const VERDICT_STYLE: Record<Verdict, string> = {
  PROVED: "bg-[#10B981] text-white",
  DISPROVED: "bg-[#EF4444] text-white",
  INCONCLUSIVE: "bg-[#F59E0B] text-white",
};
const EXPECTATIONS: { id: Expectation; label: string }[] = [
  { id: "valid_json", label: "200 OK & valid JSON" },
  { id: "contains_text", label: "Contains text" },
  { id: "no_redirect", label: "No redirect" },
];
const PRESETS: { label: string; url: string; type: Expectation; text?: string }[] = [
  { label: "AI Status", url: "https://status.openai.com/api/v2/status.json", type: "valid_json" },
  { label: "E-Commerce", url: "https://www.apple.com/shop/buy-iphone", type: "contains_text", text: "iPhone" },
  { label: "SaaS Pricing", url: "https://vercel.com/pricing", type: "contains_text", text: "Pro" },
];

// ---- helpers -------------------------------------------------------------------------------

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** One timestamp format everywhere on the board: "Dec 11, 17:19:55 UTC". */
const stamp = (iso: string) => {
  const d = new Date(iso);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.toISOString().slice(11, 19)} UTC`;
};
const isTryIt = (r: Receipt) => r.source_type === "public_try_it";
/** What the stream shows in its claim column: a status page claim, or the visitor's expectation. */
const claimCell = (r: Receipt) => (isTryIt(r) ? r.claimed_state : r.reported_status);
const n = (v: number | null | undefined) => (v == null ? "0" : v.toLocaleString("en-US"));

function shortTarget(r: Receipt): string {
  try {
    const u = new URL(r.target_url);
    const status = r.raw_receipt_json?.payload as { status_url?: string } | undefined;
    const path = u.pathname === "/" ? "" : u.pathname;
    return status?.status_url ? `${new URL(status.status_url).hostname} → ${path || "/"}` : `${u.hostname}${path}`;
  } catch {
    return r.target_url;
  }
}

function ago(iso: string | null, now: number): string {
  if (!iso) return "no checks yet";
  if (!now) return "checking…";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return `last check ${s}s ago`;
  if (s < 3600) return `last check ${Math.round(s / 60)}m ago`;
  return `last check ${Math.round(s / 3600)}h ago`;
}

function money(v: number | string | undefined): string {
  const x = Number(v ?? 0);
  if (x === 0) return "$0.00";
  return x < 0.01 ? `$${x.toFixed(6)}` : `$${x.toFixed(2)}`;
}

// ---- page ----------------------------------------------------------------------------------

export function Board() {
  const [rows, setRows] = useState<Receipt[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [loadError, setLoadError] = useState("");
  const [filter, setFilter] = useState<Filter>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [modal, setModal] = useState(false);
  const pinned = useRef<Receipt | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/board", { cache: "no-store" });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "The receipt feed is not reachable right now.");
      let list = data.rows as Receipt[];
      if (pinned.current && !list.some((r) => r.id === pinned.current!.id)) list = [pinned.current, ...list];
      setRows(list);
      setStats(data.stats as Stats);
      setLoadError("");
      setSelectedId((id) => id ?? list[0]?.id ?? null);
    } catch (e) {
      setLoadError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    load();
    setNow(Date.now());
    const poll = setInterval(load, 30_000);
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(tick);
    };
  }, [load]);

  const shown = useMemo(() => (filter === "ALL" ? rows : rows.filter((r) => r.verdict === filter)), [rows, filter]);
  const selected = rows.find((r) => r.id === selectedId) ?? null;

  const onMinted = (r: Receipt) => {
    pinned.current = r;
    setRows((list) => [r, ...list.filter((x) => x.id !== r.id)]);
    setFilter("ALL");
    setSelectedId(r.id);
    load();
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-[#0F172A]">
      <Header lastAt={stats?.last_at ?? null} now={now} live={!loadError} onRequest={() => setModal(true)} />

      <main className="mx-auto w-full max-w-[1440px] px-5 pb-12 sm:px-8 lg:px-10">
        <section className="pb-8 pt-10 sm:pt-12">
          <h1 className="text-[34px] font-extrabold leading-[1.1] tracking-[-0.02em] sm:text-[44px]">Deterministic outcome verification.</h1>
          <p className="mt-3 text-[17px] text-[#475569] sm:text-[19px]">Prove whether automated systems actually changed the real world.</p>
        </section>

        <Kpis stats={stats} filter={filter} setFilter={setFilter} />

        <div className="mt-5 grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="min-w-0 space-y-5">
            <TryIt onMinted={onMinted} />
            <Stream rows={shown} stats={stats} filter={filter} setFilter={setFilter} selectedId={selectedId} onSelect={setSelectedId} error={loadError} loaded={stats !== null} />
          </div>
          <ReceiptPanel receipt={selected} />
        </div>

        <footer className="mt-10 flex flex-wrap gap-x-5 gap-y-2 text-[13px] text-[#64748B]">
          <span>Every number on this page comes from stored, signed receipts.</span>
          <Link href="/feeds" className="underline underline-offset-4 hover:text-[#0F172A]">Watch your own site</Link>
          <Link href="/pricing" className="underline underline-offset-4 hover:text-[#0F172A]">Pricing</Link>
          <Link href="/login" className="underline underline-offset-4 hover:text-[#0F172A]">Sign in</Link>
          <Link href="/docs" className="underline underline-offset-4 hover:text-[#0F172A]">Docs / API</Link>
        </footer>
      </main>

      {modal && <AccessModal onClose={() => setModal(false)} />}
    </div>
  );
}

// ---- header: one live indicator, one split button ------------------------------------------

function Header({ lastAt, now, live, onRequest }: { lastAt: string | null; now: number; live: boolean; onRequest: () => void }) {
  return (
    <header className="border-b border-[#E5E7EB] bg-white">
      <div className="mx-auto flex h-[76px] w-full max-w-[1440px] items-center justify-between gap-4 px-5 sm:px-8 lg:px-10">
        <div className="flex items-center gap-4">
          <Link href="/" className="text-[22px] font-extrabold tracking-[-0.01em] sm:text-[26px]" aria-label="Noticer home">NOTICER</Link>
          <div className="leading-tight">
            <div className="hidden text-[13px] text-[#475569] sm:block">noticer.io</div>
            <div className={`flex items-center gap-1.5 text-[12px] font-semibold ${live ? "text-[#059669]" : "text-[#B45309]"}`} aria-live="polite">
              <span aria-hidden className={`h-1.5 w-1.5 rounded-full ${live ? "animate-pulse bg-[#10B981]" : "bg-[#F59E0B]"}`} />
              <span className="whitespace-nowrap">{live ? "LIVE AUDIT" : "RECONNECTING"}</span>
              <span className="hidden font-normal text-[#64748B] sm:inline">· {ago(lastAt, now)}</span>
            </div>
          </div>
        </div>
        <div className="flex items-stretch overflow-hidden rounded-md bg-[#0F172A] text-[14px] font-semibold text-white shadow-sm">
          <Link href="/docs" aria-label="Docs and API" className="hidden whitespace-nowrap sm:block px-3 py-2.5 text-[#CBD5E1] hover:bg-[#1E293B] sm:px-4 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#E5C158]"><span className="sm:hidden">Docs</span><span className="hidden sm:inline">Docs / API</span></Link>
          <span aria-hidden className="my-2 hidden w-px bg-white/20 sm:block" />
          <button type="button" onClick={onRequest} className="cursor-pointer whitespace-nowrap px-3 py-2.5 hover:bg-[#1E293B] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#E5C158] sm:px-4">
            <span className="hidden sm:inline">Request </span>API Access →
          </button>
        </div>
      </div>
    </header>
  );
}

// ---- KPIs double as filters ----------------------------------------------------------------

function Kpis({ stats, filter, setFilter }: { stats: Stats | null; filter: Filter; setFilter: (f: Filter) => void }) {
  const box = "flex min-w-0 flex-col items-start px-4 py-5 text-left sm:px-6";
  const pressable = "cursor-pointer transition-colors hover:bg-[#F8FAFC] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#0F172A]";
  const active = (f: Filter) => (filter === f ? "shadow-[inset_0_-3px_0_#0F172A]" : "");
  const dash = stats === null ? "–" : null;
  return (
    <section aria-label="Last 24 hours" className="grid grid-cols-2 overflow-hidden rounded-lg border border-[#E5E7EB] bg-white lg:grid-cols-4 [&>*]:border-[#E5E7EB] [&>*:not(:last-child)]:lg:border-r [&>*:nth-child(odd)]:border-r [&>*:nth-child(-n+2)]:border-b lg:[&>*:nth-child(-n+2)]:border-b-0">
      <button type="button" aria-pressed={filter === "ALL"} onClick={() => setFilter("ALL")} className={`${box} ${pressable} ${active("ALL")}`}>
        <span className="text-[26px] font-bold tabular-nums sm:text-[32px] tracking-tight">{dash ?? n(stats!.verified_24h)}</span>
        <span className="mt-1 text-[15px] text-[#475569]">Verified 24H</span>
      </button>
      <button type="button" aria-pressed={filter === "DISPROVED"} onClick={() => setFilter(filter === "DISPROVED" ? "ALL" : "DISPROVED")} className={`${box} ${pressable} ${active("DISPROVED")}`}>
        <span className="text-[26px] font-bold tabular-nums sm:text-[32px] tracking-tight text-[#EF4444]">{dash ?? n(stats!.disproved_24h)}</span>
        <span className="mt-1 text-[15px] text-[#475569]">
          Silent Discrepancies
          {stats && stats.inconclusive_24h > 0 && (
            <span
              role="button"
              tabIndex={0}
              aria-pressed={filter === "INCONCLUSIVE"}
              onClick={(e) => { e.stopPropagation(); setFilter(filter === "INCONCLUSIVE" ? "ALL" : "INCONCLUSIVE"); }}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); setFilter(filter === "INCONCLUSIVE" ? "ALL" : "INCONCLUSIVE"); } }}
              className={`ml-2 rounded px-1.5 py-0.5 text-[12px] font-semibold text-[#B45309] hover:bg-[#FEF3C7] focus-visible:outline-2 focus-visible:outline-[#B45309] ${filter === "INCONCLUSIVE" ? "bg-[#FEF3C7]" : ""}`}
            >
              +{n(stats.inconclusive_24h)} inconclusive
            </span>
          )}
        </span>
      </button>
      <div className={box}>
        <span className="text-[26px] font-bold tabular-nums sm:text-[32px] tracking-tight">{dash ?? (stats!.median_latency_ms == null ? "–" : `${stats!.median_latency_ms}ms`)}</span>
        <span className="mt-1 text-[15px] text-[#475569]">Median Latency</span>
      </div>
      <div className={box}>
        <span className="text-[26px] font-bold tabular-nums sm:text-[32px] tracking-tight text-[#C99A1E]">{dash ?? money(stats!.cost_24h_usd)}</span>
        <span className="mt-1 text-[15px] text-[#475569]">Compute Cost ({COST_PER_CHECK} / check)</span>
      </div>
    </section>
  );
}

// ---- Try It: one smart field with an outcome chip ------------------------------------------

function TryIt({ onMinted }: { onMinted: (r: Receipt) => void }) {
  const [url, setUrl] = useState("");
  const [type, setType] = useState<Expectation>("valid_json");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const urlRef = useRef<HTMLInputElement>(null);
  const textRef = useRef<HTMLInputElement>(null);

  const cycle = () => {
    const i = EXPECTATIONS.findIndex((e) => e.id === type);
    const next = EXPECTATIONS[(i + 1) % EXPECTATIONS.length].id;
    setType(next);
    setError("");
    if (next === "contains_text") setTimeout(() => textRef.current?.focus(), 0);
  };

  const run = async (override?: { url: string; type: Expectation; text?: string }) => {
    const target = (override?.url ?? url).trim();
    const t = override?.type ?? type;
    const expected = (override?.text ?? text).trim();
    if (!target) {
      setError("Paste a public URL to check.");
      urlRef.current?.focus();
      return;
    }
    if (t === "contains_text" && !expected) {
      setError("Type the text the page should contain.");
      textRef.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ targetUrl: target, expectationType: t, expectedValue: t === "contains_text" ? expected : undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.receipt) throw new Error(data.error ?? "The check could not be completed.");
      onMinted(data.receipt as Receipt);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const preset = (p: (typeof PRESETS)[number]) => {
    setUrl(p.url);
    setType(p.type);
    setText(p.text ?? "");
    run({ url: p.url, type: p.type, text: p.text });
  };

  const label = EXPECTATIONS.find((e) => e.id === type)!.label;

  return (
    <section aria-labelledby="tryit-h" className="overflow-hidden rounded-lg border border-[#E5E7EB] bg-white">
      <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-start sm:gap-6 sm:p-6">
        <h2 id="tryit-h" className="pt-3 text-[14px] font-bold tracking-[0.06em]">TRY IT</h2>
        <form
          className="min-w-0 flex-1"
          onSubmit={(e) => {
            e.preventDefault();
            run();
          }}
        >
          <label htmlFor="tryit-url" className="mb-1.5 block text-[14px] text-[#334155]">Target URL and expected outcome</label>
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 rounded-md border border-[#CBD5E1] bg-white pl-3.5 pr-1.5 focus-within:border-[#0F172A] focus-within:ring-1 focus-within:ring-[#0F172A]">
              <input
                id="tryit-url"
                ref={urlRef}
                type="text"
                inputMode="url"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="https://status.example.com/api/v2/status.json"
                value={url}
                onChange={(e) => { setUrl(e.target.value); setError(""); }}
                className="min-w-[12rem] flex-1 bg-transparent py-3 font-mono text-[14px] outline-none placeholder:text-[#94A3B8]"
              />
              {type === "contains_text" && (
                <input
                  ref={textRef}
                  aria-label="Text the page should contain"
                  placeholder="text…"
                  value={text}
                  onChange={(e) => { setText(e.target.value); setError(""); }}
                  className="w-24 border-l border-[#E2E8F0] bg-transparent py-2 pl-2 text-[13px] outline-none sm:w-32"
                />
              )}
              <button
                type="button"
                onClick={cycle}
                title="Change the expected outcome"
                aria-label={`Expected outcome: ${label}. Press to change.`}
                className="mb-1.5 shrink-0 cursor-pointer whitespace-nowrap rounded border sm:mb-0 border-[#E2E8F0] bg-[#F8FAFC] px-2.5 py-1.5 text-[13px] font-medium text-[#0F172A] hover:border-[#94A3B8] focus-visible:outline-2 focus-visible:outline-[#0F172A]"
              >
                Expect: {label} ▾
              </button>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="cursor-pointer rounded-md bg-[#0F172A] px-5 py-3 text-[15px] font-semibold text-white hover:bg-[#1E293B] disabled:cursor-wait disabled:opacity-70 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0F172A]"
            >
              {busy ? "Verifying…" : "Verify Now →"}
            </button>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                disabled={busy}
                onClick={() => preset(p)}
                className="cursor-pointer rounded border border-[#E2E8F0] bg-white px-2.5 py-1 text-[13px] text-[#334155] hover:border-[#94A3B8] hover:text-[#0F172A] disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-[#0F172A]"
              >
                {p.label}
              </button>
            ))}
            <span className="text-[12px] text-[#94A3B8]">One click runs a real check.</span>
          </div>
          {error && <p role="alert" className="mt-3 text-[13px] text-[#B91C1C]">{error}</p>}
        </form>
      </div>
    </section>
  );
}

// ---- live stream ---------------------------------------------------------------------------

function Stream({
  rows, stats, filter, setFilter, selectedId, onSelect, error, loaded,
}: {
  rows: Receipt[]; stats: Stats | null; filter: Filter; setFilter: (f: Filter) => void;
  selectedId: string | null; onSelect: (id: string) => void; error: string; loaded: boolean;
}) {
  const tabs: { id: Filter; label: string; count?: number }[] = [
    { id: "ALL", label: "All", count: stats?.verified_24h },
    { id: "DISPROVED", label: "Disproved", count: stats?.disproved_24h },
    { id: "INCONCLUSIVE", label: "Inconclusive", count: stats?.inconclusive_24h },
  ];
  const listRef = useRef<HTMLDivElement>(null);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const i = rows.findIndex((r) => r.id === selectedId);
    const next = rows[Math.min(rows.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      onSelect(next.id);
      listRef.current?.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
    }
  };
  return (
    <section aria-labelledby="stream-h" className="overflow-hidden rounded-lg border border-[#E5E7EB] bg-white">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-[#E5E7EB] px-6 pt-4">
        <h2 id="stream-h" className="flex items-center gap-2 pb-3 text-[14px] font-bold tracking-[0.06em]">
          <span aria-hidden className="h-2 w-2 rounded-full bg-[#10B981]" /> LIVE PUBLIC AUDIT
        </h2>
        <div role="tablist" aria-label="Filter verdicts" className="flex gap-5 text-[14px]">
          {tabs.map((t) => (
            <button
              key={t.id}
              role="tab"
              type="button"
              aria-selected={filter === t.id}
              onClick={() => setFilter(t.id)}
              className={`-mb-px cursor-pointer border-b-2 pb-3 focus-visible:outline-2 focus-visible:outline-[#0F172A] ${filter === t.id ? "border-[#0F172A] font-semibold text-[#0F172A]" : "border-transparent text-[#64748B] hover:text-[#0F172A]"}`}
            >
              {t.label}{t.count != null ? ` (${n(t.count)})` : ""}
            </button>
          ))}
        </div>
      </div>
      {error && !rows.length ? (
        <p className="px-6 py-12 text-center text-[14px] text-[#64748B]">{error}</p>
      ) : !loaded ? (
        <p className="px-6 py-12 text-center text-[14px] text-[#94A3B8]">Loading receipts…</p>
      ) : !rows.length ? (
        <p className="px-6 py-12 text-center text-[14px] text-[#64748B]">
          {filter === "ALL" ? "No receipts yet. The public audit runs every 15 minutes, or run a check above." : `No ${filter.toLowerCase()} receipts right now.`}
        </p>
      ) : (
        <div ref={listRef} role="listbox" aria-label="Receipts" onKeyDown={onKey} className="max-h-[560px] overflow-y-auto">
          {rows.map((r) => {
            const sel = r.id === selectedId;
            return (
              <div
                key={r.id}
                data-id={r.id}
                role="option"
                aria-selected={sel}
                tabIndex={sel || (!selectedId && r === rows[0]) ? 0 : -1}
                onClick={() => onSelect(r.id)}
                onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onSelect(r.id); } }}
                className={`grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 border-b border-[#F1F5F9] py-4 pl-6 pr-6 text-[15px] last:border-b-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#0F172A] md:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1fr)_7.5rem_4.5rem_10.5rem] ${sel ? "bg-[#F8FAFC] shadow-[inset_3px_0_0_#E5C158]" : "hover:bg-[#FAFAFA]"}`}
              >
                <span className="truncate font-semibold">{r.workflow_name}</span>
                <span className="truncate text-[#334155] max-md:col-span-2 max-md:row-start-2 max-md:text-[13px]" title={r.target_url}>{shortTarget(r)}</span>
                <span className={`hidden truncate md:block ${isTryIt(r) ? "text-[#64748B]" : "text-[#334155]"}`} title={isTryIt(r) ? `User expectation: ${r.claimed_state}` : r.claimed_state}>{claimCell(r)}</span>
                <span className="justify-self-start max-md:col-start-2 max-md:row-start-1">
                  <span className={`inline-block rounded px-2 py-0.5 text-[12px] font-bold tracking-[0.03em] ${VERDICT_STYLE[r.verdict]}`}>{r.verdict}</span>
                </span>
                <span className="hidden text-right tabular-nums text-[#334155] md:block">{r.latency_ms != null ? `${r.latency_ms}ms` : "–"}</span>
                <span className="hidden whitespace-nowrap text-right text-[14px] tabular-nums text-[#334155] md:block">{stamp(r.created_at)}</span>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ---- signed evidence receipt ---------------------------------------------------------------

function ReceiptPanel({ receipt }: { receipt: Receipt | null }) {
  const [view, setView] = useState<"summary" | "json">("summary");
  const [copied, setCopied] = useState(false);
  const [check, setCheck] = useState<"idle" | "checking" | "valid" | "invalid" | "error">("idle");
  useEffect(() => {
    setCheck("idle");
    setCopied(false);
  }, [receipt?.id]);

  const proof = receipt
    ? JSON.stringify({ ...receipt.raw_receipt_json, receipt_hash: receipt.receipt_hash, signature: receipt.signature, signature_alg: "HMAC-SHA256", verify_url: `/api/board/verify?hash=${receipt.receipt_hash}&signature=${receipt.signature}` }, null, 2)
    : "";

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(proof);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const verifySig = async () => {
    if (!receipt) return;
    setCheck("checking");
    try {
      const res = await fetch(`/api/board/verify?hash=${receipt.receipt_hash}&signature=${receipt.signature}`, { cache: "no-store" });
      const data = await res.json();
      setCheck(!res.ok ? "error" : data.valid ? "valid" : "invalid");
    } catch {
      setCheck("error");
    }
  };

  const sealText = { idle: "VERIFIED SIGNATURE", checking: "CHECKING…", valid: "SIGNATURE VALID ✓", invalid: "SIGNATURE MISMATCH", error: "CHECK UNAVAILABLE" }[check];
  const footer = !receipt
    ? "FAIL-CLOSED: NO EVIDENCE, NO VERDICT"
    : receipt.verdict === "DISPROVED" ? "FAIL-CLOSED: DOWNSTREAM SYNC HELD"
    : receipt.verdict === "INCONCLUSIVE" ? "FAIL-CLOSED: HELD, NOTHING CERTIFIED"
    : "VERIFIED: CLEARED TO PROCEED";

  return (
    <aside aria-label="Signed evidence receipt" className="flex min-w-0 flex-col self-start overflow-hidden rounded-lg border border-[#1E293B] bg-[#0A101D] text-white lg:sticky lg:top-5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-[#1E293B] px-6 py-4">
        <h2 className="flex items-center gap-2 whitespace-nowrap text-[14px] font-bold tracking-[0.04em]">
          <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>
          SIGNED EVIDENCE RECEIPT
        </h2>
        {receipt && (
          <button
            type="button"
            onClick={verifySig}
            title="Check this receipt's signature against Noticer's signing key"
            className={`flex shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded px-1.5 py-1 text-[12px] font-bold tracking-[0.06em] hover:bg-white/5 focus-visible:outline-2 focus-visible:outline-[#E5C158] ${check === "invalid" || check === "error" ? "text-[#FCA5A5]" : "text-[#E5C158]"}`}
          >
            <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="9" r="6" /><path d="M8.5 14 7 22l5-3 5 3-1.5-8" /></svg>
            {sealText}
          </button>
        )}
      </div>

      {!receipt ? (
        <p className="px-6 py-16 text-center text-[14px] text-[#94A3B8]">Select a row, or run a check, to see its signed receipt.</p>
      ) : (
        <>
          <div className="space-y-5 px-6 py-6">
            <span className={`inline-block rounded px-3 py-1.5 text-[15px] font-bold tracking-[0.02em] ${VERDICT_STYLE[receipt.verdict]}`}>VERDICT: {receipt.verdict}</span>
            <p className="text-[15px]">
              <span className="font-semibold">{receipt.workflow_name}</span>
              {isTryIt(receipt) && <span className="ml-2 rounded border border-[#334155] px-1.5 py-0.5 align-middle text-[11px] font-semibold tracking-[0.04em] text-[#94A3B8]">USER EXPECTATION</span>}
              <span className="text-[#94A3B8]"> · {shortTarget(receipt)}</span>
            </p>

            <div className="space-y-2.5">
              <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] sm:grid-cols-[6.5rem_minmax(0,1fr)] gap-3 rounded-md border border-[#1E293B] bg-[#0D1526] px-4 py-3 text-[14px]">
                <span className="font-mono text-[12px] tracking-[0.06em] text-[#94A3B8]">{isTryIt(receipt) ? "EXPECTED:" : "CLAIMED:"}</span>
                <span className={receipt.verdict === "DISPROVED" ? "text-[#F87171] line-through decoration-[#EF4444]" : "text-[#E2E8F0]"}>{receipt.claimed_state}</span>
              </div>
              <div className="divide-y divide-[#1E293B] rounded-md border border-[#1E293B] bg-[#0D1526] text-[14px]">
                <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] sm:grid-cols-[6.5rem_minmax(0,1fr)] gap-3 px-4 py-3">
                  <span className="font-mono text-[12px] tracking-[0.06em] text-[#94A3B8]">OBSERVED:</span>
                  <span className="text-white">{receipt.observed_state}</span>
                </div>
                <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] sm:grid-cols-[6.5rem_minmax(0,1fr)] gap-3 px-4 py-3">
                  <span className="font-mono text-[12px] tracking-[0.06em] text-[#94A3B8]">CAUSE:</span>
                  <span className="text-[#E2E8F0]">{receipt.cause_summary}</span>
                </div>
              </div>
            </div>

            {view === "summary" ? (
              <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] sm:grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-t border-[#1E293B] pt-5 font-mono text-[13px]">
                <dt className="text-[#94A3B8]">HASH:</dt>
                <dd className="truncate text-[#E2E8F0]" title={receipt.receipt_hash}>sha256:{receipt.receipt_hash.slice(0, 32)}…</dd>
                <dt className="text-[#94A3B8]">SIGNATURE:</dt>
                <dd className="truncate text-[#E2E8F0]" title={receipt.signature}>hmac:{receipt.signature.slice(0, 32)}…</dd>
                <dt className="text-[#94A3B8]">TIMESTAMP:</dt>
                <dd className="text-[#E2E8F0]">{stamp(receipt.created_at)}</dd>
                <dt className="text-[#94A3B8]">COST:</dt>
                <dd className="text-[#E2E8F0]">${Number(receipt.estimated_cost_usd).toFixed(6)}</dd>
              </dl>
            ) : (
              <pre className="max-h-[320px] overflow-auto rounded-md border border-[#1E293B] bg-[#070B14] p-4 font-mono text-[12px] leading-relaxed text-[#CBD5E1]">{proof}</pre>
            )}

            <div role="tablist" aria-label="Receipt view" className="flex w-fit items-stretch overflow-hidden rounded-md border border-[#334155] text-[14px]">
              {(["summary", "json"] as const).map((v) => (
                <div key={v} className={`flex items-center ${view === v ? "bg-white/10" : ""} ${v === "json" ? "border-l border-[#334155]" : ""}`}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={view === v}
                    onClick={() => setView(v)}
                    className={`cursor-pointer px-4 py-2 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#E5C158] ${view === v ? "font-semibold text-white" : "text-[#94A3B8] hover:text-white"}`}
                  >
                    {v === "summary" ? "Summary" : "Raw JSON"}
                  </button>
                  {view === v && (
                    <button
                      type="button"
                      onClick={copy}
                      aria-label="Copy cryptographic proof"
                      title="Copy cryptographic proof"
                      className="mr-1 cursor-pointer rounded p-1.5 text-[#CBD5E1] hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-[#E5C158]"
                    >
                      {copied ? (
                        <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4 text-[#10B981]" fill="none" stroke="currentColor" strokeWidth="2.5"><path d="M5 13l4 4L19 7" /></svg>
                      ) : (
                        <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2"><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h10" /></svg>
                      )}
                    </button>
                  )}
                </div>
              ))}
            </div>
            <span className="sr-only" aria-live="polite">{copied ? "Proof copied" : ""}</span>
          </div>
        </>
      )}

      <div className="mt-auto border-t border-[#1E293B] px-6 py-4 font-mono text-[13px] font-bold tracking-[0.06em] text-[#E2E8F0]">{footer}</div>
    </aside>
  );
}

// ---- API access modal ----------------------------------------------------------------------

function AccessModal({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [useCase, setUseCase] = useState("");
  const [state, setState] = useState<"idle" | "busy" | "done">("idle");
  const [error, setError] = useState("");
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => { if (e.target === ref.current) ref.current?.close(); }}
      aria-labelledby="access-h"
      className="m-auto w-[calc(100%-2.5rem)] max-w-md rounded-lg border border-[#E5E7EB] bg-white p-0 text-[#0F172A] shadow-xl backdrop:bg-[#0F172A]/40"
    >
      <div className="p-6">
        <h2 id="access-h" className="text-[20px] font-bold">Request API access</h2>
        {state === "done" ? (
          <>
            <p className="mt-3 text-[15px] text-[#475569]">You are on the list. We will email you when your key is ready.</p>
            <button type="button" onClick={() => ref.current?.close()} className="mt-6 cursor-pointer rounded-md bg-[#0F172A] px-4 py-2.5 text-[14px] font-semibold text-white">Close</button>
          </>
        ) : (
          <form
            className="mt-4 space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              setState("busy");
              setError("");
              try {
                const res = await fetch("/api/waitlist", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, useCase }) });
                const data = await res.json().catch(() => ({}));
                if (!res.ok) throw new Error(data.error ?? "Please try again.");
                setState("done");
              } catch (err) {
                setError((err as Error).message);
                setState("idle");
              }
            }}
          >
            <label className="block text-[14px]">
              Work email
              <input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="mt-1 w-full rounded-md border border-[#CBD5E1] px-3 py-2.5 text-[15px] outline-none focus:border-[#0F172A] focus:ring-1 focus:ring-[#0F172A]" />
            </label>
            <label className="block text-[14px]">
              What would you verify? <span className="text-[#94A3B8]">(optional)</span>
              <textarea rows={3} value={useCase} onChange={(e) => setUseCase(e.target.value)} className="mt-1 w-full rounded-md border border-[#CBD5E1] px-3 py-2.5 text-[15px] outline-none focus:border-[#0F172A] focus:ring-1 focus:ring-[#0F172A]" />
            </label>
            {error && <p role="alert" className="text-[13px] text-[#B91C1C]">{error}</p>}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => ref.current?.close()} className="cursor-pointer rounded-md px-4 py-2.5 text-[14px] text-[#475569] hover:bg-[#F1F5F9]">Cancel</button>
              <button type="submit" disabled={state === "busy"} className="cursor-pointer rounded-md bg-[#0F172A] px-4 py-2.5 text-[14px] font-semibold text-white hover:bg-[#1E293B] disabled:opacity-70">
                {state === "busy" ? "Saving…" : "Request access"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
