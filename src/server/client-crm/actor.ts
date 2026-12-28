import "server-only";
import { and, eq } from "drizzle-orm";
import { cache } from "react";
import { notFound, redirect } from "next/navigation";
import type { CrmRole } from "@/lib/client-crm";
import { apiCustomer, franchiseActing, readSession, requireCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";

/**
 * Who works in a Client CRM. The account always comes from the login, never from the address or the request:
 *  - the customer's own portal login = owner of the CRM of their account (also staff in "Login as customer");
 *  - a client_staff login = manager or executive of the one account in ccrm_members.
 * Both only while the account has the client_crm module. A franchise acting for its customer never gets in.
 */
export const CRM_MODULE = "client_crm" as const;
export type CrmActor = { orgId: string; userId: string; name: string; role: CrmRole; /** Real person when Vishwaship staff opened the account. */ viaStaff?: string | null };
export type Area = "portal" | "staff";
export const BASE: Record<Area, string> = { portal: "/portal/crm/", staff: "/client-crm/" };
export const API: Record<Area, string> = { portal: "/api/portal/crm/", staff: "/api/client-crm/" };

export async function memberActor(userId: string, name: string): Promise<CrmActor | null> {
  const db = await getDb(), M = schema.ccrmMembers;
  const [m] = await db.select().from(M).where(and(eq(M.userId, userId), eq(M.active, true)));
  if (!m || !(await hasFeature(m.orgId, CRM_MODULE))) return null;
  const [org] = await db.select({ status: schema.orgs.status }).from(schema.orgs).where(eq(schema.orgs.id, m.orgId));
  return org && org.status !== "suspended" ? { orgId: m.orgId, userId, name, role: m.role === "manager" ? "manager" : "executive" } : null;
}

/** APIs: null = not allowed. */
export async function apiCrmActor(area: Area): Promise<CrmActor | null> {
  if (area === "staff") { const s = await readSession("client_staff"); return s ? memberActor(s.userId, s.name) : null; }
  const s = await apiCustomer();
  if (!s || franchiseActing(s) || !(await hasFeature(s.orgId, CRM_MODULE))) return null;
  return { orgId: s.orgId, userId: s.userId, name: s.name, role: "owner", viaStaff: s.impersonatorId };
}

/** Pages: sends to the login, or "not found" when the account has no CRM. */
export const pageCrmActor = cache(async (area: Area): Promise<CrmActor> => {
  if (area === "portal") await requireCustomer();
  const a = await apiCrmActor(area);
  if (!a) { if (area === "staff") redirect("/client-crm/login/"); notFound(); }
  return a;
});
