import "server-only";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { orgSetting } from "@/server/couriers";
import { newId, randomToken } from "@/server/util/ids";
import { CheckoutInput, liveStore, quoteCart } from "./checkout";

/**
 * Abandoned cart recovery (owner 2026-11-29). A buyer who ticks "WhatsApp updates & offers" at checkout has their cart
 * kept here (one row per store + mobile). If they leave without ordering, the client's WhatsApp reminders go out —
 * the first after an hour, an optional second a day later — with a link that puts the cart back, and the client's
 * coupon when set. Marketing messages: only to buyers who said yes, never after STOP, never after they ordered.
 */
export interface CartRecoverySettings { coupon?: string; offerText?: string; firstAfterMinutes?: number; secondReminder?: boolean }
export const CART_RECOVERY_DEFAULTS = { coupon: "", offerText: "", firstAfterMinutes: 60, secondReminder: true };
export const cartRecoverySettings = async (orgId: string) => ({ ...CART_RECOVERY_DEFAULTS, ...((await orgSetting<CartRecoverySettings>(orgId, "cart_recovery")) ?? {}) });

const mobile = z.string().transform((s) => s.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, "")).pipe(z.string().regex(/^[6-9]\d{9}$/, "Enter a valid 10-digit mobile number"));
export const CartSaveInput = z.object({
  mobile,
  name: z.string().trim().max(80).default(""),
  lines: z.array(CheckoutInput.shape.lines.element).max(30),
  /** true = WhatsApp updates & offers ticked; false = unticked (consent withdrawn) */
  optIn: z.boolean(),
});

/** Save (or clear) the buyer's cart and their WhatsApp consent. Nothing is kept for a buyer who has not said yes. */
export async function saveCart(slug: string, input: z.infer<typeof CartSaveInput>) {
  const store = await liveStore(slug);
  const db = await getDb();
  const [row] = await db.select().from(schema.storeCarts).where(and(eq(schema.storeCarts.storeId, store.id), eq(schema.storeCarts.mobile, input.mobile)));
  if (!input.optIn) {
    if (row) await db.update(schema.storeCarts).set({ waOptIn: false, lines: [], valuePaise: 0, status: "empty", updatedAt: new Date() }).where(eq(schema.storeCarts.id, row.id));
    return { saved: false };
  }
  const lines = input.lines.map((l) => ({ productId: l.productId, variantId: l.variantId ?? null, qty: l.qty }));
  let value = 0;
  if (lines.length) { try { value = (await quoteCart(store, lines, "")).subtotalPaise; } catch { value = 0; } }
  const same = row && JSON.stringify(row.lines) === JSON.stringify(lines);
  const patch = {
    name: input.name || row?.name || "", lines, valuePaise: value, waOptIn: true, ...(row?.waOptIn ? {} : { optInAt: new Date() }),
    status: lines.length && value > 0 ? "open" : "empty", updatedAt: new Date(), lastSeenAt: new Date(), waOptOutAt: null,
    // a changed cart gets a fresh set of reminders; the same cart saved again keeps its count
    ...(same ? {} : { remindersSent: 0, lastReminderAt: null }),
  };
  if (row) await db.update(schema.storeCarts).set(patch).where(eq(schema.storeCarts.id, row.id));
  else await db.insert(schema.storeCarts).values({ id: newId("cart"), storeId: store.id, orgId: store.orgId, mobile: input.mobile, token: randomToken(16), ...patch })
    .onConflictDoUpdate({ target: [schema.storeCarts.storeId, schema.storeCarts.mobile], set: patch });
  return { saved: true };
}

