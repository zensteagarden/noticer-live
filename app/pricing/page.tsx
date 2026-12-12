// Pricing: the same tiers as the front door (approved ladder, 2026-12-12).
import type { Metadata } from "next";
import { Footer, Nav } from "@/components/front/FrontDoor";
import { FrontEffects } from "@/components/front/FrontEffects";
import { PricingSection } from "@/components/front/Pricing";
import "@/components/front/front.css";

export const metadata: Metadata = {
  title: "Pricing · Noticer",
  description: "Priced by clients. Free for one client, Solo $29, Agency $99, Scale $299 a month. Founding offer: Agency for $199 for the first year.",
};

export default function PricingPage() {
  return (
    <div className="fd">
      <Nav />
      <main>
        <PricingSection heading="h1" />
      </main>
      <Footer />
      <FrontEffects />
    </div>
  );
}
