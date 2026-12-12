// An agency's public proof page, where the "Verified by Noticer" badge leads. Counts over the
// last 30 days only: never client names, workflow names or findings.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Logo, Shield } from "@/components/receipt/Slip";
import { loadAgency, safeLogo } from "@/lib/receipt/load";
import { fixLabel } from "@/lib/receipt/model";
import "./agency-proof.css";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const a = await loadAgency(id);
  const name = a?.name || "This agency";
  return {
    title: `${name} · Verified by Noticer`,
    description: `${name} has every automation it runs for clients checked independently by Noticer.`,
    robots: { index: false, follow: true },
  };
}

export default function AgencyProofPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<main className="ap" />}>
      <Body params={params} />
    </Suspense>
  );
}

async function Body({ params }: { params: Params }) {
  const { id } = await params;
  const a = await loadAgency(id);
  if (!a) notFound();
  const name = a.name || "This agency";
  const logo = safeLogo(a.logo);
  const rate = a.runs_30d > 0 ? Math.floor((a.proved_30d / a.runs_30d) * 1000) / 10 : null;
  const since = new Date(a.since).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  return (
    <main className="ap">
      <div className="ap-in">
        <header className="ap-ag">
          {logo ? <img src={logo} alt="" /> : <i>{name.charAt(0).toUpperCase()}</i>}
          <div><h1>{name}</h1><p>Using Noticer since {since}</p></div>
        </header>
        <div className="ap-seal"><Shield /><span><b>Verified by Noticer</b>Every automation this agency runs for its clients is checked where the work was meant to land, and each check is signed.</span></div>

        <h2>Last 30 days</h2>
        <div className="ap-grid">
          <div className="big"><b>{rate === null ? "–" : `${rate}%`}</b><span>{rate === null ? "No runs checked yet" : "of runs proved"}</span></div>
          <div><b>{a.runs_30d.toLocaleString("en-US")}</b><span>runs checked</span></div>
          <div><b>{a.caught_30d.toLocaleString("en-US")}</b><span>failures caught</span></div>
          <div><b>{a.fixed_30d.toLocaleString("en-US")}</b><span>caught and fixed</span></div>
          <div><b>{a.median_fix_minutes === null ? "–" : fixLabel(Math.max(1, a.median_fix_minutes))}</b><span>typical time to fix</span></div>
          <div><b>{a.clients.toLocaleString("en-US")}</b><span>clients covered</span></div>
        </div>
        <p className="ap-fine">
          A run is proved only when Noticer finds the result itself. Runs it can&apos;t confirm are never counted as passes. Client names and details are never shown here.
        </p>
        <footer className="ap-ft"><a href="/"><Logo />Noticer</a><span>Independent checks for automation agencies</span></footer>
      </div>
    </main>
  );
}
