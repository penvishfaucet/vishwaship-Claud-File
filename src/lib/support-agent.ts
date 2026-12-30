/** AI support agent: shared lists for Admin screens and the server. */

export const ISSUE_TYPES = [
  { key: "pickup_delayed", label: "Pickup delayed / not picked up", en: "Pickup not done" },
  { key: "cancel_request", label: "Cancel before pickup + refund", en: "Cancellation before pickup" },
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
  { key: "pod_request", label: "Proof of delivery (POD) needed", en: "Proof of delivery (POD) required" },
  { key: "rto_request", label: "Return to origin (RTO) request", en: "Return to origin (RTO) request" },
  { key: "other", label: "Other issue", en: "Shipment issue" },
] as const;
export type IssueType = (typeof ISSUE_TYPES)[number]["key"];
export const ISSUE_KEYS = ISSUE_TYPES.map((i) => i.key) as [IssueType, ...IssueType[]];
/**
 * Pickup, delivery and return problems: the courier partner is mailed and reminded, the owner is not (owner 2026-12-29).
 * Loss, damage, money and weight are not here: those can need his decision.
 */
export const COURIER_ISSUES: readonly string[] = ["pickup_delayed", "in_transit_delayed", "delivery_delayed", "fake_attempt", "reattempt", "delivered_not_received", "rto_delayed", "rto_request", "pod_request"] satisfies IssueType[];
/** Reminders before a person is asked to call the partner. */
export const COURIER_REMINDERS = 10;
export const reminderLimit = (issue: string, max: number) => (max > 0 && COURIER_ISSUES.includes(issue) ? Math.max(max, COURIER_REMINDERS) : max);
export const issueLabel = (k: string) => ISSUE_TYPES.find((i) => i.key === k)?.label ?? k;
export const issueEnglish = (k: string) => ISSUE_TYPES.find((i) => i.key === k)?.en ?? "Shipment issue";

/** Booking partners a complaint can go to (customers never see these names). */
export const PARTNERS = [
  { key: "shipmozo", label: "Shipmozo" },
  { key: "shipmozo_plus", label: "Shipmozo Plus" },
  { key: "shiprocket", label: "Shiprocket" },
  { key: "velocity", label: "Velocity" },
  { key: "shypfy", label: "Shypfy" },
  { key: "indiapost", label: "India Post" },
  { key: "shiporax", label: "Shipora X" },
  { key: "delhivery_b2c", label: "Delhivery B2C" },
  { key: "delhivery_b2b", label: "Delhivery B2B" },
  { key: "ekart", label: "Ekart" },
  { key: "dtdc", label: "DTDC" },
  { key: "quickpost", label: "QuickPost" },
  { key: "quickpost_b2b", label: "QuickPost B2B" },
  { key: "blitzshipz", label: "BlitzShipz" },
  { key: "fship", label: "Fship" },
  { key: "bluedart", label: "Blue Dart Direct" },
] as const;
/** Helpdesks that answer from an address we never write to (Shipmozo's panel tickets, seen 2026-12): exact addresses only. */
export const HELPDESK_SENDERS: Record<string, string[]> = { shipmozo: ["hello@mb.maildesq.com"], shipmozo_plus: ["hello@mb.maildesq.com"] };
/** "We only accept requests from the client panel": the mail was refused, a person must raise it there. */
export const PANEL_ONLY_RE = /only accepting (support )?requests? from|raise this issue again on the .{0,40}panel/i;
export const partnerLabel = (k: string) => PARTNERS.find((p) => p.key === k)?.label ?? k;

/**
 * Ticket categories that are raised with the courier partner even when Claude cannot read the ticket (key problem, AI down):
 * the issue on the ready-made mail. null = decide from the tracking. Other categories (billing, account, chat …) wait for a person.
 */
export const CATEGORY_ISSUE: Record<string, IssueType | null> = {
  pickup: "pickup_delayed", shipment: null, reattempt: "reattempt", return: "rto_request", edit_order: "other", pod: "pod_request", lost_damage: "other",
};

