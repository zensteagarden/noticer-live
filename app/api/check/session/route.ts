// A fresh form token plus the public limits the page needs (paused or not, largest upload).
import { getConfig } from "@/lib/checker/store";
import { newFormToken } from "@/lib/checker/session";
import { json } from "@/lib/watch/api";

export async function GET() {
  let paused = false;
  let message: string | null = null;
  let maxMb = 4;
  try {
    const c = await getConfig();
    paused = Boolean(c?.paused);
    message = paused ? (c?.pause_message ?? null) : null;
    maxMb = Math.min(4, Math.max(1, Number(c?.max_upload_mb) || 4));
  } catch {
    // Database unreachable: the page still works; the submission itself will explain any problem.
  }
  return json({ t: newFormToken(), paused, message, max_upload_mb: maxMb });
}
