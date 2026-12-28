import "server-only";
import { desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { istShort, normMobile } from "@/lib/crm";
import { CLIENT_BOXES, CLIENT_SOURCE, clientBoxFromText, clientBoxLabel, clientRef } from "@/lib/client-crm";
import type { CrmActor } from "./actor";
import { CrmError, addNote, assign, boxOf, createLead, leadFor, log, moveToBox, namesOf, needMgr, people } from "./core";

/** The account's leads as an Excel file, and the edited file applied: Move to, Assign to, New note. Rows without a key but with a mobile are added as new leads. */
const COLS = [
  ["Key (do not change)", 24], ["Lead", 9], ["Name", 24], ["Mobile", 14], ["Email", 24], ["City", 14], ["Company", 20], ["Interested in", 26], ["Source", 22], ["Came", 18], ["Box", 26], ["Salesman", 18], ["Calls", 7], ["Next call", 18], ["Last note", 40],
  ["Move to", 26], ["Assign to", 20], ["New note", 30],
] as const;
const MAX_ROWS = 10_000, MAX_CHANGES = 1000;
export async function download(a: CrmActor) {
  needMgr(a);
  const L = schema.ccrmLeads;
  const [rows, names, team] = await Promise.all([(await getDb()).select().from(L).where(eq(L.orgId, a.orgId)).orderBy(desc(L.createdAt)).limit(MAX_ROWS), namesOf(a.orgId), people(a.orgId)]);
  const wb = new (await import("exceljs")).default.Workbook();
  const ws = wb.addWorksheet("Leads", { views: [{ state: "frozen", ySplit: 1 }] }), lists = wb.addWorksheet("Lists", { state: "veryHidden" });
  ws.columns = COLS.map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  CLIENT_BOXES.forEach((b, i) => { lists.getCell(i + 1, 1).value = b.label; });
  team.forEach((p, i) => { lists.getCell(i + 1, 2).value = p.name; });
  for (const r of rows) ws.addRow([r.id, clientRef(r.leadNo), r.name, r.mobile ?? "", r.email ?? "", r.city ?? "", r.company ?? "", r.interest ?? "", [CLIENT_SOURCE[r.source] ?? r.source, r.campaign].filter(Boolean).join(" · "), istShort(r.createdAt), clientBoxLabel(boxOf(r)),
    r.assignedTo ? names.get(r.assignedTo) ?? "" : "", r.callAttempts, r.nextFollowUpAt ? istShort(r.nextFollowUpAt) : "", r.lastNote ?? "", "", "", ""]);
  for (let i = 2; i <= rows.length + 200; i++) {
    ws.getCell(i, 16).dataValidation = { type: "list", allowBlank: true, formulae: [`Lists!$A$1:$A$${CLIENT_BOXES.length}`] };
    if (team.length) ws.getCell(i, 17).dataValidation = { type: "list", allowBlank: true, formulae: [`Lists!$B$1:$B$${team.length}`] };
  }
  await log(a, "excel_download", a.orgId, { rows: rows.length });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function upload(a: CrmActor, data: ArrayBuffer) {
  needMgr(a);
  const wb = new (await import("exceljs")).default.Workbook();
  try { await wb.xlsx.load(data); } catch { throw new CrmError("This is not an Excel (.xlsx) file"); }
  const ws = wb.getWorksheet("Leads") ?? wb.worksheets[0];
  if (!ws) throw new CrmError("The file has no sheet");
  const col = new Map<string, number>();
  ws.getRow(1).eachCell((c, n) => { const k = String(c.text ?? "").trim().toLowerCase(); col.set(k.startsWith("key") ? "key" : k, n); });
  if (!col.has("mobile")) throw new CrmError('The first row needs the column names. Download the Excel first and use that file; for new leads fill "Name" and "Mobile".');
  const team = await people(a.orgId);
  const rows: Array<{ row: number; get: (k: string) => string }> = [];
  ws.eachRow((r, n) => {
    if (n === 1) return;
    const get = (k: string) => (col.has(k) ? String(r.getCell(col.get(k)!).text ?? "").trim() : "");
    if (get("key") ? get("move to") || get("assign to") || get("new note") : get("mobile")) rows.push({ row: n, get });
  });
  if (rows.length > MAX_CHANGES) throw new CrmError(`At most ${MAX_CHANGES} changed or new rows in one upload`);
  const out = { moved: 0, assigned: 0, notes: 0, added: 0, errors: [] as Array<{ row: number; lead: string; message: string }> };
  for (const { row, get } of rows) {
    try {
      const box = get("move to") ? clientBoxFromText(get("move to")) : null;
      if (get("move to") && !box) throw new CrmError(`Unknown box "${get("move to")}"`);
      const who = get("assign to"), match = who ? team.filter((p) => p.name.trim().toLowerCase() === who.toLowerCase()) : [];
      if (who && match.length !== 1) throw new CrmError(match.length ? `Two people are named "${who}"` : `No salesman named "${who}"`);
      let id = get("key");
      const note = get("new note").slice(0, 500);
      if (!id) {
        if (!/^[6-9]\d{9}$/.test(normMobile(get("mobile")))) throw new CrmError("The mobile number is not valid");
        const r = await createLead(a.orgId, { name: get("name"), mobile: get("mobile"), email: get("email"), city: get("city"), company: get("company"), interest: get("interested in"), source: "import" }, a.userId);
        id = r.id;
        if (r.existing) throw new CrmError("This number is already a lead: not added again");
        out.added++;
      }
      const l = await leadFor(a, id);
      if (match[0] && box !== "ready" && l.assignedTo !== match[0].id) out.assigned += await assign(a, [id], match[0].id, "Excel upload");
      if (box && boxOf(await leadFor(a, id)) !== box) { await moveToBox(a, id, box, { note }); out.moved++; }
      else if (note) { await addNote(a, id, note); out.notes++; }
    } catch (e) {
      if (!(e instanceof CrmError)) console.error("[client crm excel]", (e as Error).message);
      out.errors.push({ row, lead: get("lead") || get("name") || get("mobile"), message: e instanceof CrmError ? e.message : "Could not save this row" });
    }
  }
  await log(a, "excel_upload", a.orgId, { ...out, errors: out.errors.length });
  return out;
}
