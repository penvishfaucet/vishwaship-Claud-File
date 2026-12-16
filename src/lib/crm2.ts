/**
 * Sales360 guided work (CRM 2.0, owner 2026-12-16): pure rules shared by the server and the screens.
 *
 * One lead → one salesperson → one clear next action → full history → conversion.
 * `stage` (lib/sales360.ts) stays the sales step everything else in the CRM uses. `life` is the finer lifecycle
 * derived from it plus the customer's real account (KYC, recharge, shipments); it is stored on the lead only so lists
 * and counters are fast, and is always recomputed from the records. A call that nobody picks up never changes it.
 * Nothing here touches the database. Times are UTC Dates; days and hours are IST.
 */
import { type CrmAppSettings, inBusinessHours } from "./crm-app";

const IST = 5.5 * 3600_000, MIN = 60_000, HOUR = 3600_000, DAY = 86400_000;
const FAR = 8.64e15;

// ---------------- lifecycle ----------------
export const LIVES = [
  { key: "new", label: "New lead", tone: "blue" },
  { key: "contacted", label: "Contacted", tone: "blue" },
  { key: "potential", label: "Potential", tone: "orange" },
  { key: "account_pending", label: "Account creation pending", tone: "orange" },
  { key: "kyc_pending", label: "KYC pending", tone: "orange" },
  { key: "kyc_review", label: "KYC approval pending", tone: "blue" },
  { key: "kyc_fix", label: "KYC correction required", tone: "red" },
  { key: "recharge_pending", label: "Recharge pending", tone: "orange" },
  { key: "first_booking", label: "Recharged – first booking pending", tone: "orange" },
  { key: "active", label: "Active customer", tone: "green" },
  { key: "reactivated", label: "Reactivated", tone: "green" },
  { key: "inactive", label: "Inactive customer", tone: "grey" },
  { key: "review", label: "Cold – review required", tone: "grey" },
  { key: "closed", label: "Closed", tone: "grey" },
] as const;
export type Life = (typeof LIVES)[number]["key"];
export const isLife = (k: unknown): k is Life => LIVES.some((l) => l.key === k);
export const lifeTone = (k: string | null | undefined) => LIVES.find((l) => l.key === k)?.tone ?? "grey";
export const lifeLabel = (k: string | null | undefined, labels?: Partial<Record<string, string>>) => (k && labels?.[k]) || LIVES.find((l) => l.key === k)?.label || "New lead";
/** Steps a manager may set by hand. The others are facts read from the portal and can never be typed in. */
export const MANUAL_LIVES: Life[] = ["contacted", "potential", "account_pending", "review"];

export type LifeInput = {
  stage: string; firstContactAt: Date | null; signupLinkAt: Date | null; reviewAt: Date | null; life: string | null; lifeAt: Date | null;
  account: null | { kyc: string; recharged: boolean; shipments: number; lastShipmentAt: Date | null };
};
/** The lifecycle the records say. Order of events does not matter: every late, repeated or out-of-order event ends here. */
export function deriveLife(x: LifeInput, s: Pick<Crm2Settings, "inactiveDays" | "reactivatedDays">, now = new Date()): Life {
  if (x.stage === "closed") return "closed";
  const a = x.account;
  if (a) {
    if (a.shipments > 0) {
      const last = a.lastShipmentAt?.getTime() ?? 0;
      if (now.getTime() - last > s.inactiveDays * DAY) return "inactive";
      if (x.life === "inactive") return "reactivated";
      if (x.life === "reactivated" && x.lifeAt && now.getTime() - x.lifeAt.getTime() < s.reactivatedDays * DAY) return "reactivated";
      return "active";
    }
    if (a.recharged) return "first_booking";
    if (a.kyc === "approved") return "recharge_pending";
    if (a.kyc === "pending") return "kyc_review";
    if (a.kyc === "changes_requested" || a.kyc === "rejected") return "kyc_fix";
    return "kyc_pending";
  }
  if (x.reviewAt) return "review";
  if (x.signupLinkAt) return "account_pending";
  if (["potential", "interested", "recharge_pending", "converted"].includes(x.stage)) return "potential";
  return x.stage === "new" && !x.firstContactAt ? "new" : "contacted";
}

