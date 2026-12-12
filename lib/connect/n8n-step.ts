// Add the Noticer proof step to an n8n workflow export, so an agency never has to wire it by hand.
//
// Input: the JSON n8n gives you from "Download" (or copy all nodes). Output: the same workflow with
// one HTTP Request node, "Noticer: prove this run", connected after the workflow's last step.
// Pure function: no network, no storage. The caller decides where the result goes.

export interface AddStepOptions {
  /** Where claims go, e.g. https://noticer.io (no trailing slash). */
  siteUrl: string;
  /** Client label shown on receipts and reports. Short, no email addresses. */
  client: string;
  /** Name of the node to attach after. Needed only when the workflow has more than one last step. */
  afterNode?: string | null;
  /** Expected minutes between runs. Lets Noticer catch a workflow that went quiet. */
  expectedEveryMinutes?: number | null;
  /** The caller's own key, embedded only when they ask for it. Otherwise a placeholder. */
  apiKey?: string | null;
}

export type AddStepResult =
  | { ok: true; workflow: Record<string, unknown>; attachedAfter: string; stepName: string }
  | { ok: false; error: string; lastSteps?: string[] };

type N8nNode = { name?: unknown; type?: unknown; position?: unknown; [k: string]: unknown };
type Conn = { node: string; type: string; index: number };
type Connections = Record<string, Record<string, (Conn[] | null)[]>>;

export const STEP_NAME = "Noticer: prove this run";
const KEY_PLACEHOLDER = "nk_PASTE_YOUR_KEY_HERE";
const LABEL = /^[\p{L}\p{N} .,&'()_:/#+-]{1,80}$/u;

const isTrigger = (t: string) => /trigger$/i.test(t) || /\.(webhook|cron|schedule|manualTrigger|start)$/i.test(t);
const isNote = (t: string) => t === "n8n-nodes-base.stickyNote";

export function addNoticerStep(input: unknown, opts: AddStepOptions): AddStepResult {
  const wf = typeof input === "string" ? safeParse(input) : input;
  if (!wf || typeof wf !== "object" || Array.isArray(wf)) return { ok: false, error: "Send the workflow JSON that n8n downloads (an object with nodes and connections)." };
  const w = structuredClone(wf) as Record<string, unknown>;
  if (!Array.isArray(w.nodes)) return { ok: false, error: "This does not look like an n8n workflow: it has no nodes list." };
  const nodes = w.nodes as N8nNode[];
  const connections = (w.connections && typeof w.connections === "object" ? w.connections : {}) as Connections;

  const client = (opts.client ?? "").trim();
  if (!LABEL.test(client) || client.includes("@")) return { ok: false, error: "client must be a short label (1 to 80 characters, no email addresses)." };
  const every = opts.expectedEveryMinutes ?? null;
  if (every !== null && (!Number.isInteger(every) || every < 1 || every > 44_640)) return { ok: false, error: "expected_every_minutes must be a whole number from 1 to 44640." };
  if (opts.apiKey != null && !/^nk_[a-f0-9]{48}$/.test(opts.apiKey)) return { ok: false, error: "That is not a Noticer API key." };

  if (nodes.some((n) => n.name === STEP_NAME)) return { ok: false, error: "This workflow already has the Noticer step." };

  // Last steps: real nodes that feed nothing further.
  const feeds = (name: string) => Object.values(connections[name] ?? {}).some((outs) => (outs ?? []).some((o) => (o ?? []).length > 0));
  const lastSteps = nodes
    .filter((n) => typeof n.name === "string" && typeof n.type === "string" && !isNote(n.type) && !isTrigger(n.type) && !feeds(n.name))
    .map((n) => n.name as string);

  let after: string;
  if (opts.afterNode) {
    const hit = nodes.find((n) => n.name === opts.afterNode && typeof n.type === "string" && !isNote(n.type));
    if (!hit) return { ok: false, error: `No step named "${opts.afterNode}" in this workflow.`, lastSteps };
    after = opts.afterNode;
  } else if (lastSteps.length === 1) {
    after = lastSteps[0];
  } else if (lastSteps.length === 0) {
    return { ok: false, error: "Could not find a last step to attach after. Name one with after_node." };
  } else {
    return { ok: false, error: "This workflow ends in more than one place. Name the step the proof should follow with after_node.", lastSteps };
  }

  const anchor = nodes.find((n) => n.name === after)!;
  const pos = Array.isArray(anchor.position) && anchor.position.length === 2 ? (anchor.position as number[]) : [0, 0];
  const body = [
    `  client: ${JSON.stringify(client)}`,
    "  workflow: $workflow.name",
    "  count: $input.all().length",
    ...(every !== null ? [`  expected_every_minutes: ${every}`] : []),
  ].join(",\n");

  nodes.push({
    parameters: {
      method: "POST",
      url: `${opts.siteUrl.replace(/\/+$/, "")}/api/v1/claims`,
      sendHeaders: true,
      headerParameters: { parameters: [{ name: "Authorization", value: `Bearer ${opts.apiKey ?? KEY_PLACEHOLDER}` }] },
      sendBody: true,
      specifyBody: "json",
      jsonBody: `={{ JSON.stringify({\n${body}\n}) }}`,
      options: { timeout: 60000 },
    },
    id: newId(),
    name: STEP_NAME,
    type: "n8n-nodes-base.httpRequest",
    typeVersion: 4.2,
    position: [Number(pos[0]) + 260, Number(pos[1])],
    executeOnce: true,
    // A Noticer outage never stops the client's workflow.
    onError: "continueRegularOutput",
  });

  const outs = connections[after] ?? {};
  const main = outs.main ?? [];
  const first = main[0] ?? [];
  main[0] = [...first, { node: STEP_NAME, type: "main", index: 0 }];
  outs.main = main;
  connections[after] = outs;
  w.connections = connections;
  return { ok: true, workflow: w, attachedAfter: after, stepName: STEP_NAME };
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? "6f1c2a10-0000-4000-8000-" + Date.now().toString(16).padStart(12, "0").slice(-12);
}
