// The receipt slip (designer's "Failure caught" receipt, 2026-12-12): one white slip with a torn
// edge, sized in em so it scales anywhere. Plain markup, usable from server and client parts.
import { clockIn, dateIn, fixLabel, shortHash, type Slip as SlipT, type V } from "@/lib/receipt/model";
import "./slip.css";

const COLOR = { grey: "#8E8E93", red: "#FF3B30", blue: "#007AFF", green: "#34C759", orange: "#FF9500" } as const;
const NAME: Record<V, string> = { ok: "Proved", mid: "Inconclusive", bad: "Disproved" };

export function SlipMark({ v }: { v: V }) {
  const fill = v === "ok" ? "#34C759" : v === "mid" ? "#FF9500" : "#FF3B30";
  return (
    <svg viewBox="0 0 28 28" role="img" aria-label={NAME[v]}>
      <circle cx="14" cy="14" r="14" fill={fill} />
      {v === "ok" && <path d="M8.2 14.4l3.8 3.8 7.8-8.2" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />}
      {v === "mid" && <path d="M8 14h12" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />}
      {v === "bad" && <path d="M9.5 9.5l9 9M18.5 9.5l-9 9" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />}
    </svg>
  );
}

export function Shield() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l5.5 2v4.3c0 3.6-2.4 6.3-5.5 7.7C4.9 13.6 2.5 10.9 2.5 7.3V3z" fill="#34C759" /><path d="M5.3 8.1l1.9 1.9 3.6-3.8" fill="none" stroke="#fff" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
}

export function Logo() {
  return (
    <svg viewBox="0 0 26 26" aria-hidden="true"><rect width="26" height="26" rx="7" fill="#007AFF" /><path d="M7.5 13.4l3.6 3.6 7.4-7.8" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
  );
}

export function Slip({ s, tz, sample, linkHost = "noticer.io", style, signedHref }: {
  s: SlipT;
  tz?: string;
  sample?: boolean;
  linkHost?: string;
  style?: React.CSSProperties;
  /** Where "Signed by Noticer" links to (the kernel receipt). Omit for a plain slip. */
  signedHref?: string;
}) {
  const label = `${s.title}: ${s.said.label} ${s.said.value} ${s.said.unit}, ${s.found.label} ${s.found.value} ${s.found.unit}${s.fixMinutes !== null ? `, fixed in ${fixLabel(s.fixMinutes)}` : ""}`;
  return (
    <div className="ck-wrap" style={style}>
      <div className={`ck ck-${s.v}`} role="img" aria-label={label}>
        <div className="ck-top"><span className="ck-brand"><Logo />Noticer</span><span>{dateIn(s.at, tz)}</span></div>
        <div className="ck-hero"><SlipMark v={s.v} /><h3>{s.title}</h3><p>{s.workflow} · {s.client}</p></div>
        <div className="ck-vs">
          <div><span>{s.said.label}</span><b>{s.said.value}</b><span>{s.said.unit}</span></div>
          <div className="f"><span>{s.found.label}</span><b>{s.found.value}</b><span>{s.found.unit}</span></div>
        </div>
        <ol className="ck-tl">
          {s.steps.map((st, i) => (
            <li key={i}><time dateTime={st.at}>{clockIn(st.at, tz)}</time><i style={{ background: COLOR[st.color] }} /><span>{st.text}</span></li>
          ))}
        </ol>
        {s.v === "bad" && (
          s.fixMinutes !== null
            ? <div className="ck-rec"><span>Fixed and verified within</span><b>{fixLabel(s.fixMinutes)}</b></div>
            : <div className="ck-rec open"><span>Waiting for the next verified run</span><b>Open</b></div>
        )}
        <div className="ck-sig">
          {s.receiptId
            ? (signedHref ? <a className="ok" href={signedHref}><Shield />Signed by Noticer</a> : <span className="ok"><Shield />Signed by Noticer</span>)
            : <span>Not signed: no evidence to sign</span>}
          {s.receiptId && <code>{shortHash(s.receiptId)}</code>}
        </div>
        <div className="ck-link">{linkHost}/r/{s.id}</div>
        {sample && <div className="ck-sample">Sample receipt</div>}
      </div>
    </div>
  );
}