// ---------------- next actions ----------------
export const NEXT_ACTIONS = [
  { key: "first_contact", label: "Send the WhatsApp introduction, then call" },
  { key: "call", label: "Call the customer" },
  { key: "reattempt", label: "Call again – last call was not connected" },
  { key: "callback", label: "Call back at the time the customer asked" },
  { key: "send_rates", label: "Send the rates and confirm on call" },
  { key: "send_link", label: "Send the registration link" },
  { key: "check_signup", label: "Check if the account is created and help with sign-up" },
  { key: "kyc_help", label: "Help the customer complete KYC" },
  { key: "kyc_fix", label: "Explain the KYC correction and get the right document" },
  { key: "kyc_wait", label: "Wait – Vishwaship is checking the KYC" },
  { key: "recharge_help", label: "Guide the customer through the first recharge" },
  { key: "first_booking", label: "Call and help with the first shipment booking" },
  { key: "decision", label: "Call for the customer's decision" },
  { key: "retention", label: "Check that shipping is going well" },
  { key: "winback", label: "Ask why shipping stopped and help restart" },
  { key: "fix_number", label: "Get the correct mobile number" },
  { key: "review", label: "Manager to review: try again, transfer or close" },
] as const;
export type NextAction = (typeof NEXT_ACTIONS)[number]["key"];
export const isNextAction = (k: unknown): k is NextAction => NEXT_ACTIONS.some((n) => n.key === k);
export const nextActionLabel = (k: string | null | undefined) => NEXT_ACTIONS.find((n) => n.key === k)?.label ?? null;
/** What each lifecycle step needs next. */
export const LIFE_ACTION: Record<Life, NextAction | null> = {
  new: "first_contact", contacted: "call", potential: "decision", account_pending: "check_signup", kyc_pending: "kyc_help", kyc_review: "kyc_wait", kyc_fix: "kyc_fix",
  recharge_pending: "recharge_help", first_booking: "first_booking", active: "retention", reactivated: "retention", inactive: "winback", review: "review", closed: null,
};
/** "What you need to do now", in one plain line. */
export function doNow(l: { life: string | null; nextAction: string | null; nextFollowUpAt: Date | null; nextNote: string | null; waUnread?: number; introDone: boolean }, now = new Date()): { title: string; why: string } {
  const life = (isLife(l.life) ? l.life : "new") as Life;
  if ((l.waUnread ?? 0) > 0) return { title: "Reply to the customer's WhatsApp message", why: "The customer has written and is waiting" };
  if (life === "new" || (!l.introDone && life === "contacted" && !l.nextAction)) return { title: nextActionLabel("first_contact")!, why: "New lead – first contact" };
  if (life === "kyc_review") return { title: nextActionLabel("kyc_wait")!, why: "KYC is submitted. Do not ask the customer for documents again" };
  const key = l.nextAction ?? LIFE_ACTION[life];
  return { title: nextActionLabel(key) ?? nextActionLabel("call")!, why: l.nextNote || (l.nextFollowUpAt && l.nextFollowUpAt < now ? "Follow-up is due" : lifeLabel(life)) };
}

