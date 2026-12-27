import "server-only";
import type { CallFacts, RahulSettings, Turn } from "@/lib/rahul";
import { RahulError, rahulTurn, type RahulTurn } from "./brain";
import { type SoundKind, speak } from "./voice";

/**
 * One turn as one JSON line per event: {say, audio} for each sentence as soon as its sound is ready, then {done}.
 * Used by the practice page and by the phone line. Sentences are voiced at the same time but sent in order.
 * The caller may ask before it is sure the buyer has finished and then drop the request: `signal` stops Claude as well.
 */
export function liveTurn(o: { facts: CallFacts; turns: Turn[]; cfg: RahulSettings; kind: SoundKind; signal: AbortSignal; done?: (r: RahulTurn) => unknown; after?: (r: RahulTurn) => Promise<void> }) {
  const enc = new TextEncoder(), { signal } = o;
  const body = new ReadableStream<Uint8Array>({
    async start(c) {
      let open = true;
      const send = (x: unknown) => { if (open && !signal.aborted) try { c.enqueue(enc.encode(`${JSON.stringify(x)}\n`)); } catch { open = false; } };
      let line: Promise<void> = Promise.resolve(), given = 0;
      const voice = (say: string) => {
        given++;
        const sound = speak(say, o.cfg, o.kind).then((audio) => ({ audio, voiceError: "" }), (e: Error) => ({ audio: null, voiceError: e.message }));
        line = line.then(async () => send({ say, ...(await sound) }));
      };
      try {
        const r = await rahulTurn(o.facts, o.turns, { settings: o.cfg, signal, onSentence: voice });
        if (!given) voice(r.say);
        await line;
        send({ done: o.done ? o.done(r) : r });
        if (!signal.aborted) await o.after?.(r);
      } catch (e) {
        await line;
        if (!signal.aborted && !(e instanceof RahulError)) console.error("[rahul] live", (e as Error).message);
        send({ error: e instanceof RahulError ? e.message : "कुछ गड़बड़ हुई। फिर से कोशिश करें।" });
      }
      open = false;
      try { c.close(); } catch { /* the caller has gone */ }
    },
  });
  return new Response(body, { headers: { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" } });
}
