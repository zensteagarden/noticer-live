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
