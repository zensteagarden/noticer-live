import type { Metadata } from "next";
import { Ledger } from "@/components/ledger/Ledger";

export const metadata: Metadata = {
  title: "Noticer · Proof your automations worked",
  description: "A live ledger of real, signed checks. Your workflow says success; Noticer checks where the work was meant to land. Free pilot for automation agencies.",
};

export default function Home() {
  return <Ledger />;
}
