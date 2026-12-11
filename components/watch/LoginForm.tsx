"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { api, readTrial, supabase } from "./client";
import { Logo } from "./Dashboard";

export function LoginForm() {
  const [mode, setMode] = useState<"signup" | "signin">("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [next, setNext] = useState("/app");
  const [hasTrial, setHasTrial] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("mode") === "signup") setMode("signup");
    const plan = p.get("plan");
    if (plan && /^(starter|pro|agency)$/.test(plan)) setNext(`/pricing?plan=${plan}`);
    const nx = p.get("next");
    const target = nx && /^\/app(\/agency)?$/.test(nx) ? nx : null;
    if (target) setNext(target);
    setHasTrial(Boolean(readTrial()));
    supabase().auth.getSession().then(({ data }) => {
      if (data.session) window.location.replace(target ?? "/app");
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

  const field = "hairline-all w-full rounded-md bg-[#0F172A] px-4 py-3 text-[14px] text-white placeholder:text-[#64748B] focus:border-gold focus:outline-none";
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-md flex-col justify-center gap-6 px-5 py-16">
      <Logo />
      <div>
        <h1 className="text-3xl font-extrabold tracking-[-0.02em]">{mode === "signup" ? "Create your free account" : "Sign in"}</h1>
        <p className="mt-2 text-[14px] text-[#CBD5E1]">
          {mode === "signup"
            ? next === "/app/agency"
              ? "Free for one client and three workflows. No card. We help you add the step."
              : hasTrial
              ? "Your trial dashboard moves into your account and keeps running every hour."
              : "One site, five watchers, checked every hour. Free, no card."
            : "Welcome back to your dashboard."}
        </p>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-3.5">
        <div>
          <label htmlFor="email" className="mb-1.5 block text-[12px] font-bold uppercase tracking-[0.08em] text-[#94A3B8]">Email</label>
          <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} placeholder="you@company.com" />
        </div>
        <div>
          <label htmlFor="password" className="mb-1.5 block text-[12px] font-bold uppercase tracking-[0.08em] text-[#94A3B8]">Password</label>
          <input id="password" type="password" required minLength={8} maxLength={72} autoComplete={mode === "signup" ? "new-password" : "current-password"} value={password} onChange={(e) => setPassword(e.target.value)} className={field} placeholder={mode === "signup" ? "At least 8 characters" : ""} />
        </div>
        {error && <p role="alert" className="rounded-md border border-crimson/55 bg-crimson/10 px-3.5 py-2.5 text-[13px] text-[#FCA5A5]">{error}</p>}
        <button type="submit" disabled={busy} className="cursor-pointer rounded-md border border-gold bg-gold px-5 py-3 text-[14px] font-bold text-ink transition-all hover:bg-[#f0d070] active:scale-[0.98] disabled:opacity-60">
          {busy ? "One moment…" : mode === "signup" ? "Create account" : "Sign in"}
        </button>
      </form>
      <p className="text-[13.5px] text-[#CBD5E1]">
        {mode === "signup" ? "Already have an account? " : "New to Noticer? "}
        <button type="button" onClick={() => { setMode(mode === "signup" ? "signin" : "signup"); setError(""); }} className="cursor-pointer font-semibold text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold">
          {mode === "signup" ? "Sign in" : "Create a free account"}
        </button>
      </p>
      <p className="text-[12px] text-[#64748B]">
        By creating an account you agree to use Noticer Watch only on sites you own or are allowed to check. <Link href="/pricing" className="underline underline-offset-4 hover:text-[#94A3B8]">Plans and pricing</Link>
      </p>
    </main>
  );
}
