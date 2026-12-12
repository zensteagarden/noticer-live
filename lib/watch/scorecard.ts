// The monthly proof scorecard for one client: built only from what the report already holds.
// Pure functions. When a number cannot be worked out from the data, it is null and a note says
// why; nothing is estimated.

export type Verdict = "PROVED" | "DISPROVED" | "INCONCLUSIVE";

export interface ScorecardInput {
  /** "YYYY-MM" */
  month: string;
  /** The time of the reading (request time), in ms. */
  nowMs: number;
  workflows: { proved: number; disproved: number; inconclusive: number }[];
  problems: { at: string; fixed_at: string | null }[];
  /** The report's check list. It is cut at `receiptsCap` rows, newest first; used only when complete. */
  receipts: { at: string; verdict: Verdict }[];
  receiptsCap: number;
  /** Checks per UTC day from watch_report_days (migration 007), or null when not available. */
  days: { day: string; checks: number; proved: number; first_at: string }[] | null;
}

export interface Scorecard {
  runsChecked: number;
  verified: number;
  notCertified: number;
  failuresCaught: number;
  /** Median minutes from a caught failure to the next verified run. Null when nothing was fixed. */
  medianRecoveryMinutes: number | null;
  recovered: number;
  /** Days (UTC) with at least one check where every check was verified. */
  fullProofDays: number | null;
  daysChecked: number | null;
  /** Share of time, from the month's first check to now (or month end), with no open failure. */
  proofUptimePct: number | null;
  notes: string[];
}

const monthBounds = (ym: string) => {
  const from = Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1);
  const to = Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 1);
  return { from, to };
};

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export function buildScorecard(i: ScorecardInput): Scorecard {
  const notes: string[] = [];
  const verified = i.workflows.reduce((a, w) => a + w.proved, 0);
  const failuresCaught = i.workflows.reduce((a, w) => a + w.disproved, 0);
  const notCertified = i.workflows.reduce((a, w) => a + w.inconclusive, 0);
  const runsChecked = verified + failuresCaught + notCertified;

  const fixes = i.problems.filter((p) => p.fixed_at).map((p) => (new Date(p.fixed_at!).getTime() - new Date(p.at).getTime()) / 60_000);
  const med = median(fixes);
  const medianRecoveryMinutes = med === null ? null : Math.max(1, Math.round(med));
  if (failuresCaught > fixes.length) notes.push(`${failuresCaught - fixes.length} of ${failuresCaught} failures had no verified run after them yet, so they are not in the recovery time.`);

  // Day by day: from the database when migration 007 is applied, else from the check list when
  // that list is complete for the month.
  let days = i.days;
  if (!days && runsChecked > 0 && i.receipts.length === runsChecked && i.receipts.length < i.receiptsCap) {
    const by = new Map<string, { day: string; checks: number; proved: number; first_at: string }>();
    for (const r of i.receipts) {
      const day = r.at.slice(0, 10);
      const d = by.get(day) ?? { day, checks: 0, proved: 0, first_at: r.at };
      d.checks += 1;
      if (r.verdict === "PROVED") d.proved += 1;
      if (r.at < d.first_at) d.first_at = r.at;
      by.set(day, d);
    }
    days = [...by.values()];
  }

  let fullProofDays: number | null = null;
  let daysChecked: number | null = null;
  let proofUptimePct: number | null = null;
  if (runsChecked === 0) {
    fullProofDays = 0;
    daysChecked = 0;
  } else if (!days) {
    notes.push("Days with full proof and uptime of proof need the day-by-day counts, which are not available for this month yet.");
  } else {
    daysChecked = days.length;
    fullProofDays = days.filter((d) => d.checks > 0 && d.proved === d.checks).length;

    // Uptime of proof: from the first check of the month to now (or the month's end), the share
    // of time with no caught failure still waiting for a verified run.
    const { to } = monthBounds(i.month);
    const start = Math.min(...days.map((d) => new Date(d.first_at).getTime()));
    const end = Math.min(to, i.nowMs);
    if (Number.isFinite(start) && end > start) {
      const spans = i.problems
        .map((p) => [Math.max(start, new Date(p.at).getTime()), Math.min(end, p.fixed_at ? new Date(p.fixed_at).getTime() : end)] as const)
        .filter(([a, b]) => b > a)
        .sort((a, b) => a[0] - b[0]);
      let down = 0;
      let curA = -1;
      let curB = -1;
      for (const [a, b] of spans) {
        if (a > curB) {
          if (curB > curA) down += curB - curA;
          curA = a;
          curB = b;
        } else if (b > curB) curB = b;
      }
      if (curB > curA) down += curB - curA;
      proofUptimePct = Math.round((1 - down / (end - start)) * 1000) / 10;
      notes.push("Uptime of proof counts from the first check this month. A failure caught last month and still open is not counted.");
    }
  }

  return { runsChecked, verified, notCertified, failuresCaught, medianRecoveryMinutes, recovered: fixes.length, fullProofDays, daysChecked, proofUptimePct, notes };
}
