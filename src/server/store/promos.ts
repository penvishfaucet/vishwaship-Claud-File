import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { orgSetting } from "@/server/couriers";
import { newId, randomToken } from "@/server/util/ids";
import { promoHourOk } from "@/lib/promo-template";

/**
 * WhatsApp offers for Online Store buyers (owner 2026-11-29, Phase 3). A buyer who said yes — the box at checkout, the
 * box at mobile login, or My Account — and came back (logged in, or saved a cart) without ordering gets one offer:
 * their own cart's products, else the store's best sellers, plus the client's coupon / offer line.
 * Rules: at most one offer a week per store and number; only 10:00–20:00 IST; never after STOP; not while an
 * abandoned-cart reminder is due or was just sent; not within 3 days of an order; client switches "Weekly offers" on.
 * Consent lives in store_carts (one row per store + mobile), so the existing STOP opt-out covers offers too.
 */
export interface PromoSettings { coupon?: string; offerText?: string }
export const promoSettings = async (orgId: string) => ({ coupon: "", offerText: "", ...((await orgSetting<PromoSettings>(orgId, "store_promo")) ?? {}) });

const WEEK = 7 * 86400_000;
const tenDigits = (m: string | null | undefined) => { const d = String(m ?? "").replace(/\D/g, "").slice(-10); return /^[6-9]\d{9}$/.test(d) ? d : null; };

/** The mobile that offers go to for a logged-in buyer: their login number, else their default address number. */
export function promoMobile(buyer: { mobile: string | null; addresses: Array<{ mobile: string; isDefault: boolean }> }) {
  return tenDigits(buyer.mobile) ?? tenDigits((buyer.addresses.find((a) => a.isDefault) ?? buyer.addresses[0])?.mobile);
}

/** Is this number subscribed to the store's WhatsApp updates & offers? */
export async function promoOptedIn(storeId: string, mobile: string | null) {
  if (!mobile) return false;
  const db = await getDb();
  const [r] = await db.select({ waOptIn: schema.storeCarts.waOptIn, out: schema.storeCarts.waOptOutAt }).from(schema.storeCarts)
    .where(and(eq(schema.storeCarts.storeId, storeId), eq(schema.storeCarts.mobile, mobile)));
  return !!r?.waOptIn && !r.out;
}

/** The buyer ticked / unticked "WhatsApp offers" (login box or My Account). Yes again after a STOP counts as a new yes. */
export async function setPromoOptIn(store: { id: string; orgId: string }, mobileRaw: string, optIn: boolean, name = "") {
  const mobile = tenDigits(mobileRaw);
  if (!mobile) return false;
  const db = await getDb();
  const [row] = await db.select().from(schema.storeCarts).where(and(eq(schema.storeCarts.storeId, store.id), eq(schema.storeCarts.mobile, mobile)));
  const now = new Date();
  if (!optIn) {
    if (row) await db.update(schema.storeCarts).set({ waOptIn: false }).where(eq(schema.storeCarts.id, row.id));
    return false;
  }
  if (row) {
    await db.update(schema.storeCarts).set({ waOptIn: true, waOptOutAt: null, lastSeenAt: now, ...(row.waOptIn && !row.waOptOutAt ? {} : { optInAt: now }), ...(name && !row.name ? { name: name.slice(0, 80) } : {}) })
      .where(eq(schema.storeCarts.id, row.id));
  } else {
    await db.insert(schema.storeCarts).values({ id: newId("cart"), storeId: store.id, orgId: store.orgId, mobile, name: name.slice(0, 80), token: randomToken(16), lines: [], valuePaise: 0, status: "empty", waOptIn: true, optInAt: now, lastSeenAt: now })
      .onConflictDoUpdate({ target: [schema.storeCarts.storeId, schema.storeCarts.mobile], set: { waOptIn: true, waOptOutAt: null, optInAt: now, lastSeenAt: now } });
  }
  return true;
}

/** A logged-in buyer visited the store (at most one write per 10 minutes). */
export async function touchSeen(storeId: string, mobile: string | null, now = new Date()) {
  if (!mobile) return;
  const db = await getDb();
  await db.update(schema.storeCarts).set({ lastSeenAt: now })
    .where(and(eq(schema.storeCarts.storeId, storeId), eq(schema.storeCarts.mobile, mobile), eq(schema.storeCarts.waOptIn, true),
      or(isNull(schema.storeCarts.lastSeenAt), lte(schema.storeCarts.lastSeenAt, new Date(now.getTime() - 10 * 60_000)))));
}

/**
 * Every 30 minutes in the daytime: buyers who came back 3 hours to 7 days ago without ordering and had no offer this
 * week get one (job store.promo). Each offer is claimed once (no double sends).
 */
