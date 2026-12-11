// Worker 1: hourly AI/API silent-failure scoreboard.
//
//   npx tsx workers/scoreboard.ts                 # all probes, writes to Supabase, alerts on FAIL
//   npx tsx workers/scoreboard.ts --dry-run       # no DB writes, no alerts
//   npx tsx workers/scoreboard.ts --dry-run --only=hn-topstories
//
// Every probe's raw response goes to POST $NOTICER_GATEWAY_URL/v1/verify with its ruleSetId
// and strictMode: true. The verdict stored is the gateway's verdict, never our own.

import { DRY_RUN, USER_AGENT, argValue, env, log, timedFetch } from "./lib/env";
import { insertRow, saveReceipt } from "./lib/db";
import { sendAlert } from "./lib/alert";
import { gatewayConfigured, previewBody, pythonModule, savePayload, verify, type VerifyRequest } from "./lib/noticer";
import { diffAgainstSpec, pythonValidator, type Spec, type Violation } from "./lib/schema";

interface ProbeResponse {
  httpStatus: number;
  /** Exactly what is submitted for verification. */
  raw: string;
  latencyMs: number;
}

interface Probe {
  id: string;
  provider: string;
  endpoint: string;
  ruleSetId: string;
  spec: Spec;
  /** Extra pytest functions appended to the rule set. */
  extraTests?: string;
  /** Extra local checks that mirror extraTests, used only to describe the diff. */
  extraDiff?: (raw: string) => Violation[];
  /** Return null to skip the probe (for example, missing optional API key). */
  run: () => Promise<ProbeResponse | null>;
}

const jsonHeaders = { "user-agent": USER_AGENT, accept: "application/json" };

const statusEnum = ["operational", "degraded_performance", "partial_outage", "major_outage", "under_maintenance"];

// ---- The 5 deterministic probes -------------------------------------------------------------

const llmBase = (env("LLM_API_BASE_URL") ?? "https://api.openai.com/v1").replace(/\/+$/, "");
const llmModel = env("LLM_MODEL") ?? "gpt-4o-mini";

