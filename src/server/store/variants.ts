import "server-only";
import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { toCsv } from "@/lib/csv";
import { autoSku } from "@/lib/store-variants";
import { getDb, schema } from "@/server/db/client";
import { parseCsv } from "@/server/orders/bulk";
import { StoreError } from "./catalog";
import { storeForOrg } from "./service";
import { move } from "./stock";
import { catalogChanged } from "./meta-catalog";

/**
 * Store-wide variant editor (Store Products → Variants): every variant of every product in one table, with bulk changes
 * and a variant CSV. Every change is checked first (preview), then applied in one transaction. Stock changes go through
 * the stock history like any other edit. All reads and writes are scoped to the merchant's own store.
 */

const V = schema.storeProductVariants, P = schema.storeProducts;
const toPaise = (r: number) => Math.round(r * 100);

async function requireStore(orgId: string) {
  const s = await storeForOrg(orgId);
  if (!s) throw new StoreError("Create your store first");
  return s;
}

export type VariantListRow = {
  id: string; productId: string; productTitle: string; productStatus: string; title: string; values: string[]; options: string[];
  sku: string | null; barcode: string | null; pricePaise: number; comparePaise: number | null; unitCostPaise: number | null; stock: number; reserved: number;
  weightGrams: number | null; productWeight: number; lengthMm: number | null; breadthMm: number | null; heightMm: number | null; active: boolean; low: boolean; image: string | null;
};

export async function listVariants(orgId: string, f: { q?: string; status?: "active" | "inactive" | "low" | "out" | ""; page?: number; size?: number; sort?: string; productId?: string } = {}) {
  const s = await requireStore(orgId);
  const db = await getDb();
  const size = Math.min(Math.max(f.size ?? 50, 10), 200), page = Math.max(f.page ?? 1, 1);
  // sort -1 = removed in the product editor (kept for past orders only)
  const conds = [eq(V.storeId, s.id), sql`${V.sort} >= 0`, sql`${P.status} <> 'archived'`, sql`jsonb_array_length(${P.options}) > 0`];
  const q = (f.q ?? "").trim().replace(/[%_]/g, "").slice(0, 60);
  if (f.productId && /^[A-Za-z0-9_-]{4,64}$/.test(f.productId)) conds.push(eq(V.productId, f.productId));
  if (q) conds.push(or(ilike(P.title, `%${q}%`), ilike(V.title, `%${q}%`), ilike(V.sku, `%${q}%`), ilike(V.barcode, `%${q}%`))!);
  if (f.status === "active") conds.push(eq(V.archived, false));
  else if (f.status === "inactive") conds.push(eq(V.archived, true));
  else if (f.status === "low") conds.push(eq(V.archived, false), sql`${V.stock} > 0`, sql`${V.stock} <= coalesce(${V.lowStockAt}, ${P.lowStockAt})`);
  else if (f.status === "out") conds.push(eq(V.archived, false), sql`${V.stock} <= 0`);
  else conds.push(eq(V.archived, false));
  const order = f.sort === "price" ? [asc(V.pricePaise)] : f.sort === "stock" ? [asc(V.stock)] : f.sort === "sku" ? [asc(V.sku)] : [asc(P.title), asc(V.sort)];
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(V).innerJoin(P, eq(P.id, V.productId)).where(and(...conds));
  const rows = await db.select({ v: V, p: { id: P.id, title: P.title, status: P.status, options: P.options, weightGrams: P.weightGrams, lowStockAt: P.lowStockAt, images: P.images } })
    .from(V).innerJoin(P, eq(P.id, V.productId)).where(and(...conds)).orderBy(...order).limit(size).offset((page - 1) * size);
  const list: VariantListRow[] = rows.map(({ v, p }) => ({
    id: v.id, productId: p.id, productTitle: p.title, productStatus: p.status, title: v.title, values: v.optionValues as string[], options: p.options as string[],
    sku: v.sku, barcode: v.barcode, pricePaise: v.pricePaise, comparePaise: v.comparePaise, unitCostPaise: v.unitCostPaise, stock: v.stock, reserved: v.reserved,
    weightGrams: v.weightGrams, productWeight: p.weightGrams, lengthMm: v.lengthMm, breadthMm: v.breadthMm, heightMm: v.heightMm, active: !v.archived,
    low: v.stock <= (v.lowStockAt ?? p.lowStockAt), image: (v.images as string[])[0] ?? v.image ?? (p.images as string[])[0] ?? null,
  }));
  return { rows: list, total: n, page, size };
}

