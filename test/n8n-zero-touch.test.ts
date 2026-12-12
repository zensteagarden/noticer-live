// SYNTHETIC tests for n8n zero touch: run history in, claims out. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanLabel, clientFor, expectedEveryMinutes, hubspotRecordId, itemCount, runsToClaims, scanSummary, type N8nExecution, type N8nWorkflow } from "../lib/connect/n8n-runs";
import { n8nClient, normaliseBase } from "../lib/connect/n8n-api";

const wf: N8nWorkflow = {
  id: "w1",
  name: "New leads to HubSpot",
  tags: [{ name: "client:Acme Dental" }],
  nodes: [
    { name: "Every hour", type: "n8n-nodes-base.scheduleTrigger", parameters: { rule: { interval: [{ field: "hours", hoursInterval: 1 }] } } },
    { name: "Create contact", type: "n8n-nodes-base.hubspot", parameters: {} },
  ],
};
const run = (id: number, status: string, items: Record<string, unknown>[], extra: Partial<N8nExecution> = {}): N8nExecution => ({
  id, status, mode: "trigger", workflowId: "w1", startedAt: `2026-12-12T1${id % 10}:00:00Z`, stoppedAt: `2026-12-12T1${id % 10}:00:05Z`,
  data: { resultData: { lastNodeExecuted: "Create contact", runData: { "Create contact": [{ data: { main: [items.map((json) => ({ json }))] } }] } } },
  workflowData: wf, ...extra,
});

test("labels, client tag and schedule", () => {
  assert.equal(cleanLabel("Leads → CRM <b>", "x"), "Leads CRM b");
  assert.equal(cleanLabel("ops@acme.com sync", "x"), "ops at acme.com sync");
  assert.equal(cleanLabel("", "fallback"), "fallback");
  assert.equal(clientFor(wf, "Default"), "Acme Dental");
  assert.equal(clientFor({ tags: ["prod"] }, "Default"), "Default");
  assert.equal(expectedEveryMinutes(wf), 60);
  assert.equal(expectedEveryMinutes({ nodes: [{ type: "n8n-nodes-base.webhook" }] }), null);
});

test("counts and HubSpot ids only, nothing else", () => {
  const ex = run(7, "success", [{ id: "901", properties: { email: "jane@example.com", firstname: "Jane" } }, { id: "902" }]);
  assert.equal(itemCount(ex), 2);
  assert.equal(hubspotRecordId(ex, wf), "901");
  const { claims } = runsToClaims([ex], { afterId: null, clientLabel: "Default" });
  assert.deepEqual(claims[0].body, { client: "Acme Dental", workflow: "New leads to HubSpot", count: 2, record_id: "901", destination: "hubspot_contact", expected_every_minutes: 60 });
  assert.doesNotMatch(JSON.stringify(claims), /jane|Jane/);
});

test("only new finished runs, oldest first; failures claim 0; manual runs skipped", () => {
  const runs = [run(12, "error", []), run(11, "success", [{ id: "1" }]), run(10, "success", [{ id: "2" }]), run(13, "running", []), run(14, "success", [{ id: "3" }], { mode: "manual" })];
  const { claims, cursor } = runsToClaims(runs, { afterId: "10", clientLabel: "Default" });
  assert.deepEqual(claims.map((c) => [c.execution_id, c.body.count]), [["11", 1], ["12", 0]]);
  assert.equal(claims[1].body.record_id, undefined);
  assert.equal(cursor, "14");
});

test("no quiet check when n8n does not keep successful runs", () => {
  const quietless = { ...wf, settings: { saveDataSuccessExecution: "none" } };
  const { claims } = runsToClaims([run(1, "success", [{ id: "1" }], { workflowData: quietless })], { afterId: null, clientLabel: "D" });
  assert.equal(claims[0].body.expected_every_minutes, undefined);
});

test("first look summary from n8n's own statuses", () => {
  const s = scanSummary([run(1, "success", [{ id: "1" }]), run(2, "error", []), run(3, "success", [])], "D");
  assert.deepEqual(s.map((w) => [w.workflow, w.runs, w.errors, w.empty]), [["New leads to HubSpot", 3, 1, 1]]);
});

test("client: address clean up, key header, cursor stop", async () => {
  assert.equal(normaliseBase("https://acme.app.n8n.cloud/home/workflows"), "https://acme.app.n8n.cloud");
  assert.throws(() => normaliseBase("not a url"));
  const seen: { url: string; key: string | null }[] = [];
  const pages: Record<string, unknown> = {
    "": { data: [{ id: "30" }, { id: "29" }], nextCursor: "c2" },
    c2: { data: [{ id: "28" }, { id: "27" }], nextCursor: null },
  };
  const fake = async (url: string, init: RequestInit) => {
    seen.push({ url, key: new Headers(init.headers).get("x-n8n-api-key") });
    const c = new URL(url).searchParams.get("cursor") ?? "";
    return Response.json(pages[c]);
  };
  const c = n8nClient("https://acme.app.n8n.cloud/", "secret-key", fake);
  const runs = await c.executions({ afterId: "28", max: 100, includeData: true });
  assert.deepEqual(runs.map((r) => r.id), ["30", "29"]);
  assert.equal(seen[0].key, "secret-key");
  assert.match(seen[0].url, /^https:\/\/acme\.app\.n8n\.cloud\/api\/v1\/executions\?limit=100&includeData=true/);
  const bad = n8nClient("https://x.example", "k", async () => new Response("", { status: 401 }));
  await assert.rejects(bad.workflows(), /did not accept/);
});

test("HubSpot ids only from create or update contact steps", () => {
  const ex = run(8, "success", [{ id: "777" }]);
  const readOnly = { ...wf, nodes: [wf.nodes![0], { name: "Create contact", type: "n8n-nodes-base.hubspot", parameters: { operation: "get" } }] };
  const deals = { ...wf, nodes: [wf.nodes![0], { name: "Create contact", type: "n8n-nodes-base.hubspot", parameters: { resource: "deal" } }] };
  assert.equal(hubspotRecordId(ex, readOnly), null);
  assert.equal(hubspotRecordId(ex, deals), null);
  assert.equal(hubspotRecordId(run(9, "success", [{ id: "not-a-number" }]), wf), null);
});
