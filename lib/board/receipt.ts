// Shared by the website and the scheduled feed: how a public receipt is put together.
// The HMAC signature itself is added inside the database, where the signing secret lives.
import { createHash } from "node:crypto";

export type Verdict = "PROVED" | "DISPROVED" | "INCONCLUSIVE";
export type SourceType = "flagship_cron" | "public_try_it";

/** Estimated compute cost of one check, in US dollars. */
export const COST_PER_CHECK_USD = 0.000017;

export interface ReceiptInput {
  source_type: SourceType;
  workflow_name: string;
  target_url: string;
  claimed_state: string;
  observed_state: string;
  reported_status: string;
  verdict: Verdict;
  cause_summary: string;
  latency_ms: number | null;
  /** Receipt issued by the private verification kernel, when it judged this check. */
  kernel_receipt_id: string | null;
  kernel_receipt_auth: string | null;
  rule_set: string;
}

/** JSON with keys sorted at every level, so the same receipt always hashes the same. */
export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}

/** The row handed to the database, which signs and stores it. */
export function buildReceiptRow(input: ReceiptInput) {
  const payload = {
    version: 1,
    issuer: "noticer",
    checked_at: new Date().toISOString(),
    estimated_cost_usd: COST_PER_CHECK_USD,
    fail_closed: true,
    ...input,
  };
  const receipt_hash = createHash("sha256").update(canonical(payload)).digest("hex");
  return {
    source_type: input.source_type,
    workflow_name: input.workflow_name,
    target_url: input.target_url,
    claimed_state: input.claimed_state,
    observed_state: input.observed_state,
    reported_status: input.reported_status,
    verdict: input.verdict,
    cause_summary: input.cause_summary,
    latency_ms: input.latency_ms,
    estimated_cost_usd: COST_PER_CHECK_USD,
    receipt_hash,
    raw_receipt_json: { payload, hash_alg: "SHA-256 over canonical JSON of payload" },
  };
}

export const RULES_HEAD = `import json
from solution import EVIDENCE

E = json.loads(EVIDENCE)
`;