export async function sweepStorePromos(now = new Date()) {
  if (!promoHourOk(now)) return 0;
  const db = await getDb();
  const t = now.getTime();
  const due = await db.select({ c: schema.storeCarts, enabled: schema.notificationSettings.enabled }).from(schema.storeCarts)
    .innerJoin(schema.notificationSettings, and(eq(schema.notificationSettings.orgId, schema.storeCarts.orgId), eq(schema.notificationSettings.channel, "whatsapp"), eq(schema.notificationSettings.event, "store_promo")))
    .where(and(eq(schema.storeCarts.waOptIn, true), isNull(schema.storeCarts.waOptOutAt), isNotNull(schema.storeCarts.lastSeenAt),
      gte(schema.storeCarts.lastSeenAt, new Date(t - WEEK)), lte(schema.storeCarts.lastSeenAt, new Date(t - 3 * 3600_000)),
      or(isNull(schema.storeCarts.lastPromoAt), lte(schema.storeCarts.lastPromoAt, new Date(t - WEEK)))))
    .limit(500);
  let queued = 0;
  for (const { c, enabled } of due) {
    if (!enabled) continue;
    if (c.orderedAt && (c.orderedAt.getTime() >= t - 3 * 86400_000 || c.orderedAt.getTime() >= c.lastSeenAt!.getTime())) continue; // ordered: nothing to win back
    if (c.lastReminderAt && c.lastReminderAt.getTime() >= t - 3 * 86400_000) continue; // a cart reminder went recently
    if (c.status === "open" && c.remindersSent < 2 && c.updatedAt.getTime() >= t - 26 * 3600_000) continue; // cart recovery may still send
    const claimed = await db.update(schema.storeCarts).set({ lastPromoAt: now, promosSent: sql`${schema.storeCarts.promosSent} + 1` })
      .where(and(eq(schema.storeCarts.id, c.id), c.lastPromoAt ? eq(schema.storeCarts.lastPromoAt, c.lastPromoAt) : isNull(schema.storeCarts.lastPromoAt)))
      .returning({ id: schema.storeCarts.id });
    if (!claimed.length) continue;
    await enqueue("store.promo", { cartId: c.id, at: t }, { dedupeKey: `store.promo:${c.id}:${t}` });
    queued++;
  }
  return queued;
}

/**
 * The products in an offer: the buyer's own open cart when it has items (link puts the cart back), else the store's
 * three best sellers of the last 30 days, else its newest products. Only active products.
 */
export async function promoProducts(storeId: string, cart: { status: string; lines: unknown }) {
  const db = await getDb();
  const active = (ids: string[]) => ids.length
    ? db.select({ id: schema.storeProducts.id, title: schema.storeProducts.title }).from(schema.storeProducts).where(and(inArray(schema.storeProducts.id, ids), eq(schema.storeProducts.storeId, storeId), eq(schema.storeProducts.status, "active")))
    : Promise.resolve([] as Array<{ id: string; title: string }>);
  const cartIds = cart.status === "open" ? ((cart.lines ?? []) as Array<{ productId: string }>).map((l) => l.productId) : [];
  if (cartIds.length) {
    const p = await active([...new Set(cartIds)]);
    const titles = cartIds.map((id) => p.find((x) => x.id === id)?.title).filter((x): x is string => !!x);
    if (titles.length) return { titles, fromCart: true };
  }
  const orders = await db.select({ lines: schema.storeOrders.lines }).from(schema.storeOrders)
    .where(and(eq(schema.storeOrders.storeId, storeId), eq(schema.storeOrders.status, "placed"), gte(schema.storeOrders.createdAt, new Date(Date.now() - 30 * 86400_000))))
    .orderBy(desc(schema.storeOrders.createdAt)).limit(300);
  const qty = new Map<string, number>();
  for (const o of orders) for (const l of (o.lines ?? []) as Array<{ productId: string; qty: number }>) qty.set(l.productId, (qty.get(l.productId) ?? 0) + (Number(l.qty) || 1));
  const ranked = [...qty.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).slice(0, 10);
  const best = await active(ranked);
  let titles = ranked.map((id) => best.find((x) => x.id === id)?.title).filter((x): x is string => !!x).slice(0, 3);
  if (!titles.length) {
    titles = (await db.select({ title: schema.storeProducts.title }).from(schema.storeProducts)
      .where(and(eq(schema.storeProducts.storeId, storeId), eq(schema.storeProducts.status, "active"))).orderBy(desc(schema.storeProducts.createdAt)).limit(3)).map((x) => x.title);
  }
  return { titles, fromCart: false };
}
