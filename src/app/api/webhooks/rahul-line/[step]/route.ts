import { NextResponse } from "next/server";
import { z } from "zod";
import { answerXml, hungUp, lineServerOk, lineStart, lineTurn } from "@/server/rahul/line";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

const no = (status: number, error: string) => NextResponse.json({ error }, { status });
const Id = z.object({ c: z.string().max(40), t: z.string().max(80) });
const TurnBody = Id.extend({ turns: z.array(z.object({ who: z.enum(["rahul", "buyer"]), text: z.string().trim().min(1).max(1000) })).min(2).max(40) });

/**
 * Rahul's phone line. `answer` and `hangup` are called by Vobiz with the one-time token of the call;
 * `start` and `turn` by our voice server, which also sends its password.
 */
export async function POST(req: Request, { params }: { params: Promise<{ step: string }> }) {
  const { step } = await params;
  const rl = await rateLimit(`rahul-line:${clientIp(req)}`, 300, 60);
  if (!rl.ok) return no(429, "rate_limited");
  if (step === "answer" || step === "hangup") {
    const q = new URL(req.url).searchParams, c = q.get("c") ?? "", t = q.get("t") ?? "";
    if (step === "answer") return new NextResponse(await answerXml(c, t), { headers: { "content-type": "application/xml; charset=utf-8" } });
    const f = new URLSearchParams((await req.text()).slice(0, 20_000));
    await hungUp(c, t, f.get("CallStatus") ?? "", f.get("HangupCause") ?? f.get("HangupCauseName") ?? "");
    return NextResponse.json({ ok: true });
  }
  if (step !== "start" && step !== "turn") return no(404, "not_found");
  if (!(await lineServerOk((req.headers.get("authorization") ?? "").replace(/^Bearer /, "")))) return no(401, "unauthorized");
  const p = (step === "turn" ? TurnBody : Id).safeParse(await req.json().catch(() => null));
  if (!p.success) return no(400, "bad_request");
  try {
    if ("turns" in p.data) return (await lineTurn(p.data.c, p.data.t, p.data.turns as never, req.signal)) ?? no(404, "no_such_call");
    const r = await lineStart(p.data.c, p.data.t);
    return r ? NextResponse.json(r) : no(404, "no_such_call");
  } catch (e) {
    console.error("[rahul-line]", step, (e as Error).message);
    return no(502, "failed");
  }
}
