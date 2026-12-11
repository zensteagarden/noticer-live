"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, supabase } from "./client";
import { Logo } from "./Dashboard";

const TIERS = [
  { id: "free", name: "Free", price: 0, blurb: "See it work on your own site.", points: ["1 site", "5 watchers", "Checked every hour", "3,600 checks a month", "Signed receipt for every verdict"] },
  { id: "starter", name: "Starter", price: 19, blurb: "For one store or product.", points: ["1 site", "25 watchers", "Checked every 15 minutes", "25,000 checks a month", "Signed receipt for every verdict"] },
  { id: "pro", name: "Pro", price: 49, blurb: "For teams that ship often.", points: ["3 sites", "100 watchers", "Checked every 5 minutes", "100,000 checks a month", "Signed receipt for every verdict"], featured: true },
  { id: "agency", name: "Agency", price: 149, blurb: "For many client sites.", points: ["15 sites", "500 watchers", "Checked every 5 minutes", "500,000 checks a month", "Signed receipt for every verdict"] },
] as const;

export function Pricing() {
  const [signedIn, setSignedIn] = useState(false);
  const [current, setCurrent] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const auto = useRef(false);

  const checkout = useCallback(async (plan: string) => {
    setBusy(plan);
    setError("");
    const r = await api<{ url: string }>("/api/billing/checkout", { body: { plan } });
    if (r.ok && r.data.url) {
      window.location.assign(r.data.url);
      return;
    }
    setError(r.data.error ?? "Checkout could not be started.");
    setBusy("");
  }, []);

  useEffect(() => {
    (async () => {
      const { data } = await supabase().auth.getSession();
      if (!data.session) return;
      setSignedIn(true);
      const f = await api<{ plan: string }>("/api/watch/feed");
      if (f.ok) setCurrent(f.data.plan);
      // Came here from sign-up with a plan already chosen: go straight to checkout.
      const plan = new URLSearchParams(window.location.search).get("plan");
      if (plan && /^(starter|pro|agency)$/.test(plan) && !auto.current) {
        auto.current = true;
        void checkout(plan);
      }
    })();
  }, [checkout]);

  return (
    <main className="mx-auto w-full max-w-6xl px-5 py-10 sm:px-8 sm:py-14">
      <div className="flex items-center justify-between gap-4">
        <Logo />
        <Link href={signedIn ? "/app" : "/login"} className="text-[13px] font-semibold text-[#CBD5E1] underline underline-offset-4 hover:text-white">{signedIn ? "Your dashboard" : "Sign in"}</Link>
      </div>
      <h1 className="mt-12 max-w-2xl text-3xl font-extrabold tracking-[-0.02em] sm:text-4xl">Plans that pay for themselves the first time a silent failure is caught.</h1>
      <p className="mt-3 max-w-2xl text-[15px] text-[#CBD5E1]">Every plan checks what your site actually serves against what your systems report, and gives you a signed receipt for each verdict. Start free. Upgrade when you want more sites or faster checks.</p>
      {error && <p role="alert" className="mt-6 rounded-md border border-crimson/55 bg-crimson/10 px-4 py-3 text-[14px] text-[#FCA5A5]">{error}</p>}
      <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {TIERS.map((t) => {
          const isCurrent = current === t.id;
          const featured = "featured" in t && t.featured;
          return (
            <section key={t.id} className={`flex flex-col rounded-lg p-5 ${featured ? "border border-gold/70 bg-[#101a2e]" : "hairline-all bg-ribbon"}`}>
              <div className="flex items-center justify-between">
                <h2 className="text-[13px] font-extrabold uppercase tracking-[0.12em] text-[#CBD5E1]">{t.name}</h2>
                {featured && <span className="rounded border border-gold/50 bg-gold/10 px-1.5 py-0.5 text-[10px] font-extrabold tracking-[0.07em] text-gold">MOST POPULAR</span>}
              </div>
              <p className="tabular mt-3 text-[34px] font-bold tracking-[-0.02em]">${t.price}<span className="text-[14px] font-medium text-[#94A3B8]"> / month</span></p>
              <p className="mt-1 text-[13px] text-[#94A3B8]">{t.blurb}</p>
              <ul className="mt-5 flex flex-1 flex-col gap-2 text-[13.5px] text-[#E2E8F0]">
                {t.points.map((p) => (
                  <li key={p} className="flex gap-2"><span className="text-emerald" aria-hidden="true">✓</span>{p}</li>
                ))}
              </ul>
              <div className="mt-6">
                {isCurrent ? (
                  <span className="hairline-all block rounded-md px-4 py-2.5 text-center text-[13px] font-bold text-[#94A3B8]">Your current plan</span>
                ) : t.id === "free" ? (
                  <Link href={signedIn ? "/app" : "/login?mode=signup"} className="hairline-all block rounded-md bg-[#0F172A] px-4 py-2.5 text-center text-[13px] font-bold text-white hover:bg-[#1E293B]">{signedIn ? "Go to dashboard" : "Start free"}</Link>
                ) : signedIn ? (
                  <button type="button" disabled={Boolean(busy)} onClick={() => checkout(t.id)} className={`w-full cursor-pointer rounded-md px-4 py-2.5 text-[13px] font-bold transition-all disabled:opacity-60 ${featured ? "border border-gold bg-gold text-ink hover:bg-[#f0d070]" : "hairline-all bg-white text-ink hover:bg-[#E2E8F0]"}`}>
                    {busy === t.id ? "Opening checkout…" : `Get ${t.name}`}
                  </button>
                ) : (
                  <Link href={`/login?mode=signup&plan=${t.id}`} className={`block rounded-md px-4 py-2.5 text-center text-[13px] font-bold ${featured ? "border border-gold bg-gold text-ink hover:bg-[#f0d070]" : "hairline-all bg-white text-ink hover:bg-[#E2E8F0]"}`}>Get {t.name}</Link>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <p className="mt-8 text-[12.5px] text-[#64748B]">Payments are handled by Polar, our merchant of record, which also takes care of sales tax. Cancel any time from the Billing button in your dashboard.</p>
    </main>
  );
}
