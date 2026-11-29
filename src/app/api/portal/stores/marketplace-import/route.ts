import { NextResponse } from "next/server";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { apiError } from "@/server/http";
import { parseXlsx } from "@/server/orders/bulk";
import { OrderInput, createOrder } from "@/server/orders/create";
import { lookupPincode } from "@/server/pincode";
import { rateLimit } from "@/server/security/rate-limit";
import { MARKETPLACES, type Marketplace, mapReport, parseReport } from "@/server/stores/marketplace-report";

const Box = z.object({ lengthCm: z.coerce.number().positive().max(300), breadthCm: z.coerce.number().positive().max(300), heightCm: z.coerce.number().positive().max(300), weightKg: z.coerce.number().positive().max(100) });

/**
 * POST multipart: marketplace (amazon|flipkart|meesho), file (CSV / TXT / XLSX order report), warehouseId,
 * default box size, mode=preview|import. Import re-validates on the server; already-imported orders are never duplicated.
 */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await hasFeature(s.orgId, "store_channels"))) return apiError(403, "forbidden", "Store channels is not enabled for your account");
  const rl = await rateLimit(`mpimport:${s.orgId}`, 30, 3600);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many uploads. Try again later.");
  const fd = await req.formData();
  const mp = String(fd.get("marketplace") ?? "") as Marketplace;
  if (!Object.hasOwn(MARKETPLACES, mp)) return apiError(422, "validation_error", "Choose Amazon, Flipkart or Meesho");
  const file = fd.get("file");
  if (!(file instanceof File)) return apiError(422, "validation_error", "Choose the order report file");
  if (file.size > 3 * 1024 * 1024) return apiError(422, "validation_error", "File is larger than 3 MB");
  const box = Box.safeParse({ lengthCm: fd.get("lengthCm"), breadthCm: fd.get("breadthCm"), heightCm: fd.get("heightCm"), weightKg: fd.get("weightKg") });
  if (!box.success) return apiError(422, "validation_error", "Enter a valid box size and weight");
  const db = await getDb();
  const [wh] = await db.select().from(schema.warehouses).where(and(eq(schema.warehouses.id, String(fd.get("warehouseId") ?? "")), eq(schema.warehouses.orgId, s.orgId)));
  if (!wh) return apiError(422, "validation_error", "Choose a pickup address");

  const buf = Buffer.from(await file.arrayBuffer());
  let rows: string[][];
  try { rows = buf[0] === 0x50 && buf[1] === 0x4b ? await parseXlsx(buf) : parseReport(buf.toString("utf8")); }
  catch { return apiError(422, "validation_error", "Could not read the file. Upload the report as CSV, TXT or XLSX."); }
  const m = mapReport(rows, mp, wh.id, box.data);
  if (m.headerError) return apiError(422, "validation_error", m.headerError);
  if (m.orders.length > 1000) return apiError(422, "validation_error", "Too many orders in one file (max 1000)");

  // Fill missing city/state from the PIN code (Meesho/Flipkart reports often put the whole address in one column).
  const pins = new Map<string, { city?: string; state?: string }>();
  for (const o of m.orders) {
    const c = o.input?.consignee;
    if (!c || (c.city && c.state) || !/^\d{6}$/.test(c.pincode)) continue;
    if (!pins.has(c.pincode)) { const r = await lookupPincode(c.pincode); pins.set(c.pincode, r.status === "found" ? { city: r.city, state: r.state } : {}); }
    const f = pins.get(c.pincode)!;
    c.city ||= f.city ?? "";
    c.state ||= f.state ?? "";
  }

  const numbers = m.orders.map((o) => o.input?.orderNumber).filter(Boolean) as string[];
  const existing = new Set(numbers.length ? (await db.select({ n: schema.orders.orderNumber }).from(schema.orders).where(and(eq(schema.orders.orgId, s.orgId), inArray(schema.orders.orderNumber, numbers)))).map((x) => x.n) : []);
  const checked = m.orders.map((o) => {
    const errors = [...o.errors];
    const duplicate = !!o.input?.orderNumber && existing.has(o.input.orderNumber);
    const p = OrderInput.safeParse(o.input);
    if (!p.success) for (const i of p.error.issues) errors.push(`${i.path.join(".") || "row"}: ${i.message}`);
    const c = o.input?.consignee;
    return {
      id: o.externalId, rows: o.rows, duplicate, ok: !duplicate && errors.length === 0, errors, data: p.success ? p.data : undefined,
      summary: c ? `${c.name || "?"}, ${c.city || "?"} ${c.pincode} · ${o.input?.paymentType === "cod" ? `COD ₹${o.input?.codAmountRupees}` : "Prepaid"}` : "",
    };
  });

  if (fd.get("mode") !== "import") {
    return NextResponse.json({ total: checked.length, valid: checked.filter((c) => c.ok).length, duplicates: checked.filter((c) => c.duplicate).length, orders: checked.map(({ data: _d, ...c }) => c) });
  }
  let created = 0, codHeld = 0;
  const failures: Array<{ id: string; error: string }> = [];
  for (const c of checked) {
    if (!c.ok || !c.data) continue;
    const r = await createOrder(s.orgId, c.data, mp);
    if (r.ok) { created++; if (r.codHold) codHeld++; } else failures.push({ id: c.id, error: r.message });
  }
  await audit({ actorUserId: s.userId, actorKind: "customer", orgId: s.orgId, action: "orders.marketplace_import", details: { marketplace: mp, file: file.name, orders: checked.length, created } });
  return NextResponse.json({ created, codHeld, skipped: checked.length - created, failures });
}
