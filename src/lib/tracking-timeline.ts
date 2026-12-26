/**
 * Shipment tracking view model (pure; shared by the customer portal, admin and the public tracking pages).
 * Input: stored carrier scans (shipment_events). Output: a milestone stepper (Manifested → In-transit → Out for delivery
 * → Delivered, plus NDR / RTO / cancelled / lost when they happen) and the full scan list, oldest first.
 */
export type ScanInput = { status: string; rawStatus?: string | null; location?: string | null; remark?: string | null; occurredAt: Date | string };
export type Milestone = { key: string; label: string; at: string | null; done: boolean; tone: "ok" | "warn" | "bad" };
export type ReasonBy = "seller" | "buyer" | "courier";
/** `text` = activity + location in one line; `activity` / `location` are the same facts apart. `reason` is set when the scan says why the shipment is held or was not delivered. */
export type ScanLine = { at: string; when: string; text: string; status: string; label?: string; activity?: string; location?: string | null; reason?: { by: ReasonBy; hold: boolean; /** short plain words, e.g. "Receiver refused the parcel" */ label?: string } };

const IST_MS = 5.5 * 3600_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "15 Nov, 04:26am" in India time (same on server and browser, no locale differences). */
export function fmtScanTime(at: Date | string): string {
  const d = new Date(new Date(at).getTime() + IST_MS);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${String(h12).padStart(2, "0")}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`;
}

/** "20 Dec 2026 | 01:50 AM" in India time, for the scan cards. */
export function fmtScanStamp(at: Date | string): string {
  const d = new Date(new Date(at).getTime() + IST_MS);
  const h = d.getUTCHours(), two = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} | ${two(h % 12 === 0 ? 12 : h % 12)}:${two(d.getUTCMinutes())} ${h < 12 ? "AM" : "PM"}`;
}

const DELIVERED = new Set(["delivered", "reverse_delivered"]);
const TRANSIT = new Set(["picked_up", "in_transit", "at_delivery_center", "reverse_in_transit"]);
const RTO = new Set(["rto_initiated", "rto_in_transit", "rto_delivered"]);

const NICE: Record<string, string> = {
  booked: "Manifested", pickup_pending: "Pickup pending", picked_up: "Picked up", in_transit: "In transit", at_delivery_center: "At delivery centre",
  out_for_delivery: "Out for delivery", delivered: "Delivered", ndr: "Delivery attempted", cancelled: "Cancelled", rto_initiated: "RTO initiated",
  rto_in_transit: "RTO in transit", rto_delivered: "Returned to origin", lost: "Under investigation", reverse_in_transit: "Return pickup in transit", reverse_delivered: "Return delivered",
};

/** The courier's own words for a scan (no location), e.g. "Consignee refused to accept". */
export function scanActivity(e: ScanInput, clean: (s: string) => string = (s) => s): string {
  const remark = (e.remark ?? "").trim(), raw = (e.rawStatus ?? "").trim();
  // Delhivery stores "Scan — Instructions"; the instruction is the useful sentence. Others: remark is the longer activity.
  let activity = remark && remark.length >= 4 ? remark : raw.split(" — ").pop()!.trim() || raw;
  if (!activity) activity = NICE[e.status] ?? e.status.replace(/_/g, " ");
  // Courier codes such as CONSIGNEE_UNAVAILABLE / DELIVERED_TO_CUSTOMER read as a sentence: "Consignee unavailable".
  if (/^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(activity)) activity = activity.charAt(0) + activity.slice(1).toLowerCase().replace(/_/g, " ");
  return clean(activity).replace(/\s+/g, " ").trim();
}

/** One readable line per scan: the courier's activity text, then "at <location>" (unless the text already names it). */
export function scanText(e: ScanInput, clean: (s: string) => string = (s) => s): string {
  const activity = scanActivity(e, clean);
  const loc = clean((e.location ?? "").trim()).replace(/\s+/g, " ");
  if (!loc || activity.toLowerCase().includes(loc.toLowerCase())) return activity;
  return `${activity} at ${loc}`;
}

