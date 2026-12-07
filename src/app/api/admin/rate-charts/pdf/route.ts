import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { parseStudioParams, studioChart } from "@/server/rate-studio";
import { STUDIO_PDFS, isStudioPdf, studioPdf } from "@/server/rate-studio-pdf";
import { pdfName } from "@/lib/pdf-name";
import { readCityZones } from "@/server/zone-check";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Admin → Rate Charts: one of the four client PDFs at the margin on screen (from the loaded live-rate snapshot). */
export async function GET(req: Request) {
  const s = await apiStaff("pricing.read");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const sp = Object.fromEntries(new URL(req.url).searchParams);
  const kind = sp.kind ?? "";
  if (!isStudioPdf(kind)) return apiError(422, "validation_error", "Unknown chart");
  const p = await parseStudioParams(sp);
  if ((kind === "flat" || kind === "net") && p.mode !== "B2C") return apiError(422, "validation_error", "Flat and Forward + RTO charts are for B2C");
  const chart = await studioChart(p.mode, p.origin, p.orgId, p.adjBps, p.cover);
  if (!chart) return apiError(409, "conflict", "Load live rates for this pickup PIN on the Rate Charts page first");
  if (chart.check.belowCost > 0) return apiError(409, "conflict", "Some prices would be below courier cost — not issued");
  const pdf = await studioPdf(chart, kind, p.preparedFor, await readCityZones(p.mode, p.origin));
  await audit({ actorUserId: s.userId, actorKind: "staff", orgId: p.orgId, action: "pricing.rate_studio_pdf", details: { kind, mode: p.mode, origin: p.origin, adjBps: p.adjBps, cover: kind === "net" ? p.cover : undefined } });
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName(STUDIO_PDFS[kind].file, p.preparedFor)}"`, "cache-control": "no-store" } });
}
