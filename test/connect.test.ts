// SYNTHETIC tests for the connection routes: the n8n step helper and the MCP endpoint's
// non-database paths. Run: npm run test:connect
import { test } from "node:test";
import assert from "node:assert/strict";
import { addNoticerStep, STEP_NAME } from "../lib/connect/n8n-step";

const KEY = "nk_" + "a".repeat(48);
const wf = {
  name: "New leads to CRM",
  nodes: [
    { name: "Form submitted", type: "n8n-nodes-base.webhook", position: [0, 0], parameters: {} },
    { name: "Create contact", type: "n8n-nodes-base.hubspot", position: [260, 0], parameters: {} },
    { name: "Note", type: "n8n-nodes-base.stickyNote", position: [0, -200], parameters: {} },
  ],
  connections: { "Form submitted": { main: [[{ node: "Create contact", type: "main", index: 0 }]] } },
};

test("adds the step after the single last step", () => {
  const r = addNoticerStep(JSON.stringify(wf), { siteUrl: "https://noticer.io/", client: "Acme Dental", expectedEveryMinutes: 60 });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.attachedAfter, "Create contact");
  const nodes = r.workflow.nodes as Record<string, unknown>[];
  const step = nodes.find((n) => n.name === STEP_NAME)!;
  const p = step.parameters as Record<string, unknown>;
  assert.equal(p.url, "https://noticer.io/api/v1/claims");
  assert.match(String(p.jsonBody), /client: "Acme Dental"/);
  assert.match(String(p.jsonBody), /expected_every_minutes: 60/);
  assert.match(JSON.stringify(p.headerParameters), /nk_PASTE_YOUR_KEY_HERE/);
  assert.equal(step.onError, "continueRegularOutput");
  const conns = r.workflow.connections as Record<string, { main: { node: string }[][] }>;
  assert.equal(conns["Create contact"].main[0][0].node, STEP_NAME);
  // Input is not changed in place.
  assert.equal(wf.nodes.length, 3);
});

test("embeds the key only when given", () => {
  const r = addNoticerStep(wf, { siteUrl: "https://noticer.io", client: "Acme", apiKey: KEY });
  assert.equal(r.ok, true);
  if (r.ok) assert.match(JSON.stringify(r.workflow), new RegExp(KEY));
});

test("asks which step when the workflow ends in two places", () => {
  const two = structuredClone(wf);
  two.nodes.push({ name: "Send email", type: "n8n-nodes-base.gmail", position: [260, 200], parameters: {} });
  (two.connections["Form submitted"].main[0] as { node: string; type: string; index: number }[]).push({ node: "Send email", type: "main", index: 0 });
  const r = addNoticerStep(two, { siteUrl: "https://noticer.io", client: "Acme" });
  assert.equal(r.ok, false);
  if (!r.ok) assert.deepEqual(r.lastSteps?.sort(), ["Create contact", "Send email"]);
  const r2 = addNoticerStep(two, { siteUrl: "https://noticer.io", client: "Acme", afterNode: "Send email" });
  assert.equal(r2.ok, true);
});

test("refuses bad input", () => {
  assert.equal(addNoticerStep("not json", { siteUrl: "x", client: "A" }).ok, false);
  assert.equal(addNoticerStep(wf, { siteUrl: "x", client: "me@example.com" }).ok, false);
  assert.equal(addNoticerStep(wf, { siteUrl: "x", client: "A", apiKey: "sk_live_123" }).ok, false);
  const once = addNoticerStep(wf, { siteUrl: "x", client: "A" });
  assert.equal(once.ok, true);
  if (once.ok) assert.equal(addNoticerStep(once.workflow, { siteUrl: "x", client: "A" }).ok, false);
});

// MCP endpoint: only paths that never reach the database.
const call = async (body: unknown, key: string | null = KEY) => {
  const { POST } = await import("../app/api/mcp/route");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key) headers.authorization = `Bearer ${key}`;
  return POST(new Request("https://noticer.io/api/mcp", { method: "POST", headers, body: JSON.stringify(body) }));
};

test("MCP: refuses a call without a key", async () => {
  const res = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }, null);
  assert.equal(res.status, 401);
  assert.match(res.headers.get("www-authenticate") ?? "", /Bearer/);
});

test("MCP: initialize, tools/list, notifications", async () => {
  const init = await (await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })).json();
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "noticer");
  const list = await (await call({ jsonrpc: "2.0", id: 2, method: "tools/list" })).json();
  assert.deepEqual(list.result.tools.map((t: { name: string }) => t.name), ["record_run", "add_step_to_n8n_workflow", "get_setup"]);
  const note = await call({ jsonrpc: "2.0", method: "notifications/initialized" });
  assert.equal(note.status, 202);
  const unknown = await (await call({ jsonrpc: "2.0", id: 3, method: "resources/list" })).json();
  assert.equal(unknown.error.code, -32601);
});

test("MCP: add_step_to_n8n_workflow and get_setup", async () => {
  const add = await (await call({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "add_step_to_n8n_workflow", arguments: { workflow_json: JSON.stringify(wf), client: "Acme", include_key: true } } })).json();
  assert.equal(add.result.isError, undefined);
  assert.equal(add.result.structuredContent.attached_after, "Create contact");
  assert.match(add.result.content[0].text, new RegExp(KEY));
  const http = await (await call({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_setup", arguments: { platform: "http" } } })).json();
  assert.match(http.result.content[0].text, /api\/v1\/claims/);
});

test("webhook links: Slack or any public https address", async () => {
  const { isSlack, validWebhook, postWebhook } = await import("../lib/connect/webhook");
  assert.equal(isSlack("https://hooks.slack.com/services/T000/B000/XXXX"), true);
  assert.equal(validWebhook("https://hooks.slack.com/services/T000/B000/XXXX"), true);
  assert.equal(validWebhook("https://example.com/hooks/noticer"), true);
  assert.equal(validWebhook("http://example.com/hook"), false);
  assert.equal(validWebhook("https://user:pass@example.com/hook"), false);
  assert.equal(validWebhook("https://localhost/hook"), false);
  assert.equal(validWebhook("not a url"), false);
  // A private address is refused before anything is sent.
  await assert.rejects(postWebhook("https://127.0.0.1.nip.io/hook", "t", { event: "noticer.test", text: "t", sent_at: "x" }).then((r) => { if (r) throw new Error("not public"); }));
});
