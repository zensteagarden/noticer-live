import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Docs / API · Noticer" };

const code = "block overflow-x-auto rounded-md border border-[#E5E7EB] bg-[#F8FAFC] p-4 font-mono text-[13px] leading-relaxed text-[#0F172A]";

export default function Docs() {
  return (
    <div className="min-h-screen bg-white text-[#0F172A]">
      <main className="mx-auto max-w-3xl px-5 py-12 sm:px-8">
        <Link href="/" className="text-[22px] font-extrabold">NOTICER</Link>
        <h1 className="mt-8 text-[32px] font-extrabold tracking-tight">Docs / API</h1>
        <p className="mt-3 text-[16px] leading-relaxed text-[#475569]">
          Every check compares a claim with what a live system actually does, and returns a verdict with a signed receipt.
          Verdicts are PROVED, DISPROVED or INCONCLUSIVE. Noticer fails closed: a timeout, DNS error or rate limit on our
          side is always INCONCLUSIVE, never an accusation.
        </p>

        <h2 id="claims" className="mt-10 scroll-mt-6 text-[20px] font-bold">POST /api/v1/claims (for automation agencies)</h2>
        <p className="mt-2 text-[15px] text-[#475569]">
          The proof step at the end of a client workflow. It says what the run claims; Noticer checks it arrived on time, that the count is in its normal range,
          and, when you give a <code>target_url</code>, that the result really exists there. Get a key at <Link href="/app/agency" className="underline underline-offset-4">your agency dashboard</Link>,
          or import the <a href="/n8n/noticer-proof-step.json" className="underline underline-offset-4">n8n template</a>.
        </p>
        <pre className={`mt-3 ${code}`}>{`curl -X POST https://noticer-live.vercel.app/api/v1/claims \\
  -H 'Authorization: Bearer nk_...' \\
  -H 'content-type: application/json' \\
  -d '{"client":"Acme Dental","workflow":"New leads to CRM","count":14,"expected_every_minutes":60}'

→ { "verdict": "PROVED",
    "checks": { "on_time": true, "in_range": true, "outside": "none" },
    "finding": "Verified: 14 items claimed, inside the normal range ...",
    "receipt_id": "…", "receipt_url": "https://noticer-live.vercel.app/receipts/…" }`}</pre>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-[15px] text-[#475569]">
          <li><code>client</code>, <code>workflow</code>: short labels (required). Created on first use.</li>
          <li><code>count</code> and/or <code>record_id</code>: what the run claims (at least one). Ids only, never names or emails.</li>
          <li><code>expected_every_minutes</code>: how often runs should arrive. A workflow that goes quiet for 1.5 intervals is flagged on its own.</li>
          <li><code>expected_min</code>, <code>expected_max</code>: the normal range. Without them, the range is learned from the last runs; until then a run must produce at least 1 item.</li>
          <li><code>target_url</code> (+ <code>target_contains</code>, default the <code>record_id</code>): where the result can be read from outside.</li>
        </ul>
        <p className="mt-3 text-[15px] text-[#475569]">
          Any other field is refused, so personal data cannot be sent by mistake. If the target or the verification kernel cannot be reached the verdict is INCONCLUSIVE, never PROVED.
        </p>

        <h2 className="mt-10 text-[20px] font-bold">POST /api/verify</h2>
        <p className="mt-2 text-[15px] text-[#475569]">Open endpoint, limited to 10 checks a minute per IP. Public addresses only, 5 second timeout, first 1 MB read.</p>
        <pre className={`mt-3 ${code}`}>{`curl -X POST https://noticer-live.vercel.app/api/verify \\
  -H 'content-type: application/json' \\
  -d '{"targetUrl":"https://status.openai.com/api/v2/status.json","expectationType":"valid_json"}'`}</pre>
        <p className="mt-3 text-[15px] text-[#475569]">
          <code>expectationType</code> is one of <code>contains_text</code> (needs <code>expectedValue</code>), <code>valid_json</code> or <code>no_redirect</code>.
          The answer is <code>{"{ receipt }"}</code> with the verdict, claimed and observed states, cause, latency, cost, SHA-256 receipt hash and HMAC-SHA256 signature.
        </p>

        <h2 className="mt-10 text-[20px] font-bold">GET /api/board/verify</h2>
        <p className="mt-2 text-[15px] text-[#475569]">Checks that a receipt hash and its signature belong together.</p>
        <pre className={`mt-3 ${code}`}>{`GET /api/board/verify?hash=<receipt_hash>&signature=<signature>
→ { "valid": true }`}</pre>

        <h2 className="mt-10 text-[20px] font-bold">GET /api/board</h2>
        <p className="mt-2 text-[15px] text-[#475569]">The latest public receipts and the 24 hour numbers shown on the board.</p>

        <p className="mt-12 text-[15px]">
          Need higher limits or your own claims checked continuously? <Link href="/" className="underline underline-offset-4">Request API access</Link> or{" "}
          <Link href="/feeds" className="underline underline-offset-4">watch your own site</Link>.
        </p>
      </main>
    </div>
  );
}
