import { NextResponse } from "next/server";
import { PDFDocument } from "pdf-lib";
import { eq } from "drizzle-orm";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { sniffProof } from "@/server/payments/files";
import { rateLimit } from "@/server/security/rate-limit";
import { NotAnInvoiceError, scanInvoice } from "@/server/orders/invoice-scan";
import { AgentAiError, aiReady, type AiFile } from "@/server/support-agent/ai";
import { scanFoundSomething } from "@/lib/invoice-scan";

/**
 * Create Order → "Upload invoice to autofill" (owner 2026-12-29). POST multipart: file (PDF / JPG / PNG / WebP, 5 MB).
 * Returns form values only: no order is made and the file is not kept here (it is attached when the order is saved).
 * The limits protect the Claude credit, which the support agent shares.
 */
export const maxDuration = 120;
const MAX_PAGES = 5;

export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await aiReady())) return apiError(503, "provider_error", "Invoice reading is not available right now. Please fill the details yourself.");
  let fd: FormData;
  try { fd = await req.formData(); } catch { return apiError(422, "validation_error", "Invalid form"); }
  const file = fd.get("file");
  if (!(file instanceof File) || file.size === 0) return apiError(422, "validation_error", "Choose the invoice file");
  const buf = Buffer.from(await file.arrayBuffer());
  const type = sniffProof(buf);
  if (!type) return apiError(422, "validation_error", "The invoice must be a PDF, JPG, PNG or WebP up to 5 MB");
  if (type.mime === "application/pdf") {
    let pages: number;
    try { pages = (await PDFDocument.load(buf)).getPageCount(); }
    catch { return apiError(422, "validation_error", "This PDF is locked or damaged. Upload a photo of the invoice instead."); }
    if (pages > MAX_PAGES) return apiError(422, "validation_error", `This PDF has ${pages} pages. Upload one invoice at a time (up to ${MAX_PAGES} pages).`);
  }
  if (!(await rateLimit(`invscan:${s.orgId}`, 20, 600)).ok || !(await rateLimit(`invscan-day:${s.orgId}`, 100, 86_400)).ok) return apiError(429, "rate_limited", "Too many invoices for now. Please fill this one yourself, or try again later.");
  const db = await getDb();
  const [org] = await db.select({ name: schema.orgs.name, businessName: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, s.orgId));
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  try {
    const scan = await scanInvoice({ mime: type.mime as AiFile["mime"], data: buf.toString("base64") }, org?.businessName || org?.name || "", today);
    if (!scanFoundSomething(scan)) return apiError(422, "validation_error", "We could not read this invoice. Upload a clearer photo, or fill the details yourself.");
    return NextResponse.json({ scan });
  } catch (e) {
    if (e instanceof NotAnInvoiceError) return apiError(422, "validation_error", "This does not look like an invoice. Please check the file.");
    console.error("[invoice-scan]", e instanceof AgentAiError ? e.message : (e as Error).name);
    return apiError(502, "provider_error", "We could not read this invoice right now. Try again, or fill the details yourself.");
  }
}
