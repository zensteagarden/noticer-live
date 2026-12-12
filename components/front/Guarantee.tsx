// "We miss it, that month is free." Shown on the plans only when NEXT_PUBLIC_SHOW_GUARANTEE is "1".
// Off by default: the offer and its terms wait for John's approval before they go live.

export const GUARANTEE_ON = process.env.NEXT_PUBLIC_SHOW_GUARANTEE === "1";

export const GUARANTEE = {
  title: "We miss it, that month is free.",
  body: "If a workflow we watch fails silently and we do not alert you within your plan's catch time, that month is free. Just reply to the alert email or write to us.",
  terms:
    "Terms: covers paid plans, for workflows that send their runs to Noticer. The catch time is the one listed for your plan. Tell us within 30 days of the missed failure. We refund that month's plan fee once per month, and the refund is the whole of what we owe.",
} as const;

export function Guarantee() {
  if (!GUARANTEE_ON) return null;
  return (
    <div className="found rv" role="note" aria-label="Guarantee">
      <div>
        <b>{GUARANTEE.title}</b>
        <p>{GUARANTEE.body}</p>
        <p style={{ fontSize: 13 }}>{GUARANTEE.terms}</p>
      </div>
    </div>
  );
}
