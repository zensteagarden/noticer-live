"use client";
// The no-account trial: paste an address, watch real verdicts arrive, then sign up to keep it.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, clearTrial, readTrial, saveTrial, supabase, type Feed, type WatchEventRow } from "./client";
import { Dashboard, HeaderButton, Logo, type PendingRow } from "./Dashboard";
import { UrlForm } from "./UrlForm";

type Phase = "boot" | "need-url" | "discovering" | "running" | "done" | "error";
const sameSite = (a: string, b: string) => a.replace(/^https?:\/\//, "").replace(/\/+$/, "").toLowerCase() === b.replace(/^https?:\/\//, "").replace(/\/+$/, "").toLowerCase();

export function TrialRunner() {
  const [phase, setPhase] = useState<Phase>("boot");
  const [error, setError] = useState("");
  const [host, setHost] = useState("");
  const [events, setEvents] = useState<WatchEventRow[]>([]);
  const [pending, setPending] = useState<PendingRow[]>([]);
  const [planting, setPlanting] = useState(false);
  const trial = useRef<{ token: string; siteId: string } | null>(null);
  const started = useRef(false);

  const runWatchers = useCallback(async (siteId: string, token: string, watchers: PendingRow[]) => {
    setPhase("running");
    setPending(watchers);
    for (const w of watchers) {
      const r = await api<{ event: WatchEventRow }>("/api/watch/run", { body: { siteId, watcherId: w.id }, trial: token, auth: false });
      setPending((p) => p.filter((x) => x.id !== w.id));
      if (r.ok && r.data.event) setEvents((e) => [r.data.event, ...e]);
      else if (r.status === 410 || r.status === 404) {
        setError(r.data.error ?? "This trial has ended.");
        break;
      }
    }
    setPending([]);
    setPhase("done");
  }, []);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    (async () => {
      const { data } = await supabase().auth.getSession();
      const wanted = new URLSearchParams(window.location.search).get("url")?.trim() ?? "";
      if (data.session) {
        // Signed-in people watch from their own dashboard.
        window.location.replace(wanted ? `/app?add=${encodeURIComponent(wanted)}` : "/app");
        return;
      }
      const stored = readTrial();
      if (stored && (!wanted || sameSite(stored.url, wanted))) {
        const f = await api<Feed>("/api/watch/feed", { trial: stored.token, auth: false });
        if (f.ok && f.data.sites.length) {
          trial.current = { token: stored.token, siteId: stored.siteId };
          setHost(f.data.sites[0].host);
          setEvents(f.data.events);
          setPhase("done");
          return;
        }
        clearTrial();
      }
      if (!wanted) {
        setPhase("need-url");
        return;
      }
      setPhase("discovering");
      setHost(wanted.replace(/^https?:\/\//, "").split("/")[0]);
      const s = await api<{ trial: string; site: { id: string; url: string; host: string }; watchers: PendingRow[] }>("/api/watch/start", { body: { url: wanted }, auth: false });
      if (!s.ok) {
        setError(s.data.error ?? "That address could not be watched.");
        setPhase("error");
        return;
      }
      trial.current = { token: s.data.trial, siteId: s.data.site.id };
      saveTrial({ token: s.data.trial, siteId: s.data.site.id, url: wanted });
      setHost(s.data.site.host);
      await runWatchers(s.data.site.id, s.data.trial, s.data.watchers);
    })();
  }, [runWatchers]);

  const plant = async () => {
    if (!trial.current || planting) return;
    setPlanting(true);
    const r = await api<{ event: WatchEventRow }>("/api/watch/run", { body: { siteId: trial.current.siteId, planted: true }, trial: trial.current.token, auth: false });
    if (r.ok && r.data.event) setEvents((e) => [r.data.event, ...e]);
    setPlanting(false);
  };

  if (phase === "boot") return <div className="min-h-screen bg-stage" />;

  if (phase === "need-url" || phase === "error") {
    return (
      <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-center gap-6 px-5 py-16">
        <Logo />
        <h1 className="text-3xl font-extrabold tracking-[-0.02em]">Watch your own site</h1>
        {phase === "error" ? (
          <p role="alert" className="rounded-md border border-crimson/55 bg-crimson/10 px-4 py-3 text-[14px] text-[#FCA5A5]">{error}</p>
        ) : (
          <p className="text-[15px] text-[#CBD5E1]">Enter a website or API address. You will see real verdicts in about a minute. No account needed.</p>
        )}
        <UrlFormReload />
      </main>
    );
  }

  const day = Date.now() - 86_400_000;
  const recent = events.filter((e) => new Date(e.created_at).getTime() > day);
  const lat = recent.map((e) => e.latency_ms ?? 0).filter(Boolean).sort((a, b) => a - b);
  const failures = recent.filter((e) => e.verdict === "DISPROVED").length;
  const busy = phase === "discovering" || phase === "running";

  return (
    <Dashboard
      subject={host || "your site"}
      live={busy}
      events={events}
      pending={phase === "discovering" ? [{ id: "discover", workflow: "Discovering", target: `reading ${host}` }] : pending}
      kpis={{ verified: recent.length, failures, latencyMs: lat.length ? lat[Math.floor(lat.length / 2)] : null }}
      usage={{ label: "Free trial", value: "24h", note: "sign up to keep it running" }}
      emptyText="Reading your site…"
      actions={
        <>
          <HeaderButton tone="danger" onClick={plant} disabled={planting || !trial.current || busy}>
            {planting ? "Running…" : "Run a test failure"}
          </HeaderButton>
          <Link href="/login?mode=signup" className="inline-flex items-center rounded-md border border-gold bg-gold px-3 py-1.5 text-[12px] font-bold text-ink transition-all hover:bg-[#f0d070]">
            Sign up free
          </Link>
        </>
      }
      banner={
        <div className="hairline-b flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-2 bg-[#141a12] px-5 py-2.5 sm:px-6" role="status">
          <p className="text-[13px] text-[#E2E8F0]">
            {error
              ? error
              : busy
                ? `Checking ${host} right now. Each verdict is judged by the Noticer kernel and comes with a signed receipt.`
                : failures
                  ? `${failures} thing${failures === 1 ? "" : "s"} on ${host} did not match what your server reported. Select a red row to see the proof.`
                  : `These are real verdicts on ${host}. Create a free account to keep them running every hour.`}
          </p>
          {!busy && (
            <Link href="/login?mode=signup" className="text-[13px] font-bold text-gold underline decoration-gold/40 underline-offset-4 hover:decoration-gold">
              Keep watching {host} for free
            </Link>
          )}
        </div>
      }
    />
  );
}

/** Same field, but a full page load so the trial starts cleanly for the new address. */
function UrlFormReload() {
  useEffect(() => {
    clearTrial();
  }, []);
  return (
    <div
      onSubmitCapture={(e) => {
        const input = (e.target as HTMLFormElement).querySelector("input");
        const v = input?.value.trim();
        if (v && /[a-z0-9-]+\.[a-z]{2,}/i.test(v)) {
          e.preventDefault();
          e.stopPropagation();
          window.location.assign(`/watch?url=${encodeURIComponent(v)}`);
        }
      }}
    >
      <UrlForm autoFocus />
    </div>
  );
}
