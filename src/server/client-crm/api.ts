import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { rateLimit } from "@/server/security/rate-limit";
import { fromIstInput, istShort } from "@/lib/crm";
import { clientBoxLabel } from "@/lib/client-crm";
import { presetTime } from "@/lib/sales360";
import { nth } from "@/lib/simple-crm";
import type { CrmActor } from "./actor";
import { disconnect } from "./connections";
import { CrmError, addLead, addNote, assign, moveToBox, saveCall, saveMessage, saveSettings, setFollowUp, setQuality, undoCall, updateProfile } from "./core";
import { download, upload } from "./excel";
import { choosePage, connectMetaToken, pollNow } from "./meta";
import { addStaff, changeOwnPassword, editStaff, setStaffActive } from "./staff";
import { chatToLead, connectWhatsApp, send } from "./whatsapp";

/**
 * One API for both doors of a Client CRM: /api/portal/crm/ (account owner) and /api/client-crm/ (their staff). The
 * account comes only from the actor (the login); no request can name another account. Same op names as Admin's CRM, so
 * the same screens work on both.
 */
const id = z.string().regex(/^[\w-]{3,60}$/), txt = (n: number) => z.string().max(n).optional().default("");
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), id, box: z.string().max(20), note: txt(500), at: txt(20) }),
  z.object({ op: z.literal("call"), id, result: z.string().max(20), note: txt(500), at: txt(20) }),
  z.object({ op: z.literal("message"), id }),
  z.object({ op: z.literal("wa_opened"), id }),
  z.object({ op: z.literal("undo_call"), id }),
  z.object({ op: z.literal("assign"), id, to: txt(60), reason: txt(60) }),
  z.object({ op: z.literal("bulk_assign"), ids: z.array(id).min(1).max(100), to: txt(60) }),
  z.object({ op: z.literal("followup"), id, preset: txt(10), at: txt(20), note: txt(1000) }),
  z.object({ op: z.literal("note"), id, body: z.string().max(2000) }),
  z.object({ op: z.literal("quality"), id, quality: z.string().max(20) }),
  z.object({ op: z.literal("profile"), id, name: z.string().max(120), mobile: txt(20), email: txt(120), city: txt(80), company: txt(120), interest: txt(300) }),
  z.object({ op: z.literal("add_lead"), name: z.string().trim().min(1, "Write the name").max(120), mobile: z.string().max(20), email: txt(120), city: txt(80), company: txt(120), interest: txt(300), source: z.enum(["manual", "call", "referral", "website", "whatsapp"]).optional(), note: txt(1000) }),
  z.object({ op: z.literal("settings"), autoAssign: z.boolean().optional(), messages: z.array(z.object({ key: z.string().max(30), label: z.string().trim().min(1).max(40), text: z.string().trim().min(1).max(1500) })).max(6).optional() }),
  z.object({ op: z.literal("staff_add"), name: z.string().max(80), mobile: z.string().max(20), email: txt(120), role: z.enum(["manager", "executive"]), password: z.string().max(128) }),
  z.object({ op: z.literal("staff_edit"), id, role: z.enum(["manager", "executive"]).optional(), getsLeads: z.boolean().optional(), password: z.string().max(128).optional() }),
  z.object({ op: z.literal("staff_active"), id, active: z.boolean() }),
  z.object({ op: z.literal("password"), old: z.string().max(200), password: z.string().max(128) }),
  z.object({ op: z.literal("meta_connect"), pageId: z.string().max(40), token: z.string().max(1200) }),
  z.object({ op: z.literal("meta_page"), pageId: z.string().max(40) }),
  z.object({ op: z.literal("meta_sync") }),
  z.object({ op: z.literal("disconnect"), kind: z.enum(["meta", "whatsapp"]) }),
  z.object({ op: z.literal("wa_connect"), phoneNumberId: z.string().max(40), wabaId: z.string().max(40), token: z.string().max(1200), appSecret: z.string().max(80) }),
  z.object({ op: z.literal("wa_send"), id, text: txt(4096), template: txt(120) }),
  z.object({ op: z.literal("chat_to_lead"), mobile: z.string().regex(/^\d{8,15}$/) }),
]);
type Op = z.output<typeof Body>;
/** Ops that ask Meta, hash a password or send a message: limited per account. */
const LIMIT: Partial<Record<Op["op"], [number, number]>> = { meta_connect: [10, 600], meta_page: [10, 600], meta_sync: [10, 600], wa_connect: [10, 600], wa_send: [60, 60], staff_add: [20, 3600], staff_edit: [60, 3600], password: [6, 900], add_lead: [60, 60] };

const time = (s: string) => { const d = s ? fromIstInput(s) : null; if (s && !d) throw new CrmError("Pick a valid date and time"); return d; };
const plural = (n: number) => `${n} lead${n === 1 ? "" : "s"}`;

