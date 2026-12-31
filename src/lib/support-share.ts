import { type SupportBox, supportBox } from "./support-boxes";

/**
 * Support Chat → "Send to partner" (owner 2026-12-31): the AWBs of a box, per courier partner, as one ready message for the
 * partner's WhatsApp group or a mail. Pure code: the screen, the tests and the server use the same words.
 */
export type ShareRow = {
  ticketId: string; number: string; box: SupportBox; provider: string; partner: string; awb: string; courier: string; orderNumber: string; partnerRef: string | null;
  business: string; status: string; bookedAt: string; daysOpen: number; pickup: string; city: string; pincode: string; location: string | null;
  /** Why it is not ticked by itself: the tracking says there is nothing to complain about (now). */ skip: string | null;
};
export type SharePartner = { key: string; label: string; to: string[]; cc: string[]; account: string | null; /** the last mail sent from here today for this box */ mailedAt: string | null };
export type ShareData = { rows: ShareRow[]; partners: SharePartner[]; /** open tickets without an AWB */ without: number; canMail: boolean; from: string | null; signature: string };

/** Delivery first: a parcel is to be traced and delivered, never "confirmed as lost" (owner 2026-12-20). */
export const SHARE_ASK: Record<SupportBox, string> = {
  pickup: "Pickup is not done for these parcels. Please collect them today and share the pickup time.",
  delivery: "These parcels are late or show no movement. Please move them today and share the location and delivery date of each.",
  ndr: "Please re-attempt delivery on the next working day and call the receiver first. Do not return these parcels (no RTO).",
  rto: "These are return (RTO) cases. Please check each one and share the current status and the expected return date.",
  wrong_transit: "The receiver already has these parcels, but the status still shows in transit. Please update the status and share the proof of delivery.",
  not_received: "These parcels show Delivered, but the receiver did not get them. Please share the proof of delivery with GPS location, trace the parcels and deliver them.",
  cod: "COD for these parcels is not received. Please share the remittance date and UTR.",
  weight: "Extra weight or a wrong charge was applied to these parcels. Please reverse it, or share the weight and dimension images.",
  lost_damage: "These parcels are reported lost, damaged or with items missing. Please trace them, deliver what is safe and share your report.",
  account: "Please check these parcels and share an update.",
  other: "Please check these parcels and share the current status.",
};

const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short" });
export const openFor = (n: number) => (n <= 0 ? "new today" : n === 1 ? "open 1 day" : `open ${n} days`);
export const shareLine = (r: ShareRow) => [`${r.awb} - ${r.courier}`, r.city ? `to ${r.city}${r.pincode ? ` ${r.pincode}` : ""}` : "", `booked ${day(r.bookedAt)}`, openFor(r.daysOpen)].filter(Boolean).join(", ");
/** One section per kind of problem, in the order of the boxes on the screen. */
const sections = (rows: ShareRow[]) => [...new Set(rows.map((r) => r.box))].map((box) => ({ box, rows: rows.filter((r) => r.box === box) }));

export function shareMessage(rows: ShareRow[], a: { partner: string; kind: "wa" | "mail"; account?: string | null; signature?: string }) {
  const b = (s: string) => (a.kind === "wa" ? `*${s}*` : s);
  const parts = sections(rows).map((s) => `${b(`${supportBox(s.box).label} (${s.rows.length})`)}\n${SHARE_ASK[s.box]}\n\n${s.rows.map((r, i) => `${i + 1}. ${shareLine(r)}`).join("\n")}`);
  return [`Dear ${a.partner} Team,`, ...parts, "Please reply with the AWB number and the update for each parcel.",
    ...(a.kind === "mail" ? ["The same list is attached as an Excel file.", a.account?.trim() ?? "", a.signature?.trim() || "Regards,\nVishwaship"] : ["Regards,\nVishwaship"])].filter(Boolean).join("\n\n");
}
export function shareSubject(rows: ShareRow[], now = new Date()) {
  const s = sections(rows), n = rows.length;
  return `Vishwaship ${s.length === 1 ? supportBox(s[0].box).label : "open issues"}: ${n} shipment${n === 1 ? "" : "s"}, ${now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" })}`;
}

/** What the tracking says against a complaint. Pickup that is not due yet is decided on the server (support-agent/pickup-timing). */
export function shareSkip(box: SupportBox, status: string): string | null {
  if (status === "cancelled") return "Cancelled";
  if (box === "pickup" && !["booked", "pickup_pending", "pickup_scheduled", "manifested"].includes(status)) return "Already picked up";
  if ((box === "delivery" || box === "ndr" || box === "wrong_transit") && status === "delivered") return "Shows Delivered now";
  if ((box === "delivery" || box === "ndr" || box === "rto") && status === "rto_delivered") return "Already returned";
  return null;
}
