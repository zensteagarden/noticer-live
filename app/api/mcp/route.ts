// Noticer as a remote MCP server, so agents (Claude, ChatGPT, Cursor and others) can call it.
//
//   POST /api/mcp        JSON-RPC 2.0 over MCP Streamable HTTP, stateless, plain JSON answers
//   Authorization: Bearer nk_...   the same agency API key the workflow step uses
//
// The MCP layer only carries requests and answers. Verdicts and receipts come from the same
// claims endpoint as every workflow step; nothing here judges a run or writes a receipt.
import { POST as postClaim } from "@/app/api/v1/claims/route";
import { addNoticerStep } from "@/lib/connect/n8n-step";
import { SITE_URL } from "@/lib/watch/config";

export const maxDuration = 60;

const SUPPORTED = ["2025-11-25", "2025-06-18", "2025-03-26"];
const SERVER = { name: "noticer", title: "Noticer", version: "0.1.0" };
const INSTRUCTIONS =
  "Noticer checks that an automation run delivered what it claimed. Call record_run after a workflow or agent run with counts and ids only (never names or emails). " +
  "The verdict (PROVED, DISPROVED or INCONCLUSIVE) and the signed receipt come from Noticer's fixed rules, not from you: report them as returned and never restate INCONCLUSIVE as success.";

type Rpc = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type ToolText = { content: { type: "text"; text: string }[]; isError?: boolean; structuredContent?: unknown };

