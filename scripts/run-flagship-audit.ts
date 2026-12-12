// Flagship public audit: does each platform's status page agree with its live endpoint?
// Runs every 15 minutes in GitHub Actions. Pure HTTP, no browser.
//
// Fail closed, always:
//   - Anything that goes wrong on OUR side (timeout, DNS, network error, 429, an unexpected
//     answer we cannot interpret) is INCONCLUSIVE. It is never published as a failure.
//   - DISPROVED needs all of: the status page claims "operational"; the live endpoint gives a
//     clear failure (404/500/502/503) twice in a row; that endpoint has been seen healthy before;
//     and the private verification gateway judged the evidence.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildReceiptRow, RULES_HEAD, type ReceiptInput, type Verdict } from "../lib/board/receipt";
import { db, saveReceipt } from "../workers/lib/db";
import { DRY_RUN, argValue, env, log, USER_AGENT } from "../workers/lib/env";
import { NoticerError, pythonModule, verify } from "../workers/lib/noticer";

interface Target { name: string; status_url: string; live_url: string; expect: number[] }

const TIMEOUT_MS = 5000;
const CLEAR_FAILURES = new Set([404, 500, 502, 503]);
const RULE_SET = "noticer-board/status-vs-live/v1";
const RULES = `${RULES_HEAD}
def test_status_page_claim_matches_live_endpoint():
    # An "operational" claim is contradicted only by a confirmed, clear failure.
    assert not (E["claims_operational"] and E["live_clear_failure"])

def test_reported_trouble_is_real():
    # A reported incident is consistent only when the endpoint is actually failing.
    assert E["claims_operational"] or E["live_clear_failure"]
`;

type Probe = { ok: true; status: number; text: string; latencyMs: number } | { ok: false; reason: string };

async function probe(url: string): Promise<Probe> {
  const started = performance.now();
  try {
    const res = await fetch(url, { headers: { "user-agent": USER_AGENT, accept: "application/json, text/html;q=0.9, */*;q=0.5" }, redirect: "follow", signal: AbortSignal.timeout(TIMEOUT_MS) });
    const text = (await res.text()).slice(0, 1_000_000);
    return { ok: true, status: res.status, text, latencyMs: Math.round(performance.now() - started) };
  } catch (e) {
    const name = (e as Error).name;
    return { ok: false, reason: name === "TimeoutError" || name === "AbortError" ? "no answer within 5 seconds" : "connection or DNS error" };
  }
}

// One-run gateway keys; move to the next when one runs out of allowance.
const keys = [env("NOTICER_API_KEY"), ...(env("NOTICER_API_KEYS_EXTRA") ?? "").split(",")].filter((k): k is string => Boolean(k));
let keyIndex = 0;
async function judge(evidence: Record<string, unknown>) {
  while (keyIndex < keys.length) {
    try {
      return await verify({ ruleSetId: RULE_SET, sourceCode: pythonModule({ EVIDENCE: JSON.stringify(evidence) }), testCode: RULES }, keys[keyIndex]);
    } catch (e) {
      if (e instanceof NoticerError && (e.httpStatus === 402 || e.httpStatus === 429)) {
        keyIndex++;
        continue;
      }
      throw e;
    }
  }
  throw new NoticerError("no gateway allowance left for this run");
}

async function seenHealthyBefore(liveUrl: string): Promise<boolean> {
  const c = DRY_RUN ? null : db();
  if (!c) return false;
  // Healthy before = a proved run, or an endpoint that answered (even if it needed a key).
  const { data, error } = await c.from("verification_receipts").select("id").eq("source_type", "flagship_cron").eq("target_url", liveUrl)
    .or("verdict.eq.PROVED,observed_state.ilike.*key required*,observed_state.ilike.*Reachable*").limit(1);
  return !error && Boolean(data?.length);
}

