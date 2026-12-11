import type { Metadata } from "next";
import { Pricing } from "@/components/watch/Pricing";

export const metadata: Metadata = { title: "Pricing · Noticer Watch", description: "Free, Starter $19, Pro $49 and Agency $149 a month." };

export default function PricingPage() {
  return <Pricing />;
}
