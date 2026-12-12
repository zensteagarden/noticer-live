// The Noticer front door (approved launch page, 2026-12-11): one idea per section, one big
// object per section. Every name and number in the product shots is labelled sample data.
import { FrontEffects } from "./FrontEffects";
import { PricingSection, SIGNUP } from "./Pricing";
import "./front.css";

type Mk = "ok" | "mid" | "bad" | "run";

function Mark({ v }: { v: Mk }) {
  if (v === "mid")
    return <svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="14" fill="#FF9500" /><path d="M8 14h12" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" /></svg>;
  if (v === "ok")
    return <svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="14" fill="#34C759" /><path d="M8.2 14.4l3.8 3.8 7.8-8.2" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  if (v === "run")
    return <svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="13" fill="none" stroke="#8E8E93" strokeWidth="2" /><path d="M9 14.4l3.4 3.4 6.8-7.2" fill="none" stroke="#8E8E93" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
  return <svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="14" fill="#FF3B30" /><path d="M9.5 9.5l9 9M18.5 9.5l-9 9" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" /></svg>;
}

const ROWS: [Mk | "catch", string, string, string][] = [
  ["catch", "Lead capture to CRM", "Brightline Dental · 11:00", ""],
  ["ok", "Invoice to QuickBooks", "Harbor Physio · 10:50", "6 of 6"],
  ["ok", "Shopify order sync", "Juniper & Oak · 10:45", "38 of 38"],
  ["mid", "Weekly client report", "Fieldstone Realty · 09:00", "Not confirmed"],
  ["ok", "Appointment reminders", "Harbor Physio · 08:15", "64 of 64"],
  ["ok", "Lead capture to CRM", "Brightline Dental · 08:00", "9 of 9"],
  ["ok", "New client onboarding", "Fieldstone Realty · 07:30", "1 of 1"],
];

function Disproved() {
  return <><Mark v="bad" /><h3>Disproved</h3><p>The claimed result was not found.</p></>;
}

export function Nav() {
  return (
    <nav className="nav" aria-label="Main">
      <div className="in">
        <a className="brand" href="/">
          <svg viewBox="0 0 26 26" aria-hidden="true"><rect width="26" height="26" rx="7" fill="#0071E3" /><path d="M7.5 13.4l3.6 3.6 7.4-7.8" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          Noticer
        </a>
        <a className="l" href="/#catch">How it catches</a>
        <a className="l" href="/#receipts">Receipts</a>
        <a className="l" href="/#report">Reports</a>
        <a className="l" href="/#price">Pricing</a>
        <a className="l" href="/live">Live audit</a>
        <a className="si" href="/login?next=/">Sign in</a>
        <a className="pill" href={SIGNUP}>Start free</a>
      </div>
    </nav>
  );
}

export function Footer() {
  return (
    <footer>
      <div className="in">
        <span>Noticer. Product pictures on this page use sample data.</span>
        <nav aria-label="Footer">
          <a href="/live">Live public audit</a>
          <a href="/pricing">Pricing</a>
          <a href="/docs">API docs</a>
          <a href="/login?next=/">Sign in</a>
        </nav>
        <span>Slack alerts and monthly reports included. Noticer only receives counts and record ids.</span>
      </div>
    </footer>
  );
}

