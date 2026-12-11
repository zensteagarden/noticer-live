// Client for the Noticer gateway: POST $NOTICER_GATEWAY_URL/v1/verify
//
// Matches the real causal-engine-gateway contract (main.py, LiveExecutionRequest):
//   request  { target_path, source_code, test_code, schema_baseline_hash? }
//            auth: "Authorization: Bearer cek_..."
//   response { cycle_result: { status: "SETTLED" | "FAILED", ... },
//              workload_telemetry: { ast_valid, contract_failures_count, verified_hash },
//              receipt_id: <64 hex>, receipt_authentication, receipt, transparency_entry,
//              metering: { billed, remaining_credits, ... } }
// The gateway runs `source_code` + the pytest contract in `test_code` in its sandbox.
// We also send `ruleSetId` and `strictMode: true` so the rule set is named on every call.
//
// Never self-certify: the PASS/FAIL verdict below comes only from the gateway's answer.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "./env";

export type Verdict = "PASS" | "FAIL";

export interface VerifyRequest {
  ruleSetId: string;
  /** Python module the contract imports from (`from solution import ...`). */
  sourceCode: string;
  /** pytest contract: the rule set. */
  testCode: string;
  targetPath?: string;
}

export interface VerifyResult {
  verdict: Verdict;
  receiptId: string;
  cycleStatus: string;
  contractFailures: number | null;
  astValid: boolean | null;
  receiptAuthentication: string | null;
  remainingCredits: number | null;
  /** The full receipt record, stored in Supabase so it stays public after the run. */
  receiptRecord: {
    receipt_id: string;
    rule_set_id: string;
    verdict: Verdict;
    cycle_status: string;
    receipt_authentication: string | null;
    receipt: unknown;
    receipt_envelope: unknown;
    gateway_created_at: string | null;
  };
}

interface GatewayResponse {
  receipt_id?: unknown;
  created_at?: string;
  receipt?: unknown;
  receipt_envelope?: unknown;
  receipt_authentication?: string;
  cycle_result?: { status?: string };
  workload_telemetry?: { ast_valid?: unknown; contract_failures_count?: unknown };
  metering?: { remaining_credits?: number };
}

export class NoticerError extends Error {
  constructor(message: string, readonly httpStatus?: number) {
    super(message);
  }
}

/** Encode values as a tiny Python module. Base64 avoids every quoting problem. */
export function pythonModule(vars: Record<string, string>): string {
  const lines = ["import base64", ""];
  for (const [name, value] of Object.entries(vars)) {
    const b64 = Buffer.from(value, "utf8").toString("base64");
    lines.push(`${name} = base64.b64decode("${b64}").decode("utf-8")`);
  }
  return lines.join("\n") + "\n";
}

export function buildVerifyBody(req: VerifyRequest) {
  return {
    ruleSetId: req.ruleSetId,
    strictMode: true,
    target_path: req.targetPath ?? "solution.py",
    source_code: req.sourceCode,
    test_code: req.testCode,
  };
}

export function gatewayConfigured(): boolean {
  return Boolean(env("NOTICER_GATEWAY_URL") && env("NOTICER_API_KEY"));
}

export async function verify(req: VerifyRequest, keyOverride?: string): Promise<VerifyResult> {
  const base = env("NOTICER_GATEWAY_URL");
  const key = keyOverride ?? env("NOTICER_API_KEY");
  if (!base || !key) throw new NoticerError("NOTICER_GATEWAY_URL and NOTICER_API_KEY must be set");

  const body = buildVerifyBody(req);
  if (body.source_code.length > 200_000 || body.test_code.length > 200_000) {
    throw new NoticerError("Payload exceeds the gateway's 200,000 character limit");
  }

  const res = await fetch(`${base.replace(/\/+$/, "")}/v1/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  if (!res.ok) {
    // 401 bad key, 402 out of credits, 422 bad payload, 429 rate limited.
    throw new NoticerError(`Gateway answered HTTP ${res.status}: ${text.slice(0, 300)}`, res.status);
  }

  let data: GatewayResponse;
  try {
    data = JSON.parse(text);
  } catch {
    throw new NoticerError("Gateway answered with non-JSON");
  }

  const receiptId = data.receipt_id;
  if (typeof receiptId !== "string" || !/^[a-f0-9]{64}$/.test(receiptId)) {
    // Strict mode: no receipt, no verdict.
    throw new NoticerError("Gateway response has no valid receipt_id; refusing to record a verdict");
  }
  const cycleStatus = String(data.cycle_result?.status ?? "UNKNOWN");
  const failures = data.workload_telemetry?.contract_failures_count;

  // Strict: PASS only when the cycle settled AND zero contract failures were reported.
  const verdict: Verdict = cycleStatus === "SETTLED" && failures === 0 ? "PASS" : "FAIL";

  return {
    verdict,
    receiptId,
    cycleStatus,
    contractFailures: typeof failures === "number" ? failures : null,
    astValid: typeof data.workload_telemetry?.ast_valid === "boolean" ? data.workload_telemetry.ast_valid : null,
    receiptAuthentication: data.receipt_authentication ?? null,
    remainingCredits: data.metering?.remaining_credits ?? null,
    receiptRecord: {
      receipt_id: receiptId,
      rule_set_id: req.ruleSetId,
      verdict,
      cycle_status: cycleStatus,
      receipt_authentication: data.receipt_authentication ?? null,
      receipt: data.receipt ?? null,
      receipt_envelope: data.receipt_envelope ?? null,
      gateway_created_at: data.created_at ?? null,
    },
  };
}

/** Short printable preview of a request, for dry runs and logs. */
export function previewBody(req: VerifyRequest, max = 600): string {
  const body = buildVerifyBody(req);
  const clip = (s: string) => (s.length > max ? `${s.slice(0, max)}… [${s.length} chars total]` : s);
  return JSON.stringify({ ...body, source_code: clip(body.source_code), test_code: clip(body.test_code) }, null, 2);
}

/**
 * Dry-run helper: write the exact files the gateway would run (solution.py + test_solution.py)
 * so the rule set can be checked with `python -m pytest -q` before spending credits.
 */
export function savePayload(dir: string, name: string, req: VerifyRequest): string {
  const target = join(dir, name);
  mkdirSync(target, { recursive: true });
  const body = buildVerifyBody(req);
  writeFileSync(join(target, body.target_path), body.source_code);
  writeFileSync(join(target, `test_${body.target_path}`), body.test_code);
  writeFileSync(join(target, "request.json"), JSON.stringify(body, null, 2));
  return target;
}
