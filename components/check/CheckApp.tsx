"use client";
// The public checker: SUBMIT -> CHECK -> RESULT on one screen.
// The browser only ever talks to this site's own /api/check routes. It never sees keys, prompts
// or the verification engine; it gets back the public result and nothing else.
import { useCallback, useEffect, useRef, useState } from "react";
import type { PublicCheck, Stage } from "@/lib/checker/types";
import { ResultView } from "./ResultView";

type Phase = "idle" | "sending" | "working" | "done";

const STEPS: { key: Stage; label: string }[] = [
  { key: "received", label: "Submission received" },
  { key: "reading", label: "Reading the claim" },
  { key: "searching", label: "Finding independent sources" },
  { key: "comparing", label: "Comparing the claim with the sources" },
  { key: "sealing", label: "Sealing the result with Noticer" },
];
const ORDER: Stage[] = ["received", "reading", "searching", "comparing", "sealing", "done"];

const MAX_SIDE = 2000;

function beacon(kind: string) {
  try {
    const body = JSON.stringify({ kind });
    if (!navigator.sendBeacon?.("/api/check/event", new Blob([body], { type: "application/json" }))) {
      fetch("/api/check/event", { method: "POST", body, keepalive: true }).catch(() => {});
    }
  } catch {
    /* counting is best-effort */
  }
}

function waitText(seconds: number | null | undefined) {
  if (!seconds || seconds <= 0) return "";
  if (seconds < 90) return ` Try again in about ${Math.ceil(seconds)} seconds.`;
  if (seconds < 5400) return ` Try again in about ${Math.ceil(seconds / 60)} minutes.`;
  return ` Try again in about ${Math.round(seconds / 3600)} hours.`;
}

/** Shrink large photos and re-encode them, which also strips location and camera metadata. */
async function prepareImage(file: File, maxBytes: number): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  try {
    for (const [side, quality] of [[MAX_SIDE, 0.9], [1600, 0.82], [1280, 0.75]] as const) {
      const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) break;
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", quality));
      if (blob && blob.size <= maxBytes) return blob;
    }
  } finally {
    bitmap.close?.();
  }
  throw new Error("too_large");
}

