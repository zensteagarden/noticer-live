"use client";
// The Noticer telemetry dashboard: live verdict feed on the left, the signed evidence
// receipt on the right. Purely presentational; pages feed it real verdicts.
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { WatchEventRow } from "./client";

export type Filter = "ALL" | "DISPROVED" | "PROVED" | "INCONCLUSIVE";

export interface PendingRow {
  id: string;
  workflow: string;
  target: string;
}

export interface DashboardProps {
  /** Shown beside the wordmark, e.g. the site being watched. */
  subject: string;
  live: boolean;
  events: WatchEventRow[];
  pending?: PendingRow[];
  kpis: { verified: number; failures: number; latencyMs: number | null };
  usage: { label: string; value: string; note: string };
  /** Buttons at the right of the header, after the filter. */
  actions?: ReactNode;
  /** Optional strip under the KPI ribbon. */
  banner?: ReactNode;
  emptyText?: string;
}

const clock = (iso: string) => new Date(iso).toISOString().substring(11, 19);
const num = (n: number) => n.toLocaleString("en-US");

export function Logo() {
  return (
    <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label="Noticer home">
      <svg className="h-6 w-6 text-white" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="20" height="20" rx="3" stroke="currentColor" strokeWidth="2" />
        <path d="M7.5 12.2L10.6 15.3L16.8 8.7" stroke="#E5C158" strokeWidth="2.2" strokeLinecap="square" />
      </svg>
      <span className="text-[16px] font-extrabold tracking-[0.14em] text-white">NOTICER</span>
    </Link>
  );
}

export function HeaderButton({ children, onClick, disabled, tone = "plain" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; tone?: "plain" | "danger" | "gold" }) {
  const tones = {
    plain: "text-[#CBD5E1] bg-[#0F172A] hover:bg-[#1E293B] hover:text-white hairline-all font-semibold",
    danger: "text-white bg-crimson/20 hover:bg-crimson/30 border border-crimson/70 shadow-[0_0_16px_rgba(239,68,68,0.18)] font-bold tracking-[0.02em]",
    gold: "text-ink bg-gold hover:bg-[#f0d070] border border-gold font-bold",
  };
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-[12px] transition-all active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 ${tones[tone]}`}
    >
      {children}
    </button>
  );
}

function VerdictBadge({ verdict }: { verdict: WatchEventRow["verdict"] }) {
  const style = {
    PROVED: ["bg-emerald/15 text-[#34D399] border-emerald/35", "bg-emerald"],
    DISPROVED: ["bg-crimson/15 text-crimson border-crimson/55", "bg-crimson"],
    INCONCLUSIVE: ["bg-amber/15 text-amber border-amber/45", "bg-amber"],
  }[verdict];
  return (
    <span className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-bold tracking-[0.05em] ${style[0]}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${style[1]}`} />
      <span>{verdict}</span>
    </span>
  );
}

function buildPayload(e: WatchEventRow, subject: string) {
  return {
    receipt_id: e.receipt_id,
    subject,
    workflow: e.workflow,
    target: e.target,
    system_claim: e.claim,
    claimed_value: e.claimed_val,
    observed_value: e.observed_val,
    observation_method: e.method_tag,
    verdict: e.verdict,
    action: e.action_code,
    finding: e.finding,
    latency_ms: e.latency_ms,
    sha256: e.receipt_id ? `sha256:${e.receipt_id}` : null,
    signature_scheme: e.receipt_id ? e.receipt_auth ?? null : null,
    signed_receipt_url: e.receipt_id && typeof window !== "undefined" ? `${window.location.origin}/receipts/${e.receipt_id}` : null,
    timestamp_utc: e.created_at,
  };
}

function highlightJson(obj: unknown): string {
  const raw = JSON.stringify(obj, null, 2).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return raw.replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g, (match) => {
    let cls = "json-number";
    if (/^"/.test(match)) {
      if (/:$/.test(match)) cls = "json-key";
      else if (match === '"PROVED"') cls = "json-proved";
      else if (match === '"DISPROVED"') cls = "json-disproved";
      else if (match === '"INCONCLUSIVE"') cls = "json-inconclusive";
      else cls = "json-string";
    } else if (/true|false|null/.test(match)) cls = "json-bool";
    return `<span class="${cls}">${match}</span>`;
  });
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
    } catch {
      /* clipboard not available */
    }
    document.body.removeChild(ta);
  }
}

