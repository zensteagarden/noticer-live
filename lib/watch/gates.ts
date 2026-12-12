// Private-workflow gates. A Zap passes each record through a Noticer gate step; Noticer then
// asks the destination itself whether the record really landed, and writes one receipt per
// batch ("Form received 5, CRM has 2").
//
// The check reads the destination only. It never trusts the Zap's own success status.
import "server-only";
import { randomBytes } from "node:crypto";
import { SITE_URL } from "./config";
import { kernelVerify, KernelUnavailable, pythonModule } from "./kernel";

export type Status = "PROVED" | "DISPROVED" | "INCONCLUSIVE";
export type Outcome = "found" | "missing" | "blank_email" | "no_email" | "unreadable";

export const CHECK_TEXT =
  "After the Zap runs, Noticer queries HubSpot for a contact matching the form email. If Zapier reported success and no contact exists, the receipt is Disproved.";

/** The Zapier step that feeds a gate. */
export function gateStep(ingest: string) {
  return {
    app: "Webhooks by Zapier",
    event: "POST",
    url: `${SITE_URL}/api/v1/gate/${ingest}`,
    payload_type: "json",
    data: { email: "the form's email field", run: "optional: {{zap_meta_human_now}}" },
  };
}

export const newIngestToken = () => `ng_${randomBytes(24).toString("hex")}`;

// ---- HubSpot -------------------------------------------------------------------------------
const HS = "https://api.hubapi.com";

export class DestinationError extends Error {
  constructor(message: string, readonly status = 0) {
    super(message);
  }
}

