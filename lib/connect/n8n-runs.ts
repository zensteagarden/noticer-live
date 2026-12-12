// Zero touch for n8n: turn n8n's own run history into Noticer claims, with no step added to
// any workflow. Pure functions: no network, no storage.
//
// Privacy: run data can hold a client's personal data. Only counts, ids n8n gave its own
// destination records (for example a HubSpot contact id), timings and statuses are read here.
// Nothing else leaves this function, and nothing of the run data is stored.

export interface N8nExecution {
  id: string | number;
  finished?: boolean;
  mode?: string;
  status?: string;
  startedAt?: string | null;
  stoppedAt?: string | null;
  workflowId?: string | number;
  data?: {
    resultData?: {
      runData?: Record<string, { data?: { main?: (unknown[] | null)[] } }[]>;
      lastNodeExecuted?: string;
      error?: unknown;
    };
  } | null;
  workflowData?: N8nWorkflow | null;
}

export interface N8nWorkflow {
  id?: string | number;
  name?: string;
  active?: boolean;
  nodes?: { name?: string; type?: string; parameters?: Record<string, unknown> }[];
  tags?: ({ name?: string } | string)[];
  settings?: Record<string, unknown> | null;
}

export interface ZeroTouchClaim {
  /** The n8n run id this claim came from, so a run is never sent twice. */
  execution_id: string;
  /** The claim body for /api/v1/claims: counts and ids only. */
  body: {
    client: string;
    workflow: string;
    count: number;
    record_id?: string;
    /** Set when record_id is a HubSpot contact the run created or updated: Noticer then checks it exists. */
    destination?: "hubspot_contact";
    expected_every_minutes?: number;
  };
}