// ---------------- call outcomes ----------------
export type OutcomeDef = {
  key: string; label: string; connected: boolean;
  /** The 5 outcomes Sales360 already counts and reports. */
  core: "info_sent" | "no_answer" | "busy" | "callback" | "wrong_number";
  next: NextAction | null;
  /** Default time of the next action; "auto" = re-attempt rule; "" = the salesperson picks it. */
  when: TimeKey | "auto" | "";
  stage?: "potential" | "interested" | "follow_up" | "closed"; close?: string; quality?: "hot"; tip: string;
};
export const OUTCOMES: readonly OutcomeDef[] = [
  { key: "not_answered", label: "Not Answered", connected: false, core: "no_answer", next: "reattempt", when: "auto", tip: "A re-attempt is added automatically" },
  { key: "busy", label: "Busy", connected: false, core: "busy", next: "reattempt", when: "auto", tip: "A re-attempt is added automatically" },
  { key: "switched_off", label: "Switched Off", connected: false, core: "no_answer", next: "reattempt", when: "auto", tip: "A re-attempt is added automatically" },
  { key: "not_reachable", label: "Not Reachable", connected: false, core: "no_answer", next: "reattempt", when: "auto", tip: "A re-attempt is added automatically" },
  { key: "restricted", label: "Incoming Restricted", connected: false, core: "no_answer", next: "reattempt", when: "auto", tip: "Send a WhatsApp message and try again" },
  { key: "disconnected", label: "Call Disconnected", connected: false, core: "no_answer", next: "reattempt", when: "auto", tip: "A re-attempt is added automatically" },
  { key: "wrong_number", label: "Wrong Number", connected: false, core: "wrong_number", next: null, when: "", tip: "The lead is closed as an invalid number" },
  { key: "invalid_number", label: "Invalid Number", connected: false, core: "wrong_number", next: null, when: "", tip: "The lead is closed as an invalid number" },
  { key: "interested", label: "Interested", connected: true, core: "info_sent", next: "decision", when: "tomorrow_am", stage: "potential", tip: "Moves to Potential. Add the shipping details you know" },
  { key: "highly_interested", label: "Highly Interested", connected: true, core: "info_sent", next: "send_link", when: "2h", stage: "interested", quality: "hot", tip: "Marked Hot. Send the registration link now" },
  { key: "callback", label: "Callback Requested", connected: true, core: "callback", next: "callback", when: "", stage: "follow_up", tip: "Pick the time the customer asked for" },
  { key: "deciding", label: "Decision Pending", connected: true, core: "info_sent", next: "decision", when: "2d", stage: "follow_up", tip: "Pick when to ask for the decision" },
  { key: "link_requested", label: "Registration Link Requested", connected: true, core: "info_sent", next: "check_signup", when: "tomorrow_am", stage: "interested", tip: "Send the link, then check that the account is created" },
  { key: "account_exists", label: "Account Already Created", connected: true, core: "info_sent", next: "check_signup", when: "2h", stage: "interested", tip: "Ask which mobile number the account uses" },
  { key: "kyc_help", label: "KYC Assistance", connected: true, core: "info_sent", next: "kyc_help", when: "tomorrow_am", tip: "Send the KYC steps and check again" },
  { key: "recharge_help", label: "Recharge Assistance", connected: true, core: "info_sent", next: "recharge_help", when: "tomorrow_am", tip: "Send the recharge steps and check again" },
  { key: "booking_help", label: "Booking Assistance", connected: true, core: "info_sent", next: "first_booking", when: "tomorrow_am", tip: "Send the booking steps and check again" },
  { key: "not_interested", label: "Not Interested", connected: true, core: "info_sent", next: null, when: "", stage: "closed", close: "not_interested", tip: "The lead is closed. Write the reason" },
  { key: "not_relevant", label: "Not Relevant", connected: true, core: "info_sent", next: null, when: "", stage: "closed", close: "junk", tip: "Closed as Junk. A manager can restore it" },
  { key: "dnc", label: "Do Not Contact", connected: true, core: "info_sent", next: null, when: "", stage: "closed", close: "dnc", tip: "No more sales calls or messages to this person" },
];
export const outcomeOf = (k: unknown) => OUTCOMES.find((o) => o.key === k);
/** Labels of every outcome ever stored (these, the 12 of the CRM app and the 5 of Sales360). */
const OLD_RESULT: Record<string, string> = { connected: "Connected", info_sent: "Connected", no_answer: "Not Answered", rates: "Rates Requested", demo: "Demo Requested", account: "Account Created", other: "Other" };
export const resultLabel = (k: string | null | undefined) => (k ? outcomeOf(k)?.label ?? OLD_RESULT[k] ?? k.replace(/_/g, " ") : "");
/** Stored results that mean "nobody picked up", per list. `no_answer` is the older name of not_answered. */
export const RESULT_GROUP: Record<string, string[]> = {
  not_answered: ["not_answered", "no_answer", "disconnected"], busy: ["busy"], switched_off: ["switched_off"], not_reachable: ["not_reachable", "restricted"],
};