// ---------- bulk changes ----------
export const BulkInput = z.object({
  ids: z.array(z.string().regex(/^[A-Za-z0-9_-]{4,64}$/)).min(1, "Select at least one variant").max(1000),
  /** What to change. Empty / undefined fields are left as they are. */
  set: z.object({
    priceRupees: z.number().positive().max(10_00_000).optional(),
    /** Price change in percent (+10 = 10% dearer, -15 = 15% cheaper). */
    pricePercent: z.number().min(-90).max(500).optional(),
    compareRupees: z.number().min(0).max(10_00_000).nullable().optional(),
    /** Discount: price = MRP minus this percent (MRP = current price when no MRP is set). */
    discountPercent: z.number().min(1).max(90).optional(),
    costRupees: z.number().min(0).max(10_00_000).nullable().optional(),
    stock: z.number().int().min(0).max(1_000_000).optional(),
    stockAdd: z.number().int().min(-1_000_000).max(1_000_000).optional(),
    weightGrams: z.number().int().min(1).max(100_000).nullable().optional(),
    lengthCm: z.number().min(0).max(500).nullable().optional(),
    breadthCm: z.number().min(0).max(500).nullable().optional(),
    heightCm: z.number().min(0).max(500).nullable().optional(),
    active: z.boolean().optional(),
    autoSku: z.boolean().optional(),
  }),
  apply: z.boolean().default(false),
});
export type BulkChange = { id: string; label: string; changes: string[]; error?: string };

