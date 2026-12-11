import { boardRpc } from "@/lib/board/db";
import { ipHash, json } from "@/lib/watch/api";

// Saves a "Request API Access" email.
export async function POST(request: Request) {
  let body: { email?: unknown; useCase?: unknown };
  try {
    body = await request.json();
  } catch {
    return json({ error: "Send JSON." }, 400);
  }
  const email = typeof body.email === "string" ? body.email.trim() : "";
  const useCase = typeof body.useCase === "string" ? body.useCase.slice(0, 1000) : "";
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "Enter a valid email address." }, 400);
  try {
    if (!(await boardRpc<boolean>("noticer_board_rate", { p_ip_hash: `w:${ipHash(request)}`, p_limit: 5 }))) {
      return json({ error: "Too many requests. Try again in a minute." }, 429);
    }
    await boardRpc("noticer_board_waitlist", { p_email: email, p_use_case: useCase });
  } catch {
    return json({ error: "We could not save that right now. Please try again." }, 503);
  }
  return json({ ok: true });
}
