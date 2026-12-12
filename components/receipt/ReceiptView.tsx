"use client";
// The public receipt page body (/r/<id>): optional agency letterhead, the slip, and actions.
// Times show in UTC on first paint, then in the reader's own time zone.
import { useEffect, useState } from "react";
import { clockIn, dateIn, fixLabel, headline, type Slip as SlipT } from "@/lib/receipt/model";
import { Slip } from "./Slip";
import "./receipt-page.css";

export function ReceiptView({ s, brand, logo, host, url, fixId }: {
  s: SlipT;
  brand: string | null;
  logo: string | null;
  host: string;
  url: string;
  fixId: string | null;
}) {
  const [tz, setTz] = useState<string | undefined>("UTC");
  const [note, setNote] = useState("");
  useEffect(() => {
    setTz(undefined);
    if (new URLSearchParams(window.location.search).get("print") === "1") setTimeout(() => window.print(), 400);
  }, []);

  const say = (m: string) => { setNote(m); setTimeout(() => setNote(""), 1800); };
  async function share() {
    const data = { title: headline(s), text: `${headline(s)}. ${s.workflow} for ${s.client}.`, url };
    if (navigator.share) {
      try { await navigator.share(data); return; } catch { /* closed */ }
    }
    copy();
  }
  function copy() {
    navigator.clipboard?.writeText(url).then(() => say("Link copied"), () => say("Could not copy"));
  }

  const lead = s.v === "bad"
    ? `On ${dateIn(s.at, tz)} at ${clockIn(s.at, tz)}, one run of ${s.workflow} reported success but the work was not there. Noticer caught it${s.fixMinutes !== null ? ` and the fix was verified within ${fixLabel(s.fixMinutes)}` : ""}.`
    : s.v === "ok"
    ? `On ${dateIn(s.at, tz)} at ${clockIn(s.at, tz)}, ${s.workflow} reported a run and Noticer checked that the result was really there.`
    : `On ${dateIn(s.at, tz)} at ${clockIn(s.at, tz)}, ${s.workflow} reported a run. Noticer could not confirm it, so it is not counted as a pass.`;

  return (
    <main className="rp">
      <div className="rp-page">
        <header className="rp-lh">
          {brand ? (
            <b>{logo ? <img src={logo} alt="" /> : <i>{brand.charAt(0).toUpperCase()}</i>}{brand}</b>
          ) : (
            <b><i className="n">N</i>Noticer</b>
          )}
          <span>{s.v === "bad" ? "Failure receipt" : "Proof of work"}</span>
        </header>
        <h1>Prepared for {s.client}</h1>
        <p className="rp-lead">{lead}</p>
        <div className="rp-slip"><Slip s={s} tz={tz} linkHost={host} signedHref={s.receiptId ? `/receipts/${s.receiptId}` : undefined} /></div>
        <div className="rp-acts">
          <button type="button" onClick={() => window.print()}>Save PDF</button>
          <button type="button" className="pri" onClick={share}>Share</button>
        </div>
        <p className="rp-more">
          {s.receiptId && <><a href={`/receipts/${s.receiptId}`}>Signed record</a> · </>}
          {fixId && <><a href={`/r/${fixId}`}>The verified fix</a> · </>}
          <a href="/">What is Noticer?</a>
        </p>
        <footer className="rp-ft">
          <span>Checked and signed by Noticer, independently of the workflow that made the claim.</span>
          <span>{host}/r/{s.id}</span>
        </footer>
      </div>
      <div className={`rp-toast${note ? " on" : ""}`} role="status">{note}</div>
    </main>
  );
}
