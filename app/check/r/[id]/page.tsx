// A shared result, opened by its unguessable link. Only exists while its owner shares it.
// Shows the claim, verdict and evidence summary; never the screenshot or anything about the person.
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { ResultView } from "@/components/check/ResultView";
import { getJob, publicView } from "@/lib/checker/store";

type Params = Promise<{ id: string }>;

async function load(id: string) {
  try {
    const j = await getJob(id);
    if (!j || !j.shared || j.deleted_at || (j.status !== "done" && j.status !== "failed")) return null;
    return publicView(j);
  } catch {
    return undefined; // database unreachable
  }
}

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const c = await load(id);
  if (!c) return { title: "Result not available · Noticer Check", robots: { index: false, follow: false } };
  const title = `${c.verdict}: ${c.claim ?? "Claim check"}`.slice(0, 120);
  return {
    title: `${title} · Noticer Check`,
    description: (c.explanation ?? "").slice(0, 200),
    robots: { index: false, follow: false },
    openGraph: { title, description: (c.explanation ?? "").slice(0, 200), type: "article", siteName: "Noticer Check" },
  };
}

export default function SharedResult({ params }: { params: Params }) {
  return (
    <Suspense fallback={<p className="nck-p">Loading result.</p>}>
      <Body params={params} />
    </Suspense>
  );
}

async function Body({ params }: { params: Params }) {
  const { id } = await params;
  const c = await load(id);
  if (c === undefined) {
    return <p className="nck-p">This result could not be loaded right now. Please try again in a minute.</p>;
  }
  if (!c) {
    return (
      <>
        <h1 className="nck-claim">This result is not available.</h1>
        <p className="nck-p">It may be private, it may have been deleted by the person who ran it, or the link may be wrong.</p>
        <p className="nck-p">
          <Link href="/check">Check a claim yourself</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <p className="nck-fine" style={{ marginTop: 0 }}>
        A shared Noticer Check result. It applies only to the claim below, as checked on the date shown.
      </p>
      <ResultView c={c} shared />
      <div className="nck-actions">
        <Link href="/check" className="nck-btn is-primary" style={{ display: "grid", placeItems: "center", textDecoration: "none" }}>
          Check a claim yourself
        </Link>
      </div>
    </>
  );
}
