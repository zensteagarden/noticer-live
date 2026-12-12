// Claims: what a client workflow says it just did ("14 leads added"), checked three ways.
//
//   1. On time: did this run arrive within the expected interval since the last one?
//   2. Normal range: is the count inside the range the agency set, or the range learned
//      from this workflow's own recent runs?
//   3. Outside read (optional): where the result is readable from outside, does it exist?
//
// The website gathers the facts; the private kernel judges them and signs the receipt.
// Missing evidence or no receipt is INCONCLUSIVE, never a pass.
// Privacy: only counts and record ids are accepted. No names, emails or message contents.
import "server-only";
import { KernelUnavailable, kernelVerify, pythonModule } from "./kernel";
import { FetchBlocked, safeFetch } from "./safe-fetch";

export type Verdict = "PROVED" | "DISPROVED" | "INCONCLUSIVE";

export interface ClaimInput {
  client: string;
  workflow: string;
  count: number | null;
  record_id: string | null;
  expected_every_minutes: number | null;
  expected_min: number | null;
  expected_max: number | null;
  target_url: string | null;
  target_contains: string | null;
  /** Where the record_id should exist, read through the agency's own connection: "hubspot_contact". */
  destination?: "hubspot_contact" | null;
}

/** What a destination read found: the same evidence shape as an outside read of a public target. */
export interface DestinationRead {
  status: number;
  found: boolean | null;
  expect: string | null;
  /** Shown in findings, e.g. "HubSpot". */
  where: string;
}

export interface Flow {
  id: string;
  name: string;
  expected_every_minutes: number | null;
  expected_min: number | null;
  expected_max: number | null;
  target_url: string | null;
  last_claim_at: string | null;
}

export interface Judgement {
  claim: {
    kind: "run" | "missed";
    count: number | null;
    record_id: string | null;
    verdict: Verdict;
    on_time: boolean | null;
    in_range: boolean | null;
    outside: "none" | "match" | "mismatch" | "unreadable";
    finding: string;
    latency_ms: number;
  };
  receipt: Record<string, unknown> | null;
}

