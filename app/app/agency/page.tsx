import type { Metadata } from "next";
import { AgencyDashboard } from "@/components/agency/AgencyDashboard";

export const metadata: Metadata = { title: "Agency dashboard · Noticer" };

export default function AgencyPage() {
  return <AgencyDashboard />;
}
