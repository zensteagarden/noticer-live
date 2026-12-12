// Connections: the accounts Noticer reads (HubSpot) and where it learns your Zaps (Zapier).
//   GET  /api/v1/connections
//   POST /api/v1/connections { provider: "hubspot", token: "pat-..." }
//   POST /api/v1/connections { provider: "zapier", export: <Zapier export JSON> }
//   POST /api/v1/connections { provider: "n8n", base_url, api_key, client_label }   zero touch:
//        Noticer reads the runs of every workflow, with no step added to any of them.
// Tokens are checked against HubSpot, then stored encrypted. They are never sent back.
import { caller, json } from "@/lib/watch/api";
import { rpc } from "@/lib/watch/db";
import { DestinationError, discover, hubspotVerify, parseZapExport } from "@/lib/watch/gates";
import { N8nError, normaliseBase } from "@/lib/connect/n8n-api";
import { cleanLabel } from "@/lib/connect/n8n-runs";
import { firstScan } from "@/lib/connect/n8n-poll";

export const maxDuration = 60;

export async function GET(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  try {
    return json({ connections: await rpc("watch_conn_list", { p_owner: who.user.id }) });
  } catch {
    return json({ error: "Could not load connections. Try again in a minute." }, 503);
  }
}

export async function POST(request: Request) {
  const who = await caller(request);
  if (!who.user) return json({ error: "Sign in first." }, 401);
  const text = await request.text();
  if (text.length > 2_000_000) return json({ error: "That export is too large (2 MB at most)." }, 413);
  let body: { provider?: unknown; token?: unknown; export?: unknown; label?: unknown; base_url?: unknown; api_key?: unknown; client_label?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return json({ error: "Send a JSON body." }, 400);
  }
  let saved: { id?: string; error?: string };
  if (body.provider === "hubspot") {
    const token = typeof body.token === "string" ? body.token.trim() : "";
    let meta;
    try {
      meta = await hubspotVerify(token);
    } catch (e) {
      return json({ error: e instanceof DestinationError ? e.message : "HubSpot could not be reached. Try again." }, 400);
    }
    try {
      saved = await rpc("watch_conn_save", { p_owner: who.user.id, p_provider: "hubspot", p_label: `HubSpot ${meta.hub_id}`, p_token: token, p_meta: meta });
    } catch {
      return json({ error: "Could not save the connection. Try again in a minute." }, 503);
    }
  } else if (body.provider === "zapier") {
    let raw = body.export;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        return json({ error: "Paste the Zap export exactly as Zapier gave it (JSON)." }, 400);
      }
    }
    const zaps = parseZapExport(raw);
    if (!zaps.length) return json({ error: "No Zaps found in that export." }, 400);
    // Keep only what discovery needs: ids, titles and step apps. Step inputs can hold
    // secrets or personal data, so they are dropped here and never stored.
    const slim = zaps.map((z) => ({ id: z.id ?? null, title: z.title ?? z.name ?? null, steps: discover([z])[0]?.steps ?? null, raw_steps: slimSteps(z) }));
    try {
      saved = await rpc("watch_conn_save", { p_owner: who.user.id, p_provider: "zapier", p_label: typeof body.label === "string" ? body.label.slice(0, 80) : "Zapier", p_token: null, p_meta: { export: slim, source: "export" } });
    } catch {
      return json({ error: "Could not save the connection. Try again in a minute." }, 503);
    }
  } else if (body.provider === "n8n") {
    return connectN8n(who.user.id, body);
  } else {
    return json({ error: 'provider must be "hubspot", "zapier" or "n8n".' }, 400);
  }
  if (saved.error === "limit") return json({ error: "An account can hold 10 connections." }, 400);
  return json({ id: saved.id });
}

function slimSteps(z: Record<string, unknown>) {
  if (Array.isArray(z.steps)) {
    return (z.steps as Record<string, unknown>[]).map((s) => {
      const a = (s.action && typeof s.action === "object" ? s.action : {}) as Record<string, unknown>;
      const app = a.app && typeof a.app === "object" ? (a.app as Record<string, unknown>).key : a.app;
      return { app: String(app ?? ""), action: String(a.key ?? ""), title: String(s.title ?? a.title ?? ""), action_type: String(a.action_type ?? a.type ?? "") };
    });
  }
  if (z.nodes && typeof z.nodes === "object") {
    return Object.values(z.nodes as Record<string, Record<string, unknown>>).map((n) => ({
      id: n.id ?? null, parent_id: n.parent_id ?? null, selected_api: String(n.selected_api ?? ""), action: String(n.action ?? ""), title: String(n.title ?? ""), type_of: String(n.type_of ?? ""),
    }));
  }
  return [];
}

/** Zero touch for n8n: check the key against their n8n, take a first look, then start watching. */
async function connectN8n(owner: string, body: { base_url?: unknown; api_key?: unknown; client_label?: unknown }) {
  const apiKey = typeof body.api_key === "string" ? body.api_key.trim() : "";
  const clientLabel = cleanLabel(body.client_label, "My clients");
  let base: string;
  try {
    base = normaliseBase(typeof body.base_url === "string" ? body.base_url : "");
  } catch (e) {
    return json({ error: (e as Error).message }, 400);
  }
  if (!base.startsWith("https://")) return json({ error: "Your n8n address must start with https://." }, 400);
  if (!apiKey) return json({ error: "Paste your n8n API key (n8n Settings, then n8n API)." }, 400);

  // The first look also proves the key works. Nothing is saved if it fails.
  let scan: Awaited<ReturnType<typeof firstScan>>;
  try {
    scan = await firstScan(base, apiKey, clientLabel);
  } catch (e) {
    return json({ error: e instanceof N8nError ? e.message : `Noticer could not read your n8n: ${(e as Error).message}` }, 400);
  }

  // The watch claims with its own Noticer key, so its runs follow the same path, plan and rules.
  let key: { key?: string; error?: string };
  try {
    key = await rpc("watch_key_create", { p_owner: owner });
  } catch {
    return json({ error: "Could not save the connection. Try again in a minute." }, 503);
  }
  if (key.error || !key.key) return json({ error: key.error ?? "Could not make a key for the watch." }, 400);

  let saved: { id?: string; error?: string };
  try {
    saved = await rpc("watch_conn_save", {
      p_owner: owner, p_provider: "n8n", p_label: `n8n ${new URL(base).host}`,
      p_token: JSON.stringify({ n8n: apiKey, noticer: key.key }),
      p_meta: { base_url: base, client_label: clientLabel, hint: apiKey.slice(-4), cursor: scan.cursor },
    });
  } catch {
    return json({ error: "Could not save the connection. Run database update 009 first, or try again in a minute." }, 503);
  }
  if (saved.error === "limit") return json({ error: "An account can hold 10 connections." }, 400);
  return json({
    id: saved.id,
    workflows: scan.workflows,
    // Straight from n8n's own run statuses: a first look, not a signed Noticer verdict.
    first_look: scan.scan,
    note: "Noticer now reads every new run of these workflows. Nothing was added to any workflow.",
  });
}