const NAME_OK = /[^\p{L}\p{N} ._\-&()/#:+,']/gu;

/** A label the claims endpoint accepts: allowed characters, 1 to 80 long, never an email. */
export function cleanLabel(raw: unknown, fallback: string): string {
  const s = String(raw ?? "").replace(/@/g, " at ").replace(NAME_OK, " ").replace(/\s+/g, " ").trim().slice(0, 80).trim();
  return s || fallback;
}

/** The client a workflow belongs to: an n8n tag "client:Acme Dental", else the connection's label. */
export function clientFor(wf: N8nWorkflow | null | undefined, fallback: string): string {
  for (const t of wf?.tags ?? []) {
    const name = typeof t === "string" ? t : t?.name ?? "";
    const m = /^client\s*:\s*(.+)$/i.exec(name);
    if (m) return cleanLabel(m[1], fallback);
  }
  return cleanLabel(fallback, "n8n");
}

/** Minutes between runs, read from a Schedule Trigger's interval. Null when it can't be told. */
export function expectedEveryMinutes(wf: N8nWorkflow | null | undefined): number | null {
  const trigger = (wf?.nodes ?? []).find((n) => n.type === "n8n-nodes-base.scheduleTrigger");
  const rule = trigger?.parameters?.rule as { interval?: Record<string, unknown>[] } | undefined;
  const first = rule?.interval?.[0];
  if (!first) return null;
  const field = String(first.field ?? "days");
  const n = (k: string, d: number) => {
    const v = Number(first[k] ?? d);
    return Number.isFinite(v) && v > 0 ? v : d;
  };
  const minutes =
    field === "seconds" ? 1 :
    field === "minutes" ? n("minutesInterval", 5) :
    field === "hours" ? n("hoursInterval", 1) * 60 :
    field === "days" ? n("daysInterval", 1) * 1440 :
    field === "weeks" ? n("weeksInterval", 1) * 10080 :
    null;
  if (minutes === null || !Number.isInteger(minutes) || minutes < 1 || minutes > 44_640) return null;
  return minutes;
}

/** Whether n8n keeps successful runs of this workflow. If it doesn't, quiet checks would cry wolf. */
export function keepsSuccessfulRuns(wf: N8nWorkflow | null | undefined): boolean {
  return wf?.settings?.saveDataSuccessExecution !== "none";
}

type Item = { json?: Record<string, unknown> };
const items = (out: (unknown[] | null)[] | undefined): Item[] => ((out?.[0] ?? []) as Item[]).filter((x) => x && typeof x === "object");

/** Items the run's last step put out: the "count" of what the run produced. */
export function itemCount(ex: N8nExecution): number {
  const rd = ex.data?.resultData;
  const last = rd?.lastNodeExecuted;
  if (!rd?.runData || !last || !rd.runData[last]) return 0;
  const runs = rd.runData[last];
  return items(runs[runs.length - 1]?.data?.main).length;
}

/**
 * The first contact id a HubSpot "create or update contact" step returned. Ids only. In n8n's
 * HubSpot node, contact and upsert are the defaults, so a missing setting means exactly that.
 */
export function hubspotRecordId(ex: N8nExecution, wf: N8nWorkflow | null | undefined): string | null {
  const runData = ex.data?.resultData?.runData;
  if (!runData) return null;
  const writesContacts = (n: { type?: string; parameters?: Record<string, unknown> }) =>
    n.type === "n8n-nodes-base.hubspot" &&
    (n.parameters?.resource ?? "contact") === "contact" &&
    (n.parameters?.operation ?? "upsert") === "upsert";
  const hubspotNodes = (wf?.nodes ?? []).filter(writesContacts).map((n) => n.name ?? "");
  for (const name of hubspotNodes) {
    for (const run of runData[name] ?? []) {
      for (const it of items(run?.data?.main)) {
        const j = it.json ?? {};
        const props = (j.properties && typeof j.properties === "object" ? j.properties : {}) as Record<string, unknown>;
        for (const v of [j.id, j.vid, j.contactId, props.hs_object_id]) {
          const s = typeof v === "number" ? String(v) : typeof v === "string" ? v : "";
          if (/^[0-9]{1,20}$/.test(s)) return s;
        }
      }
    }
  }
  return null;
}

const finished = (ex: N8nExecution) =>
  ["success", "error", "crashed"].includes(String(ex.status ?? "")) || (ex.finished === true && ex.status === undefined);

/**
 * New finished runs (id above the cursor), oldest first, as claims. A run that ended in an error
 * claims 0 items, so the fixed rules can mark it as a failure.
 */
export function runsToClaims(
  executions: N8nExecution[],
  opts: { afterId: string | number | null; clientLabel: string; workflows?: Record<string, N8nWorkflow> },
): { claims: ZeroTouchClaim[]; cursor: string | null } {
  const after = opts.afterId === null || opts.afterId === undefined ? null : Number(opts.afterId);
  const fresh = executions
    .filter((e) => finished(e) && e.mode !== "manual" && (after === null || Number(e.id) > after))
    .sort((a, b) => Number(a.id) - Number(b.id));
  const claims = fresh.map((ex) => {
    const wf = ex.workflowData ?? opts.workflows?.[String(ex.workflowId)] ?? null;
    const failed = ex.status === "error" || ex.status === "crashed";
    const record = failed ? null : hubspotRecordId(ex, wf);
    const every = keepsSuccessfulRuns(wf) ? expectedEveryMinutes(wf) : null;
    const body: ZeroTouchClaim["body"] = {
      client: clientFor(wf, opts.clientLabel),
      workflow: cleanLabel(wf?.name, `n8n workflow ${String(ex.workflowId ?? "")}`.trim()),
      count: failed ? 0 : itemCount(ex),
    };
    if (record) {
      body.record_id = record;
      body.destination = "hubspot_contact";
    }
    if (every) body.expected_every_minutes = every;
    return { execution_id: String(ex.id), body };
  });
  const top = executions.reduce<number | null>((m, e) => (Number.isFinite(Number(e.id)) && (m === null || Number(e.id) > m) ? Number(e.id) : m), after);
  return { claims, cursor: top === null ? null : String(top) };
}

export interface ScanWorkflow {
  workflow: string;
  client: string;
  runs: number;
  errors: number;
  empty: number;
  last_run_at: string | null;
}

/**
 * The first look after connecting: per workflow, how many recent runs ended in an error or put
 * out nothing, straight from n8n's own statuses. A summary for the agency, not a signed verdict.
 */
export function scanSummary(executions: N8nExecution[], clientLabel: string, workflows?: Record<string, N8nWorkflow>): ScanWorkflow[] {
  const by = new Map<string, ScanWorkflow>();
  for (const ex of executions) {
    if (!finished(ex) || ex.mode === "manual") continue;
    const wf = ex.workflowData ?? workflows?.[String(ex.workflowId)] ?? null;
    const name = cleanLabel(wf?.name, `n8n workflow ${String(ex.workflowId ?? "")}`.trim());
    const s = by.get(name) ?? { workflow: name, client: clientFor(wf, clientLabel), runs: 0, errors: 0, empty: 0, last_run_at: null };
    s.runs++;
    if (ex.status === "error" || ex.status === "crashed") s.errors++;
    else if (ex.data?.resultData && itemCount(ex) === 0) s.empty++;
    const at = ex.stoppedAt ?? ex.startedAt ?? null;
    if (at && (!s.last_run_at || at > s.last_run_at)) s.last_run_at = at;
    by.set(name, s);
  }
  return [...by.values()].sort((a, b) => b.errors + b.empty - (a.errors + a.empty) || a.workflow.localeCompare(b.workflow));
}
