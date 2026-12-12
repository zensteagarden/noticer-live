"use client";
// Zap gates: connect HubSpot, find the Zaps worth gating, add one gate, read its receipts.
// List first, detail on tap (progressive disclosure). One "Add gate" action per Zap.
import { useCallback, useEffect, useState } from "react";
import { api, supabase } from "@/components/watch/client";
import "./gates.css";

type Status = "PROVED" | "DISPROVED" | "INCONCLUSIVE";
interface Conn { id: string; provider: "hubspot" | "zapier"; label: string; hint: string | null; hub_id: string | null; zaps: number | null }
interface Item { id: string; name: string; reason: string; destination: string; steps: string[]; has_filter: boolean; gate_hint: string; gate_id: string | null }
interface Step { app: string; event: string; url: string; payload_type: string; data: Record<string, string> }
interface Gate { id: string; workflow_id: string; workflow_name: string; placement: string; before_step: string | null; check: string; zapier_step: Step; pending: number; last_status: Status | null; last_receipt_at: string | null }
interface ReceiptRow { id: string; reference: string; status: Status; finding: string; created_at: string }
interface Receipt extends ReceiptRow {
  gate_id: string;
  workflow_name: string; claimed: Record<string, unknown>; observed: Record<string, unknown>; evidence: Record<string, unknown>;
  window_start: string; window_end: string; kernel_receipt_id: string | null; signed_receipt_url: string | null;
  records: { email: string | null; outcome: string; contact_id: string | null; received_at: string }[]; raw?: unknown;
}
type View =
  | { v: "home" } | { v: "hubspot" } | { v: "zapier" } | { v: "manual" }
  | { v: "item"; item: Item } | { v: "gate"; id: string } | { v: "receipt"; id: string };

const CHECK_TEXT = "After the Zap runs, Noticer queries HubSpot for a contact matching the form email. If Zapier reported success and no contact exists, the receipt is Disproved.";
const WORD: Record<Status, string> = { PROVED: "Proved", DISPROVED: "Disproved", INCONCLUSIVE: "Inconclusive" };
const OUTCOME: Record<string, string> = { found: "In HubSpot", missing: "Not in HubSpot", blank_email: "In HubSpot, email blank", no_email: "Arrived with no email", unreadable: "Not read" };
const when = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const PLACE: Record<string, string> = { after_trigger: "Right after the trigger", before_step: "Before a later step", end: "At the end of the Zap" };

const Chev = () => <svg className="chev" viewBox="0 0 8 13" aria-hidden><path d="M1 1l5.5 5.5L1 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;

function receiptText(r: Receipt) {
  return [
    `Noticer receipt: ${WORD[r.status]}`,
    `Reference: ${r.reference}`,
    `Claimed: form received ${r.claimed.form_received}, Zapier reported ${r.claimed.zapier_reported}`,
    `Observed: CRM has ${r.observed.crm_has ?? "unknown"}${r.observed.missing ? `, ${r.observed.missing} missing` : ""}`,
    `Finding: ${r.finding}`,
    `Checked: ${new Date(r.created_at).toISOString()}`,
    r.signed_receipt_url ? `Signed receipt: ${r.signed_receipt_url}` : "Signed receipt: none (not certified)",
  ].join("\n");
}

