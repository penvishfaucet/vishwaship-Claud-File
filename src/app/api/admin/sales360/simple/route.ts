import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { S360Error } from "@/server/sales360/core";
import { workbookDownload } from "@/server/sales360/live-sheet";
import { excelUpload, moveToBox, saveCall, saveMessage, undoCall } from "@/server/sales360/simple";
import { fromIstInput, istShort } from "@/lib/crm";
import { boxLabel, nth } from "@/lib/simple-crm";

/**
 * Simple CRM (owner 2026-12-18). GET = Excel of all leads, one tab per position (owner / manager). POST JSON { op: "move" } = one lead into a
 * box, { op: "call" } = a call with its result, { op: "message" } = WhatsApp opened. POST form-data with "file" = the edited Excel applied. Who may do what is checked in server/sales360/simple.ts.
 */
const id = z.string().min(1).max(40), note = z.string().max(500).optional().default(""), when = z.string().max(20).optional().default("");
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("move"), id, box: z.string().max(20), note, at: when }),
  z.object({ op: z.literal("call"), id, result: z.string().max(20), note, at: when }),
  z.object({ op: z.literal("message"), id }),
  z.object({ op: z.literal("undo_call"), id }),
]);

const fail = (e: unknown) => {
  if (e instanceof S360Error) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 400, e.code, e.message);
  console.error("[sales360 simple]", (e as Error).message);
  return apiError(500, "internal_error", "Could not save — try again");
};

export async function GET() {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Sign in again");
  try {
    const { buf, name } = await workbookDownload(a);
    return new Response(buf, { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });
  } catch (e) { return fail(e); }
}

export async function POST(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Sign in again");
  try {
    if ((req.headers.get("content-type") ?? "").includes("multipart/form-data")) {
      const f = (await req.formData()).get("file");
      if (!(f instanceof File) || !f.size) return apiError(400, "validation_error", "Choose the Excel file first");
      if (f.size > 8 * 1024 * 1024) return apiError(400, "validation_error", "The file is too big (8 MB at most)");
      const r = await excelUpload(a, await f.arrayBuffer());
      return NextResponse.json({ ok: true, ...r });
    }
    const p = Body.safeParse(await req.json().catch(() => null));
    if (!p.success) return apiError(400, "validation_error", "Invalid request");
    if (p.data.op === "message") {
      const r = await saveMessage(a, p.data.id);
      return NextResponse.json({ ok: true, ...r, message: r.saved ? `${nth(r.msgs)} message saved` : "This message is already saved" });
    }
    if (p.data.op === "undo_call") {
      const r = await undoCall(a, p.data.id);
      return NextResponse.json({ ok: true, ...r, message: `Call taken back · now in "${boxLabel(r.box)}"` });
    }
    const at = p.data.at ? fromIstInput(p.data.at) : null;
    if (p.data.at && !at) return apiError(400, "validation_error", "Pick a valid date and time");
    if (p.data.op === "call") {
      const r = await saveCall(a, p.data.id, p.data.result, { note: p.data.note || null, at });
      return NextResponse.json({ ok: true, ...r, message: `${nth(r.calls)} call saved · now in "${boxLabel(r.box)}"${r.next ? ` · next call ${istShort(r.next)}` : ""}` });
    }
    const box = await moveToBox(a, p.data.id, p.data.box, { note: p.data.note || null, at });
    return NextResponse.json({ ok: true, box, message: `Moved to ${boxLabel(box)}` });
  } catch (e) { return fail(e); }
}