/** The buyer ordered: no more reminders for this cart. */
export async function markCartOrdered(storeId: string, buyerMobile: string) {
  const m = String(buyerMobile ?? "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(m)) return;
  const db = await getDb();
  await db.update(schema.storeCarts).set({ status: "ordered", orderedAt: new Date(), lines: [], valuePaise: 0 })
    .where(and(eq(schema.storeCarts.storeId, storeId), eq(schema.storeCarts.mobile, m)));
}

/** The buyer replied STOP: no marketing WhatsApp from any store to this number. Returns how many stores it covered. */
export async function optOutMobile(buyerMobile: string) {
  const m = String(buyerMobile ?? "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(m)) return 0;
  const db = await getDb();
  const r = await db.update(schema.storeCarts).set({ waOptIn: false, waOptOutAt: new Date() }).where(eq(schema.storeCarts.mobile, m)).returning({ id: schema.storeCarts.id });
  return r.length;
}

/** Recovery link → the cart lines with today's titles, prices and images (so the browser cart can be rebuilt). */
export async function cartByToken(slug: string, token: string) {
  if (!/^[A-Za-z0-9_-]{10,64}$/.test(token)) return null;
  const store = await liveStore(slug);
  const db = await getDb();
  const [row] = await db.select().from(schema.storeCarts).where(and(eq(schema.storeCarts.storeId, store.id), eq(schema.storeCarts.token, token)));
  const lines = (row?.lines ?? []) as Array<{ productId: string; variantId: string | null; qty: number }>;
  if (!row || !lines.length) return { lines: [] };
  const q = await quoteCart(store, lines, "").catch(() => null);
  if (!q) return { lines: [] };
  const prods = await db.select({ id: schema.storeProducts.id, slug: schema.storeProducts.slug }).from(schema.storeProducts).where(inArray(schema.storeProducts.id, [...new Set(q.lines.map((l) => l.productId))]));
  return {
    lines: q.lines.map((l) => ({
      id: l.variantId ? `${l.productId}:${l.variantId}` : l.productId, productId: l.productId, variantId: l.variantId, slug: prods.find((p) => p.id === l.productId)?.slug ?? "",
      title: l.title, variantTitle: l.variantTitle, image: l.image, pricePaise: l.unitPaise, qty: l.qty,
    })),
  };
}

/**
 * Every few minutes: carts left for longer than the client's wait (1 h by default) get the first reminder; a day later,
 * when the client wants it, a second one. Only carts saved in the last 7 days, with consent, not ordered, not opted out,
 * and only for clients who switched "Abandoned cart recovery" on. Each reminder is claimed once (no double sends).
 */
export async function sweepAbandonedCarts(now = new Date()) {
  const db = await getDb();
  const week = new Date(now.getTime() - 7 * 86400_000);
  const due = await db.select({ c: schema.storeCarts, enabled: schema.notificationSettings.enabled }).from(schema.storeCarts)
    .innerJoin(schema.notificationSettings, and(eq(schema.notificationSettings.orgId, schema.storeCarts.orgId), eq(schema.notificationSettings.channel, "whatsapp"), eq(schema.notificationSettings.event, "cart_recovery")))
    .where(and(eq(schema.storeCarts.status, "open"), eq(schema.storeCarts.waOptIn, true), isNull(schema.storeCarts.waOptOutAt), gte(schema.storeCarts.updatedAt, week),
      sql`${schema.storeCarts.valuePaise} > 0`, sql`${schema.storeCarts.remindersSent} < 2`, lte(schema.storeCarts.updatedAt, new Date(now.getTime() - 15 * 60_000))))
    .limit(500);
  let queued = 0;
  for (const { c, enabled } of due) {
    if (!enabled) continue;
    const cfg = await cartRecoverySettings(c.orgId);
    const firstDue = c.remindersSent === 0 && c.updatedAt.getTime() <= now.getTime() - Math.max(15, cfg.firstAfterMinutes) * 60_000;
    const secondDue = c.remindersSent === 1 && cfg.secondReminder && !!c.lastReminderAt && c.lastReminderAt.getTime() <= now.getTime() - 24 * 3600_000;
    if (!firstDue && !secondDue) continue;
    const n = c.remindersSent + 1;
    const claimed = await db.update(schema.storeCarts).set({ remindersSent: n, lastReminderAt: now })
      .where(and(eq(schema.storeCarts.id, c.id), eq(schema.storeCarts.remindersSent, c.remindersSent), eq(schema.storeCarts.status, "open"))).returning({ id: schema.storeCarts.id });
    if (!claimed.length) continue;
    await enqueue("cart.recover", { cartId: c.id, n }, { dedupeKey: `cart.recover:${c.id}:${n}:${c.updatedAt.getTime()}` });
    queued++;
  }
  return queued;
}

/** Short cart summary for the message: "Cotton Kurta" / "Cotton Kurta + 2 more items". */
export const itemSummary = (titles: string[]) => (titles.length <= 1 ? (titles[0] ?? "your items") : `${titles[0]} + ${titles.length - 1} more item${titles.length > 2 ? "s" : ""}`).slice(0, 80);
