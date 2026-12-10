import { appUrl } from "./hiring/core";

/**
 * The look of every email the team portal sends: the Vishwaship header with the logo, the brand colours, a button for
 * the main link, a table for "Label: value" lines, and the footer. The joining emails (staff sign-up) also carry the
 * founder's signature. The plain-text copy stays readable on its own.
 */

/** Signs the staff joining emails. */
export const JOINING_SIGNATURE = {
  name: "Tanmay Panchal",
  title: "Founder & CEO",
  company: "Vishwaship Technology Solutions",
  phone: "6398475325",
};

const NAVY = "#051C46", ORANGE = "#E5540C", LINE = "#dbe3ee", SOFT = "#f4f6fa", MUTED = "#4a5a78", LINK = "#0057B8";

/** Words on the button for the main link of each email. Emails not listed here show the link as a button called "Open". */
const BUTTON: Record<string, string> = {
  staff_join_invite: "Fill in my joining form",
  staff_join_submitted: "See my joining form",
  staff_join_changes: "Correct my joining form",
  staff_join_approved: "Set my password",
};
/** A short line above the heading, so the reader knows at a glance what the email is about. */
const KICKER: Record<string, string> = {
  staff_join_invite: "Joining invitation",
  staff_join_submitted: "Joining form received",
  staff_join_changes: "Correction needed",
  staff_join_approved: "Joining approved",
  staff_join_rejected: "Joining form",
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const URL_RE = /https?:\/\/[^\s<>"']+/g;
const isJoining = (key?: string | null) => !!key && key.startsWith("staff_join_");
const phoneShown = (p: string) => `+91 ${p.slice(0, 5)} ${p.slice(5)}`;

function signatureText() {
  const s = JOINING_SIGNATURE;
  return `Warm regards,\n${s.name}\n${s.title}, ${s.company}\nPhone / WhatsApp: ${phoneShown(s.phone)}\n${appUrl().replace(/^https?:\/\//, "")}`;
}

function signatureHtml() {
  const s = JOINING_SIGNATURE;
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;margin:26px 0 0;border-top:1px solid ${LINE}"><tr><td style="padding:18px 0 0">
<p style="margin:0 0 6px;color:${MUTED};font-size:14px">Warm regards,</p>
<p style="margin:0;font-size:17px;font-weight:700;color:${NAVY}">${esc(s.name)}</p>
<p style="margin:2px 0 10px;font-size:14px;color:${MUTED}">${esc(s.title)}, ${esc(s.company)}</p>
<p style="margin:0;font-size:14px"><a href="tel:+91${s.phone}" style="color:${NAVY};text-decoration:none;font-weight:700">&#128222; ${phoneShown(s.phone)}</a>
&nbsp;&nbsp;<a href="https://wa.me/91${s.phone}" style="color:#0b6b3a;text-decoration:none;font-weight:700">WhatsApp</a></p>
</td></tr></table>`;
}

const button = (url: string, label: string) =>
  `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:22px 0"><tr><td bgcolor="${ORANGE}" style="border-radius:999px;background:${ORANGE}">` +
  `<a href="${esc(url)}" style="display:inline-block;padding:14px 28px;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;border-radius:999px">${esc(label)} &rarr;</a></td></tr></table>`;

function detailsTable(rows: Array<[string, string]>) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;margin:4px 0 16px;border:1px solid ${LINE};border-radius:12px;border-collapse:separate;font-size:14px">` +
    rows.map(([k, v], i) => `<tr><td style="padding:10px 14px;color:${MUTED};width:42%;vertical-align:top${i ? `;border-top:1px solid ${LINE}` : ""}">${esc(k)}</td>` +
      `<td style="padding:10px 14px;font-weight:700;color:${NAVY}${i ? `;border-top:1px solid ${LINE}` : ""}">${esc(v)}</td></tr>`).join("") + `</table>`;
}

/** Turns a portal message into the branded email. The first link in the message becomes the button. */
export function teamEmail(m: { subject: string | null; body: string; templateKey?: string | null }): { subject: string; html: string; text: string } {
  const subject = (m.subject ?? "Vishwaship").replace(/[\r\n]+/g, " ").slice(0, 200);
  const joining = isJoining(m.templateKey);
  const text = joining ? `${m.body.trim()}\n\n${signatureText()}` : m.body;
  const mainUrl = m.body.match(URL_RE)?.[0] ?? null;
  const label = (m.templateKey && BUTTON[m.templateKey]) || "Open";
  let buttonDone = false;

  const blocks = m.body.trim().split(/\n{2,}/).map((para) => {
    const lines = para.split("\n");
    // lines of "Label: value" (two or more in a row) become a table
    const out: string[] = [];
    let rows: Array<[string, string]> = [];
    const flush = () => { if (rows.length >= 2) out.push(detailsTable(rows)); else if (rows.length) out.push(`<p style="margin:0 0 14px">${esc(`${rows[0][0]}: ${rows[0][1]}`)}</p>`); rows = []; };
    const textLines: string[] = [];
    const flushText = () => { if (textLines.length) out.push(`<p style="margin:0 0 14px">${textLines.join("<br>")}</p>`); textLines.length = 0; };
    for (const line of lines) {
      const kv = /^([A-Z][A-Za-z ()/]{1,30}): (.+)$/.exec(line);
      if (kv && !URL_RE.test(line)) { flushText(); rows.push([kv[1], kv[2]]); URL_RE.lastIndex = 0; continue; }
      URL_RE.lastIndex = 0;
      flush();
      if (mainUrl && line.includes(mainUrl)) {
        // the sentence keeps its words; the link itself becomes the button below it
        const words = line.replace(mainUrl, "").replace(/[\s:]+$/, "").trim();
        if (words) textLines.push(esc(words));
        flushText();
        if (!buttonDone) { out.push(button(mainUrl, label)); buttonDone = true; }
        continue;
      }
      textLines.push(esc(line).replace(URL_RE, (u) => `<a href="${u}" style="color:${LINK}">${u}</a>`));
    }
    flush(); flushText();
    return out.join("");
  }).join("");

  const fallback = mainUrl ? `<p style="margin:18px 0 0;font-size:12px;color:${MUTED};word-break:break-all">If the button does not open, copy this link into your browser:<br><a href="${esc(mainUrl)}" style="color:${LINK}">${esc(mainUrl)}</a></p>` : "";
  const kicker = m.templateKey && KICKER[m.templateKey];
  const site = appUrl();
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;background:${SOFT};font-family:Roboto,Arial,sans-serif;color:${NAVY}">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${SOFT};padding:24px 12px"><tr><td align="center">
<table role="presentation" width="580" cellspacing="0" cellpadding="0" style="max-width:580px;width:100%;background:#ffffff;border-radius:16px;border:1px solid ${LINE}">
<tr><td bgcolor="${NAVY}" style="padding:18px 26px;background:${NAVY};border-radius:16px 16px 0 0"><img src="${site}/brand/vishwaship-logo-on-dark.png" alt="Vishwaship" height="48" style="height:48px;width:auto;display:block;color:#ffffff;font-size:20px;font-weight:700"></td></tr>
<tr><td bgcolor="${ORANGE}" style="height:4px;line-height:4px;font-size:0;background:${ORANGE}">&nbsp;</td></tr>
<tr><td style="padding:26px 26px 26px;font-size:15px;line-height:1.6">
${kicker ? `<p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:${ORANGE}">${esc(kicker)}</p>` : ""}
<h1 style="margin:0 0 18px;font-size:21px;line-height:1.35;color:${NAVY}">${esc(subject)}</h1>
${blocks}${fallback}${joining ? signatureHtml() : ""}
</td></tr>
<tr><td style="padding:14px 26px;background:${SOFT};border-top:1px solid ${LINE};border-radius:0 0 16px 16px;font-size:12px;color:${MUTED};line-height:1.6">
${esc(JOINING_SIGNATURE.company)} &middot; <a href="${site}" style="color:${LINK}">${site.replace(/^https?:\/\//, "")}</a>${joining ? `<br>You received this because ${esc(JOINING_SIGNATURE.company)} invited you to join the team. The link in it is for you only; please do not forward it.` : ""}
</td></tr>
</table></td></tr></table></body></html>`;
  return { subject, html, text };
}
