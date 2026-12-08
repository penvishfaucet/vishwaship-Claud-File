import { NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { KEEP_DAYS, backupStatus, runDailyBackup } from "@/server/backup/db-backup";
import { apiError } from "@/server/http";
import { storageDriver } from "@/server/storage";

export const maxDuration = 300;

/** The last 7 nights: which database backups exist (sizes only, nothing from inside them). */
export async function GET() {
  const s = await apiStaff("integrations.read");
  if (!s) return apiError(403, "forbidden", "You cannot view integrations");
  try {
    return NextResponse.json({ driver: storageDriver(), keepDays: KEEP_DAYS, days: await backupStatus(7) });
  } catch (e) {
    return apiError(502, "provider_error", (e as Error).message);
  }
}

/** Make today's backup now (does nothing when today's copy already exists). */
export async function POST() {
  const s = await apiStaff("integrations.write");
  if (!s) return apiError(403, "forbidden", "You cannot run backups");
  try {
    const r = await runDailyBackup();
    if (r.status === "made") await audit({ actorUserId: s.userId, actorKind: "staff", action: "db.backup", details: { day: r.day, ...r.info, ms: r.ms, manual: true } });
    return NextResponse.json(r);
  } catch (e) {
    return apiError(502, "provider_error", (e as Error).message);
  }
}
