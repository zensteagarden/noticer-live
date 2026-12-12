// The caught receipt: one run's "said vs found", its timeline, the fix and the signature,
// built from what the database stores for a claim. Pure functions, used by the server pages
// (/r/<id>, its image) and by the phone ledger in the browser.
//
// Nothing here reveals how the kernel judges. The numbers shown are the run's own claim, the
// agency's own expected range or interval, and the plain-English finding already on the claim.

export type V = "ok" | "mid" | "bad";
export type Verdict = "PROVED" | "INCONCLUSIVE" | "DISPROVED";
export const V_OF: Record<Verdict, V> = { PROVED: "ok", INCONCLUSIVE: "mid", DISPROVED: "bad" };

/** The fields of one claim that a receipt needs. */
export type ClaimFacts = {
  public_id: string;
  kind: "run" | "missed";
  verdict: Verdict;
  claimed_count: number | string | null;
  record_id: string | null;
  on_time: boolean | null;
  in_range: boolean | null;
  outside: string | null;
  finding: string;
  receipt_id: string | null;
  created_at: string;
  alerted_at?: string | null;
  workflow: string;
  client: string;
  expected_every_minutes?: number | null;
  expected_min?: number | string | null;
  expected_max?: number | string | null;
  fixed_at?: string | null;
};

export type Side = { label: string; value: string; unit: string };
export type Step = { at: string; color: "grey" | "red" | "blue" | "green" | "orange"; text: string };
export type Slip = {
  v: V;
  id: string;
  title: string;
  workflow: string;
  client: string;
  at: string;
  said: Side;
  found: Side;
  steps: Step[];
  fixMinutes: number | null;
  receiptId: string | null;
  alertedAt: string | null;
};

const num = (x: number | string | null | undefined) => (x === null || x === undefined || x === "" ? null : Number(x));
const fmt = (n: number) => n.toLocaleString("en-US");

/** "3 hours" -> "3 h", "45 minutes" -> "45 min", "2 days" -> "2 d". */
function shortDur(s: string) {
  const m = s.match(/(\d+)\s*(minute|hour|day)/);
  if (!m) return s;
  return `${m[1]} ${m[2] === "minute" ? "min" : m[2] === "hour" ? "h" : "d"}`;
}
function minsLabel(m: number) {
  return m < 120 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
}