async function run(a: CrmActor, p: Op): Promise<{ message: string } & Record<string, unknown>> {
  switch (p.op) {
    case "move": { const box = await moveToBox(a, p.id, p.box, { note: p.note, at: time(p.at) }); return { box, message: `Moved to ${clientBoxLabel(box)}` }; }
    case "call": { const r = await saveCall(a, p.id, p.result, { note: p.note, at: time(p.at) }); return { ...r, message: `${nth(r.calls)} call saved · now in "${clientBoxLabel(r.box)}"${r.next ? ` · next call ${istShort(r.next)}` : ""}` }; }
    case "message": case "wa_opened": return { message: (await saveMessage(a, p.id)) ? "Message saved" : "This message is already saved" };
    case "undo_call": { const r = await undoCall(a, p.id); return { ...r, message: `Call taken back · now in "${clientBoxLabel(r.box)}"` }; }
    case "assign": await assign(a, [p.id], p.to || null, p.reason); return { message: p.to ? "Lead given to the salesman" : "Salesman removed" };
    case "bulk_assign": return { message: `${plural(await assign(a, p.ids, p.to || null))} changed` };
    case "followup": { const at = p.preset ? presetTime(p.preset) : time(p.at); if (!at) throw new CrmError("Pick a time"); await setFollowUp(a, p.id, at, p.note); return { message: `Follow-up set for ${istShort(at)}` }; }
    case "note": await addNote(a, p.id, p.body); return { message: "Note saved" };
    case "quality": await setQuality(a, p.id, p.quality); return { message: "Priority saved" };
    case "profile": await updateProfile(a, p.id, p); return { message: "Details saved" };
    case "add_lead": { const r = await addLead(a, p); return { ...r, message: r.existing ? "This number is already a lead: opened again" : "Lead added" }; }
    case "settings": await saveSettings(a, p); return { message: "Saved" };
    case "staff_add": await addStaff(a, p); return { message: "Staff member added. Give them the login address, mobile number and password." };
    case "staff_edit": await editStaff(a, p.id, p); return { message: p.password ? "New password saved. They must sign in again." : "Saved" };
    case "staff_active": { const n = await setStaffActive(a, p.id, p.active); return { message: p.active ? "Login switched on" : `Login switched off${n ? ` · ${plural(n)} back in Ready to Assign` : ""}` }; }
    case "password": await changeOwnPassword(a, p.old, p.password); return { message: "Password changed" };
    case "meta_connect": { const r = await connectMetaToken(a, p); return { message: `${r.name} connected · ${r.forms} lead form${r.forms === 1 ? "" : "s"} found. Leads of the last 30 days are coming now.` }; }
    case "meta_page": { const r = await choosePage(a, p.pageId); return { message: `${r.name} connected · ${r.forms} lead form${r.forms === 1 ? "" : "s"} found. Leads of the last 30 days are coming now.` }; }
    case "meta_sync": await pollNow(a); return { message: "Checking Meta for new leads. Reload in a minute." };
    case "disconnect": await disconnect(a, p.kind); return { message: "Disconnected. The saved token is deleted; your leads stay." };
    case "wa_connect": return { message: `${await connectWhatsApp(a, p)} connected. Now add the webhook in Meta (step 2), so replies come here.` };
    case "wa_send": await send(a, p.id, p); return { message: "Sent" };
    case "chat_to_lead": return { id: await chatToLead(a, p.mobile), message: "Added as a lead" };
  }
}
const fail = (e: unknown) => {
  if (e instanceof CrmError) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 400, e.code, e.message);
  console.error("[client crm]", (e as Error).message);
  return apiError(500, "internal_error", "Could not save — try again");
};
const signIn = () => apiError(401, "unauthorized", "Sign in again");

export async function crmGet(a: CrmActor | null) {
  if (!a) return signIn();
  try {
    return new Response(new Uint8Array(await download(a)), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="leads-${new Date().toISOString().slice(0, 10)}.xlsx"`, "cache-control": "no-store" } });
  } catch (e) { return fail(e); }
}
export async function crmPost(req: Request, a: CrmActor | null) {
  if (!a) return signIn();
  try {
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const f = (await req.formData()).get("file");
      if (!(f instanceof File) || !f.size) return apiError(400, "validation_error", "Choose the Excel file first");
      if (f.size > 5 * 1024 * 1024) return apiError(400, "validation_error", "The file is too big (5 MB at most)");
      return NextResponse.json({ ok: true, ...(await upload(a, await f.arrayBuffer())) });
    }
    const p = Body.safeParse(await req.json().catch(() => null));
    if (!p.success) return apiError(400, "validation_error", p.error.issues[0]?.code === "too_small" ? p.error.issues[0].message : "Invalid request");
    const lim = LIMIT[p.data.op];
    if (lim && !(await rateLimit(`ccrm:${a.orgId}:${p.data.op}`, lim[0], lim[1])).ok) return apiError(429, "rate_limited", "Too many tries. Please wait a few minutes.");
    return NextResponse.json({ ok: true, ...(await run(a, p.data)) });
  } catch (e) { return fail(e); }
}
