import type { Metadata } from "next";
import { AccountDashboard } from "@/components/watch/AccountDashboard";

export const metadata: Metadata = { title: "Your dashboard · Noticer Watch" };

export default function AppPage() {
  return <AccountDashboard />;
}
