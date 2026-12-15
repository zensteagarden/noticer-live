// One check, start to finish: read the submission, find the claim, gather independent sources,
// compare, then have the private Noticer engine re-check the evidence and seal the result.
//
// Every dependency is passed in, so the whole flow can be tested without a network. Any failure
// ends in INCONCLUSIVE with a plain reason; nothing here can invent a verdict.
import { parseJson, type ModelReply } from "./ai";
import { termsOf } from "./passages";
import { decide, redactPersonal, urlsIn, verifyCitations, type Citation, type Source, type Verdict } from "./rules";
import type { CheckerConfig, Engine, EvidenceItem, Outcome, Stage } from "./types";

type Part = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

export interface KernelVerdict {
  verdict: "PASS" | "FAIL";
  receiptId: string;
  signed: boolean;
  receiptRecord: Record<string, unknown>;
}

export interface Deps {
  engine: Engine | null;
  config: CheckerConfig;
  model: (system: string, user: Part[], maxTokens: number, timeoutMs: number) => Promise<ModelReply>;
  page: (url: string, terms: string[], id: string) => Promise<Source | null>;
  wiki: (queries: string[], terms: string[], firstId: number, max: number) => Promise<Source[]>;
  kernel: (ruleSetId: string, evidenceJson: string, testCode: string) => Promise<KernelVerdict>;
  stage: (s: Stage) => Promise<void>;
  now?: () => Date;
}

export interface Submission {
  image: { bytes: Uint8Array; type: string } | null;
  note: string;
}

interface Extracted {
  readable?: boolean;
  claims?: { claim?: string; key_terms?: string[]; search_queries?: string[]; urls?: string[] }[];
}
interface Compared {
  citations?: Citation[];
  explanation?: string;
  limitations?: string[];
}

export type Reason =
  | "unreadable" | "no_claim" | "no_sources" | "no_evidence" | "conflict"
  | "kernel_unavailable" | "kernel_disagreed" | "engine_missing" | "model_unavailable" | "error";

export const REASON_TEXT: Record<Reason, string> = {
  unreadable: "We could not read the screenshot clearly enough to find a claim in it.",
  no_claim: "We could not find a specific claim that can be checked in what you sent.",
  no_sources: "We could not reach any independent public source about this claim, so there was nothing to check it against.",
  no_evidence: "The independent sources we checked do not clearly confirm or contradict this claim.",
  conflict: "The independent sources we checked disagree with each other about this claim.",
  kernel_unavailable: "Noticer's verification engine could not be reached, so no verdict was issued. Please try again later.",
  kernel_disagreed: "Noticer's independent re-check did not confirm the evidence, so no verdict was issued.",
  engine_missing: "The checker is not fully set up yet, so no verdict was issued.",
  model_unavailable: "Our reading service was not available, so no verdict was issued. Please try again later.",
  error: "Something went wrong while checking, so no verdict was issued. Please try again.",
};

const clip = (s: unknown, n: number) => (typeof s === "string" ? s.replace(/\s+/g, " ").trim().slice(0, n) : "");
const strings = (a: unknown, max: number, len: number) =>
  Array.isArray(a) ? a.filter((x) => typeof x === "string" && x.trim()).map((x) => clip(x, len)).slice(0, max) : [];