async function hs(token: string, path: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(`${HS}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new DestinationError("HubSpot did not answer in time.");
  }
}

/** Check a HubSpot private-app token: which portal, and that it may read contacts. */
export async function hubspotVerify(token: string): Promise<{ hub_id: string; hint: string; scopes: string[] }> {
  if (!/^pat-[a-z0-9]{2,4}-[0-9a-f-]{20,}$/i.test(token)) {
    throw new DestinationError("That does not look like a HubSpot private app token. It starts with pat-.");
  }
  const info = await hs(token, "/account-info/v3/details");
  if (info.status === 401) throw new DestinationError("HubSpot did not accept that token.", 401);
  if (!info.ok) throw new DestinationError(`HubSpot answered HTTP ${info.status}.`, info.status);
  const details = (await info.json()) as { portalId?: number };
  const probe = await hs(token, "/crm/v3/objects/contacts?limit=1&properties=email");
  if (probe.status === 403) throw new DestinationError("The token works but cannot read contacts. Give the app the crm.objects.contacts.read scope.", 403);
  if (!probe.ok) throw new DestinationError(`HubSpot answered HTTP ${probe.status} when reading contacts.`, probe.status);
  return { hub_id: String(details.portalId ?? ""), hint: `pat-…${token.slice(-4)}`, scopes: ["crm.objects.contacts.read"] };
}

/** Look a contact up by email. Reads the record directly, so it does not wait for the search index. */
async function contactByEmail(token: string, email: string): Promise<{ id: string; email: string | null } | null> {
  const r = await hs(token, `/crm/v3/objects/contacts/${encodeURIComponent(email)}?idProperty=email&properties=email`);
  // 404: no such contact. 400: HubSpot cannot even read the address (a typo), so it cannot hold it either.
  if (r.status === 404 || r.status === 400) return null;
  if (r.status === 401 || r.status === 403) throw new DestinationError("HubSpot refused the token.", r.status);
  if (r.status === 429) throw new DestinationError("HubSpot asked Noticer to slow down.", 429);
  if (!r.ok) throw new DestinationError(`HubSpot answered HTTP ${r.status}.`, r.status);
  const c = (await r.json()) as { id: string; properties?: { email?: string | null } };
  return { id: c.id, email: c.properties?.email ?? null };
}

/** Contacts created in the window with no email at all (what schema drift leaves behind). */
async function blankEmailContacts(token: string, from: Date, to: Date): Promise<{ total: number; ids: string[] }> {
  const r = await hs(token, "/crm/v3/objects/contacts/search", {
    method: "POST",
    body: JSON.stringify({
      filterGroups: [{ filters: [
        { propertyName: "createdate", operator: "BETWEEN", value: String(from.getTime()), highValue: String(to.getTime()) },
        { propertyName: "email", operator: "NOT_HAS_PROPERTY" },
      ] }],
      properties: ["email", "createdate"],
      limit: 100,
    }),
  });
  if (!r.ok) throw new DestinationError(`HubSpot search answered HTTP ${r.status}.`, r.status);
  const out = (await r.json()) as { total?: number; results?: { id: string }[] };
  return { total: out.total ?? 0, ids: (out.results ?? []).map((x) => x.id) };
}

// ---- discovery -----------------------------------------------------------------------------
export interface Discovered {
  id: string;
  name: string;
  reason: string;
  destination: "hubspot_contact";
  checkable: true;
  steps: string[];
  has_filter: boolean;
  gate_hint: string;
}

interface RawStep {
  app: string;
  action: string;
  title: string;
  /** "read" for a trigger, "write" for an action, "search" for a lookup, when known. */
  kind: string;
}

const APP_NAMES: [RegExp, string][] = [
  [/hubspot/i, "HubSpot"], [/filter/i, "Filter"], [/webhook/i, "Webhooks"], [/typeform/i, "Typeform"],
  [/google.?forms?/i, "Google Forms"], [/jotform/i, "Jotform"], [/interfaces?/i, "Interfaces"], [/slack/i, "Slack"],
  [/google.?sheets?|sheets/i, "Google Sheets"], [/formatter/i, "Formatter"], [/paths?/i, "Paths"], [/gmail/i, "Gmail"],
];
const appName = (s: string) => APP_NAMES.find(([re]) => re.test(s))?.[1] ?? (s.replace(/CLIAPI|API|@.*$/g, "").replace(/[-_]/g, " ").trim() || "App");

/** Steps of one Zap, from either a Zapier export (nodes) or the Workflow API (steps). */
function stepsOf(zap: Record<string, unknown>): RawStep[] {
  const steps = zap.steps;
  if (Array.isArray(steps)) {
    return steps.map((s) => {
      const st = s as { action?: unknown; title?: unknown };
      const a = (typeof st.action === "object" && st.action ? st.action : {}) as { key?: string; title?: string; type?: string; action_type?: string; app?: { key?: string; title?: string } | string };
      const app = typeof a.app === "string" ? a.app : a.app?.key ?? a.app?.title ?? "";
      return { app: String(app), action: String(a.key ?? a.title ?? ""), title: String(st.title ?? a.title ?? ""), kind: String(a.action_type ?? a.type ?? "").toLowerCase() };
    });
  }
  const nodes = zap.nodes;
  if (nodes && typeof nodes === "object") {
    const list = Object.values(nodes as Record<string, Record<string, unknown>>);
    // Order by parent chain: root first.
    const byParent = new Map<string, Record<string, unknown>>();
    let root: Record<string, unknown> | undefined;
    for (const n of list) {
      if (n.parent_id === null || n.parent_id === undefined) root = n;
      else byParent.set(String(n.parent_id), n);
    }
    const ordered: Record<string, unknown>[] = [];
    for (let n = root; n && ordered.length < list.length; n = byParent.get(String(n.id))) ordered.push(n);
    const use = ordered.length === list.length ? ordered : list;
    return use.map((n, i) => ({
      app: String(n.selected_api ?? n.app ?? ""), action: String(n.action ?? ""), title: String(n.title ?? ""),
      kind: String(n.type_of ?? (i === 0 && use === ordered ? "read" : "")).toLowerCase(),
    }));
  }
  return [];
}

const isHubspotContactWrite = (s: RawStep) => {
  if (!/hubspot/i.test(s.app) || !/contact/i.test(`${s.action} ${s.title}`)) return false;
  if (s.kind === "read" || s.kind === "search" || s.kind === "filter") return false;
  if (/(find|search|lookup|get_|recent|^new_contact$)/i.test(s.action)) return false;
  return s.kind === "write" || /(create|upsert|add|update)/i.test(`${s.action} ${s.title}`);
};
const isFilter = (s: RawStep) => /filter/i.test(s.app) || /^filter$/i.test(s.action);

/** Parse a pasted Zapier export (or Workflow API page) into a list of Zaps. */
export function parseZapExport(input: unknown): Record<string, unknown>[] {
  const root = input as Record<string, unknown> | unknown[];
  const arr = Array.isArray(root) ? root : Array.isArray(root?.zaps) ? root.zaps : Array.isArray(root?.data) ? root.data : root && typeof root === "object" && ("nodes" in root || "steps" in root) ? [root] : [];
  return (arr as unknown[]).filter((z): z is Record<string, unknown> => !!z && typeof z === "object").slice(0, 500);
}

/** Only Zaps with an outcome Noticer can read in the destination. Everything else is left out. */
export function discover(zaps: Record<string, unknown>[]): Discovered[] {
  const out: Discovered[] = [];
  for (const z of zaps) {
    const steps = stepsOf(z);
    if (!steps.length || !steps.some(isHubspotContactWrite)) continue;
    const id = `zap_${String(z.id ?? "").replace(/[^A-Za-z0-9_-]/g, "") || Math.random().toString(36).slice(2, 10)}`;
    const name = String(z.title ?? z.name ?? "").trim() || `${appName(steps[0].app)} → Create HubSpot contact`;
    const hasFilter = steps.some(isFilter);
    out.push({
      id,
      name: name.slice(0, 200),
      reason: "Contact can be confirmed in HubSpot after the Zap runs.",
      destination: "hubspot_contact",
      checkable: true,
      steps: steps.map((s) => `${appName(s.app)}${s.title ? `: ${s.title}` : s.action ? `: ${s.action.replace(/_/g, " ")}` : ""}`),
      has_filter: hasFilter,
      gate_hint: hasFilter
        ? "Place the gate right after the trigger, before the Filter, so records the filter drops are still counted."
        : "Place the gate right after the trigger.",
    });
  }
  return out;
}

// ---- judging -------------------------------------------------------------------------------
export interface GateEvent {
  id: string;
  email: string | null;
  masked: string | null;
  run_ref: string | null;
  reported: string | null;
  received_at: string;
}
export interface GateInfo {
  id: string;
  owner: string;
  workflow_id: string;
  workflow_name: string;
  destination: string;
  placement: string;
  check_config: Record<string, unknown>;
}

const RULES = `import json
from solution import EVIDENCE

E = json.loads(EVIDENCE)

def test_destination_was_read():
    assert E["read_ok"] is True

def test_every_record_reached_the_destination():
    assert E["received"] > 0
    assert E["missing"] == 0

def test_records_kept_their_email():
    assert E["no_email"] == 0
    assert E["blank_on_record"] == 0
`;

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

export interface GateJudgement {
  results: { id: string; outcome: Outcome; contact_id: string | null }[];
  receipt: {
    reference: string;
    status: Status;
    claimed: Record<string, unknown>;
    observed: Record<string, unknown>;
    finding: string;
    evidence: Record<string, unknown>;
    window_start: string;
    window_end: string;
  };
  kernel: Record<string, unknown> | null;
  /** True when the destination could not be read: the events go back for another try. */
  retry: boolean;
}

export async function judgeGate(gate: GateInfo, events: GateEvent[], token: string | null): Promise<GateJudgement> {
  const start = new Date(events[0].received_at);
  const end = new Date(events[events.length - 1].received_at);
  const reference = `${gate.workflow_name} · ${events.length} record${events.length === 1 ? "" : "s"} · ${start.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const claimed = { source: "Zap gate", form_received: events.length, zapier_reported: events.some((e) => e.reported) ? events.map((e) => e.reported ?? "").filter(Boolean)[0] : "success" };
  const base = { reference, claimed, window_start: start.toISOString(), window_end: end.toISOString() };

  const results: GateJudgement["results"] = [];
  let readError: string | null = null;
  if (!token) readError = "The HubSpot connection was removed, so nothing could be read.";
  if (!readError) {
    // A few lookups at a time: fast enough for a batch, well inside HubSpot's rate limit.
    const out: (GateJudgement["results"][number] | undefined)[] = new Array(events.length);
    let next = 0;
    const worker = async () => {
      while (!readError && next < events.length) {
        const i = next++;
        const e = events[i];
        if (!e.email) {
          out[i] = { id: e.id, outcome: "no_email", contact_id: null };
          continue;
        }
        try {
          const c = await contactByEmail(token!, e.email);
          out[i] = { id: e.id, outcome: !c ? "missing" : c.email ? "found" : "blank_email", contact_id: c?.id ?? null };
        } catch (err) {
          readError = (err as Error).message;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, events.length) }, worker));
    if (!readError) results.push(...(out as GateJudgement["results"]));
  }
  // Contacts created with no email at all, looked for only when this batch itself shows records
  // with an empty email. Portal-wide, so it is context in the receipt, never the reason for a verdict.
  let blank = { total: 0, ids: [] as string[] };
  if (!readError && results.some((r) => r.outcome === "no_email")) {
    try {
      // A little slack before the first record: HubSpot stamps createdate when it writes the record.
      blank = await blankEmailContacts(token!, new Date(start.getTime() - 60_000), new Date(Date.now()));
    } catch {
      blank = { total: 0, ids: [] };
    }
  }

  if (readError) {
    // Keep retrying for 30 minutes. After that, settle it: an Inconclusive receipt, and the
    // records' emails are wiped like any other checked record.
    const giveUp = Date.now() - start.getTime() >= 30 * 60_000;
    return {
      results: giveUp ? events.map((e) => ({ id: e.id, outcome: "unreadable" as const, contact_id: null })) : [],
      receipt: {
        ...base, status: "INCONCLUSIVE",
        observed: { crm_has: null, read_error: readError },
        finding: `HubSpot could not be read (${readError}) Nothing was certified. Missing evidence is never counted as success.`,
        evidence: { destination: "hubspot_contact", read_ok: false },
      },
      kernel: null,
      retry: !giveUp,
    };
  }

  const found = results.filter((r) => r.outcome === "found").length;
  const missing = results.filter((r) => r.outcome === "missing").length;
  const noEmail = results.filter((r) => r.outcome === "no_email").length;
  const blankOnRecord = results.filter((r) => r.outcome === "blank_email").length;
  const observed = { crm_has: found, missing, records_without_email: noEmail, records_with_blank_email: blankOnRecord, portal_contacts_without_email_in_window: blank.total };
  const evidence = {
    destination: "hubspot_contact",
    read_ok: true,
    received: events.length,
    found,
    missing,
    no_email: noEmail,
    blank_on_record: blankOnRecord,
    portal_blank_contacts_in_window: blank.total,
    portal_blank_contact_ids: blank.ids.slice(0, 20),
    method: "HubSpot CRM v3: contact read by email (idProperty=email); contact search for records created in the window without an email",
  };

  const problems: string[] = [];
  if (missing) problems.push(`Form received ${events.length}, CRM has ${found}. ${plural(missing, "contact")} never reached HubSpot while the Zap reported success.`);
  const malformed = events.filter((e) => e.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.email) && results.find((r) => r.id === e.id)?.outcome === "missing").length;
  if (malformed) problems.push(`${malformed} of them had an email that is not a valid address, so HubSpot could not take it.`);
  if (noEmail) {
    problems.push(`${plural(noEmail, "record")} reached the gate with an empty email: the form field the Zap maps may have been renamed.`);
    if (blank.total) problems.push(`HubSpot shows ${plural(blank.total, "contact")} created without an email in this window.`);
  }
  if (blankOnRecord) problems.push(`${plural(blankOnRecord, "contact")} exist in HubSpot with a blank email.`);
  const okText = `Form received ${events.length}, CRM has ${found}. Every record was found in HubSpot by its email.`;

  let status: Status;
  let finding: string;
  let kernel: Record<string, unknown> | null = null;
  let retry = false;
  try {
    const k = await kernelVerify("noticer-gates/v1", pythonModule({ EVIDENCE: JSON.stringify(evidence) }), RULES);
    status = k.verdict === "PASS" ? "PROVED" : "DISPROVED";
    finding = status === "PROVED" ? okText : problems.join(" ") || "The kernel found a problem with this batch. See the signed receipt.";
    kernel = k.receiptRecord;
  } catch (e) {
    console.error("[gates] kernel did not judge:", e instanceof KernelUnavailable ? e.message : (e as Error).message);
    status = "INCONCLUSIVE";
    // The kernel host may be restarting: try again for up to 30 minutes before settling on "not certified".
    retry = Date.now() - start.getTime() < 30 * 60_000;
    finding = `${problems.length ? problems.join(" ") + " " : okText + " "}The verification kernel could not be reached, so this receipt is not certified.`;
  }
  return { results, receipt: { ...base, status, observed, finding, evidence }, kernel, retry };
}
