import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";

/** Admin → Courier account → "Partner panel link": the partner panel's order page, with {awb} / {order} / {lr}. */
const Body = z.object({ id: z.string().min(3).max(64), panelUrl: z.string().trim().max(500) });

export async function POST(req: Request) {
  let raw: unknown;
  try { raw = await req.json(); } catch { return apiError(400, "validation_error", "Body must be JSON"); }
  const p = Body.safeParse(raw);
  if (!p.success) return apiError(422, "validation_error", "Enter the partner panel link");
  const s = await apiStaff("integrations.write");
  if (!s) return apiError(403, "forbidden", "You do not have permission for this action");
  const url = p.data.panelUrl;
  if (url && !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(url)) return apiError(422, "validation_error", "The link must start with https:// and the partner's website");
  const db = await getDb();
  const [a] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.id, p.data.id), eq(schema.providerAccounts.category, "shipping")));
  if (!a) return apiError(404, "not_found", "Courier account not found");
  const cfg = { ...((a.configPublic ?? {}) as Record<string, unknown>) };
  if (url) cfg.panelUrl = url; else delete cfg.panelUrl;
  await db.update(schema.providerAccounts).set({ configPublic: cfg }).where(eq(schema.providerAccounts.id, a.id));
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "courier.panel_link", targetType: "provider_account", targetId: a.id, details: { panelUrl: url || null } });
  return NextResponse.json({ ok: true, message: url ? "Partner panel link saved" : "Partner panel link removed" });
}
