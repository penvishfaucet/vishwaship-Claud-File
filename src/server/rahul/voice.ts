import "server-only";
import { activeService } from "@/server/integrations/services";
import { RAHUL_DEFAULTS, type RahulSettings, speakable } from "@/lib/rahul";
import { safeFetch } from "@/server/security/safe-fetch";
import { RahulError } from "./brain";

/** Rahul's voice: Sarvam text-to-speech (Admin → API Keys & Services → Sarvam). docs.sarvam.ai/api-reference/text-to-speech/convert */
const URL_TTS = "https://api.sarvam.ai/text-to-speech";
export const VOICE_MODEL = "bulbul:v4-flash";
type Fetch = (url: string, init: RequestInit & { timeoutMs?: number; allowedHosts?: string[] }) => Promise<Response>;
let http: Fetch = safeFetch;
/** Test hook, shared with line.ts. */
export const __setRahulFetch = (f: Fetch | null) => { http = f ?? safeFetch; };
export const rahulFetch: Fetch = (u, i) => http(u, i);

export const voiceReady = async () => !!(await activeService("sarvam"));

/** "browser" = MP3, "phone" = raw 8 kHz mu-law, what the phone line plays. */
export type SoundKind = "browser" | "phone";
async function tts(apiKey: string, text: string, s: Pick<RahulSettings, "voice" | "speed">, kind: SoundKind): Promise<Buffer> {
  let r: Response;
  try {
    r = await rahulFetch(URL_TTS, {
      method: "POST", headers: { "content-type": "application/json", "api-subscription-key": apiKey }, allowedHosts: ["api.sarvam.ai"], timeoutMs: 15_000,
      body: JSON.stringify({ text, language_code: "hi-IN", model: VOICE_MODEL, speaker: s.voice, pace: s.speed, speech_sample_rate: kind === "phone" ? 8000 : 24000, output_audio_codec: kind === "phone" ? "mulaw" : "mp3" }),
    });
  } catch { throw new RahulError("Sarvam से आवाज़ समय पर नहीं आई।"); }
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new RahulError(r.status === 403 || r.status === 401 ? "Sarvam ने key नहीं मानी: Admin → API Keys & Services → Sarvam देखें।"
      : r.status === 402 ? "Sarvam का बैलेंस खत्म है। Sarvam में पैसे डालें।"
      : r.status === 429 ? "Sarvam अभी व्यस्त है। थोड़ी देर बाद करें।" : `Sarvam error ${r.status}${j?.error?.message ? `: ${j.error.message}` : ""}`.slice(0, 240));
  }
  const j = (await r.json().catch(() => null)) as { audios?: string[] } | null;
  const sound = Buffer.concat((j?.audios ?? []).map((a) => withoutWavHeader(Buffer.from(a, "base64"))));
  if (!sound.length) throw new RahulError("Sarvam ने खाली आवाज़ भेजी।");
  return sound;
}

/** The phone line wants bare samples; a WAV header would be heard as a click. */
export function withoutWavHeader(b: Buffer): Buffer {
  if (b.toString("latin1", 0, 4) !== "RIFF") return b;
  const i = b.indexOf("data", 12, "latin1");
  return i < 0 ? b : b.subarray(i + 8);
}

/** Speaks `text`; null when Sarvam is not switched on. */
export async function speak(text: string, s: Pick<RahulSettings, "voice" | "speed">, kind: SoundKind): Promise<string | null> {
  const v = await activeService("sarvam");
  if (!v) return null;
  return (await tts(v.apiKey, speakable(text), s, kind)).toString("base64");
}

export async function testSarvamKey(apiKey: string): Promise<{ ok: boolean; message: string }> {
  try { await tts(apiKey, "नमस्ते।", RAHUL_DEFAULTS, "browser"); return { ok: true, message: "Connected: Sarvam spoke a test word" }; }
  catch (e) { return { ok: false, message: e instanceof RahulError ? e.message : `Could not reach Sarvam: ${(e as Error).message}`.slice(0, 200) }; }
}