export async function runCheck(sub: Submission, d: Deps): Promise<Outcome> {
  const now = d.now ?? (() => new Date());
  let cost = 0;
  let tokens = 0;
  const spend = (r: ModelReply) => {
    cost += r.costUsd;
    tokens += r.tokens;
  };
  const inconclusive = (reason: Reason, extra: Partial<Outcome> = {}, failed = false): Outcome => ({
    verdict: "INCONCLUSIVE",
    claim: null,
    other_claims: [],
    explanation: REASON_TEXT[reason],
    evidence: [],
    limitations: [],
    receipt_id: null,
    receipt_signed: false,
    receipt: null,
    cost_usd: cost,
    ai_tokens: tokens,
    error_code: failed || reason.startsWith("kernel") || reason === "engine_missing" || reason === "model_unavailable" || reason === "error" ? reason : null,
    status: failed ? "failed" : "done",
    ...extra,
  });

  if (!d.engine) return inconclusive("engine_missing", {}, true);
  const engine = d.engine;

  // 1. Read: find the claim(s). The screenshot is where the claim comes from, never proof of it.
  await d.stage("reading");
  const note = clip(sub.note, 1000);
  const parts: Part[] = [{ type: "text", text: note ? `What the person wants checked:\n${note}` : "The person did not add any text." }];
  if (sub.image) parts.push({ type: "image_url", image_url: { url: `data:${sub.image.type};base64,${Buffer.from(sub.image.bytes).toString("base64")}` } });
  let ex: Extracted | null;
  try {
    const r = await d.model(engine.extract_prompt, parts, 900, 20_000);
    spend(r);
    ex = parseJson<Extracted>(r.text);
  } catch {
    return inconclusive("model_unavailable", {}, true);
  }
  if (!ex) return inconclusive("error", {}, true);
  const claims = (ex.claims ?? []).filter((c) => c && typeof c.claim === "string" && c.claim.trim().length >= 8).slice(0, 4);
  if (!claims.length) return inconclusive(sub.image && ex.readable === false ? "unreadable" : "no_claim");
  const main = claims[0];
  const claim = redactPersonal(clip(main.claim, 500));
  const others = claims.slice(1).map((c) => redactPersonal(clip(c.claim, 300)));
  const keyTerms = strings(main.key_terms, 8, 60);
  const terms = termsOf(claim, keyTerms);
  const base = { claim, other_claims: others };

  // 2. Gather independent sources: pages the claim names, then encyclopedia articles.
  await d.stage("searching");
  const max = Math.max(1, Math.min(6, d.config.max_sources || 4));
  const urls = [...new Set([...strings(main.urls, 4, 500), ...urlsIn(note)])].filter((u) => /^https?:\/\//i.test(u) || /^[a-z0-9-]+(\.[a-z0-9-]+)+/i.test(u)).slice(0, Math.min(3, max));
  const pages = await Promise.allSettled(urls.map((u, i) => d.page(u, terms, `S${i + 1}`)));
  let sources: Source[] = pages.flatMap((p) => (p.status === "fulfilled" && p.value ? [p.value] : []));
  sources = sources.map((s, i) => ({ ...s, id: `S${i + 1}` }));
  if (d.config.use_wikipedia && sources.length < max) {
    const queries = strings(main.search_queries, 2, 120);
    if (queries.length) {
      try {
        sources.push(...(await d.wiki(queries, terms, sources.length + 1, Math.min(2, max - sources.length))));
      } catch {
        /* encyclopedia unreachable: carry on with what we have */
      }
    }
  }
  if (!sources.length) {
    return inconclusive("no_sources", { ...base, limitations: limitationsFor([], sub, now(), []) });
  }

  // 3. Compare the claim with what the sources actually say.
  await d.stage("comparing");
  const packed = sources.map((s) => `[${s.id}] ${s.title}\n${s.url}\n${s.text}`).join("\n\n---\n\n");
  let cmp: Compared | null;
  try {
    const r = await d.model(engine.compare_prompt, [{ type: "text", text: `CLAIM:\n${claim}\n\nSUBJECT: ${keyTerms.join(", ") || "(not given)"}\n\nSOURCES:\n${packed}` }], 1200, 20_000);
    spend(r);
    cmp = parseJson<Compared>(r.text);
  } catch {
    return inconclusive("model_unavailable", { ...base, evidence: summarise(sources, []) }, true);
  }
  if (!cmp) return inconclusive("error", { ...base, evidence: summarise(sources, []) }, true);
  const citations: Citation[] = (Array.isArray(cmp.citations) ? cmp.citations : [])
    .filter((c) => c && typeof c.quote === "string" && typeof c.source === "string")
    .map((c) => ({ source: c.source, stance: c.stance, quote: c.quote }));
  const checked = verifyCitations(citations, sources, keyTerms);
  const proposed = decide(checked);
  const evidence = summarise(sources, checked);
  const limitations = limitationsFor(sources, sub, now(), strings(cmp.limitations, 2, 220).map(redactPersonal));

  // 4. Seal: the private engine re-checks the same evidence on its own and signs a receipt.
  await d.stage("sealing");
  const payload = JSON.stringify({
    claim,
    key_terms: keyTerms,
    sources: sources.map((s) => ({ id: s.id, url: s.url, title: s.title, sha256: s.sha256, text: s.text })),
    citations: checked.map(({ source, stance, quote }) => ({ source, stance, quote })),
    proposed: proposed.verdict,
  });
  let k: KernelVerdict;
  try {
    k = await d.kernel(engine.rule_set_id, payload, engine.kernel_test);
  } catch {
    return inconclusive("kernel_unavailable", { ...base, evidence, limitations });
  }
  const receipt = { receipt_id: k.receiptId, receipt_signed: k.signed, receipt: k.receiptRecord };
  if (k.verdict !== "PASS") return inconclusive("kernel_disagreed", { ...base, evidence, limitations, ...receipt });

  const verdict: Verdict = proposed.verdict;
  const explanation =
    verdict === "INCONCLUSIVE"
      ? REASON_TEXT[proposed.reason === "conflict" ? "conflict" : "no_evidence"]
      : redactPersonal(clip(cmp.explanation, 700)) || (verdict === "PROVED" ? "Independent sources support this claim." : "Independent sources contradict this claim.");
  return {
    verdict,
    ...base,
    explanation,
    evidence,
    limitations,
    ...receipt,
    cost_usd: cost,
    ai_tokens: tokens,
    error_code: null,
    status: "done",
  };
}

function summarise(sources: Source[], checked: ReturnType<typeof verifyCitations>): EvidenceItem[] {
  return sources.map((s) => {
    const ok = checked.filter((c) => c.verified && c.source === s.id);
    const sup = ok.some((c) => c.stance === "supports");
    const con = ok.some((c) => c.stance === "contradicts");
    return {
      title: clip(s.title, 160) || s.url,
      url: s.url,
      kind: s.kind,
      stance: sup && !con ? "supports" : con && !sup ? "contradicts" : "unclear",
      quotes: ok.slice(0, 2).map((c) => clip(c.quote, 400)),
      fetched_at: s.fetchedAt,
    };
  });
}

function limitationsFor(sources: Source[], sub: Submission, at: Date, fromModel: string[]): string[] {
  const out = [
    sources.length
      ? `Checked against ${sources.length} public source${sources.length === 1 ? "" : "s"} read at ${at.toISOString().slice(0, 16).replace("T", " ")} UTC. Sources can change after this check.`
      : "No independent public source could be reached for this claim.",
    "This result covers only the claim exactly as written above, at the time of the check.",
  ];
  if (sub.image) out.push("The screenshot itself was not treated as evidence. Only the sources listed were.");
  if (sources.some((s) => s.kind === "wikipedia")) out.push("Encyclopedia articles can be incomplete or out of date.");
  return [...out, ...fromModel];
}