/** "What did the customer say?" → next action, time and a ready remark. */
export const SAID: ReadonlyArray<{ key: string; label: string; next: NextAction; when: TimeKey; remark: string }> = [
  { key: "call_later", label: "Call me later", next: "callback", when: "2h", remark: "Customer asked to call later" },
  { key: "call_tomorrow", label: "Call tomorrow", next: "callback", when: "tomorrow_am", remark: "Customer asked to call tomorrow" },
  { key: "send_rates", label: "Send rates", next: "send_rates", when: "2h", remark: "Customer asked for rates" },
  { key: "send_link", label: "Send registration link", next: "check_signup", when: "tomorrow_am", remark: "Customer asked for the registration link" },
  { key: "will_create", label: "Will create account", next: "check_signup", when: "tomorrow_am", remark: "Customer will create the account" },
  { key: "will_kyc", label: "Will complete KYC", next: "kyc_help", when: "tomorrow_am", remark: "Customer will complete KYC" },
  { key: "will_recharge", label: "Will recharge tomorrow", next: "recharge_help", when: "tomorrow_pm", remark: "Customer will recharge tomorrow" },
  { key: "will_book", label: "Will book a shipment", next: "first_booking", when: "tomorrow_am", remark: "Customer will book the first shipment" },
  { key: "need_time", label: "Needs time to decide", next: "decision", when: "2d", remark: "Customer needs time to decide" },
  { key: "comparing", label: "Comparing rates", next: "decision", when: "tomorrow_pm", remark: "Customer is comparing our rates with another courier" },
];
export const QUICK_REMARKS = ["Discussed rates and services", "Currently using another courier", "Wants COD service", "Wants B2B / cargo rates", "Owner not available, spoke to staff", "Price is high for the customer", "Explained the dashboard", "Asked to message on WhatsApp"];

export const SKIP_REASONS = [
  { key: "not_now", label: "Not the right time to call" }, { key: "in_meeting", label: "I have a meeting now" }, { key: "need_info", label: "I need information first" },
  { key: "waiting_team", label: "Waiting for another team" }, { key: "other", label: "Other" },
] as const;
export const RESCHEDULE_REASONS = [
  { key: "customer_asked", label: "Customer asked for another time" }, { key: "no_response", label: "Customer did not respond" },
  { key: "waiting_team", label: "Waiting for another team" }, { key: "busy_other", label: "Busy with another customer" }, { key: "other", label: "Other" },
] as const;
/** Junk reasons; the ones Sales360 has no own close reason for are kept in the note. */
export const JUNK_REASONS: ReadonlyArray<{ key: string; label: string; close: string }> = [
  { key: "not_interested", label: "Not Interested", close: "not_interested" }, { key: "invalid", label: "Invalid Number", close: "invalid" }, { key: "duplicate", label: "Duplicate", close: "duplicate" },
  { key: "spam", label: "Spam", close: "junk" }, { key: "irrelevant", label: "Irrelevant Business", close: "junk" }, { key: "fake", label: "Fake Enquiry", close: "junk" }, { key: "other", label: "Other", close: "other" },
];

// ---------------- first contact (WhatsApp introduction) ----------------
/** opened = only the chat was opened · confirmed = the salesperson says it was sent · verified = through WhatsApp's API · exception = could not be sent. */
export const INTRO_LABEL: Record<string, string> = { opened: "WhatsApp opened – not confirmed", confirmed: "Sent – confirmed by salesperson", verified: "Verified by WhatsApp", exception: "Not possible – reason saved", earlier: "Messaged earlier" };
export const INTRO_EXCEPTIONS = [{ key: "no_whatsapp", label: "No WhatsApp on this number" }, { key: "opted_out", label: "Customer does not want WhatsApp" }, { key: "other", label: "Other reason" }] as const;
export function introState(l: { introState: string | null; firstMessagedAt: Date | null; lastWaOutAt: Date | null; lastWaInAt: Date | null; waSteps: number }): string | null {
  if (l.lastWaOutAt || l.lastWaInAt) return "verified";
  if (l.introState === "confirmed" || l.introState === "exception") return l.introState;
  if (l.waSteps > 0) return "earlier";
  return l.introState ?? (l.firstMessagedAt ? "earlier" : null);
}
export const introDone = (s: string | null) => !!s && s !== "opened";