const HOLD_RE = /\b(on[\s-]?hold|hold|held|detained)\b/i;
const EXCEPTION_RE = new RegExp([
  String.raw`\b(on[\s-]?hold|hold|held|detained)\b`, "refus", "reject", "undeliver", "not delivered", "unable to deliver", String.raw`could\s?n.?t (be )?deliver`,
  "not attempted", "fail", "misrout", "mis-rout", "delay", "damag", "shortage", "not available", "unavailable", "not reachable", "unreachable",
  "not contactable", "not responding", "no response", "door lock", "premises closed", "office closed", "shop closed", "reschedul", "future delivery",
  "not ready", String.raw`(otp|code)\b.*cancel`, String.raw`cancel.*\b(otp|code)\b`, String.raw`address (issue|not found|incorrect|incomplete|problem)`, "incomplete address", "wrong address", "out of delivery area",
  String.raw`\boda\b`, "entry restricted", "no entry", "not picked", "out of station", "self collect",
].join("|"), "i");
const SELLER_RE = /shipper|seller|client|consignor|sender|merchant|vendor/i;
const BUYER_RE = /consignee|addressee|customer|receiver|recipient|buyer|refus|reject|not available|unavailable|reachable|contactable|not responding|no response|door|premises|closed|reschedul|future delivery|not ready|\bcod\b|cash|payment|money|address|\botp\b|code verified|out of station|self collect/i;
const NO_REASON = new Set(["delivered", "reverse_delivered", "rto_in_transit", "rto_delivered"]);
const BEFORE_PICKUP = new Set(["booked", "pickup_pending"]);

/**
 * Does this scan say why the shipment is stuck? Read from the courier's own words only (nothing is invented):
 * who the reason sits with — the seller / client (hold asked by the shipper, parcel not ready for pickup), the receiver
 * (refused, not available, payment not ready, address problem) or the courier (misroute, delay, damage…).
 */
export function scanReason(e: ScanInput): { by: ReasonBy; hold: boolean } | null {
  if (NO_REASON.has(e.status)) return null;
  const words = `${e.rawStatus ?? ""} ${e.remark ?? ""}`.replace(/_/g, " ");
  // A failed delivery attempt always carries the courier's reason; a bare "Cancelled" / "Lost" line explains nothing.
  const byStatus = e.status === "ndr" || ((e.status === "cancelled" || e.status === "lost") && (SELLER_RE.test(words) || BUYER_RE.test(words)));
  if (!byStatus && !EXCEPTION_RE.test(words)) return null;
  const hold = HOLD_RE.test(words);
  let by: ReasonBy = "courier";
  if (SELLER_RE.test(words)) by = "seller";
  else if (BEFORE_PICKUP.has(e.status)) by = /not ready|cancel|closed|not available|no response|not responding|reachable/i.test(words) ? "seller" : "courier";
  else if (BUYER_RE.test(words)) by = "buyer";
  return { by, hold };
}

const NOT_GIVEN = /not (shared|provided|given|received|verified|available)|did\s?n.?t|refus\w* to (share|give|provide)|without|fail|wrong|invalid|incorrect/i;
/** Courier wording → the short reason shown to customers; the first match wins, so the specific ones come first. */
const PLAIN: Array<[RegExp, string]> = [
  [/(misrout|mis-rout)/i, "Sent to the wrong hub by the courier"],
  [/code mis-?match/i, "Delivery code (OTP) did not match"],
  [/max(imum)? (delivery )?attempts?/i, "Courier has finished its delivery attempts"],
  [/damag/i, "Parcel reported damaged"],
  [/shortage/i, "Part of the shipment is missing"],
  [/self collect/i, "Receiver will collect it from the courier branch"],
  [/\b(cod|cash|payment|money|amount)\b.*(not ready|not available|unavailable|not arranged)|no cash/i, "Receiver did not have the payment ready"],
  [/out of delivery area|\boda\b/i, "Address is outside the courier's delivery area"],
  [/address/i, "Address problem — wrong or incomplete"],
  [/entry restricted|no entry/i, "Entry not allowed at the delivery address"],
  [/door lock|(premises|office|shop|house).{0,12}(closed|locked)/i, "Receiver's premises were closed"],
  [/not reachable|unreachable|not contactable|not responding|no response|not answer/i, "Receiver could not be contacted"],
  [/out of station|not available|unavailable/i, "Receiver not available"],
  [/not attempted/i, "Delivery not attempted by the courier"],
];