const ALLOWED = new Set(["client", "workflow", "count", "record_id", "expected_every_minutes", "expected_min", "expected_max", "target_url", "target_contains", "destination"]);
const NAME = /^[\p{L}\p{N} ._\-&()/#:+,']{1,80}$/u;
const ID = /^[A-Za-z0-9._:\-/#]{1,128}$/;

/** Validate a claim body. Anything that could carry personal data is refused. */
export function parseClaim(body: unknown): { ok: true; claim: ClaimInput } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send a JSON object." };
  const b = body as Record<string, unknown>;
  const extra = Object.keys(b).filter((k) => !ALLOWED.has(k));
  if (extra.length) {
    return { ok: false, error: `Only counts and ids are accepted. Remove: ${extra.slice(0, 5).join(", ")}. Allowed fields: ${[...ALLOWED].join(", ")}.` };
  }
  const str = (k: string) => (b[k] === undefined || b[k] === null ? null : typeof b[k] === "string" || typeof b[k] === "number" ? String(b[k]).trim() : undefined);
  const num = (k: string) => (b[k] === undefined || b[k] === null || b[k] === "" ? null : Number(b[k]));

  const client = str("client");
  const workflow = str("workflow");
  if (!client || !NAME.test(client) || client.includes("@")) return { ok: false, error: "client must be a short label (1 to 80 letters, numbers or simple punctuation, no email addresses)." };
  if (!workflow || !NAME.test(workflow) || workflow.includes("@")) return { ok: false, error: "workflow must be a short label (1 to 80 letters, numbers or simple punctuation, no email addresses)." };

  const record = str("record_id");
  if (record === undefined || (record !== null && (!ID.test(record) || record.includes("@")))) return { ok: false, error: "record_id must be an id (letters, numbers and . _ : - / #, up to 128), never a name or email." };
  const contains = str("target_contains");
  if (contains === undefined || (contains !== null && (!ID.test(contains) || contains.includes("@")))) return { ok: false, error: "target_contains must be an id (letters, numbers and . _ : - / #, up to 128)." };

  const count = num("count");
  if (count !== null && (!Number.isFinite(count) || count < 0 || count > 1e9)) return { ok: false, error: "count must be a number from 0 to 1,000,000,000." };
  if (count === null && record === null) return { ok: false, error: "Send a count, a record_id, or both." };

  const every = num("expected_every_minutes");
  if (every !== null && (!Number.isInteger(every) || every < 1 || every > 44_640)) return { ok: false, error: "expected_every_minutes must be a whole number of minutes from 1 to 44640 (31 days)." };
  const min = num("expected_min");
  const max = num("expected_max");
  if ((min !== null && !Number.isFinite(min)) || (max !== null && !Number.isFinite(max)) || (min !== null && max !== null && min > max)) {
    return { ok: false, error: "expected_min and expected_max must be numbers, with min not above max." };
  }

  let target = str("target_url");
  if (target === undefined) return { ok: false, error: "target_url must be a web address." };
  if (target !== null) {
    try {
      const u = new URL(target);
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
      if (u.username || u.password) return { ok: false, error: "target_url must not contain a login." };
      if (target.length > 500) throw new Error();
      target = u.href;
    } catch {
      return { ok: false, error: "target_url must be a public http or https address." };
    }
  }

  const dest = b.destination === undefined || b.destination === null || b.destination === "" ? null : b.destination;
  if (dest !== null && dest !== "hubspot_contact") return { ok: false, error: 'destination must be "hubspot_contact".' };
  if (dest !== null && record === null) return { ok: false, error: "A destination check needs the record_id to look for." };
  if (dest !== null && target !== null) return { ok: false, error: "Send either destination or target_url, not both." };

  return { ok: true, claim: { client, workflow, count, record_id: record, expected_every_minutes: every, expected_min: min, expected_max: max, target_url: target, target_contains: contains, destination: dest } };
}

/** The normal range for a count: the agency's own bounds, else learned from recent runs. */
export function normalRange(flow: Pick<Flow, "expected_min" | "expected_max">, history: number[]): { min: number | null; max: number | null; source: string } {
  if (flow.expected_min !== null || flow.expected_max !== null) {
    return { min: flow.expected_min === null ? null : Number(flow.expected_min), max: flow.expected_max === null ? null : Number(flow.expected_max), source: "set by you" };
  }
  if (history.length >= 5) {
    const lo = Math.min(...history);
    const hi = Math.max(...history);
    return { min: lo === 0 ? 0 : Math.floor(lo / 2), max: Math.max(hi * 3, hi + 10), source: `learned from the last ${history.length} runs` };
  }
  // Until there is history, a run that "succeeds" with nothing is the case to catch.
  return { min: 1, max: null, source: "default: at least 1 until a normal range is learned" };
}

const RULES = `import json
from solution import EVIDENCE

E = json.loads(EVIDENCE)

def test_arrived_on_time():
    t = E["timing"]
    if t["expected_every"] is None or t["minutes_since_last"] is None:
        return
    assert t["minutes_since_last"] <= t["expected_every"] * 1.5

def test_count_in_normal_range():
    r = E["range"]
    if r["count"] is None:
        return
    if r["min"] is not None:
        assert r["count"] >= r["min"]
    if r["max"] is not None:
        assert r["count"] <= r["max"]

def test_result_exists_where_it_should():
    o = E["outside"]
    if not o["checked"]:
        return
    assert 200 <= o["status"] < 300
    if o["expect"] is not None:
        assert o["found"] is True
`;

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const mins = (m: number) => (m < 120 ? plural(m, "minute") : m < 2880 ? plural(Math.round(m / 60), "hour") : plural(Math.round(m / 1440), "day"));

async function judge(evidence: Record<string, unknown>, problems: string[], okText: string, started: number, base: Omit<Judgement["claim"], "verdict" | "finding" | "latency_ms">): Promise<Judgement> {
  try {
    const k = await kernelVerify("noticer-claims/v1", pythonModule({ EVIDENCE: JSON.stringify(evidence) }), RULES);
    const proved = k.verdict === "PASS";
    return {
      claim: {
        ...base,
        verdict: proved ? "PROVED" : "DISPROVED",
        finding: proved ? okText : problems.length ? problems.join(" ") : "The kernel found a problem with this run. See the signed receipt.",
        latency_ms: Math.round(performance.now() - started),
      },
      receipt: k.receiptRecord,
    };
  } catch (e) {
    console.error("[claims] kernel did not judge:", e instanceof KernelUnavailable ? e.message : (e as Error).message);
    return {
      claim: { ...base, verdict: "INCONCLUSIVE", finding: "The verification kernel could not be reached, so nothing was certified. Missing evidence is never counted as success.", latency_ms: Math.round(performance.now() - started) },
      receipt: null,
    };
  }
}

/** Judge one run's claim. */
export async function judgeClaim(
  c: ClaimInput,
  flow: Flow,
  history: number[],
  opts: { destinationRead?: (c: ClaimInput) => Promise<DestinationRead> } = {},
): Promise<Judgement> {
  const started = performance.now();
  const every = flow.expected_every_minutes;
  const since = flow.last_claim_at ? Math.round((Date.now() - new Date(flow.last_claim_at).getTime()) / 60_000) : null;
  const range = normalRange(flow, history);

  const onTime = every === null || since === null ? null : since <= every * 1.5;
  const inRange = c.count === null ? null : (range.min === null || c.count >= range.min) && (range.max === null || c.count <= range.max);

  // Outside read, when a target is known.
  const target = c.target_url ?? flow.target_url;
  const expect = c.target_contains ?? (target && c.record_id ? c.record_id : null);
  let outside: Judgement["claim"]["outside"] = "none";
  let outsideEv: Record<string, unknown> = { checked: false, status: 0, expect: null, found: null };
  let where = "the target";
  if (c.destination && c.record_id) {
    // The record is read in the agency's own app (HubSpot) through its connection. The evidence has
    // the same shape as a public target read, and the same rule judges it.
    where = "HubSpot";
    try {
      if (!opts.destinationRead) throw new Error("no destination reader");
      const d = await opts.destinationRead(c);
      where = d.where;
      outsideEv = { checked: true, status: d.status, expect: d.expect, found: d.found };
      outside = d.status >= 200 && d.status < 300 && d.found !== false ? "match" : "mismatch";
    } catch (e) {
      return {
        claim: {
          kind: "run", count: c.count, record_id: c.record_id, verdict: "INCONCLUSIVE", on_time: onTime, in_range: inRange, outside: "unreadable",
          finding: `${where} could not be read (${(e as Error).message}), so the record was not checked. Missing evidence is never counted as success.`,
          latency_ms: Math.round(performance.now() - started),
        },
        receipt: null,
      };
    }
  } else if (target) {
    try {
      const r = await safeFetch(target, { timeoutMs: 8000, maxBytes: 1_000_000 });
      const found = expect === null ? null : r.body.includes(expect);
      outsideEv = { checked: true, status: r.status, expect, found };
      outside = r.status >= 200 && r.status < 300 && found !== false ? "match" : "mismatch";
    } catch (e) {
      const why = e instanceof FetchBlocked ? "is not a public address" : /timeout/i.test((e as Error).message) ? "did not answer in time" : "could not be reached";
      return {
        claim: {
          kind: "run", count: c.count, record_id: c.record_id, verdict: "INCONCLUSIVE", on_time: onTime, in_range: inRange, outside: "unreadable",
          finding: `The target ${why}, so the result could not be checked from outside. Missing evidence is never counted as success.`,
          latency_ms: Math.round(performance.now() - started),
        },
        receipt: null,
      };
    }
  }

  const problems: string[] = [];
  if (onTime === false) problems.push(`This run arrived ${mins(since!)} after the last one; it was expected every ${mins(every!)}.`);
  if (inRange === false) {
    problems.push(
      c.count === 0 && range.min !== null && range.min > 0
        ? `The run reported success with 0 items (normal range ${range.source}).`
        : `The count ${c.count} is outside the normal range of ${range.min ?? "any"} to ${range.max ?? "any"} (${range.source}).`,
    );
  }
  if (outside === "mismatch") {
    const st = outsideEv.status as number;
    if (outsideEv.found === false && where !== "the target") problems.push(`${where} has no record ${String(outsideEv.expect)}, so the claimed result never landed.`);
    else problems.push(st < 200 || st >= 300 ? `The target answered HTTP ${st}, so the result is not where it should be.` : `The target does not show ${expect}, so the claimed result is not there.`);
  }

  const parts = [
    c.count !== null ? `${plural(c.count, "item")} claimed, inside the normal range (${range.source})` : `record ${c.record_id} claimed`,
    onTime === true ? "arrived on time" : null,
    outside === "match" ? (where !== "the target" ? `record ${String(outsideEv.expect)} confirmed in ${where}` : expect ? `${expect} confirmed at the target` : "the target answered normally") : null,
  ].filter(Boolean);
  const okText = `Verified: ${parts.join("; ")}.`;

  return judge(
    {
      timing: { expected_every: every, minutes_since_last: since },
      range: { count: c.count, min: range.min, max: range.max },
      outside: outsideEv,
    },
    problems,
    okText,
    started,
    { kind: "run", count: c.count, record_id: c.record_id, on_time: onTime, in_range: inRange, outside },
  );
}

/** Judge a workflow that went quiet: no run arrived in time. */
export async function judgeMissed(flow: Flow, minutesSince: number): Promise<Judgement> {
  const started = performance.now();
  const every = flow.expected_every_minutes!;
  return judge(
    {
      timing: { expected_every: every, minutes_since_last: minutesSince },
      range: { count: null, min: null, max: null },
      outside: { checked: false, status: 0, expect: null, found: null },
    },
    [`No run has arrived for ${mins(minutesSince)}. It was expected every ${mins(every)}. The workflow may have stopped triggering.`],
    "A late run was checked and found within its window.",
    started,
    { kind: "missed", count: null, record_id: null, on_time: false, in_range: null, outside: "none" },
  );
}
