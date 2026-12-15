// Administrator sign-in for the checker. The key is checked inside the database (stored only as a
// hash, wrong guesses throttled); success sets a signed, HTTP-only, same-site session cookie.
import { ADMIN_COOKIE, ADMIN_TTL_S, newAdminSession, sameOrigin } from "@/lib/checker/session";
import { rpc } from "@/lib/watch/db";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response("Forbidden", { status: 403 });
  const form = await request.formData().catch(() => null);
  const key = form && typeof form.get("key") === "string" ? String(form.get("key")).trim() : "";
  let ok = false;
  try {
    ok = key.length >= 20 && key.length <= 200 && (await rpc<{ ok: boolean }>("checker_admin_ok", { p_key: key })).ok === true;
  } catch {
    ok = false;
  }
  const back = new URL("/check/admin", request.url);
  if (!ok) {
    back.searchParams.set("e", "1");
    return Response.redirect(back, 303);
  }
  return new Response(null, {
    status: 303,
    headers: {
      location: back.pathname,
      "set-cookie": `${ADMIN_COOKIE}=${newAdminSession()}; Path=/; Max-Age=${ADMIN_TTL_S}; HttpOnly; Secure; SameSite=Strict`,
      "cache-control": "no-store",
    },
  });
}
