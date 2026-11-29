import "server-only";
import { redirect } from "next/navigation";
import { readSession } from "@/server/auth/session";
import type { FrPerm } from "@/lib/franchise-perms";
import { franchiseContext } from "./team";

/**
 * Pages and actions in the franchise dashboard: a signed-in owner or active staff member of a franchise that is not
 * terminated. With `need`, also that permission ("owner" = the owner only); without it they go back to the dashboard.
 */
export async function requireFranchise(need?: FrPerm | "owner") {
  const s = await readSession("franchise");
  if (!s) redirect("/franchise/login/");
  const ctx = await franchiseContext(s.userId);
  if (!ctx) redirect("/franchise/login/?err=closed");
  if (need && (need === "owner" ? !ctx.owner : !ctx.perms.has(need))) redirect("/franchise/?err=access");
  return { session: s, ...ctx };
}
