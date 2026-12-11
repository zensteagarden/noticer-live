"use client";
// The Noticer site: a native-iOS style ledger of real, signed checks (approved design, 2026-12-11).
// Notices = the live public audit (every row is a real receipt from the 15-minute flagship audit).
// Profile = what Noticer is, the free pilot, the founding offer, sign in, appearance.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "./ledger.css";

type Verdict = "PROVED" | "INCONCLUSIVE" | "DISPROVED";
type V = "ok" | "mid" | "bad";
type Row = {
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
};
type Stats = { verified_24h?: number; services?: number; disproved_24h?: number };

const V_OF: Record<Verdict, V> = { PROVED: "ok", INCONCLUSIVE: "mid", DISPROVED: "bad" };
const NAME: Record<V, string> = { ok: "Proved", mid: "Inconclusive", bad: "Disproved" };
const COL: Record<V, string> = { ok: "var(--green)", mid: "var(--orange)", bad: "var(--red)" };
const SUB: Record<V, string> = {
  ok: "The claim matched what Noticer saw.",
  mid: "Not enough evidence to decide.",
  bad: "The claim did not match what Noticer saw.",
};
type Filter = "all" | V;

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
  return "Earlier this week";
}
function clock(iso: string) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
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

export function Ledger() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [stats, setStats] = useState<Stats>({});
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(0); // set when data arrives (no clock reads during prerender)
  const [filter, setFilter] = useState<Filter>("all");
  const [menuOpen, setMenuOpen] = useState(false);
  const [tab, setTab] = useState<"n" | "p">("n");
  const [cur, setCur] = useState<Row | null>(null);
  const [stack, setStack] = useState<0 | 1 | 2>(0); // 0 list, 1 receipt, 2 raw json
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [layout, setLayout] = useState<"center" | "side">("center");
  const [sig, setSig] = useState<"checking" | "valid" | "invalid" | "unknown">("checking");
  const [toast, setToast] = useState("");
  const [notice, setNotice] = useState("");
  const listRef = useRef<HTMLDivElement>(null);
  const rcRef = useRef<HTMLDivElement>(null);

  // Preferences, deep links and notices from the address bar.
  useEffect(() => {
    const saved = localStorage.getItem("noticer-theme");
    setTheme(saved === "dark" || saved === "light" ? saved : window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    if (localStorage.getItem("noticer-layout") === "side") setLayout("side");
    const p = new URLSearchParams(window.location.search);
    if (p.get("tab") === "profile") setTab("p");
    if (p.get("founding") === "full") setNotice("All ten founding places are taken. The free pilot is still open.");
    else if (p.get("checkout") === "later") setNotice("Checkout is not open right now. Start the free pilot and we will hold your place.");
  }, []);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/board", { cache: "no-store" });
      if (!res.ok) throw new Error(String(res.status));
      const data = (await res.json()) as { rows: Row[]; stats: Stats };
      setRows(data.rows);
      setStats(data.stats ?? {});
      setFailed(false);
      setNow(Date.now());
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, 60_000);
    return () => clearInterval(t);
  }, [load]);

  // Open a receipt named in the address bar (?r=<receipt hash>) once the rows are in.
  const deepLinked = useRef(false);
  useEffect(() => {
    if (!rows || deepLinked.current) return;
    deepLinked.current = true;
    const r = new URLSearchParams(window.location.search).get("r");
    const hit = r ? rows.find((x) => x.receipt_hash.startsWith(r.toLowerCase())) : undefined;
    if (hit) openReceipt(hit);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);

  useEffect(() => {
    const close = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest(".menu, .fbtn")) setMenuOpen(false); };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setMenuOpen(false);
      setStack((s) => (s > 0 ? ((s - 1) as 0 | 1) : 0));
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("click", close); document.removeEventListener("keydown", key); };
  }, []);

  function openReceipt(r: Row) {
    setCur(r);
    setStack(1);
    setSig("checking");
    if (rcRef.current) rcRef.current.scrollTop = 0;
    fetch(`/api/board/verify?hash=${r.receipt_hash}&signature=${r.signature}`, { cache: "no-store" })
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
    const text = JSON.stringify(cur.raw_receipt_json, null, 2);
    const done = (m: string) => { setToast(m); setTimeout(() => setToast(""), 1600); };
    try {
      navigator.clipboard.writeText(text).then(() => done("Copied to clipboard"), () => done("Could not copy"));
    } catch {
      done("Could not copy");
    }
  }

  const shown = useMemo(() => (rows ?? []).filter((r) => filter === "all" || V_OF[r.verdict] === filter), [rows, filter]);
  const checked = stats.verified_24h ?? rows?.length ?? 0;
  const subtitle = filter === "all"
    ? `Live public audit · ${rows ? `${checked.toLocaleString()} checked today` : "loading"}`
    : `Showing ${NAME[filter]}`;

  let list: React.ReactNode;
  if (!rows) {
    list = failed
      ? <div className="empty"><b>Can&apos;t reach the ledger</b>It will try again in a minute.</div>
      : Array.from({ length: 8 }, (_, i) => <div className="skel" key={i} aria-hidden="true"><span className="c" /><span><i style={{ width: "55%" }} /><i style={{ width: "80%", marginTop: 8 }} /></span></div>);
  } else if (filter === "all") {
    let last = "";
    list = shown.map((r) => {
      const g = dayGroup(r.created_at, now);
      const head = g !== last ? <div className="sec">{g}</div> : null;
      last = g;
      return (
        <div key={r.receipt_hash}>
          {head}
          <button className="row" type="button" onClick={() => openReceipt(r)}>
            <span className="mk"><Mark v={V_OF[r.verdict]} /></span>
            <span><b>{r.workflow_name}</b><span className="s">Says {r.reported_status} · {r.observed_state} · {ago(r.created_at, now)}</span></span>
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
              <button className="row" type="button" key={r.receipt_hash} onClick={() => openReceipt(r)}>
                <span className="mk"><Mark v={V_OF[r.verdict]} /></span>
                <span><b>{r.workflow_name}</b><span className="s">{host(r.target_url)} · {dayGroup(r.created_at, now) === "Today" ? "Today" : dayGroup(r.created_at, now)} {clock(r.created_at)}</span></span>
                <Chev />
              </button>
            ))
          : <div className="empty"><Mark v={filter} size={44} /><b>No {NAME[filter].toLowerCase()} checks</b>Every service is checked again every 15 minutes.</div>}
      </div>
    );
  }

  const v = cur ? V_OF[cur.verdict] : "ok";
  const fOn = filter !== "all";

  return (
    <div className="nl" data-theme={theme}>
      <div className="stage">
        <div className="side">
          <b>Noticer</b>
          <p>Proof that automations really worked. Every row here is a real check with a signed receipt: 25 public services, their status page compared with their live endpoint, every 15 minutes.</p>
          <p>Tap a row for its receipt. Agencies: open Profile to start a free pilot.</p>
          <div className="links">
            <a href="/login?mode=signup&next=/app/agency">Start a free pilot</a>
            <a href="/api/billing/founding">Founding place, $199 first year</a>
            <a href="/login?next=/app/agency">Sign in</a>
          </div>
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
                <div className="scroll" ref={listRef}>{list}</div>
              </section>

              {/* Receipt */}
              <section className={`screen${stack === 0 ? " off" : ""}${stack === 2 ? " under" : ""}${layout === "side" ? " layout-side" : ""}`} hidden={tab !== "n"} aria-label="Receipt">
                <div className="nav">
                  <button className="back" type="button" onClick={() => setStack(0)}><Back />Notices</button>
                  <span className="t">Receipt</span><span />
                </div>
                <div className="scroll" ref={rcRef}>
                  {cur && (
                    <div className="rc">
                      {layout === "center" ? (
                        <div className="hero-c"><span className="mk"><Mark v={v} size={84} /></span><h2>{NAME[v]}</h2><p>{SUB[v]}</p></div>
                      ) : (
                        <div className="hero-s"><div><h2 style={{ color: COL[v] }}>{NAME[v]}</h2><p>{SUB[v]}</p></div><span className="mk"><Mark v={v} size={40} /></span></div>
                      )}
                      <div className="kv">
                        <div><span>Reference</span><span className="mono">{cur.receipt_hash.slice(0, 12)}</span></div>
                        <div><span>Service</span><span>{cur.workflow_name}</span></div>
                        <div><span>Claim</span><span>{cur.claimed_state}</span></div>
                        <div><span>Result</span><span>{cur.observed_state}</span></div>
                        <div><span>Time</span><span>{dayGroup(cur.created_at, now) === "Earlier this week" ? new Date(cur.created_at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : dayGroup(cur.created_at, now)}, {clock(cur.created_at)}</span></div>
                        <div><span>Checked</span><span>{host(cur.target_url)}{cur.latency_ms != null ? ` · ${cur.latency_ms} ms` : ""}</span></div>
                        <div className="note"><span>Note</span><ul><li><i style={{ background: COL[v] }} /><span>{cur.cause_summary}</span></li>{v === "mid" && <li><i style={{ background: COL[v] }} /><span>Missing evidence is never counted as a pass.</span></li>}</ul></div>
                        <div>
                          <span>Signature</span>
                          {sig === "valid" ? (
                            <span className="sigok"><svg viewBox="0 0 16 16"><path d="M8 1l5.5 2v4.3c0 3.6-2.4 6.3-5.5 7.7C4.9 13.6 2.5 10.9 2.5 7.3V3z" fill="currentColor" /><path d="M5.3 8.1l1.9 1.9 3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>Valid</span>
                          ) : sig === "invalid" ? <span style={{ color: "var(--red)" }}>Not valid</span>
                            : sig === "checking" ? <span>Checking…</span> : <span>Can&apos;t check right now</span>}
                        </div>
                      </div>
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
                <div className="scroll">{cur && <pre dangerouslySetInnerHTML={{ __html: colorJson(cur.raw_receipt_json) }} />}</div>
                <div className={`toast${toast ? " on" : ""}`} role="status">{toast}</div>
              </section>

              {/* Profile */}
              <section className="screen grouped" hidden={tab !== "p"} aria-label="Profile">
                <div className="lt"><div><h1>Profile</h1></div></div>
                <div className="scroll">
                  <div className="me"><span className="av">N</span><div><b>Noticer</b><span>Proof your automations worked</span></div></div>
                  {notice && <p className="banner" role="status">{notice}</p>}
                  <div className="ghead">For automation agencies</div>
                  <div className="gtext">
                    Your workflow says <b>success</b>. Noticer checks where the work was meant to land and tells you in minutes when the two disagree. Add one step to an n8n, Make or Zapier workflow; get a Slack alert when a run fails quietly, and a monthly proof report with your logo for each client.
                  </div>
                  <div className="offer">
                    <div className="p">$199 first year</div>
                    <p>Founding agency price, first 10 agencies only. Agency plan: 15 clients, 150 workflows, white-label reports. Normally $99 a month.</p>
                    <a href="/login?mode=signup&next=/app/agency">Start a free pilot</a>
                    <a className="sec" href="/api/billing/founding">Take a founding place for $199</a>
                  </div>
                  <div className="ghead">Account</div>
                  <div className="grp">
                    <a href="/login?next=/app/agency">Sign in<Chev /></a>
                    <a href="/docs#claims">API and n8n step<Chev /></a>
                  </div>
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
                  <p className="gfoot" style={{ marginTop: 0 }}>Notices shows Noticer&apos;s live public audit: real checks with real signed receipts. For your own workflows Noticer only receives counts and record ids, and never connects to your n8n, Make or Zapier account.</p>
                </div>
              </section>
            </div>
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
