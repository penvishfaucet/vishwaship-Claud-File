import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { apiCustomer, apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { fileResponse, sniffProof } from "@/server/payments/files";
import { rateLimit } from "@/server/security/rate-limit";
import { getPrivate, newKey, putPrivate } from "@/server/storage";

/**
 * Shipment documents kept with an order (owner 2026-12-08): the GST E-Way Bill copy and the invoice copy.
 * POST (multipart: kind = eway | invoice, file) — the order's own account; JPG / PNG / WebP / PDF up to 5 MB, checked by content.
 * GET ?kind= — the order's own account, or staff who can read shipments. Files live in private storage, never in /public.
 */
const KINDS = { eway: "E-Way Bill", invoice: "Invoice" } as const;
type Kind = keyof typeof KINDS;
type Doc = { key: string; name: string; mime: string; at: string };
const isKind = (k: unknown): k is Kind => k === "eway" || k === "invoice";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const rl = await rateLimit(`orderdoc:${s.orgId}`, 120, 3600);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many uploads — please wait and try again");
  const db = await getDb();
  const [o] = await db.select({ id: schema.orders.id }).from(schema.orders).where(and(eq(schema.orders.id, id), eq(schema.orders.orgId, s.orgId)));
  if (!o) return apiError(404, "not_found", "Order not found");
  let fd: FormData;
  try { fd = await req.formData(); } catch { return apiError(422, "validation_error", "Invalid form"); }
  const kind = fd.get("kind");
  if (!isKind(kind)) return apiError(422, "validation_error", "Choose E-Way Bill or Invoice");
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return apiError(422, "validation_error", `Choose the ${KINDS[kind]} file`);
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniffProof(buf);
  if (!type) return apiError(422, "validation_error", `${KINDS[kind]} copy must be a PDF, JPG, PNG or WebP up to 5 MB`);
  const key = newKey(`order-docs/${s.orgId}`, type.ext);
  await putPrivate(key, buf);
  const doc: Doc = { key, name: (file.name || `${kind}.${type.ext}`).slice(0, 120), mime: type.mime, at: new Date().toISOString() };
  await db.update(schema.orders).set({
    meta: sql`coalesce(${schema.orders.meta}, '{}'::jsonb) || jsonb_build_object('docs', coalesce(${schema.orders.meta}->'docs', '{}'::jsonb) || jsonb_build_object(${kind}::text, ${JSON.stringify(doc)}::jsonb))`,
  }).where(eq(schema.orders.id, o.id));
  return NextResponse.json({ ok: true, kind, name: doc.name });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const kind = new URL(req.url).searchParams.get("kind");
  if (!isKind(kind)) return apiError(422, "validation_error", "Unknown document");
  const db = await getDb();
  const [o] = await db.select({ orgId: schema.orders.orgId, meta: schema.orders.meta, orderNumber: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, id));
  if (!o) return apiError(404, "not_found", "Order not found");
  const c = await apiCustomer();
  if (!(c && c.orgId === o.orgId) && !(await apiStaff("shipments.read"))) return apiError(403, "forbidden", "Not allowed");
  const doc = ((o.meta as { docs?: Partial<Record<Kind, Doc>> } | null)?.docs ?? {})[kind];
  if (!doc) return apiError(404, "not_found", `No ${KINDS[kind]} copy uploaded for this order`);
  let buf: Buffer;
  try { buf = await getPrivate(doc.key); } catch { return apiError(404, "not_found", "File not found — please upload it again"); }
  const ext = doc.mime === "application/pdf" ? "pdf" : doc.mime.split("/")[1] ?? "jpg";
  return fileResponse(buf, doc.mime, `${o.orderNumber}-${kind === "eway" ? "eway-bill" : "invoice"}.${ext}`);
}
