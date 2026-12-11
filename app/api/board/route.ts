import { loadBoard } from "@/lib/board/db";

// Recent public receipts and the board's numbers, read straight from the database.
export async function GET() {
  try {
    return Response.json(await loadBoard(), { headers: { "cache-control": "public, max-age=10" } });
  } catch (e) {
    console.error(`[board] load failed: ${(e as Error).message.slice(0, 200)}`);
    return Response.json({ error: "The receipt feed is not reachable right now." }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
