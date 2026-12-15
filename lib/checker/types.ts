// Shapes shared by the checker's server code and its pages. Nothing secret lives here.
import type { Verdict } from "./rules";

export interface CheckerConfig {
  paused: boolean;
  pause_message: string;
  per_ip_hour: number;
  per_ip_day: number;
  global_day: number;
  max_concurrent: number;
  max_upload_mb: number;
  daily_budget_usd: number;
  monthly_budget_usd: number;
  alert_at_percent: number;
  model: string;
  use_wikipedia: boolean;
  max_sources: number;
}

/** The private engine definition, loaded from the database at run time. Never sent to browsers. */
export interface Engine {
  version: string;
  rule_set_id: string;
  extract_prompt: string;
  compare_prompt: string;
  kernel_test: string;
}

export interface EvidenceItem {
  title: string;
  url: string;
  kind: "page" | "wikipedia";
  stance: "supports" | "contradicts" | "unclear";
  quotes: string[];
  fetched_at: string;
}

/** What a finished check says, as stored and as shown. */
export interface Outcome {
  verdict: Verdict;
  claim: string | null;
  other_claims: string[];
  explanation: string;
  evidence: EvidenceItem[];
  limitations: string[];
  receipt_id: string | null;
  receipt_signed: boolean;
  receipt: Record<string, unknown> | null;
  cost_usd: number;
  ai_tokens: number;
  error_code: string | null;
  status: "done" | "failed";
}

export type Stage = "received" | "reading" | "searching" | "comparing" | "sealing" | "done";

/** The browser-facing view of a check. Built only by publicView(). */
export interface PublicCheck {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  stage: Stage;
  verdict: Verdict | null;
  claim: string | null;
  other_claims: string[];
  explanation: string | null;
  evidence: EvidenceItem[];
  limitations: string[];
  receipt: { id: string; signed: boolean } | null;
  input_kind: "image" | "text" | "both";
  created_at: string;
  finished_at: string | null;
  shared: boolean;
  deleted: boolean;
}
