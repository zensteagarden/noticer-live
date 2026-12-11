import type { Metadata } from "next";
import { Board } from "@/components/board/Board";

export const metadata: Metadata = {
  title: "Noticer · Deterministic outcome verification",
  description: "A live public audit of what status pages claim versus what their endpoints actually do, with a signed receipt for every verdict. Try any URL.",
};

export default function Home() {
  return <Board />;
}
