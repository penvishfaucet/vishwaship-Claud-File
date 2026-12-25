import "server-only";
import { type SQL, and, desc, eq, getTableColumns, gte, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { SHOWN } from "@/server/crm/shown";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { addActivity } from "@/server/crm/leads";
import { UNANSWERED } from "@/lib/sales360-calls";
import { BOXES, type BoxKey, CALL_RESULTS, MANUAL_BOXES, SUB_BOXES, boxFromText, boxLabel, canMoveTo, isBox } from "@/lib/simple-crm";
import { OPEN_STAGES, presetTime, leadRef } from "@/lib/sales360";
import { SOURCE_LABEL } from "@/lib/crm";
import { type Actor, S360Error, addNote, assignLead, isMgr, leadFor, leadWhere, logCall, markWhatsAppOpened, namesOf, salesPeople, setFollowUp, setStage } from "./core";

/**
 * Simple CRM (owner 2026-12-18): the nine boxes of lib/simple-crm.ts as SQL, the lists behind them, one-tap moves and
 * the Excel download / upload. Every change goes through Sales360's own actions (assignLead / setStage / setFollowUp),
 * so history, audit, the old CRM status and the salesman's access rules stay exactly as everywhere else.
 */
const L = schema.crmLeads;
const OPEN = sql.join(OPEN_STAGES.map((s) => sql`${s}`), sql`, `);
const ACCOUNT = sql`${L.orgId} is not null`;
const KYC_OK = sql`exists (select 1 from orgs o where o.id = ${L.orgId} and o.kyc_status = 'approved')`;
const CONVERTED = sql`(${KYC_OK} and exists (select 1 from recharges r where r.org_id = ${L.orgId} and r.status = 'credited' and r.method <> 'demo' and r.amount_paise > 0)
  and exists (select 1 from shipments s where s.org_id = ${L.orgId} and s.status not in ('cancelled', 'booking_failed')))`;
const NO_ACCOUNT = sql`${L.orgId} is null`;
/** The last call did not connect: not picked up, busy or switched off. */
const MISSED = sql`coalesce(${L.lastCallOutcome}, '') in (${sql.join(UNANSWERED.map((k) => sql`${k}`), sql`, `)})`;

/** Same rules as boxOf() in lib/simple-crm.ts. */
export function boxSql(k: BoxKey): SQL {
  switch (k) {
    case "converted": return sql`(${ACCOUNT} and ${CONVERTED})`;
    case "kyc_done": return sql`(${ACCOUNT} and ${KYC_OK} and not ${CONVERTED})`;
    case "kyc_pending": return sql`(${ACCOUNT} and not ${KYC_OK})`;
    case "junk": return sql`(${NO_ACCOUNT} and ${L.stage} = 'closed')`;
    case "ready": return sql`(${NO_ACCOUNT} and ${L.stage} in (${OPEN}, 'converted') and ${L.assignedTo} is null)`;
    case "first_call": return sql`(${NO_ACCOUNT} and ${L.stage} = 'new' and ${L.assignedTo} is not null)`;
    case "need_call": return sql`(${NO_ACCOUNT} and ${L.stage} = 'follow_up' and ${L.assignedTo} is not null and not ${MISSED})`;
    case "not_connected": return sql`(${NO_ACCOUNT} and ${L.stage} = 'follow_up' and ${L.assignedTo} is not null and ${MISSED})`;
    case "potential": return sql`(${NO_ACCOUNT} and ${L.stage} in ('potential', 'interested', 'recharge_pending', 'converted') and ${L.assignedTo} is not null)`;
  }
}
/** The box as a SQL expression (for the Excel file and lists). */
const BOX_CASE = sql.join([sql`(case`, ...BOXES.map((b) => sql`when ${boxSql(b.key)} then ${b.key}`), sql`end)`], sql` `);

/** What this person may see: managers everything, a salesman their own leads (Sales360's own rule). */
const scope = (a: Actor) => leadWhere(a, { view: "all" }, new Date(), { noStage: true });

/** Step 1-4 inside a call box: calls made so far (1 or none, 2, 3, 4 or more). */
const stepSql = (n: number) => (n === 1 ? sql`${L.callAttempts} <= 1` : n === 4 ? sql`${L.callAttempts} >= 4` : sql`${L.callAttempts} = ${n}`);

type BoxFilter = { q?: string; owner?: string };
/** Search (name, business, city, mobile) and salesman: the same for the counts and the lists. */
function filterSql(a: Actor, f: BoxFilter): SQL | undefined {
  const c: Array<SQL | undefined> = [];
  const q = (f.q ?? "").trim().slice(0, 60).replace(/[%_\\]/g, "");
  if (q) {
    const digits = q.replace(/\D/g, "");
    const no = q.match(/^#?(?:vs-?)?(\d{3,7})$/i);
    c.push(or(ilike(L.name, `%${q}%`), ilike(L.company, `%${q}%`), ilike(L.city, `%${q}%`), ilike(L.email, `%${q}%`), digits.length >= 4 ? ilike(L.mobile, `%${digits.slice(-10)}%`) : undefined, no ? eq(L.leadNo, Number(no[1])) : undefined));
  }
  if (f.owner && isMgr(a)) c.push(f.owner === "none" ? isNull(L.assignedTo) : eq(L.assignedTo, f.owner));
  return and(...c);
}

export async function boxCounts(a: Actor, f: BoxFilter = {}): Promise<Record<BoxKey, number>> {
  const db = await getDb();
  const cols = Object.fromEntries(BOXES.map((b) => [b.key, sql<number>`count(*) filter (where ${boxSql(b.key)})::int`]));
  const [r] = await db.select(cols).from(L).where(and(scope(a), filterSql(a, f)));
  return Object.fromEntries(BOXES.map((b) => [b.key, Number((r as Record<string, unknown>)?.[b.key] ?? 0)])) as Record<BoxKey, number>;
}

/** How many leads wait in each of the four boxes inside a call box. */
export async function stepCounts(a: Actor, box: BoxKey, f: BoxFilter = {}): Promise<number[]> {
  const db = await getDb();
  const cols = Object.fromEntries([1, 2, 3, 4].map((n) => [`s${n}`, sql<number>`count(*) filter (where ${stepSql(n)})::int`]));
  const [r] = await db.select(cols).from(L).where(and(scope(a), boxSql(box), filterSql(a, f)));
  return [1, 2, 3, 4].map((n) => Number((r as Record<string, unknown>)?.[`s${n}`] ?? 0));
}

/** A message staff sent: from their own WhatsApp (opened here) or from WhatsApp chats. Automatic messages are not counted. */
const STAFF_MSG = sql`m.kind in ('whatsapp', 'wa_out') and m.by_user_id is not null`;
export const BOX_PAGE = 50;
export async function boxList(a: Actor, box: BoxKey, opts: BoxFilter & { page?: number; step?: number; /** Running work: exactly these leads, in this order, whatever box they are in now. */ ids?: string[] } = {}) {
  const db = await getDb();
  const ids = opts.ids?.slice(0, BOX_PAGE);
  const where = ids?.length ? and(scope(a), inArray(L.id, ids)) : and(scope(a), boxSql(box), opts.step && SUB_BOXES[box] ? stepSql(opts.step) : undefined, filterSql(a, opts));
  const page = Math.max(1, Math.min(200, Math.floor(opts.page ?? 1)));
  const [rows, [{ n }]] = await Promise.all([
    db.select({ ...getTableColumns(L),
      msgs: sql<number>`(select count(*)::int from crm_activities m where m.lead_id = crm_leads.id and ${STAFF_MSG})`, lastMsgAt: sql<string | Date | null>`(select max(m.created_at) from crm_activities m where m.lead_id = crm_leads.id and ${STAFF_MSG})` })
      .from(L).where(where).orderBy(box === "need_call" || box === "not_connected" ? sql`${L.nextFollowUpAt} asc nulls last` : desc(L.createdAt)).limit(BOX_PAGE).offset(ids?.length ? 0 : (page - 1) * BOX_PAGE),
    db.select({ n: sql<number>`count(*)::int` }).from(L).where(where),
  ]);
  if (ids?.length) rows.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  const names = await namesOf(rows.map((r) => r.assignedTo));
  return { rows: rows.map((r) => ({ ...r, ref: leadRef(r.leadNo), owner: r.assignedTo ? names.get(r.assignedTo) ?? "" : "" })), total: Number(n), page, pages: Math.max(1, Math.ceil(Number(n) / BOX_PAGE)) };
}

export type Talk = { kind: string; text: string; at: Date; by: string };
/** What was said before: the last calls, notes and messages of each lead, newest first. */
export async function boxTalks(ids: string[], each = 8): Promise<Map<string, Talk[]>> {
  const out = new Map<string, Talk[]>();
  if (!ids.length) return out;
  const db = await getDb();
  const { rows } = await db.execute(sql`select lead_id, kind, body, created_at, by_user_id from (
      select m.lead_id, m.kind, m.body, m.created_at, m.by_user_id, row_number() over (partition by m.lead_id order by m.created_at desc) as rn
      from crm_activities m where m.lead_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and m.kind in ('call', 'note', 'whatsapp', 'wa_out', 'wa_in')
    ) t where rn <= ${each} order by created_at desc`);
  const list = rows as Array<{ lead_id: string; kind: string; body: string | null; created_at: string | Date; by_user_id: string | null }>;
  const names = await namesOf(list.map((r) => r.by_user_id));
  for (const r of list) {
    // opening the staff member's own WhatsApp has a long technical text; the date is what matters
    const text = r.kind === "whatsapp" ? "Message sent on WhatsApp" : (r.body ?? "").trim();
    if (text) out.set(r.lead_id, [...(out.get(r.lead_id) ?? []), { kind: r.kind, text: text.slice(0, 500), at: new Date(r.created_at), by: r.by_user_id ? names.get(r.by_user_id) ?? "" : "" }]);
  }
  return out;
}

async function boxOfLead(id: string): Promise<BoxKey | null> {
  const db = await getDb();
  const [r] = await db.select({ b: sql<string | null>`${BOX_CASE}` }).from(L).where(eq(L.id, id));
  return isBox(r?.b) ? r.b : null;
}

/**
 * Move one lead into a box. Ready to Assign (owner / manager): no salesman, back to step New. The after-call boxes:
 * Need another call and Called – not connected (a follow-up time is set: tomorrow 11 AM unless one is given), Potential,
 * Not interested, Junk. These two differ only by the last call's result, so a move between them corrects that result; a
 * lead with no call saved yet gets its 1st call saved as "not picked up".
 * First call pending (owner / manager) starts the lead again: its calls are counted from 0, the history stays.
 * A salesman never moves a lead back by hand (owner 2026-12-26). Potential needs what was discussed.
 * Boxes of customers with an account follow KYC / recharge / booking and are never set by hand.
 */
export async function moveToBox(a: Actor, id: string, box: string, opts: { note?: string | null; at?: Date | null } = {}) {
  if (!isBox(box) || !MANUAL_BOXES.includes(box)) throw new S360Error("This box is filled from the customer's account (KYC, recharge, booking) and cannot be chosen by hand");
  const l = await leadFor(a, id);
  if (l.orgId) throw new S360Error("This customer has an account: the box follows their KYC, recharge and booking");
  const note = opts.note?.trim().slice(0, 500) || null;
  if (!canMoveTo(await boxOfLead(id), box, isMgr(a))) throw new S360Error("Only the owner or a sales manager can move a lead back", "forbidden");
  if (box === "first_call") {
    if (!l.assignedTo) throw new S360Error("Give this lead to a salesman first");
    if (l.stage !== "new") await setStage(a, id, "new", null, note ?? "Back to First call pending");
    await (await getDb()).update(L).set({ callAttempts: 0, lastCallAt: null, lastCallOutcome: null, lastCallResult: null, naStreak: 0, reviewAt: null, nextFollowUpAt: null, nextAction: null, fuFirstDueAt: null, fuReschedules: 0, updatedAt: new Date() }).where(eq(L.id, id));
    return boxOfLead(id);
  }
  if (box === "ready") {
    if (l.assignedTo) await assignLead(a, id, null, { reason: "Back to Ready to Assign" });
    if (l.stage !== "new") await setStage(a, id, "new", null, note ?? "Back to Ready to Assign");
    return boxOfLead(id);
  }
  if (box === "need_call" || box === "not_connected") {
    const missed = UNANSWERED.includes(l.lastCallOutcome ?? "");
    if (box === "not_connected" && !l.callAttempts) {
      await logCall(a, id, "no_answer", note, opts.at ?? null, new Date(), { stage: "follow_up" });
      if (!(await leadFor(a, id)).nextFollowUpAt) await setFollowUp(a, id, presetTime("tomorrow"));
      return boxOfLead(id);
    }
    if (missed !== (box === "not_connected")) {
      const outcome = missed ? "callback" : "no_answer";
      await (await getDb()).update(L).set({ lastCallOutcome: outcome, lastCallResult: outcome, naStreak: missed ? 0 : 1, updatedAt: new Date() }).where(eq(L.id, id));
      await addActivity(id, "status", `Moved to ${boxLabel(box)}`, a.userId);
    }
    if (l.stage !== "follow_up") await setStage(a, id, "follow_up", null, note);
    const at = opts.at ?? (l.nextFollowUpAt && l.nextFollowUpAt > new Date() ? null : presetTime("tomorrow"));
    if (at) await setFollowUp(a, id, at, note);
  } else if (box === "potential") {
    if ((note ?? "").length < 3) throw new S360Error("Write what was discussed: a Potential lead needs it");
    await addNote(a, id, note!);
    await setStage(a, id, "potential", null);
  } else await setStage(a, id, "closed", "not_interested", note);
  return boxOfLead(id);
}

/** A call saved by mistake is taken back (owner / manager): one call fewer, the result of the call before counts again. The history stays. */
export async function undoCall(a: Actor, id: string) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can take back a call", "forbidden");
  const l = await leadFor(a, id);
  if (l.orgId) throw new S360Error("This customer has an account: the box follows their KYC, recharge and booking");
  if (!l.callAttempts) throw new S360Error("No call is saved on this lead");
  const n = l.callAttempts - 1;
  const db = await getDb(), A = schema.crmActivities;
  const [before] = n ? await db.select({ meta: A.meta, at: A.createdAt }).from(A).where(and(eq(A.leadId, id), eq(A.kind, "call"), sql`${A.meta}->>'attempt' = ${String(n)}`)).orderBy(desc(A.createdAt)).limit(1) : [];
  const was = (before?.meta as { outcome?: string } | null)?.outcome ?? null;
  await db.update(L).set({ callAttempts: n, lastCallOutcome: was, lastCallResult: was, lastCallAt: before?.at ?? null, naStreak: UNANSWERED.includes(was ?? "") ? Math.max(1, l.naStreak - 1) : 0, reviewAt: null, updatedAt: new Date() }).where(eq(L.id, id));
  await addActivity(id, "status", `Call ${l.callAttempts} taken back`, a.userId);
  if (!n && l.stage === "follow_up") await setStage(a, id, "new", null);
  return { calls: n, box: await boxOfLead(id) };
}

/**
 * One tap after a call (owner 2026-12-25): the call is counted (1st, 2nd, 3rd …), its result, note and next call time
 * are saved, and the lead goes to its box. A lead without a salesman becomes the caller's own lead.
 */
export async function saveCall(a: Actor, id: string, result: string, opts: { note?: string | null; at?: Date | null } = {}) {
  const r = CALL_RESULTS.find((x) => x.key === result);
  if (!r) throw new S360Error("Pick what happened on the call");
  if (opts.at && opts.at.getTime() < Date.now() - 60_000) throw new S360Error("The next call time has passed - pick a later one");
  if (r.talk && (opts.note ?? "").trim().length < 3) throw new S360Error("Write what was discussed on the call");
  let l = await leadFor(a, id);
  if (l.orgId ? !r.account : r.key === "talked") throw new S360Error("This result does not fit this lead");
  if (!l.assignedTo && !l.orgId && isMgr(a) && (await salesPeople()).some((p) => p.id === a.userId)) {
    await assignLead(a, id, a.userId, { reason: "Called the lead" });
    l = await leadFor(a, id);
  }
  // Interested covers Sales360's later steps too, so a lead further on is never moved back
  const further = r.box === "potential" && ["interested", "recharge_pending", "converted"].includes(l.stage);
  const stage = l.orgId || r.key === "wrong_number" || further || (l.stage === "converted" && !isMgr(a)) ? null
    // a new lead goes to Follow-up by itself (logCall); a Potential lead that did not pick up stays Potential
    : r.box === "need_call" || r.box === "not_connected" ? (l.stage === "closed" ? "follow_up" : null) : r.box === "potential" ? "potential" : r.box ? "closed" : null;
  const at = r.time ? opts.at ?? (r.key === "call_again" ? presetTime("tomorrow") : null) : null;
  await logCall(a, id, r.outcome, opts.note?.trim().slice(0, 500) || null, at, new Date(), { stage, closeReason: r.box === "junk" ? "not_interested" : null });
  const now = await leadFor(a, id);
  return { calls: now.callAttempts, box: await boxOfLead(id), next: now.nextFollowUpAt };
}

/** WhatsApp opened from a box: saved as the next message (1st, 2nd …). A second tap within 10 minutes is the same message. */
export async function saveMessage(a: Actor, id: string) {
  const l = await leadFor(a, id);
  const db = await getDb();
  const A = schema.crmActivities;
  const [again] = await db.select({ id: A.id }).from(A).where(and(eq(A.leadId, id), eq(A.kind, "whatsapp"), eq(A.byUserId, a.userId), gte(A.createdAt, new Date(Date.now() - 10 * 60_000)))).limit(1);
  if (!again) await markWhatsAppOpened(a, id, l.waSteps < 5 ? l.waSteps + 1 : null);
  const [{ n }] = (await db.execute(sql`select count(*)::int as n from crm_activities m where m.lead_id = ${id} and ${STAFF_MSG}`)).rows as Array<{ n: number }>;
  return { msgs: Number(n), saved: !again };
}

// ---------------- Excel ----------------
const ist = (d: Date | null | undefined) => (d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " ") : "");
/** Spreadsheet formula-injection guard. */
const safe = (v: unknown) => { const s = v == null ? "" : String(v); return /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; };
export const EXCEL_MAX = 5000;
const HEAD = { key: "Key (do not change)", ref: "Lead", box: "Box now", move: "Move to box", owner: "Salesman now", assign: "Assign to salesman", note: "Note" } as const;

