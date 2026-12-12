// A single run's public receipt, opened by its unguessable link (/r/<id>). Sent with the Slack
// alert and shared by the agency with its client. Shows only this run: never another client's
// runs, never how the kernel judges.
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ReceiptView } from "@/components/receipt/ReceiptView";
import { loadReceipt, safeLogo } from "@/lib/receipt/load";
import { headline, slipOf } from "@/lib/receipt/model";
import { SITE_URL } from "@/lib/watch/config";

type Params = Promise<{ id: string }>;
const HOST = SITE_URL.replace(/^https?:\/\//, "");

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const r = await loadReceipt(id);
  if (!r) return { title: "Receipt not found · Noticer", robots: { index: false, follow: false } };
  const s = slipOf(r);
  const title = headline(s);
  const description = `${s.workflow} for ${s.client}. ${s.said.label} ${s.said.value} ${s.said.unit}; ${s.found.label.toLowerCase()} ${s.found.value} ${s.found.unit}. Checked and signed by Noticer.`;
  const image = `${SITE_URL}/r/${id}/image`;
  return {
    title: `${title} · Noticer`,
    description,
    robots: { index: false, follow: false },
    openGraph: { title, description, url: `${SITE_URL}/r/${id}`, siteName: "Noticer", type: "article", images: [{ url: image, width: 1200, height: 630, alt: title }] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
  };
}

export default function ReceiptPage({ params }: { params: Params }) {
  return (
    <Suspense fallback={<main style={{ minHeight: "100vh", background: "#F2F2F7" }} />}>
      <Body params={params} />
    </Suspense>
  );
}

async function Body({ params }: { params: Params }) {
  const { id } = await params;
  const r = await loadReceipt(id);
  if (!r) notFound();
  return (
    <ReceiptView
      s={slipOf(r)}
      brand={r.brand?.name ?? null}
      logo={safeLogo(r.brand?.logo)}
      host={HOST}
      url={`${SITE_URL}/r/${id}`}
      fixId={r.fix_public_id}
    />
  );
}
