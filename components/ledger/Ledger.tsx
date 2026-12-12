"use client";
// The Noticer phone ledger (approved native-iOS design, 2026-12-11), in two modes:
//   "public": /live, Noticer's live public audit. Every row is a real signed receipt from the
//             flagship audit of 25 public services (scheduled every 15 minutes; the scheduler
//             can run late or skip runs, so the page always shows when the last check ran).
//   "mine":   "/" for a signed-in agency. Every row is one of their own workflow runs, checked
//             and signed by the private kernel.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, supabase } from "@/components/watch/client";
import { Slip } from "@/components/receipt/Slip";
import { clockIn, dateIn, fixLabel, headline, slipOf, type Slip as SlipT } from "@/lib/receipt/model";
import "./ledger.css";

type Verdict = "PROVED" | "INCONCLUSIVE" | "DISPROVED";
type V = "ok" | "mid" | "bad";
type Filter = "all" | V;

/** A public audit row from /api/board. */
type BoardRow = {
  workflow_name: string;
  target_url: string;
  claimed_state: string;
  observed_state: string;
  reported_status: string;
  verdict: Verdict;
  cause_summary: string;
  latency_ms: number | null;
  receipt_hash: string;
  signature: string;
  raw_receipt_json: unknown;
  created_at: string;
  relabeled?: boolean;
};
type Stats = { verified_24h?: number; services?: number; disproved_24h?: number };

/** One of the agency's own runs, from /api/agency/feed. */
type Claim = {
  id: string;
  public_id: string;
  flow_id: string;
  alerted_at: string | null;
  kind: "run" | "missed";
  claimed_count: number | null;
  record_id: string | null;
  verdict: Verdict;
  on_time: boolean | null;
  in_range: boolean | null;
  outside: string | null;
  finding: string;
  receipt_id: string | null;
  receipt_auth: string | null;
  latency_ms: number | null;
  created_at: string;
  workflow: string;
  client: string;
  share_token: string;
};
type AgencyFeed = {
  plan: "free" | "solo" | "agency" | "scale";
  brand_name: string | null;
  brand_logo_url?: string | null;
  alerts?: { email: string };
  limits: { checks: number; clients: number };
  usage?: { checks: number };
  clients: { id: string; name: string; share_token: string }[];
  flows: { id: string; expected_every_minutes: number | null; expected_min: number | null; expected_max: number | null }[];
  claims: Claim[];
  badge_id?: string | null;
};

/** What one ledger row needs, whichever mode it came from. */
type Item = {
  key: string;
  v: V;
  title: string;
  sub: string; // under the title in the All list (time is added)
  cardSub: string; // under the title in a filtered list (time is added)
  created_at: string;
  kv: [string, string][];
  note: string;
  extra?: string;
  sig: { kind: "verify"; hash: string; signature: string } | { kind: "kernel"; receiptId: string } | { kind: "none" };
  raw: unknown;
  /** Agency runs only: the receipt slip, the client label, and when a caught failure was fixed. */
  slip?: SlipT;
  client?: string;
  fixedAt?: string | null;
};

const V_OF: Record<Verdict, V> = { PROVED: "ok", INCONCLUSIVE: "mid", DISPROVED: "bad" };
const NAME: Record<V, string> = { ok: "Proved", mid: "Inconclusive", bad: "Disproved" };
const COL: Record<V, string> = { ok: "var(--green)", mid: "var(--orange)", bad: "var(--red)" };
const SUB: Record<V, string> = {
  ok: "The claim matched what Noticer saw.",
  mid: "Not enough evidence to decide.",
  bad: "The claim did not match what Noticer saw.",
};
const PLAN_NAME = { free: "Free", solo: "Solo", agency: "Agency", scale: "Scale" } as const;

function Mark({ v, size = 28 }: { v: V; size?: number }) {
  return (
    <svg viewBox="0 0 28 28" width={size} height={size} role="img" aria-label={NAME[v]}>
      <circle cx="14" cy="14" r="14" style={{ fill: COL[v] }} />
      {v === "ok" && <path d="M8.2 14.4l3.8 3.8 7.8-8.2" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />}
      {v === "mid" && <path d="M8 14h12" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />}
      {v === "bad" && <path d="M9.5 9.5l9 9M18.5 9.5l-9 9" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />}
    </svg>
  );
}

const Chev = () => (
  <svg className="chev" viewBox="0 0 8 13" aria-hidden="true"><path d="M1.5 1.5l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
);
const Back = () => (
  <svg viewBox="0 0 12 20" aria-hidden="true"><path d="M10 2L2 10l8 8" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
);

function ago(iso: string, now: number) {
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}
function dayGroup(iso: string, now: number) {
  const d = new Date(iso), t = new Date(now);
  const start = new Date(t.getFullYear(), t.getMonth(), t.getDate()).getTime();
  if (d.getTime() >= start) return "Today";
  if (d.getTime() >= start - 86400000) return "Yesterday";
  if (d.getTime() >= start - 6 * 86400000) return "Earlier this week";
  return "Earlier";
}
function clock(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}
function whenLong(iso: string, now: number) {
  const g = dayGroup(iso, now);
  const day = g === "Today" || g === "Yesterday" ? g : new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `${day}, ${clock(iso)}`;
}
function host(url: string) {
  try { return new URL(url).host; } catch { return url; }
}

