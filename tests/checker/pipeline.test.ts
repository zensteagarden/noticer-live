// The whole check flow with fake services: no network, no database, no AI.
// When CHECKER_KERNEL_TEST points at the private judgement test, every case is also judged by
// that real Python test (the same code the private kernel runs), so the public rules and the
// private engine are proven to agree.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, writeFileSync, copyFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ModelReply } from "../../lib/checker/ai";
import { runCheck, type Deps, type KernelVerdict } from "../../lib/checker/pipeline";
import type { Source } from "../../lib/checker/rules";
import type { CheckerConfig, Engine, Stage } from "../../lib/checker/types";

const KERNEL_TEST = process.env.CHECKER_KERNEL_TEST;
const engine: Engine = { version: "test", rule_set_id: "noticer-check/v1", extract_prompt: "EXTRACT", compare_prompt: "COMPARE", kernel_test: "TEST" };
const config: CheckerConfig = {
  paused: false, pause_message: "", per_ip_hour: 5, per_ip_day: 15, global_day: 300, max_concurrent: 4, max_upload_mb: 4,
  daily_budget_usd: 0.5, monthly_budget_usd: 4.5, alert_at_percent: 80, model: "test/model", use_wikipedia: true, max_sources: 4,
};
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const source = (id: string, title: string, url: string, text: string, kind: Source["kind"] = "page"): Source => ({ id, title, url, text, kind, sha256: sha(text), fetchedAt: "2026-12-15T12:00:00Z" });

const reply = (o: unknown): ModelReply => ({ text: "```json\n" + JSON.stringify(o) + "\n```", costUsd: 0.0002, tokens: 900 });

/** Runs the private Python judgement test on the evidence, like the kernel would. */
function pythonKernel(evidenceJson: string): KernelVerdict {
  const dir = mkdtempSync(join(tmpdir(), "nck-"));
  writeFileSync(join(dir, "solution.py"), `EVIDENCE = ${JSON.stringify(evidenceJson)}\n`);
  copyFileSync(KERNEL_TEST!, join(dir, "test_kernel.py"));
  try {
    execFileSync("python3", ["-I", "-m", "pytest", "-q", "-p", "no:cacheprovider", "test_kernel.py"], { cwd: dir, stdio: "pipe", env: { ...process.env, PYTHONPATH: dir } });
    return { verdict: "PASS", receiptId: "a".repeat(64), signed: true, receiptRecord: { test: true } };
  } catch {
    return { verdict: "FAIL", receiptId: "b".repeat(64), signed: true, receiptRecord: { test: true } };
  }
}

function deps(over: Partial<Deps> & { extract?: unknown; compare?: unknown; pages?: Record<string, Source | null>; wikis?: Source[] }): { d: Deps; stages: Stage[]; payloads: string[] } {
  const stages: Stage[] = [];
  const payloads: string[] = [];
  const d: Deps = {
    engine,
    config,
    model: async (system) => reply(system === "EXTRACT" ? over.extract : over.compare),
    page: async (url, _t, id) => {
      const s = over.pages?.[url];
      return s ? { ...s, id } : null;
    },
    wiki: async (_q, _t, first) => (over.wikis ?? []).map((s, i) => ({ ...s, id: `S${first + i}` })),
    kernel: async (_r, json) => {
      payloads.push(json);
      return KERNEL_TEST ? pythonKernel(json) : { verdict: "PASS", receiptId: "c".repeat(64), signed: false, receiptRecord: {} };
    },
    stage: async (s) => {
      stages.push(s);
    },
    now: () => new Date("2026-12-15T12:00:00Z"),
    ...over,
  };
  return { d, stages, payloads };
}

const PRICE_PAGE = source("S1", "Plans and pricing | StreamCo", "https://streamco.example/plans", "Choose a plan. Standard: $17.99 a month. Watch on 2 devices at a time. Premium: $24.99 a month.");
const IMG = { bytes: new Uint8Array([1, 2, 3]), type: "image/png" };
const claimAbout = (claim: string, urls: string[] = ["https://streamco.example/plans"]) => ({ readable: true, claims: [{ claim, key_terms: ["Standard"], search_queries: ["StreamCo"], urls }] });

