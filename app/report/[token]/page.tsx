// The monthly proof report an agency shares with its client. Opened by an unguessable link.
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { rpc } from "@/lib/watch/db";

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
  const { token } = await params;
  const sp = await searchParams;
  if (!/^[a-f0-9]{32}$/.test(token)) notFound();
  const now = new Date().toISOString().slice(0, 7);
  let asked = typeof sp.month === "string" && /^\d{4}-\d{2}$/.test(sp.month) ? sp.month : now;
  let r: Report | null = null;
  let brand: { name: string | null; logo: string | null } | null = null;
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
    [r, brand] = await Promise.all([
      rpc<Report | null>("watch_report", { p_token: token, p_month: `${asked}-01` }),
      rpc<{ name: string | null; logo: string | null } | null>("watch_report_brand", { p_token: token }).catch(() => null),
    ]);
  } catch {
    return <p className="mx-auto max-w-[820px] px-6 py-24 text-[#64748B]">This report could not be loaded just now. Please try again in a minute.</p>;
  }
  if (!r) notFound();

  const proved = r.workflows.reduce((a, w) => a + w.proved, 0);
  const caught = r.workflows.reduce((a, w) => a + w.disproved, 0);
  const unsure = r.workflows.reduce((a, w) => a + w.inconclusive, 0);
  const fixes = r.problems.filter((p) => p.fixed_at).map((p) => new Date(p.fixed_at!).getTime() - new Date(p.at).getTime()).sort((a, b) => a - b);
  const medianFix = fixes.length ? fixes[Math.floor(fixes.length / 2)] : null;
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

      <section className="mt-10 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { n: String(proved), l: "runs verified", t: "text-[#047857]" },
          { n: String(caught), l: "problems caught", t: caught ? "text-[#B91C1C]" : "" },
          { n: medianFix === null ? "–" : span(medianFix), l: "typical time to fix", t: "" },
          { n: String(unsure), l: "not certified", t: unsure ? "text-[#A35A00]" : "" },
        ].map((k) => (
          <div key={k.l} className="rounded-2xl border border-[#E8E5DE] bg-white px-5 py-5">
            <p className={`text-[30px] font-bold leading-none tabular-nums ${k.t}`}>{k.n}</p>
            <p className="mt-2 text-[14px] text-[#64748B]">{k.l}</p>
          </div>
        ))}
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
