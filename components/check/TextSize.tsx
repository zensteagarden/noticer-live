"use client";
// Larger or smaller text for the checker pages, remembered on this device.
import { useEffect } from "react";

function apply(scale: number) {
  document.documentElement.style.fontSize = scale > 1 ? `${scale * 100}%` : "";
}

export function TextSize() {
  useEffect(() => {
    apply(Number(localStorage.getItem("nck_scale") || "1"));
    return () => apply(1);
  }, []);
  const size = (delta: number) => {
    const now = Number(localStorage.getItem("nck_scale") || "1");
    const next = Math.min(1.5, Math.max(1, Math.round((now + delta) * 1000) / 1000));
    localStorage.setItem("nck_scale", String(next));
    apply(next);
  };
  return (
    <div className="nck-size" role="group" aria-label="Text size">
      <button type="button" onClick={() => size(-0.125)} aria-label="Make text smaller">A−</button>
      <button type="button" onClick={() => size(0.125)} aria-label="Make text larger">A+</button>
    </div>
  );
}
