import "server-only";
import { randomBytes } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { activeService } from "@/server/integrations/services";
import { safeEqual } from "@/server/security/crypto";
import { type CallFacts, LINE_PHRASES, NODS, openingLine, type PhoneCall, type Turn } from "@/lib/rahul";
import { getRahulSettings, RahulError } from "./brain";
import { liveTurn } from "./live";
import { rahulFetch, speak, voiceReady } from "./voice";

/**
 * Rahul on a real phone, phase 2: one test call at a time and only to the owner's own number saved with the Vobiz keys.
 *   page → Vobiz rings the number → answered: Vobiz asks `answerXml` → opens a live sound connection to the voice server
 *   (voice-line/server.mjs, a small VPS: this host accepts no incoming WebSockets) → that server hears with Sarvam and
 *   asks `lineTurn` here for every answer, so Claude, the rules and the keys stay in one place.
 * State of the last call: pricing_settings, key below. Real customer calls (phase 3) will get their own table.
 */
const KEY = "rahul_test_call";
const MAX_CALL_S = 300;
type Stored = PhoneCall & { facts: CallFacts; token: string };
const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
const hook = (step: "answer" | "hangup", c: Stored) => `${appUrl()}/api/webhooks/rahul-line/${step}/?c=${c.id}&t=${c.token}`;

async function load(): Promise<Stored | null> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  return (r?.value as Stored | undefined) ?? null;
}
/** Changes only the given fields, and only while `id` is still the current call. */
async function patch(id: string, p: Partial<Stored>) {
  const db = await getDb();
  await db.update(schema.pricingSettings).set({ value: sql`${schema.pricingSettings.value} || ${JSON.stringify(p)}::jsonb`, updatedAt: new Date() })
    .where(and(eq(schema.pricingSettings.key, KEY), sql`${schema.pricingSettings.value}->>'id' = ${id}`));
}
const busy = (c: Stored | null) => !!c && c.status !== "ended" && Date.now() - Date.parse(c.at) < (MAX_CALL_S + 90) * 1000;

export async function lineReady(): Promise<{ ready: boolean; missing: string; number: string }> {
  const [v, voice] = await Promise.all([activeService("vobiz"), voiceReady()]);
  const missing = [!voice && "Sarvam", !v && "Vobiz", v && !v.lineHost && "voice server"].filter(Boolean).join(", ");
  return { ready: !missing, missing, number: v ? `••••••${v.testNumber.slice(-4)}` : "" };
}

export async function lastCall(): Promise<PhoneCall | null> {
  const c = await load();
  if (!c) return null;
  const { facts: _f, token: _t, ...open } = c; void _f; void _t;
  return c.status !== "ended" && !busy(c) ? { ...open, status: "ended", note: "कॉल का नतीजा नहीं आया।" } : open;
}

const vobizHeaders = (v: Record<string, string>) => ({ "content-type": "application/json", "X-Auth-ID": v.authId, "X-Auth-Token": v.authToken });

/** Rings the saved test number. There is no way to pass another number. */
export async function placeTestCall(facts: CallFacts): Promise<PhoneCall> {
  const v = await activeService("vobiz");
  const l = await lineReady();
  if (!v || !l.ready) throw new RahulError(`अभी बाकी है: ${l.missing} (Admin → API Keys & Services)`);
  if (busy(await load())) throw new RahulError("एक टेस्ट कॉल अभी चल रही है।");
  const c: Stored = { id: randomBytes(9).toString("base64url"), token: randomBytes(24).toString("base64url"), at: new Date().toISOString(), status: "calling", note: "", turns: [], decision: null, summaryHi: "", facts };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: KEY, value: c }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: c, updatedAt: new Date() } });
  let why = "Vobiz तक बात नहीं पहुँची। थोड़ी देर बाद करें।";
  try {
    const r = await rahulFetch(`https://api.vobiz.ai/api/v1/Account/${encodeURIComponent(v.authId)}/Call/`, {
      method: "POST", headers: vobizHeaders(v), allowedHosts: ["api.vobiz.ai"], timeoutMs: 15_000,
      body: JSON.stringify({ from: v.fromNumber, to: `91${v.testNumber}`, answer_url: hook("answer", c), answer_method: "POST", hangup_url: hook("hangup", c), hangup_method: "POST", ring_timeout: 40, time_limit: MAX_CALL_S }),
    });
    if (r.ok) return (await lastCall())!;
    const t = (await r.text().catch(() => "")).slice(0, 160);
    why = r.status === 401 ? "Vobiz ने key नहीं मानी।" : r.status === 402 ? "Vobiz का बैलेंस कम है।" : `Vobiz error ${r.status}: ${t}`;
  } catch { /* `why` already says it */ }
  await patch(c.id, { status: "ended", note: why });
  throw new RahulError(why);
}

