import { apiError } from "@/server/http";
import { getRateLink } from "@/server/franchise-rates/links";
import { franchiseRateChartPdf } from "@/server/rate-chart-pdf-models";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { pdfName } from "@/lib/pdf-name";

export const dynamic = "force-dynamic";

/** Franchise Rate List as a printable PDF — the standard page, or one personal link (?link=…) at that link's margin. */
export async function GET(req: Request) {
  const rl = await rateLimit(`frpdf:${clientIp(req)}`, 10, 600);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many downloads. Please wait a few minutes.", { retryAfter: rl.retryAfter });
  const id = new URL(req.url).searchParams.get("link");
  const link = id ? await getRateLink(id) : null;
  if (id && !link) return apiError(404, "not_found", "This link is no longer active");
  const pdf = await franchiseRateChartPdf(link);
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName("Partner-Rates", link?.firm ?? "Franchise")}"`, "cache-control": "no-store" } });
}
