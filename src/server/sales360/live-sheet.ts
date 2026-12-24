import "server-only";
import { randomBytes } from "node:crypto";
import { type SQL, eq, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { SHOWN_L } from "@/server/crm/shown";
import type { StaffRole } from "@/server/auth/rbac";
import { getDb, schema } from "@/server/db/client";
import { safeEqual, sha256 } from "@/server/security/crypto";
import { SOURCE_LABEL } from "@/lib/crm";
import { leadRef, presetTime } from "@/lib/sales360";
import { COLS, STATUS_CHOICES, SUMMARY_TAB, TABS, type TabKey, colNo, followTime, tabFromText, tabName, tabOf } from "@/lib/live-sheet";
import { type Actor, S360Error, addNote, assignLead, isMgr, leadFor, s360Role, salesPeople, setFollowUp, setStage } from "./core";

/**
 * Live Sheet (owner 2026-12-24): one tab per position, kept in sync with a Google Sheet by a secret key, and the same
 * workbook as an Excel file. Changes go through Sales360's own actions, so history, audit and rules stay the same.
 * The key can only read this lead list and change salesman, note, follow-up and status — nothing else on the site.
 */
export const LIVE_SHEET_KEY = "sales360_live_sheet";
type Saved = { keyHash: string; userId: string; createdAt: string; lastSyncAt?: string | null };
export const SHEET_MAX = 20_000;

async function saved(): Promise<Saved | null> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, LIVE_SHEET_KEY));
  const v = r?.value as Saved | null | undefined;
  return v?.keyHash ? v : null;
}
async function save(v: Saved | Record<string, never>) {
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: LIVE_SHEET_KEY, value: v }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: v, updatedAt: new Date() } });
}
const needOwner = (a: Actor) => { if (a.s360 !== "owner") throw new S360Error("Only the owner can connect the live sheet", "forbidden"); };

/** A new key; an older sheet stops working. The key itself is shown once and never stored. */
export async function connectSheet(a: Actor) {
  needOwner(a);
  const key = `vsls_${randomBytes(24).toString("hex")}`;
  await save({ keyHash: sha256(key), userId: a.userId, createdAt: new Date().toISOString(), lastSyncAt: null });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.live_sheet_connect", targetType: "setting", targetId: LIVE_SHEET_KEY, details: {} });
  return key;
}
export async function disconnectSheet(a: Actor) {
  needOwner(a);
  await save({});
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.live_sheet_off", targetType: "setting", targetId: LIVE_SHEET_KEY, details: {} });
}
export async function sheetStatus() {
  const s = await saved();
  return { on: !!s, lastSyncAt: s?.lastSyncAt ?? null };
}
/** The person whose sheet this is, or null for a wrong / old key or a person who is no longer the owner. */
export async function sheetActor(key: string): Promise<Actor | null> {
  const s = await saved();
  if (!s || !key || !safeEqual(sha256(key), s.keyHash)) return null;
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, s.userId));
  if (!u || u.kind !== "staff" || !u.active || !u.staffRole) return null;
  const role = u.staffRole as StaffRole;
  const s360 = await s360Role({ userId: u.id, role });
  return s360 === "owner" ? { userId: u.id, role, s360 } : null;
}
async function touch() {
  const s = await saved();
  if (s) await save({ ...s, lastSyncAt: new Date().toISOString() });
}

// ---------------- reading ----------------
const ist = (c: SQL) => sql`to_char(${c} at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI')`;
const base = (where: SQL = sql`true`) => sql`
  select l.id, l.lead_no, l.name, l.company, l.mobile, l.email, l.city, l.source, l.campaign, l.assigned_to, l.stage, l.lost_reason, l.call_attempts, l.last_note, l.org_id,
    ${ist(sql`l.created_at`)} as came, ${ist(sql`l.next_follow_up_at`)} as follow, o.kyc_status, r.paise, r.at as recharge_on,
    (l.org_id is not null and exists (select 1 from shipments s where s.org_id = l.org_id and s.status not in ('cancelled', 'booking_failed'))) as booked
  from crm_leads l
  left join orgs o on o.id = l.org_id
  left join lateral (select x.amount_paise as paise, ${ist(sql`coalesce(x.paid_at, x.created_at)`)} as at from recharges x
    where x.org_id = l.org_id and x.status = 'credited' and x.method <> 'demo' and x.amount_paise > 0 order by coalesce(x.paid_at, x.created_at) limit 1) r on true
  where ${where} order by l.created_at desc, l.id limit ${SHEET_MAX}`;