const mine = async (id: string, token: string) => { const c = await load(); return c && busy(c) && c.id === id && safeEqual(c.token, token) ? c : null; };
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** Vobiz asks this when the phone is picked up. An unknown call is hung up. */
export async function answerXml(id: string, token: string): Promise<string> {
  const [c, v] = await Promise.all([mine(id, token), activeService("vobiz")]);
  const body = c && v?.lineHost
    ? `<Stream bidirectional="true" keepCallAlive="true" audioTrack="inbound" contentType="audio/x-mulaw;rate=8000" streamTimeout="${MAX_CALL_S}">${xml(`wss://${v.lineHost}/call?c=${c.id}&t=${c.token}`)}</Stream>`
    : "<Hangup/>";
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}</Response>`;
}

const HANGUP: Record<string, string> = { busy: "फ़ोन व्यस्त था।", "no-answer": "फ़ोन नहीं उठाया।", timeout: "फ़ोन नहीं उठाया।", failed: "कॉल नहीं लगी।" };
export async function hungUp(id: string, token: string, status: string, cause: string) {
  const c = await mine(id, token);
  if (c) await patch(id, { status: "ended", note: HANGUP[status] ?? (c.turns.length ? "" : `बात शुरू नहीं हुई।${cause ? ` (${cause.slice(0, 60)})` : ""}`) });
}

/** The voice server proves itself with the password saved next to the Vobiz keys. */
export async function lineServerOk(secret: string) {
  const v = await activeService("vobiz");
  return !!v?.lineSecret && safeEqual(v.lineSecret, secret);
}

export type LineSound = { text: string; audio: string };
export async function lineStart(id: string, token: string): Promise<{ opening: LineSound; phrases: Record<keyof typeof LINE_PHRASES, string> & { nods: string[] } } | null> {
  const c = await mine(id, token);
  if (!c) return null;
  const s = await getRahulSettings();
  const text = openingLine(s, c.facts);
  const [audio, wait, hello, sorry, ...nods] = await Promise.all([text, LINE_PHRASES.wait, LINE_PHRASES.hello, LINE_PHRASES.sorry, ...NODS].map((x) => speak(x, s, "phone")));
  if (!audio) return null;
  await patch(id, { status: "talking", turns: [{ who: "rahul", text }] });
  return { opening: { text, audio }, phrases: { wait: wait ?? "", hello: hello ?? "", sorry: sorry ?? "", nods: nods.filter((x): x is string => !!x) } };
}
/** The answer, sentence by sentence (see live.ts); the last line is {done: {end}}. What was said and decided is kept with the call. */
export async function lineTurn(id: string, token: string, turns: Turn[], signal: AbortSignal): Promise<Response | null> {
  const c = await mine(id, token);
  if (!c) return null;
  return liveTurn({ facts: c.facts, turns, cfg: await getRahulSettings(), kind: "phone", signal, done: (r) => ({ end: r.end }),
    after: (r) => patch(id, { turns: [...turns, { who: "rahul", text: r.say }], decision: r.decision, summaryHi: r.understood.summaryHi }) });
}

/** Admin → API Keys & Services → Test connection. Places no call. */
export async function testVobiz(v: Record<string, string>): Promise<{ ok: boolean; message: string }> {
  const r = await rahulFetch("https://api.vobiz.ai/api/v1/auth/me", { headers: vobizHeaders(v), allowedHosts: ["api.vobiz.ai"], timeoutMs: 15_000 });
  if (!r.ok) return { ok: false, message: r.status === 401 || r.status === 403 ? "Vobiz rejected the Auth ID or token: copy both again" : `Vobiz HTTP ${r.status}` };
  if (!v.lineHost) return { ok: true, message: "Connected to Vobiz. The voice server is still to be set up" };
  try {
    const h = await rahulFetch(`https://${v.lineHost}/health`, { headers: { authorization: `Bearer ${v.lineSecret}` }, allowedHosts: [v.lineHost], timeoutMs: 10_000 });
    return h.ok ? { ok: true, message: "Connected to Vobiz and to the voice server" } : { ok: false, message: h.status === 401 ? "Vobiz is fine, but the voice server has a different password" : `Vobiz is fine, but the voice server answered HTTP ${h.status}` };
  } catch { return { ok: false, message: "Vobiz is fine, but the voice server does not answer" }; }
}
