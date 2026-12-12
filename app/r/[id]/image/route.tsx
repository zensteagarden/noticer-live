// The receipt as a picture: link previews in Slack, iMessage and email, and "Save image".
import { ImageResponse } from "next/og";
import { loadReceipt } from "@/lib/receipt/load";
import { fixLabel, headline, shortHash, slipOf, type V } from "@/lib/receipt/model";

const FILL: Record<V, string> = { ok: "#34C759", mid: "#FF9500", bad: "#FF3B30" };

function Mark({ v, size }: { v: V; size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28">
      <circle cx="14" cy="14" r="14" fill={FILL[v]} />
      {v === "ok" && <path d="M8.2 14.4l3.8 3.8 7.8-8.2" fill="none" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />}
      {v === "mid" && <path d="M8 14h12" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />}
      {v === "bad" && <path d="M9.5 9.5l9 9M18.5 9.5l-9 9" stroke="#fff" strokeWidth="2.8" strokeLinecap="round" />}
    </svg>
  );
}

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const r = await loadReceipt(id);
  if (!r) return new Response("Not found", { status: 404 });
  const s = slipOf(r);
  const grey = "rgba(60,60,67,.6)";
  const download = new URL(request.url).searchParams.get("download") === "1";

  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", background: "#F2F2F7", padding: "56px 64px", fontFamily: "sans-serif" }}>
        <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 560, paddingRight: 40 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 14, fontSize: 32, fontWeight: 700 }}>
            <svg width="44" height="44" viewBox="0 0 26 26"><rect width="26" height="26" rx="7" fill="#007AFF" /><path d="M7.5 13.4l3.6 3.6 7.4-7.8" fill="none" stroke="#fff" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
            Noticer
          </div>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ fontSize: 58, fontWeight: 800, letterSpacing: -2, lineHeight: 1.05 }}>{headline(s)}</div>
            <div style={{ fontSize: 28, color: grey, marginTop: 18 }}>{`${s.workflow} · ${s.client}`}</div>
          </div>
          <div style={{ display: "flex", fontSize: 22, color: grey }}>Checked and signed by Noticer, independently of the workflow.</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", width: 452, background: "#fff", borderRadius: 28, padding: "34px 36px", boxShadow: "0 20px 50px rgba(0,0,0,.12)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 18 }}>
            <Mark v={s.v} size={64} />
            <div style={{ fontSize: 40, fontWeight: 800, letterSpacing: -1 }}>{s.title}</div>
          </div>
          <div style={{ display: "flex", marginTop: 28, borderTop: "2px dashed #E5E5EA", borderBottom: "2px dashed #E5E5EA" }}>
            <div style={{ display: "flex", flexDirection: "column", width: "50%", padding: "18px 0" }}>
              <div style={{ fontSize: 20, color: grey }}>{s.said.label}</div>
              <div style={{ fontSize: 64, fontWeight: 700, letterSpacing: -2 }}>{s.said.value}</div>
              <div style={{ fontSize: 20, color: grey }}>{s.said.unit}</div>
            </div>
            <div style={{ display: "flex", flexDirection: "column", width: "50%", padding: "18px 0 18px 24px", borderLeft: "2px dashed #E5E5EA" }}>
              <div style={{ fontSize: 20, color: grey }}>{s.found.label}</div>
              <div style={{ fontSize: 64, fontWeight: 700, letterSpacing: -2, color: FILL[s.v] }}>{s.found.value}</div>
              <div style={{ fontSize: 20, color: grey }}>{s.found.unit}</div>
            </div>
          </div>
          {s.v === "bad" ? (
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginTop: 24, padding: "16px 20px", borderRadius: 18, background: s.fixMinutes !== null ? "#EAF8EE" : "#FFF4E5", color: s.fixMinutes !== null ? "#1E7F3A" : "#A35A00", fontSize: 22, fontWeight: 600 }}>
              <span>{s.fixMinutes !== null ? "Fixed and verified within" : "Waiting for the next verified run"}</span>
              <span style={{ fontSize: 30, fontWeight: 700, whiteSpace: "nowrap", marginLeft: 16 }}>{s.fixMinutes !== null ? fixLabel(s.fixMinutes) : "Open"}</span>
            </div>
          ) : (
            <div style={{ display: "flex", marginTop: 24, fontSize: 22, color: grey }}>{s.v === "ok" ? "The result is where the workflow said." : "Not enough evidence, so not counted as a pass."}</div>
          )}
          <div style={{ display: "flex", justifyContent: "space-between", marginTop: "auto", fontSize: 18, color: grey }}>
            <span style={{ color: "#1E7F3A", fontWeight: 600 }}>{s.receiptId ? "Signed by Noticer" : "Not signed"}</span>
            <span>{s.receiptId ? shortHash(s.receiptId) : ""}</span>
          </div>
        </div>
      </div>
    ),
    {
      width: 1200,
      height: 630,
      headers: {
        "cache-control": "public, max-age=300, s-maxage=300",
        ...(download ? { "content-disposition": `attachment; filename="noticer-receipt-${s.id}.png"` } : {}),
      },
    },
  );
}