/** All leads (owner / manager) with dropdowns: Move to box, Assign to salesman. Upload the same file back to apply. */
export async function excelDownload(a: Actor) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can download all leads", "forbidden");
  const db = await getDb();
  const rows = await db.select({ id: L.id, leadNo: L.leadNo, name: L.name, company: L.company, mobile: L.mobile, email: L.email, city: L.city, source: L.source, campaign: L.campaign,
    createdAt: L.createdAt, assignedTo: L.assignedTo, stage: L.stage, callAttempts: L.callAttempts, lastCallAt: L.lastCallAt, lastNote: L.lastNote, nextFollowUpAt: L.nextFollowUpAt, box: sql<string | null>`${BOX_CASE}` })
    .from(L).where(SHOWN).orderBy(desc(L.createdAt)).limit(EXCEL_MAX);
  const people = await salesPeople();
  const names = new Map(people.map((p) => [p.id, p.name]));
  const extra = await namesOf(rows.map((r) => r.assignedTo).filter((x) => x && !names.has(x)));
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Leads", { views: [{ state: "frozen", ySplit: 1, xSplit: 3 }] });
  const lists = wb.addWorksheet("Lists", { state: "veryHidden" });
  const moveBoxes = BOXES.filter((b) => b.manual).map((b) => b.label);
  moveBoxes.forEach((t, i) => { lists.getCell(i + 1, 1).value = t; });
  const staff = people.map((p) => p.name).filter(Boolean);
  staff.forEach((t, i) => { lists.getCell(i + 1, 2).value = t; });
  ws.columns = [
    { header: HEAD.ref, key: "ref", width: 10 }, { header: "Name", key: "name", width: 22 }, { header: "Business", key: "company", width: 22 },
    { header: "Mobile", key: "mobile", width: 13 }, { header: "City", key: "city", width: 13 }, { header: HEAD.box, key: "box", width: 30 },
    { header: HEAD.move, key: "move", width: 22 }, { header: HEAD.owner, key: "owner", width: 18 }, { header: HEAD.assign, key: "assign", width: 20 },
    { header: HEAD.note, key: "note", width: 28 }, { header: "Source", key: "src", width: 13 }, { header: "Campaign", key: "camp", width: 22 },
    { header: "Came on (IST)", key: "created", width: 16 }, { header: "Calls", key: "calls", width: 7 }, { header: "Last call (IST)", key: "lastCall", width: 16 },
    { header: "Next call (IST)", key: "next", width: 16 }, { header: "Last note", key: "last", width: 30 }, { header: "Email", key: "email", width: 22 },
    { header: HEAD.key, key: "key", width: 16 },
  ];
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0B2545" } };
  for (const c of ["G1", "I1", "J1"]) ws.getCell(c).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF26B1D" } };
  for (const r of rows) {
    const row = ws.addRow({
      ref: leadRef(r.leadNo), name: safe(r.name), company: safe(r.company), mobile: safe(r.mobile), city: safe(r.city), box: boxLabel(r.box), move: "",
      owner: r.assignedTo ? names.get(r.assignedTo) ?? extra.get(r.assignedTo) ?? "" : "", assign: "", note: "",
      src: SOURCE_LABEL[r.source] ?? r.source, camp: safe(r.campaign), created: ist(r.createdAt), calls: r.callAttempts, lastCall: ist(r.lastCallAt),
      next: ist(r.nextFollowUpAt), last: safe(r.lastNote), email: safe(r.email), key: r.id,
    });
    row.getCell("move").dataValidation = { type: "list", allowBlank: true, formulae: [`Lists!$A$1:$A$${moveBoxes.length}`], showErrorMessage: true, errorTitle: "Box", error: "Pick a box from the list" };
    if (staff.length) row.getCell("assign").dataValidation = { type: "list", allowBlank: true, formulae: [`Lists!$B$1:$B$${staff.length}`], showErrorMessage: true, errorTitle: "Salesman", error: "Pick a salesman from the list" };
  }
  ws.autoFilter = { from: "A1", to: { row: 1, column: ws.columns.length } };
  const help = wb.addWorksheet("How to use");
  help.getColumn(1).width = 110;
  [
    "Vishwaship Simple CRM – Excel",
    "",
    "1. 'Box now' shows where each lead is today. Use the filter arrow on any column to see one box.",
    "2. 'Move to box': pick Ready to Assign, Need another call, Called – not connected, Potential (write the Note) or Not interested / Junk.",
    "3. 'Assign to salesman': pick the salesman. A lead in Ready to Assign then goes to First call pending.",
    "4. 'Note' (optional) is saved on the lead's history.",
    "5. Save the file and upload it on Sales360 → Simple CRM → Upload Excel. Only the rows you changed are applied.",
    "",
    "Account made – KYC pending, KYC done and Converted come from the customer's real account and cannot be chosen here.",
    "Do not change or delete the 'Key' column: it tells the system which lead the row is.",
  ].forEach((t, i) => { const c = help.getCell(i + 1, 1); c.value = t; if (i === 0) c.font = { bold: true, size: 14 }; });
  const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.simple_export", targetType: "crm_lead", targetId: "all", details: { count: rows.length } });
  return { buf: (await wb.xlsx.writeBuffer()) as ArrayBuffer, count: rows.length, name: `vishwaship-leads-${day}.xlsx` };
}