/** Preview (apply=false) or apply one bulk change. Returns one line per variant with what changes. */
export async function bulkVariants(orgId: string, userId: string, input: z.infer<typeof BulkInput>) {
  const s = await requireStore(orgId);
  const db = await getDb();
  const rows = await db.select({ v: V, p: { id: P.id, title: P.title, sku: P.sku } }).from(V).innerJoin(P, eq(P.id, V.productId))
    .where(and(eq(V.storeId, s.id), inArray(V.id, input.ids)));
  if (rows.length !== new Set(input.ids).size) throw new StoreError("Some variants were not found in your store. Reload the page.");
  const x = input.set;
  const plan = rows.map(({ v, p }) => {
    const patch: Record<string, unknown> = {};
    const changes: string[] = [];
    let error: string | undefined;
    let price = v.pricePaise, compare = v.comparePaise;
    if (x.priceRupees !== undefined) price = toPaise(x.priceRupees);
    if (x.pricePercent !== undefined) price = Math.round(price * (1 + x.pricePercent / 100));
    if (x.compareRupees !== undefined) compare = x.compareRupees ? toPaise(x.compareRupees) : null;
    if (x.discountPercent !== undefined) { const mrp = compare ?? v.pricePaise; compare = mrp; price = Math.round(mrp * (1 - x.discountPercent / 100)); }
    if (price !== v.pricePaise) { patch.pricePaise = price; changes.push(`price ₹${v.pricePaise / 100} → ₹${price / 100}`); }
    if (compare !== v.comparePaise) { patch.comparePaise = compare; changes.push(`MRP ${v.comparePaise ? `₹${v.comparePaise / 100}` : "—"} → ${compare ? `₹${compare / 100}` : "—"}`); }
    if (price <= 0) error = "Price must be more than 0";
    else if (compare !== null && compare <= price) { if (x.compareRupees !== undefined || x.discountPercent !== undefined) error = "MRP must be more than the price"; else { patch.comparePaise = null; changes.push("MRP removed (not above the new price)"); } }
    if (x.costRupees !== undefined) { const c = x.costRupees === null ? null : toPaise(x.costRupees); if (c !== v.unitCostPaise) { patch.unitCostPaise = c; changes.push(`cost → ${c === null ? "product's" : `₹${c / 100}`}`); } }
    let stock = v.stock;
    if (x.stock !== undefined) stock = x.stock;
    if (x.stockAdd !== undefined) stock = stock + x.stockAdd;
    if (stock < 0) error = `Stock cannot go below 0 (now ${v.stock})`;
    else if (stock !== v.stock) { patch.stock = stock; changes.push(`stock ${v.stock} → ${stock}`); }
    if (x.weightGrams !== undefined && x.weightGrams !== v.weightGrams) { patch.weightGrams = x.weightGrams; changes.push(`weight → ${x.weightGrams ?? "product's"} g`); }
    const mm = (cm: number | null) => (cm && cm > 0 ? Math.round(cm * 10) : null);
    if (x.lengthCm !== undefined) { patch.lengthMm = mm(x.lengthCm); changes.push(`length → ${x.lengthCm || "product's"}`); }
    if (x.breadthCm !== undefined) { patch.breadthMm = mm(x.breadthCm); changes.push(`breadth → ${x.breadthCm || "product's"}`); }
    if (x.heightCm !== undefined) { patch.heightMm = mm(x.heightCm); changes.push(`height → ${x.heightCm || "product's"}`); }
    if (x.active !== undefined && x.active === v.archived) { patch.archived = !x.active; changes.push(x.active ? "switched on" : "switched off"); }
    if (x.autoSku) { const sku = autoSku(p.sku || p.title, v.optionValues as string[]); if (sku !== v.sku) { patch.sku = sku; changes.push(`SKU → ${sku}`); } }
    return { v, p, patch, change: { id: v.id, label: `${p.title} · ${v.title}`, changes, error } as BulkChange };
  });
  const errors = plan.filter((r) => r.change.error).length;
  if (!input.apply || errors) return { ok: !errors, applied: false, changes: plan.map((r) => r.change), errors };
  const touched = new Set<string>();
  await db.transaction(async (tx) => {
    for (const r of plan) {
      if (!Object.keys(r.patch).length) continue;
      touched.add(r.p.id);
      const { stock, ...rest } = r.patch as { stock?: number };
      if (Object.keys(rest).length) await tx.update(V).set({ ...rest, updatedAt: new Date() }).where(and(eq(V.id, r.v.id), eq(V.storeId, s.id)));
      if (stock !== undefined) {
        // relative update, so a sale that happened since the preview is never overwritten
        const d = stock - r.v.stock;
        const res = await tx.update(V).set({ stock: sql`${V.stock} + ${d}`, updatedAt: new Date() }).where(and(eq(V.id, r.v.id), eq(V.storeId, s.id), sql`${V.stock} + ${d} >= 0`)).returning({ id: V.id });
        if (!res.length) throw new StoreError(`Stock of ${r.change.label} changed while you were editing. Preview again.`);
        await move(tx, { storeId: s.id, orgId }, { productId: r.p.id, variantId: r.v.id }, "adjust", { available: d }, { reason: "Bulk variant editor", actorUserId: userId });
      }
    }
    // keep each product's list price (cheapest switched-on variant) and total stock in step
    for (const pid of touched) await syncProductTotals(tx, pid);
  });
  for (const pid of touched) await catalogChanged(s.id, pid);
  return { ok: true, applied: true, changes: plan.map((r) => r.change), errors: 0 };
}

type Q = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];
export async function syncProductTotals(tx: Q, productId: string) {
  const vs = await tx.select({ price: V.pricePaise, stock: V.stock }).from(V).where(and(eq(V.productId, productId), eq(V.archived, false)));
  if (!vs.length) return;
  await tx.update(P).set({ pricePaise: Math.min(...vs.map((v) => v.price)), stock: vs.reduce((n, v) => n + Math.max(0, v.stock), 0), updatedAt: new Date() }).where(eq(P.id, productId));
}

