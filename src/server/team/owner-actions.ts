"use server";
import { run, str } from "./action-helpers";
import { saveDataSettings } from "./owner/exports";
import { backupNow, removeExpiredCandidates, setDeliveryMode } from "./owner/retention";

/** Buttons on the "Data and downloads" page. Each service checks the permission itself. */
export async function dataSettingsSaveAction(fd: FormData) {
  return run(fd, "Saved. The change is recorded in the audit log.", async (ctx) => { await saveDataSettings(ctx, { exportsPerDay: Number(str(fd, "exportsPerDay")), exportMaxRows: Number(str(fd, "exportMaxRows")) }); }, "/team/admin/data/");
}
export async function backupNowAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await backupNow(ctx); return r.status === "made" ? "Today's backup was made." : r.status === "exists" ? "Today's backup already exists." : "A backup is being made right now. Check again in a few minutes."; }, "/team/admin/data/");
}
export async function candidateDataRemoveAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    if (str(fd, "sure") !== "yes") return "/team/admin/data/?err=" + encodeURIComponent("Tick the box to confirm that this cannot be undone.");
    const r = await removeExpiredCandidates(ctx, str(fd, "reason"));
    return `Removed the personal data of ${r.candidates} ${r.candidates === 1 ? "candidate" : "candidates"} (${r.files} files, ${r.notes} notes).${r.left ? ` ${r.left} more are due: run it again.` : ""}`;
  }, "/team/admin/data/");
}
export async function deliveryModeAction(fd: FormData) {
  return run(fd, "", async (ctx) => ((await setDeliveryMode(ctx, str(fd, "mode"), str(fd, "reason"))) === "live" ? "Messages are now live. Emails from the portal reach real people." : "Practice mode is on. Nothing from the portal reaches real people."), "/team/admin/automation/");
}
