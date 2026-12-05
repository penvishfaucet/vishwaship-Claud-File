import { NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { markRemitsUploaded, remitRefsOfFile } from "@/server/cod/delhivery-mail";
import { COD_COURIERS, codRowsFromGrid, codRowsFromMail, fileTotals, importNewCodReceipts, type CodCourier } from "@/server/cod/receipts";
import { apiError } from "@/server/http";
import { parseCsv, parseXlsx } from "@/server/orders/bulk";

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Courier COD remittance: upload the courier's file (Shipmozo panel export, Delhivery attachment: .xlsx / .csv) or paste
 * the remittance e-mail. Preview first (commit = "false" writes nothing), then record it. Only AWBs of our portal not
 * recorded before are recorded; a Delhivery report marks its remittance mail as uploaded.
 */
export async function POST(req: Request) {
  const s = await apiStaff("cod.remit");
  if (!s) return apiError(403, "forbidden", "You cannot record courier COD");
  let form: FormData;
  try { form = await req.formData(); } catch { return apiError(400, "validation_error", "Send the file as a form upload"); }
  const commit = form.get("commit") === "true";
  // which courier sent the file (owner 2026-12-05: Delhivery, Shipmozo, Velocity …) — kept with the upload
  const courierRaw = String(form.get("courier") ?? "").trim().toLowerCase();
  if (!(COD_COURIERS as readonly string[]).includes(courierRaw)) return apiError(422, "validation_error", "Choose the courier the file is from");
  const courier = courierRaw as CodCourier;
  const file = form.get("file");
  const pasted = String(form.get("text") ?? "").trim();
  let rows; let refs: string[] = []; let fileName: string | null = null; let source: "courier_file" | "delhivery_mail" = "courier_file";
  if (file instanceof File && file.size) {
    if (file.size > MAX_BYTES) return apiError(413, "validation_error", "File is larger than 5 MB");
    fileName = file.name.slice(0, 200);
    const buf = Buffer.from(await file.arrayBuffer());
    const isXlsx = buf[0] === 0x50 && buf[1] === 0x4b; // zip
    let grid: string[][];
    try { grid = isXlsx ? await parseXlsx(buf) : parseCsv(buf.toString("utf8").replace(/^\uFEFF/, "")); }
    catch { return apiError(400, "validation_error", "Could not read the file. Upload the courier's .xlsx or .csv as downloaded."); }
    const r = codRowsFromGrid(grid);
    if (r.error) return apiError(400, "validation_error", r.error);
    rows = r.rows;
    refs = remitRefsOfFile(grid, fileName);
  } else if (pasted) {
    source = "delhivery_mail";
    rows = codRowsFromMail(String(form.get("subject") ?? "COD remittance"), pasted.slice(0, 500_000));
    if (!rows.length) return apiError(400, "validation_error", "No AWB with a COD amount found in the pasted text");
  } else return apiError(400, "validation_error", "Choose the courier's file or paste the remittance e-mail");
  if (!rows.length) return apiError(400, "validation_error", "The file has no AWB rows");
  // the remittance numbers go into the import's file name, so its Delhivery mail leaves the pending list
  const tagged = fileName && refs.length && !refs.every((x) => fileName!.toUpperCase().includes(x)) ? `${fileName.slice(0, 120)} [${refs.join(" ")}]`.slice(0, 250) : fileName;
  const totals = fileTotals(rows);
  const r = await importNewCodReceipts(rows, { source, fileName: tagged, actorUserId: s.userId, commit, courier, ...totals });
  if (commit) await markRemitsUploaded(refs);
  if (commit) await audit({ actorUserId: s.userId, actorKind: "staff", action: "admin.cod_receipts_import", targetType: "cod_receipt_import", targetId: r.importId ?? undefined, details: { fileName, courier, fileRows: totals.fileRows, fileTotalPaise: totals.fileTotalPaise, refs, rows: rows.length, skipped: r.skipped, matched: r.matched, flagged: r.flagged, totalPaise: r.totalPaise } });
  return NextResponse.json({ ...r, courier, ...totals });
}
