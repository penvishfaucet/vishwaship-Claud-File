import { NextResponse } from "next/server";
import { z } from "zod";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { getRahulSettings, RahulError, rahulTurn, saveRahulSettings } from "@/server/rahul/brain";
import { lastCall, placeTestCall } from "@/server/rahul/line";
import { speak } from "@/server/rahul/voice";
import { rateLimit } from "@/server/security/rate-limit";
import { type CallFacts, cleanRahulSettings, RAHUL_MAX_LINES, type RahulSettings, type Turn } from "@/lib/rahul";

const t = (n: number) => z.string().trim().max(n);
const Facts = z.object({ buyerName: t(60).min(1), storeName: t(100), product: t(100), courier: t(60), codAmount: z.number().min(0).max(1_000_000), address: t(300), failReason: t(200), attempt: z.number().int().min(1).max(9) });
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("turn"), facts: Facts, live: z.boolean().optional(),
    turns: z.array(z.object({ who: z.enum(["rahul", "buyer"]), text: t(1000).min(1) })).min(2).max(RAHUL_MAX_LINES * 2) }),
  z.object({ op: z.literal("speak"), text: t(300).min(1), voice: t(60).optional(), speed: z.number().min(0.7).max(1.4).optional() }),
  z.object({ op: z.literal("call"), facts: Facts }),
  z.object({ op: z.literal("last_call") }),
  z.object({ op: z.literal("settings"), name: t(30), training: t(6000), speed: z.number().min(0.7).max(1.4), voice: t(60).optional() }),
]);

/**
 * The same turn as one JSON line per event: {say, audio} for each sentence as soon as its sound is ready, then {done}.
 * Sentences are voiced at the same time but sent in order. The page may ask before it is sure the buyer has finished and
 * then drop the request: `signal` stops Claude as well.
 */
function liveTurn(facts: CallFacts, turns: Turn[], cfg: RahulSettings, signal: AbortSignal) {
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      let open = true;
      const send = (o: unknown) => { if (open && !signal.aborted) try { c.enqueue(enc.encode(`${JSON.stringify(o)}\n`)); } catch { open = false; } };
      let line: Promise<void> = Promise.resolve(), given = 0;
      const voice = (say: string) => {
        given++;
        const sound = speak(say, cfg, "browser").then((audio) => ({ audio, voiceError: "" }), (e: Error) => ({ audio: null, voiceError: e.message }));
        line = line.then(async () => send({ say, ...(await sound) }));
      };
      try {
        const r = await rahulTurn(facts, turns, { settings: cfg, signal, onSentence: voice });
        if (!given) voice(r.say);
        await line;
        send({ done: r });
      } catch (e) {
        await line;
        if (!signal.aborted && !(e instanceof RahulError)) console.error("[rahul] live", (e as Error).message);
        send({ error: e instanceof RahulError ? e.message : "कुछ गड़बड़ हुई। फिर से कोशिश करें।" });
      }
      open = false;
      try { c.close(); } catch { /* the page has gone */ }
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}

/** Admin → Rahul: practice calls, and test calls to the one number saved with the Vobiz keys. No order, NDR case or courier is touched. */
export async function POST(req: Request) {
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const b = p.data;
  const s = await apiStaff(b.op === "settings" || b.op === "call" ? "integrations.write" : "tickets.write");
  if (!s) return apiError(403, "forbidden", "You don't have permission for this");
  if (b.op === "settings") {
    const settings = await saveRahulSettings(b);
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "rahul.settings", details: { name: settings.name, speed: settings.speed, voice: settings.voice, trainingLength: settings.training.length } });
    return NextResponse.json({ ok: true, settings });
  }
  try {
    if (b.op === "last_call") return NextResponse.json({ ok: true, call: await lastCall() });
    if (b.op === "call") {
      const lim = await rateLimit(`rahul-call:${s.userId}`, 20, 3600);
      if (!lim.ok) return apiError(429, "rate_limited", "एक घंटे में बहुत कॉल हो गईं। थोड़ी देर बाद करें।");
      const call = await placeTestCall(b.facts);
      await audit({ actorUserId: s.userId, actorKind: "staff", action: "rahul.test_call", details: { callId: call.id } });
      return NextResponse.json({ ok: true, call });
    }
    const rl = await rateLimit(`rahul:${s.userId}`, 400, 3600); // each line costs a little Claude and Sarvam credit
    if (!rl.ok) return apiError(429, "rate_limited", "एक घंटे में बहुत टेस्ट हो गए। थोड़ी देर बाद करें।");
    const cfg = await getRahulSettings();
    if (b.op === "speak") return NextResponse.json({ ok: true, audio: await speak(b.text, cleanRahulSettings({ voice: b.voice, speed: b.speed }, cfg), "browser") });
    if (b.turns[b.turns.length - 1].who !== "buyer") return apiError(422, "validation_error", "The buyer speaks before Rahul answers");
    if (b.live) return liveTurn(b.facts, b.turns, cfg, req.signal);
    const r = await rahulTurn(b.facts, b.turns);
    // no sound is not an error here: the browser's own voice reads the line instead
    let audio: string | null = null, voiceError = "";
    try { audio = await speak(r.say, cfg, "browser"); } catch (e) { voiceError = (e as Error).message; }
    return NextResponse.json({ ok: true, ...r, audio, voiceError });
  } catch (e) {
    if (e instanceof RahulError) return apiError(502, "provider_error", e.message);
    console.error("[rahul]", b.op, (e as Error).message);
    return apiError(500, "internal_error", "कुछ गड़बड़ हुई। फिर से कोशिश करें।");
  }
}
