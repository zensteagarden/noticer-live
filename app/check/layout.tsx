// Noticer Check: the free public claim checker. Its own look, separate from the Noticer site.
import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { TextSize } from "@/components/check/TextSize";
import "./check.css";

export const metadata: Metadata = {
  title: "Noticer Check: don't just take their word for it",
  description: "Submit a screenshot. Check the evidence. Find out what actually holds up. Free, no account.",
};

export const viewport: Viewport = { themeColor: "#ffffff", colorScheme: "light" };

export default function CheckLayout({ children }: LayoutProps<"/check">) {
  return (
    <div className="nck">
      <div className="nck-wrap">
        <header className="nck-top">
          <Link href="/check" className="nck-brand">
            Noticer Check
          </Link>
          <TextSize />
        </header>
        <main id="main">{children}</main>
        <footer className="nck-foot">
          <span>Free and independent. No ads, no account.</span>
          <Link href="/check/privacy">Privacy and retention</Link>
          <span>Powered by Noticer</span>
        </footer>
      </div>
    </div>
  );
}
