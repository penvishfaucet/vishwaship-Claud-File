import { formatINR } from "@/lib/money";
import { ISSUE_KEYS } from "@/lib/support-agent";

/**
 * The daily mails to a courier partner (owner 2026-12-29: one mail per category, so that whoever opens it sees every AWB of
 * that problem): how they look, and how an answer to it is taken apart again.
 * Pure code: no database and no mail server, so the admin preview, the tests and the real mail are always the same.
 */
export type DigestIssue = (typeof ISSUE_KEYS)[number] | "refund";
export type DigestGroup = "cancel" | "pickup" | "delivery" | "delayed" | "rto" | "weight" | "refund" | "other";

/** One mail each, at most once a day; a category with nothing open sends none. */
export type DigestCategory = "pickup" | "delivery" | "rto" | "other";
export const DIGEST_CATEGORIES: Array<{ key: DigestCategory; title: string }> = [
  { key: "pickup", title: "Pickup issues" }, { key: "delivery", title: "Delivery issues" }, { key: "rto", title: "RTO issues" }, { key: "other", title: "Other issues" },
];

/** The sections, most urgent first: what is lost first when nobody acts today comes first. */
export const DIGEST_GROUPS: Array<{ key: DigestGroup; title: string; mail: DigestCategory }> = [
  { key: "cancel", title: "Cancel before pickup", mail: "pickup" },
  { key: "pickup", title: "Pickup not done", mail: "pickup" },
  { key: "delivery", title: "Not delivered / re-attempt", mail: "delivery" },
  { key: "delayed", title: "Delayed in transit", mail: "delivery" },
  { key: "rto", title: "Return to seller (RTO)", mail: "rto" },
  { key: "weight", title: "Weight dispute", mail: "other" },
  { key: "refund", title: "Refund not received", mail: "other" },
  { key: "other", title: "Other", mail: "other" },
];
const GROUP_OF: Record<DigestIssue, DigestGroup> = {
  cancel_request: "cancel", pickup_delayed: "pickup", reattempt: "delivery", fake_attempt: "delivery", delivered_not_received: "delivery",
  in_transit_delayed: "delayed", delivery_delayed: "delayed", lost: "delayed", rto_delayed: "rto", weight_dispute: "weight", refund: "refund",
  damaged: "other", cod_remittance: "other", pod_request: "other", rto_request: "rto", other: "other",
};
export const groupOf = (issue: DigestIssue) => GROUP_OF[issue];
export const categoryOf = (issue: DigestIssue) => DIGEST_GROUPS.find((g) => g.key === GROUP_OF[issue])!.mail;

/** One sentence each. Delivery first: a parcel without scans is to be traced and delivered, never "confirmed as lost" (owner 2026-12-20). */
export const ASK: Record<DigestIssue, string> = {
  cancel_request: "Cancel the order, make sure it is not collected, and refund the shipping charge.",
  pickup_delayed: "Collect the parcel today and share the pickup time.",
  reattempt: "Deliver on the next working day. Call the consignee first. Do not return it (no RTO).",
  fake_attempt: "Deliver on the next working day and share proof of the earlier attempt (call log / GPS).",
  delivered_not_received: "Share the proof of delivery with GPS location, trace the parcel and deliver it.",
  in_transit_delayed: "Move the parcel today and share its location and a delivery date.",
  delivery_delayed: "Deliver within 24 hours or share a firm delivery date.",
  lost: "Trace the parcel, deliver it, and share its location and a delivery date.",
  rto_delayed: "Return the parcel to the seller and share the expected date.",
  weight_dispute: "Reverse the extra weight charge, or share your weight and dimension images.",
  refund: "Refund the full amount to our wallet.",
  damaged: "Investigate and share your report.",
  cod_remittance: "Share the COD remittance date and UTR.",
  pod_request: "Share the proof of delivery (signed copy / photo / OTP record).",
  rto_request: "Start the return to the seller (RTO) and confirm.",
  other: "Check and share the current status.",
};