const TOOLS = [
  {
    name: "record_run",
    title: "Record a run and get its verdict",
    description:
      "Tell Noticer what a finished workflow or agent run claims (a count, a record id), and get back Noticer's verdict with a signed receipt and a client-safe proof link. Counts and ids only: fields that could carry personal data are refused.",
    inputSchema: {
      type: "object",
      properties: {
        client: { type: "string", description: "Client label, 1 to 80 characters, no email addresses." },
        workflow: { type: "string", description: "Workflow label, 1 to 80 characters." },
        count: { type: "number", description: "How many items the run produced." },
        record_id: { type: "string", description: "An id the run created, such as an invoice number. Never a name or email." },
        expected_every_minutes: { type: "integer", description: "Minutes expected between runs, so a quiet workflow is caught." },
        expected_min: { type: "number" },
        expected_max: { type: "number" },
        target_url: { type: "string", description: "A public page or API where the result can be read from outside." },
        target_contains: { type: "string", description: "An id that should appear at target_url." },
      },
      required: ["client", "workflow"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "add_step_to_n8n_workflow",
    title: "Add the Noticer step to an n8n workflow",
    description:
      "Takes an n8n workflow export (JSON) and returns the same workflow with the Noticer proof step connected after its last step, ready to import. Changes nothing anywhere else.",
    inputSchema: {
      type: "object",
      properties: {
        workflow_json: { type: "string", description: "The workflow JSON from n8n's Download." },
        client: { type: "string", description: "Client label shown on receipts." },
        after_node: { type: "string", description: "Only when the workflow ends in more than one place: the step to attach after." },
        expected_every_minutes: { type: "integer" },
        include_key: { type: "boolean", description: "Put the caller's own API key into the step. Default false: a placeholder." },
      },
      required: ["workflow_json", "client"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "get_setup",
    title: "How to connect Noticer",
    description: "Returns the exact setup for one platform: n8n, make, zapier or http (any tool that can send an HTTP POST).",
    inputSchema: {
      type: "object",
      properties: { platform: { type: "string", enum: ["n8n", "make", "zapier", "http"] } },
      required: ["platform"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
];

const rpcResult = (id: unknown, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });
const text = (t: string, isError = false, structured?: unknown): ToolText => ({
  content: [{ type: "text", text: t }],
  ...(isError ? { isError: true } : {}),
  ...(structured !== undefined ? { structuredContent: structured } : {}),
});

function bearer(request: Request): string {
  const auth = request.headers.get("authorization") ?? "";
  return auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
}

function unauthorized(): Response {
  return new Response(JSON.stringify({ error: "Send your Noticer API key as: Authorization: Bearer nk_..." }), {
    status: 401,
    headers: { "content-type": "application/json", "www-authenticate": 'Bearer realm="noticer"', "cache-control": "no-store" },
  });
}

export async function GET() {
  // Stateless server: no server-to-client stream.
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}

export async function DELETE() {
  return new Response(null, { status: 405, headers: { allow: "POST" } });
}

export async function POST(request: Request) {
  const key = bearer(request);
  if (!/^nk_[a-f0-9]{48}$/.test(key)) return unauthorized();

  const raw = await request.text();
  if (raw.length > 2_100_000) return Response.json(rpcError(null, -32600, "Request too large."), { status: 413 });
  let msg: unknown;
  try {
    msg = JSON.parse(raw);
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error."), { status: 400 });
  }
  if (Array.isArray(msg)) return Response.json(rpcError(null, -32600, "Batches are not supported."), { status: 400 });
  const m = msg as Rpc;
  if (m?.jsonrpc !== "2.0" || typeof m.method !== "string") return Response.json(rpcError(m?.id, -32600, "Invalid request."), { status: 400 });

  // Notifications and responses get 202 with no body.
  if (m.id === undefined || m.id === null) return new Response(null, { status: 202 });

  const params = (m.params && typeof m.params === "object" ? m.params : {}) as Record<string, unknown>;
  switch (m.method) {
    case "initialize": {
      const asked = typeof params.protocolVersion === "string" ? params.protocolVersion : SUPPORTED[0];
      return Response.json(
        rpcResult(m.id, {
          protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER,
          instructions: INSTRUCTIONS,
        }),
      );
    }
    case "ping":
      return Response.json(rpcResult(m.id, {}));
    case "tools/list":
      return Response.json(rpcResult(m.id, { tools: TOOLS }));
    case "tools/call": {
      const name = params.name;
      const args = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
      if (name === "record_run") return Response.json(rpcResult(m.id, await recordRun(key, args)));
      if (name === "add_step_to_n8n_workflow") return Response.json(rpcResult(m.id, addStep(key, args)));
      if (name === "get_setup") return Response.json(rpcResult(m.id, setup(args.platform)));
      return Response.json(rpcError(m.id, -32602, `Unknown tool: ${String(name)}`));
    }
    default:
      return Response.json(rpcError(m.id, -32601, `Method not found: ${m.method}`));
  }
}

async function recordRun(key: string, args: Record<string, unknown>): Promise<ToolText> {
  // Same endpoint, same checks, same receipt as a workflow step.
  const req = new Request(`${SITE_URL}/api/v1/claims`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  const res = await postClaim(req);
  const out = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) return text(String(out.error ?? `Noticer answered HTTP ${res.status}.`), true, out);
  const lines = [
    `Verdict: ${String(out.verdict)}`,
    out.finding ? `Finding: ${String(out.finding)}` : null,
    out.proof_url ? `Proof for the client: ${String(out.proof_url)}` : null,
    out.receipt_url ? `Signed receipt: ${String(out.receipt_url)}` : null,
  ].filter(Boolean);
  return text(lines.join("\n"), false, out);
}

function addStep(key: string, args: Record<string, unknown>): ToolText {
  const every = args.expected_every_minutes === undefined ? null : Number(args.expected_every_minutes);
  const r = addNoticerStep(String(args.workflow_json ?? ""), {
    siteUrl: SITE_URL,
    client: String(args.client ?? ""),
    afterNode: typeof args.after_node === "string" ? args.after_node : null,
    expectedEveryMinutes: every,
    apiKey: args.include_key === true ? key : null,
  });
  if (!r.ok) return text(r.lastSteps?.length ? `${r.error} Last steps: ${r.lastSteps.join(", ")}.` : r.error, true);
  return text(JSON.stringify(r.workflow, null, 2), false, { attached_after: r.attachedAfter, step_name: r.stepName });
}

function setup(platform: unknown): ToolText {
  const url = `${SITE_URL}/api/v1/claims`;
  const body = '{"client":"Acme Dental","workflow":"New leads to CRM","count":14,"expected_every_minutes":60}';
  switch (platform) {
    case "n8n":
      return text(
        `Download the ready step: ${SITE_URL}/n8n/noticer-proof-step.json and import it, or call add_step_to_n8n_workflow with your workflow's JSON. ` +
          "Connect it after the last step and paste your key in the Authorization header.",
      );
    case "make":
      return text(`Add an HTTP "Make a request" module at the end of the scenario: POST ${url}, header Authorization: Bearer <your key>, JSON body ${body}.`);
    case "zapier":
      return text(`Add a "Webhooks by Zapier" POST step at the end of the Zap: URL ${url}, payload type JSON, header Authorization: Bearer <your key>, data fields client, workflow, count.`);
    case "http":
      return text(`curl -X POST ${url} -H "Authorization: Bearer nk_..." -H "content-type: application/json" -d '${body}'`);
    default:
      return text("platform must be n8n, make, zapier or http.", true);
  }
}
