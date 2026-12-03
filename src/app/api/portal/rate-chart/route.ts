import { eq } from "drizzle-orm";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { customerRateChartPdf } from "@/server/rate-chart-pdf-models";
import { rateLimit } from "@/server/security/rate-limit";
import { pdfName } from "@/lib/pdf-name";
import { PLAN_LABEL, isPlanKey } from "@/lib/plans";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** The customer's own Rate Chart as a printable PDF (their prices, B2C + B2B, every view). */
export async function GET(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const rl = await rateLimit(`ratepdf:${s.orgId}`, 10, 600);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many downloads. Please wait a few minutes.", { retryAfter: rl.retryAfter });
  const db = await getDb();
  const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, s.orgId));
  const who = org?.name || "Your business";
  // ?plan=gold: the same chart at that plan's prices, to compare plans
  const plan = new URL(req.url).searchParams.get("plan");
  const preview = isPlanKey(plan) ? plan : undefined;
  const pdf = await customerRateChartPdf(s.orgId, who, preview);
  if ("error" in pdf) return apiError(422, "validation_error", pdf.error);
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName(preview ? `Rate-Chart-${PLAN_LABEL[preview]}` : "Rate-Chart", who)}"`, "cache-control": "no-store" } });
}
