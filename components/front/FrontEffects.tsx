"use client";
// The front door's few moving parts: the product shot scaled to fit, the caught run turning
// red with its Slack banner, one quiet reveal per section, and notices from the address bar.
import { useEffect, useState } from "react";

export function FrontEffects() {
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const shot = document.getElementById("shot");
    const scene = document.getElementById("scene");
    const fit = () => {
      if (!shot || !scene) return;
      const narrow = window.innerWidth < 700, W = narrow ? 820 : 1140, off = narrow ? 320 : 0, s = shot.clientWidth / W;
      scene.style.transform = `translateX(${-off * s}px) scale(${s})`;
      shot.style.height = `${712 * s}px`;
    };
    fit();
    window.addEventListener("resize", fit);

    const timers: number[] = [];
    timers.push(window.setTimeout(() => {
      document.getElementById("catchRow")?.classList.add("go");
      timers.push(window.setTimeout(() => document.getElementById("note")?.classList.add("on"), reduce ? 0 : 900));
    }, reduce ? 0 : 1500));

    const els = document.querySelectorAll(".fd .rv");
    let io: IntersectionObserver | null = null;
    if ("IntersectionObserver" in window && !reduce) {
      io = new IntersectionObserver((es) => es.forEach((e) => {
        if (e.isIntersecting) { e.target.classList.add("in"); io?.unobserve(e.target); }
      }), { threshold: 0.15 });
      els.forEach((el) => io!.observe(el));
    } else els.forEach((el) => el.classList.add("in"));

    return () => {
      window.removeEventListener("resize", fit);
      timers.forEach(clearTimeout);
      io?.disconnect();
    };
  }, []);
  return null;
}

/** A short note when someone comes back from the founding checkout without buying. */
export function QueryNotice() {
  const [text, setText] = useState("");
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    if (p.get("founding") === "full") setText("All ten founding places are taken. The free plan is still open, and Agency is $99 a month.");
    else if (p.get("checkout") === "later") setText("Checkout is not open right now. Start free and we will hold your founding place.");
  }, []);
  return text ? <p className="notice" role="status">{text}</p> : null;
}
