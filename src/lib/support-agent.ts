/** AI support agent: shared lists for Admin screens and the server. */

export const ISSUE_TYPES = [
  { key: "pickup_delayed", label: "Pickup delayed / not picked up", en: "Pickup not done" },
  { key: "in_transit_delayed", label: "Stuck in transit / no movement", en: "Shipment stuck in transit" },
  { key: "delivery_delayed", label: "Delivery delayed (past EDD)", en: "Delivery delayed beyond the promised date" },
  { key: "fake_attempt", label: "Fake delivery attempt / false NDR", en: "False delivery attempt (NDR) reported" },
  { key: "reattempt", label: "Re-attempt delivery / address or phone update", en: "Delivery re-attempt request" },
  { key: "delivered_not_received", label: "Marked delivered, not received", en: "Shipment marked delivered but not received by the consignee" },
  { key: "rto_delayed", label: "RTO delayed / not returned", en: "RTO shipment not returned to the seller" },
  { key: "damaged", label: "Damaged / tampered / short shipment", en: "Shipment damaged or tampered" },
  { key: "lost", label: "Lost shipment", en: "Shipment lost" },
  { key: "weight_dispute", label: "Weight discrepancy dispute", en: "Weight discrepancy dispute" },
  { key: "cod_remittance", label: "COD amount not remitted", en: "COD remittance pending" },
  { key: "other", label: "Other issue", en: "Shipment issue" },
] as const;
export type IssueType = (typeof ISSUE_TYPES)[number]["key"];
export const ISSUE_KEYS = ISSUE_TYPES.map((i) => i.key) as [IssueType, ...IssueType[]];
export const issueLabel = (k: string) => ISSUE_TYPES.find((i) => i.key === k)?.label ?? k;
export const issueEnglish = (k: string) => ISSUE_TYPES.find((i) => i.key === k)?.en ?? "Shipment issue";

/** Booking partners a complaint can go to (customers never see these names). */
export const PARTNERS = [
  { key: "shipmozo", label: "Shipmozo" },
  { key: "shiprocket", label: "Shiprocket" },
  { key: "velocity", label: "Velocity" },
  { key: "shypfy", label: "Shypfy" },
  { key: "shiporax", label: "Shipora X" },
  { key: "delhivery_b2c", label: "Delhivery B2C" },
  { key: "delhivery_b2b", label: "Delhivery B2B" },
] as const;
export const partnerLabel = (k: string) => PARTNERS.find((p) => p.key === k)?.label ?? k;

export type AgentMode = "approve" | "auto";
export type AgentSettings = {
  /** Agent reads new tickets and drafts replies / partner mails. */
  enabled: boolean;
  /** approve: the owner approves every outbound message. auto: messages go out at once (partner mails still need recipients). */
  mode: AgentMode;
  /** Mailbox partner mails go out from (null = the default mailbox). */
  mailboxId: string | null;
  /** Hours to wait for a partner reply before a follow-up; follow-ups stop after maxFollowUps. */
  followUpHours: number;
  maxFollowUps: number;
  /** Signature under partner mails. */
  signature: string;
};
export const AGENT_DEFAULTS: AgentSettings = {
  enabled: false, mode: "approve", mailboxId: null, followUpHours: 24, maxFollowUps: 3,
  signature: "Regards,\nEscalations Team\nVishwaship",
};

export const MAILBOX_KINDS = [
  { key: "gmail", label: "Gmail / Google Workspace (App Password)" },
  { key: "smtp", label: "Other mail (SMTP + IMAP)" },
] as const;

export const ESC_STATUS_LABEL: Record<string, string> = {
  draft: "Draft", awaiting_reply: "Waiting for partner", replied: "Partner replied", resolved: "Resolved", closed: "Closed",
};

export const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]{2,}$/;
/** "a@x.com, b@y.com; c@z.in" → clean, unique, lower-case list (invalid entries dropped). */
export function parseEmails(raw: string | string[] | null | undefined): string[] {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(/[\s,;]+/);
  return [...new Set(list.map((e) => e.trim().toLowerCase()).filter((e) => EMAIL_RE.test(e)))].slice(0, 20);
}
