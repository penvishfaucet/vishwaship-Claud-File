import { NextResponse } from "next/server";
import { eq, inArray } from "drizzle-orm";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { markPayoutsPaid } from "@/server/cod/payouts";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { parseCsv, parseXlsx } from "@/server/orders/bulk";

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * POST /api/admin/cod/utr-upload (form: file, commit) — the NEFT file back with the UTR column filled (or the bank's
 * response file with "Payout ID" + "UTR"). Preview first; commit marks each payout paid with its own UTR, and each client
 * gets the "remittance cleared" email with the Excel + PDF statement. Only scheduled payouts change; the amount in the
 * file must equal the payout's net amount (a mismatch is skipped, never paid differently).
 */
export async function POST(req: Request) {
  const s = await apiStaff("cod.remit");
  if (!s) return apiError(403, "forbidden", "You cannot mark payouts paid");
  let form: FormData;
  try { form = await req.formData(); } catch { return apiError(400, "validation_error", "Send the file as a form upload"); }
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) return apiError(400, "validation_error", "Choose the NEFT file with the UTR column filled");
  if (file.size > 10 * 1024 * 1024) return apiError(413, "validation_error", "File is larger than 10 MB");
  const buf = Buffer.from(await file.arrayBuffer());
  let grid: string[][];
  try { grid = buf[0] === 0x50 && buf[1] === 0x4b ? await parseXlsx(buf) : parseCsv(buf.toString("utf8").replace(/^﻿/, "")); }
  catch { return apiError(400, "validation_error", "Could not read the file (.xlsx or .csv)"); }
  const header = (grid[0] ?? []).map(norm);
  const iId = header.findIndex((h) => /^payout id$/.test(h)), iUtr = header.findIndex((h) => /\butr\b|bank ref|reference/.test(h) && !/payout/.test(h)), iAmt = header.findIndex((h) => /^amount/.test(h));
  if (iId < 0 || iUtr < 0) return apiError(400, "validation_error", "The file needs a \"Payout ID\" column and a \"UTR\" column (use the NEFT file downloaded here)");
  const want = grid.slice(1).map((r) => ({ id: String(r[iId] ?? "").trim(), utr: String(r[iUtr] ?? "").trim(), amount: iAmt >= 0 ? Math.round(Number(String(r[iAmt] ?? "").replace(/[^0-9.]/g, "")) * 100) : null })).filter((r) => /^rem/.test(r.id));
  const db = await getDb();
  const found = want.length ? await db.select({ id: schema.codRemittances.id, status: schema.codRemittances.status, net: schema.codRemittances.netPaise, name: schema.orgs.businessName })
    .from(schema.codRemittances).innerJoin(schema.orgs, eq(schema.orgs.id, schema.codRemittances.orgId)).where(inArray(schema.codRemittances.id, want.map((w) => w.id))) : [];
  const by = new Map(found.map((f) => [f.id, f]));
  const rows = want.map((w) => {
    const f = by.get(w.id);
    const problem = !f ? "Payout not found" : f.status !== "scheduled" ? (f.status === "paid" ? "Already paid" : `Payout is ${f.status}`) : !/^[A-Za-z0-9/-]{6,40}$/.test(w.utr) ? (w.utr ? "UTR looks wrong" : "No UTR yet") : w.amount != null && Number.isFinite(w.amount) && w.amount !== f.net ? `Amount ${(w.amount / 100).toFixed(2)} differs from the payout (${(f.net / 100).toFixed(2)})` : null;
    return { id: w.id, client: f?.name ?? "", netPaise: f?.net ?? 0, utr: w.utr, ok: !problem, problem };
  });
  const ok = rows.filter((r) => r.ok);
  if (form.get("commit") !== "true") return NextResponse.json({ rows, ready: ok.length, totalPaise: ok.reduce((t, r) => t + r.netPaise, 0) });
  const done = await markPayoutsPaid(ok.map((r) => ({ id: r.id, reference: r.utr })));
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "admin.cod_utr_upload", details: { file: file.name.slice(0, 120), paid: done.length, totalPaise: done.reduce((t, r) => t + r.netPaise, 0) } });
  return NextResponse.json({ rows, paid: done.length, totalPaise: done.reduce((t, r) => t + r.netPaise, 0) });
}
