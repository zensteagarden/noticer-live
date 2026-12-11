// The "one step" as an importable n8n workflow. Paste it into n8n (Ctrl+V on the canvas)
// or import the file, then connect the Noticer node after the client workflow's last step.

export interface StepOptions {
  key?: string;
  client?: string;
  site?: string;
  everyMinutes?: number;
}

export function n8nTemplate(o: StepOptions = {}) {
  const site = (o.site ?? "https://noticer-live.vercel.app").replace(/\/+$/, "");
  const client = (o.client ?? "Client name").replace(/'/g, "\\'");
  const every = o.everyMinutes ?? 60;
  const body =
    `={{ JSON.stringify({\n` +
    `  client: '${client}',\n` +
    `  workflow: $workflow.name,\n` +
    `  count: $input.all().length,\n` +
    `  expected_every_minutes: ${every}\n` +
    `}) }}`;
  return {
    name: "Noticer: prove this run worked",
    nodes: [
      {
        parameters: {},
        id: "6f1c2a10-0000-4000-8000-000000000001",
        name: "Your workflow's last step",
        type: "n8n-nodes-base.noOp",
        typeVersion: 1,
        position: [260, 300],
      },
      {
        parameters: {
          method: "POST",
          url: `${site}/api/v1/claims`,
          sendHeaders: true,
          headerParameters: { parameters: [{ name: "Authorization", value: `Bearer ${o.key ?? "nk_PASTE_YOUR_KEY_HERE"}` }] },
          sendBody: true,
          specifyBody: "json",
          jsonBody: body,
          options: { timeout: 60000 },
        },
        id: "6f1c2a10-0000-4000-8000-000000000002",
        name: "Noticer: prove this run",
        type: "n8n-nodes-base.httpRequest",
        typeVersion: 4.2,
        position: [520, 300],
        executeOnce: true,
        onError: "continueRegularOutput",
      },
      {
        parameters: {
          content:
            "## Noticer proof step\n" +
            "Connect this after the last step of a client workflow.\n\n" +
            "It sends **counts and ids only**: the client label, the workflow name and how many items the run produced. " +
            "Noticer checks the run arrived on time and the count is in its normal range, and answers PROVED, DISPROVED or INCONCLUSIVE with a signed receipt.\n\n" +
            "Optional fields: `record_id` (an id such as an invoice number), `target_url` plus `target_contains` (a page or API where the result can be read from outside), `expected_min`, `expected_max`.\n\n" +
            "If Noticer is unreachable, this step never stops your workflow.",
          height: 320,
          width: 420,
        },
        id: "6f1c2a10-0000-4000-8000-000000000003",
        name: "About this step",
        type: "n8n-nodes-base.stickyNote",
        typeVersion: 1,
        position: [180, -60],
      },
    ],
    connections: {
      "Your workflow's last step": { main: [[{ node: "Noticer: prove this run", type: "main", index: 0 }]] },
    },
    settings: {},
  };
}
