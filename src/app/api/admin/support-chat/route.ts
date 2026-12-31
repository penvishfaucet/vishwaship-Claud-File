import { NextResponse } from "next/server";
import { isSupportBox } from "@/lib/support-boxes";
import { apiSupport } from "@/server/support/access";
import { apiError } from "@/server/http";
import { type InboxFilter, staffCalls, staffInbox, staffUnread } from "@/server/support/chat";

export const dynamic = "force-dynamic";

/** Admin → Support Chat inbox (polled every few seconds). ?lite=1: only the unread part (the watcher on every Admin page). */
export async function GET(req: Request) {
  const s = await apiSupport();
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const url = new URL(req.url);
  const unread = await staffUnread(s);
  if (url.searchParams.get("lite") === "1") return NextResponse.json({ ...unread, calls: await staffCalls(s) }, { headers: { "cache-control": "no-store" } });
  const f = url.searchParams.get("filter");
  const filter: InboxFilter = f === "closed" || f === "all" ? f : "open";
  const b = url.searchParams.get("box"), box = b === "mine" || b === "call" || b === "solved" || isSupportBox(b) ? b : null;
  return NextResponse.json({ ...unread, chats: await staffInbox({ filter, box, actor: s, userId: s.userId, q: url.searchParams.get("q") ?? "" }) }, { headers: { "cache-control": "no-store" } });
}
