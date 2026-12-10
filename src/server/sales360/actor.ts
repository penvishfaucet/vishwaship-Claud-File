import "server-only";
import { redirect } from "next/navigation";
import { apiStaff, requireStaff } from "@/server/auth/session";
import { type Actor, s360Role } from "./core";

/** Signed-in staff with a Sales360 role, for pages (redirects when there is none). */
export async function pageActor(): Promise<Actor & { name: string }> {
  const s = await requireStaff();
  const r = await s360Role(s);
  if (!r) redirect("/admin/?denied=sales360");
  return { userId: s.userId, role: s.role, s360: r, name: s.name };
}

/** Same for API routes; null = 403. */
export async function apiActor(): Promise<(Actor & { name: string }) | null> {
  const s = await apiStaff();
  if (!s) return null;
  const r = await s360Role(s);
  return r ? { userId: s.userId, role: s.role, s360: r, name: s.name } : null;
}
