import type { Metadata } from "next";
import Link from "next/link";
import { OfferNotice } from "@/components/agency/OfferNotice";

export const metadata: Metadata = {
  title: "Noticer for automation agencies · Prove your automations worked",
  description: "Your workflow says \"success\". Noticer checks the place the work was meant to land, and tells you in minutes when the two disagree.",
};

const PILOT = "/login?mode=signup&next=/app/agency";

export default function AgenciesPage() {
  return (
    <div className="board-page min-h-screen bg-[#F8F7F4] text-[#0F172A]">
      <header className="mx-auto flex w-full max-w-[720px] items-center justify-between px-6 py-6">
        <Link href="/" className="text-[18px] font-extrabold tracking-[0.04em]">NOTICER</Link>
        <Link href="/login?next=/app/agency" className="text-[15px] text-[#475569] hover:text-[#0F172A]">Sign in</Link>
      </header>

      <main className="mx-auto w-full max-w-[720px] px-6 pb-24 pt-10 sm:pt-16">
        <OfferNotice />
        <h1 className="text-[36px] font-extrabold leading-[1.1] tracking-[-0.02em] sm:text-[48px]">Prove your automations worked. Before your client asks.</h1>
        <p className="mt-5 text-[18px] leading-relaxed text-[#475569] sm:text-[20px]">
          Your workflow says &ldquo;success&rdquo;. Noticer checks the place the work was meant to land, and tells you in minutes when the two disagree.
        </p>
        <Link href={PILOT} className="mt-8 inline-block rounded-full bg-[#0F172A] px-7 py-4 text-[17px] font-semibold text-white hover:bg-[#1E293B]">
          Start a free pilot on one workflow
        </Link>

        <section className="mt-20">
          <h2 className="text-[22px] font-bold">How it works</h2>
          <ol className="mt-6 space-y-6">
            {[
              "Add one step to the end of a client workflow. It tells Noticer what the run claims: “14 leads added”, “invoice 2291 sent”.",
              "Noticer checks three things on every run: it arrived on time, the result is in its normal range, and where the result can be read from outside, reality matches the claim.",
              "You see every result in your dashboard and monthly report the moment it lands. Your client gets a monthly proof report with your logo: runs verified, problems caught, time to fix.",
            ].map((t, i) => (
              <li key={i} className="flex gap-4">
                <span aria-hidden className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-[#D9D4C7] bg-white text-[15px] font-semibold">{i + 1}</span>
                <p className="pt-0.5 text-[17px] leading-relaxed text-[#334155]">{t}</p>
              </li>
            ))}
          </ol>
        </section>

        <section className="mt-16">
          <h2 className="text-[22px] font-bold">Why it is different from a monitor</h2>
          <p className="mt-3 text-[17px] leading-relaxed text-[#334155]">
            Monitors tell you a workflow ran. Noticer tells you it worked, and signs each verdict so your client can check it without taking your word for it. Missing evidence is never counted as success.
          </p>
        </section>

        <section className="mt-16">
          <h2 className="text-[22px] font-bold">What we never see</h2>
          <p className="mt-3 text-[17px] leading-relaxed text-[#334155]">
            Counts and record ids only. No names, emails or message contents. No access to your n8n, Make or Zapier account.
          </p>
        </section>

        <section className="mt-16 rounded-2xl border border-[#E8E5DE] bg-white p-7 sm:p-8">
          <h2 className="text-[22px] font-bold">Founding agencies: first 10 only</h2>
          <p className="mt-3 text-[17px] leading-relaxed text-[#334155]">
            A full year of the Agency plan (15 clients, 150 workflows, white-label reports) for $199. Normally $99 a month. We set up your first workflow for you.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
            <Link href={PILOT} className="rounded-full bg-[#0F172A] px-6 py-3.5 text-[16px] font-semibold text-white hover:bg-[#1E293B]">
              Start a free pilot on one workflow
            </Link>
            <a href="/api/billing/founding" className="text-[15px] font-medium text-[#334155] underline underline-offset-4 hover:text-[#0F172A]">
              Or take a founding place for $199
            </a>
          </div>
        </section>

        <p className="mt-16 text-[16px] leading-relaxed text-[#64748B]">
          Built by one person who got tired of systems saying &ldquo;200 OK&rdquo; when nothing happened. Reply to any email and you reach him.
        </p>
      </main>
    </div>
  );
}
