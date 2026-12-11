import { boardRpc } from "@/lib/board/db";

// Checks that a receipt hash and its signature belong together. The secret never leaves the database.
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const hash = q.get("hash") ?? "";
  const signature = q.get("signature") ?? "";
  if (!/^[a-f0-9]{64}$/.test(hash) || !/^[a-f0-9]{64}$/.test(signature)) return Response.json({ valid: false }, { headers: { "cache-control": "no-store" } });
  try {
    const valid = await boardRpc<boolean>("noticer_board_verify", { p_receipt_hash: hash, p_signature: signature }, { secret: false });
    return Response.json({ valid: valid === true }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "The signature check is not reachable right now." }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