// ---------------- messages ----------------
export const MESSAGE_KINDS = [
  { key: "intro", label: "Introduction" }, { key: "signup", label: "Registration link" }, { key: "kyc", label: "KYC instructions" },
  { key: "recharge", label: "Recharge instructions" }, { key: "booking", label: "First booking help" }, { key: "winback", label: "Restart shipping" },
] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number]["key"];
export const MESSAGE_VARS = ["customer_name", "salesperson_name", "business_name", "registration_link", "rate_calculator_link", "account_manager_number"] as const;
export const DEFAULT_MESSAGES: Record<MessageKind, string> = {
  intro: "Hello {customer_name} 👋\n\nThis is {salesperson_name} from Vishwaship Logistics 🚚 I am your assigned account manager.\n\nI would like to understand your shipping requirements and help you with our services. I will call you shortly 📞",
  signup: "Hello {customer_name} 👋\n\nPlease create your free Vishwaship account here:\n👉 {registration_link}\n\nIt takes about 2 minutes. If you need any help, simply reply to this message 🙏\n\n{salesperson_name}, Vishwaship Logistics",
  kyc: "Hello {customer_name} 👋\n\nYour Vishwaship account is ready ✅ The next step is KYC:\n\n1️⃣ Sign in to your Vishwaship account\n2️⃣ Open the KYC page\n3️⃣ Upload clear photos of the requested documents\n\nFor your safety, please upload documents only inside your account. Reply here if you need help 🙏",
  recharge: "Hello {customer_name} 👋\n\nYour KYC is approved and your account is active 🎉\n\nTo start shipping, please recharge your wallet:\n1️⃣ Sign in to your Vishwaship account\n2️⃣ Open Recharge and enter the amount\n3️⃣ Complete the payment\n\nI can guide you on a call if you wish 📞\n\n{salesperson_name}, Vishwaship Logistics",
  booking: "Hello {customer_name} 👋\n\nThank you for recharging your Vishwaship wallet 🎉 You can now book your first shipment:\n\n1️⃣ Create an order\n2️⃣ Compare the courier rates\n3️⃣ Choose a courier and book\n4️⃣ Print the label and keep the parcel ready for pickup 📦\n\nI can help you book the first one on a call 📞",
  winback: "Hello {customer_name} 👋\n\nThis is {salesperson_name} from Vishwaship Logistics. We noticed that you have not booked a shipment recently.\n\nIs there anything we can improve for you: rates, pickup or delivery? Please let me know and I will personally help 🙏",
};
export function fillVars(t: string, v: Partial<Record<(typeof MESSAGE_VARS)[number], string>>) {
  const out = t.replace(/\{(\w+)\}/g, (m, k: string) => ((MESSAGE_VARS as readonly string[]).includes(k) ? v[k as keyof typeof v] ?? "" : m));
  return out.replace(/[ \t]+([,.!])/g, "$1").replace(/[ \t]{2,}/g, " ").trim();
}

