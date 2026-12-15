// Submit a claim to check: a screenshot, some text, or both. Answers at once with the check's id;
// the work continues on the server and the page follows its progress.
import { createHash } from "node:crypto";
import { after } from "next/server";
import { callModel, gatewayCredential, type ModelReply } from "@/lib/checker/ai";
import { pageSource, wikipediaSources } from "@/lib/checker/evidence";
import { REASON_TEXT, runCheck, type Submission } from "@/lib/checker/pipeline";
import { sniffImage } from "@/lib/checker/rules";
import { formTokenOk, ipHash, newOwnerToken, sha256 } from "@/lib/checker/session";
import { admit, audit, countEvent, finish, getEngine, setStage } from "@/lib/checker/store";
import type { Outcome } from "@/lib/checker/types";
import { json } from "@/lib/watch/api";
import { env } from "@/lib/watch/config";
import { kernelVerify, pythonModule } from "@/lib/watch/kernel";

export const maxDuration = 60;

/** Vercel refuses request bodies over 4.5 MB, so uploads stop at 4 MB (the page shrinks photos first). */
const HARD_MAX_BYTES = 4 * 1024 * 1024;
const RUN_DEADLINE_MS = 52_000;

const LIMIT_TEXT: Record<string, string> = {
  paused: "Checks are paused for a short while.",
  budget: "Today's free checks have all been used.",
  daily_limit: "Today's free checks have all been used.",
  ip_limit: "You have reached the free limit for now.",
  busy: "Lots of checks are running right now.",
  duplicate: "That check was already submitted.",
};

export async function POST(request: Request) {
  if (env("CHECKER_DISABLED") === "1") {
    return json({ error: "paused", message: "Checks are switched off for now. Please try again later." }, 503);
  }
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > HARD_MAX_BYTES + 64 * 1024) return json({ error: "too_large", message: "That file is too large. Use an image under 4 MB." }, 413);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ error: "bad_request", message: "That upload could not be read. Please try again." }, 400);
  }
  const field = (k: string) => (typeof form.get(k) === "string" ? String(form.get(k)) : "");

  // Simple bot checks: a hidden field people never fill, and a signed form token that must be a moment old.
  if (field("website") || !formTokenOk(field("t"))) {
    after(() => countEvent("bot_blocked").catch(() => {}));
    return json({ error: "refresh", message: "Please reload the page and try again." }, 400);
  }

  const note = field("note").replace(/\u0000/g, "").trim().slice(0, 1000);
  const idem = /^[A-Za-z0-9-]{16,64}$/.test(field("idem")) ? field("idem") : null;

  let image: Submission["image"] = null;
  const file = form.get("image");
  if (file && typeof file !== "string" && file.size > 0) {
    if (file.size > HARD_MAX_BYTES) return json({ error: "too_large", message: "That image is too large. Use one under 4 MB." }, 413);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const sniffed = sniffImage(bytes);
    if (!sniffed) {
      after(() => countEvent("upload_rejected").catch(() => {}));
      return json({ error: "bad_file", message: "That file is not a supported image. Use a PNG, JPEG, WebP or GIF screenshot." }, 415);
    }
    image = { bytes, type: sniffed.type };
  }
  if (!image && note.length < 8) {
    return json({ error: "empty", message: "Add a screenshot, or type the claim you want checked." }, 400);
  }

  const owner = newOwnerToken();
  let admitted;
  try {
    admitted = await admit(ipHash(request), idem, sha256(owner), {
      input_kind: image && note ? "both" : image ? "image" : "text",
      image_sha256: image ? createHash("sha256").update(image.bytes).digest("hex") : null,
      image_bytes: image ? image.bytes.length : null,
      image_type: image?.type ?? null,
      user_note: note || null,
      repeat: field("repeat") === "1",
    });
  } catch {
    return json({ error: "unavailable", message: "The checker is not available right now. Please try again in a few minutes." }, 503);
  }
  if ("error" in admitted) {
    const status = admitted.error === "paused" ? 503 : 429;
    return json({ error: admitted.error, message: admitted.message ?? LIMIT_TEXT[admitted.error] ?? "Please try again later.", retry_after: admitted.retry_after ?? null }, status);
  }
  if ("duplicate" in admitted) {
    // The same press of the button arrived twice. The first submission keeps running.
    return json({ id: admitted.public_id, duplicate: true }, 200);
  }

  const job = admitted;
  const credential = gatewayCredential(request.headers.get("x-vercel-oidc-token"));
  after(async () => {
    if (job.budget_warning) await budgetAlert(job.config.daily_budget_usd);
    const outcome = await withDeadline(
      (async () => {
        const engine = await getEngine().catch(() => null);
        return runCheck(
          { image, note },
          {
            engine,
            config: job.config,
            model: (system, user, maxTokens, timeoutMs): Promise<ModelReply> =>
              callModel({ credential, model: job.config.model, system, user, maxTokens, timeoutMs }),
            page: (url, terms, id) => pageSource(url, terms, id),
            wiki: (q, terms, first, max) => wikipediaSources(q, terms, first, max),
            kernel: (ruleSetId, evidenceJson, testCode) => kernelVerify(ruleSetId, pythonModule({ EVIDENCE: evidenceJson }), testCode),
            stage: (s) => setStage(job.id, s).then(() => undefined),
          },
        );
      })(),
      RUN_DEADLINE_MS,
    );
    image = null; // drop the screenshot from memory as soon as possible
    await finish(job.id, outcome).catch((e) => console.error("[checker] could not store outcome:", (e as Error).message));
  });

  return json({ id: job.public_id, token: owner }, 202);
}

async function withDeadline(p: Promise<Outcome>, ms: number): Promise<Outcome> {
  const timeout: Outcome = {
    verdict: "INCONCLUSIVE", claim: null, other_claims: [], explanation: "The check took too long, so no verdict was issued. Please try again.",
    evidence: [], limitations: [], receipt_id: null, receipt_signed: false, receipt: null, cost_usd: 0, ai_tokens: 0, error_code: "timeout", status: "failed",
  };
  const failed: Outcome = { ...timeout, explanation: REASON_TEXT.error, error_code: "error" };
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p.catch((e) => {
        console.error("[checker] run failed:", (e as Error).message);
        return failed;
      }),
      new Promise<Outcome>((r) => (t = setTimeout(() => r(timeout), ms))),
    ]);
  } finally {
    if (t) clearTimeout(t);
  }
}

async function budgetAlert(dailyBudget: number) {
  const url = env("CHECKER_ALERT_WEBHOOK");
  if (!url || !/^https:\/\//.test(url)) return;
  try {
    await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: `Noticer Check: today's AI spending has passed the warning level of the $${dailyBudget} daily budget. Checks stop automatically at the budget.` }),
      signal: AbortSignal.timeout(5000),
    });
  } catch {
    await audit("alert_failed", { kind: "budget_warning" }).catch(() => {});
  }
}
