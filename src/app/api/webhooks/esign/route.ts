import { NextResponse } from "next/server";
import { esignProvider } from "@/server/team/hiring/esign";
import { processSignatureEvent } from "@/server/team/hiring/offers";
import { portalSwitchOn } from "@/server/team/session";

export const dynamic = "force-dynamic";
/**
 * E-signature provider callback. The signature is checked against the RAW body; a forged or unsigned call is refused.
 * A repeated callback is recognised by the provider's event id and changes nothing. Only a verified "signed" event
 * for the exact approved document can mark an offer as signed. Today only the mock provider exists.
 */
export async function POST(req: Request) {
  if (!(await portalSwitchOn())) return NextResponse.json({ error: "not found" }, { status: 404 });
  const raw = await req.text();
  const cb = esignProvider().verifyCallback(raw, req.headers.get("x-esign-signature"));
  if (!cb) return NextResponse.json({ error: "invalid signature" }, { status: 400 });
  const result = await processSignatureEvent(cb, { simulated: esignProvider().simulated });
  if (result === "unknown") return NextResponse.json({ error: "unknown reference" }, { status: 404 });
  if (result === "mismatch") return NextResponse.json({ error: "document does not match the approved offer" }, { status: 409 });
  return NextResponse.json({ ok: true, duplicate: result === "duplicate" });
}