// ---------------- times ----------------
export const TIME_PRESETS = [
  { key: "1h", label: "After 1 hour" }, { key: "2h", label: "After 2 hours" }, { key: "evening", label: "Today evening" }, { key: "tomorrow_am", label: "Tomorrow morning" },
  { key: "tomorrow_pm", label: "Tomorrow afternoon" }, { key: "2d", label: "After 2 days" },
] as const;
export type TimeKey = (typeof TIME_PRESETS)[number]["key"];
export type WorkHours = Pick<CrmAppSettings, "workStart" | "workEnd" | "workDays" | "holidays">;
type Clock = Pick<Crm2Settings, "morning" | "afternoon" | "evening">;
const minOf = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const dayStart = (at: Date, plus = 0) => Math.floor((at.getTime() + IST) / DAY) * DAY - IST + plus * DAY;
export const istDayStart = (at = new Date(), plus = 0) => new Date(dayStart(at, plus));
export const istDayKey = (at = new Date()) => new Date(at.getTime() + IST).toISOString().slice(0, 10);
const isWorkday = (at: Date, h: WorkHours) => h.workDays.includes(new Date(at.getTime() + IST).getUTCDay()) && !h.holidays.includes(istDayKey(at));
/** A clock time on the first working day that is at least `plus` days after `now`. */
function workdayAt(now: Date, plus: number, clock: string, h: WorkHours) {
  let d = plus;
  for (let i = 0; i < 60 && !isWorkday(new Date(dayStart(now, d) + 12 * HOUR), h); i++) d++;
  return new Date(dayStart(now, d) + minOf(clock) * MIN);
}
/** Moves a time into working hours: kept when inside them, else the next working morning. */
export function intoWorkingHours(at: Date, h: WorkHours, c: Clock) {
  if (inBusinessHours(at, h)) return at;
  const open = dayStart(at) + minOf(h.workStart) * MIN;
  if (isWorkday(at, h) && at.getTime() < open) return new Date(open);
  return workdayAt(at, 1, c.morning, h);
}
/** One-tap time. A time outside the working hours goes to the next working morning. */
export function presetAt(key: string, h: WorkHours, c: Clock, now = new Date()): Date | null {
  switch (key) {
    case "1h": return intoWorkingHours(new Date(now.getTime() + HOUR), h, c);
    case "2h": return intoWorkingHours(new Date(now.getTime() + 2 * HOUR), h, c);
    case "evening": { const e = new Date(dayStart(now) + minOf(c.evening) * MIN); return e.getTime() - now.getTime() > 15 * MIN && isWorkday(now, h) ? e : workdayAt(now, 1, c.morning, h); }
    case "tomorrow_am": return workdayAt(now, 1, c.morning, h);
    case "tomorrow_pm": return workdayAt(now, 1, c.afternoon, h);
    case "2d": return workdayAt(now, 2, c.morning, h);
    default: return null;
  }
}
/** When to call again after a call that did not connect. */
export function reattemptAt(result: string, s: Crm2Settings, h: WorkHours, now = new Date()): Date {
  const r = s.reattempt[result] ?? s.reattempt.not_answered;
  return r.hours > 0 ? intoWorkingHours(new Date(now.getTime() + r.hours * HOUR), h, s) : workdayAt(now, 1, s.morning, h);
}

// ---------------- settings ----------------
/** Order of the daily queue. */
export const QUEUE = [
  { key: "reply", label: "Customer replied on WhatsApp", short: "Replies" }, { key: "overdue", label: "Overdue follow-ups", short: "Overdue" },
  { key: "due_now", label: "Follow-ups due now", short: "Follow-ups" }, { key: "high", label: "High-priority leads", short: "High priority" },
  { key: "new", label: "New leads", short: "New leads" }, { key: "reattempt", label: "Re-attempt calls due", short: "Re-attempts" },
  { key: "no_next", label: "Leads without a next action", short: "No next action" },
  { key: "account", label: "Account creation", short: "Account creation" }, { key: "kyc", label: "KYC", short: "KYC" }, { key: "recharge", label: "Recharge", short: "Recharge" },
  { key: "booking", label: "First booking", short: "First booking" }, { key: "retention", label: "Retention", short: "Retention" },
] as const;
export type QueueKey = (typeof QUEUE)[number]["key"];
export const queueLabel = (k: string) => QUEUE.find((q) => q.key === k)?.label ?? k;
/** Start Work → by category. */
export const WORK_CATEGORIES = [
  { key: "all", label: "All work" }, { key: "new", label: "New Leads" }, { key: "reattempt", label: "Re-attempt Calls" }, { key: "followups", label: "Today's Follow-ups" },
  { key: "potential", label: "Potential Customers" }, { key: "account", label: "Account Creation Pending" }, { key: "kyc", label: "KYC Pending" }, { key: "recharge", label: "Recharge Pending" },
  { key: "booking", label: "First Booking Pending" }, { key: "retention", label: "Retention" },
] as const;
export type WorkCategory = (typeof WORK_CATEGORIES)[number]["key"];
export const isWorkCategory = (k: unknown): k is WorkCategory => WORK_CATEGORIES.some((c) => c.key === k);

