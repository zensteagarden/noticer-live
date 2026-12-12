// Noticer's live public audit: 25 public services, scheduled every 15 minutes, every verdict signed.
// The schedule can run late or skip, so the page shows when the last check actually ran.
import type { Metadata } from "next";
import { Ledger } from "@/components/ledger/Ledger";

export const metadata: Metadata = {
  title: "Noticer's live public audit",
  description: "25 public services, their status page against their live endpoint, each verdict signed. Checks are scheduled every 15 minutes and the page shows when the last one ran.",
};

export default function LivePage() {
  return <Ledger mode="public" />;
}