async function audit(t: Target): Promise<ReceiptInput> {
  const host = new URL(t.status_url).hostname;
  const base = { source_type: "flagship_cron" as const, workflow_name: t.name, target_url: t.live_url, rule_set: RULE_SET, kernel_receipt_id: null, kernel_receipt_auth: null };
  const inconclusive = (claimed: string, observed: string, reported: string, cause: string, latency: number | null): ReceiptInput =>
    ({ ...base, claimed_state: claimed, observed_state: observed, reported_status: reported, verdict: "INCONCLUSIVE", cause_summary: cause, latency_ms: latency });

  // 1. What the status page claims.
  const s = await probe(t.status_url);
  let description = "", indicator = "";
  if (s.ok && s.status === 200) {
    try {
      const j = JSON.parse(s.text) as { status?: { indicator?: unknown; description?: unknown } };
      if (typeof j.status?.indicator === "string" && typeof j.status?.description === "string") {
        indicator = j.status.indicator;
        description = j.status.description;
      }
    } catch { /* handled below */ }
  }
  if (!description) {
    return inconclusive("Status page unreadable", "Not checked", "Unknown", `The status page at ${host} could not be read from our runner (${s.ok ? `HTTP ${s.status}` : s.reason}), so there is no claim to test.`, null);
  }
  const claimsOperational = indicator === "none";
  const claimed = `Statuspage: ${description}`;
  const reported = claimsOperational ? "Operational" : description;

  // 2. What the live endpoint actually does.
  let live = await probe(t.live_url);
  if (!live.ok) return inconclusive(claimed, "No answer from our runner", reported, `Our runner got ${live.reason} from the live endpoint. That is a problem on our side of the wire, not proof of an outage.`, null);
  const up = t.expect.includes(live.status);
  let clearFailure = !up && CLEAR_FAILURES.has(live.status);
  if (!up && !clearFailure) {
    return inconclusive(claimed, `HTTP ${live.status}`, reported, `The live endpoint answered HTTP ${live.status}, which is neither its normal answer nor a clear failure${live.status === 429 ? " (we were rate-limited)" : ""}. Nothing is concluded.`, live.latencyMs);
  }
  if (clearFailure) {
    // Confirm before saying anything: same failure twice, and a healthy baseline on record.
    await new Promise((r) => setTimeout(r, 3000));
    const again = await probe(t.live_url);
    if (!again.ok || !CLEAR_FAILURES.has(again.status)) return inconclusive(claimed, `HTTP ${live.status}, then ${again.ok ? `HTTP ${again.status}` : "no answer"}`, reported, "The failure did not repeat on a second look, so it is not reported as one.", live.latencyMs);
    if (!(await seenHealthyBefore(t.live_url))) return inconclusive(claimed, `HTTP ${again.status}`, reported, "This endpoint has not yet been seen healthy by our runner, so a failing answer may be our own configuration. Nothing is concluded.", again.latencyMs);
    live = again;
    clearFailure = true;
  }
  if (!live.ok) throw new Error("unreachable");

  // 3. The private gateway judges the evidence. No judgement, no verdict.
  let k;
  try {
    k = await judge({ claims_operational: claimsOperational, status_indicator: indicator, live_status: live.status, live_clear_failure: clearFailure, expected_statuses: t.expect });
  } catch (e) {
    log(`${t.name}: gateway did not judge (${e instanceof NoticerError ? e.httpStatus ?? "error" : "error"})`);
    return inconclusive(claimed, `HTTP ${live.status}`, reported, "The verification gateway did not return a judgement, so nothing was certified.", live.latencyMs);
  }
  if (!DRY_RUN) await saveReceipt(k.receiptRecord).catch(() => undefined);

  const observed = clearFailure ? `HTTP ${live.status} on ${new URL(t.live_url).pathname}` : `HTTP ${live.status}${[400, 401, 403].includes(live.status) ? " (up, key required)" : " OK"}`;
  let verdict: Verdict, cause: string;
  const keyRequired = !clearFailure && [400, 401, 403].includes(live.status);
  if (k.verdict === "PASS" && keyRequired) {
    // Answering "key required" only shows the server is up, not that the service works.
    return { ...base, claimed_state: claimed, observed_state: `Reachable, can't confirm status (HTTP ${live.status})`, reported_status: reported, verdict: "INCONCLUSIVE",
      cause_summary: "The endpoint answered but needs a key, so Noticer can see it is reachable but cannot confirm the service is working. Missing evidence is never counted as a pass.",
      latency_ms: live.latencyMs, kernel_receipt_id: k.receiptId, kernel_receipt_auth: k.receiptAuthentication };
  } else if (k.verdict === "PASS") {
    verdict = "PROVED";
    cause = claimsOperational ? "The status page says operational and the live endpoint answers normally." : "The status page reports trouble and the live endpoint is failing, so the page is telling the truth.";
  } else if (claimsOperational && clearFailure) {
    verdict = "DISPROVED";
    cause = `The status page says "${description}" while the live endpoint returned HTTP ${live.status} twice in a row.`;
  } else {
    // The page reports an incident but this endpoint is fine: one endpoint cannot contradict that.
    verdict = "INCONCLUSIVE";
    cause = `The status page reports "${description}" while this endpoint answers normally. One endpoint cannot prove or disprove a wider incident.`;
  }
  return { ...base, claimed_state: claimed, observed_state: observed, reported_status: reported, verdict, cause_summary: cause, latency_ms: live.latencyMs, kernel_receipt_id: k.receiptId, kernel_receipt_auth: k.receiptAuthentication };
}

async function main() {
  const file = JSON.parse(readFileSync(join(process.cwd(), "config", "flagship-targets.json"), "utf8")) as { targets: Target[] };
  const only = argValue("only");
  const targets = file.targets.filter((t) => !only || t.name.toLowerCase().includes(only.toLowerCase()));
  const tally: Record<Verdict, number> = { PROVED: 0, DISPROVED: 0, INCONCLUSIVE: 0 };
  let stored = 0;

  const queue = [...targets];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let t = queue.shift(); t; t = queue.shift()) {
      let input: ReceiptInput;
      try {
        input = await audit(t);
      } catch (e) {
        log(`${t.name}: skipped (${(e as Error).message.slice(0, 120)})`);
        continue;
      }
      tally[input.verdict]++;
      const row = buildReceiptRow(input);
      if (DRY_RUN) {
        log(`[dry-run] ${t.name}: ${input.verdict} | ${input.claimed_state} | ${input.observed_state}`);
        continue;
      }
      const { error } = await db()!.rpc("noticer_board_record_service", { p_row: row });
      if (error) log(`${t.name}: could not store receipt (${error.message.slice(0, 120)})`);
      else stored++;
      log(`${t.name}: ${input.verdict}`);
    }
  }));
  log(`Done. ${targets.length} targets: ${tally.PROVED} proved, ${tally.DISPROVED} disproved, ${tally.INCONCLUSIVE} inconclusive. ${stored} receipts stored.`);
  if (!DRY_RUN && targets.length && stored === 0) process.exit(1);
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