export type Crm2Settings = {
  /** A lead nobody has contacted needs the WhatsApp introduction (or a reason) before a call outcome is saved. */
  requireIntro: boolean;
  /** "all" = every outcome needs a remark, "connected" = only calls where we spoke. */
  remarks: "all" | "connected";
  /** Hours until the next try; 0 = next working morning. */
  reattempt: Record<string, { hours: number }>;
  /** Unanswered calls in a row before the lead goes to Review required. */
  maxAttempts: number;
  morning: string; afternoon: string; evening: string;
  queue: QueueKey[];
  inactiveDays: number; reactivatedDays: number;
  /** First check on an active customer after N days. */
  activeCheckDays: number;
  retention: boolean;
  messages: Record<MessageKind, string>;
  labels: Record<string, string>;
  alerts: { unassignedMinutes: number; kycHours: number; rechargeHours: number; bookingHours: number; skipsPerDay: number; overduePerPerson: number };
};
export const CRM2_KEY = "sales360_flow_settings";
export const DEFAULT_CRM2: Crm2Settings = {
  requireIntro: true, remarks: "connected",
  reattempt: { not_answered: { hours: 3 }, busy: { hours: 1 }, switched_off: { hours: 0 }, not_reachable: { hours: 0 }, restricted: { hours: 0 }, disconnected: { hours: 1 } },
  maxAttempts: 5, morning: "11:00", afternoon: "15:00", evening: "17:30", queue: QUEUE.map((q) => q.key),
  inactiveDays: 15, reactivatedDays: 30, activeCheckDays: 7, retention: true,
  messages: DEFAULT_MESSAGES, labels: {},
  alerts: { unassignedMinutes: 30, kycHours: 24, rechargeHours: 24, bookingHours: 24, skipsPerDay: 10, overduePerPerson: 10 },
};
const int = (v: unknown, lo: number, hi: number, d: number) => { const n = Math.round(Number(v)); return v != null && v !== "" && Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
const clockOf = (v: unknown, d: string) => (typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : d);
const obj = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? v : {}) as Record<string, unknown>;
export function cleanCrm2(v: unknown): Crm2Settings {
  const o = obj(v), D = DEFAULT_CRM2, re = obj(o.reattempt), ms = obj(o.messages), lb = obj(o.labels), al = obj(o.alerts);
  const known = QUEUE.map((q) => q.key) as QueueKey[];
  const q = Array.isArray(o.queue) ? ([...new Set(o.queue)].filter((k) => known.includes(k as QueueKey)) as QueueKey[]) : [];
  return {
    requireIntro: o.requireIntro !== false, remarks: o.remarks === "all" ? "all" : "connected",
    reattempt: Object.fromEntries(Object.entries(D.reattempt).map(([k, d]) => [k, { hours: int(obj(re[k]).hours, 0, 72, d.hours) }])),
    maxAttempts: int(o.maxAttempts, 2, 20, D.maxAttempts),
    morning: clockOf(o.morning, D.morning), afternoon: clockOf(o.afternoon, D.afternoon), evening: clockOf(o.evening, D.evening),
    queue: [...q, ...known.filter((k) => !q.includes(k))],
    inactiveDays: int(o.inactiveDays, 3, 180, D.inactiveDays), reactivatedDays: int(o.reactivatedDays, 1, 180, D.reactivatedDays), activeCheckDays: int(o.activeCheckDays, 1, 90, D.activeCheckDays),
    retention: o.retention !== false,
    messages: Object.fromEntries(MESSAGE_KINDS.map(({ key }) => [key, typeof ms[key] === "string" && (ms[key] as string).trim().length >= 10 ? (ms[key] as string).trim().slice(0, 1500) : D.messages[key]])) as Record<MessageKind, string>,
    labels: Object.fromEntries(LIVES.flatMap(({ key, label }) => { const t = typeof lb[key] === "string" ? (lb[key] as string).trim().slice(0, 40) : ""; return t && t !== label ? [[key, t]] : []; })),
    alerts: {
      unassignedMinutes: int(al.unassignedMinutes, 5, 2880, D.alerts.unassignedMinutes), kycHours: int(al.kycHours, 1, 720, D.alerts.kycHours), rechargeHours: int(al.rechargeHours, 1, 720, D.alerts.rechargeHours),
      bookingHours: int(al.bookingHours, 1, 720, D.alerts.bookingHours), skipsPerDay: int(al.skipsPerDay, 1, 200, D.alerts.skipsPerDay), overduePerPerson: int(al.overduePerPerson, 1, 500, D.alerts.overduePerPerson),
    },
  };
}

