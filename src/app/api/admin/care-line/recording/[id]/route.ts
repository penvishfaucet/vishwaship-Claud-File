import { NextResponse } from "next/server";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { careRecording } from "@/server/care/line";
import { apiError } from "@/server/http";

/** Plays one customer care recording to staff. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("tickets.read");
  if (!s) return apiError(403, "forbidden", "You don't have permission for this");
  const { id } = await params;
  const r = await careRecording(id).catch((e) => { console.error("[care-line] recording", (e as Error).message); return null; });
  if (!r) return apiError(404, "not_found", "रिकॉर्डिंग नहीं मिली। थोड़ी देर बाद देखें।");
  const b = Buffer.from(await r.arrayBuffer());
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "care_line.recording_opened", targetType: "care_call", targetId: id });
  // Vobiz: the file may be WAV even when MP3 was asked for
  return new NextResponse(new Uint8Array(b), { headers: { "content-type": b.toString("latin1", 0, 4) === "RIFF" ? "audio/wav" : "audio/mpeg", "cache-control": "private, no-store" } });
}
