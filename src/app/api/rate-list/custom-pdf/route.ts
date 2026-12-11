import { apiError } from "@/server/http";
import { getCustomerRateLink } from "@/server/customer-rate-links";
import { customerRateChartPdf } from "@/server/rate-chart-pdf-models";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { pdfName } from "@/lib/pdf-name";
import { linkChart } from "@/server/customer-rate-view";
import { STUDIO_PDFS, studioPdf } from "@/server/rate-studio-pdf";
import { readCityZones } from "@/server/zone-check";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** A customised rate list link's PDF: an account's own Rate Chart, or (no account) the chosen plan's PDF at the link's margins. */
export async function GET(req: Request) {
  const rl = await rateLimit(`crpdf:${clientIp(req)}`, 10, 600);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many downloads. Please wait a few minutes.", { retryAfter: rl.retryAfter });
  const link = await getCustomerRateLink(new URL(req.url).searchParams.get("c"));
  if (!link) return apiError(404, "not_found", "This link is no longer active");
  if (link.orgId) {
    const pdf = await customerRateChartPdf(link.orgId, link.brand);
    if ("error" in pdf) return apiError(409, "conflict", pdf.error);
    return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName("Rate-Chart", link.brand)}"`, "cache-control": "no-store" } });
  }
  // no account: the Rate Studio PDF of the plan the owner chose, at the link's margins — the same prices as the page
  const kind = link.plan === "flat" ? "flat" : link.plan === "net" ? "net" : "rates";
  const chart = await linkChart(link, "B2C");
  if (!chart) return apiError(409, "conflict", "Your rates are being prepared from live courier prices. Please try again in a minute.");
  if (chart.check.belowCost > 0) return apiError(409, "conflict", "This rate list is not available right now. Please contact us.");
  const pdf = await studioPdf(chart, kind, link.listId ? `${link.brand} · ${(await (await import("@/server/pricing/price-lists")).priceLists()).find((x) => x.id === link.listId)?.name ?? link.listName} plan` : link.brand, kind === "flat" ? null : await readCityZones("B2C", chart.snap.origin));
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName(STUDIO_PDFS[kind].file, link.brand)}"`, "cache-control": "no-store" } });
}