export type UploadResult = { rows: number; moved: number; assigned: number; notes: number; skipped: number; errors: Array<{ row: number; lead: string; message: string }> };
/** Applies an uploaded copy of the Excel file: only rows with Move to box / Assign to salesman / Note filled in. */
export async function excelUpload(a: Actor, data: ArrayBuffer): Promise<UploadResult> {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can upload leads", "forbidden");
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(data); } catch { throw new S360Error("This is not an Excel (.xlsx) file"); }
  // the workbook with one tab per position (live-sheet.ts, 2026-12-24); older one-sheet files still work below
  const live = await import("./live-sheet");
  if (live.isLiveWorkbook(wb)) return live.workbookUpload(a, wb);
  const ws = wb.getWorksheet("Leads") ?? wb.worksheets[0];
  if (!ws) throw new S360Error("The file has no sheet");
  const col: Record<string, number> = {};
  ws.getRow(1).eachCell((c, n) => { col[String(c.text ?? "").trim().toLowerCase()] = n; });
  const at = (k: string) => col[k.toLowerCase()];
  if (!at(HEAD.key)) throw new S360Error(`Column "${HEAD.key}" is missing — upload the file downloaded from Simple CRM`);
  const text = (r: import("exceljs").Row, k: string) => (at(k) ? String(r.getCell(at(k)).text ?? "").trim() : "");
  const people = await salesPeople();
  const byName = new Map(people.map((p) => [p.name.trim().toLowerCase(), p.id]));
  const out: UploadResult = { rows: 0, moved: 0, assigned: 0, notes: 0, skipped: 0, errors: [] };
  const work: Array<{ row: number; id: string; ref: string; move: string; assign: string; note: string }> = [];
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const id = text(r, HEAD.key);
    if (!id) return;
    out.rows++;
    const w = { row: n, id, ref: text(r, HEAD.ref), move: text(r, HEAD.move), assign: text(r, HEAD.assign), note: text(r, HEAD.note) };
    if (!w.move && !w.assign && !w.note) { out.skipped++; return; }
    work.push(w);
  });
  if (work.length > 2000) throw new S360Error("At most 2,000 changed rows in one upload");
  const { addNote } = await import("./core");
  for (const w of work) {
    try {
      const box = w.move ? boxFromText(w.move) : null;
      if (w.move && !box) throw new S360Error(`Unknown box "${w.move}"`);
      const to = w.assign ? byName.get(w.assign.toLowerCase()) : undefined;
      if (w.assign && !to) throw new S360Error(`No salesman named "${w.assign}"`);
      const l = await leadFor(a, w.id);
      if (box === "ready") { const was = await boxOfLead(l.id); await moveToBox(a, l.id, "ready", { note: w.note || null }); if (was !== "ready") out.moved++; }
      else {
        if (to && to !== l.assignedTo) { await assignLead(a, l.id, to, { reason: "Excel upload" }); out.assigned++; }
        if (box) {
          if (!MANUAL_BOXES.includes(box)) throw new S360Error(`"${boxLabel(box)}" follows the customer's account and cannot be set`);
          const was = await boxOfLead(l.id);
          if (was !== box) { await moveToBox(a, l.id, box, { note: w.note || null }); out.moved++; }
        }
      }
      if (w.note && !box) { await addNote(a, l.id, w.note.slice(0, 2000)); out.notes++; }
    } catch (e) {
      out.errors.push({ row: w.row, lead: w.ref || w.id, message: (e as Error).message });
    }
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.simple_import", targetType: "crm_lead", targetId: "excel", details: { ...out, errors: out.errors.length } });
  return out;
}