/**
 * The reason in a few plain words ("Receiver refused the parcel", "On hold at the sender's request"). Only says what
 * the courier's words say: when they give no cause, it says the courier gave none. null = show the courier's words.
 */
export function plainReason(e: ScanInput, r: { by: ReasonBy; hold: boolean }): string | null {
  const w = `${e.rawStatus ?? ""} ${e.remark ?? ""}`.replace(/_/g, " ");
  if (BEFORE_PICKUP.has(e.status)) return /not ready/i.test(w) ? "Parcel was not ready for pickup" : /closed/i.test(w) ? "Pickup address was closed" : null;
  const otp = /\botp\b|code verified|verified code/i.test(w), refused = /refus|reject|cancel/i.test(w);
  if (r.by === "seller") {
    if (r.hold) return "On hold at the sender's request";
    return /cancel/i.test(w) ? "Cancelled by the sender" : null;
  }
  const noOtp = otp && NOT_GIVEN.test(w);
  if (noOtp && (!refused || /refus\w* to (share|give|provide)/i.test(w))) return "Receiver did not give the OTP";
  if (r.by === "buyer" && refused) return otp && !noOtp ? "Receiver cancelled (OTP confirmed)" : /cancel/i.test(w) ? "Receiver cancelled the delivery" : "Receiver refused the parcel";
  if (/future delivery|reschedul/i.test(w)) return /consignee|customer|receiver|recipient|buyer|addressee|future delivery/i.test(w) ? "Receiver asked for delivery on another day" : "Delivery rescheduled";
  for (const [re, label] of PLAIN) if (re.test(w)) return label;
  if (r.hold) return /(consignee|customer|receiver|recipient|buyer|addressee).{0,30}(request|instruct|ask)|(request|instruct|ask).{0,30}(consignee|customer|receiver|recipient|buyer|addressee)/i.test(w)
    ? "On hold at the receiver's request" : /delay/i.test(w) ? "Delayed by the courier" : "On hold — courier has not given a reason";
  if (/delay/i.test(w)) return "Delayed by the courier";
  const bare = scanActivity(e).replace(/[^a-z]/gi, "").toLowerCase();
  return e.status === "ndr" && /^(undelivered|notdelivered|ndr|deliveryattempted|deliveryfailed|faileddelivery|attemptfailed|deliveryattemptfailed|shipmentundelivered)$/.test(bare)
    ? "Delivery attempt failed — courier has not given a reason" : null;
}

const PROGRESS = new Set(["picked_up", "out_for_delivery", "delivered", "reverse_delivered"]);
/**
 * The top-of-page summary: the newest scan, and the reason that still applies. The reason is the newest "why" scan
 * with no fresh progress after it (a new out-for-delivery / delivery / pickup clears an older failed attempt).
 * `scans` oldest first, as buildScans returns them.
 */
export function latestUpdate(scans: ScanLine[]): { scan: ScanLine; reason: ScanLine | null } | null {
  if (!scans.length) return null;
  const scan = scans[scans.length - 1];
  let reason: ScanLine | null = null;
  for (let i = scans.length - 1; i >= 0; i--) {
    const x = scans[i];
    if (x.reason) { reason = x; break; }
    if (PROGRESS.has(x.status)) break;
  }
  if (reason && BEFORE_PICKUP.has(reason.status) && !BEFORE_PICKUP.has(scan.status)) reason = null;
  return { scan, reason };
}

const firstAt = (ev: ScanInput[], pred: (s: string) => boolean) => ev.find((e) => pred(e.status));
const lastAt = (ev: ScanInput[], pred: (s: string) => boolean) => [...ev].reverse().find((e) => pred(e.status));
const iso = (e?: ScanInput) => (e ? new Date(e.occurredAt).toISOString() : null);

