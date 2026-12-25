import "server-only";
import { refreshFromCarrier } from "./service";

/** Checked with the courier this recently: shown as it is. */
const FRESH_MS = 3 * 60_000;
/** The page never waits longer than this for the courier; a slower answer is there at the next look. */
const WAIT_MS = 4_000;
const FINAL = new Set(["delivered", "rto_delivered", "cancelled", "lost", "reverse_delivered"]);
const asked = new Map<string, number>();

type Seen = { id: string; awb: string | null; provider: string; status: string; bookingStatus: string; lastSyncAt: Date | null };

/**
 * Someone opened the tracking link: ask the courier first when our last check is older than 3 minutes, so the page shows
 * what the courier's website shows now. One question per parcel in 3 minutes, however many people look. True = read again.
 */
export async function refreshOnView(s: Seen, now = Date.now()): Promise<boolean> {
  if (!s.awb || s.provider === "demo" || s.bookingStatus !== "confirmed" || FINAL.has(s.status)) return false;
  if (s.lastSyncAt && now - s.lastSyncAt.getTime() < FRESH_MS) return false;
  if (now - (asked.get(s.id) ?? 0) < FRESH_MS) return false;
  if (asked.size > 5000) asked.clear();
  asked.set(s.id, now);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((ok) => { timer = setTimeout(() => ok(false), WAIT_MS); });
  const done = refreshFromCarrier(s.id, { willRetry: true }).then((r) => r.ok, () => false);
  try { return await Promise.race([done, late]); } finally { clearTimeout(timer); }
}