// ---------------- every account has a lead ----------------
/**
 * Customer accounts without a lead (signed up before the CRM, by Google without a mobile, …): an open lead with the
 * same mobile is linked to the account, otherwise a lead is added for it (no WhatsApp or email is sent). Runs with
 * Sales360's 5-minute reconcile, so the account boxes count every customer.
 */
export async function linkAccounts(limit = 200) {
  const db = await getDb();
  const linked = await db.execute(sql`update crm_leads l set org_id = u.org_id, updated_at = now()
    from users u
    where l.org_id is null and u.kind = 'customer' and u.org_id is not null and l.stage <> 'closed'
      and length(regexp_replace(coalesce(l.mobile, ''), '\D', '', 'g')) >= 10
      and right(regexp_replace(coalesce(u.mobile, ''), '\D', '', 'g'), 10) = right(regexp_replace(l.mobile, '\D', '', 'g'), 10)
      and not exists (select 1 from crm_leads x where x.org_id = u.org_id)
    returning l.id, u.org_id`);
  for (const r of linked.rows as Array<{ id: string; org_id: string }>) {
    await addActivity(r.id, "status", "Customer account found with this mobile — linked to the lead", null, { orgId: r.org_id, linked: true });
  }
  const missing = await db.execute(sql`select o.id, coalesce(nullif(o.business_name, ''), o.name) as name, o.created_at,
      (select u.mobile from users u where u.org_id = o.id and u.kind = 'customer' order by u.created_at limit 1) as mobile,
      (select u.email from users u where u.org_id = o.id and u.kind = 'customer' order by u.created_at limit 1) as email,
      (select u.name from users u where u.org_id = o.id and u.kind = 'customer' order by u.created_at limit 1) as person
    from orgs o where not exists (select 1 from crm_leads l where l.org_id = o.id) and exists (select 1 from users u where u.org_id = o.id and u.kind = 'customer')
    order by o.created_at limit ${limit}`);
  let added = 0;
  for (const o of missing.rows as Array<{ id: string; name: string | null; created_at: string; mobile: string | null; email: string | null; person: string | null }>) {
    const id = newId("lead", 12);
    const digits = String(o.mobile ?? "").replace(/\D/g, "");
    const salesman = await (await import("@/server/signup-link")).signupLinkSalesman(o.id);
    const r = await db.insert(L).values({
      id, name: (o.person || o.name || "Customer").slice(0, 120), company: o.name?.slice(0, 120) ?? null, mobile: digits.length >= 10 ? digits.slice(-10) : o.mobile, email: o.email,
      emailNorm: o.email ? o.email.trim().toLowerCase() : null, source: "website", campaign: "Account without a lead", orgId: o.id, stage: "interested", status: "interested",
      assignedTo: salesman, assignedAt: salesman ? new Date() : null,
      createdAt: new Date(o.created_at), lastActivityAt: new Date(),
    }).onConflictDoNothing().returning({ id: L.id });
    if (!r.length) continue;
    added++;
    await addActivity(id, "created", "Customer account had no lead — added so it shows in the CRM boxes", null, { orgId: o.id, fromAccount: true });
  }
  return { linked: linked.rows.length, added };
}

