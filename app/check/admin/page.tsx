// Private administrator panel for Noticer Check. Not linked anywhere, not indexed, and shows nothing
// without a valid signed session (set by /api/check/admin/login after the admin key is checked).
import type { Metadata } from "next";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { Suspense } from "react";
import { AdminControls } from "@/components/check/AdminControls";
import { ADMIN_COOKIE, adminSessionOk } from "@/lib/checker/session";
import type { CheckerConfig } from "@/lib/checker/types";
import { rpc } from "@/lib/watch/db";

export const metadata: Metadata = { title: "Noticer Check admin", robots: { index: false, follow: false } };

type Params = Promise<{ e?: string }>;

interface Stats {
  config: CheckerConfig;
  engine_ready: boolean;
  totals: Record<string, number | null>;
  by_day: { day: string; counts: Record<string, number>; cost: number; decisive: number }[];
  abuse: Record<string, number>;
  failed_jobs: { public_id: string; error_code: string | null; stage: string; input_kind: string; created_at: string }[];
  audit: { at: string; kind: string; actor: string | null; detail: Record<string, unknown> }[];
}

export default function AdminPage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<p className="nck-p">Loading.</p>}>
      <Body searchParams={searchParams} />
    </Suspense>
  );
}

const usd = (n: unknown) => `$${Number(n ?? 0).toFixed(4)}`;

