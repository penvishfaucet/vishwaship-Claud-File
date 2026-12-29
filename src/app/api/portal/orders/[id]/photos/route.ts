import { NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { apiCustomer, apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { PHOTO_KINDS, canAddPhotos, isPhotoKind } from "@/lib/parcel-photos";
import { fileResponse, sniffProof } from "@/server/payments/files";
import { rateLimit } from "@/server/security/rate-limit";
import { deleteForever, getPrivate, newKey, putPrivate } from "@/server/storage";
import { newId } from "@/server/util/ids";
import { photosOf } from "@/server/weight/parcel-photos";

/**
 * Weight / size photos of an order's packed parcel (owner 2026-12-29), private storage.
 * GET: list, or one photo with ?p=<id> (the customer who owns the order, or staff who may see shipments).
 * POST multipart kind + file: add one. DELETE ?p=<id>: remove one, until the courier has charged a weight.
 */
type Ctx = { params: Promise<{ id: string }> };
const P = schema.parcelPhotos, S = schema.shipments;
/** Claude reads up to 5 MB per photo as base64, so the file itself stays below that. The portal sends about 0.5 MB. */
const MAX_BYTES = 3.5 * 1024 * 1024;

async function shipmentOf(orderId: string, orgId: string) {
  const [s] = await (await getDb()).select({ id: S.id, awb: S.awb, bookingStatus: S.bookingStatus, status: S.status }).from(S).where(and(eq(S.orderId, orderId), eq(S.orgId, orgId))).orderBy(desc(S.createdAt)).limit(1);
  return s;
}
const list = async (shipmentId: string) => (await photosOf(shipmentId)).map((p) => ({ id: p.id, kind: p.kind }));

export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  const p = new URL(req.url).searchParams.get("p");
  const cust = await apiCustomer();
  if (p) {
    const [r] = await (await getDb()).select().from(P).where(and(eq(P.id, p), eq(P.orderId, id)));
    if (!r || !(cust?.orgId === r.orgId || (await apiStaff("shipments.read")))) return apiError(404, "not_found", "Photo not found");
    try { return fileResponse(await getPrivate(r.fileKey), r.mime, r.fileKey.split("/").pop()!); }
    catch { return apiError(404, "not_found", "Photo not found"); }
  }
  if (!cust) return apiError(401, "unauthorized", "Please log in");
  const s = await shipmentOf(id, cust.orgId);
  if (!s) return apiError(404, "not_found", "Order not found");
  return NextResponse.json({ photos: await list(s.id), canAdd: canAddPhotos(s) });
}

export async function POST(req: Request, { params }: Ctx) {
  const c = await apiCustomer();
  if (!c) return apiError(401, "unauthorized", "Please log in");
  if (!(await rateLimit(`pphoto:${c.orgId}`, 600, 3600)).ok) return apiError(429, "rate_limited", "Too many uploads. Please try again later.");
  const { id } = await params;
  const s = await shipmentOf(id, c.orgId);
  if (!s) return apiError(404, "not_found", "Order not found");
  if (!canAddPhotos(s)) return apiError(409, "conflict", s.awb ? "Photos can no longer be added to this shipment" : "Photos can be added once the AWB is here");
  let fd: FormData;
  try { fd = await req.formData(); } catch { return apiError(422, "validation_error", "Invalid form"); }
  const kind = fd.get("kind"), file = fd.get("file");
  if (!isPhotoKind(kind)) return apiError(422, "validation_error", "Choose what the photo shows");
  if (!(file instanceof File) || file.size === 0) return apiError(422, "validation_error", "Choose a photo");
  if (file.size > MAX_BYTES) return apiError(422, "validation_error", "The photo is too big. Please use one under 3.5 MB.");
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniffProof(buf);
  if (!type || type.ext === "pdf") return apiError(422, "validation_error", "The file must be a photo (JPG, PNG or WebP)");
  const rule = PHOTO_KINDS.find((k) => k.key === kind)!;
  if ((await list(s.id)).filter((x) => x.kind === kind).length >= rule.max) return apiError(409, "conflict", `Up to ${rule.max} photos here. Remove one first.`);
  const key = newKey(`parcel-photos/${c.orgId}/${s.id}`, type.ext);
  await putPrivate(key, buf);
  await (await getDb()).insert(P).values({ id: newId("pph"), orgId: c.orgId, orderId: id, shipmentId: s.id, kind, fileKey: key, mime: type.mime, sizeBytes: buf.length, createdBy: c.userId });
  return NextResponse.json({ photos: await list(s.id), canAdd: true });
}

export async function DELETE(req: Request, { params }: Ctx) {
  const c = await apiCustomer();
  if (!c) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const db = await getDb();
  const [r] = await db.select().from(P).where(and(eq(P.id, new URL(req.url).searchParams.get("p") ?? ""), eq(P.orderId, id), eq(P.orgId, c.orgId)));
  if (!r) return apiError(404, "not_found", "Photo not found");
  const [wd] = await db.select({ id: schema.weightDisputes.id }).from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, r.shipmentId)).limit(1);
  if (wd) return apiError(409, "conflict", "This photo is proof for a weight discrepancy and can no longer be removed");
  await deleteForever(r.fileKey);
  await db.delete(P).where(eq(P.id, r.id));
  return NextResponse.json({ photos: await list(r.shipmentId), canAdd: true });
}