function CopyButton({ label, text, className }: { label: string; text: () => string; className: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        await copyText(text());
        setDone(true);
        setTimeout(() => setDone(false), 1500);
      }}
    >
      {done ? "Copied" : label}
    </button>
  );
}

const ICON = {
  lock: "M10 1a4.5 4.5 0 00-4.5 4.5V9H5a2 2 0 00-2 2v6a2 2 0 002 2h10a2 2 0 002-2v-6a2 2 0 00-2-2h-.5V5.5A4.5 4.5 0 0010 1zm3 8V5.5a3 3 0 10-6 0V9h6z",
  cross: "M10 18a8 8 0 100-16 8 8 0 000 16zM8.28 7.22a.75.75 0 00-1.06 1.06L8.94 10l-1.72 1.72a.75.75 0 101.06 1.06L10 11.06l1.72 1.72a.75.75 0 101.06-1.06L11.06 10l1.72-1.72a.75.75 0 00-1.06-1.06L10 8.94 8.28 7.22z",
  check: "M10 18a8 8 0 100-16 8 8 0 000 16zm3.857-9.809a.75.75 0 00-1.214-.882l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z",
  warn: "M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z",
  tick: "M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z",
  clock: "M10 18a8 8 0 100-16 8 8 0 000 16zm.75-13a.75.75 0 00-1.5 0v5c0 .414.336.75.75.75h4a.75.75 0 000-1.5h-3.25V5z",
  seal: "M16.403 12.652a3 3 0 000-5.304 3 3 0 00-3.75-3.751 3 3 0 00-5.305 0 3 3 0 00-3.751 3.75 3 3 0 000 5.305 3 3 0 003.75 3.751 3 3 0 005.305 0 3 3 0 003.751-3.75zm-2.546-4.46a.75.75 0 00-1.214-.883l-3.483 4.79-1.88-1.88a.75.75 0 10-1.06 1.061l2.5 2.5a.75.75 0 001.137-.089l4-5.5z",
};
const Icon = ({ d, className }: { d: string; className: string }) => (
  <svg className={className} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
    <path fillRule="evenodd" clipRule="evenodd" d={d} />
  </svg>
);

