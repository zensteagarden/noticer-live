import { loadBoard } from "@/lib/board/db";

// Recent public receipts and the board's numbers, read straight from the database.
export async function GET() {
  try {
    return Response.json(await loadBoard(), { headers: { "cache-control": "public, max-age=10" } });
  } catch {
    return Response.json({ error: "The receipt feed is not reachable right now." }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