const FREE_MAIL = /^(gmail|googlemail|yahoo|outlook|hotmail|live|rediffmail|icloud|proton|protonmail|zoho)\.[a-z.]+$/;
/** Is this sender one of the people we wrote to? Same address, or same company domain (never for gmail.com and the like). */
export function knownSender(from: string, known: string[]) {
  const f = from.trim().toLowerCase(), fd = f.split("@")[1] ?? "";
  if (!fd) return false;
  return known.some((k) => {
    const kd = k.toLowerCase().split("@")[1] ?? "";
    if (k.toLowerCase() === f) return true;
    if (!kd || FREE_MAIL.test(kd) || FREE_MAIL.test(fd)) return false;
    return fd === kd || fd.endsWith(`.${kd}`) || kd.endsWith(`.${fd}`);
  });
}

/** Author of the automatic "not picked up" complaints (support-agent/pickup-watch.ts); its ticket notes are not emailed to the customer. */
export const PICKUP_BOT = "system:pickup-watch";
/** Author of the mails made from the customer's NDR buttons (ndr/courier-mail.ts); its ticket notes are not emailed either. */
export const NDR_BOT = "system:ndr";
/** Author of the mails for cancellations the partner did not do by API (support-agent/cancel-mail.ts); bell only as well. */
export const CANCEL_BOT = "system:cancel";
export const PICKUP_WATCH_HOURS = 8;

export type AgentMode = "approve" | "auto";
/**
 * How the automatic mails to courier partners leave (owner 2026-12-29: Velocity and QuickPost asked for one mail a day):
 *   hold    nothing leaves by itself; every issue is recorded and waits (status "held")
 *   digest  one mail per partner per day with everything still open (support-agent/digest.ts)
 *   each    one mail per issue at once, as before 2026-12-29
 * A mail a person sends by pressing Send always leaves.
 */
export type PartnerMails = "hold" | "digest" | "each";
/** Cannot wait for the next daily mail: the rider may collect a cancelled parcel, QuickPost takes weight disputes for 24 hours only. */
export const urgentIssue = (issue: string | null | undefined, provider: string) => issue === "cancel_request" || (issue === "weight_dispute" && provider.startsWith("quickpost"));
/** Does an automatic mail about this issue have to wait? */
export const mailWaits = (s: Pick<AgentSettings, "partnerMails" | "urgentMails">, issue: string | null | undefined, provider: string) =>
  s.partnerMails === "hold" || (s.partnerMails === "digest" && !(s.urgentMails && urgentIssue(issue, provider)));
export const HELD_NOTE: Record<PartnerMails, string> = { hold: "Mails to courier partners are paused: this one is saved and waits", digest: "Waits for the next daily mail to this partner", each: "" };
export type AgentSettings = {
  /** Agent reads new tickets and drafts replies / partner mails. */
  enabled: boolean;
  /** approve: the owner approves every outbound message. auto: messages go out at once (partner mails still need recipients). */
  mode: AgentMode;
  /** Fallback mailbox while `senderEmail` is not connected (null = the default mailbox). */
  mailboxId: string | null;
  /** The one address every mail to a courier partner goes out from, as soon as it is connected under "Your mailboxes". */
  senderEmail: string;
  /** The email our account is registered with at each partner ({ velocity: "x@gmail.com" }): written in every mail to them. */
  accountEmails: Record<string, string>;
  /** Our account name or customer ID at each partner ({ delhivery_b2b: "..." }): written in every mail to them (empty = left out). */
  customerIds: Record<string, string>;
  /** Hours to wait for a partner reply before a follow-up; follow-ups stop after maxFollowUps. */
  followUpHours: number;
  maxFollowUps: number;
  /** Signature under partner mails. */
  signature: string;
  /** The AI reply to the customer is posted on the ticket at once (in any mode); partner mails still follow `mode`. */
  customerAutoReply: boolean;
  /** When the AI cannot answer (agent off, no key, Claude busy) the customer still gets a formal "we received your ticket" reply at once. */
  instantAck: boolean;
  /** Facts about Vishwaship the AI may use in its answers (owner-editable). */
  knowledge: string;
  /** Who gets "new ticket" emails and the 9 AM pending-tickets email (empty = staff who can answer tickets). */
  teamEmails: string[];
  /** The owner's own addresses: in CC of every mail to a courier partner and of the customer's ticket received / solved mails. */
  copyEmails: string[];
  /** Also CC them on every single reply mail to a customer (many a day: each copy counts in the email provider's daily limit). */
  copyReplies: boolean;
  /** The owner: "talk to this customer yourself" mails with Call, WhatsApp and Chat buttons (server/owner-call.ts). Empty = off. */
  ownerCallEmails: string[];
  /** 9 AM IST: bell alert + email listing the tickets still pending. */
  dailyDigest: boolean;
  /** Carry every ticket to closed: check quiet tickets, chase the customer / courier, mark solved, close (support-agent/carry.ts). */
  carry: boolean;
  /** A booking without a pickup scan after 8 hours is raised with the courier partner by itself (support-agent/pickup-watch.ts). */
  pickupWatch: boolean;
  partnerMails: PartnerMails;
  /** Time of the daily mail, IST ("09:30"). */
  digestAt: string;
  /** When the daily mail was switched on: the first one goes at the next digestAt after it, never the moment the switch is pressed. */
  digestSince?: string | null;
  /** With the daily mail: urgentIssue() cases still go at once on their own. */
  urgentMails: boolean;
};

