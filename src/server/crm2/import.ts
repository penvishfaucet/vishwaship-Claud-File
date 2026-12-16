import "server-only";
import { inArray, or } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { type Actor, S360Error, isMgr } from "@/server/sales360/core";
import { normMobile } from "@/lib/crm";
import { leadRef, normEmail } from "@/lib/sales360";

/** Excel / CSV lead import (owner and managers): first a check of every row, then the import. Same duplicate rules as every other source. */
export const IMPORT_MAX = 2000;
export type ImportRow = { line: number; name: string; mobile: string; email: string; company: string; city: string; volume: string; interest: string; note: string; campaign: string; state: "new" | "exists" | "repeat" | "error"; info: string };

const HEAD: Array<[keyof Omit<ImportRow, "line" | "state" | "info">, RegExp]> = [
  ["mobile", /mobile|phone|whats ?app|contact (no|num)|^number$/], ["email", /e-?mail/], ["company", /company|business|firm|shop|brand/], ["city", /city|town|location/],
  ["volume", /volume|orders|shipments|parcels|quantity/], ["campaign", /campaign|list name/], ["interest", /interest|requirement|product|service/], ["note", /note|remark|comment/], ["name", /name|customer|lead/],
];

/** Small CSV reader: quotes, commas and semicolons, line breaks inside quotes. */
export function parseCsv(text: string): string[][] {
  const t = text.replace(/^﻿/, "");
  const first = t.split(/\r?\n/, 1)[0] ?? "";
  const sep = [",", ";", "\t"].map((c) => [c, first.split(c).length] as const).sort((x, y) => y[1] - x[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && !cell) q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && t[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

async function readTable(file: { name: string; data: Buffer }): Promise<string[][]> {
  if (file.data.length > 5 * 1024 * 1024) throw new S360Error("The file is bigger than 5 MB");
  if (/\.csv$/i.test(file.name)) return parseCsv(file.data.toString("utf8"));
  if (!/\.xlsx$/i.test(file.name)) throw new S360Error("Choose an Excel (.xlsx) or CSV file");
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(file.data as unknown as ArrayBuffer); } catch { throw new S360Error("This Excel file could not be read. Save it again as .xlsx or CSV"); }
  const ws = wb.worksheets[0];
  if (!ws) throw new S360Error("The file has no sheet");
  const out: string[][] = [];
  ws.eachRow({ includeEmpty: false }, (r) => {
    if (out.length > IMPORT_MAX + 1) return;
    const cells: string[] = [];
    for (let i = 1; i <= Math.min(40, r.cellCount); i++) cells.push(String(r.getCell(i).text ?? ""));
    out.push(cells);
  });
  return out;
}

/** Reads and checks the file; nothing is saved. */
export async function previewImport(a: Actor, file: { name: string; data: Buffer }) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can import leads", "forbidden");
  const table = (await readTable(file)).filter((r) => r.some((c) => c.trim()));
  if (table.length < 2) throw new S360Error("The file needs a heading row and at least one lead");
  if (table.length - 1 > IMPORT_MAX) throw new S360Error(`At most ${IMPORT_MAX} leads in one file`);
  const col = new Map<string, number>();
  table[0].forEach((h, i) => { const k = HEAD.find(([f, re]) => !col.has(f) && re.test(h.trim().toLowerCase())); if (k) col.set(k[0], i); });
  if (!col.has("mobile") && !col.has("email")) throw new S360Error("No Mobile column found. The first row must have headings such as Name, Mobile, Company, City");
  const get = (r: string[], k: string, n = 200) => (col.has(k) ? (r[col.get(k)!] ?? "").replace(/\s+/g, " ").trim().slice(0, n) : "");
  const rows: ImportRow[] = table.slice(1).map((r, i) => {
    const raw = get(r, "mobile"), m = raw ? normMobile(raw) : "", email = get(r, "email");
    const x: ImportRow = { line: i + 2, name: get(r, "name", 120), mobile: m, email, company: get(r, "company"), city: get(r, "city"), volume: get(r, "volume"), interest: get(r, "interest"), note: get(r, "note", 500), campaign: get(r, "campaign"), state: "new", info: "" };
    if (raw && !/^[6-9]\d{9}$/.test(m)) return { ...x, mobile: raw.slice(0, 20), state: "error", info: "Mobile number is not valid" };
    if (email && !normEmail(email)) return { ...x, state: "error", info: "E-mail is not valid" };
    if (!m && !email) return { ...x, state: "error", info: "No mobile number" };
    return x;
  });
  const seen = new Map<string, number>();
  for (const r of rows) {
    if (r.state === "error") continue;
    const keys = [r.mobile, normEmail(r.email)].filter(Boolean) as string[];
    const dup = keys.map((k) => seen.get(k)).find((v) => v !== undefined);
    if (dup !== undefined) { r.state = "repeat"; r.info = `Same person as line ${dup}`; continue; }
    keys.forEach((k) => seen.set(k, r.line));
  }
  const ok = rows.filter((r) => r.state === "new");
  const L = schema.crmLeads;
  const db = await getDb();
  for (let i = 0; i < ok.length; i += 500) {
    const part = ok.slice(i, i + 500), mob = part.map((r) => r.mobile).filter(Boolean), em = part.map((r) => normEmail(r.email)).filter((x): x is string => !!x);
    const old = await db.select({ no: L.leadNo, mobile: L.mobile, email: L.emailNorm }).from(L).where(or(mob.length ? inArray(L.mobile, mob) : undefined, em.length ? inArray(L.emailNorm, em) : undefined));
    for (const r of part) { const x = old.find((o) => (r.mobile && o.mobile === r.mobile) || (r.email && o.email === normEmail(r.email))); if (x) { r.state = "exists"; r.info = `Already in the CRM: ${leadRef(x.no)}`; } }
  }
  const n = (s: ImportRow["state"]) => rows.filter((r) => r.state === s).length;
  return { columns: [...col.keys()], rows, counts: { new: n("new"), exists: n("exists"), repeat: n("repeat"), error: n("error") } };
}
export type ImportPreview = Awaited<ReturnType<typeof previewImport>>;

/** Saves the new rows as unassigned leads (or by the automatic assignment rules when they are on). People already in the CRM are left as they are. */
export async function runImport(a: Actor, file: { name: string; data: Buffer }, campaign: string) {
  const p = await previewImport(a, file);
  const { createLead } = await import("@/server/crm/leads");
  let made = 0, existing = 0;
  for (const r of p.rows) {
    if (r.state !== "new") continue;
    const x = await createLead({ name: r.name || r.company || r.mobile || r.email, mobile: r.mobile || null, email: r.email || null, company: r.company || null, city: r.city || null, volume: r.volume || null, interest: r.interest || null, note: r.note || null,
      source: "import", campaign: r.campaign || campaign.trim().slice(0, 100) || file.name.slice(0, 100) }, a.userId);
    if (x.existing) existing++; else made++;
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.import", targetType: "crm_lead", targetId: "import", details: { file: file.name.slice(0, 100), made, existing, skipped: p.rows.length - made - existing } });
  return { made, existing, skipped: p.rows.length - made - existing };
}