export type DigestLine = { issue: DigestIssue; problem: string };
export type DigestRow = {
  awb: string; /** Other numbers the partner may answer with: LR, order number. */ aliases: string[]; courier: string; orderNumber: string; orderRef: string | null;
  bookedAt: Date; daysOpen: number; /** Most urgent first; the first one decides the group. */ lines: DigestLine[]; /** New address, phone number, what the customer says. */ detail: string; files: number; theirRef: string | null;
};
export const rowGroup = (r: Pick<DigestRow, "lines">) => groupOf(r.lines[0].issue);

const date = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
const open = (n: number) => (n <= 0 ? "New today" : n === 1 ? "1 day" : `${n} days`);
export const amount = (paise: number) => formatINR(paise);

/** What the row says about one parcel, as plain text: also kept on the complaint as "what we wrote to the partner". */
export function rowText(r: DigestRow) {
  return [
    `AWB ${r.awb} | ${r.courier} | Order ${r.orderNumber}${r.orderRef ? ` (your ref ${r.orderRef})` : ""} of ${date(r.bookedAt)} | Open: ${open(r.daysOpen)}`,
    ...(r.theirRef ? [`  Your ticket: ${r.theirRef}`] : []),
    ...r.lines.flatMap((l) => [`  Problem: ${l.problem}`, `  Please: ${ASK[l.issue]}`]),
    ...(r.detail ? [`  Details: ${r.detail}`] : []),
    ...(r.files ? [`  Attached: ${r.files} file(s) named ${r.awb}-...`] : []),
  ].join("\n");
}

