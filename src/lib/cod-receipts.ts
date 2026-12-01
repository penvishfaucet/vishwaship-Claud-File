/**
 * Parses a courier COD remittance statement pasted by finance: one AWB per line, optionally followed by the
 * amount the courier remitted for it (comma, tab, semicolon or space separated, e.g. two columns copied from a
 * spreadsheet). Header lines and blanks are ignored; lines with more than two values are reported as unreadable
 * rather than guessed. Duplicate AWBs keep the first occurrence.
 */
export interface ReceiptLine { awb: string; amountPaise: number | null }

const AWB = /^[A-Za-z0-9-]{6,40}$/;

export function parseReceiptLines(text: string): { lines: ReceiptLine[]; skipped: string[] } {
  const seen = new Set<string>();
  const lines: ReceiptLine[] = [];
  const skipped: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    // Tab/semicolon-separated (spreadsheet copy) keeps commas inside amounts like 1,200; otherwise comma/space separate.
    const parts = (/[\t;]/.test(line) ? line.split(/[\t;]+/) : line.split(/[,\s]+/)).map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean);
    if (parts.length > 2) { skipped.push(line); continue; } // ambiguous (extra columns or "₹1,200" with a comma) — never guess an amount
    const [awbRaw, amtRaw] = parts;
    const awb = (awbRaw ?? "").toUpperCase();
    if (!AWB.test(awb) || !/\d/.test(awb)) { skipped.push(line); continue; } // headers like "AWB,Amount" have no digits
    let amountPaise: number | null = null;
    if (amtRaw) {
      const n = Number(amtRaw.replace(/[₹,]/g, ""));
      if (!Number.isFinite(n) || n < 0) { skipped.push(line); continue; }
      amountPaise = Math.round(n * 100);
    }
    if (seen.has(awb)) continue;
    seen.add(awb);
    lines.push({ awb, amountPaise });
  }
  return { lines, skipped };
}

/** Seller-facing COD state for one shipment. */
export type CodState = "Remitted" | "Scheduled" | "Ready for payout" | "Awaiting courier remittance" | "Not collectable" | "Not yet collected";

export function codState(shipmentStatus: string, payoutStatus: string | null | undefined, courierReceived: boolean): CodState {
  if (payoutStatus === "paid") return "Remitted";
  if (payoutStatus === "scheduled") return "Scheduled";
  if (shipmentStatus === "delivered") return courierReceived ? "Ready for payout" : "Awaiting courier remittance";
  if (["rto_initiated", "rto_in_transit", "rto_delivered", "cancelled", "lost"].includes(shipmentStatus)) return "Not collectable";
  return "Not yet collected";
}
