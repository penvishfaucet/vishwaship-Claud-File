import { NextResponse } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { can } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError, parseJson } from "@/server/http";
import { ISSUE_KEYS, parseEmails } from "@/lib/support-agent";
import { handleTicket,
  createComplaint, deleteContact, discardDraft, markRaisedInPanel, pastePartnerReply, saveAgentSettings, saveContact, sendDraft, setEscalationStatus,
} from "@/server/support-agent/agent";
import { saveMailbox, setDefaultMailbox, setMailboxActive, testMailbox } from "@/server/support-agent/mailbox";

const emails = z.union([z.string().max(2000), z.array(z.string().max(200)).max(20)]);
const Body = z.discriminatedUnion("op", [
  // drafts and complaints: tickets.write
  z.object({ op: z.literal("complaint"), awb: z.string().min(4).max(60), issueType: z.enum(ISSUE_KEYS), note: z.string().max(2000).default(""), useAi: z.boolean().default(true) }),
  z.object({ op: z.literal("send"), id: z.string().max(64), to: emails.optional(), cc: emails.optional(), subject: z.string().max(300).optional(), body: z.string().max(8000).optional() }),
  z.object({ op: z.literal("carry_ticket"), id: z.string().max(64) }),
  z.object({ op: z.literal("answer_ticket"), id: z.string().max(64) }),
  z.object({ op: z.literal("discard"), id: z.string().max(64) }),
  z.object({ op: z.literal("escalation_status"), id: z.string().max(64), status: z.enum(["resolved", "closed", "awaiting_reply"]) }),
  z.object({ op: z.literal("panel"), id: z.string().max(64), partnerRef: z.string().max(60).default("") }),
  z.object({ op: z.literal("partner_reply"), id: z.string().max(64), text: z.string().min(3).max(8000) }),
  // settings, mailboxes and recipients: integrations.write
  z.object({ op: z.literal("settings"), enabled: z.boolean(), mode: z.enum(["approve", "auto"]), mailboxId: z.string().max(64).nullable().optional(), senderEmail: z.string().max(160).optional(), accountEmails: z.record(z.string().max(40), z.string().max(160)).optional(), customerIds: z.record(z.string().max(40), z.string().max(80)).optional(), followUpHours: z.number().int().min(4).max(168), maxFollowUps: z.number().int().min(0).max(5), signature: z.string().max(600),
    customerAutoReply: z.boolean().optional(), instantAck: z.boolean().optional(), dailyDigest: z.boolean().optional(), carry: z.boolean().optional(), pickupWatch: z.boolean().optional(), partnerMails: z.enum(["hold", "digest", "each"]).optional(), digestAt: z.string().regex(/^\d\d:\d\d$/).optional(), urgentMails: z.boolean().optional(), teamEmails: emails.optional(), copyEmails: emails.optional(), copyReplies: z.boolean().optional(), ownerCallEmails: emails.optional(), knowledge: z.string().max(8000).optional() }),
  z.object({ op: z.literal("mailbox_save"), id: z.string().max(64).nullable(), label: z.string().max(60), email: z.string().max(160), displayName: z.string().max(80), kind: z.enum(["gmail", "smtp"]),
    smtpHost: z.string().max(200).optional(), smtpPort: z.number().int().optional(), imapHost: z.string().max(200).optional(), imapPort: z.number().int().optional(), username: z.string().max(160).optional(), password: z.string().max(200).optional() }),
  z.object({ op: z.literal("mailbox_test"), id: z.string().max(64) }),
  z.object({ op: z.literal("mailbox_default"), id: z.string().max(64) }),
  z.object({ op: z.literal("mailbox_active"), id: z.string().max(64), active: z.boolean() }),
  z.object({ op: z.literal("contact_save"), provider: z.string().max(40), carrierCode: z.string().max(40).default(""), to: emails, cc: emails.default(""), note: z.string().max(300).default("") }),
  z.object({ op: z.literal("contact_delete"), id: z.string().max(64) }),
]);

const SETTINGS_OPS = new Set(["settings", "mailbox_save", "mailbox_test", "mailbox_default", "mailbox_active", "contact_save", "contact_delete"]);