export function FrontDoor() {
  return (
    <div className="fd home">
      <Nav />
      <main id="top">
        <section className="hero">
          <div className="wrap">
            <p className="name">Noticer for automation agencies</p>
            <h1 className="h">Prove your automations worked. <span>Before your client asks.</span></h1>
            <p className="sub">Your n8n, Make or Zapier run says success. Noticer checks the work really landed.</p>
            <div className="ctas"><a className="btn" href={SIGNUP}>Start free pilot</a><a className="more" href="#how">See how it works</a></div>
          </div>
          <div className="shot" id="shot" role="img" aria-label="Noticer on a desktop monitor and a phone, both showing the same sample ledger, with a run that reported 14 leads but delivered 0">
            <div className="scene" id="scene">
              <div className="floor" />
              <div className="mon">
                <div className="mscr">
                  <div className="win">
                    <div className="wbar"><i /><i /><i /><span>Noticer</span></div>
                    <div className="wbody">
                      <div className="wlist">
                        <div className="wh"><b>Notices</b><span className="spill">Sample</span></div>
                        <p className="wsub">Northpeak Automation · 186 checked today</p>
                        <div className="wg">Today</div>
                        <div>
                          {ROWS.map(([v, t, s, e], i) =>
                            v === "catch" ? (
                              <div className="r sel" key={i}><span className="m"><Mark v="bad" /></span><span><b>{t}</b><small>{s} · Slack alert sent</small></span><em style={{ color: "#FF3B30", fontWeight: 600 }}>0 of 14</em></div>
                            ) : (
                              <div className="r" key={i}><span className="m"><Mark v={v} /></span><span><b>{t}</b><small>{s}</small></span><em>{e}</em></div>
                            ),
                          )}
                        </div>
                      </div>
                      <div className="wrc">
                        <div className="wrh"><Disproved /></div>
                        <div className="wkv">
                          <div><span>Reference</span><span>R-73143</span></div>
                          <div><span>Result</span><span>0 of 14 found</span></div>
                          <div><span>Time</span><span>Today, 11:00</span></div>
                          <div><span>Workflow</span><span>Lead capture to CRM</span></div>
                          <div><span>Client</span><span>Brightline Dental</span></div>
                          <div className="wn">
                            <span>Note</span>
                            <ul>
                              <li><i style={{ background: "#FF3B30" }} />n8n said 14 leads were added. The CRM had 0.</li>
                              <li><i style={{ background: "#007AFF" }} />11:01 Slack alert sent to #client-alerts.</li>
                              <li><i style={{ background: "#34C759" }} />Fixed 11:22, before the client noticed.</li>
                            </ul>
                          </div>
                          <div><span>Signature</span><span className="sig">Valid</span></div>
                        </div>
                        <span className="wraw">View raw JSON</span>
                      </div>
                    </div>
                  </div>
                </div>
                <div className="chin" />
              </div>
              <div className="neck" /><div className="foot" />
              <div className="dev hdev" id="heroDev">
                <div className="scr">
                  <div className="isl" />
                  <div className="sb"><span>11:01</span><i /></div>
                  <div className="note" id="note">
                    <span className="ic">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="#36C5F0" d="M9 3a2 2 0 100 4h2V5a2 2 0 00-2-2zm0 5H4a2 2 0 100 4h5a2 2 0 100-4z" /><path fill="#2EB67D" d="M21 9a2 2 0 10-4 0v2h2a2 2 0 002-2zm-5 0V4a2 2 0 10-4 0v5a2 2 0 104 0z" /><path fill="#ECB22E" d="M15 21a2 2 0 100-4h-2v2a2 2 0 002 2zm0-5h5a2 2 0 100-4h-5a2 2 0 100 4z" /><path fill="#E01E5A" d="M3 15a2 2 0 104 0v-2H5a2 2 0 00-2 2zm5 0v5a2 2 0 104 0v-5a2 2 0 10-4 0z" /></svg>
                    </span>
                    <div><b>#client-alerts<span>now</span></b><p>Noticer: Lead capture to CRM said 14 leads. Brightline Dental&apos;s CRM has 0.</p></div>
                  </div>
                  <div className="lt"><b>Noticer</b><span>Northpeak Automation · sample</span></div>
                  <div className="gh">Today</div>
                  <div>
                    {ROWS.map(([v, t, s, e], i) =>
                      v === "catch" ? (
                        <div className="r catch" id="catchRow" key={i}>
                          <span className="m"><span className="was"><Mark v="run" /></span><span className="now"><Mark v="bad" /></span></span>
                          <span><b>{t}</b><small><span className="a">{s} · n8n says success</span><span className="b">{s} · Slack alert sent</span></small></span>
                          <em><span className="a">Checking…</span><span className="b">0 of 14</span></em>
                        </div>
                      ) : (
                        <div className="r" key={i}><span className="m"><Mark v={v} /></span><span><b>{t}</b><small>{s}</small></span><em>{e}</em></div>
                      ),
                    )}
                  </div>
                  <div className="tabs">
                    <span><svg viewBox="0 0 28 28"><rect x="4" y="6" width="20" height="2.4" rx="1.2" /><rect x="4" y="12.8" width="20" height="2.4" rx="1.2" /><rect x="4" y="19.6" width="13" height="2.4" rx="1.2" /></svg>Notices</span>
                    <span><svg viewBox="0 0 28 28"><circle cx="14" cy="10" r="5" /><path d="M4.5 24c1.3-5 5-7.5 9.5-7.5s8.2 2.5 9.5 7.5z" /></svg>Profile</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
          <p className="shotcap">Same ledger on desktop and phone. Sample data. <a href="/live">See the live public audit</a></p>
        </section>

        <section className="dark" id="catch">
          <div className="wrap rv">
            <p className="kick">It catches the silent failure.</p>
            <h2 className="h2" style={{ marginTop: 10 }}>Green isn&apos;t the same as done.</h2>
            <div className="versus">
              <div className="vs ok"><p className="lab">The workflow said</p><p className="big">14</p><p className="cap">leads added</p><span className="chip">✓ Success</span></div>
              <div className="vs no"><p className="lab">The CRM had</p><p className="big">0</p><p className="cap">new leads</p><span className="chip">✕ Disproved</span></div>
            </div>
            <p className="after">Noticer saw it at <b>11:00</b>. Your team heard in Slack at <b>11:01</b>. It was fixed by <b>11:22</b>. The client never knew.</p>
          </div>
        </section>

        <section id="receipts">
          <div className="split">
            <div className="rv">
              <p className="kick">Every run gets a receipt.</p>
              <h2 className="h2" style={{ marginTop: 10 }}>Proof you can tap.</h2>
              <p className="sub">Each check ends in one clear word, Proved, Inconclusive or Disproved, with the numbers behind it and a signature no one can quietly edit.</p>
              <ul className="facts">
                <li><b>Missing evidence never counts as a pass.</b>If Noticer can&apos;t see the result, it says Inconclusive, not Proved.</li>
                <li><b>Only counts and record ids.</b>Noticer never logs in to your n8n, Make or Zapier account.</li>
              </ul>
            </div>
            <div className="rv">
              <div className="dev">
                <div className="scr">
                  <div className="isl" />
                  <div className="sb"><span>11:02</span><i /></div>
                  <div className="rc">
                    <div className="nb"><span>‹ Notices</span><b>Receipt</b><span style={{ width: 56 }} /></div>
                    <div className="hd"><Disproved /></div>
                    <div className="kv">
                      <div><span>Reference</span><span>R-73143</span></div>
                      <div><span>Result</span><span>0 of 14 found</span></div>
                      <div><span>Time</span><span>Today, 11:00</span></div>
                      <div><span>Workflow</span><span>Lead capture to CRM</span></div>
                      <div><span>Client</span><span>Brightline Dental</span></div>
                      <div><span>Alert</span><span>Slack, 11:01</span></div>
                      <div><span>Signature</span><span className="sig">Valid</span></div>
                    </div>
                    <span className="raw">View raw JSON</span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>

        <section className="soft" id="report">
          <div className="wrap rv">
            <p className="kick">The monthly proof report.</p>
            <h2 className="h2" style={{ marginTop: 10 }}>Your client sees the work.<br />With your name on it.</h2>
            <div className="doc">
              <div className="top"><span className="lg"><i>N</i>Northpeak Automation</span><span className="when">Prepared for Brightline Dental<br />November 2026</span></div>
              <h3>Every automation we run for you, checked and signed.</h3>
              <div className="stats">
                <div><b>1,204</b><span>runs checked</span></div>
                <div><b>99.7%</b><span>proved</span></div>
                <div><b>3</b><span>problems caught and fixed</span></div>
              </div>
              <p className="caught"><b>Caught on 11 Dec:</b> lead capture reported 14 leads while the CRM had 0. Fixed in 21 minutes.</p>
              <p className="seal">
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l5.5 2v4.3c0 3.6-2.4 6.3-5.5 7.7C4.9 13.6 2.5 10.9 2.5 7.3V3z" fill="#34C759" /><path d="M5.3 8.1l1.9 1.9 3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
                Independently checked and signed by Noticer. Sample report.
              </p>
            </div>
          </div>
        </section>

        <section id="how">
          <div className="wrap rv">
            <p className="kick">Set up in an afternoon.</p>
            <h2 className="h2" style={{ marginTop: 10 }}>Three steps. No logins shared.</h2>
          </div>
          <div className="steps rv">
            <div className="step"><span className="n">Step 1</span><b>Add one step to your workflow.</b><p>The Noticer step goes at the end of an n8n, Make or Zapier workflow and says what the run did.</p></div>
            <div className="step"><span className="n">Step 2</span><b>Noticer checks where it landed.</b><p>It looks for the result in the CRM, sheet or app the work was meant to reach.</p></div>
            <div className="step"><span className="n">Step 3</span><b>You hear first.</b><p>A Slack alert within minutes of a quiet failure, and a proof report for every client each month.</p></div>
          </div>
        </section>

        <PricingSection />
      </main>
      <Footer />
      <FrontEffects />
    </div>
  );
}
