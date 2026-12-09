import { NextResponse } from "next/server";
import { runExport } from "@/server/team/owner/exports";
import { apiTeam } from "@/server/team/session";

export const dynamic = "force-dynamic";

/**
 * CSV downloads. The rules live in src/server/team/owner/exports.ts: the person needs the "export" permission for that
 * kind of data, rows are limited to what they may see on screen, there is a daily limit and a row limit, and every
 * download (and refusal) is written to the download log and the audit log. Salary, KYC and bank details are never exported.
 */
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const ctx = await apiTeam();
  if (!ctx) return NextResponse.json({ error: "Please sign in to the team portal." }, { status: 401 });
  const out = await runExport(ctx, sp.get("kind") ?? "", Object.fromEntries(sp.entries()));
  if (!out.ok) return NextResponse.json({ error: out.error }, { status: out.status, headers: { "cache-control": "private, no-store" } });
  return new NextResponse(out.csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${out.fileName}"`, "cache-control": "private, no-store", "x-export-rows": String(out.rows), "x-export-truncated": out.truncated ? "1" : "0" } });
}