/** Starting knowledge for the AI (Admin → Support Agent → Settings can change it). Only what is true of Vishwaship today. */
export const DEFAULT_KNOWLEDGE = `Vishwaship (vishwaship.in) is an Indian shipping platform for businesses: customers book B2C parcels and B2B (LTL) shipments with many couriers (Delhivery, Blue Dart, Xpressbees, Ekart, DTDC and others) from one panel, compare rates, print labels, schedule pickups and track everything in one place.
Wallet: shipping charges are paid from the prepaid Vishwaship wallet. Customers recharge online (payment gateway) or by manual UPI / bank transfer with the payment screenshot (Billing → Recharge); manual recharges are credited after our team verifies the payment.
KYC: a business must complete KYC before shipping; our team reviews the documents and the customer is told when it is approved.
COD remittance: COD collected by the courier is paid to the customer's bank account twice a week, on Wednesday and Saturday: the next Wednesday / Saturday after delivery, once the courier has paid that COD to Vishwaship. Early COD (a faster payout) cannot be requested from the portal; Vishwaship offers it only to a few accounts it selects itself, so do not offer or promise it. Any negative wallet balance is recovered from the next COD payout. The customer's COD page shows upcoming and paid remittances with Excel statements.
Weight discrepancy: if the courier's measured weight is higher than the booked weight, the customer is informed by alert and email and sees it under Tools → Weight Discrepancy. The courier takes this amount at once, so the extra freight plus GST is debited from the wallet at once. If the courier weight is wrong, the customer can press Raise dispute there with clear photos of the packed box on a weighing scale and with its dimensions, before the date and time shown there (normally 7 days, for some couriers only about a day). The dispute is sent to the courier; if the courier accepts it, the full amount is refunded to the wallet, otherwise it stays debited. For freight-on-delivery (FoD) shipments the receiver pays and the wallet is not charged.
NDR (failed delivery attempt): the customer chooses Re-attempt (with corrected phone / address if needed) or Return to origin in the NDR section; we pass it to the courier.
Tracking: every shipment can be tracked at vishwaship.in/track with the AWB number.
Support: customers raise tickets in Support; replies appear on the ticket and by email.`;

export const AGENT_DEFAULTS: AgentSettings = {
  enabled: false, mode: "approve", mailboxId: null, senderEmail: "", accountEmails: {}, customerIds: {}, followUpHours: 24, maxFollowUps: 3,
  signature: "Regards,\nEscalations Team\nVishwaship",
  customerAutoReply: true, instantAck: true, knowledge: DEFAULT_KNOWLEDGE, teamEmails: [], copyEmails: [], copyReplies: false, ownerCallEmails: ["penvishecoproducts@gmail.com"], dailyDigest: true, carry: false, pickupWatch: true, partnerMails: "hold", digestAt: "09:30", urgentMails: false,
};

/** The owner's copies for one mail, without the addresses already on it. */
export function ownerCopies(s: Pick<AgentSettings, "copyEmails">, already: Array<string | null | undefined>): string[] {
  const on = new Set(already.filter(Boolean).map((e) => e!.trim().toLowerCase()));
  return parseEmails(s.copyEmails).filter((e) => !on.has(e));
}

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
