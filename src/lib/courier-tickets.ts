/**
 * Courier Tickets: what staff pick when raising a ticket with the booking partner (Velocity, Shipmozo,
 * Delhivery, Shiprocket …). Kept short and in simple English, the way partners' support teams read them.
 */
export const COURIER_ISSUES = [
  { key: "pickup_not_updated", label: "Picked up but not showing In Transit" },
  { key: "pickup_not_done", label: "Pickup not done" },
  { key: "delivery_delay", label: "Delivery delayed / stuck in transit" },
  { key: "fake_attempt", label: "Fake delivery attempt (NDR)" },
  { key: "address_update", label: "Update receiver address / phone" },
  { key: "rto_request", label: "Return to origin (RTO) request" },
  { key: "rto_delay", label: "RTO not received back" },
  { key: "lost_damaged", label: "Shipment lost or damaged" },
  { key: "weight_dispute", label: "Weight dispute" },
  { key: "cod_remittance", label: "COD amount not remitted" },
  { key: "other", label: "Other" },
] as const;

export type CourierIssueKey = (typeof COURIER_ISSUES)[number]["key"];
export const COURIER_ISSUE_KEYS = COURIER_ISSUES.map((i) => i.key) as CourierIssueKey[];
export const courierIssueLabel = (k: string) => COURIER_ISSUES.find((i) => i.key === k)?.label ?? k;

export const COURIER_NOTE_MAX = 1000;
export const COURIER_FILES_MAX = 3;
/** Total of all proof files on one ticket (they travel as e-mail attachments). */
export const COURIER_FILES_TOTAL = 10 * 1024 * 1024;

/** A ticket still open this long after the last e-mail shows "Send reminder" in red. */
export const COURIER_REMINDER_AFTER_MS = 48 * 60 * 60 * 1000;

export type CourierSend = { at: string; to: string[]; kind: "new" | "reminder"; by: string };
