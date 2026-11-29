import { eq } from "drizzle-orm";
import { apiStaff, readSession } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { franchiseDocPdf, franchiseDocument } from "@/server/franchise/billing";
import { franchiseContext } from "@/server/franchise/team";

export const dynamic = "force-dynamic";

/**
 * PDF of an invoice / note issued by a franchise to its customer, or by Vishwaship to a franchise.
 * Who may open it: Vishwaship finance staff, or the franchise it belongs to (with billing access).
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let doc: typeof schema.billingDocuments.$inferSelect | null = null;
  if (await apiStaff("finance.read")) {
    const db = await getDb();
    [doc] = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.id, id));
    if (doc && !doc.issuerFranchiseId && !doc.recipientFranchiseId) doc = null;
  } else {
    const s = await readSession("franchise");
    const ctx = s ? await franchiseContext(s.userId) : null;
    if (!ctx || !ctx.perms.has("billing.manage")) return apiError(401, "unauthorized", "Please log in");
    doc = await franchiseDocument(ctx.franchise.id, id);
  }
  if (!doc) return apiError(404, "not_found", "Document not found");
  const pdf = await franchiseDocPdf(doc);
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="${doc.number.replace(/[\/:*?"<>|]+/g, "-")}.pdf"`, "cache-control": "private, no-store" } });
}
