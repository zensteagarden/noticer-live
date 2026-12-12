// SYNTHETIC tests for the HubSpot destination check: a claim's record id is looked up in the
// agency's own HubSpot. HubSpot is a fake here; no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readHubSpotContact } from "../lib/connect/hubspot-destination";
import { judgeClaim, parseClaim, type Flow } from "../lib/watch/claims";

const fakeHubSpot = (status: number, body: unknown = {}) => {
  const calls: string[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${String(url)} ${new Headers(init?.headers).get("authorization") ?? ""}`);
    if (String(url).includes("/oauth/v1/token")) return Response.json({ access_token: "fresh-access" });
    return status === 404 ? new Response("", { status }) : Response.json(body, { status });
  }) as typeof fetch;
  return { f, calls };
};

test("found, missing, refused, not connected", async () => {
  const ok = fakeHubSpot(200, { id: "901" });
  assert.deepEqual(await readHubSpotContact("o", "901", { storedSecret: async () => "pat-token", fetch: ok.f }), { status: 200, found: true, expect: "901", where: "HubSpot" });
  assert.match(ok.calls[0], /crm\/v3\/objects\/contacts\/901\?properties=hs_object_id Bearer pat-token$/);
  const gone = fakeHubSpot(404);
  assert.deepEqual(await readHubSpotContact("o", "901", { storedSecret: async () => "pat-token", fetch: gone.f }), { status: 404, found: false, expect: "901", where: "HubSpot" });
  await assert.rejects(readHubSpotContact("o", "901", { storedSecret: async () => "pat-token", fetch: fakeHubSpot(401).f }), /refused/);
  await assert.rejects(readHubSpotContact("o", "901", { storedSecret: async () => null, fetch: ok.f }), /no HubSpot connection/);
  await assert.rejects(readHubSpotContact("o", "jane@example.com", { storedSecret: async () => "pat-token", fetch: ok.f }), /not a HubSpot contact id/);
});

test("Connect HubSpot (OAuth) connections trade the refresh token first", async () => {
  process.env.HUBSPOT_CLIENT_ID = "id";
  process.env.HUBSPOT_CLIENT_SECRET = "secret";
  const hs = fakeHubSpot(200, { id: "5" });
  const r = await readHubSpotContact("o", "5", { storedSecret: async () => JSON.stringify({ kind: "hubspot_oauth", refresh_token: "r1" }), fetch: hs.f });
  assert.equal(r.found, true);
  assert.match(hs.calls[0], /^POST https:\/\/api\.hubapi\.com\/oauth\/v1\/token/);
  assert.match(hs.calls[1], /Bearer fresh-access$/);
});

test("claims accept destination only with a record id", () => {
  assert.equal(parseClaim({ client: "A", workflow: "W", record_id: "901", destination: "hubspot_contact" }).ok, true);
  assert.equal(parseClaim({ client: "A", workflow: "W", count: 1, destination: "hubspot_contact" }).ok, false);
  assert.equal(parseClaim({ client: "A", workflow: "W", record_id: "1", destination: "salesforce" }).ok, false);
  assert.equal(parseClaim({ client: "A", workflow: "W", record_id: "1", destination: "hubspot_contact", target_url: "https://x.example" }).ok, false);
});

const flow: Flow = { id: "f", name: "W", expected_every_minutes: null, expected_min: null, expected_max: null, target_url: null, last_claim_at: null };

test("an unreadable HubSpot is INCONCLUSIVE, never a pass", async () => {
  const c = parseClaim({ client: "A", workflow: "W", count: 1, record_id: "901", destination: "hubspot_contact" });
  assert.ok(c.ok);
  if (!c.ok) return;
  let asked = 0;
  const j = await judgeClaim(c.claim, flow, [], { destinationRead: async () => { asked++; throw new Error("HubSpot refused the connection"); } });
  assert.equal(asked, 1);
  assert.equal(j.claim.verdict, "INCONCLUSIVE");
  assert.equal(j.claim.outside, "unreadable");
  assert.match(j.claim.finding, /HubSpot could not be read/);
  assert.equal(j.receipt, null);
  // No reader at all: also INCONCLUSIVE.
  assert.equal((await judgeClaim(c.claim, flow, [])).claim.verdict, "INCONCLUSIVE");
});
