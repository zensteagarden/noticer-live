// Privacy-light usage counters (daily totals only, no visitor identifiers or content).
import { countEvent } from "@/lib/checker/store";

const KINDS = new Set(["visit", "upload_attempt", "upload_rejected", "abandoned", "share_copied", "repeat_visit"]);

export async function POST(request: Request) {
  const text = (await request.text().catch(() => "")).slice(0, 200);
  let kind = "";
  try {
    kind = String((JSON.parse(text) as { kind?: unknown }).kind ?? "");
  } catch {
    /* ignore */
  }
  if (KINDS.has(kind)) await countEvent(kind).catch(() => {});
  return new Response(null, { status: 204 });
}
