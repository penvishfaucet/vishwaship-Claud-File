import { eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { can } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { staffHasGrant } from "@/server/sales360/access";
import { apiError } from "@/server/http";
import { customerRateChartPdf } from "@/server/rate-chart-pdf-models";
import { pdfName } from "@/lib/pdf-name";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Admin: a customer's Rate Chart PDF — exactly their prices (their margin), to send or print. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff();
  const { id } = await params;
  if (!s || !(can(s.role, "pricing.read") || (await staffHasGrant(s, id, ["plan", "pricing"])))) return apiError(403, "forbidden", "Not allowed");
  const db = await getDb();
  const [org] = await db.select({ name: schema.orgs.businessName, n: schema.orgs.name }).from(schema.orgs).where(eq(schema.orgs.id, id));
  if (!org) return apiError(404, "not_found", "Customer not found");
  const who = org.name || org.n || id;
  const pdf = await customerRateChartPdf(id, who);
  if ("error" in pdf) return apiError(422, "validation_error", pdf.error);
  await audit({ actorUserId: s.userId, actorKind: "staff", orgId: id, action: "pricing.rate_chart_pdf" });
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName("Rate-Chart", who)}"`, "cache-control": "no-store" } });
}