// ---------- variant CSV ----------
export const VARIANT_CSV_HEADERS = ["variant_id", "product", "variant", "sku", "barcode", "price", "mrp", "cost", "stock", "weight_grams", "length_cm", "breadth_cm", "height_cm", "low_stock_at", "active"] as const;

export async function exportVariantsCsv(orgId: string) {
  const s = await requireStore(orgId);
  const db = await getDb();
  const rows = await db.select({ v: V, title: P.title }).from(V).innerJoin(P, eq(P.id, V.productId))
    .where(and(eq(V.storeId, s.id), sql`${V.sort} >= 0`, sql`${P.status} <> 'archived'`, sql`jsonb_array_length(${P.options}) > 0`)).orderBy(asc(P.title), asc(V.sort)).limit(20_000);
  const cm = (mm: number | null) => (mm ? mm / 10 : "");
  return toCsv([...VARIANT_CSV_HEADERS], rows.map(({ v, title }) => [
    v.id, title, v.title, v.sku ?? "", v.barcode ?? "", v.pricePaise / 100, v.comparePaise ? v.comparePaise / 100 : "", v.unitCostPaise === null ? "" : v.unitCostPaise / 100,
    v.stock, v.weightGrams ?? "", cm(v.lengthMm), cm(v.breadthMm), cm(v.heightMm), v.lowStockAt ?? "", v.archived ? "no" : "yes",
  ]));
}

/**
 * Variant CSV import: updates existing variants matched by variant_id (new combinations are added in the product
 * editor). Blank cells keep the current value. Preview first; apply runs everything in one transaction.
 */
