import "server-only";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { CRM2_KEY, type Crm2Settings, MESSAGE_KINDS, MESSAGE_VARS, cleanCrm2 } from "@/lib/crm2";
import type { Actor } from "@/server/sales360/core";

/** Rules of the guided work (Sales360 → Work rules). Stored as one JSON setting; missing keys use the defaults. */
export async function crm2Settings(): Promise<Crm2Settings> {
  const { getSetting } = await import("@/server/quotes/service");
  return cleanCrm2((await getSetting<unknown>(CRM2_KEY, null)).value);
}

export async function saveCrm2Settings(a: Actor, v: unknown) {
  const { S360Error, isMgr } = await import("@/server/sales360/core");
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can change the work rules", "forbidden");
  const c = cleanCrm2(v);
  if (!(c.morning < c.afternoon && c.afternoon < c.evening)) throw new S360Error("Morning, afternoon and evening times must be in that order");
  for (const { key, label } of MESSAGE_KINDS) {
    const bad = [...c.messages[key].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).find((k) => !(MESSAGE_VARS as readonly string[]).includes(k));
    if (bad) throw new S360Error(`${label}: {${bad}} is not a known field. Use: ${MESSAGE_VARS.map((x) => `{${x}}`).join(", ")}`);
  }
  if (!c.messages.signup.includes("{registration_link}")) throw new S360Error("The registration message must contain {registration_link}");
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: CRM2_KEY, value: c }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: c, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.flow_settings", targetType: "setting", targetId: CRM2_KEY, details: c });
  return c;
}