export function Gates() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [view, setView] = useState<View>({ v: "home" });
  const [conns, setConns] = useState<Conn[]>([]);
  const [items, setItems] = useState<Item[] | null>(null);
  const [gates, setGates] = useState<Gate[]>([]);
  const [receipts, setReceipts] = useState<ReceiptRow[]>([]);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [err, setErr] = useState("");
  const [ok, setOk] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [placement, setPlacement] = useState("after_trigger");
  const [toast, setToast] = useState("");
  const [raw, setRaw] = useState(false);

  const hub = conns.find((c) => c.provider === "hubspot");
  const zap = conns.find((c) => c.provider === "zapier");

  const load = useCallback(async () => {
    const [c, g] = await Promise.all([api<{ connections: Conn[] }>("/api/v1/connections"), api<{ gates: Gate[] }>("/api/v1/gates")]);
    if (c.status === 401) return setSignedIn(false);
    setSignedIn(true);
    const list = c.data.connections ?? [];
    setConns(list);
    setGates(g.data.gates ?? []);
    const z = list.find((x) => x.provider === "zapier");
    if (z) {
      const d = await api<{ items: Item[] }>(`/api/v1/connections/${z.id}/discover`, { method: "POST" });
      setItems(d.data.items ?? []);
    } else setItems(null);
  }, []);

  useEffect(() => {
    supabase().auth.getSession().then(({ data }) => (data.session ? load() : setSignedIn(false)));
  }, [load]);

  // Back from HubSpot's approve screen: say how it went once, then tidy the address bar.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("hubspot");
    if (!q) return;
    const said: Record<string, string> = { connected: "HubSpot connected", cancelled: "HubSpot was not connected", expired: "That took too long. Try Connect again", failed: "HubSpot did not connect. Try again", limit: "Too many connections on this account" };
    const msg = said[q] ?? "";
    setTimeout(() => { setToast(msg); setTimeout(() => setToast(""), 2400); }, 0);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  const go = (v: View) => {
    setErr(""); setOk(""); setText(""); setRaw(false);
    setView(v);
    window.scrollTo?.(0, 0);
    if (v.v === "gate") api<{ receipts: ReceiptRow[] }>(`/api/v1/gates/${v.id}/receipts`).then((r) => setReceipts(r.data.receipts ?? []));
    if (v.v === "receipt") { setReceipt(null); api<Receipt>(`/api/v1/receipts/${v.id}?raw=1`).then((r) => setReceipt(r.ok ? r.data : null)); }
  };
  const flash = (t: string) => { setToast(t); setTimeout(() => setToast(""), 1600); };
  const copy = async (t: string, what = "Copied") => { try { await navigator.clipboard.writeText(t); flash(what); } catch { flash("Copy did not work"); } };

  // One click: HubSpot's own sign-in and approve screen, then back here. No tokens to copy.
  async function connectHubspot() {
    setBusy(true); setErr("");
    const r = await api<{ url: string }>("/api/v1/connections/hubspot/start", { method: "POST" });
    if (!r.ok || !r.data.url) { setBusy(false); return setErr(r.data.error ?? "That did not work."); }
    window.location.assign(r.data.url);
  }
  async function saveZapier() {
    setBusy(true); setErr("");
    const r = await api<{ id: string }>("/api/v1/connections", { body: { provider: "zapier", export: text } });
    setBusy(false);
    if (!r.ok) return setErr(r.data.error ?? "That did not work.");
    await load(); go({ v: "home" }); flash("Zaps imported");
  }
  async function addGate(workflowId: string, name: string) {
    if (!hub) return setErr("Connect HubSpot first, so Noticer has somewhere to check.");
    setBusy(true); setErr("");
    const r = await api<{ id: string }>("/api/v1/gates", { body: { connection_id: hub.id, source_connection_id: zap?.id, workflow_id: workflowId, workflow_name: name, placement } });
    setBusy(false);
    if (!r.ok) return setErr(r.data.error ?? "That did not work.");
    await load(); go({ v: "gate", id: r.data.id });
  }
  async function checkNow(id: string) {
    setBusy(true); setErr(""); setOk("");
    const r = await api<{ checked: boolean; receipt_id?: string; status?: Status; message?: string; retry?: boolean }>(`/api/v1/gates/${id}/check`, { method: "POST" });
    setBusy(false);
    if (!r.ok) return setErr(r.data.error ?? "That did not work.");
    if (!r.data.checked) return setOk(r.data.message ?? "Nothing waiting.");
    if (r.data.receipt_id) return go({ v: "receipt", id: r.data.receipt_id });
    setErr("HubSpot could not be read just now. The records are kept for the next try.");
  }

  const back = (to: View, label = "Gates") => (
    <button className="back" onClick={() => go(to)}><svg viewBox="0 0 12 20" aria-hidden><path d="M10 2L2 10l8 8" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" /></svg>{label}</button>
  );
  const bar = (title: string, to?: View, label?: string) => (
    <div className="bar">{to ? back(to, label) : <span />}<span className="t">{title}</span><span /></div>
  );

  if (signedIn === null) return <div className="gt" />;
  if (!signedIn) {
    return (
      <div className="gt"><div className="wrap">
        <h1 className="large">Zap gates</h1>
        <p className="sub">Sign in to connect HubSpot and gate your Zaps.</p>
        <a className="action" href="/login?next=/app/gates" style={{ textDecoration: "none" }}>Sign in</a>
      </div></div>
    );
  }

  let body: React.ReactNode = null;
  const gate = view.v === "gate" ? gates.find((g) => g.id === view.id) : undefined;

  if (view.v === "home") {
    body = (
      <>
        <h1 className="large">Zap gates</h1>
        <p className="sub">Zapier says a run succeeded. Noticer checks HubSpot to see if the contact is really there.</p>

        <p className="ghead">Connections</p>
        <div className="grp">
          <button className="row" onClick={() => go({ v: "hubspot" })}>
            <span className="ic" style={{ background: "#FF7A59" }}>H</span>
            <span className="m"><b>HubSpot</b><small>{hub ? `Portal ${hub.hub_id} · read contacts` : "Where Noticer checks"}</small></span>
            <span className="v">{hub ? "Connected" : "Connect"}</span><Chev />
          </button>
          <button className="row" onClick={() => go({ v: "zapier" })}>
            <span className="ic" style={{ background: "#FF4F00" }}>Z</span>
            <span className="m"><b>Zapier</b><small>{zap ? `${zap.zaps ?? 0} Zaps imported` : "Where your Zaps come from"}</small></span>
            <span className="v">{zap ? "Update" : "Import"}</span><Chev />
          </button>
        </div>

        <p className="ghead">Discoveries</p>
        <div className="grp">
          {items === null ? (
            <div className="row"><span className="m"><small>Import your Zaps to see which ones Noticer can check.</small></span></div>
          ) : items.length === 0 ? (
            <div className="row"><span className="m"><small>None of your Zaps create a HubSpot contact yet, so there is nothing to check.</small></span></div>
          ) : items.map((it) => (
            <button key={it.id} className="row" onClick={() => go({ v: "item", item: it })}>
              <span className="m"><b>{it.name}</b><small>{it.reason}</small></span>
              <span className="v">{it.gate_id ? "Gated" : ""}</span><Chev />
            </button>
          ))}
          <button className="row" onClick={() => go({ v: "manual" })}><span className="m"><b style={{ color: "var(--blue)" }}>Add a Zap by name</b></span></button>
        </div>
        <p className="gfoot">Only Zaps whose result can be read in HubSpot are listed. Zaps with nothing to check afterwards are left out.</p>

        {gates.length > 0 && (
          <>
            <p className="ghead" style={{ marginTop: 26 }}>Gates</p>
            <div className="grp">
              {gates.map((g) => (
                <button key={g.id} className="row" onClick={() => go({ v: "gate", id: g.id })}>
                  <span className={`dot ${g.last_status ?? ""}`} />
                  <span className="m"><b>{g.workflow_name}</b><small>{g.last_status ? `${WORD[g.last_status]} · ${when(g.last_receipt_at!)}` : g.pending ? `${g.pending} waiting to be checked` : "No records yet"}</small></span>
                  <Chev />
                </button>
              ))}
            </div>
          </>
        )}
      </>
    );
  } else if (view.v === "hubspot") {
    body = (
      <>
        {bar("HubSpot", { v: "home" })}
        <h1 className="large">Connect HubSpot</h1>
        <p className="sub">HubSpot asks you to approve. Noticer can only read contacts, nothing else, and you can disconnect at any time.</p>
        {err && <p className="err">{err}</p>}
        <button className="action" disabled={busy} onClick={connectHubspot}>{busy ? "Opening HubSpot…" : hub ? "Reconnect HubSpot" : "Connect HubSpot"}</button>
      </>
    );
  } else if (view.v === "zapier") {
    body = (
      <>
        {bar("Zapier", { v: "home" })}
        <h1 className="large">Import your Zaps</h1>
        <p className="sub">Paste the Zap export JSON. Noticer keeps only each Zap&apos;s name and the apps in its steps. Step settings are dropped, never stored.</p>
        <div className="grp"><textarea spellCheck={false} placeholder='{"zaps": [ … ]}' value={text} onChange={(e) => setText(e.target.value)} aria-label="Zap export JSON" /></div>
        <p className="gfoot" style={{ marginTop: -20, marginBottom: 26 }}>Direct Zapier sign-in comes once Noticer&apos;s Zapier app is approved. Until then, paste an export or add a Zap by name.</p>
        {err && <p className="err">{err}</p>}
        <button className="action" disabled={busy || !text.trim()} onClick={saveZapier}>{busy ? "Reading…" : "Import"}</button>
      </>
    );
  } else if (view.v === "manual") {
    body = (
      <>
        {bar("Add a Zap", { v: "home" })}
        <h1 className="large">Add a Zap by name</h1>
        <p className="sub">For a Zap that ends in HubSpot Create Contact. Use the same name it has in Zapier.</p>
        <div className="grp"><input placeholder="New form → Create HubSpot contact" value={text} onChange={(e) => setText(e.target.value)} aria-label="Zap name" /></div>
        <p className="ghead">Check</p>
        <div className="grp"><p className="check">{CHECK_TEXT}</p></div>
        {err && <p className="err">{err}</p>}
        <button className="action" disabled={busy || !text.trim()} onClick={() => addGate(`zap_name_${text.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 60)}`, text.trim())}>{busy ? "Adding…" : "Add gate"}</button>
      </>
    );
  } else if (view.v === "item") {
    const it = view.item;
    body = (
      <>
        {bar("Discovery", { v: "home" }, "Gates")}
        <h1 className="large" style={{ fontSize: 28 }}>{it.name}</h1>
        <p className="sub">{it.reason}</p>
        <p className="ghead">Steps</p>
        <div className="grp">{it.steps.map((s, i) => <div key={i} className="row"><span className="m"><b>{i + 1}. {s}</b></span></div>)}</div>
        <p className="ghead">Check</p>
        <div className="grp"><p className="check">{CHECK_TEXT}</p></div>
        <p className="ghead">Gate goes</p>
        <div className="grp">
          {(["after_trigger", "end"] as const).map((p) => (
            <button key={p} className="row" onClick={() => setPlacement(p)} aria-pressed={placement === p}>
              <span className="m"><b>{PLACE[p]}</b>{p === "after_trigger" && it.has_filter && <small>Recommended: this Zap has a Filter, and a gate after it never sees the records it drops.</small>}</span>
              {placement === p && <span style={{ color: "var(--blue)", fontWeight: 600 }}>✓</span>}
            </button>
          ))}
        </div>
        {err && <p className="err">{err}</p>}
        {it.gate_id
          ? <button className="action" onClick={() => go({ v: "gate", id: it.gate_id! })}>Open gate</button>
          : <button className="action" disabled={busy} onClick={() => addGate(it.id, it.name)}>{busy ? "Adding…" : "Add gate"}</button>}
      </>
    );
  } else if (view.v === "gate") {
    body = !gate ? (<>{bar("Gate", { v: "home" })}<p className="sub" style={{ paddingTop: 20 }}>Loading…</p></>) : (
      <>
        {bar("Gate", { v: "home" })}
        <h1 className="large" style={{ fontSize: 28 }}>{gate.workflow_name}</h1>
        <p className="sub">{gate.check}</p>
        <p className="ghead">Add this step in Zapier</p>
        <div className="grp">
          <ol className="steps">
            <li>Open the Zap and press + {gate.placement === "after_trigger" ? <b>right after the trigger</b> : <b>at the end</b>}.</li>
            <li>Choose <b>Webhooks by Zapier</b>, event <b>POST</b>.</li>
            <li>URL: the address below. Payload type: <b>json</b>.</li>
            <li>Data: key <b>email</b>, value the form&apos;s email field.</li>
            <li>Test the step, then publish the Zap.</li>
          </ol>
        </div>
        <div className="grp">
          <button className="row" onClick={() => copy(gate.zapier_step.url, "URL copied")}>
            <span className="m"><span className="mono">{gate.zapier_step.url}</span></span><span className="v" style={{ color: "var(--blue)" }}>Copy</span>
          </button>
        </div>
        <p className="gfoot" style={{ marginTop: -20, marginBottom: 26 }}>Keep this address private: anything sent to it is checked as part of this Zap.</p>
        {err && <p className="err">{err}</p>}
        {ok && <p className="ok">{ok}</p>}
        <button className="plain" disabled={busy} onClick={() => checkNow(gate.id)}>{busy ? "Checking HubSpot…" : gate.pending ? `Check ${gate.pending} waiting now` : "Check now"}</button>
        <p className="ghead">Receipts</p>
        <div className="grp">
          {receipts.length === 0 ? <div className="row"><span className="m"><small>Noticer checks a few minutes after records arrive.</small></span></div> :
            receipts.map((r) => (
              <button key={r.id} className="row" onClick={() => go({ v: "receipt", id: r.id })}>
                <span className={`dot ${r.status}`} />
                <span className="m"><b>{r.finding.split(". ")[0]}.</b><small>{WORD[r.status]} · {when(r.created_at)}</small></span><Chev />
              </button>
            ))}
        </div>
      </>
    );
  } else if (view.v === "receipt") {
    const r = receipt;
    body = !r ? (<>{bar("Receipt", { v: "home" })}<p className="sub" style={{ paddingTop: 20 }}>Loading…</p></>) : (
      <>
        {bar("Receipt", { v: "gate", id: r.gate_id }, "Gate")}
        <div className="hero">
          <span className="st"><span className={`dot ${r.status}`} />{WORD[r.status]}</span>
          <p className="big">{`${r.claimed.form_received} → ${r.observed.crm_has ?? "?"}`}</p>
          <p>{r.finding}</p>
        </div>
        <div className="grp">
          <div className="row"><span className="m">Reference</span><span className="v" style={{ whiteSpace: "normal", maxWidth: "60%" }}>{r.reference}</span></div>
          <div className="row"><span className="m">Claimed</span><span className="v">Form received {String(r.claimed.form_received)}, Zapier: {String(r.claimed.zapier_reported)}</span></div>
          <div className="row"><span className="m">Observed</span><span className="v">CRM has {String(r.observed.crm_has ?? "unknown")}</span></div>
          <div className="row"><span className="m">Checked</span><span className="v">{when(r.created_at)}</span></div>
          <div className="row"><span className="m">Signature</span><span className="v">{r.kernel_receipt_id ? "Signed by the Noticer kernel" : "Not certified"}</span></div>
        </div>
        <p className="ghead">Records</p>
        <div className="grp">
          {r.records.map((x, i) => (
            <div key={i} className="row"><span className={`dot ${x.outcome === "found" ? "PROVED" : "DISPROVED"}`} /><span className="m"><b>{x.email ?? "(no email)"}</b><small>{OUTCOME[x.outcome] ?? x.outcome}{x.contact_id ? ` · contact ${x.contact_id}` : ""}</small></span></div>
          ))}
        </div>
        <button className="action" onClick={() => copy(receiptText(r), "Receipt copied")}>Copy receipt</button>
        {r.signed_receipt_url && <a className="plain" style={{ textDecoration: "none" }} href={r.signed_receipt_url} target="_blank" rel="noreferrer">Open signed receipt</a>}
        <button className="plain" onClick={() => setRaw(!raw)}>{raw ? "Hide raw JSON" : "Raw JSON"}</button>
        {raw && <div className="grp"><pre>{JSON.stringify({ ...r, raw: r.raw ?? null }, null, 2)}</pre></div>}
      </>
    );
  }

  return (
    <div className="gt">
      <div className="wrap">{body}</div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