async function Body({ searchParams }: { searchParams: Params }) {
  const jar = await cookies();
  await io(); // the session check reads the clock
  if (!adminSessionOk(jar.get(ADMIN_COOKIE)?.value)) {
    const { e } = await searchParams;
    return (
      <form method="post" action="/api/check/admin/login" style={{ maxWidth: "24rem" }}>
        <h1 className="nck-claim">Administrator</h1>
        <label className="nck-label" htmlFor="key">Admin key</label>
        <input id="key" name="key" type="password" autoComplete="current-password" required className="nck-text" style={{ minHeight: "3rem" }} />
        <button type="submit" className="nck-go">Sign in</button>
        {e && <p className="nck-alert" role="alert">That key was not accepted, or there were too many tries. Wait 15 minutes and try again.</p>}
      </form>
    );
  }

  let s: Stats;
  try {
    s = await rpc<Stats>("checker_admin_stats");
  } catch {
    return <p className="nck-alert" role="alert">The database could not be reached. The public checker will refuse new checks until it is back.</p>;
  }
  const t = s.totals;
  const completed = Number(t.completed ?? 0);
  const decisive = Number(t.proved ?? 0) + Number(t.disproved ?? 0);
  const today = s.by_day[0];
  const days = s.by_day.length || 1;
  const finished = completed + Number(t.failed ?? 0);
  return (
    <div>
      <h1 className="nck-claim">Noticer Check admin</h1>
      <p className="nck-p">
        Status: <strong>{s.config.paused ? "Paused" : "Accepting checks"}</strong>. Engine: <strong>{s.engine_ready ? "configured" : "NOT configured (every check ends Inconclusive)"}</strong>.
        Queue: {t.queued ?? 0} waiting, {t.running ?? 0} running.
      </p>

      <section className="nck-sec">
        <h2 className="nck-h2">Totals</h2>
        <div className="nck-stats">
          <div><b>{t.submissions ?? 0}</b><span>Submissions</span></div>
          <div><b>{completed}</b><span>Completed</span></div>
          <div><b>{t.proved ?? 0}</b><span>Proved</span></div>
          <div><b>{t.disproved ?? 0}</b><span>Disproved</span></div>
          <div><b>{t.inconclusive ?? 0}</b><span>Inconclusive</span></div>
          <div><b>{t.failed ?? 0}</b><span>Failed</span></div>
          <div><b>{finished ? `${Math.round((Number(t.failed ?? 0) / finished) * 100)}%` : "0%"}</b><span>Error rate</span></div>
          <div><b>{t.avg_seconds ?? "–"}s</b><span>Average time</span></div>
          <div><b>{today ? today.decisive : 0}</b><span>Decisive checks today</span></div>
          <div><b>{(decisive / days).toFixed(1)}</b><span>Decisive per day (14 days)</span></div>
          <div><b>{usd(t.cost_today)}</b><span>Spent today (budget ${s.config.daily_budget_usd})</span></div>
          <div><b>{usd(t.cost_month)}</b><span>Spent this month (budget ${s.config.monthly_budget_usd})</span></div>
          <div><b>{completed ? usd(Number(t.cost_all) / completed) : "–"}</b><span>Cost per completed check</span></div>
          <div><b>{decisive ? usd(Number(t.cost_all) / decisive) : "–"}</b><span>Cost per decisive check</span></div>
          <div><b>{t.shared ?? 0}</b><span>Shared results</span></div>
        </div>
        <p className="nck-fine">Decisive means PROVED or DISPROVED: the main measure of a useful, completed verification.</p>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">Abuse signals today</h2>
        <div className="nck-stats">
          <div><b>{s.abuse.distinct_ips_today}</b><span>Distinct visitors (hashed)</span></div>
          <div><b>{s.abuse.busiest_ip_today}</b><span>Most checks by one visitor</span></div>
          <div><b>{s.abuse.rejected_today}</b><span>Refused by limits</span></div>
          <div><b>{s.abuse.bot_blocked_today}</b><span>Bots and bad files blocked</span></div>
        </div>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">Controls</h2>
        <AdminControls config={s.config} />
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">Usage by day (UTC)</h2>
        <div style={{ overflowX: "auto" }}>
          <table className="nck-table">
            <thead>
              <tr><th>Day</th><th>Visits</th><th>Uploads</th><th>Submitted</th><th>Completed</th><th>Proved</th><th>Disproved</th><th>Inconcl.</th><th>Failed</th><th>Abandoned</th><th>Shared</th><th>Refused</th><th>Cost</th></tr>
            </thead>
            <tbody>
              {s.by_day.map((d) => {
                const c = d.counts ?? {};
                const refused = Object.entries(c).filter(([k]) => k.startsWith("rejected_")).reduce((a, [, v]) => a + Number(v), 0);
                return (
                  <tr key={d.day}>
                    <td>{d.day}</td><td>{c.visit ?? 0}</td><td>{c.upload_attempt ?? 0}</td><td>{c.submitted ?? 0}</td><td>{c.completed ?? 0}</td>
                    <td>{c.verdict_PROVED ?? 0}</td><td>{c.verdict_DISPROVED ?? 0}</td><td>{c.verdict_INCONCLUSIVE ?? 0}</td><td>{c.failed ?? 0}</td>
                    <td>{c.abandoned ?? 0}</td><td>{c.shared ?? 0}</td><td>{refused}</td><td>{usd(d.cost)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">Failed or interrupted checks</h2>
        {s.failed_jobs.length === 0 ? (
          <p className="nck-p">None.</p>
        ) : (
          <table className="nck-table">
            <thead><tr><th>Check</th><th>Reason</th><th>Stopped at</th><th>Input</th><th>When (UTC)</th></tr></thead>
            <tbody>
              {s.failed_jobs.map((f) => (
                <tr key={f.public_id}><td className="nck-id">{f.public_id}</td><td>{f.error_code ?? "–"}</td><td>{f.stage}</td><td>{f.input_kind}</td><td>{f.created_at.slice(0, 16).replace("T", " ")}</td></tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="nck-fine">Every failed check was returned to its visitor as INCONCLUSIVE. kernel_unavailable means the private engine (on the home PC) was not reachable.</p>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">Recent admin and system events</h2>
        <ul className="nck-list">
          {s.audit.map((a, i) => (
            <li key={i}>{a.at.slice(0, 16).replace("T", " ")} {a.kind} {a.actor ?? ""} {Object.keys(a.detail ?? {}).length ? JSON.stringify(a.detail) : ""}</li>
          ))}
        </ul>
      </section>

      <form method="post" action="/api/check/admin/logout" className="nck-sec">
        <button type="submit" className="nck-btn">Sign out</button>
      </form>
    </div>
  );
}