function Receipt({ event, subject }: { event: WatchEventRow | null; subject: string }) {
  const [tab, setTab] = useState<"SUMMARY" | "JSON">("SUMMARY");
  const tabOn = "px-2.5 py-1 rounded text-[11px] font-bold tracking-[0.06em] uppercase bg-ink text-white transition-colors cursor-pointer";
  const tabOff = "px-2.5 py-1 rounded text-[11px] font-bold tracking-[0.06em] uppercase text-[#475569] hover:text-ink transition-colors cursor-pointer";

  if (!event) {
    return (
      <article className="flex w-full max-w-[560px] flex-col items-center gap-2 rounded-lg border border-[#D6D3CD] bg-ivory px-6 py-14 text-center text-ink shadow-[0_28px_70px_rgba(0,0,0,0.65)]">
        <Icon d={ICON.lock} className="h-5 w-5 text-[#94A3B8]" />
        <p className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-[#475569]">Signed evidence receipt</p>
        <p className="max-w-xs text-[13px] text-[#64748B]">The first verdict will appear here with its signed receipt.</p>
      </article>
    );
  }

  const v = event.verdict;
  const signed = Boolean(event.receipt_id && event.receipt_auth && !/unsigned/i.test(event.receipt_auth));
  const banner = {
    DISPROVED: { box: "border-[#FECACA] bg-[#FEF2F2] border-l-crimsonink", text: "text-crimsonink", icon: ICON.cross, label: "DISPROVED · SILENT FAILURE CAUGHT" },
    PROVED: { box: "border-[#A7F3D0] bg-[#ECFDF5] border-l-emeraldink", text: "text-emeraldink", icon: ICON.check, label: "PROVED · OUTCOME VERIFIED" },
    INCONCLUSIVE: { box: "border-[#FDE68A] bg-[#FFFBEB] border-l-amberink", text: "text-amberink", icon: ICON.warn, label: "INCONCLUSIVE · NO EVIDENCE, NO VERDICT" },
  }[v];
  const claimedCls = v === "DISPROVED" ? "text-[#64748B] line-through decoration-crimsonink/80" : "text-ink";
  const observedCls = v === "DISPROVED" ? "text-crimsonink" : v === "PROVED" ? "text-emeraldink" : "text-amberink";
  const action = {
    DISPROVED: { cls: "bg-crimsonink text-white shadow-sm", icon: ICON.lock, text: "FLAGGED: reality does not match what the system reported." },
    PROVED: { cls: "bg-[#ECFDF5] text-emeraldink border border-[#A7F3D0]", icon: ICON.tick, text: "CLEARED: verified against the live system." },
    INCONCLUSIVE: { cls: "bg-[#FFFBEB] text-amberink border border-[#FDE68A]", icon: ICON.clock, text: "HELD FOR RETRY: missing evidence is never treated as success." },
  }[v];
  const payload = () => JSON.stringify(buildPayload(event, subject), null, 2);
  const hash = event.receipt_id ? `sha256:${event.receipt_id.slice(0, 6)}...${event.receipt_id.slice(-4)}` : "No receipt: nothing certified";

  return (
    <article className="flex w-full max-w-[560px] flex-col overflow-hidden rounded-lg border border-[#D6D3CD] bg-ivory text-ink shadow-[0_28px_70px_rgba(0,0,0,0.65)]">
      <div className="flex items-center justify-between gap-3 border-b border-[#E2DFD7] bg-[#F3F1EC] px-5 py-3.5 sm:px-6">
        <div className="flex items-center gap-2">
          <Icon d={ICON.lock} className="h-4 w-4 text-[#475569]" />
          <span className="text-[11px] font-extrabold uppercase tracking-[0.12em] text-[#475569]">Signed evidence receipt</span>
        </div>
        <div className="inline-flex items-center rounded-md border border-[#D4D0C7] bg-[#E6E3DC] p-0.5" role="tablist">
          <button type="button" role="tab" aria-selected={tab === "SUMMARY"} className={tab === "SUMMARY" ? tabOn : tabOff} onClick={() => setTab("SUMMARY")}>Summary</button>
          <button type="button" role="tab" aria-selected={tab === "JSON"} className={tab === "JSON" ? tabOn : tabOff} onClick={() => setTab("JSON")}>Raw JSON</button>
        </div>
      </div>

      <div className={`flex items-center gap-2.5 border-b border-l-4 px-5 py-3.5 sm:px-6 ${banner.box}`}>
        <Icon d={banner.icon} className={`h-4 w-4 shrink-0 ${banner.text}`} />
        <span className={`text-[12px] font-extrabold uppercase tracking-[0.08em] ${banner.text}`}>{banner.label}</span>
      </div>

      {tab === "SUMMARY" ? (
        <div className="flex flex-col gap-5 px-5 py-5 sm:px-6">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <h2 className="text-[22px] font-extrabold leading-tight tracking-[-0.02em] text-ink">{event.workflow}</h2>
              <div className="mt-1 break-all font-mono text-[13px] font-medium text-[#334155]">{event.target}</div>
            </div>
            <div className="tabular shrink-0 text-right font-mono text-[11.5px] leading-snug text-[#475569]">
              <div className="font-semibold text-ink">{event.latency_ms != null ? `${event.latency_ms}ms` : ""}</div>
              <div className="mt-0.5">{clock(event.created_at)} UTC</div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
            <div className="rounded-md border border-[#E2E8F0] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-[0.09em] text-[#64748B]">System claimed</span>
                <span className="rounded border border-[#CBD5E1] bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#334155]">{/^\d/.test(event.claim) ? `HTTP ${event.claim}` : event.claim}</span>
              </div>
              <div className={`break-words font-mono text-[21px] font-bold leading-tight tracking-[-0.02em] ${claimedCls}`}>{event.claimed_val}</div>
            </div>
            <div className="rounded-md border border-[#E2E8F0] bg-white p-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)]">
              <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="text-[10.5px] font-bold uppercase tracking-[0.09em] text-[#64748B]">Noticer observed</span>
                <span className="rounded border border-[#CBD5E1] bg-[#F1F5F9] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink">{event.method_tag}</span>
              </div>
              <div className={`break-words font-mono text-[21px] font-bold leading-tight tracking-[-0.02em] ${observedCls}`}>{event.observed_val}</div>
            </div>
          </div>

          <div className="border-y border-[#E2DFD7] py-3.5">
            <div className="mb-1 text-[10.5px] font-bold uppercase tracking-[0.1em] text-[#64748B]">Evidence finding</div>
            <p className="text-[13.5px] font-medium leading-relaxed text-ink">{event.finding}</p>
          </div>

          <div className={`flex items-center gap-2.5 rounded-md px-4 py-3 text-[12.5px] font-bold tracking-[0.01em] ${action.cls}`}>
            <Icon d={action.icon} className="h-4 w-4 shrink-0" />
            <span>{action.text}</span>
          </div>
        </div>
      ) : (
        <div className="px-5 py-5 sm:px-6">
          <div className="mb-2.5 flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-[#475569]">Receipt payload</span>
            <CopyButton label="Copy JSON" text={payload} className="cursor-pointer rounded bg-ink px-2.5 py-1 text-[11px] font-bold text-white transition-colors hover:bg-[#1E293B]" />
          </div>
          <pre
            className="max-h-[300px] overflow-x-auto rounded-md border border-[#1E293B] bg-[#0B101D] p-4 font-mono text-[11.5px] leading-relaxed text-[#F8FAFC]"
            dangerouslySetInnerHTML={{ __html: highlightJson(buildPayload(event, subject)) }}
          />
        </div>
      )}

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-dashed border-[#CBD5E1] bg-[#F3F1EC] px-5 py-3.5 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          {event.receipt_id ? (
            <a href={`/receipts/${event.receipt_id}`} target="_blank" rel="noreferrer" title={`sha256:${event.receipt_id}`} className="truncate font-mono text-[11.5px] font-semibold text-[#334155] underline decoration-[#CBD5E1] underline-offset-4 hover:text-ink">
              {hash}
            </a>
          ) : (
            <span className="truncate font-mono text-[11.5px] font-semibold text-[#64748B]">{hash}</span>
          )}
          {signed && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded border border-golddark/35 bg-golddark/10 px-2 py-0.5 text-[10px] font-extrabold tracking-[0.07em] text-golddark">
              <Icon d={ICON.seal} className="h-3 w-3 text-golddark" />
              <span>ED25519 SIGNED</span>
            </span>
          )}
        </div>
        <CopyButton label="Copy Proof" text={payload} className="shrink-0 cursor-pointer rounded-md bg-ink px-3.5 py-1.5 text-[12px] font-bold text-white transition-all hover:bg-[#1E293B] active:scale-[0.98]" />
      </footer>
    </article>
  );
}

