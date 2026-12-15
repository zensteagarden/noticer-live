import { ADMIN_COOKIE, sameOrigin } from "@/lib/checker/session";

export async function POST(request: Request) {
  if (!sameOrigin(request)) return new Response("Forbidden", { status: 403 });
  return new Response(null, {
    status: 303,
    headers: { location: "/check/admin", "set-cookie": `${ADMIN_COOKIE}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict` },
  });
}
