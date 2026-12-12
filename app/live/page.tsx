// Noticer's live public audit: 25 public services, every 15 minutes, every verdict signed.
import type { Metadata } from "next";
import { Ledger } from "@/components/ledger/Ledger";

export const metadata: Metadata = {
  title: "Noticer's live public audit",
  description: "25 public services checked every 15 minutes: what their status page says against what their live endpoint does, each verdict signed.",
};

export default function LivePage() {
  return <Ledger mode="public" />;
}
