import "server-only";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { readSession } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import type { Action, Resource } from "@/lib/team/permissions";
import { can, loadTeamContext, type TeamContext } from "./authz";

export const PREVIEW_COOKIE = "vs_team_preview";

/**
 * The whole internal portal sits behind one switch (setting "internal_portal"), OFF by default in production
 * so that deploying the code changes nothing until the owner turns it on. Development and tests have it on.
 */
export async function portalSwitchOn(): Promise<boolean> {
  if (process.env.NODE_ENV !== "production") return true;
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "internal_portal"));
  return (row?.value as { on?: boolean } | undefined)?.on === true;
}
export const teamEnabled = cache(portalSwitchOn);

/** The signed-in person's portal context for this request (one database read per request). */
export const teamContext = cache(async (): Promise<TeamContext | null> => {
  const s = await readSession("staff");
  if (!s) return null;
  const preview = (await cookies()).get(PREVIEW_COOKIE)?.value ?? null;
  return loadTeamContext(s, preview);
});

/** Pages: the internal portal, optionally gated on a permission. Every /team page starts with this. */
export async function requireTeam(resource?: Resource, action: Action = "view"): Promise<TeamContext> {
  if (!(await teamEnabled())) notFound();
  const s = await readSession("staff");
  if (!s) redirect("/admin/login/?next=/team/");
  const ctx = await teamContext();
  if (!ctx) redirect("/team/no-access/");
  if (resource && !can(ctx, resource, action)) redirect(`/team/denied/?need=${encodeURIComponent(`${resource}:${action}`)}`);
  return ctx;
}

/** APIs and server actions: same checks, `null` instead of a redirect (callers answer 401 / 403). */
export async function apiTeam(resource?: Resource, action: Action = "view"): Promise<TeamContext | null> {
  if (!(await teamEnabled())) return null;
  const ctx = await teamContext();
  if (!ctx) return null;
  if (resource && !can(ctx, resource, action)) return null;
  return ctx;
}