/** The two big numbers: what the workflow said, and what Noticer found. */
export function saidFound(c: ClaimFacts): { said: Side; found: Side } {
  const v = V_OF[c.verdict];
  const count = num(c.claimed_count);
  const min = num(c.expected_min);
  const max = num(c.expected_max);
  const saidRun: Side = count !== null
    ? { label: "Workflow said", value: fmt(count), unit: count === 1 ? "item done" : "items done" }
    : { label: "Workflow said", value: "1", unit: "record made" };

  if (c.kind === "missed") {
    const quiet = c.finding.match(/arrived for ([^.]+?)\./)?.[1];
    return {
      said: { label: "Expected a run", value: c.expected_every_minutes ? minsLabel(c.expected_every_minutes) : "on time", unit: "apart" },
      found: { label: "Noticer found", value: quiet ? shortDur(quiet) : "No run", unit: "with no run" },
    };
  }
  if (v === "mid") return { said: saidRun, found: { label: "Noticer found", value: "?", unit: "could not check" } };
  if (v === "ok") {
    return {
      said: saidRun,
      // Noticer checks that the result exists and the count is normal; it does not count items at
      // the target, so it never repeats the claimed number as if it had measured it.
      found: c.outside === "match"
        ? { label: "Noticer found", value: "Yes", unit: "result at the target" }
        : { label: "Noticer found", value: "OK", unit: "count in usual range" },
    };
  }
  // Disproved: say what went wrong, most concrete first.
  if (c.outside === "mismatch") {
    const http = c.finding.match(/answered HTTP (\d+)/)?.[1];
    return { said: saidRun, found: http ? { label: "Target answered", value: http, unit: "an HTTP error" } : { label: "At the target", value: "0", unit: "found" } };
  }
  if (c.in_range === false && count !== null) {
    const learned = c.finding.match(/range of (\S+) to (\S+) \(/);
    const lo = min ?? (learned && learned[1] !== "any" ? Number(learned[1]) : null) ?? (c.finding.includes("at least 1") ? 1 : null);
    const hi = max ?? (learned && learned[2] !== "any" ? Number(learned[2]) : null);
    const range = lo !== null && hi !== null ? `${fmt(lo)}–${fmt(hi)}` : lo !== null ? `${fmt(lo)}+` : hi !== null ? `≤${fmt(hi)}` : "?";
    return { said: { label: "Workflow said", value: fmt(count), unit: "items, success" }, found: { label: "Normal is", value: range, unit: "items a run" } };
  }
  if (c.on_time === false) {
    const gap = c.finding.match(/arrived ([^.]+?) after the last/)?.[1];
    return {
      said: { label: "Expected a run", value: c.expected_every_minutes ? minsLabel(c.expected_every_minutes) : "on time", unit: "apart" },
      found: { label: "Run arrived", value: gap ? shortDur(gap) : "late", unit: "after the last" },
    };
  }
  return { said: saidRun, found: { label: "Noticer found", value: "0", unit: "of it" } };
}

const TITLE: Record<V, string> = { bad: "Failure caught", ok: "Run verified", mid: "Not confirmed" };

export function slipOf(c: ClaimFacts): Slip {
  const v = V_OF[c.verdict];
  const { said, found } = saidFound(c);
  const steps: Step[] = [
    c.kind === "missed"
      ? { at: c.created_at, color: "grey", text: "The expected run did not arrive." }
      : { at: c.created_at, color: "grey", text: "The workflow reported the run as a success." },
  ];
  if (v === "bad") steps.push({ at: c.created_at, color: "red", text: `Noticer caught it. ${c.finding}` });
  if (v === "ok") steps.push({ at: c.created_at, color: "green", text: "Noticer checked it and the result is there." });
  if (v === "mid") steps.push({ at: c.created_at, color: "orange", text: `${c.finding} Missing evidence is never counted as a pass.` });
  if (v === "bad" && c.alerted_at) steps.push({ at: c.alerted_at, color: "blue", text: "Alert sent to the team, with this receipt." });
  const fixMinutes = v === "bad" && c.fixed_at ? Math.max(1, Math.round((new Date(c.fixed_at).getTime() - new Date(c.created_at).getTime()) / 60000)) : null;
  if (v === "bad" && c.fixed_at) steps.push({ at: c.fixed_at, color: "green", text: "Fixed. The next run was checked and verified." });
  return {
    v, id: c.public_id, title: TITLE[v], workflow: c.workflow, client: c.client, at: c.created_at,
    said, found, steps, fixMinutes, receiptId: c.receipt_id, alertedAt: c.alerted_at ?? null,
  };
}

export function fixLabel(m: number) {
  return m < 120 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
}

/** "9f3a 71c0 … c21e" from a 64-hex receipt id. */
export function shortHash(h: string) {
  return `${h.slice(0, 4)} ${h.slice(4, 8)} … ${h.slice(-4)}`;
}

/** The one-line headline used for link previews and share text. */
export function headline(s: Slip) {
  if (s.v === "bad") return s.fixMinutes !== null ? `Failure caught and fixed in ${fixLabel(s.fixMinutes)}` : "Failure caught by Noticer";
  if (s.v === "ok") return `${s.workflow}: run verified`;
  return `${s.workflow}: not confirmed yet`;
}

/** Clock and date in a given time zone (UTC on the server until the browser takes over). */
export function clockIn(iso: string, tz?: string) {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: tz });
}
export function dateIn(iso: string, tz?: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: tz });
}

/** Sample slip for the front door and empty states. */
export const SAMPLE: Slip = {
  v: "bad",
  id: "7Kq2xW",
  title: "Failure caught",
  workflow: "Lead capture to CRM",
  client: "Brightline Dental",
  at: "2026-12-11T11:00:00Z",
  said: { label: "n8n said", value: "14", unit: "leads added" },
  found: { label: "HubSpot had", value: "0", unit: "new leads" },
  steps: [
    { at: "2026-12-11T11:00:00Z", color: "grey", text: "n8n reported the run as a success." },
    { at: "2026-12-11T11:00:00Z", color: "red", text: "Noticer checked HubSpot and found 0 of 14." },
    { at: "2026-12-11T11:01:00Z", color: "blue", text: "Alert sent to Slack, with this receipt." },
    { at: "2026-12-11T11:22:00Z", color: "green", text: "Fixed. All 14 leads confirmed in HubSpot." },
  ],
  fixMinutes: 22,
  receiptId: "9f3a71c0000000000000000000000000000000000000000000000000000c21e",
  alertedAt: "2026-12-11T11:01:00Z",
};
