import "server-only";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { type Actor, S360Error, isMgr } from "@/server/sales360/core";
import { CRM_APP_KEY, type CrmAppSettings, cleanCrmApp } from "@/lib/crm-app";

/**
 * Vishwaship CRM app — shared server pieces. The app is a client of the same database and the same Sales360 rules:
 * every lead action goes through src/server/sales360/core.ts (permissions are enforced there and here, never only in
 * the screens). Roles: owner = Super Admin, manager = Sales Manager (crm.manage or sales_reps.is_manager),
 * executive = Sales Executive (own leads only), finance = reports only.
 */
export type AppActor = Actor & { name: string };
export const ROLE_TITLE: Record<string, string> = { owner: "Super Admin", manager: "Sales Manager", executive: "Sales Executive", finance: "Finance (view only)" };

export function needAdmin(a: Actor) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can open this", "forbidden");
}

export async function crmAppSettings(): Promise<CrmAppSettings> {
  const { getSetting } = await import("@/server/quotes/service");
  return cleanCrmApp((await getSetting<unknown>(CRM_APP_KEY, null)).value);
}
export async function saveCrmAppSettings(a: Actor, v: unknown) {
  if (a.s360 !== "owner" && a.s360 !== "manager") throw new S360Error("Only the owner or a sales manager can change CRM settings", "forbidden");
  const c = cleanCrmApp(v);
  const sum = Object.values(c.weights).reduce((x, y) => x + y, 0);
  if (sum !== 100) throw new S360Error(`Scorecard weights must add up to 100 (now ${sum})`);
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: CRM_APP_KEY, value: c }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: c, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "crm_app.settings", targetType: "setting", targetId: CRM_APP_KEY, details: c });
  return c;
}

export const rupees = (paise: number) => `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
export const IST = 5.5 * 3600_000;
export const startOfIstDay = (now = new Date()) => new Date(Math.floor((now.getTime() + IST) / 86400_000) * 86400_000 - IST);
export const startOfIstMonth = (now = new Date()) => new Date(`${new Date(now.getTime() + IST).toISOString().slice(0, 7)}-01T00:00:00+05:30`);
