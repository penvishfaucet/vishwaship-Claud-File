import { NextResponse } from "next/server";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { apiError, parseJson } from "@/server/http";
import { importHistoryFile, PARTNERS, syncShiprocketHistory, type Partner } from "@/server/risk/partner-history";

/**
 * Delivery history from the courier partners (risk ratio at booking).
 * op "check": read an uploaded panel export and show what was understood (nothing saved); "save": the same, saved;
 * "sync": pull the Shiprocket order list now.
 */
export async function POST(req: Request) {
  const s = await apiStaff("integrations.write");
  if (!s) return apiError(403, "forbidden", "You cannot change courier integrations");
  const p = await parseJson(req, z.object({
    op: z.enum(["check", "save", "sync"]),
    provider: z.enum(Object.keys(PARTNERS) as [Partner, ...Partner[]]).optional(),
    file: z.string().max(22_000_000).optional(), // base64, ≤ ~15 MB
  }));
  if (!p.ok) return p.res;
  if (p.data.op === "sync") {
    const r = await syncShiprocketHistory();
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "risk.partner_history_sync", targetType: "setting", targetId: "partner_history", details: { ...r } });
    return NextResponse.json(r);
  }
  if (!p.data.provider || !p.data.file) return apiError(400, "validation_error", "Choose the courier partner and the file");
  const buf = Buffer.from(p.data.file, "base64");
  if (!buf.length) return apiError(400, "validation_error", "The file is empty");
  const r = await importHistoryFile(p.data.provider, buf, p.data.op === "save");
  if (r.error) return apiError(400, "validation_error", r.error);
  if (p.data.op === "save") await audit({ actorUserId: s.userId, actorKind: "staff", action: "risk.partner_history_import", targetType: "setting", targetId: "partner_history", details: { provider: r.provider, rows: r.rows, saved: r.saved, skipped: r.skipped } });
  return NextResponse.json(r);
}