export const PROBES: Probe[] = [
  {
    id: "llm-structured-json",
    provider: `LLM structured JSON (${llmModel})`,
    endpoint: `${llmBase}/chat/completions`,
    ruleSetId: "noticer-live/llm-structured-json/v1",
    spec: {
      type: "object",
      exactKeys: true,
      required: {
        status: { type: "string", equals: "ok" },
        items: { type: "array", minItems: 3, maxItems: 3, items: { type: "string" } },
        count: { type: "integer", equals: 3 },
      },
    },
    extraTests: `

def test_no_markdown_backticks():
    assert "\`\`\`" not in RAW
    assert RAW.strip().startswith("{") and RAW.strip().endswith("}")
`,
    extraDiff: (raw) =>
      raw.includes("```") || !raw.trim().startsWith("{")
        ? [{ path: "$", expected: "bare JSON object, no markdown backticks", got: JSON.stringify(raw.slice(0, 120)) }]
        : [],
    run: async () => {
      const key = env("LLM_API_KEY");
      if (!key) return null;
      const r = await timedFetch(`${llmBase}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model: llmModel,
          temperature: 0,
          messages: [
            {
              role: "user",
              content:
                'Return only a JSON object with exactly three keys: "status" set to the string "ok", ' +
                '"items" set to the array ["alpha","beta","gamma"], and "count" set to the integer 3. ' +
                "No markdown, no code fences, no other text.",
            },
          ],
        }),
      });
      let raw = r.text;
      if (r.status >= 200 && r.status < 300) {
        try {
          raw = String(JSON.parse(r.text).choices?.[0]?.message?.content ?? "");
        } catch {
          /* leave raw as the body; the rule set will fail it */
        }
      }
      return { httpStatus: r.status, raw, latencyMs: r.latencyMs };
    },
  },
  {
    id: "github-repo",
    provider: "GitHub REST API",
    endpoint: "https://api.github.com/repos/n8n-io/n8n",
    ruleSetId: "noticer-live/github-repo-schema/v1",
    spec: {
      type: "object",
      required: {
        id: { type: "integer", min: 1 },
        full_name: { type: "string", equals: "n8n-io/n8n" },
        private: { type: "boolean", equals: false },
        html_url: { type: "string", equals: "https://github.com/n8n-io/n8n" },
        default_branch: { type: "string", nonEmpty: true },
        stargazers_count: { type: "integer", min: 0 },
        owner: { type: "object", required: { login: { type: "string", equals: "n8n-io" } } },
      },
    },
    run: async () => {
      const headers: Record<string, string> = { ...jsonHeaders, accept: "application/vnd.github+json" };
      const r = await timedFetch("https://api.github.com/repos/n8n-io/n8n", { headers });
      return { httpStatus: r.status, raw: r.text, latencyMs: r.latencyMs };
    },
  },
  {
    id: "hn-topstories",
    provider: "Hacker News Firebase API",
    endpoint: "https://hacker-news.firebaseio.com/v0/topstories.json",
    ruleSetId: "noticer-live/hn-topstories-int-array/v1",
    spec: { type: "array", minItems: 1, maxItems: 500, items: { type: "integer", min: 1 } },
    run: async () => {
      const r = await timedFetch("https://hacker-news.firebaseio.com/v0/topstories.json", { headers: jsonHeaders });
      return { httpStatus: r.status, raw: r.text, latencyMs: r.latencyMs };
    },
  },
  {
    id: "stripe-status",
    provider: "Stripe status summary",
    endpoint: "https://status.stripe.com/api/v2/summary.json",
    ruleSetId: "noticer-live/statuspage-summary/v1",
    spec: {
      type: "object",
      required: {
        page: {
          type: "object",
          required: { id: { type: "string", nonEmpty: true }, name: { type: "string", nonEmpty: true }, updated_at: { type: "string", nonEmpty: true } },
        },
        status: {
          type: "object",
          required: {
            indicator: { type: "string", enum: ["none", "minor", "major", "critical", "maintenance"] },
            description: { type: "string" },
          },
        },
        components: {
          type: "array",
          minItems: 1,
          items: { type: "object", required: { id: { type: "string" }, name: { type: "string" }, status: { type: "string", enum: statusEnum } } },
        },
      },
    },
    run: async () => {
      const r = await timedFetch("https://status.stripe.com/api/v2/summary.json", { headers: jsonHeaders });
      return { httpStatus: r.status, raw: r.text, latencyMs: r.latencyMs };
    },
  },
  {
    id: "mcp-registry",
    provider: "Official MCP Registry",
    endpoint: "https://registry.modelcontextprotocol.io/v0/servers?limit=10",
    ruleSetId: "noticer-live/mcp-registry-servers/v1",
    spec: {
      type: "object",
      required: {
        servers: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: {
              server: {
                type: "object",
                required: { name: { type: "string", nonEmpty: true }, version: { type: "string", nonEmpty: true }, description: { type: "string" } },
              },
            },
          },
        },
        metadata: { type: "object", required: { count: { type: "integer", min: 1 } } },
      },
    },
    run: async () => {
      const r = await timedFetch("https://registry.modelcontextprotocol.io/v0/servers?limit=10", { headers: jsonHeaders });
      return { httpStatus: r.status, raw: r.text, latencyMs: r.latencyMs };
    },
  },
];

// ---- Rule set compilation ------------------------------------------------------------------

export function buildRequest(probe: Probe, resp: ProbeResponse): VerifyRequest {
  const testCode = `${pythonValidator(probe.spec)}
from solution import RAW, HTTP_STATUS


def test_http_status_is_2xx():
    assert 200 <= int(HTTP_STATUS) <= 299


def test_body_is_json():
    json.loads(RAW)


def test_schema():
    errs = []
    check(SPEC, json.loads(RAW), "$", errs)
    assert errs == []
${probe.extraTests ?? ""}`;
  return {
    ruleSetId: probe.ruleSetId,
    sourceCode: pythonModule({ RAW: resp.raw, HTTP_STATUS: String(resp.httpStatus) }),
    testCode,
  };
}

/** Human-readable description of the drift. Used for display only, never for the verdict. */
export function describeDrift(probe: Probe, resp: ProbeResponse): Violation[] {
  const out: Violation[] = [];
  if (resp.httpStatus < 200 || resp.httpStatus > 299) out.push({ path: "HTTP", expected: "2xx", got: String(resp.httpStatus) });
  out.push(...(probe.extraDiff?.(resp.raw) ?? []));
  let parsed: unknown;
  try {
    parsed = JSON.parse(resp.raw);
  } catch {
    out.push({ path: "$", expected: "valid JSON", got: JSON.stringify(resp.raw.slice(0, 120)) });
    return out;
  }
  return out.concat(diffAgainstSpec(probe.spec, parsed));
}

// ---- Main ----------------------------------------------------------------------------------

async function runProbe(probe: Probe): Promise<"PASS" | "FAIL" | "SKIPPED" | "ERROR"> {
  let resp: ProbeResponse | null;
  try {
    resp = await probe.run();
  } catch (err) {
    // Network error / timeout: still a silent failure worth verifying, with status 0.
    resp = { httpStatus: 0, raw: `network error: ${(err as Error).message}`, latencyMs: 0 };
  }
  if (!resp) {
    log(`${probe.id}: skipped (optional credentials not set)`);
    return "SKIPPED";
  }
  log(`${probe.id}: HTTP ${resp.httpStatus}, ${resp.raw.length} bytes, ${resp.latencyMs} ms`);

  const req = buildRequest(probe, resp);
  const localDrift = describeDrift(probe, resp);

  const saveDir = argValue("save-payload");
  if (DRY_RUN && saveDir) log(`[dry-run] payload files written to ${savePayload(saveDir, probe.id, req)}`);

  if (!gatewayConfigured()) {
    if (!DRY_RUN) throw new Error("NOTICER_GATEWAY_URL and NOTICER_API_KEY must be set");
    log(`[dry-run] gateway not configured. Request that would be sent to POST /v1/verify:\n${previewBody(req)}`);
    log(`[dry-run] local drift description (display only, not a verdict): ${localDrift.length ? JSON.stringify(localDrift) : "none found"}`);
    return "SKIPPED";
  }

  let result;
  try {
    result = await verify(req);
  } catch (err) {
    // Strict mode: no receipt means nothing is recorded.
    log(`${probe.id}: Noticer verification failed, nothing recorded: ${(err as Error).message}`);
    return "ERROR";
  }
  log(`${probe.id}: Noticer ${result.verdict} (${result.cycleStatus}), receipt ${result.receiptId}`);
  await saveReceipt(result.receiptRecord);

  const drift =
    result.verdict === "FAIL"
      ? {
          rule_set_id: probe.ruleSetId,
          gateway: { cycle_status: result.cycleStatus, contract_failures_count: result.contractFailures, ast_valid: result.astValid },
          violations: localDrift,
          note: localDrift.length ? undefined : "Noticer reported FAIL; see the receipt for the gateway's record.",
        }
      : null;

  await insertRow("api_scoreboard_runs", {
    provider: probe.provider,
    endpoint: probe.endpoint,
    http_status: resp.httpStatus,
    noticer_status: result.verdict,
    drift_diff: drift,
    receipt_id: result.receiptId,
    latency_ms: resp.latencyMs,
  });

  if (result.verdict === "FAIL") {
    const diffText = localDrift.length
      ? localDrift.slice(0, 3).map((v) => `${v.path} expected ${v.expected}, got ${v.got}`).join("; ")
      : `cycle ${result.cycleStatus}`;
    await sendAlert(
      `Noticer FAIL: ${probe.provider} (${probe.endpoint}) drifted: ${diffText}. Receipt ${result.receiptId}.`,
    );
  }
  return result.verdict;
}

async function main() {
  const only = argValue("only");
  const probes = only ? PROBES.filter((p) => p.id === only) : PROBES;
  if (!probes.length) throw new Error(`No probe named ${only}. Known: ${PROBES.map((p) => p.id).join(", ")}`);
  log(`Scoreboard run: ${probes.length} probe(s)${DRY_RUN ? " [dry-run]" : ""}`);

  const results: Record<string, string> = {};
  for (const p of probes) results[p.id] = await runProbe(p);
  log("Summary:", JSON.stringify(results));
  if (Object.values(results).includes("ERROR")) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