export function CheckApp() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [file, setFile] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [note, setNote] = useState("");
  const [over, setOver] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [problem, setProblem] = useState<{ title: string; detail?: string } | null>(null);
  const [check, setCheck] = useState<PublicCheck | null>(null);
  const [stage, setStage] = useState<Stage>("received");
  const [toast, setToast] = useState("");
  const [busyAction, setBusyAction] = useState(false);
  const [deleted, setDeleted] = useState(false);
  const [offline, setOffline] = useState(false);

  const formToken = useRef<string>("");
  const maxMb = useRef(4);
  const job = useRef<{ id: string; token: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const abandonedSent = useRef(false);
  const inFlight = useRef(false); // blocks a second press before the page has redrawn

  const loadSession = useCallback(async () => {
    try {
      const r = await fetch("/api/check/session", { cache: "no-store" });
      const s = (await r.json()) as { t: string; paused: boolean; message: string | null; max_upload_mb: number };
      formToken.current = s.t;
      maxMb.current = s.max_upload_mb || 4;
      if (s.paused) setProblem({ title: "Checks are paused for now.", detail: s.message ?? undefined });
    } catch {
      /* the submit will explain */
    }
  }, []);

  const poll = useCallback(async (id: string, token: string) => {
    let delay = 1200;
    for (;;) {
      if (job.current?.id !== id) return;
      try {
        const r = await fetch(`/api/check/${id}`, { headers: { "x-check-token": token }, cache: "no-store" });
        if (r.status === 404) {
          sessionStorage.removeItem("nck_current");
          setProblem({ title: "This check could not be found.", detail: "It may have been deleted. Start a new one below." });
          inFlight.current = false;
          setPhase("idle");
          return;
        }
        if (r.ok) {
          setOffline(false);
          const { check: c } = (await r.json()) as { check: PublicCheck };
          setStage(c.stage);
          if (c.status === "done" || c.status === "failed") {
            setCheck(c);
            setPhase("done");
            sessionStorage.removeItem("nck_current");
            requestAnimationFrame(() => resultRef.current?.focus());
            return;
          }
          delay = 1500;
        } else {
          setOffline(true);
          delay = Math.min(delay * 1.5, 8000);
        }
      } catch {
        setOffline(true);
        delay = Math.min(delay * 1.5, 8000);
      }
      await new Promise((r) => setTimeout(r, delay));
    }
  }, []);

  // First load: get a form token, count the visit, and pick up a check still running in this tab.
  useEffect(() => {
    const t = setTimeout(() => startUp(), 0);
    return () => clearTimeout(t);
    function startUp() {
    loadSession();
    beacon("visit");
    if (localStorage.getItem("nck_seen")) beacon("repeat_visit");
    const saved = sessionStorage.getItem("nck_current");
    if (saved) {
      try {
        const s = JSON.parse(saved) as { id: string; token: string; note?: string; preview?: string };
        job.current = { id: s.id, token: s.token };
        setNote(s.note ?? "");
        if (s.preview) setPreview(s.preview);
        setPhase("working");
        poll(s.id, s.token);
      } catch {
        sessionStorage.removeItem("nck_current");
      }
    }
    }
  }, [loadSession, poll]);

  const accept = useCallback(async (f: File | null | undefined) => {
    if (!f) return;
    setProblem(null);
    beacon("upload_attempt");
    if (!f.type.startsWith("image/") || f.type === "image/svg+xml") {
      beacon("upload_rejected");
      setProblem({ title: "That file is not a picture.", detail: "Use a screenshot or photo (PNG, JPEG, WebP, GIF or HEIC)." });
      return;
    }
    if (f.size > 30 * 1024 * 1024) {
      beacon("upload_rejected");
      setProblem({ title: "That file is too large.", detail: "Use an image under 30 MB." });
      return;
    }
    setPreparing(true);
    try {
      const blob = await prepareImage(f, maxMb.current * 1024 * 1024);
      setFile(blob);
      setFileName(f.name || "Pasted screenshot");
      setPreview((old) => {
        if (old?.startsWith("blob:")) URL.revokeObjectURL(old);
        return URL.createObjectURL(blob);
      });
    } catch {
      beacon("upload_rejected");
      setProblem({ title: "That image could not be used.", detail: "Try a different screenshot, or type the claim instead." });
    } finally {
      setPreparing(false);
    }
  }, []);

  // Paste from the clipboard anywhere on the page.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (phase !== "idle") return;
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.kind === "file" && i.type.startsWith("image/"));
      if (item) {
        e.preventDefault();
        accept(item.getAsFile());
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [phase, accept]);

  // Count a submission that was prepared but never sent.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && phase === "idle" && (file || note.trim()) && !abandonedSent.current) {
        abandonedSent.current = true;
        beacon("abandoned");
      }
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, [phase, file, note]);

  const clearFile = () => {
    setFile(null);
    setFileName("");
    setPreview((old) => {
      if (old?.startsWith("blob:")) URL.revokeObjectURL(old);
      return null;
    });
    if (inputRef.current) inputRef.current.value = "";
  };

  async function submit(retried = false) {
    if (!retried && (phase !== "idle" || inFlight.current)) return;
    setProblem(null);
    if (!file && note.trim().length < 8) {
      setProblem({ title: "Nothing to check yet.", detail: "Add a screenshot, or type the claim you want checked." });
      return;
    }
    inFlight.current = true;
    setPhase("sending");
    const fd = new FormData();
    if (file) fd.append("image", file, "screenshot.jpg");
    fd.append("note", note.trim());
    fd.append("t", formToken.current);
    fd.append("idem", crypto.randomUUID());
    fd.append("website", "");
    if (localStorage.getItem("nck_seen")) fd.append("repeat", "1");
    try {
      const r = await fetch("/api/check", { method: "POST", body: fd });
      const data = (await r.json().catch(() => ({}))) as { id?: string; token?: string; error?: string; message?: string; retry_after?: number };
      if (data.error === "refresh" && !retried) {
        await loadSession();
        await new Promise((res) => setTimeout(res, 1600));
        return submit(true);
      }
      if (!r.ok || !data.id || !data.token) {
        inFlight.current = false;
        setPhase("idle");
        setProblem({ title: data.message ?? "The check could not start.", detail: `${waitText(data.retry_after).trim()} Your screenshot and text are still here.`.trim() });
        loadSession();
        return;
      }
      localStorage.setItem("nck_seen", "1");
      const tokens = JSON.parse(localStorage.getItem("nck_tokens") || "{}") as Record<string, string>;
      tokens[data.id] = data.token;
      localStorage.setItem("nck_tokens", JSON.stringify(Object.fromEntries(Object.entries(tokens).slice(-50))));
      job.current = { id: data.id, token: data.token };
      let keepPreview: string | undefined;
      if (file && file.size < 1_200_000) {
        keepPreview = await new Promise<string>((res) => {
          const fr = new FileReader();
          fr.onload = () => res(String(fr.result));
          fr.readAsDataURL(file);
        });
      }
      try {
        sessionStorage.setItem("nck_current", JSON.stringify({ id: data.id, token: data.token, note: note.trim(), preview: keepPreview }));
      } catch {
        sessionStorage.setItem("nck_current", JSON.stringify({ id: data.id, token: data.token, note: note.trim() }));
      }
      setStage("received");
      setPhase("working");
      poll(data.id, data.token);
    } catch {
      inFlight.current = false;
      setPhase("idle");
      setProblem({ title: "The check could not be sent.", detail: "Check your connection and press CHECK CLAIM again. Your screenshot and text are still here." });
    }
  }

  async function shareLink() {
    if (!check || !job.current) return;
    setBusyAction(true);
    setToast("");
    try {
      const r = await fetch(`/api/check/${check.id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json", "x-check-token": job.current.token },
        body: JSON.stringify({ shared: true }),
      });
      if (!r.ok) throw new Error();
      setCheck({ ...check, shared: true });
      const url = `${location.origin}/check/r/${check.id}`;
      if (navigator.share && matchMedia("(pointer: coarse)").matches) {
        await navigator.share({ title: `${check.verdict}: ${check.claim ?? "Claim check"}`, url }).catch(() => {});
        setToast("Share link ready.");
      } else {
        await navigator.clipboard.writeText(url);
        setToast("Link copied. It shows the result, never your screenshot.");
      }
      beacon("share_copied");
    } catch {
      setToast("Could not create the link. Please try again.");
    } finally {
      setBusyAction(false);
    }
  }

  async function unshare() {
    if (!check || !job.current) return;
    setBusyAction(true);
    const r = await fetch(`/api/check/${check.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json", "x-check-token": job.current.token },
      body: JSON.stringify({ shared: false }),
    }).catch(() => null);
    setBusyAction(false);
    if (r?.ok) {
      setCheck({ ...check, shared: false });
      setToast("Sharing turned off. The link no longer works.");
    } else setToast("Could not turn sharing off. Please try again.");
  }

  async function removeIt() {
    if (!check || !job.current) return;
    setBusyAction(true);
    const r = await fetch(`/api/check/${check.id}`, { method: "DELETE", headers: { "x-check-token": job.current.token } }).catch(() => null);
    setBusyAction(false);
    if (r?.ok) {
      setDeleted(true);
      setToast("");
    } else setToast("Could not delete right now. Please try again.");
  }

  function again() {
    job.current = null;
    inFlight.current = false;
    setCheck(null);
    setDeleted(false);
    setToast("");
    setNote("");
    clearFile();
    setStage("received");
    setPhase("idle");
    abandonedSent.current = false;
    loadSession();
    window.scrollTo({ top: 0 });
  }

  const locked = phase !== "idle";
  const stageIndex = ORDER.indexOf(stage);

  return (
    <>
      {phase !== "done" && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
          aria-busy={locked}
          noValidate
        >
          <div
            className={`nck-frame${over ? " is-over" : ""}`}
            onDragOver={(e) => {
              if (locked) return;
              e.preventDefault();
              setOver(true);
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              if (!locked) accept(e.dataTransfer.files?.[0]);
            }}
          >
            <span className="nck-corners" aria-hidden="true" />
            <button
              type="button"
              className="nck-drop"
              onClick={() => !locked && inputRef.current?.click()}
              disabled={locked}
              aria-describedby="nck-drop-help"
            >
              {preview ? (
                <>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img className="nck-preview" src={preview} alt="Your screenshot" />
                  {locked && <span className="nck-scan" aria-hidden="true" />}
                </>
              ) : (
                <>
                  <span className="nck-drop-title">{preparing ? "Preparing your image" : "Add a screenshot"}</span>
                  <span className="nck-drop-sub" id="nck-drop-help">
                    Drop it here, paste it, or tap to choose from your photos.
                  </span>
                </>
              )}
            </button>
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              className="nck-sr"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => accept(e.target.files?.[0])}
            />
          </div>
          {preview && !locked && (
            <div className="nck-filebar">
              <span>{fileName}</span>
              <button type="button" className="nck-link" onClick={clearFile}>
                Remove
              </button>
            </div>
          )}

          <label className="nck-label" htmlFor="nck-note">
            What should we check? <span className="nck-hint">Optional</span>
          </label>
          <textarea
            id="nck-note"
            className="nck-text"
            value={note}
            onChange={(e) => setNote(e.target.value.slice(0, 1000))}
            readOnly={locked}
            maxLength={1000}
            placeholder="For example: Is this price really what the company charges? Or paste the claim itself."
          />
          <input className="nck-hp" type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" defaultValue="" />

          {!locked && (
            <button type="submit" className="nck-go" disabled={preparing}>
              CHECK CLAIM
            </button>
          )}

          {problem && (
            <div className="nck-alert" role="alert">
              <strong>{problem.title}</strong>
              {problem.detail}
            </div>
          )}

          {!locked && (
            <p className="nck-fine">
              Free, no account. Your screenshot is read once and not stored. <a href="/check/privacy">Privacy</a>
            </p>
          )}

          {locked && (
            <div>
              <ol className="nck-steps" aria-label="Progress">
                {STEPS.map((s, i) => {
                  const state = phase === "sending" ? (i === 0 ? "now" : "todo") : i < stageIndex ? "done" : i === stageIndex ? "now" : "todo";
                  return (
                    <li key={s.key} data-state={state} aria-current={state === "now" ? "step" : undefined}>
                      <span className="nck-dot" aria-hidden="true" />
                      <span>
                        {s.label}
                        <span className="nck-sr">{state === "done" ? ", done" : state === "now" ? ", in progress" : ", waiting"}</span>
                      </span>
                    </li>
                  );
                })}
              </ol>
              <p className="nck-fine" role="status" aria-live="polite">
                {offline
                  ? "Reconnecting. Your check keeps running on our side."
                  : phase === "sending"
                    ? "Sending your submission."
                    : `${STEPS.find((s) => s.key === stage)?.label ?? "Working"}. This usually takes 10 to 30 seconds.`}
              </p>
            </div>
          )}
        </form>
      )}

      {phase === "done" && check && (
        <div ref={resultRef} tabIndex={-1} style={{ outline: "none" }}>
          {deleted ? (
            <div className="nck-result">
              <h2 className="nck-claim">Deleted.</h2>
              <p className="nck-p">
                Your claim, the result and the evidence summary for check <span className="nck-id">{check.id}</span> are gone. Only an anonymous
                count remains. Any share link has stopped working.
              </p>
              <div className="nck-actions">
                <button type="button" className="nck-btn is-primary" onClick={again}>
                  Check another claim
                </button>
              </div>
            </div>
          ) : (
            <>
              <ResultView c={check} />
              {(preview || note) && (
                <details className="nck-sec">
                  <summary className="nck-h2" style={{ cursor: "pointer" }}>
                    What you submitted
                  </summary>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  {preview && <img className="nck-preview" src={preview} alt="Your screenshot" style={{ maxHeight: "16rem", margin: "0.75rem 0" }} />}
                  {note && <p className="nck-p">{note}</p>}
                  <p className="nck-fine">This stays on your device. It is not part of the shared result.</p>
                </details>
              )}
              <div className="nck-actions">
                {check.shared ? (
                  <button type="button" className="nck-btn" onClick={shareLink} disabled={busyAction}>
                    Copy share link
                  </button>
                ) : (
                  <button type="button" className="nck-btn" onClick={shareLink} disabled={busyAction}>
                    Share result
                  </button>
                )}
                <button type="button" className="nck-btn is-primary" onClick={again}>
                  Check another claim
                </button>
                {check.shared && (
                  <button type="button" className="nck-btn" onClick={unshare} disabled={busyAction}>
                    Stop sharing
                  </button>
                )}
                <button type="button" className="nck-btn" onClick={removeIt} disabled={busyAction}>
                  Delete my submission
                </button>
              </div>
              <p className="nck-toast" role="status" aria-live="polite">
                {toast}
              </p>
            </>
          )}
        </div>
      )}
    </>
  );
}