function colorJson(o: unknown) {
  return JSON.stringify(o, null, 2)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/("(?:[^"\\]|\\.)*")(\s*:)?|\b(-?\d+(?:\.\d+)?)\b|\b(?:null|true|false)\b/g, (m, str, colon, num) => {
      if (str) return colon ? str + colon : `<span class="js-s">${str}</span>`;
      if (num) return `<span class="js-n">${num}</span>`;
      return `<span class="js-n">${m}</span>`;
    });
}

function fromBoard(r: BoardRow): Item {
  return {
    key: r.receipt_hash,
    v: V_OF[r.verdict],
    title: r.workflow_name,
    sub: `Says ${r.reported_status} · ${r.observed_state}`,
    cardSub: host(r.target_url),
    created_at: r.created_at,
    kv: [
      ["Reference", r.receipt_hash.slice(0, 12)],
      ["Service", r.workflow_name],
      ["Claim", r.claimed_state],
      ["Result", r.observed_state],
      ["Checked", `${host(r.target_url)}${r.latency_ms != null ? ` · ${r.latency_ms} ms` : ""}`],
    ],
    note: r.cause_summary,
    extra: r.relabeled ? "This run was signed under an older rule that counted a reachable endpoint as a pass. Noticer now shows it as inconclusive." : undefined,
    sig: { kind: "verify", hash: r.receipt_hash, signature: r.signature },
    raw: r.raw_receipt_json,
  };
}

function claimResult(c: Claim) {
  if (c.kind === "missed") return "Went quiet";
  if (c.claimed_count != null) return `${Number(c.claimed_count).toLocaleString()} claimed`;
  if (c.record_id) return "Record claimed";
  return "Run reported";
}
type FlowCfg = AgencyFeed["flows"][number];
function fromClaim(c: Claim, flow?: FlowCfg, fixedAt?: string | null): Item {
  const v = V_OF[c.verdict];
  const kv: [string, string][] = [
    ["Reference", c.receipt_id ? c.receipt_id.slice(0, 12) : c.id.slice(0, 8)],
    ["Workflow", c.workflow],
    ["Client", c.client],
    ["Claim", claimResult(c)],
  ];
  if (c.record_id) kv.push(["Record", c.record_id]);
  if (c.on_time != null) kv.push(["On time", c.on_time ? "Yes" : "No"]);
  if (c.in_range != null) kv.push(["Usual range", c.in_range ? "Inside" : "Outside"]);
  const raw = { ...c } as Record<string, unknown>;
  delete raw.share_token;
  return {
    key: c.id,
    v,
    title: c.workflow,
    sub: `${c.client} · ${claimResult(c)}`,
    cardSub: c.client,
    created_at: c.created_at,
    kv,
    note: c.finding,
    sig: c.receipt_id ? { kind: "kernel", receiptId: c.receipt_id } : { kind: "none" },
    raw,
    slip: c.public_id ? slipOf({ ...c, expected_every_minutes: flow?.expected_every_minutes, expected_min: flow?.expected_min, expected_max: flow?.expected_max, fixed_at: fixedAt ?? null }) : undefined,
    client: c.client,
    fixedAt: fixedAt ?? null,
  };
}

/** Each caught failure's fix: the first verified run on the same workflow after it. */
function itemsOf(feed: AgencyFeed): Item[] {
  const flows = new Map((feed.flows ?? []).map((f) => [f.id, f]));
  const byTime = [...feed.claims].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return feed.claims.map((c) => {
    const fix = c.verdict === "DISPROVED"
      ? byTime.find((n) => n.flow_id === c.flow_id && n.kind === "run" && n.verdict === "PROVED" && n.created_at > c.created_at)?.created_at ?? null
      : null;
    return fromClaim(c, flows.get(c.flow_id), fix);
  });
}

