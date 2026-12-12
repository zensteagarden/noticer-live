// The monthly proof report an agency shares with its client. Opened by an unguessable link.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { rpc } from "@/lib/watch/db";
import { buildScorecard } from "@/lib/watch/scorecard";

export const metadata: Metadata = { title: "Monthly proof report · Noticer", robots: { index: false, follow: false } };

type Params = Promise<{ token: string }>;
type Search = Promise<{ [key: string]: string | string[] | undefined }>;

interface Report {
  client: string;
  month: string;
  brand: string | null;
  workflows: { name: string; proved: number; disproved: number; inconclusive: number }[];
  problems: { workflow: string; at: string; finding: string; receipt_id: string | null; fixed_at: string | null }[];
  receipts: { workflow: string; at: string; verdict: "PROVED" | "DISPROVED" | "INCONCLUSIVE"; count: number | null; receipt_id: string | null }[];
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const when = (iso: string) => {
  const d = new Date(iso);
  return `${MONTHS[d.getUTCMonth()].slice(0, 3)} ${d.getUTCDate()}, ${d.toISOString().slice(11, 16)} UTC`;
};
const span = (ms: number) => {
  const m = Math.round(ms / 60_000);
  return m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};
const shift = (ym: string, by: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + by, 1));
  return d.toISOString().slice(0, 7);
};
const VERDICT: Record<string, string> = { PROVED: "Verified", DISPROVED: "Problem caught", INCONCLUSIVE: "Not certified" };
const TONE: Record<string, string> = { PROVED: "text-[#047857]", DISPROVED: "text-[#B91C1C]", INCONCLUSIVE: "text-[#A35A00]" };