export async function importVariantsCsv(orgId: string, userId: string, text: string, apply: boolean) {
  const s = await requireStore(orgId);
  const parsed = parseCsv(text);
  if (!parsed.length) throw new StoreError("The file is empty");
  const [head, ...body] = parsed;
  const cols = head.map((h) => h.trim().toLowerCase());
  if (!cols.includes("variant_id")) throw new StoreError("Use the file from Export variants (it needs the variant_id column)");
  if (body.length > 5000) throw new StoreError("Up to 5,000 rows at a time");
  const at = (r: string[], k: string) => { const i = cols.indexOf(k); return i < 0 ? "" : (r[i] ?? "").trim(); };
  const db = await getDb();
  const ids = body.map((r) => at(r, "variant_id")).filter(Boolean);
  const existing = ids.length ? await db.select({ v: V, title: P.title }).from(V).innerJoin(P, eq(P.id, V.productId)).where(and(eq(V.storeId, s.id), inArray(V.id, ids))) : [];
  const byId = new Map(existing.map((e) => [e.v.id, e]));
  const out: BulkChange[] = [];
  const work: Array<{ id: string; productId: string; patch: Record<string, unknown>; stockDelta: number }> = [];
  const num = (v: string) => (v === "" ? undefined : Number(v.replace(/[₹,\s]/g, "")));
  body.forEach((r, i) => {
    const id = at(r, "variant_id");
    if (!id && r.every((c) => !c.trim())) return;
    const hit = byId.get(id);
    if (!hit) { out.push({ id: id || `row-${i + 2}`, label: `Row ${i + 2}`, changes: [], error: "variant_id not found in your store" }); return; }
    const { v } = hit;
    const patch: Record<string, unknown> = {}, changes: string[] = [];
    let error: string | undefined;
    const price = num(at(r, "price")), mrp = num(at(r, "mrp")), cost = num(at(r, "cost")), stock = num(at(r, "stock")), weight = num(at(r, "weight_grams")), low = num(at(r, "low_stock_at"));
    const bad = [price, mrp, cost, stock, weight, low].some((x) => x !== undefined && (!Number.isFinite(x) || x < 0));
    if (bad) error = "Numbers only, not below 0";
    if (price !== undefined && price <= 0) error = "Price must be more than 0";
    const newPrice = price !== undefined ? toPaise(price) : v.pricePaise;
    if (price !== undefined && newPrice !== v.pricePaise) { patch.pricePaise = newPrice; changes.push(`price → ₹${price}`); }
    if (mrp !== undefined) { const c = mrp ? toPaise(mrp) : null; if (c !== null && c <= newPrice) error = "MRP must be more than the price"; else if (c !== v.comparePaise) { patch.comparePaise = c; changes.push(`MRP → ${mrp || "—"}`); } }
    if (cost !== undefined && toPaise(cost) !== v.unitCostPaise) { patch.unitCostPaise = toPaise(cost); changes.push(`cost → ₹${cost}`); }
    if (weight !== undefined && Math.round(weight) !== v.weightGrams) { patch.weightGrams = Math.round(weight) || null; changes.push(`weight → ${weight} g`); }
    if (low !== undefined && Math.round(low) !== v.lowStockAt) { patch.lowStockAt = Math.round(low); changes.push(`low-stock alert → ${low}`); }
    for (const [k, f] of [["length_cm", "lengthMm"], ["breadth_cm", "breadthMm"], ["height_cm", "heightMm"]] as const) {
      const x = num(at(r, k)); if (x !== undefined && Math.round(x * 10) !== (v[f] ?? 0)) { patch[f] = x > 0 ? Math.round(x * 10) : null; changes.push(`${k.replace("_cm", "")} → ${x} cm`); }
    }
    const sku = at(r, "sku"); if (sku && sku !== v.sku) { if (sku.length > 60) error = "SKU is too long"; else { patch.sku = sku; changes.push(`SKU → ${sku}`); } }
    const bc = at(r, "barcode"); if (bc && bc !== v.barcode) { if (!/^[A-Za-z0-9 ._-]{1,40}$/.test(bc)) error = "Barcode: letters and numbers only"; else { patch.barcode = bc; changes.push(`barcode → ${bc}`); } }
    const act = at(r, "active").toLowerCase();
    if (act) { const on = ["yes", "y", "1", "true", "on"].includes(act); if (on === v.archived) { patch.archived = !on; changes.push(on ? "switched on" : "switched off"); } }
    let stockDelta = 0;
    if (stock !== undefined && Math.round(stock) !== v.stock) { stockDelta = Math.round(stock) - v.stock; changes.push(`stock ${v.stock} → ${Math.round(stock)}`); }
    out.push({ id, label: `${hit.title} · ${v.title}`, changes, error });
    if (!error && (changes.length)) work.push({ id, productId: v.productId, patch, stockDelta });
  });
  const errors = out.filter((o) => o.error).length;
  if (!apply || errors) return { ok: !errors, applied: false, changes: out, errors };
  const touched = new Set<string>();
  await db.transaction(async (tx) => {
    for (const w of work) {
      touched.add(w.productId);
      if (Object.keys(w.patch).length) await tx.update(V).set({ ...w.patch, updatedAt: new Date() }).where(and(eq(V.id, w.id), eq(V.storeId, s.id)));
      if (w.stockDelta) {
        const res = await tx.update(V).set({ stock: sql`${V.stock} + ${w.stockDelta}` }).where(and(eq(V.id, w.id), eq(V.storeId, s.id), sql`${V.stock} + ${w.stockDelta} >= 0`)).returning({ id: V.id });
        if (!res.length) throw new StoreError("Stock changed while you were importing (an order came in). Preview again.");
        await move(tx, { storeId: s.id, orgId }, { productId: w.productId, variantId: w.id }, "adjust", { available: w.stockDelta }, { reason: "Variant CSV import", actorUserId: userId });
      }
    }
    for (const pid of touched) await syncProductTotals(tx, pid);
  });
  for (const pid of touched) await catalogChanged(s.id, pid);
  return { ok: true, applied: true, changes: out, errors: 0 };
}
