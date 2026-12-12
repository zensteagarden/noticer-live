// The zero touch watch for n8n: read new runs from each connected n8n and send each one through
// the same claims endpoint as a workflow step, so the same fixed rules judge it and sign it.
// Nothing here decides a verdict.
import "server-only";
import { POST as postClaim } from "@/app/api/v1/claims/route";
import { SITE_URL } from "@/lib/watch/config";
import { rpc } from "@/lib/watch/db";
import { N8nError, n8nClient, type Fetcher } from "./n8n-api";
import { runsToClaims, scanSummary, type N8nWorkflow, type ScanWorkflow } from "./n8n-runs";
import { publicFetch } from "./public-fetch";

/** What the connection keeps encrypted: the agency's n8n key and the Noticer key it claims with. */
export interface N8nSecret {
  n8n: string;
  noticer: string;
}

export interface N8nConnection {
  id: string;
  owner: string;
  label: string;
  secret: string | null;
  meta: { base_url?: string; client_label?: string; cursor?: string | null; [k: string]: unknown };
}

export function parseSecret(s: string | null): N8nSecret | null {
  try {
    const v = JSON.parse(s ?? "") as Partial<N8nSecret>;
    return typeof v.n8n === "string" && typeof v.noticer === "string" ? { n8n: v.n8n, noticer: v.noticer } : null;
  } catch {
    return null;
  }
}

/** Send one claim through the claims endpoint with the connection's own Noticer key. */
export async function submitClaim(noticerKey: string, body: unknown): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const res = await postClaim(new Request(`${SITE_URL}/api/v1/claims`, {
    method: "POST",
    headers: { authorization: `Bearer ${noticerKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  }));
  return { ok: res.ok, status: res.status, data: (await res.json().catch(() => ({}))) as Record<string, unknown> };
}

const byId = (wfs: N8nWorkflow[]) => Object.fromEntries(wfs.filter((w) => w.id !== undefined).map((w) => [String(w.id), w]));

/**
 * The first look right after connecting: the last runs n8n still holds, summarised per workflow.
 * Returns the cursor to start watching from, so old runs are not judged as if they were new.
 */
export async function firstScan(base: string, n8nKey: string, clientLabel: string, fetcher: Fetcher = publicFetch): Promise<{ cursor: string | null; workflows: number; scan: ScanWorkflow[] }> {
  const client = n8nClient(base, n8nKey, fetcher);
  const wfs = await client.workflows();
  const runs = await client.executions({ afterId: null, max: 200, includeData: true });
  const { cursor } = runsToClaims(runs, { afterId: null, clientLabel, workflows: byId(wfs) });
  return { cursor, workflows: wfs.length, scan: scanSummary(runs, clientLabel, byId(wfs)) };
}

/** One poll of one connection. Returns the new cursor and how many runs were sent. */
export async function pollOne(
  conn: N8nConnection,
  deps: { fetcher?: Fetcher; submit?: typeof submitClaim } = {},
): Promise<{ cursor: string | null; sent: number; error?: string }> {
  const secret = parseSecret(conn.secret);
  const base = conn.meta.base_url;
  if (!secret || !base) return { cursor: conn.meta.cursor ?? null, sent: 0, error: "connection is missing its address or keys" };
  const submit = deps.submit ?? submitClaim;
  try {
    const client = n8nClient(base, secret.n8n, deps.fetcher ?? publicFetch);
    const runs = await client.executions({ afterId: conn.meta.cursor ?? null, max: 100, includeData: true });
    const needWorkflows = runs.some((r) => !r.workflowData);
    const wfs = needWorkflows ? byId(await client.workflows()) : undefined;
    const { claims, cursor } = runsToClaims(runs, { afterId: conn.meta.cursor ?? null, clientLabel: conn.meta.client_label ?? conn.label, workflows: wfs });
    let sent = 0;
    let last = conn.meta.cursor ?? null;
    for (const c of claims) {
      const r = await submit(secret.noticer, c.body);
      // A plan limit or a bad key stops here; the cursor stays on the last run that was sent.
      if (!r.ok && (r.status === 401 || r.status === 402 || r.status === 429 || r.status >= 500)) {
        return { cursor: last, sent, error: String(r.data.error ?? `claims answered HTTP ${r.status}`) };
      }
      sent++;
      last = c.execution_id;
    }
    return { cursor: cursor ?? last, sent };
  } catch (e) {
    return { cursor: conn.meta.cursor ?? null, sent: 0, error: e instanceof N8nError ? e.message : (e as Error).message };
  }
}

/** The scheduled pass over connected n8n instances. */
export async function pollDue(budgetMs: number): Promise<{ connections: number; sent: number }> {
  const started = Date.now();
  let conns: N8nConnection[] = [];
  try {
    conns = await rpc<N8nConnection[]>("watch_n8n_due", { p_limit: 10 });
  } catch {
    return { connections: 0, sent: 0 }; // migration 009 not applied yet
  }
  let sent = 0;
  for (const c of conns) {
    if (Date.now() - started > budgetMs) break;
    const r = await pollOne(c);
    sent += r.sent;
    await rpc("watch_n8n_mark", { p_id: c.id, p_cursor: r.cursor, p_error: r.error ?? null }).catch(() => null);
  }
  return { connections: conns.length, sent };
}