type Raw = {
  id: string; lead_no: number; name: string; company: string | null; mobile: string | null; email: string | null; city: string | null; source: string; campaign: string | null;
  assigned_to: string | null; stage: string; lost_reason: string | null; call_attempts: number; last_note: string | null; org_id: string | null;
  came: string; follow: string | null; kyc_status: string | null; paise: string | number | null; recharge_on: string | null; booked: boolean;
};
export type SheetRow = { id: string; tab: TabKey; ownerId: string | null; account: boolean; kycOk: boolean; recharged: boolean; cells: Array<string | number> };

/** Text that starts like a formula stays text, in Google Sheets and Excel alike. */
const safe = (v: unknown) => { const s = v == null ? "" : String(v).slice(0, 1000); return /^[=+\-@\t\r']/.test(s) ? `'${s}` : s; };
const KYC: Record<string, string> = { approved: "Approved", pending: "Under review", changes_requested: "Changes asked", rejected: "Rejected", not_started: "Not started" };

/** Unique names for the Salesman list (two people with one name get their email added). */
async function people() {
  const list = await salesPeople();
  return list.map((p) => ({ id: p.id, name: list.filter((x) => x.name.trim().toLowerCase() === p.name.trim().toLowerCase()).length > 1 ? `${p.name.trim()} (${p.email ?? p.id})` : p.name.trim() }));
}
async function toRows(raw: Raw[], names: Map<string, string>): Promise<SheetRow[]> {
  const gone = [...new Set(raw.map((r) => r.assigned_to).filter((x): x is string => !!x && !names.has(x)))];
  if (gone.length) for (const [id, n] of await (await import("./core")).namesOf(gone)) names.set(id, n); // left the team
  return raw.map((r) => {
    const kycOk = r.kyc_status === "approved", recharged = r.paise != null;
    const tab = tabOf({ stage: r.stage, lostReason: r.lost_reason, account: r.org_id ? { kycApproved: kycOk, recharged, booked: r.booked } : null });
    const owner = r.assigned_to ? names.get(r.assigned_to) ?? "" : "";
    const follow = r.follow ?? "";
    const cells: Array<string | number> = [
      leadRef(r.lead_no), safe(r.name), safe(r.company), safe(r.mobile), safe(r.city), safe(owner), "", follow, tabName(tab), safe(r.last_note), Number(r.call_attempts), SOURCE_LABEL[r.source] ?? safe(r.source), safe(r.campaign),
      r.came, r.org_id ? KYC[r.kyc_status ?? ""] ?? safe(r.kyc_status) : "", recharged ? Number(r.paise) / 100 : "", r.recharge_on ?? "", r.org_id ? (r.booked ? "Yes" : "No") : "", safe(r.email), "", r.id, "",
    ];
    // what the sheet last got from the website: a different salesman / follow-up / status in the row is a person's change
    cells[colNo("saved")] = JSON.stringify([owner, follow, tabName(tab), sha256(JSON.stringify(cells)).slice(0, 12)]);
    return { id: r.id, tab, ownerId: r.assigned_to, account: !!r.org_id, kycOk, recharged, cells };
  });
}
const query = async (q: SQL) => (await (await getDb()).execute(q)).rows as unknown[];

function summary(rows: SheetRow[], names: Map<string, string>): Array<Array<string | number>> {
  const n = (f: (r: SheetRow) => boolean) => rows.filter(f).length;
  const W = TABS.length + 2;
  const pad = (a: Array<string | number>) => [...a, ...Array(W - a.length).fill("")];
  const owners = [...new Set(rows.map((r) => r.ownerId))].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || (names.get(a ?? "") ?? "").localeCompare(names.get(b ?? "") ?? ""));
  return [
    ["Vishwaship leads", ""], ["", ""],
    ["All leads till today", rows.length],
    ["Accounts created", n((r) => r.account)],
    ["KYC complete", n((r) => r.kycOk)],
    ["First recharge done", n((r) => r.recharged)],
    ["", ""], ["Where they are now", "Leads"],
    ...TABS.map((t) => [t.name, n((r) => r.tab === t.key)]),
    ["", ""], ["Salesman", "All leads", ...TABS.map((t) => t.name)],
    ...owners.map((o) => { const mine = rows.filter((r) => r.ownerId === o); return [o ? safe(names.get(o) ?? "Former staff") : "Not assigned", mine.length, ...TABS.map((t) => mine.filter((r) => r.tab === t.key).length)]; }),
  ].map(pad);
}

async function allRows() {
  const p = await people();
  const names = new Map(p.map((x) => [x.id, x.name]));
  const rows = await toRows((await query(base(SHOWN_L))) as Raw[], names);
  return { p, names, rows };
}
/** Changes whenever anything the sheet shows changes; worked out inside the database so an unchanged list costs nothing. */
async function fingerprint(p: Array<{ id: string; name: string }>) {
  const [r] = (await query(sql`select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) as h from (${base(SHOWN_L)}) t`)) as Array<{ h: string }>;
  return sha256(`v1|${r.h}|${JSON.stringify(p)}`).slice(0, 24);
}

export async function sheetPull(a: Actor, since?: string) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can read all leads", "forbidden");
  const fp = await fingerprint(await people());
  await touch();
  if (since && since === fp) return { same: true as const, fp };
  const { p, names, rows } = await allRows();
  return {
    same: false as const, fp, people: p.map((x) => x.name), statuses: STATUS_CHOICES, summaryTab: SUMMARY_TAB, summary: summary(rows, names),
    cols: COLS.map((c) => ({ key: c.key, head: c.head, width: c.width, edit: "edit" in c, hidden: "hidden" in c })),
    tabs: TABS.map((t) => ({ name: t.name, account: t.account, color: t.color, rows: rows.filter((r) => r.tab === t.key).map((r) => r.cells) })),
  };
}

// ---------------- changes ----------------
/** Only what the person changed is present. owner "" = nobody, follow "" = no follow-up. */
export type SheetChange = { id: string; owner?: string; note?: string; follow?: string; status?: string };
const STAGE: Partial<Record<TabKey, string>> = { new: "new", follow: "follow_up", potential: "potential", interested: "interested", not_interested: "closed", junk: "closed" };

async function applyOne(a: Actor, c: SheetChange, staff: Array<{ id: string; name: string }>) {
  const l = await leadFor(a, c.id);
  // check everything first, so a wrong cell never leaves the row half changed
  const to = c.owner ? staff.find((p) => p.name.toLowerCase() === c.owner!.trim().toLowerCase())?.id : null;
  if (c.owner && !to) throw new S360Error(`No salesman named "${c.owner}"`);
  const at = c.follow ? followTime(c.follow) : null;
  if (c.follow && !at) throw new S360Error("Pick a valid follow-up date");
  if (at && at.getTime() < Date.now()) throw new S360Error("The follow-up date has passed - pick a later one");
  let tab = c.status !== undefined ? tabFromText(c.status) : null;
  if (c.status !== undefined) {
    if (l.orgId) throw new S360Error("This customer has an account: the status follows KYC, recharge and booking");
    if (!tab || !STAGE[tab]) throw new S360Error("Pick a status from the list");
  }
  // a follow-up date on a lead nobody has worked yet means "needs follow-up"
  if (!tab && at && !l.orgId && l.stage === "new") tab = "follow";
  const note = c.note?.trim().slice(0, 500) || null;
  if (c.owner !== undefined && (to ?? null) !== l.assignedTo) await assignLead(a, l.id, to ?? null, { reason: "Live sheet" });
  const stage = tab ? STAGE[tab]! : null;
  const reason = stage === "closed" ? (tab === "not_interested" ? "not_interested" : "junk") : null;
  const moves = !!stage && (stage !== l.stage || (stage === "closed" && reason !== l.lostReason));
  if (moves) await setStage(a, l.id, stage!, reason, note);
  if (note && !moves) await addNote(a, l.id, note);
  if (stage === "closed") return; // a closed lead has no follow-up
  if (at) await setFollowUp(a, l.id, at);
  else if (tab === "follow" && moves && (c.follow === "" || !l.nextFollowUpAt || l.nextFollowUpAt < new Date())) await setFollowUp(a, l.id, presetTime("tomorrow"));
  else if (c.follow === "" && l.nextFollowUpAt) await setFollowUp(a, l.id, null);
}

export async function applyChanges(a: Actor, list: SheetChange[], via: string) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can change leads here", "forbidden");
  const staff = await people();
  const errors: Array<{ id: string; message: string }> = [];
  let done = 0;
  for (const c of list) {
    try { await applyOne(a, c, staff); done++; } catch (e) {
      if (!(e instanceof S360Error)) console.error("[live sheet]", (e as Error).message);
      errors.push({ id: c.id, message: e instanceof S360Error ? e.message : "Could not save - try again" });
    }
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.live_sheet_change", targetType: "crm_lead", targetId: via, details: { changes: list.length, done, errors: errors.length } });
  return { done, errors };
}
export const PUSH_MAX = 100;
/** Changes from the Google Sheet; answers with the fresh rows (and the tab each belongs to now). */
export async function sheetPush(a: Actor, list: SheetChange[]) {
  const r = await applyChanges(a, list.slice(0, PUSH_MAX), "google_sheet");
  const names = new Map((await people()).map((x) => [x.id, x.name]));
  const ids = [...new Set(list.map((c) => c.id))];
  const raw = ids.length ? ((await query(base(sql`l.id in (${sql.join(ids.map((x) => sql`${x}`), sql`, `)})`))) as Raw[]) : [];
  return { ...r, rows: (await toRows(raw, names)).map((x) => ({ id: x.id, tab: tabName(x.tab), cells: x.cells })) };
}

// ---------------- the same workbook as an Excel file ----------------
export async function workbookDownload(a: Actor) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can download all leads", "forbidden");
  const { p, names, rows } = await allRows();
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const navy = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FF051C46" } };
  const orange = { type: "pattern" as const, pattern: "solid" as const, fgColor: { argb: "FFC2570C" } };
  const white = { bold: true, color: { argb: "FFFFFFFF" } };
  const sum = wb.addWorksheet(SUMMARY_TAB);
  summary(rows, names).forEach((r, i) => {
    const row = sum.addRow(r);
    if (i === 0) row.font = { bold: true, size: 16, color: { argb: "FF051C46" } };
    const width = r[0] === "Where they are now" ? 2 : r[0] === "Salesman" ? r.length : 0;
    for (let c = 1; c <= width; c++) { row.getCell(c).fill = navy; row.getCell(c).font = white; row.getCell(c).alignment = { wrapText: true, vertical: "middle" }; }
  });
  sum.getColumn(1).width = 34;
  for (let c = 2; c <= TABS.length + 2; c++) sum.getColumn(c).width = 14;
  const lists = wb.addWorksheet("Lists", { state: "veryHidden" });
  STATUS_CHOICES.forEach((t, i) => { lists.getCell(i + 1, 1).value = t; });
  p.forEach((t, i) => { lists.getCell(i + 1, 2).value = t.name; });
  const date = (s: string | number) => (typeof s === "string" && s ? new Date(`${s.replace(" ", "T")}:00Z`) : ""); // the file has no time zone: IST as written
  for (const t of TABS) {
    const ws = wb.addWorksheet(t.name, { views: [{ state: "frozen", ySplit: 1, xSplit: 2 }], properties: { tabColor: { argb: `FF${t.color.slice(1)}` } } });
    ws.columns = COLS.map((c) => ({ header: c.head, key: c.key, width: Math.round(c.width / 7), hidden: "hidden" in c }));
    COLS.forEach((c, i) => { const h = ws.getCell(1, i + 1); h.font = white; h.fill = "edit" in c && !(t.account && c.key === "status") ? orange : navy; });
    for (const r of rows.filter((x) => x.tab === t.key)) {
      const v = [...r.cells];
      for (const k of ["follow", "came", "rechargeOn"] as const) v[colNo(k)] = date(v[colNo(k)]) as unknown as string;
      const row = ws.addRow(v);
      for (const k of ["follow", "came", "rechargeOn"] as const) row.getCell(colNo(k) + 1).numFmt = "dd-mmm-yyyy hh:mm";
      if (!t.account) row.getCell(colNo("status") + 1).dataValidation = { type: "list", allowBlank: false, formulae: [`Lists!$A$1:$A$${STATUS_CHOICES.length}`], showErrorMessage: true, errorTitle: "Status", error: "Pick a status from the list" };
      if (p.length) row.getCell(colNo("owner") + 1).dataValidation = { type: "list", allowBlank: true, formulae: [`Lists!$B$1:$B$${p.length}`], showErrorMessage: true, errorTitle: "Salesman", error: "Pick a salesman from the list" };
    }
    ws.autoFilter = { from: "A1", to: { row: 1, column: COLS.length } };
  }
  const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.simple_export", targetType: "crm_lead", targetId: "all", details: { count: rows.length, tabs: true } });
  return { buf: (await wb.xlsx.writeBuffer()) as ArrayBuffer, count: rows.length, name: `vishwaship-leads-${day}.xlsx` };
}

/** Is this the workbook above (and not the older one-sheet file)? */
export const isLiveWorkbook = (wb: import("exceljs").Workbook) => TABS.some((t) => String(wb.getWorksheet(t.name)?.getCell(1, colNo("id") + 1).text ?? "") === COLS[colNo("id")].head);

/** An edited copy of the file: only cells that differ from what was downloaded are applied. */
export async function workbookUpload(a: Actor, wb: import("exceljs").Workbook) {
  const changes: Array<SheetChange & { row: number; lead: string }> = [];
  let rows = 0;
  for (const t of TABS) {
    const ws = wb.getWorksheet(t.name);
    if (!ws) continue;
    const col: Record<string, number> = {};
    ws.getRow(1).eachCell((c, n) => { const k = COLS.find((x) => x.head === String(c.text ?? "").trim())?.key; if (k) col[k] = n; });
    if (!col.id || !col.saved) continue;
    ws.eachRow((r, n) => {
      if (n === 1) return;
      const text = (k: ColName) => (col[k] ? String(r.getCell(col[k]).text ?? "").trim() : "");
      const id = text("id");
      if (!id) return;
      rows++;
      let was: string[];
      try { was = JSON.parse(text("saved")); } catch { return; }
      const f = col.follow ? r.getCell(col.follow).value : null;
      const follow = f instanceof Date ? f.toISOString().slice(0, 16).replace("T", " ") : text("follow");
      const c: SheetChange & { row: number; lead: string } = { id, row: n, lead: `${t.name} ${text("ref")}` };
      if (col.owner && text("owner").replace(/^'/, "") !== was[0]) c.owner = text("owner");
      if (follow !== was[1]) c.follow = follow;
      if (col.status && text("status") !== was[2]) c.status = text("status");
      if (text("note")) c.note = text("note");
      if (c.owner !== undefined || c.follow !== undefined || c.status !== undefined || c.note) changes.push(c);
    });
  }
  if (changes.length > 2000) throw new S360Error("At most 2,000 changed rows in one upload");
  const r = await applyChanges(a, changes, "excel");
  return {
    rows, moved: changes.filter((c) => c.status !== undefined && !r.errors.some((e) => e.id === c.id)).length, assigned: changes.filter((c) => c.owner !== undefined && !r.errors.some((e) => e.id === c.id)).length,
    notes: changes.filter((c) => c.note && !r.errors.some((e) => e.id === c.id)).length, skipped: rows - changes.length,
    errors: r.errors.map((e) => { const c = changes.find((x) => x.id === e.id)!; return { row: c.row, lead: c.lead, message: e.message }; }),
  };
}
type ColName = (typeof COLS)[number]["key"];
