// A small client for an agency's own n8n, through n8n's public REST API.
//   GET {base}/api/v1/workflows      the workflows (names, tags, schedule, settings)
//   GET {base}/api/v1/executions     the runs, newest first, with their data
// Auth: the agency's n8n API key in the X-N8N-API-KEY header. Read only: nothing here changes
// anything in their n8n.
import type { N8nExecution, N8nWorkflow } from "./n8n-runs";

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class N8nError extends Error {
  constructor(message: string, readonly status: number | null = null) {
    super(message);
  }
}

/** The instance address as the agency typed it, cut back to its origin plus any base path. */
export function normaliseBase(input: string): string {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    throw new N8nError("That is not a web address. Paste the address you open n8n at, such as https://acme.app.n8n.cloud.");
  }
  if (u.username || u.password) throw new N8nError("Leave the login out of the address.");
  const path = u.pathname.replace(/\/(home|workflows?|signin|settings).*$/i, "").replace(/\/+$/, "");
  return `${u.protocol}//${u.host}${path}`;
}

export interface N8nClient {
  base: string;
  workflows(): Promise<N8nWorkflow[]>;
  /** Runs newest first. Stops at the cursor (a run id) or after `max` runs. */
  executions(opts: { afterId: string | null; max: number; includeData: boolean }): Promise<N8nExecution[]>;
}

export function n8nClient(baseInput: string, apiKey: string, fetcher: Fetcher): N8nClient {
  const base = normaliseBase(baseInput);
  if (!apiKey || apiKey.length > 2000) throw new N8nError("Paste your n8n API key.");
  const get = async <T>(path: string): Promise<T> => {
    let res: Response;
    try {
      res = await fetcher(`${base}/api/v1${path}`, {
        method: "GET",
        headers: { "X-N8N-API-KEY": apiKey, accept: "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new N8nError(`Noticer could not reach your n8n: ${(e as Error).message}`);
    }
    if (res.status === 401 || res.status === 403) throw new N8nError("n8n did not accept that API key.", res.status);
    if (res.status === 404) throw new N8nError("No n8n API at that address. Check the address, and that the n8n API is turned on for your plan.", 404);
    if (!res.ok) throw new N8nError(`n8n answered HTTP ${res.status}.`, res.status);
    return (await res.json()) as T;
  };

  return {
    base,
    async workflows() {
      const out: N8nWorkflow[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 10; page++) {
        const q: string = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
        const r = await get<{ data: N8nWorkflow[]; nextCursor?: string | null }>(`/workflows?limit=250${q}`);
        out.push(...(r.data ?? []));
        cursor = r.nextCursor ?? null;
        if (!cursor) break;
      }
      return out;
    },
    async executions({ afterId, max, includeData }) {
      const out: N8nExecution[] = [];
      const after = afterId === null ? null : Number(afterId);
      let cursor: string | null = null;
      while (out.length < max) {
        const limit = Math.min(100, max - out.length);
        const q: string = `/executions?limit=${limit}&includeData=${includeData}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
        const r = await get<{ data: N8nExecution[]; nextCursor?: string | null }>(q);
        const page = r.data ?? [];
        for (const ex of page) {
          if (after !== null && Number(ex.id) <= after) return out;
          out.push(ex);
        }
        cursor = r.nextCursor ?? null;
        if (!cursor || !page.length) break;
      }
      return out;
    },
  };
}
