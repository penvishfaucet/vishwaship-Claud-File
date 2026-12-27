import "server-only";
import { createHash } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { can, joinRoles } from "@/server/auth/rbac";
import { OWNER_ALERT_MAX, deviceLabel, ownerAlertRings } from "@/lib/owner-alert";
import { type PushMessage, sendWebPush } from "@/server/push/web-push";

/**
 * Ringing alert on the owner's own phones. The phones are kept here and not in web_push_subscriptions, because those
 * stop with the sign-in (staff: 12 hours) and move to a customer login used on the same phone. A phone stays connected
 * until it is removed on Admin → App Notifications, the person loses the owner / admin right, or the app is uninstalled.
 */
const KEY = "owner_alert_devices";
const P = schema.pricingSettings;
type Device = { endpoint: string; p256dh: string; auth: string; userId: string; label: string; at: string };
export const deviceId = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex").slice(0, 16);

async function devices(): Promise<Device[]> {
  const [r] = await (await getDb()).select().from(P).where(eq(P.key, KEY));
  return (r?.value as { devices?: Device[] } | undefined)?.devices ?? [];
}
/** One change at a time: two phones connected at once must not overwrite each other. */
async function change(fn: (list: Device[]) => Device[]) {
  const db = await getDb();
  await db.insert(P).values({ key: KEY, value: { devices: [] } }).onConflictDoNothing();
  await db.transaction(async (tx) => {
    const [r] = await tx.select().from(P).where(eq(P.key, KEY)).for("update");
    await tx.update(P).set({ value: { devices: fn((r.value as { devices?: Device[] }).devices ?? []) }, updatedAt: new Date() }).where(eq(P.key, KEY));
  });
}

export async function listDevices() {
  return (await devices()).map((d) => ({ id: deviceId(d.endpoint), label: d.label, at: d.at }));
}
export async function addDevice(d: { endpoint: string; p256dh: string; auth: string; userId: string; userAgent: string | null }, now = new Date()) {
  const one: Device = { endpoint: d.endpoint, p256dh: d.p256dh, auth: d.auth, userId: d.userId, label: deviceLabel(d.userAgent), at: now.toISOString() };
  await change((l) => [...l.filter((x) => x.endpoint !== d.endpoint), one].slice(-OWNER_ALERT_MAX));
}
export const removeDevice = (id: string) => change((l) => l.filter((x) => deviceId(x.endpoint) !== id));

export type OwnerAlert = { title: string; body: string; url: string; id: string };

/** Sends to every connected phone (or one, for the test). Throws only when phones are connected and none was reached. */
export async function sendOwnerAlert(a: OwnerAlert, opts: { only?: string; ring?: boolean; now?: Date } = {}): Promise<number> {
  const U = schema.users;
  let list = await devices();
  if (opts.only) list = list.filter((d) => deviceId(d.endpoint) === opts.only);
  if (!list.length) return 0;
  const people = await (await getDb()).select({ id: U.id, role: U.staffRole, extra: U.extraRoles }).from(U).where(and(inArray(U.id, [...new Set(list.map((d) => d.userId))]), eq(U.kind, "staff"), eq(U.active, true)));
  const allowed = new Set(people.filter((p) => can(joinRoles(p.role, p.extra), "integrations.write")).map((p) => p.id));
  list = list.filter((d) => allowed.has(d.userId));
  const ring = opts.ring ?? ownerAlertRings(opts.now ?? new Date());
  const msg: PushMessage = { title: a.title.slice(0, 120), body: a.body.slice(0, 300), url: a.url, tag: `owner:${ring ? "alert" : "quiet"}:${a.id}` };
  const results = await Promise.all(list.map(async (d) => {
    try { return { d, r: await sendWebPush({ id: "", ...d }, msg, 6 * 3600) }; }
    catch (e) { console.error("[owner alert]", (e as Error).message); return { d, r: "failed" as const }; }
  }));
  const gone = results.filter((x) => x.r === "gone").map((x) => x.d.endpoint);
  if (gone.length) await change((l) => l.filter((x) => !gone.includes(x.endpoint)));
  const sent = results.filter((x) => x.r === "sent").length;
  if (!sent && results.some((x) => x.r === "failed")) throw new Error("phone alert not delivered");
  return sent;
}
