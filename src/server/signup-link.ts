import "server-only";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { getDb, schema } from "@/server/db/client";
import { getCustomerRateLink } from "@/server/customer-rate-links";

/**
 * Sign-ups from a rate plan link (owner 2026-12-26). "Sign up" on the link's page opens /rate-list/custom/<id>/join/,
 * which remembers the link in a cookie. The new account keeps the link (org setting "signup_link") and its lead goes to
 * the salesman who made the link, unless another salesman already works on that person. The plan itself is not switched
 * on here: a link can be forwarded to anyone, so the salesman activates the plan on the account.
 */
export const PLAN_LINK_COOKIE = "vs_plan_link";
export const PLAN_LINK_DAYS = 30;
export const SIGNUP_LINK = "signup_link";
export type SignupLink = { id: string; by: string | null; listId: string | null; at: string };

/** Never throws: the sign-up must not fail because of it. */
export async function rememberSignupLink(orgId: string) {
  try {
    const link = await getCustomerRateLink((await cookies()).get(PLAN_LINK_COOKIE)?.value);
    if (!link || link.orgId) return;
    const value: SignupLink = { id: link.id, by: link.by ?? null, listId: link.listId ?? null, at: new Date().toISOString() };
    await (await import("@/server/couriers")).saveOrgSetting(orgId, SIGNUP_LINK, value);
  } catch { /* outside a request (mobile app) */ }
}

/** The salesman whose link this account signed up from; null for the owner's own links, franchise customers and staff who left. */
export async function signupLinkSalesman(orgId: string): Promise<string | null> {
  const s = await (await import("@/server/couriers")).orgSetting<SignupLink>(orgId, SIGNUP_LINK);
  if (!s?.by) return null;
  const db = await getDb();
  const [o] = await db.select({ f: schema.orgs.franchiseId }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  if (!o || o.f) return null;
  const p = (await (await import("@/server/sales360/core")).salesPeople()).find((x) => x.id === s.by);
  return p && p.role !== "owner" ? p.id : null;
}

export async function signupLinkGiveLead(leadId: string, to: string) {
  await (await import("@/server/sales360/core")).giveUnassigned(leadId, to, "Signed up from this salesman's rate plan link");
}
