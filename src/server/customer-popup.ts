import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

/**
 * Owner 2026-12-26: a personal message to ONE customer account, shown as a popup in its portal until it is closed there.
 * Written by staff on Admin → Customers → the customer. One message at a time: a new one takes the place of the old one.
 */
export const POPUP_KEY = "customerPopup";
export const POPUP_MAX = { title: 80, body: 900 };
export type CustomerPopup = { id: string; title: string; body: string; sentAt: string; sentBy: string; seenAt?: string };

const O = schema.orgSettings;
const at = (orgId: string) => and(eq(O.orgId, orgId), eq(O.key, POPUP_KEY));

export async function customerPopup(orgId: string): Promise<CustomerPopup | null> {
  const [r] = await (await getDb()).select({ v: O.value }).from(O).where(at(orgId));
  return (r?.v as CustomerPopup | undefined) ?? null;
}

/** The message still to be shown in the portal; never in the staff "Login as customer" view. */
export async function popupToShow(orgId: string, staffView: boolean): Promise<{ id: string; title: string; body: string } | null> {
  if (staffView) return null;
  const p = await customerPopup(orgId);
  return p && !p.seenAt ? { id: p.id, title: p.title, body: p.body } : null;
}

export async function sendCustomerPopup(orgId: string, staffId: string, title: string, body: string): Promise<{ ok: boolean; message: string }> {
  const t = title.trim(), b = body.trim().replace(/\r\n/g, "\n");
  if (t.length < 3 || t.length > POPUP_MAX.title) return { ok: false, message: `The heading must have 3 to ${POPUP_MAX.title} letters.` };
  if (b.length < 5 || b.length > POPUP_MAX.body) return { ok: false, message: `The message must have 5 to ${POPUP_MAX.body} letters.` };
  const value: CustomerPopup = { id: newId("pop"), title: t, body: b, sentAt: new Date().toISOString(), sentBy: staffId };
  await (await getDb()).insert(O).values({ orgId, key: POPUP_KEY, value, updatedBy: staffId })
    .onConflictDoUpdate({ target: [O.orgId, O.key], set: { value, updatedBy: staffId, updatedAt: new Date() } });
  return { ok: true, message: "Popup sent. The customer sees it on the next page they open." };
}

export async function removeCustomerPopup(orgId: string) {
  await (await getDb()).delete(O).where(at(orgId));
}

/** Closed by the customer. Only the message that was on the screen: a newer one still shows. */
export async function popupSeen(orgId: string, id: string) {
  await (await getDb()).update(O).set({ value: sql`${O.value} || ${JSON.stringify({ seenAt: new Date().toISOString() })}::jsonb`, updatedAt: new Date() })
    .where(and(at(orgId), sql`${O.value}->>'id' = ${id}`, sql`${O.value}->>'seenAt' is null`));
}