/**
 * Milestones in the order they happen. A step is "done" when it has its own scan or a later step is done
 * (a carrier that skips the "manifested" scan still shows the step as passed, like the reference design).
 */
export function buildMilestones(events: ScanInput[], current: string, bookedAt?: Date | string | null): Milestone[] {
  const ev = [...events].sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime());
  const has = (s: string) => ev.some((e) => e.status === s) || current === s;
  const steps: Array<{ key: string; label: string; e?: ScanInput; reached: boolean; tone?: Milestone["tone"]; fallbackAt?: string | null }> = [];
  const manifest = firstAt(ev, (s) => s === "booked" || s === "pickup_pending");
  steps.push({ key: "manifested", label: "Manifested", e: manifest, reached: true, fallbackAt: bookedAt ? new Date(bookedAt).toISOString() : null });
  // only the shipment's own status: a scan line with "cancel" in it does not cancel the parcel
  if (current === "cancelled") {
    steps.push({ key: "cancelled", label: "Cancelled", e: lastAt(ev, (s) => s === "cancelled"), reached: true, tone: "bad" });
    return finish(steps);
  }
  const transit = firstAt(ev, (s) => TRANSIT.has(s));
  const ofd = lastAt(ev, (s) => s === "out_for_delivery");
  const ndr = lastAt(ev, (s) => s === "ndr");
  // a return the courier called off (new delivery attempt) shows the normal steps again
  const isRto = RTO.has(current) || (ev.some((e) => RTO.has(e.status)) && !["in_transit", "at_delivery_center", "out_for_delivery", "ndr", "delivered"].includes(current));
  const delivered = firstAt(ev, (s) => DELIVERED.has(s)); // first delivery scan (later "POD uploaded" scans keep the status)
  steps.push({ key: "in_transit", label: "In-transit", e: transit, reached: !!transit || TRANSIT.has(current) });
  if (isRto) {
    if (ofd) steps.push({ key: "out_for_delivery", label: "Out for delivery", e: ofd, reached: true });
    if (ndr) steps.push({ key: "ndr", label: "Delivery attempted", e: ndr, reached: true, tone: "warn" });
    steps.push({ key: "rto_initiated", label: "RTO initiated", e: firstAt(ev, (s) => s === "rto_initiated"), reached: true, tone: "warn" });
    steps.push({ key: "rto_in_transit", label: "RTO in transit", e: firstAt(ev, (s) => s === "rto_in_transit"), reached: has("rto_in_transit") || has("rto_delivered"), tone: "warn" });
    steps.push({ key: "rto_delivered", label: "RTO delivered", e: lastAt(ev, (s) => s === "rto_delivered"), reached: has("rto_delivered"), tone: "warn" });
    return finish(steps);
  }
  // NDR is shown only while it matters: before delivery, or when it happened at all (history stays visible)
  if (ndr && (!ofd || new Date(ndr.occurredAt) < new Date(ofd.occurredAt))) steps.push({ key: "ndr", label: "Delivery attempted", e: ndr, reached: true, tone: "warn" });
  steps.push({ key: "out_for_delivery", label: "Out for delivery", e: ofd, reached: !!ofd || current === "out_for_delivery" });
  if (ndr && ofd && new Date(ndr.occurredAt) >= new Date(ofd.occurredAt)) steps.push({ key: "ndr", label: "Delivery attempted", e: ndr, reached: true, tone: "warn" });
  if (current === "lost" || has("lost")) steps.push({ key: "lost", label: "Under investigation", e: lastAt(ev, (s) => s === "lost"), reached: true, tone: "bad" });
  else steps.push({ key: "delivered", label: "Delivered", e: delivered, reached: !!delivered || DELIVERED.has(current) });
  return finish(steps);
}

function finish(steps: Array<{ key: string; label: string; e?: ScanInput; reached: boolean; tone?: Milestone["tone"]; fallbackAt?: string | null }>): Milestone[] {
  let laterDone = false;
  const out: Milestone[] = [];
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i];
    const done = s.reached || !!s.e || laterDone;
    if (done) laterDone = true;
    out.unshift({ key: s.key, label: s.label, at: iso(s.e) ?? (s.key === "manifested" ? s.fallbackAt ?? null : null), done, tone: s.tone ?? "ok" });
  }
  return out;
}