test("PROVED only when an independent source really says the same thing", async () => {
  const { d, stages } = deps({
    extract: claimAbout("StreamCo's Standard plan costs $17.99 a month."),
    compare: { citations: [{ source: "S1", stance: "supports", quote: "Standard: $17.99 a month." }], explanation: "StreamCo's own pricing page lists Standard at $17.99 a month.", limitations: [] },
    pages: { "https://streamco.example/plans": PRICE_PAGE },
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "PROVED");
  assert.equal(o.evidence[0].stance, "supports");
  assert.deepEqual(stages, ["reading", "searching", "comparing", "sealing"]);
  assert.ok(o.receipt_id);
  assert.ok(o.limitations.some((l) => /screenshot itself was not treated as evidence/i.test(l)));
  assert.ok(o.cost_usd > 0);
});

test("DISPROVED needs a source that really says something different", async () => {
  const { d } = deps({
    extract: claimAbout("StreamCo's Standard plan costs $9.99 a month."),
    compare: { citations: [{ source: "S1", stance: "contradicts", quote: "Standard: $17.99 a month." }], explanation: "The pricing page lists Standard at $17.99, not $9.99.", limitations: [] },
    pages: { "https://streamco.example/plans": PRICE_PAGE },
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "DISPROVED");
  assert.equal(o.evidence[0].stance, "contradicts");
});

test("the screenshot alone is never proof: no sources means INCONCLUSIVE", async () => {
  const { d, payloads } = deps({
    extract: claimAbout("Our app has 10 million happy users.", []),
    compare: { citations: [], explanation: "x" },
    pages: {},
    wikis: [],
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE");
  assert.match(o.explanation, /could not reach any independent public source/);
  assert.equal(payloads.length, 0, "nothing to seal");
});

test("missing evidence never becomes PROVED, even if the model says so", async () => {
  const { d } = deps({
    extract: claimAbout("StreamCo's Standard plan includes 4K video."),
    compare: { citations: [{ source: "S1", stance: "supports", quote: "Standard includes 4K Ultra HD video on every device." }], explanation: "Yes, it includes 4K.", limitations: [] },
    pages: { "https://streamco.example/plans": PRICE_PAGE },
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE", "invented quote is rejected");
  assert.doesNotMatch(o.explanation, /Yes, it includes 4K/);
});

test("sources that disagree give INCONCLUSIVE", async () => {
  const other = source("S2", "StreamCo (Wikipedia)", "https://en.wikipedia.org/wiki/StreamCo", "In 2026 the StreamCo Standard plan was priced at $15.49 a month in most markets.", "wikipedia");
  const { d } = deps({
    extract: claimAbout("StreamCo's Standard plan costs $17.99 a month."),
    compare: {
      citations: [
        { source: "S1", stance: "supports", quote: "Standard: $17.99 a month." },
        { source: "S2", stance: "contradicts", quote: "the StreamCo Standard plan was priced at $15.49 a month" },
      ],
      explanation: "Mixed.",
    },
    pages: { "https://streamco.example/plans": PRICE_PAGE },
    wikis: [other],
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE");
  assert.match(o.explanation, /disagree/);
});

test("if the private engine disagrees, the answer is INCONCLUSIVE", async () => {
  const { d } = deps({
    extract: claimAbout("StreamCo's Standard plan costs $17.99 a month."),
    compare: { citations: [{ source: "S1", stance: "supports", quote: "Standard: $17.99 a month." }], explanation: "ok" },
    pages: { "https://streamco.example/plans": PRICE_PAGE },
    kernel: async () => ({ verdict: "FAIL", receiptId: "d".repeat(64), signed: true, receiptRecord: {} }),
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE");
  assert.equal(o.error_code, "kernel_disagreed");
});

test("if the private engine is unreachable, no verdict is issued", async () => {
  const { d } = deps({
    extract: claimAbout("StreamCo's Standard plan costs $17.99 a month."),
    compare: { citations: [{ source: "S1", stance: "supports", quote: "Standard: $17.99 a month." }], explanation: "ok" },
    pages: { "https://streamco.example/plans": PRICE_PAGE },
    kernel: async () => {
      throw new Error("tunnel down");
    },
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE");
  assert.equal(o.error_code, "kernel_unavailable");
  assert.equal(o.receipt_id, null);
});

test("failures in the reading service end INCONCLUSIVE and are marked failed", async () => {
  const { d } = deps({ model: async () => Promise.reject(new Error("429")) });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE");
  assert.equal(o.status, "failed");
  assert.equal(o.error_code, "model_unavailable");
});

test("garbled model output ends INCONCLUSIVE", async () => {
  const { d } = deps({ model: async () => ({ text: "not json at all", costUsd: 0.0001, tokens: 10 }) });
  const o = await runCheck({ image: null, note: "Is the sky green on Tuesdays?" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE");
  assert.equal(o.status, "failed");
});

test("no engine configured means no verdict", async () => {
  const { d } = deps({ engine: null });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.equal(o.verdict, "INCONCLUSIVE");
  assert.equal(o.error_code, "engine_missing");
});

test("an unreadable screenshot or no claim is explained plainly", async () => {
  const a = await runCheck({ image: IMG, note: "" }, deps({ extract: { readable: false, claims: [] } }).d);
  assert.equal(a.verdict, "INCONCLUSIVE");
  assert.match(a.explanation, /could not read the screenshot/);
  const b = await runCheck({ image: null, note: "I love this song so much" }, deps({ extract: { readable: true, claims: [] } }).d);
  assert.match(b.explanation, /could not find a specific claim/);
});

test("results correspond to the submitted claim, with contact details removed", async () => {
  const { d, payloads } = deps({
    extract: { readable: true, claims: [{ claim: "StreamCo's Standard plan costs $17.99 a month, says jane@example.com.", key_terms: ["Standard"], urls: ["https://streamco.example/plans"] }, { claim: "StreamCo has the best shows in the world." }] },
    compare: { citations: [{ source: "S1", stance: "supports", quote: "Standard: $17.99 a month." }], explanation: "Listed at $17.99." },
    pages: { "https://streamco.example/plans": PRICE_PAGE },
  });
  const o = await runCheck({ image: IMG, note: "" }, d);
  assert.ok(o.claim?.includes("$17.99"));
  assert.ok(!o.claim?.includes("jane@"));
  assert.deepEqual(o.other_claims, ["StreamCo has the best shows in the world."]);
  const sealed = JSON.parse(payloads[0]);
  assert.equal(sealed.claim, o.claim);
  assert.equal(sealed.proposed, "PROVED");
});

test("the private judgement test refuses a tampered verdict", { skip: !KERNEL_TEST }, () => {
  const text = "Choose a plan. Standard: $17.99 a month.";
  const base = { claim: "StreamCo's Standard plan costs $9.99 a month.", key_terms: ["Standard"], sources: [{ id: "S1", url: "https://streamco.example/plans", title: "Plans", sha256: sha(text), text }] };
  // No verified evidence, yet PROVED proposed: must fail.
  assert.equal(pythonKernel(JSON.stringify({ ...base, citations: [], proposed: "PROVED" })).verdict, "FAIL");
  // Evidence text altered after hashing: must fail.
  assert.equal(pythonKernel(JSON.stringify({ ...base, sources: [{ ...base.sources[0], text: text + " Sale!" }], citations: [], proposed: "INCONCLUSIVE" })).verdict, "FAIL");
  // Honest INCONCLUSIVE passes.
  assert.equal(pythonKernel(JSON.stringify({ ...base, citations: [], proposed: "INCONCLUSIVE" })).verdict, "PASS");
});
