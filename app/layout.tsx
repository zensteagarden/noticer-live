import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const inter = Inter({ variable: "--font-inter", subsets: ["latin"] });
const jetbrains = JetBrains_Mono({ variable: "--font-jetbrains", subsets: ["latin"] });

export const metadata: Metadata = {
  title: "Noticer Watch: proof of what your site actually serves",
  description:
    "Your systems say 200 OK. Noticer checks what customers actually see, and signs the proof. Paste your site and get real verdicts in a minute.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrains.variable} antialiased`}>
      <body className="min-h-screen bg-stage font-sans text-white selection:bg-gold/25 selection:text-white">{children}</body>
    </html>
  );
}
