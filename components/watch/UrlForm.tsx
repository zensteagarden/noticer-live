"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

/** The one field that starts everything: a website or API address. */
export function UrlForm({ cta = "Watch my site", autoFocus = false }: { cta?: string; autoFocus?: boolean }) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  return (
    <form
      className="w-full"
      onSubmit={(e) => {
        e.preventDefault();
        const v = url.trim();
        if (!v || !/[a-z0-9-]+\.[a-z]{2,}/i.test(v)) {
          setError("Enter your website or API address, such as yourstore.com.");
          return;
        }
        router.push(`/watch?url=${encodeURIComponent(v)}`);
      }}
    >
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <label htmlFor="watch-url" className="sr-only">Your website or API address</label>
        <input
          id="watch-url"
          name="url"
          type="text"
          inputMode="url"
          autoComplete="url"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus={autoFocus}
          placeholder="yourstore.com or api.yourapp.com/health"
          value={url}
          onChange={(e) => {
            setUrl(e.target.value);
            setError("");
          }}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "watch-url-error" : undefined}
          className="hairline-all min-w-0 flex-1 rounded-md bg-[#0F172A] px-4 py-3 font-mono text-[14px] text-white placeholder:text-[#64748B] focus:border-gold focus:outline-none"
        />
        <button type="submit" className="cursor-pointer rounded-md border border-gold bg-gold px-5 py-3 text-[14px] font-bold text-ink transition-all hover:bg-[#f0d070] active:scale-[0.98]">
          {cta}
        </button>
      </div>
      {error && <p id="watch-url-error" role="alert" className="mt-2 text-[13px] text-[#FCA5A5]">{error}</p>}
    </form>
  );
}
