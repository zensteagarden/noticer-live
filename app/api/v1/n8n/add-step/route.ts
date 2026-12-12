// Add the Noticer proof step to an n8n workflow export.
//   POST /api/v1/n8n/add-step?client=Acme%20Dental[&after_node=...][&every=60][&include_key=1]
//   Authorization: Bearer nk_...
//   body: the workflow JSON from n8n's Download
// Answers with the same workflow plus the step, ready to import. Nothing is stored.
import { json } from "@/lib/watch/api";
import { addNoticerStep } from "@/lib/connect/n8n-step";
import { SITE_URL } from "@/lib/watch/config";

export async function POST(request: Request) {
  const auth = request.headers.get("authorization") ?? "";
  const key = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!/^nk_[a-f0-9]{48}$/.test(key)) return json({ error: "Send your Noticer API key as: Authorization: Bearer nk_..." }, 401);
  const text = await request.text();
  if (text.length > 2_000_000) return json({ error: "That workflow is too large (2 MB at most)." }, 413);
  const q = new URL(request.url).searchParams;
  const every = q.get("every");
  const r = addNoticerStep(text, {
    siteUrl: SITE_URL,
    client: q.get("client") ?? "",
    afterNode: q.get("after_node"),
    expectedEveryMinutes: every ? Number(every) : null,
    apiKey: q.get("include_key") === "1" ? key : null,
  });
  if (!r.ok) return json({ error: r.error, last_steps: r.lastSteps ?? [] }, 400);
  return new Response(JSON.stringify(r.workflow, null, 2), {
    headers: {
      "content-type": "application/json",
      "content-disposition": 'attachment; filename="workflow-with-noticer.json"',
      "cache-control": "no-store",
    },
  });
}
