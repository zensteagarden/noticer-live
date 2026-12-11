"use client";
import { useEffect, useState } from "react";

/** A short note when the founding checkout sent the visitor back here. */
export function OfferNotice() {
  const [text, setText] = useState("");
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("founding") === "full") setText("All ten founding places are taken. The free pilot is still open.");
    else if (p.get("checkout") === "later") setText("Checkout is not open right now. Start the free pilot and we will hold your place.");
  }, []);
  if (!text) return null;
  return <p role="status" className="mb-8 rounded-xl border border-[#E8D9A8] bg-[#FBF5E3] px-4 py-3 text-[15px] text-[#6B5414]">{text}</p>;
}
