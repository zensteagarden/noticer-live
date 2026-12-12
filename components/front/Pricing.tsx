// The pricing section of the front door, also the whole of /pricing (approved ladder, 2026-12-12).
import { FLOW_PLANS, FOUNDING, TRIAL_DAYS, YEARLY_MONTHS } from "@/lib/watch/config";
import { QueryNotice } from "./FrontEffects";
import { Guarantee } from "./Guarantee";

export const SIGNUP = "/login?mode=signup&next=/app/agency";

const TIERS = [
  { id: "free", cta: "Start free", hl: "" },
  { id: "solo", cta: "Choose Solo", hl: "" },
  { id: "agency", cta: "Choose Agency", hl: "Most agencies" },
  { id: "scale", cta: "Choose Scale", hl: "" },
] as const;

export function PricingSection({ heading = "h2" }: { heading?: "h1" | "h2" }) {
  const H = heading;
  return (
    <section className="soft" id="price">
      <div className="wrap rv">
        <p className="kick">Pricing</p>
        <H className="h2" style={{ marginTop: 10 }}>Priced by clients. Start free.</H>
        <p style={{ marginTop: 10 }}>Every new account gets the Agency plan free for {TRIAL_DAYS} days, logo reports included. No card. After that it moves to Free by itself.</p>
      </div>
      <QueryNotice />
      <div className="found rv">
        <div>
          <b>Founding offer: the Agency plan for ${FOUNDING.price} for your whole first year.</b>
          <p>
            That is the $99-a-month plan, 15 clients and reports with your logo, for ${FOUNDING.price} instead of $1,188. For the first {FOUNDING.limit} agencies only.
            Start on the free plan. When your first real check passes, the offer is yours to take or leave.
          </p>
        </div>
        <a className="btn" href={SIGNUP}>Start free</a>
      </div>
      <div className="tiers rv">
        {TIERS.map((t) => {
          const p = FLOW_PLANS[t.id];
          return (
            <div className={`tier${t.hl ? " hi" : ""}`} key={t.id}>
              <span className="hl">{t.hl}</span>
              <span className="tn">{p.name}</span>
              <span className="tp">${p.price}<small>{p.price ? " /mo" : ""}</small></span>
              {p.price > 0 && (
                <p className="tw" style={{ marginTop: 4 }}>
                  ${(p.price / p.clients).toFixed(2).replace(/\.00$/, "")} a client each month. Or ${(p.price * YEARLY_MONTHS).toLocaleString("en-US")} a year, 2 months free.
                </p>
              )}
              <p className="tw">{p.blurb}</p>
              <ul className="tl">
                <li><span>Clients</span><b>{p.clients}</b></li>
                <li><span>Checks a month</span><b>{p.checks.toLocaleString("en-US")}</b></li>
                <li><span>Quiet workflow caught</span><b>{p.caught}</b></li>
                <li><span>Proof reports</span><b>{p.reports}</b></li>
                <li><span>History</span><b>{p.history}</b></li>
              </ul>
              <a className="tb" href={SIGNUP}>{t.cta}</a>
            </div>
          );
        })}
      </div>
      <Guarantee />
      <div className="pnotes rv">
        <p className="all">
          Every plan checks each run the moment it reports, sends alerts to Slack or any webhook, signs every verdict, and gives each client a private monthly proof report. Unlimited workflows. No card needed to start.
        </p>
        <div className="pq">
          <p><b>What is a check?</b> Each time one of your workflows finishes, it tells Noticer what it did. Noticer checks that and gives a verdict. That is one check.</p>
          <p><b>How much would I use?</b> An agency with 5 clients, about 5 workflows each, running about 15 times a day, makes roughly 11,000 checks a month. Agency covers it with room to spare.</p>
          <p><b>What if I go over?</b> Nothing stops mid-month. You get a notice at 80% and 100%, and move up the next month.</p>
        </div>
      </div>
    </section>
  );
}
