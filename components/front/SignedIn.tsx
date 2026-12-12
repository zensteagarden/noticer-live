"use client";
// "/" for a signed-in agency: their own phone ledger instead of the front door.
// A tiny inline script marks the page before it paints, so the front door never flashes.
import { useEffect, useState } from "react";
import { Ledger } from "@/components/ledger/Ledger";
import { supabase } from "@/components/watch/client";

export const SIGNED_IN_HINT = `try{var s=localStorage.getItem("noticer-watch-auth");if(s&&JSON.parse(s).access_token)document.documentElement.setAttribute("data-signed-in","")}catch(e){}`;

export function SignedInLedger() {
  const [mine, setMine] = useState(false);
  useEffect(() => {
    const root = document.documentElement;
    // The inline hint only runs on a full page load; after an in-app link it runs again here.
    if (!root.hasAttribute("data-signed-in") && hasSavedSession()) root.setAttribute("data-signed-in", "");
    if (!root.hasAttribute("data-signed-in")) return; // a visitor: nothing to look up
    const show = () => root.removeAttribute("data-signed-in");
    try {
      supabase().auth.getSession().then(({ data }) => (data.session ? setMine(true) : show()), show);
    } catch {
      show();
    }
  }, []);
  return mine ? <Ledger mode="mine" /> : null;
}

function hasSavedSession(): boolean {
  try {
    const s = localStorage.getItem("noticer-watch-auth");
    return Boolean(s && JSON.parse(s).access_token);
  } catch {
    return false;
  }
}