/** Admin → Support Agent. Drafts / complaints need tickets.write; mailboxes, recipients and agent settings need integrations.write. */
export async function POST(req: Request) {
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const b = p.data;
  const s = await apiStaff(SETTINGS_OPS.has(b.op) ? "integrations.write" : "tickets.write");
  if (!s) return apiError(403, "forbidden", "You don't have permission for this");
  // partner mails leave from the owner's own mailbox: sending one needs the owner / admin permission
  if (b.op === "send") {
    const db = await getDb();
    const [m] = await db.select({ kind: schema.supportAgentMessages.kind }).from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, b.id));
    if (m && m.kind !== "customer_reply" && !can(s.role, "integrations.write")) return apiError(403, "forbidden", "Only the owner / admin can send mails from the owner's mailbox");
  }
  const fail = (m: string) => apiError(422, "validation_error", m);
  switch (b.op) {
    case "complaint": {
      const r = await createComplaint({ awb: b.awb, issueType: b.issueType, note: b.note, by: s.userId, useAi: b.useAi });
      return r.ok ? NextResponse.json(r) : fail(r.message);
    }
    case "send": {
      const r = await sendDraft(b.id, { to: b.to, cc: b.cc, subject: b.subject, body: b.body }, s.userId);
      return r.ok ? NextResponse.json({ ok: true, message: "Sent" }) : fail(r.message);
    }
    case "carry_ticket": {
      const { carryTicket } = await import("@/server/support-agent/carry");
      const said: Record<string, string> = { solved: "Solved: the customer has been told", customer: "Waiting for the customer", courier: "Waiting for the courier", team: "Our team has to act: see the reason", sent: "The customer has been answered", done: "This ticket is already solved or closed", busy: "It is being checked right now", superseded: "The customer wrote again just now", no_ai: "Claude AI is not connected" };
      try { const r = await carryTicket(b.id, { force: true }); return NextResponse.json({ ok: true, message: said[r] ?? r }); }
      catch (e) { return fail(`Could not check the ticket: ${(e as Error).message}`.slice(0, 300)); }
    }
    case "answer_ticket": {
      const why: Record<string, string> = { closed: "This ticket is closed", answered: "Already answered: the last message is ours", duplicate: "An answer for this message already exists", superseded: "The customer wrote again just now: try once more", off: "Switch the agent on first (Settings)", no_ai: "Claude AI is not connected", ack: "Claude AI is not available" };
      try { const r = await handleTicket(b.id, { draft: true }); return r.status === "drafted" ? NextResponse.json({ ok: true, message: "Draft ready" }) : fail(why[r.status] ?? r.status); }
      catch (e) { return fail(`The AI could not write the answer: ${(e as Error).message}`.slice(0, 300)); }
    }
    case "discard": return (await discardDraft(b.id, s.userId)) ? NextResponse.json({ ok: true }) : fail("Nothing to discard");
    case "panel": { const r = await markRaisedInPanel(b.id, b.partnerRef, s.userId); return r.ok ? NextResponse.json({ ok: true, message: "Saved" }) : fail(r.message); }
    case "partner_reply": { const r = await pastePartnerReply(b.id, b.text, s.userId); return r.ok ? NextResponse.json({ ok: true, message: "Saved" }) : fail(r.message); }
    case "escalation_status": await setEscalationStatus(b.id, b.status, s.userId); return NextResponse.json({ ok: true });
    case "settings": return NextResponse.json({ ok: true, settings: await saveAgentSettings({ ...b, teamEmails: b.teamEmails === undefined ? undefined : parseEmails(b.teamEmails), copyEmails: b.copyEmails === undefined ? undefined : parseEmails(b.copyEmails), ownerCallEmails: b.ownerCallEmails === undefined ? undefined : parseEmails(b.ownerCallEmails) }, s.userId) });
    case "mailbox_save": {
      const { op: _op, id, ...rest } = b;
      const r = await saveMailbox(id, rest, s.userId);
      return r.ok ? NextResponse.json(r) : fail(r.message);
    }
    case "mailbox_test": { const r = await testMailbox(b.id, s.userId); return r.ok ? NextResponse.json(r) : fail(r.message); }
    case "mailbox_default": await setDefaultMailbox(b.id, s.userId); return NextResponse.json({ ok: true });
    case "mailbox_active": await setMailboxActive(b.id, b.active, s.userId); return NextResponse.json({ ok: true });
    case "contact_save": { const r = await saveContact(b, s.userId); return r.ok ? NextResponse.json(r) : fail(r.message); }
    case "contact_delete": await deleteContact(b.id, s.userId); return NextResponse.json({ ok: true });
  }
}
