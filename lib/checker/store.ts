// The checker's door into the database: secret-guarded functions only (see supabase/watch/007_checker.sql).
import "server-only";
import { rpc } from "@/lib/watch/db";
import type { CheckerConfig, Engine, Outcome, PublicCheck, Stage } from "./types";

export interface JobRow {
  id: string;
  public_id: string;
  status: PublicCheck["status"];
  stage: Stage;
  input_kind: PublicCheck["input_kind"];
  user_note: string | null;
  claim: string | null;
  other_claims: string[] | null;
  verdict: PublicCheck["verdict"];
  explanation: string | null;
  evidence: PublicCheck["evidence"] | null;
  limitations: string[] | null;
  receipt_id: string | null;
  receipt_signed: boolean;
  shared: boolean;
  created_at: string;
  finished_at: string | null;
  deleted_at: string | null;
  error_code: string | null;
  owner_hash?: string;
}

export type AdmitResult =
  | { public_id: string; id: string; config: CheckerConfig; budget_warning?: boolean }
  | { duplicate: true; public_id: string }
  | { error: "paused" | "budget" | "daily_limit" | "ip_limit" | "busy" | "duplicate"; retry_after?: number; message?: string };

export const admit = (ipHash: string, idem: string | null, ownerHash: string, meta: Record<string, unknown>) =>
  rpc<AdmitResult>("checker_admit", { p_ip_hash: ipHash, p_idem: idem, p_owner_hash: ownerHash, p_meta: meta });

export const setStage = (id: string, stage: Stage) => rpc("checker_job_update", { p_id: id, p_patch: { stage } });

export const finish = (id: string, o: Outcome) => rpc("checker_job_update", { p_id: id, p_patch: o });

export const getJob = (publicId: string) =>
  /^[A-Za-z0-9]{12}$/.test(publicId) ? rpc<JobRow | null>("checker_job_get", { p_public_id: publicId }) : Promise.resolve(null);

export const share = (publicId: string, ownerHash: string, shared: boolean) =>
  rpc<{ shared?: boolean; error?: string }>("checker_job_share", { p_public_id: publicId, p_owner_hash: ownerHash, p_shared: shared });

export const remove = (publicId: string, ownerHash: string) =>
  rpc<{ deleted?: boolean; error?: string }>("checker_job_delete", { p_public_id: publicId, p_owner_hash: ownerHash });

export const countEvent = (kind: string) => rpc("checker_event", { p_kind: kind });

export const getConfig = () => rpc<CheckerConfig>("checker_config_get");

export const setConfig = (patch: Partial<CheckerConfig>, actor: string) =>
  rpc<CheckerConfig>("checker_config_set", { p_patch: patch, p_actor: actor });

export const audit = (kind: string, detail: Record<string, unknown>) => rpc("checker_audit_add", { p_kind: kind, p_detail: detail });

let engineCache: { engine: Engine | null; at: number } | null = null;
/** The private engine (prompts and judgement test). Cached for a minute per server instance. */
export async function getEngine(): Promise<Engine | null> {
  if (engineCache && Date.now() - engineCache.at < 60_000) return engineCache.engine;
  const e = await rpc<Engine | null>("checker_engine_get");
  const ok = e && typeof e.extract_prompt === "string" && typeof e.compare_prompt === "string" && typeof e.kernel_test === "string";
  engineCache = { engine: ok ? e : null, at: Date.now() };
  return engineCache.engine;
}

/** Only what a browser may see about a check. Owner hash, network hash, cost and internal codes stay here. */
export function publicView(j: JobRow): PublicCheck {
  const deleted = Boolean(j.deleted_at);
  return {
    id: j.public_id,
    status: j.status,
    stage: j.stage,
    verdict: j.verdict,
    claim: deleted ? null : j.claim,
    other_claims: deleted ? [] : (j.other_claims ?? []),
    explanation: deleted ? null : j.explanation,
    evidence: deleted ? [] : (j.evidence ?? []),
    limitations: deleted ? [] : (j.limitations ?? []),
    receipt: j.receipt_id ? { id: j.receipt_id, signed: j.receipt_signed } : null,
    input_kind: j.input_kind,
    created_at: j.created_at,
    finished_at: j.finished_at,
    shared: j.shared,
    deleted,
  };
}