export default function ReportPage({ params, searchParams }: { params: Params; searchParams: Search }) {
  return (
    <div className="board-page min-h-screen bg-[#F8F7F4] text-[#0F172A]">
      <Suspense fallback={<p className="mx-auto max-w-[820px] px-6 py-24 text-[#64748B]">Loading the report…</p>}>
        <ReportBody params={params} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function ReportBody({ params, searchParams }: { params: Params; searchParams: Search }) {
  // The report is read fresh on every visit. Waiting for the request first makes the current
  // month (and the scorecard's "so far") a request-time value, never one frozen at prerender.
  await connection();
  const { token } = await params;
  const sp = await searchParams;
  if (!/^[a-f0-9]{32}$/.test(token)) notFound();
  // Runs per request after `connection()`, so the new value is intended
  // eslint-disable-next-line react-hooks/purity
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString().slice(0, 7);
  let asked = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : now;
  let r: Report | null = null;
  let brand: { name: string | null; logo: string | null } | null = null;
  let days: { day: string; checks: number; proved: number; first_at: string }[] | null = null;
  // How far back this agency's plan keeps reports (Free 1 month, Solo and Agency 12, Scale 24).
  let earliest = "0000-00";
  try {
    const win = await rpc<{ months: number; earliest: string } | null>("watch_report_window", { p_token: token });
    if (!win) notFound();
    earliest = win.earliest.slice(0, 7);
  } catch (e) {
    if ((e as { digest?: string })?.digest?.startsWith("NEXT_")) throw e;
  }
  if (asked < earliest) asked = earliest;
  if (asked > now) asked = now;
  try {
    [r, brand, days] = await Promise.all([
      rpc<Report | null>("watch_report", { p_token: token, p_month: `${asked}-01` }),
      rpc<{ name: string | null; logo: string | null } | null>("watch_report_brand", { p_token: token }).catch(() => null),
      // Day-by-day counts for the scorecard (migration 007). Without it the scorecard says so.
      rpc<{ day: string; checks: number; proved: number; first_at: string }[] | null>("watch_report_days", { p_token: token, p_month: `${asked}-01` }).catch(() => null),
    ]);
  } catch {
    return <p className="mx-auto max-w-[820px] px-6 py-24 text-[#64748B]">This report could not be loaded just now. Please try again in a minute.</p>;
  }
  if (!r) notFound();

  const sc = buildScorecard({
    month: r.month,
    nowMs,
    workflows: r.workflows,
    problems: r.problems,
    receipts: r.receipts,
    receiptsCap: 300,
    days: Array.isArray(days) ? days.map((d) => ({ ...d, checks: Number(d.checks), proved: Number(d.proved) })) : null,
  });
  const pct = (n: number) => `${n.toFixed(n === 100 || n === 0 ? 0 : 1)}%`;
  const base = `/report/${token}`;

  return (
    <main className="mx-auto w-full max-w-[820px] px-6 pb-20 pt-12 sm:pt-16">
      {brand?.logo && /^https:\/\//.test(brand.logo) && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={brand.logo} alt={brand.name ?? "Agency logo"} referrerPolicy="no-referrer" className="mb-6 max-h-14 max-w-[220px] object-contain" />
      )}
      <p className="text-[13px] font-semibold uppercase tracking-[0.14em] text-[#B8860B]">Monthly proof report{r.brand ? ` · ${r.brand}` : ""}</p>
      <h1 className="mt-3 text-[34px] font-extrabold leading-tight tracking-[-0.02em] sm:text-[44px]">{r.client}</h1>
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[16px] text-[#475569]">
        <span>{monthName(r.month)}</span>
        {r.month > earliest && <Link href={`${base}?month=${shift(r.month, -1)}`} className="underline-offset-4 hover:underline">← Previous month</Link>}
        {r.month < now && <Link href={`${base}?month=${shift(r.month, 1)}`} className="underline-offset-4 hover:underline">Next month →</Link>}
      </div>

      <section className="mt-10" aria-labelledby="scorecard">
        <h2 id="scorecard" className="text-[20px] font-bold">Scorecard</h2>
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            { n: sc.runsChecked.toLocaleString("en-US"), l: "runs checked", t: "" },
            { n: sc.failuresCaught.toLocaleString("en-US"), l: "failures caught", t: sc.failuresCaught ? "text-[#B91C1C]" : "" },
            { n: sc.medianRecoveryMinutes === null ? "–" : span(sc.medianRecoveryMinutes * 60_000), l: "median time to recovery", t: "" },
            { n: sc.fullProofDays === null ? "–" : `${sc.fullProofDays}${sc.daysChecked ? ` of ${sc.daysChecked}` : ""}`, l: "days with full proof", t: "text-[#047857]" },
            { n: sc.proofUptimePct === null ? "–" : pct(sc.proofUptimePct), l: "uptime of proof", t: "" },
          ].map((k) => (
            <div key={k.l} className="rounded-2xl border border-[#E8E5DE] bg-white px-5 py-5">
              <p className={`text-[30px] font-bold leading-none tabular-nums ${k.t}`}>{k.n}</p>
              <p className="mt-2 text-[14px] text-[#64748B]">{k.l}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-[14px] text-[#64748B]">
          {sc.verified.toLocaleString("en-US")} verified
          {sc.notCertified > 0 && <span className="text-[#A35A00]"> · {sc.notCertified.toLocaleString("en-US")} not certified</span>}
          {r.month === now && " · this month so far"}
        </p>
        <details className="mt-2 text-[14px] text-[#64748B]">
          <summary className="cursor-pointer">How these are counted</summary>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>Runs checked: every verdict this month, including checks made when an expected run did not arrive.</li>
            <li>Median time to recovery: from each caught failure to the next verified run of the same workflow.</li>
            <li>Days with full proof: days (UTC) with at least one check, where every check was verified.</li>
            <li>Uptime of proof: from the first check this month until now (or the month&apos;s end), the share of time with no caught failure waiting for a verified run.</li>
            {sc.notes.map((n) => <li key={n}>{n}</li>)}
          </ul>
        </details>
      </section>

      {r.workflows.length === 0 ? (
        <p className="mt-10 rounded-2xl border border-[#E8E5DE] bg-white px-6 py-10 text-center text-[16px] text-[#64748B]">No runs were checked this month yet.</p>
      ) : (
        <section className="mt-10">
          <h2 className="text-[20px] font-bold">Workflows</h2>
          <div className="mt-4 overflow-hidden rounded-2xl border border-[#E8E5DE] bg-white">
            {r.workflows.map((w) => (
              <div key={w.name} className="flex flex-wrap items-center justify-between gap-3 border-b border-[#F1EFEA] px-5 py-4 last:border-b-0">
                <span className="font-semibold">{w.name}</span>
                <span className="text-[15px] text-[#475569]">
                  <span className="text-[#047857]">{w.proved} verified</span>
                  {w.disproved > 0 && <span className="text-[#B91C1C]"> · {w.disproved} caught</span>}
                  {w.inconclusive > 0 && <span className="text-[#A35A00]"> · {w.inconclusive} not certified</span>}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {r.problems.length > 0 && (
        <section className="mt-10">
          <h2 className="text-[20px] font-bold">Problems caught</h2>
          <ul className="mt-4 space-y-3">
            {r.problems.map((p, i) => (
              <li key={i} className="rounded-2xl border border-[#F5C9C9] bg-white px-5 py-4">
                <p className="text-[14px] text-[#64748B]">{when(p.at)} · {p.workflow}</p>
                <p className="mt-1 text-[16px]">{p.finding}</p>
                <p className="mt-2 text-[14px] text-[#475569]">
                  {p.fixed_at ? `Working again ${span(new Date(p.fixed_at).getTime() - new Date(p.at).getTime())} later.` : "Not yet confirmed fixed."}
                  {p.receipt_id && <> · <a href={`/receipts/${p.receipt_id}`} className="underline underline-offset-4">signed receipt</a></>}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {r.receipts.length > 0 && (
        <section className="mt-10">
          <h2 className="text-[20px] font-bold">Every check, with its receipt</h2>
          <div className="mt-4 max-h-[480px] overflow-y-auto rounded-2xl border border-[#E8E5DE] bg-white text-[14px]">
            {r.receipts.map((x, i) => (
              <div key={i} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-b border-[#F1EFEA] px-5 py-3 last:border-b-0 sm:grid-cols-[10rem_minmax(0,1fr)_8rem_6rem]">
                <span className="text-[#64748B] max-sm:col-span-2">{when(x.at)}</span>
                <span className="truncate">{x.workflow}{x.count !== null ? ` · ${x.count} items` : ""}</span>
                <span className={TONE[x.verdict]}>{VERDICT[x.verdict]}</span>
                <span className="text-right">{x.receipt_id ? <a href={`/receipts/${x.receipt_id}`} className="underline underline-offset-4">receipt</a> : <span className="text-[#94A3B8]">none</span>}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <footer className="mt-14 border-t border-[#E8E5DE] pt-6 text-[14px] leading-relaxed text-[#64748B]">
        <p>
          Each check was made from outside the workflow and judged independently. Every verdict carries a signed receipt: open one to see the evidence and its signature.
          Missing evidence is never counted as success; it shows here as &ldquo;not certified&rdquo;.
        </p>
        <p className="mt-3">Verified by <Link href="/" className="font-semibold text-[#0F172A]">Noticer</Link></p>
      </footer>
    </main>
  );
}
