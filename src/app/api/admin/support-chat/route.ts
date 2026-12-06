import { NextResponse } from "next/server";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { type InboxFilter, staffInbox, staffUnread } from "@/server/support/chat";

export const dynamic = "force-dynamic";

/** Admin → Support Chat inbox (polled every few seconds). ?lite=1: only the unread part (the watcher on every Admin page). */
export async function GET(req: Request) {
  const s = await apiStaff("tickets.read");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const url = new URL(req.url);
  const unread = await staffUnread();
  if (url.searchParams.get("lite") === "1") return NextResponse.json(unread, { headers: { "cache-control": "no-store" } });
  const f = url.searchParams.get("filter");
  const filter: InboxFilter = f === "closed" || f === "all" ? f : "open";
  return NextResponse.json({ ...unread, chats: await staffInbox({ filter, q: url.searchParams.get("q") ?? "" }) }, { headers: { "cache-control": "no-store" } });
}
