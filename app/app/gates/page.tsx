import type { Metadata } from "next";
import { Gates } from "@/components/gates/Gates";

export const metadata: Metadata = { title: "Zap gates · Noticer", robots: { index: false } };

export default function GatesPage() {
  return <Gates />;
}
