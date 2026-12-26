import { NextResponse } from "next/server";
import { careStep, careVoice } from "@/server/care/line";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

/** Customer care line: Vobiz asks here what to do with a call (server/care/line.ts). */
async function handle(req: Request, { params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  const rl = await rateLimit(`care-line:${clientIp(req)}`, 900, 60); // every call comes from the same few Vobiz addresses
  if (!rl.ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const q = new URL(req.url).searchParams;
  if (step === "voice") {
    const mp3 = await careVoice(q.get("h") ?? "");
    return mp3 ? new NextResponse(new Uint8Array(mp3), { headers: { "content-type": "audio/mpeg", "cache-control": "public, max-age=31536000, immutable" } }) : NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const xml = await careStep(step, q.get("k") ?? "", q, req.method === "POST" ? new URLSearchParams((await req.text()).slice(0, 20_000)) : q);
  return xml === null ? NextResponse.json({ error: "not_found" }, { status: 404 }) : new NextResponse(xml, { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": "no-store" } });
}
export const GET = handle;
export const POST = handle;
