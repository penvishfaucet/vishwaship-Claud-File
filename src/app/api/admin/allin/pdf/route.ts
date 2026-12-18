import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { pdfName } from "@/lib/pdf-name";
import { ALLIN_SLABS, ALLIN_SPEED_LABEL, ALLIN_SPEEDS } from "@/lib/allin";
import { allinCard } from "@/server/pricing/allin";
import { renderRateChartPdf } from "@/server/rate-chart-pdf";

export const dynamic = "force-dynamic";

/** Admin → Pricing → Flat All-in plan: the customer rate list PDF (owner 2026-12-18) — one all-India price, COD + RTO included. */
export async function GET(req: Request) {
  const s = await apiStaff("pricing.read");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const preparedFor = (new URL(req.url).searchParams.get("for") ?? "").trim().slice(0, 80) || "Our valued customer";
  const card = await allinCard();
  if (!Object.keys(card.cells).length) return apiError(409, "conflict", "Work out the Flat All-in card first");
  const cap = Math.round(card.config.codCapPaise / 100).toLocaleString("en-IN");
  const kg = (g: number) => `Up to ${g / 1000} kg`;
  const speeds = ALLIN_SPEEDS.filter((sp) => ALLIN_SLABS.some((g) => card.cells[String(g)]?.[sp]));
  const pdf = await renderRateChartPdf({
    title: "Flat All-in Rate List",
    preparedFor,
    facts: ["One price for all of India", `COD charge included (COD up to Rs. ${cap})`, "RTO (return) included", "Rates include 18% GST"],
    zones: [],
    // owner 2026-12-18: every courier its own one price for all of India (Xpressbees flat, Amazon flat, Delhivery flat …)
    sections: Object.keys(card.byCourier ?? {}).length ? speeds.flatMap((sp) => {
      const list = Object.values(card.byCourier ?? {}).filter((co) => ALLIN_SLABS.some((g) => co.cells[String(g)]?.[sp]))
        .sort((a, b) => (a.cells["500"]?.[sp]?.pricePaise ?? 1e12) - (b.cells["500"]?.[sp]?.pricePaise ?? 1e12)).slice(0, 8);
      return list.length ? [{
        title: `${ALLIN_SPEED_LABEL[sp]} - one price per courier for all of India (incl. GST)`,
        note: "Same price for every zone. COD charge and RTO included.",
        columns: list.map((co) => ({ head: co.name })),
        firstLabel: "Weight", grouped: false, accent: sp === "surface" ? "orange" as const : "navy" as const,
        rows: ALLIN_SLABS.map((g) => ({ label: kg(g), cells: list.map((co) => ({ v: co.cells[String(g)]?.[sp]?.pricePaise ?? null })) })),
      }] : [];
    }) : [{
      title: "B2C Flat All-in rates (per shipment, incl. GST)",
      note: "Same price for every zone. COD charge and RTO included.",
      columns: speeds.map((sp) => ({ head: ALLIN_SPEED_LABEL[sp] })),
      firstLabel: "Weight", grouped: false, accent: "orange" as const,
      rows: ALLIN_SLABS.map((g) => ({ label: kg(g), cells: speeds.map((sp) => ({ v: card.cells[String(g)]?.[sp]?.pricePaise ?? null })) })),
    }],
    notes: [
      "Chargeable weight = higher of actual weight and volumetric weight (L x B x H in cm / 5000).",
      `COD above Rs. ${cap}: ${card.config.codExtraBps / 100}% of the extra COD amount is added.`,
      "Parcels above 10 kg are charged at your normal rates. Weight differences found by the courier are charged as per actual weight.",
      "Courier is chosen from the services available on your route at booking. Rates may change with courier partner prices.",
    ],
    generatedAt: new Date(),
  });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "pricing.allin_pdf", details: { preparedFor } });
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${pdfName("Flat-All-in-Rate-List", preparedFor)}"`, "cache-control": "no-store" } });
}