export function groupRows(rows: DigestRow[]) {
  return DIGEST_GROUPS.map((g) => ({ ...g, rows: rows.filter((r) => rowGroup(r) === g.key).sort((a, b) => b.daysOpen - a.daysOpen || a.bookedAt.getTime() - b.bookedAt.getTime()) })).filter((g) => g.rows.length);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const HOW = "One line per AWB in your reply is enough, for example: “<AWB> - picked up today, 4 PM”. Please write the AWB with every answer, so that it reaches the right customer.";

export function digestMail(a: { category: DigestCategory; rows: DigestRow[]; ref: string; now: Date; account?: string | null; signature?: string }) {
  const groups = groupRows(a.rows), n = a.rows.length, day = date(a.now);
  const title = DIGEST_CATEGORIES.find((c) => c.key === a.category)!.title;
  const intro = `These are all our shipments with open ${title.replace("Pickup", "pickup").replace("Delivery", "delivery").replace("Other", "other")} today. Solved ones are already left out. Other kinds of problems come in their own mail.`;
  const count = groups.map((g) => `${g.title}: ${g.rows.length}`);
  const tail = [a.account?.trim(), a.signature?.trim()].filter((x): x is string => !!x);
  const text = [`Ref ${a.ref}`, "Dear Team,", intro, count.join("\n"), HOW,
    ...groups.map((g, i) => `${i + 1}. ${g.title.toUpperCase()} (${g.rows.length})\n\n${g.rows.map(rowText).join("\n\n")}`), ...tail].join("\n\n");
  const cell = "padding:8px 10px;border:1px solid #d5dbe8;vertical-align:top;text-align:left";
  const head = ["AWB", "Order date", "Problem", "What we need", "Open"].map((h) => `<th style="${cell};background:#051C46;color:#ffffff;font-weight:600">${h}</th>`).join("");
  const sub = (s: string) => `<br><span style="color:#55607a;font-size:12px">${s}</span>`;
  const tr = (r: DigestRow) => `<tr><td style="${cell};white-space:nowrap"><b>${esc(r.awb)}</b>${sub(esc(r.courier))}${r.theirRef ? sub(`Your ticket ${esc(r.theirRef)}`) : ""}</td>`
    + `<td style="${cell};white-space:nowrap">${date(r.bookedAt)}${sub(esc(r.orderNumber))}${r.orderRef ? sub(`Your ref ${esc(r.orderRef)}`) : ""}</td>`
    + `<td style="${cell}">${r.lines.map((l) => esc(l.problem)).join("<br>")}${r.detail ? sub(esc(r.detail)) : ""}${r.files ? sub(`${r.files} file(s) attached, named ${esc(r.awb)}-…`) : ""}</td>`
    + `<td style="${cell}">${r.lines.map((l) => esc(ASK[l.issue])).join("<br>")}</td>`
    + `<td style="${cell};white-space:nowrap${r.daysOpen >= 3 ? ";color:#b42318;font-weight:600" : ""}">${open(r.daysOpen)}</td></tr>`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.45;color:#16213a;max-width:980px">`
    + `<p style="color:#55607a;font-size:12px;margin:0 0 12px">Ref ${esc(a.ref)}</p><p>Dear Team,</p><p>${intro}</p><p>${count.map(esc).join("<br>")}</p>`
    + `<p style="background:#f1f4fa;padding:10px 12px">${esc(HOW)}</p>`
    + groups.map((g, i) => `<h3 style="margin:22px 0 8px;font-size:16px;color:#051C46">${i + 1}. ${esc(g.title)} (${g.rows.length})</h3><table cellspacing="0" cellpadding="0" style="border-collapse:collapse;width:100%;font-size:13px"><thead><tr>${head}</tr></thead><tbody>${g.rows.map(tr).join("")}</tbody></table>`).join("")
    + tail.map((t) => `<p>${esc(t).replace(/\n/g, "<br>")}</p>`).join("") + `</div>`;
  return { subject: `Vishwaship ${title}: ${n} shipment${n === 1 ? "" : "s"}, ${day} [${a.ref}]`, text, html };
}

// ------------------------------------------------------------------ what a longer mail said, in one or two lines

const FACT = /^(corrected address|alternate phone number|please deliver on|instructions|correct weight[^:]*|shipper's remarks|proof|details)\s*:\s*(.+)$/i;
/** Never cut away: a phone number, a PIN code, an address. */
const KEEP = /\d{10}|\b\d{6}\b|address|landmark/i;
/** The part of a waiting mail that is only true for this parcel. `free`: written by the AI or a person, so its own sentences count too. */
export function detailOf(body: string, awb: string, free: boolean, drop: string[] = []) {
  const lines = drop.reduce((b, d) => (d.trim() ? b.replace(d.trim(), "") : b), body.replace(/\r\n/g, "\n")).split("\n").map((l) => l.trim()).filter(Boolean);
  const facts = lines.map((l) => FACT.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => `${m[1]}: ${m[2]}`);
  if (facts.length || !free) return facts.join(". ").slice(0, 700);
  const words = lines.filter((l) => !/^(dear|hi|hello|respected)\b.{0,30}$/i.test(l) && !/^(regards|thanks|thank you|warm regards)\b/i.test(l) && !/^[A-Za-z /()]{2,30}:\s/.test(l) && !/^- /.test(l) && !/^this is regarding awb/i.test(l));
  const all = words.join(" ").split(/(?<=[.!?])\s+/).filter((s) => !/^(please|kindly|we request you)\b/i.test(s) || KEEP.test(s.replaceAll(awb, "")));
  let out = "";
  for (const s of all) if ((out + s).length <= 260 || KEEP.test(s.replaceAll(awb, ""))) out += `${out ? " " : ""}${s}`;
  return out.slice(0, 700);
}

// ------------------------------------------------------------------ answers

/** The partner's own words: our mail (from its "Ref VSD-…" line on), quoted lines, the "On … wrote:" line and the signature are cut. */
export function digestAnswer(text: string, ref: string) {
  let lines = text.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ").split("\n");
  const at = lines.findIndex((l) => l.toUpperCase().includes(`REF ${ref}`.toUpperCase()));
  if (at >= 0) lines = lines.slice(0, at);
  const quote = lines.findIndex((l, i) => /^\s*On\b/.test(l) && /^\s*On\b[^]{5,300}\bwrote:/i.test(lines.slice(i, i + 5).join(" ")) || /^-{2,}\s*(original|forwarded) message/i.test(l.trim()) || /^_{10,}$/.test(l.trim()) || (/^\s*\*?From:/i.test(l) && /(sent|date|subject|to)\s*:/i.test(lines.slice(i + 1, i + 5).join("\n"))));
  if (quote >= 0) lines = lines.slice(0, quote);
  return lines.filter((l) => !/^\s*>/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const SIGN = /^\s*(regards|thanks|thank you|thanks and regards|thanks & regards|best regards|warm regards|with regards|--)(?![a-z])/i;
const letters = (s: string) => /[a-z]{2,}/i.test(s.replace(/\b(awb|lr|no|number|order|and|also|or|id)\b/gi, ""));

/**
 * One answer mail → what it says about each AWB. Only words that stand next to an AWB count: a sentence without a number
 * belongs to the AWB(s) above it, and an AWB nobody said anything about stays open. Never a guess: `rest` is for a person.
 */
export function splitReply(answer: string, rows: Array<{ awb: string; aliases?: string[] }>): { parts: Array<{ awb: string; text: string }>; rest: string } {
  const names = rows.flatMap((r) => [r.awb, ...(r.aliases ?? [])].filter((x) => x && x.length >= 5).map((x) => ({ awb: r.awb, x }))).sort((a, b) => b.x.length - a.x.length);
  const find = (line: string) => {
    const hits: Array<{ awb: string; from: number; to: number }> = [];
    for (const { awb, x } of names) {
      const re = new RegExp(`(?<![A-Z0-9])${x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Z0-9])`, "gi");
      for (const m of line.matchAll(re)) if (!hits.some((h) => m.index < h.to && m.index + x.length > h.from)) hits.push({ awb, from: m.index, to: m.index + x.length });
    }
    return hits.sort((a, b) => a.from - b.from);
  };
  const said = new Map<string, string[]>(), add = (awb: string, t: string) => { const l = said.get(awb) ?? []; if (!l.includes(t)) l.push(t); said.set(awb, l); };
  const intro: string[] = [];
  let bare: string[] = [], current: string[] = [], alone = false;
  for (const raw of answer.split("\n")) {
    const line = raw.trim();
    // after an empty line a new paragraph is a remark about everything; only a number that stands alone waits for its words
    if (!line) { if (!alone) current = []; continue; }
    if (SIGN.test(line) && !find(line).length) { if (said.size || bare.length || intro.length) break; continue; }
    const hits = find(line);
    if (!hits.length) {
      if (bare.length) { current = bare; bare = []; alone = true; }
      if (current.length) for (const a of current) add(a, line); else intro.push(line);
      continue;
    }
    const awbs = [...new Set(hits.map((h) => h.awb))];
    let rest = line;
    for (const h of [...hits].reverse()) rest = rest.slice(0, h.from) + " " + rest.slice(h.to);
    if (!letters(rest)) { current = []; bare.push(...awbs.filter((x) => !bare.includes(x))); continue; }
    alone = false; bare = []; // numbers above without a word of their own: nothing was said about them
    const before = line.slice(0, hits[0].from), gaps = hits.slice(1).map((h, i) => line.slice(hits[i].to, h.from));
    if (awbs.length > 1 && !letters(before) && gaps.some(letters)) {
      // "111 delivered, 222 and 333 out for delivery": each stretch of words goes to the numbers right before it
      let wait: string[] = [];
      hits.forEach((h, i) => { wait.push(h.awb); const words = line.slice(h.to, hits[i + 1]?.from ?? line.length); if (letters(words)) { for (const w of wait) add(w, `${w} ${words.trim().replace(/^[\s:,;–-]+|[\s,;]+$/g, "")}`); current = wait; wait = []; } });
      continue;
    }
    for (const x of awbs) add(x, line);
    current = awbs;
  }
  // "All of these are out for delivery:" and then only numbers
  const general = intro.filter((l) => !/^(dear|hi|hello|respected|sir|team|greetings)\b.{0,40}$/i.test(l));
  if (bare.length && !said.size && general.length) for (const x of bare) add(x, general.join("\n"));
  return { parts: [...said].map(([awb, t]) => ({ awb, text: t.join("\n") })), rest: general.join("\n") };
}

/** A helpdesk's own "we received your mail": nothing for a person to do. */
export const isAutoAck = (t: string) => t.length < 900 && /(ticket|request|query|email|mail|case)\b[^.]{0,80}\b(has been|is|was|have been)?\s*(created|received|registered|logged|generated)|auto(matic|mated)?[- ]?(reply|response|generated)|received your (e-?mail|mail|request|query)/i.test(t);