export function Dashboard({ subject, live, events, pending = [], kpis, usage, actions, banner, emptyText }: DashboardProps) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const seen = useRef<Set<string>>(new Set());
  const [flash, setFlash] = useState(false);
  const lastFailures = useRef(kpis.failures);

  // Follow the newest verdict until the person picks a row themselves.
  const picked = useRef(false);
  useEffect(() => {
    if (!picked.current && events.length) setSelectedId(events[0].id);
  }, [events]);

  useEffect(() => {
    if (kpis.failures > lastFailures.current) {
      setFlash(true);
      const t = setTimeout(() => setFlash(false), 600);
      lastFailures.current = kpis.failures;
      return () => clearTimeout(t);
    }
    lastFailures.current = kpis.failures;
  }, [kpis.failures]);

  const visible = useMemo(() => (filter === "ALL" ? events : events.filter((e) => e.verdict === filter)), [events, filter]);
  const selected = events.find((e) => e.id === selectedId) ?? events[0] ?? null;
  const fresh = (id: string) => {
    if (seen.current.has(id)) return false;
    seen.current.add(id);
    return seen.current.size > 1;
  };

  const filterBtn = (f: Filter, label: string) => (
    <button
      key={f}
      type="button"
      role="tab"
      aria-selected={filter === f}
      onClick={() => setFilter(f)}
      className={`cursor-pointer rounded px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${filter === f ? "bg-white text-ink" : "text-[#CBD5E1] hover:text-white"}`}
    >
      {label}
    </button>
  );

  return (
    <div className="flex min-h-screen flex-col bg-stage lg:h-screen lg:overflow-hidden">
      <header className="hairline-b z-30 shrink-0 bg-header">
        <div className="flex min-h-[60px] w-full flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6 lg:py-0">
          <div className="flex min-w-0 items-center gap-3.5">
            <Logo />
            <span className="h-4 w-px shrink-0 bg-white/20" aria-hidden="true" />
            <span className="truncate text-[12px] font-semibold uppercase tracking-[0.12em] text-[#CBD5E1]">{subject}</span>
            <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold tracking-[0.08em] ${live ? "border-emerald/35 bg-emerald/15 text-[#34D399]" : "border-white/20 bg-white/10 text-[#CBD5E1]"}`}>
              <span className="relative flex h-2 w-2">
                {live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald opacity-75" />}
                <span className={`relative inline-flex h-2 w-2 rounded-full ${live ? "bg-emerald" : "bg-[#94A3B8]"}`} />
              </span>
              <span>{live ? "LIVE" : "IDLE"}</span>
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="hairline-all inline-flex items-center rounded-md bg-[#0F172A] p-0.5" role="tablist" aria-label="Filter verdicts">
              {filterBtn("ALL", "All")}
              {filterBtn("DISPROVED", "Disproved")}
              {filterBtn("PROVED", "Proved")}
              {filterBtn("INCONCLUSIVE", "Inconclusive")}
            </div>
            {actions}
          </div>
        </div>
      </header>

      <section className="hairline-b shrink-0 bg-ribbon" aria-label="24-hour verification metrics">
        <div className="grid grid-cols-2 lg:grid-cols-4">
          <div className="hairline-r border-b border-white/12 px-5 py-4 sm:px-6 lg:border-b-0">
            <div className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#94A3B8]">Verified (24h)</div>
            <div className="tabular mt-1 text-[28px] font-bold leading-tight tracking-[-0.02em] text-white sm:text-[34px]">{num(kpis.verified)}</div>
            <div className="mt-0.5 text-[12px] font-medium text-[#94A3B8]">Deterministic checks</div>
          </div>
          <div className="border-b border-white/12 px-5 py-4 sm:px-6 lg:border-b-0 lg:border-r lg:border-r-white/12">
            <div className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#94A3B8]">Silent failures caught</div>
            <div className={`tabular mt-1 inline-block origin-left text-[28px] font-bold leading-tight tracking-[-0.02em] sm:text-[34px] ${kpis.failures ? "text-[#F87171]" : "text-white"} ${flash ? "flash-failure" : ""}`}>{num(kpis.failures)}</div>
            <div className="mt-0.5 text-[12px] font-medium text-[#E2E8F0]">Where the system reported success</div>
          </div>
          <div className="hairline-r px-5 py-4 sm:px-6">
            <div className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#94A3B8]">Median latency</div>
            <div className="tabular mt-1 text-[28px] font-bold leading-tight tracking-[-0.02em] text-white sm:text-[34px]">{kpis.latencyMs != null ? `${num(kpis.latencyMs)}ms` : "n/a"}</div>
            <div className="mt-0.5 text-[12px] font-medium text-[#94A3B8]">Independent external read</div>
          </div>
          <div className="px-5 py-4 sm:px-6">
            <div className="text-[11px] font-bold uppercase tracking-[0.1em] text-[#94A3B8]">{usage.label}</div>
            <div className="tabular mt-1 text-[28px] font-bold leading-tight tracking-[-0.02em] text-gold sm:text-[34px]">{usage.value}</div>
            <div className="mt-0.5 font-mono text-[12px] font-medium text-[#D6C79C]">{usage.note}</div>
          </div>
        </div>
      </section>

      {banner}

      <main className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section className="hairline-b flex min-h-[420px] w-full flex-col bg-stage lg:border-r lg:border-r-white/12 lg:h-full lg:min-h-0 lg:w-[58%] lg:border-b-0">
          <div className="hairline-b grid shrink-0 grid-cols-12 items-center bg-[#0C1322] px-5 py-3 text-[11px] font-bold uppercase tracking-[0.09em] text-[#94A3B8]">
            <div className="col-span-5 sm:col-span-3">Workflow</div>
            <div className="col-span-4 hidden sm:block">Target</div>
            <div className="col-span-2 hidden sm:block">System claim</div>
            <div className="col-span-5 sm:col-span-2">Noticer verdict</div>
            <div className="col-span-2 text-right sm:col-span-1">Time</div>
          </div>
          <div className="flex-1 divide-y divide-white/[0.08] overflow-y-auto" role="listbox" aria-label="Live execution telemetry">
            {pending.map((p) => (
              <div key={p.id} className="grid grid-cols-12 items-center px-5 py-3.5 opacity-80">
                <div className="col-span-5 truncate pr-2 text-[13.5px] font-bold text-white sm:col-span-3">{p.workflow}</div>
                <div className="col-span-4 hidden truncate pr-2 font-mono text-[12.5px] text-[#CBD5E1] sm:block">{p.target}</div>
                <div className="col-span-2 hidden font-mono text-[12px] text-[#64748B] sm:block">reading…</div>
                <div className="col-span-7 sm:col-span-3">
                  <span className="inline-flex items-center gap-1.5 rounded border border-white/20 bg-white/5 px-2 py-0.5 text-[11px] font-bold tracking-[0.05em] text-[#CBD5E1]">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-gold" />
                    <span>VERIFYING</span>
                  </span>
                </div>
              </div>
            ))}
            {visible.map((e) => {
              const isSel = selected?.id === e.id;
              return (
                <button
                  key={e.id}
                  type="button"
                  role="option"
                  aria-selected={isSel}
                  onClick={() => {
                    picked.current = true;
                    setSelectedId(e.id);
                  }}
                  className={`grid w-full cursor-pointer grid-cols-12 items-center px-5 py-3.5 text-left transition-colors hover:bg-[#131E33] focus:outline-none focus-visible:bg-[#131E33] ${e.verdict === "DISPROVED" && !isSel ? "telemetry-row-disproved" : ""} ${isSel ? "telemetry-row-selected" : ""} ${fresh(e.id) ? "row-enter" : ""}`}
                >
                  <div className="col-span-5 truncate pr-2 text-[13.5px] font-bold text-white sm:col-span-3">{e.workflow}</div>
                  <div className="col-span-4 hidden truncate pr-2 font-mono text-[12.5px] text-[#CBD5E1] sm:block">{e.target}</div>
                  <div className="col-span-2 hidden whitespace-nowrap font-mono text-[12px] font-medium text-[#CBD5E1] sm:block">{e.claim}</div>
                  <div className="col-span-5 whitespace-nowrap sm:col-span-2"><VerdictBadge verdict={e.verdict} /></div>
                  <div className="tabular col-span-2 whitespace-nowrap text-right font-mono text-[11.5px] text-[#94A3B8] sm:col-span-1">{clock(e.created_at)}</div>
                </button>
              );
            })}
            {!visible.length && !pending.length && (
              <p className="px-6 py-14 text-center text-[13px] text-[#94A3B8]">{events.length ? "No verdicts match this filter." : emptyText ?? "No verdicts yet."}</p>
            )}
          </div>
        </section>

        <section className="flex w-full items-center justify-center bg-receiptstage p-5 sm:p-6 lg:h-full lg:w-[42%] lg:overflow-y-auto">
          <Receipt event={selected} subject={subject} />
        </section>
      </main>
    </div>
  );
}
