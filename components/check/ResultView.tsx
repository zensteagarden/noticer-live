// The result of one check, as the person who ran it and anyone they share it with see it.
// Plain data in, no hooks, so it renders the same on the server and in the browser.
import type { PublicCheck } from "@/lib/checker/types";

const MEANING: Record<string, string> = {
  PROVED: "The independent evidence supports this claim.",
  DISPROVED: "The independent evidence contradicts this claim.",
  INCONCLUSIVE: "There is not enough independent evidence to say whether this claim is true or false.",
};

const STANCE: Record<string, string> = {
  supports: "Supports the claim",
  contradicts: "Contradicts the claim",
  unclear: "No clear answer",
};

export function VerdictMark({ v }: { v: string }) {
  return (
    <svg className="nck-mark" viewBox="0 0 52 52" aria-hidden="true" focusable="false">
      <rect x="1.5" y="1.5" width="49" height="49" fill="none" stroke="currentColor" strokeWidth="3" />
      {v === "PROVED" && <path d="M14 27 L22.5 35.5 L38.5 17" fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="square" />}
      {v === "DISPROVED" && <path d="M16 16 L36 36 M36 16 L16 36" fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="square" />}
      {v === "INCONCLUSIVE" && <path d="M15 26 H37" fill="none" stroke="currentColor" strokeWidth="4.5" strokeLinecap="square" />}
    </svg>
  );
}

function host(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function when(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return `${d.toISOString().slice(0, 10)} at ${d.toISOString().slice(11, 16)} UTC`;
}

export function ResultView({ c, shared = false }: { c: PublicCheck; shared?: boolean }) {
  const v = c.verdict ?? "INCONCLUSIVE";
  return (
    <article className="nck-result" aria-labelledby="nck-verdict-word">
      <div className="nck-verdict" data-v={v}>
        <VerdictMark v={v} />
        <div>
          <div className="nck-vword" id="nck-verdict-word">{v}</div>
        </div>
      </div>
      <p className="nck-vmean">{MEANING[v]}</p>

      {c.claim && (
        <section className="nck-sec">
          <h2 className="nck-h2">Claim checked</h2>
          <p className="nck-claim">{c.claim}</p>
        </section>
      )}

      <section className="nck-sec">
        <h2 className="nck-h2">Why</h2>
        <p className="nck-p">{c.explanation}</p>
      </section>

      <section className="nck-sec">
        <h2 className="nck-h2">Evidence examined</h2>
        {c.evidence.length === 0 ? (
          <p className="nck-p">No independent source was available for this claim.</p>
        ) : (
          <ul className="nck-sources">
            {c.evidence.map((e, i) => (
              <li key={i}>
                <span className="nck-stance" data-s={e.stance}>
                  {e.stance === "supports" ? "✓ " : e.stance === "contradicts" ? "✕ " : "– "}
                  {STANCE[e.stance]}
                </span>
                <div>
                  <a href={e.url} target="_blank" rel="noopener noreferrer nofollow">
                    {e.title}
                  </a>{" "}
                  <span className="nck-hint">({host(e.url)})</span>
                </div>
                {e.quotes.map((q, j) => (
                  <blockquote key={j} className="nck-quote">
                    “{q}”
                  </blockquote>
                ))}
              </li>
            ))}
          </ul>
        )}
      </section>

      {c.other_claims.length > 0 && (
        <section className="nck-sec">
          <h2 className="nck-h2">Also in the submission, not checked here</h2>
          <ul className="nck-list">
            {c.other_claims.map((o, i) => (
              <li key={i}>{o}</li>
            ))}
          </ul>
        </section>
      )}

      {c.limitations.length > 0 && (
        <section className="nck-sec">
          <h2 className="nck-h2">Limits of this check</h2>
          <ul className="nck-list">
            {c.limitations.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
            {shared && <li>A later check of the same claim may give a different result. Each check has its own ID.</li>}
          </ul>
        </section>
      )}

      <section className="nck-sec">
        <h2 className="nck-h2">Record</h2>
        <dl className="nck-meta">
          <dt>Check ID</dt>
          <dd className="nck-id">{c.id}</dd>
          <dt>Checked</dt>
          <dd>{when(c.finished_at ?? c.created_at)}</dd>
          <dt>Receipt</dt>
          <dd>
            {c.receipt ? (
              <>
                <span className="nck-id">{c.receipt.id.slice(0, 16)}</span> {c.receipt.signed ? "signed by Noticer" : "recorded by Noticer (unsigned)"}
              </>
            ) : (
              "None. No verdict was sealed."
            )}
          </dd>
        </dl>
      </section>
    </article>
  );
}
