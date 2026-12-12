"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, readTrial, supabase } from "./client";

export function LoginForm() {
  const [mode, setMode] = useState<"signup" | "signin">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState("/");
  const [hasTrial, setHasTrial] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("mode") === "signup") setMode("signup");
    const plan = p.get("plan");
    if (plan && /^(starter|pro|agency)$/.test(plan)) setNext(`/pricing?plan=${plan}`);
    const nx = p.get("next");
    const target = nx && /^\/(app(\/agency)?)?$/.test(nx) ? nx : null;
    if (target) setNext(target);
    else if (p.get("mode") === "signup") setNext("/app/agency");
    setHasTrial(Boolean(readTrial()));
    supabase().auth.getSession().then(({ data }) => {
      if (data.session) window.location.replace(target ?? "/");
    });
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError("");
    setBusy(true);
    if (mode === "signup") {
      const r = await api("/api/auth/signup", { body: { email, password }, auth: false });
      if (!r.ok) {
        setError(r.data.error ?? "The account could not be created.");
        setBusy(false);
        return;
      }
    }
    const { error: signInError } = await supabase().auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
    if (signInError) {
      setError(mode === "signin" ? "That email and password do not match an account." : "Your account was created, but signing in failed. Try signing in.");
      setBusy(false);
      return;
    }
    window.location.assign(next);
  };

  const field = "w-full rounded-xl border border-[#D2D2D7] bg-white px-4 py-3 text-[17px] text-[#1D1D1F] placeholder:text-[#86868B] focus:border-[#0071E3] focus:outline-none focus:ring-4 focus:ring-[#0071E3]/15";
  return (
    <div className="fixed inset-0 overflow-auto bg-[#F5F5F7] text-[#1D1D1F]" style={{ fontFamily: '-apple-system,BlinkMacSystemFont,"SF Pro Text","Segoe UI",system-ui,sans-serif', letterSpacing: "-.01em" }}>
      <main className="mx-auto flex min-h-full w-full max-w-[420px] flex-col justify-center gap-6 px-5 py-16">
        <a href="/" className="flex items-center gap-2 text-[19px] font-semibold text-[#1D1D1F]">
          <svg viewBox="0 0 26 26" width="24" height="24" aria-hidden="true"><rect width="26" height="26" rx="7" fill="#0071E3" /><path d="M7.5 13.4l3.6 3.6 7.4-7.8" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Noticer
        </a>
        <div>
          <h1 className="text-[34px] font-bold tracking-[-0.03em]">{mode === "signup" ? "Start free" : "Sign in"}</h1>
          <p className="mt-2 text-[17px] text-[#6E6E73]">
            {mode === "signup"
              ? next === "/app/agency"
                ? "Free for one client and 1,000 checks a month. No card. We help you add the step."
                : hasTrial
                ? "Your trial dashboard moves into your account and keeps running every hour."
                : "Free for one client and 1,000 checks a month. No card."
              : "Welcome back. Your notices are waiting."}
          </p>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4 rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(0,0,0,.06)]">
          <div>
            <label htmlFor="email" className="mb-1.5 block text-[13px] font-semibold text-[#6E6E73]">Email</label>
            <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} placeholder="you@agency.com" />
          </div>
          <div>
            <label htmlFor="password" className="mb-1.5 block text-[13px] font-semibold text-[#6E6E73]">Password</label>
            <input id="password" type="password" required minLength={8} maxLength={72} autoComplete={mode === "signup" ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} className={field} placeholder={mode === "signup" ? "At least 8 characters" : ""} />
          </div>
          {error && <p role="alert" className="rounded-xl bg-[#FF3B30]/10 px-3.5 py-2.5 text-[15px] text-[#C4271D]">{error}</p>}
          <button type="submit" disabled={busy} className="cursor-pointer rounded-full bg-[#0071E3] px-5 py-3 text-[17px] font-medium text-white transition-all hover:bg-[#0077ED] active:scale-[0.98] disabled:opacity-60">
            {busy ? "One moment…" : mode === "signup" ? "Create free account" : "Sign in"}
          </button>
        </form>
        <p className="text-[15px] text-[#6E6E73]">
          {mode === "signup" ? "Already have an account? " : "New to Noticer? "}
          <button type="button" onClick={() => { setMode(mode === "signup" ? "signin" : "signup"); setError(""); }} className="cursor-pointer font-medium text-[#0066CC] hover:underline">
            {mode === "signup" ? "Sign in" : "Start free"}
          </button>
        </p>
        <p className="text-[13px] text-[#86868B]">
          One free account per person. Use Noticer only on workflows and sites you run or are allowed to check. <Link href="/pricing" className="text-[#0066CC] hover:underline">Plans and pricing</Link>
        </p>
      </main>
    </div>
  );
}
