import { apiError } from "@/server/http";
import { getCustomerRateLink } from "@/server/customer-rate-links";
import { customerRateChartPdf } from "@/server/rate-chart-pdf-models";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { pdfName } from "@/lib/pdf-name";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** A customised rate list link's PDF: that customer's own Rate Chart (the same as their account's Rate Chart PDF). */
export async function GET(req: Request) {
  const rl = await rateLimit(`crpdf:${clientIp(req)}`, 10, 600);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many downloads. Please wait a few minutes.", { retryAfter: rl.retryAfter });
  const link = await getCustomerRateLink(new URL(req.url).searchParams.get("c"));
  if (!link) return apiError(404, "not_found", "This link is no longer active");
  const pdf = await customerRateChartPdf(link.orgId, link.brand);
  if ("error" in pdf) return apiError(409, "conflict", pdf.error);
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName("Rate-Chart", link.brand)}"`, "cache-control": "no-store" } });
}
