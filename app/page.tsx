import Link from "next/link";
import { Suspense } from "react";
import { loadQuietEdits, loadScoreboard, receiptUrl, type QuietEditEvent, type ScoreboardRun } from "@/lib/data";
import { CTA_LINK } from "@/lib/site";

type Tab = "scoreboard" | "quiet-edits";

const utc = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC", hour12: false,
});
const fmt = (iso: string) => `${utc.format(new Date(iso))} UTC`;

type SearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

export default function Page({ searchParams }: { searchParams: SearchParams }) {
  const ctaIsPlaceholder = !/^https?:\/\//.test(CTA_LINK);

  return (
    <main className="mx-auto w-full max-w-5xl px-5 py-12 sm:px-8 sm:py-16">
      <header className="border-b border-slate-200 pb-8">
        <h1 className="text-3xl font-semibold tracking-tight text-black sm:text-4xl">Noticer Live</h1>
        <p className="mt-3 text-base text-slate-600">
          Public silent failures and quiet edits, deterministically verified.
        </p>
        <p className="mt-4 text-sm text-slate-500">
          Put this gate on your own workflows{" "}
          <span aria-hidden="true">-&gt;</span>{" "}
          {ctaIsPlaceholder ? (
            <span className="font-mono text-slate-900">{CTA_LINK}</span>
          ) : (
            <a href={CTA_LINK} className="text-slate-900 underline underline-offset-4 hover:text-black">
              {CTA_LINK.replace(/^https?:\/\//, "")}
            </a>
          )}
        </p>
      </header>

      <Suspense fallback={<p className="mt-8 text-sm text-slate-400">Loading…</p>}>
        <Feeds searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Feeds({ searchParams }: { searchParams: SearchParams }) {
  const tab: Tab = (await searchParams).tab === "quiet-edits" ? "quiet-edits" : "scoreboard";
  return (
    <>
      <nav aria-label="Feeds" className="mt-8 flex gap-6 border-b border-slate-200 text-sm">
        <TabLink href="/" active={tab === "scoreboard"}>API Scoreboard</TabLink>
        <TabLink href="/?tab=quiet-edits" active={tab === "quiet-edits"}>Quiet Edits</TabLink>
      </nav>
      <section className="mt-8">{tab === "scoreboard" ? <Scoreboard /> : <QuietEdits />}</section>
    </>
  );
}

function TabLink({ href, active, children }: { href: string; active: boolean; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={`-mb-px border-b-2 pb-3 font-medium ${
        active ? "border-black text-black" : "border-transparent text-slate-500 hover:text-slate-900"
      }`}
    >
      {children}
    </Link>
  );
}

function Pill({ status }: { status: "PASS" | "FAIL" }) {
  const pass = status === "PASS";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold tracking-wide ${
        pass ? "border-green-200 bg-green-50 text-green-800" : "border-red-200 bg-red-50 text-red-800"
      }`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${pass ? "bg-green-600" : "bg-red-600"}`} />
      {status}
    </span>
  );
}

function Receipt({ id }: { id: string | null }) {
  if (!id) return <span className="text-slate-400">none</span>;
  const short = id.length > 16 ? `${id.slice(0, 12)}…` : id;
  const url = receiptUrl(id);
  return url ? (
    <a href={url} title={id} className="font-mono text-xs text-slate-700 underline underline-offset-4 hover:text-black">
      {short}
    </a>
  ) : (
    <span title={id} className="font-mono text-xs text-slate-700">{short}</span>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="border border-slate-200 px-4 py-10 text-center text-sm text-slate-500">{children}</p>;
}

const COLS = "grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-[minmax(0,2.2fr)_minmax(0,1.6fr)_4.5rem_5.5rem_5rem_7.5rem] sm:items-center";

async function Scoreboard() {
  const { rows, problem } = await loadScoreboard();
  if (problem) return <Empty>{problem}</Empty>;
  if (!rows.length) return <Empty>No checks recorded yet. The first run will appear here within 6 hours.</Empty>;

  return (
    <div role="table" aria-label="API scoreboard" className="border border-slate-200 text-sm">
      <div role="row" className={`${COLS} hidden border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs font-medium uppercase tracking-wider text-slate-500 sm:grid`}>
        <span role="columnheader">Provider</span>
        <span role="columnheader">Last checked</span>
        <span role="columnheader">HTTP</span>
        <span role="columnheader">Verdict</span>
        <span role="columnheader">Latency</span>
        <span role="columnheader">Receipt</span>
      </div>
      {rows.map((r) => (
        <ScoreRow key={r.id} run={r} />
      ))}
    </div>
  );
}

function ScoreRow({ run }: { run: ScoreboardRun }) {
  const cells = (
    <div role="row" className={`${COLS} px-4 py-3.5`}>
      <span role="cell" className="col-span-2 min-w-0 sm:col-span-1">
        <span className="block truncate font-medium text-black">{run.provider}</span>
        <span className="block truncate font-mono text-xs text-slate-500">{run.endpoint}</span>
      </span>
      <span role="cell" className="text-slate-600">{fmt(run.checked_at)}</span>
      <span role="cell" className="font-mono text-slate-700">{run.http_status ?? "n/a"}</span>
      <span role="cell"><Pill status={run.noticer_status} /></span>
      <span role="cell" className="font-mono text-slate-700">{run.latency_ms != null ? `${run.latency_ms} ms` : "n/a"}</span>
      <span role="cell"><Receipt id={run.receipt_id} /></span>
    </div>
  );

  if (run.noticer_status !== "FAIL") {
    return <div className="border-b border-slate-200 last:border-b-0">{cells}</div>;
  }
  return (
    <details className="group border-b border-slate-200 last:border-b-0">
      <summary className="cursor-pointer hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-black">
        {cells}
        <span className="block px-4 pb-3 text-xs text-red-700 group-open:hidden">Show drift diff</span>
        <span className="hidden px-4 pb-3 text-xs text-red-700 group-open:block">Hide drift diff</span>
      </summary>
      <pre className="overflow-x-auto border-t border-slate-200 bg-slate-50 px-4 py-4 font-mono text-xs leading-relaxed text-slate-800">
        {JSON.stringify(run.drift_diff ?? { note: "No diff recorded." }, null, 2)}
      </pre>
    </details>
  );
}

async function QuietEdits() {
  const { rows, problem } = await loadQuietEdits();
  if (problem) return <Empty>{problem}</Empty>;
  if (!rows.length) return <Empty>No quiet edits verified yet. Pages are checked once a day.</Empty>;

  return (
    <ol className="divide-y divide-slate-200 border-y border-slate-200">
      {rows.map((e: QuietEditEvent) => (
        <li key={e.id} className="py-7">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h2 className="text-lg font-semibold text-black">{e.company}</h2>
            <span className="rounded-full border border-slate-300 px-2 py-0.5 text-xs font-medium uppercase tracking-wide text-slate-600">
              {e.page_type === "tos" ? "TOS" : "Pricing"}
            </span>
            <time dateTime={e.detected_at} className="text-sm text-slate-500">{fmt(e.detected_at)}</time>
          </div>
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-2">
            <div className="border border-slate-200 border-l-2 border-l-red-500 px-4 py-3">
              <dt className="text-xs font-medium uppercase tracking-wider text-red-700">Before</dt>
              <dd className="mt-1.5 leading-relaxed text-slate-800">{e.before_excerpt}</dd>
            </div>
            <div className="border border-slate-200 border-l-2 border-l-green-600 px-4 py-3">
              <dt className="text-xs font-medium uppercase tracking-wider text-green-700">After</dt>
              <dd className="mt-1.5 leading-relaxed text-slate-800">{e.after_excerpt}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-slate-500">
            Receipt <Receipt id={e.receipt_id} />
          </p>
        </li>
      ))}
    </ol>
  );
}
