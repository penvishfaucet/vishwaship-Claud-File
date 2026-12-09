import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { apiCustomer, apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { fileResponse, sniffProof } from "@/server/payments/files";
import { rateLimit } from "@/server/security/rate-limit";
import { getPrivate, newKey, putPrivate } from "@/server/storage";

/**
 * Phase 3: photo / PDF evidence for a weight dispute, kept in private storage.
 * POST (multipart `file`): the client who owns the dispute uploads one file (JPG, PNG, WebP or PDF, up to 5 MB).
 * GET ?f=<name>: the same client, or staff who may see shipments, opens it. Nobody else can.
 */
const NAME = /^[A-Za-z0-9]{6,40}\.(jpg|png|webp|pdf)$/;
const MIME: Record<string, string> = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf" };
const prefix = (orgId: string, id: string) => `dispute-evidence/${orgId}/${id}`;

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const rl = await rateLimit(`dispev:${s.orgId}`, 40, 3600);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many uploads. Please try again later.");
  const { id } = await params;
  const db = await getDb();
  const [w] = await db.select({ id: schema.weightDisputes.id, status: schema.weightDisputes.status, deadlineAt: schema.weightDisputes.deadlineAt }).from(schema.weightDisputes).where(and(eq(schema.weightDisputes.id, id), eq(schema.weightDisputes.orgId, s.orgId)));
  if (!w) return apiError(404, "not_found", "Discrepancy not found");
  if ((w.status !== "open" && w.status !== "charged") || w.deadlineAt < new Date()) return apiError(409, "conflict", "This discrepancy can no longer be disputed");
  let fd: FormData;
  try { fd = await req.formData(); } catch { return apiError(422, "validation_error", "Invalid form"); }
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return apiError(422, "validation_error", "Choose a photo or PDF");
  const buf = Buffer.from(await file.arrayBuffer());
  const kind = sniffProof(buf);
  if (!kind) return apiError(422, "validation_error", "The file must be a JPG, PNG, WebP or PDF up to 5 MB");
  const key = newKey(prefix(s.orgId, id), kind.ext);
  await putPrivate(key, buf);
  return NextResponse.json({ file: key.split("/").pop() });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const f = new URL(req.url).searchParams.get("f") ?? "";
  if (!NAME.test(f)) return apiError(404, "not_found", "File not found");
  const db = await getDb();
  const [w] = await db.select({ orgId: schema.weightDisputes.orgId }).from(schema.weightDisputes).where(eq(schema.weightDisputes.id, id));
  const cust = await apiCustomer();
  const allowed = !!w && ((cust && cust.orgId === w.orgId) || !!(await apiStaff("shipments.read")));
  if (!w || !allowed) return apiError(404, "not_found", "File not found");
  try { return fileResponse(await getPrivate(`${prefix(w.orgId, id)}/${f}`), MIME[f.split(".").pop()!], f); }
  catch { return apiError(404, "not_found", "File not found"); }
}