/** Order of the steps, for scans the courier gave the same time. */
const STEP = ["booked", "pickup_pending", "picked_up", "in_transit", "reverse_in_transit", "at_delivery_center", "out_for_delivery", "ndr", "rto_initiated", "rto_in_transit", "delivered", "reverse_delivered", "rto_delivered", "cancelled", "lost"];

/**
 * Scans as they should be read, oldest first: the same scan stored twice (read differently before and after a fix) counts
 * once, and a scan text we do not know (stored as "booked") keeps the step the parcel had reached. "Booked" after
 * "Out for delivery" is never shown.
 */
export function readScans<T extends ScanInput>(events: T[]): T[] {
  const t = (e: T) => new Date(e.occurredAt).getTime(), step = (e: T) => STEP.indexOf(e.status);
  const one = new Map<string, T>();
  for (const e of events) {
    const k = `${t(e)}|${(e.rawStatus ?? e.status).trim().toLowerCase()}|${(e.remark ?? "").trim().toLowerCase()}|${e.rawStatus ? "" : e.location ?? ""}`;
    const had = one.get(k);
    if (!had || step(e) > step(had)) one.set(k, had ? { ...e, location: e.location ?? had.location } : e);
  }
  let at = "booked";
  return [...one.values()].sort((a, b) => t(a) - t(b) || step(a) - step(b)).map((e) => {
    if (e.status !== "booked") { at = e.status; return e; }
    return at === "booked" || at === "pickup_pending" ? e : { ...e, status: at };
  });
}

/** Every scan, oldest first, as display lines. `clean` hides internal partner names for customers. */
export function buildScans(events: ScanInput[], clean?: (s: string) => string): ScanLine[] {
  return readScans(events)
    .map((e) => {
      const loc = (clean ?? ((x: string) => x))((e.location ?? "").trim()).replace(/\s+/g, " ");
      const r = scanReason(e), label = r && plainReason(e, r);
      const reason = r && { ...r, ...(label ? { label } : {}) };
      return {
        at: new Date(e.occurredAt).toISOString(), when: fmtScanTime(e.occurredAt), text: scanText(e, clean), status: e.status,
        label: NICE[e.status] ?? e.status.replace(/_/g, " "), activity: scanActivity(e, clean), location: loc || null, ...(reason ? { reason } : {}),
      };
    });
}

/** Public pages: also mask mobile numbers a courier may put in a scan remark (delivery executive, receiver). */
const PHONE = new RegExp(String.raw`(?:\+91[-\s]?)?\b[6-9]\d{9}\b`, "g");
export const maskPhones = (t: string) => t.replace(PHONE, "••••••••••");

/**
 * How the courier proved the delivery, read from its own words (scan text / POD reply): "otp" when the buyer's OTP was
 * verified, "pod" when a POD (signed copy / photo / e-POD) was taken or uploaded. null = the courier did not say.
 * OTP wins when both appear on the delivery scan ("OTP verified … POD uploaded" still means OTP-based delivery).
 */
export function deliveryModeFromText(...texts: Array<string | null | undefined>): "otp" | "pod" | null {
  const t = texts.filter(Boolean).join(" ").toLowerCase();
  if (!t) return null;
  if (/\botp\b|one[\s-]?time[\s-]?password/.test(t)) return "otp";
  if (/\be-?pod\b|\bpod\b|proof of delivery|signature|signed|lm[_\s]?pod/.test(t)) return "pod";
  return null;
}

/** Delivery mode from a shipment's scans: only scans at / after the first delivery scan count. */
export function deliveryModeFromScans(events: ScanInput[]): "otp" | "pod" | null {
  const ev = [...events].sort((a, b) => new Date(a.occurredAt).getTime() - new Date(b.occurredAt).getTime());
  const i = ev.findIndex((e) => DELIVERED.has(e.status));
  if (i < 0) return null;
  const after = ev.slice(i);
  return deliveryModeFromText(...after.flatMap((e) => [e.rawStatus, e.remark])) ;
}
