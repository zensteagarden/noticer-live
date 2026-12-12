/* Verified by Noticer: a small badge for an agency's own website.
   <script src="https://noticer.io/badge.js" data-agency="YOUR-BADGE-ID" async></script>
   Shows a live count and links to the agency's public proof page. Never shows client names. */
(function () {
  "use strict";
  var me = document.currentScript || document.querySelector("script[data-agency]");
  if (!me) return;
  var id = (me.getAttribute("data-agency") || "").toLowerCase();
  if (!/^[a-z0-9]{4,24}$/.test(id)) return;
  var origin;
  try { origin = new URL(me.src).origin; } catch (e) { origin = "https://noticer.io"; }

  var host = document.createElement("span");
  host.style.display = "inline-block";
  me.parentNode.insertBefore(host, me.nextSibling);
  var root = host.attachShadow ? host.attachShadow({ mode: "open" }) : host;
  var dark = me.getAttribute("data-theme") === "dark";

  function el(tag, css, text) { var e = document.createElement(tag); if (css) e.style.cssText = css; if (text != null) e.textContent = text; return e; }
  var a = el("a",
    "display:inline-flex;align-items:center;gap:8px;padding:6px 12px 6px 7px;border-radius:999px;text-decoration:none;" +
    "font:13px/1.15 -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;letter-spacing:-.01em;" +
    (dark ? "background:#1C1C1E;color:#fff;border:.5px solid rgba(255,255,255,.18);" : "background:#fff;color:#000;border:.5px solid rgba(60,60,67,.29);box-shadow:0 1px 3px rgba(0,0,0,.06);"));
  a.href = origin + "/a/" + id;
  a.target = "_blank";
  a.rel = "noopener";
  a.innerHTML = '<svg width="22" height="22" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1l5.5 2v4.3c0 3.6-2.4 6.3-5.5 7.7C4.9 13.6 2.5 10.9 2.5 7.3V3z" fill="#34C759"/><path d="M5.3 8.1l1.9 1.9 3.6-3.8" fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  var t = el("span", "display:block");
  var b = el("b", "display:block;font-weight:600", "Verified by Noticer");
  var s = el("span", "display:block;font-size:11px;opacity:.6", "Every automation checked");
  t.appendChild(b); t.appendChild(s); a.appendChild(t); root.appendChild(a);

  fetch(origin + "/api/badge/" + id).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
    if (!d) return;
    var n = d.month_checks > 0 ? d.month_checks : d.runs_30d;
    if (n > 0) s.textContent = n.toLocaleString("en-US") + (d.month_checks > 0 ? " runs checked this month" : " runs checked in 30 days");
    a.setAttribute("aria-label", "Verified by Noticer. " + s.textContent + ". Opens the public proof page.");
  }).catch(function () {});
})();