export function Ledger({ mode = "public" }: { mode?: "public" | "mine" }) {
  const mine = mode === "mine";
  const [items, setItems] = useState<Item[] | null>(null);
  const [stats, setStats] = useState<Stats>({});
  const [feed, setFeed] = useState<AgencyFeed | null>(null);
  const [email, setEmail] = useState("");
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(0); // set when data arrives (no clock reads during prerender)
  const [filter, setFilter] = useState<Filter>("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const [tab, setTab] = useState<"n" | "p">("n");
  const [cur, setCur] = useState<Item | null>(null);
  const [stack, setStack] = useState<0 | 1 | 2>(0); // 0 list, 1 receipt, 2 raw json
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [layout, setLayout] = useState<"center" | "side">("center");
  const [sig, setSig] = useState<"checking" | "valid" | "invalid" | "unknown">("checking");
  const [toast, setToast] = useState("");
  const [client, setClient] = useState<string | null>(null); // client chip
  const [openGreen, setOpenGreen] = useState(false);
  const [openEarlier, setOpenEarlier] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [fmt, setFmt] = useState<"img" | "pdf" | "link">("img");
  const listRef = useRef<HTMLDivElement>(null);
  const sheetOpen = useRef(false);
  useEffect(() => { sheetOpen.current = sheet; }, [sheet]);
  const rcRef = useRef<HTMLDivElement>(null);

  // Preferences and deep links from the address bar.
  useEffect(() => {
    const saved = localStorage.getItem("noticer-theme");
    setTheme(saved === "dark" || saved === "light" ? saved : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    if (localStorage.getItem("noticer-layout") === "side") setLayout("side");
    if (new URLSearchParams(window.location.search).get("tab") === "profile") setTab("p");
  }, []);

  const load = useCallback(async () => {
    if (mine) {
      const r = await api<AgencyFeed>("/api/agency/feed");
      if (r.status === 401) {
        // The saved session is no longer valid: forget it and show the front door.
        await supabase().auth.signOut().catch(() => null);
        window.location.replace("/");
        return;
      }
      if (!r.ok) { setFailed(true); return; }
      const { data } = await supabase().auth.getSession();
      setEmail(data.session?.user.email ?? r.data.alerts?.email ?? "");
      setFeed(r.data);
      setItems(itemsOf(r.data));
      setFailed(false);
      setNow(Date.now());
      return;
    }
    try {
      const res = await fetch("/api/board", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { rows: BoardRow[]; stats: Stats };
      setItems(data.rows.map(fromBoard));
      setStats(data.stats ?? {});
      setFailed(false);
      setNow(Date.now());
    } catch {
      setFailed(true);
    }
  }, [mine]);
  useEffect(() => {
    load();
    const t = setInterval(() => document.visibilityState === "visible" && void load(), mine ? 30_000 : 60_000);
    return () => clearInterval(t);
  }, [load, mine]);

  // Open a receipt named in the address bar (?r=<reference>) once the rows are in.
  const deepLinked = useRef(false);
  useEffect(() => {
    if (!items || deepLinked.current) return;
    deepLinked.current = true;
    const r = new URLSearchParams(window.location.search).get("r")?.toLowerCase();
    const hit = r ? items.find((x) => x.key.startsWith(r) || (x.sig.kind === "kernel" && x.sig.receiptId.startsWith(r))) : undefined;
    if (hit) openReceipt(hit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items]);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".menu, .fbtn")) setMenuOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      if (sheetOpen.current) { setSheet(false); return; }
      setStack((s) => (s > 0 ? ((s - 1) as 0 | 1) : 0));
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("click", close); document.removeEventListener("keydown", key); };
  }, []);

  function openReceipt(it: Item) {
    setCur(it);
    setStack(1);
    if (rcRef.current) rcRef.current.scrollTop = 0;
    if (it.sig.kind !== "verify") return;
    setSig("checking");
    fetch(`/api/board/verify?hash=${it.sig.hash}&signature=${it.sig.signature}`, { cache: "no-store" })
      .then((res) => res.json())
      .then((j: { valid?: boolean }) => setSig(j.valid === true ? "valid" : j.valid === false ? "invalid" : "unknown"))
      .catch(() => setSig("unknown"));
  }

  function chooseFilter(f: Filter) {
    setFilter(f);
    setMenuOpen(false);
    if (listRef.current) listRef.current.scrollTop = 0;
  }
  function chooseTheme(dark: boolean) {
    const t = dark ? "dark" : "light";
    setTheme(t);
    localStorage.setItem("noticer-theme", t);
  }
  function chooseLayout(l: "center" | "side") {
    setLayout(l);
    localStorage.setItem("noticer-layout", l);
  }
  function share() {
    if (!cur) return;
    const text = JSON.stringify(cur.raw, null, 2);
    const done = (m: string) => { setToast(m); setTimeout(() => setToast(""), 1600); };
    try {
      navigator.clipboard.writeText(text).then(() => done("Copied to clipboard"), () => done("Could not copy"));
    } catch {
      done("Could not copy");
    }
  }
  function flash(m: string) { setToast(m); setTimeout(() => setToast(""), 1600); }
  function openSheet(it: Item) {
    setFmt(it.v === "bad" ? "img" : "link");
    setSheet(true);
  }
  const sheetUrl = cur?.slip ? `${typeof window !== "undefined" ? window.location.origin : ""}/r/${cur.slip.id}` : "";
  function copyLink() {
    navigator.clipboard?.writeText(sheetUrl).then(() => flash("Link copied"), () => flash("Could not copy"));
  }
  async function shareNow() {
    if (!cur?.slip) return;
    const title = headline(cur.slip);
    const text = `${title}. ${cur.slip.workflow} for ${cur.slip.client}.`;
    if (navigator.share) {
      try {
        if (fmt === "img") {
          const blob = await fetch(`/r/${cur.slip.id}/image`).then((r) => r.blob());
          const file = new File([blob], `noticer-receipt-${cur.slip.id}.png`, { type: "image/png" });
          if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title, text }); return; }
        }
        await navigator.share({ title, text, url: sheetUrl });
        return;
      } catch (e) {
        if ((e as Error)?.name === "AbortError") return;
      }
    }
    copyLink();
  }
  async function signOut() {
    await supabase().auth.signOut().catch(() => null);
    window.location.replace("/");
  }

  const shown = useMemo(() => (items ?? []).filter((r) => filter === "all" || r.v === filter), [items, filter]);
  const used = feed?.usage?.checks ?? 0;
  // Public audit: when the newest check really ran. Shown first, so the page never looks fresher than it is.
  const lastAt = !mine && items && items.length ? items.reduce((m, r) => (Date.parse(r.created_at) > Date.parse(m) ? r.created_at : m), items[0].created_at) : null;
  const subtitle = filter !== "all"
    ? `Showing ${NAME[filter]}`
    : !items
    ? "Loading"
    : mine && client
    ? (() => { const n = (items ?? []).filter((r) => r.client === client && dayGroup(r.created_at, now) === "Today").length; return `${client} · ${n} ${n === 1 ? "run" : "runs"} today`; })()
    : mine
    ? `${feed?.brand_name || "Your workflows"} · ${used.toLocaleString()} checked this month`
    : lastAt
    ? `Last checked ${ago(lastAt, now)} · ${(stats.verified_24h ?? items.length).toLocaleString()} checked today`
    : `Live public audit · ${(stats.verified_24h ?? items.length).toLocaleString()} checked today`;

  let list: React.ReactNode;
  if (!items) {
    list = failed
      ? <div className="empty"><b>Can&apos;t reach the ledger</b>It will try again in a minute.</div>
      : Array.from({ length: 8 }, (_, i) => <div className="skel" key={i} aria-hidden="true"><span className="c" /><span><i style={{ width: "55%" }} /><i style={{ width: "80%", marginTop: 8 }} /></span></div>);
  } else if (mine && items.length === 0) {
    list = (
      <div className="empty">
        <Mark v="ok" size={44} />
        <b>No runs yet</b>
        Add the Noticer step to the end of one workflow. Its next run shows up here with a signed receipt.
        <br />
        <a href="/app/agency">Set up your first workflow</a>
      </div>
    );
  } else if (mine && filter === "all") {
    const mineRows = shown.filter((r) => !client || r.client === client);
    const today = (r: Item) => dayGroup(r.created_at, now) === "Today";
    const caught = mineRows.filter((r) => today(r) && r.v !== "ok");
    const green = mineRows.filter((r) => today(r) && r.v === "ok");
    const older = mineRows.filter((r) => !today(r));
    const olderCaught = older.filter((r) => r.v !== "ok");
    const olderGreen = older.filter((r) => r.v === "ok");
    const row = (r: Item) => (
      <button className="row" type="button" key={r.key} onClick={() => openReceipt(r)}>
        <span className="mk"><Mark v={r.v} /></span>
        <span>
          <b>{r.title}</b>
          <span className="s">
            {r.fixedAt && <><span className="fx">Fixed {clock(r.fixedAt)}</span> · </>}
            {!client && r.client ? `${r.client} · ` : ""}
            {today(r) ? clock(r.created_at) : `${dayGroup(r.created_at, now) === "Yesterday" ? "Yesterday" : new Date(r.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${clock(r.created_at)}`}
          </span>
        </span>
        {r.slip ? (
          <span className="sf"><span className="v">{r.slip.said.value}<span className="a">→</span><span className={`f ${r.v}`}>{r.slip.found.value}</span></span>said → found</span>
        ) : <span />}
        <Chev />
      </button>
    );
    const fold = (n: number, label: string, open: boolean, toggle: () => void) => (
      <button className="fold" type="button" aria-expanded={open} onClick={toggle}>
        <span className="mk"><Mark v="ok" /></span>
        <span><b>{n.toLocaleString()} {n === 1 ? "run" : "runs"} proved {label}</b><span className="s">{client ?? "All clients"}</span></span>
        <span className="tw">{open ? "Hide" : "Show"}</span>
      </button>
    );
    list = (
      <>
        <div className="sec2"><span>Caught today</span><span>{caught.length}</span></div>
        {caught.length
          ? <div className="grp">{caught.map(row)}</div>
          : <div className="calm">Nothing caught today{client ? ` for ${client}` : ""}.</div>}
        <div className="sec2"><span>Proved today</span><span /></div>
        {green.length ? (
          <div className="grp">
            {fold(green.length, "today", openGreen, () => setOpenGreen((o) => !o))}
            {openGreen && green.map(row)}
          </div>
        ) : <div className="calm">No runs proved yet today{client ? ` for ${client}` : ""}.</div>}
        {older.length > 0 && (
          <>
            <div className="sec2"><span>Earlier</span><span>{olderCaught.length ? `${olderCaught.length} caught` : ""}</span></div>
            {olderCaught.length > 0 && <div className="grp">{olderCaught.map(row)}</div>}
            {olderGreen.length > 0 && (
              <div className="grp">
                {fold(olderGreen.length, "earlier", openEarlier, () => setOpenEarlier((o) => !o))}
                {openEarlier && olderGreen.map(row)}
              </div>
            )}
          </>
        )}
      </>
    );
  } else if (filter === "all") {
    let last = "";
    list = shown.map((r) => {
      const g = dayGroup(r.created_at, now);
      const head = g !== last ? <div className="sec">{g}</div> : null;
      last = g;
      return (
        <div key={r.key}>
          {head}
          <button className="row" type="button" onClick={() => openReceipt(r)}>
            <span className="mk"><Mark v={r.v} /></span>
            <span><b>{r.title}</b><span className="s">{r.sub} · {ago(r.created_at, now)}</span></span>
            <Chev />
          </button>
        </div>
      );
    });
  } else {
    list = (
      <div className="card">
        {shown.length
          ? shown.map((r) => (
              <button className="row" type="button" key={r.key} onClick={() => openReceipt(r)}>
                <span className="mk"><Mark v={r.v} /></span>
                <span><b>{r.title}</b><span className="s">{r.cardSub} · {dayGroup(r.created_at, now)} {clock(r.created_at)}</span></span>
                <Chev />
              </button>
            ))
          : <div className="empty"><Mark v={filter} size={44} /><b>No {NAME[filter].toLowerCase()} checks</b>{mine ? "Every run your workflows report is checked the moment it arrives." : "Checks are scheduled every 15 minutes but can run late or be skipped. The time of the last check is at the top."}</div>}
      </div>
    );
  }

  const v = cur ? cur.v : "ok";
  const fOn = filter !== "all";
  const pct = feed ? used / Math.max(1, feed.limits.checks) : 0;
  const white = feed?.plan === "agency" || feed?.plan === "scale";

  return (
    <div className="nl" data-theme={theme}>
      <div className="stage">
        <div className="side">
          {mine ? (
            <>
              <b>Your notices</b>
              <p>Every run your workflows report, checked where the work was meant to land, with a signed receipt. Tap a row to open it.</p>
              <div className="links">
                <a href="/app/agency">Setup, clients and plan</a>
                <a href="/live">Noticer&apos;s live public audit</a>
                <a href="/docs#claims">API and n8n step</a>
              </div>
            </>
          ) : (
            <>
              <b>Noticer&apos;s live public audit</b>
              <p className="fresh">
                {lastAt ? <><strong>Last checked {whenLong(lastAt, now)}</strong> ({ago(lastAt, now)}).</> : items ? <strong>No checks to show yet.</strong> : "Loading the last check time."}
              </p>
              <p>Every row is a real check with a signed receipt: 25 public services, their status page compared with their live endpoint.</p>
              <p>Checks are scheduled every 15 minutes. The scheduler that runs them often starts late or skips runs, so there can be hours with no new check. The time above is when the last one really ran.</p>
              <p>Tap a row for its receipt. Noticer does the same for an agency&apos;s n8n, Make and Zapier workflows.</p>
              <div className="links">
                <a href="/">What Noticer does</a>
                <a href="/login?mode=signup&next=/app/agency">Start free</a>
                <a href="/login?next=/">Sign in</a>
              </div>
            </>
          )}
        </div>
        <div className="phone">
          <div className="scr" data-theme={theme} data-layout={layout}>
            <div className="status" aria-hidden="true">
              <span>9:41</span><span className="isl" />
              <span className="ic">
                <svg viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1" /><rect x="5" y="5.5" width="3" height="6.5" rx="1" /><rect x="10" y="3" width="3" height="9" rx="1" /><rect x="15" y="0" width="3" height="12" rx="1" /></svg>
                <svg viewBox="0 0 27 12"><rect x=".5" y=".5" width="23" height="11" rx="3" fill="none" style={{ stroke: "var(--label)", opacity: 0.4 }} /><rect x="2" y="2" width="20" height="8" rx="1.8" /><rect x="24.5" y="4" width="1.5" height="4" rx=".7" style={{ opacity: 0.4 }} /></svg>
              </span>
            </div>
            <div className="body">
              {/* Notices */}
              <section className={`screen${fOn ? " grouped" : ""}${stack > 0 ? " under" : ""}`} hidden={tab !== "n"} aria-label="Notices">
                <div className="lt">
                  <div><h1>Noticer</h1><div className="sub">{subtitle}</div></div>
                  <button
                    className={`fbtn${fOn ? " on" : ""}`}
                    type="button"
                    aria-haspopup="menu"
                    aria-expanded={menuOpen}
                    aria-label="Filter"
                    style={fOn ? ({ ["--dot" as string]: COL[filter as V] } as React.CSSProperties) : undefined}
                    onClick={() => setMenuOpen((o) => !o)}
                  >
                    <svg className="sl" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><path d="M4 7h10M18 7h2M4 17h2M10 17h10" /><circle cx="16" cy="7" r="2" /><circle cx="8" cy="17" r="2" /></svg>
                    <svg className="fn" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M3.5 5h17l-6.5 7.6V18l-4 2v-7.4z" /></svg>
                    <span className="ring" />
                  </button>
                </div>
                <div className={`menu${menuOpen ? " open" : ""}`} role="menu">
                  {(["all", "ok", "mid", "bad"] as Filter[]).map((f) => (
                    <button key={f} type="button" role="menuitemradio" data-f={f} aria-checked={filter === f} onClick={() => chooseFilter(f)}>
                      <svg className="ck" viewBox="0 0 16 16"><path d="M2.5 8.5l3.5 3.5L13.5 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>
                      {f === "all" ? "All" : NAME[f]}
                    </button>
                  ))}
                </div>
                {mine && filter === "all" && feed && feed.clients.length > 1 && (
                  <div className="chips" role="group" aria-label="Client">
                    <button type="button" aria-pressed={!client} onClick={() => setClient(null)}>All clients</button>
                    {feed.clients.map((c) => (
                      <button type="button" key={c.id} aria-pressed={client === c.name} onClick={() => setClient(c.name)}>{c.name}</button>
                    ))}
                  </div>
                )}
                <div className="scroll" ref={listRef}>{list}</div>
              </section>

              {/* Receipt */}
              <section className={`screen${stack === 0 ? " off" : ""}${stack === 2 ? " under" : ""}${layout === "side" ? " layout-side" : ""}`} hidden={tab !== "n"} aria-label="Receipt">
                <div className="nav">
                  <button className="back" type="button" onClick={() => setStack(0)}><Back />Notices</button>
                  <span className="t">Receipt</span><span />
                </div>
                <div className="scroll" ref={rcRef}>
                  {cur && mine && cur.slip && cur.v === "bad" ? (
                    <div className="rc star">
                      <Slip s={cur.slip} signedHref={cur.sig.kind === "kernel" ? `/receipts/${cur.sig.receiptId}` : undefined} />
                      {cur.slip.alertedAt && (
                        <p className="auto"><svg viewBox="0 0 16 16"><path d="M3 8.5l3 3 7-7" fill="none" stroke="#34C759" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>Sent with the {clock(cur.slip.alertedAt)} alert</p>
                      )}
                      <button className="pbtn" type="button" onClick={() => openSheet(cur)}><ShareIcon />Send receipt to {cur.client}</button>
                      <button className="rawbtn" type="button" onClick={() => setStack(2)}>View raw JSON</button>
                    </div>
                  ) : cur && (
                    <div className="rc">
                      {layout === "center" ? (
                        <div className="hero-c"><span className="mk"><Mark v={v} size={84} /></span><h2>{NAME[v]}</h2><p>{SUB[v]}</p></div>
                      ) : (
                        <div className="hero-s"><div><h2 style={{ color: COL[v] }}>{NAME[v]}</h2><p>{SUB[v]}</p></div><span className="mk"><Mark v={v} size={40} /></span></div>
                      )}
                      {mine && cur.slip && (
                        <div className="vs">
                          <div><span>{cur.slip.said.label}</span><b>{cur.slip.said.value}</b><small>{cur.slip.said.unit}</small></div>
                          <div className={`f ${cur.v}`}><span>{cur.slip.found.label}</span><b>{cur.slip.found.value}</b><small>{cur.slip.found.unit}</small></div>
                        </div>
                      )}
                      <div className="kv">
                        {cur.kv.map(([k, val], i) => (
                          <div key={k}><span>{k}</span><span className={i === 0 ? "mono" : undefined}>{val}</span></div>
                        ))}
                        <div><span>Time</span><span>{whenLong(cur.created_at, now)}</span></div>
                        <div className="note"><span>Note</span><ul><li><i style={{ background: COL[v] }} /><span>{cur.note}</span></li>{v === "mid" && <li><i style={{ background: COL[v] }} /><span>Missing evidence is never counted as a pass.</span></li>}{cur.extra && <li><i style={{ background: "var(--label-3)" }} /><span>{cur.extra}</span></li>}</ul></div>
                        <div>
                          <span>Signature</span>
                          {cur.sig.kind === "kernel" ? (
                            <a className="sigok" href={`/receipts/${cur.sig.receiptId}`} target="_blank" rel="noreferrer"><SealIcon />Signed</a>
                          ) : cur.sig.kind === "none" ? <span>Not signed</span>
                            : sig === "valid" ? <span className="sigok"><SealIcon />Valid</span>
                            : sig === "invalid" ? <span style={{ color: "var(--red)" }}>Not valid</span>
                            : sig === "checking" ? <span>Checking…</span> : <span>Can&apos;t check right now</span>}
                        </div>
                      </div>
                      {mine && cur.slip && <button className="pbtn" type="button" onClick={() => openSheet(cur)}><ShareIcon />Send proof to {cur.client}</button>}
                      <button className="rawbtn" type="button" onClick={() => setStack(2)}>View raw JSON</button>
                    </div>
                  )}
                </div>
              </section>

              {/* Raw JSON */}
              <section className={`screen${stack < 2 ? " off" : ""}`} hidden={tab !== "n"} aria-label="Raw JSON">
                <div className="nav">
                  <button className="back" type="button" onClick={() => setStack(1)}><Back />Receipt</button>
                  <span className="t">Raw JSON</span>
                  <button className="r" type="button" aria-label="Copy" onClick={share}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12M8 7l4-4 4 4M6 11H5v10h14V11h-1" /></svg></button>
                </div>
                <div className="scroll">{cur && <pre dangerouslySetInnerHTML={{ __html: colorJson(cur.raw) }} />}</div>
                <div className={`toast${toast ? " on" : ""}`} role="status">{toast}</div>
              </section>

              {/* Profile */}
              <section className="screen grouped" hidden={tab !== "p"} aria-label="Profile">
                <div className="lt"><div><h1>Profile</h1></div></div>
                <div className="scroll">
                  {mine ? (
                    <>
                      <div className="me"><span className="av">{(feed?.brand_name || email || "N").charAt(0).toUpperCase()}</span><div><b>{feed?.brand_name || "Your agency"}</b><span>{email}</span></div></div>
                      <div className="ghead">Plan</div>
                      <div className="grp">
                        <a href="/app/agency#plan">{feed ? PLAN_NAME[feed.plan] : "Plan"}<span className="v">{feed ? `${used.toLocaleString()} of ${feed.limits.checks.toLocaleString()} checks` : ""}</span><Chev /></a>
                      </div>
                      <div className="meter" aria-hidden="true"><i style={{ width: `${Math.min(100, pct * 100)}%`, background: pct >= 1 ? "var(--red)" : pct >= 0.8 ? "var(--orange)" : "var(--green)" }} /></div>
                      {feed && feed.clients.length > 0 && (
                        <>
                          <div className="ghead">Client reports</div>
                          <div className="grp">
                            {feed.clients.map((c) => <a key={c.id} href={`/report/${c.share_token}`} target="_blank" rel="noreferrer">{c.name}<Chev /></a>)}
                          </div>
                        </>
                      )}
                      {feed?.badge_id && (
                        <>
                          <div className="ghead">Verified by Noticer badge</div>
                          <div className="badgebox">
                            <div className="site" aria-hidden="true">
                              <p>Your website</p><div className="ln" style={{ width: "80%" }} /><div className="ln" style={{ width: "60%" }} />
                              <a className="vbadge" href={`/a/${feed.badge_id}`} target="_blank" rel="noreferrer">
                                <Shield16 /><span><b>Verified by Noticer</b><span>{used > 0 ? `${used.toLocaleString()} runs checked this month` : "Every automation checked"}</span></span>
                              </a>
                            </div>
                            <div className="code">{badgeCode(feed.badge_id)}</div>
                            <button className="copy" type="button" onClick={() => navigator.clipboard?.writeText(badgeCode(feed.badge_id!)).then(() => flash("Badge code copied"), () => flash("Could not copy"))}>Copy badge code</button>
                          </div>
                          <p className="gfoot">The badge shows a live count and links to <a href={`/a/${feed.badge_id}`} target="_blank" rel="noreferrer" style={{ color: "var(--blue)", textDecoration: "none" }}>your public proof page</a> with your proof rate. It never shows client names.</p>
                        </>
                      )}
                      <div className="ghead">Account</div>
                      <div className="grp">
                        <a href="/app/agency">Setup, keys and Slack alerts<Chev /></a>
                        <a href="/docs#claims">API and n8n step<Chev /></a>
                        <a href="/live">Noticer&apos;s live public audit<Chev /></a>
                        <button type="button" className="red" onClick={signOut}>Sign out</button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="me"><span className="av">N</span><div><b>Noticer</b><span>Live public audit</span></div></div>
                      <div className="ghead">Account</div>
                      <div className="grp">
                        <a href="/login?next=/">Sign in<Chev /></a>
                        <a href="/docs">API docs<Chev /></a>
                      </div>
                    </>
                  )}
                  <div className="ghead">Appearance</div>
                  <div className="grp">
                    <label htmlFor="nl-dark">Dark mode<input type="checkbox" className="sw" id="nl-dark" checked={theme === "dark"} onChange={(e) => chooseTheme(e.target.checked)} /></label>
                    <div>Receipt layout
                      <span className="seg">
                        <button type="button" aria-pressed={layout === "center"} onClick={() => chooseLayout("center")}>Centered</button>
                        <button type="button" aria-pressed={layout === "side"} onClick={() => chooseLayout("side")}>Side</button>
                      </span>
                    </div>
                  </div>
                  <p className="gfoot" style={{ marginTop: 0 }}>
                    {mine
                      ? "Noticer only receives counts and record ids from your workflows, and never connects to your n8n, Make or Zapier account."
                      : `Every row is a real check with a real signed receipt. Checks of 25 public services are scheduled every 15 minutes, but can run late or be skipped.${lastAt ? ` Last checked ${whenLong(lastAt, now)}.` : ""}`}
                  </p>
                </div>
                <div className={`toast${toast && tab === "p" ? " on" : ""}`} role="status">{tab === "p" ? toast : ""}</div>
              </section>
            </div>
            {mine && (
              <>
                <div className={`scrim${sheet ? " on" : ""}`} onClick={() => setSheet(false)} />
                <div className={`sheet${sheet ? " on" : ""}`} role="dialog" aria-modal="true" aria-label={cur?.v === "bad" ? "Send receipt" : "Send proof"}>
                  <div className="grab" />
                  <div className="shead"><span /><span className="t">{cur?.v === "bad" ? "Send receipt" : "Send proof"}</span><button className="done" type="button" onClick={() => setSheet(false)}>Done</button></div>
                  {cur?.slip && (
                    <div className="sbody">
                      <div className="seg" role="group" aria-label="Format">
                        {([["img", "Image"], ["pdf", "PDF"], ["link", "Link"]] as const).map(([k, l]) => (
                          <button key={k} type="button" aria-pressed={fmt === k} onClick={() => setFmt(k)}>{l}</button>
                        ))}
                      </div>
                      <div className="fmtbox">
                        {fmt === "img" && <Slip s={cur.slip} />}
                        {fmt === "pdf" && (
                          <div className="pdfpage">
                            <div className="lh">
                              {white && feed?.brand_name
                                ? <b>{feed.brand_logo_url?.startsWith("https://") ? <img src={feed.brand_logo_url} alt="" /> : <i>{feed.brand_name.charAt(0).toUpperCase()}</i>}{feed.brand_name}</b>
                                : <b><i style={{ background: "#007AFF" }}>N</i>Noticer</b>}
                              <span>{cur.v === "bad" ? "Failure receipt" : "Proof of work"}</span>
                            </div>
                            <h4>Prepared for {cur.slip.client}</h4>
                            <p className="pp">
                              {cur.v === "bad"
                                ? `On ${dateIn(cur.slip.at)} at ${clockIn(cur.slip.at)}, one run of ${cur.slip.workflow} reported success but the work was not there. Noticer caught it${cur.slip.fixMinutes !== null ? ` and the fix was verified within ${fixLabel(cur.slip.fixMinutes)}` : ""}.`
                                : `On ${dateIn(cur.slip.at)} at ${clockIn(cur.slip.at)}, ${cur.slip.workflow} reported a run and Noticer checked it independently.`}
                            </p>
                            <Slip s={cur.slip} />
                            <div className="ft"><span>Checked and signed by Noticer</span><span>Page 1 of 1</span></div>
                          </div>
                        )}
                        {fmt === "link" && (
                          <div className="chat">
                            <p className="who">Message to {cur.slip.client}</p>
                            <p className="bub">{cur.v === "bad" ? `Heads up: our monitoring caught a problem with ${cur.slip.workflow}${cur.slip.fixMinutes !== null ? " and we fixed it" : " and we are on it"}. Receipt here:` : `${cur.slip.workflow} ran and was checked independently. Proof here:`}</p>
                            <div className="lp"><div className="img"><Slip s={cur.slip} /></div><div className="meta"><b>{headline(cur.slip)}</b><span>{sheetUrl.replace(/^https?:\/\//, "").split("/")[0] || "noticer.io"}</span></div></div>
                          </div>
                        )}
                      </div>
                      <div className="acts">
                        {fmt === "img" && <a href={`/r/${cur.slip.id}/image?download=1`} download={`noticer-receipt-${cur.slip.id}.png`}>Save image</a>}
                        {fmt === "pdf" && <a href={`/r/${cur.slip.id}?print=1`} target="_blank" rel="noreferrer">Save PDF</a>}
                        {fmt === "link" && <button type="button" onClick={copyLink}>Copy link</button>}
                        <button type="button" className="pri" onClick={shareNow}><ShareIcon />Share</button>
                      </div>
                      <p className="shnote">
                        {cur.v === "bad"
                          ? "Every caught failure gets this receipt by itself. The link goes out with the Slack alert and never shows other clients."
                          : "The client sees only this run. No login, and no other client's runs."}
                      </p>
                    </div>
                  )}
                  <div className={`toast${toast && sheet ? " on" : ""}`} role="status">{sheet ? toast : ""}</div>
                </div>
              </>
            )}
            <nav className="tabs" role="tablist">
              <button type="button" role="tab" aria-selected={tab === "n"} onClick={() => { setTab("n"); setMenuOpen(false); }}>
                <svg viewBox="0 0 28 28" fill="currentColor" aria-hidden="true"><rect x="4" y="6" width="20" height="2.4" rx="1.2" /><rect x="4" y="12.8" width="20" height="2.4" rx="1.2" /><rect x="4" y="19.6" width="13" height="2.4" rx="1.2" /></svg>Notices
              </button>
              <button type="button" role="tab" aria-selected={tab === "p"} onClick={() => { setTab("p"); setMenuOpen(false); }}>
                <svg viewBox="0 0 28 28" fill="currentColor" aria-hidden="true"><circle cx="14" cy="10" r="5" /><path d="M4.5 24c1.3-5 5-7.5 9.5-7.5s8.2 2.5 9.5 7.5z" /></svg>Profile
              </button>
            </nav>
          </div>
        </div>
      </div>
    </div>
  );
}

function ShareIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4M6 11H5v10h14V11h-1" /></svg>
  );
}

function badgeCode(id: string) {
  const origin = typeof window !== "undefined" ? window.location.origin : "https://noticer.io";
  return `<script src="${origin}/badge.js" data-agency="${id}" async></script>`;
}

function Shield16() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l5.5 2v4.3c0 3.6-2.4 6.3-5.5 7.7C4.9 13.6 2.5 10.9 2.5 7.3V3z" fill="#34C759" /><path d="M5.3 8.1l1.9 1.9 3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
}

function SealIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l5.5 2v4.3c0 3.6-2.4 6.3-5.5 7.7C4.9 13.6 2.5 10.9 2.5 7.3V3z" fill="currentColor" /><path d="M5.3 8.1l1.9 1.9 3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
}