// ---------------- the daily queue ----------------
export type QueueLead = {
  id: string; stage: string; life: string | null; quality: string; score: number; nextFollowUpAt: Date | null; nextAction: string | null; firstContactAt: Date | null;
  waUnread: number; reviewAt: Date | null; orgId: string | null; createdAt: Date; lastCallResult?: string | null;
};
/** now = work it now · later = planned for later today · null = nothing to do today. */
export type Slot = { when: "now" | "later"; bucket: QueueKey } | null;
const LIFE_BUCKET: Partial<Record<Life, QueueKey>> = { account_pending: "account", kyc_pending: "kyc", kyc_fix: "kyc", recharge_pending: "recharge", first_booking: "booking", inactive: "retention" };
const ACTION_BUCKET: Record<string, QueueKey> = { reattempt: "reattempt", check_signup: "account", kyc_help: "kyc", kyc_fix: "kyc", recharge_help: "recharge", first_booking: "booking", retention: "retention", winback: "retention" };

export function slotOf(l: QueueLead, s: Pick<Crm2Settings, "retention">, now = new Date()): Slot {
  if (l.stage === "closed" || l.lastCallResult === "dnc") return null; // closed, or a customer who asked for no sales calls
  if (l.waUnread > 0) return { when: "now", bucket: "reply" };
  if (l.reviewAt && !l.orgId) return null; // waits for a manager
  const at = l.nextFollowUpAt;
  if (at) {
    const b = ACTION_BUCKET[l.nextAction ?? ""];
    if (b === "retention" && !s.retention) return null;
    if (at.getTime() > now.getTime() + 5 * MIN) return at.getTime() < dayStart(now, 1) ? { when: "later", bucket: b ?? "due_now" } : null;
    if (b === "retention") return { when: "now", bucket: b };
    if (at.getTime() < dayStart(now)) return { when: "now", bucket: "overdue" }; // left from an earlier day
    if (b) return { when: "now", bucket: b };
    return { when: "now", bucket: at.getTime() < now.getTime() - 15 * MIN ? "overdue" : "due_now" };
  }
  if (!l.firstContactAt && !l.orgId) return { when: "now", bucket: "new" };
  const b = LIFE_BUCKET[(isLife(l.life) ? l.life : "new") as Life];
  if (b) return b === "retention" && !s.retention ? null : { when: "now", bucket: b };
  if (l.orgId) return null; // KYC under review, active customers
  return { when: "now", bucket: l.quality === "hot" ? "high" : "no_next" };
}
export function inCategory(l: QueueLead, cat: string) {
  switch (cat) {
    case "new": return !l.firstContactAt && !l.orgId;
    case "reattempt": return l.nextAction === "reattempt";
    case "followups": return !!l.nextFollowUpAt && l.nextAction !== "reattempt";
    case "potential": return l.life === "potential" || l.life === "account_pending";
    case "account": return l.life === "account_pending";
    case "kyc": return l.life === "kyc_pending" || l.life === "kyc_fix";
    case "recharge": return l.life === "recharge_pending";
    case "booking": return l.life === "first_booking";
    case "retention": return l.life === "inactive" || l.life === "active" || l.life === "reactivated";
    default: return true;
  }
}
/** Highest bucket first, then the oldest due time, then the best score, then the oldest lead. */
export function orderQueue<T extends QueueLead>(rows: T[], s: Pick<Crm2Settings, "queue" | "retention">, now = new Date()) {
  const due = (l: QueueLead) => l.nextFollowUpAt?.getTime() ?? FAR;
  return rows.flatMap((l) => { const slot = slotOf(l, s, now); return slot?.when === "now" ? [{ lead: l, bucket: slot.bucket }] : []; })
    .sort((x, y) => s.queue.indexOf(x.bucket) - s.queue.indexOf(y.bucket) || due(x.lead) - due(y.lead) || y.lead.score - x.lead.score || x.lead.createdAt.getTime() - y.lead.createdAt.getTime());
}

/** "Good Morning" by the IST clock. */
export const greeting = (now = new Date()) => { const h = new Date(now.getTime() + IST).getUTCHours(); return h < 12 ? "Good Morning" : h < 17 ? "Good Afternoon" : "Good Evening"; };
export const pad2 = (n: number) => String(n).padStart(2, "0");
