import type { Metadata } from "next";
import { TrialRunner } from "@/components/watch/TrialRunner";

export const metadata: Metadata = { title: "Watching your site · Noticer Watch" };

export default function WatchPage() {
  return <TrialRunner />;
}
