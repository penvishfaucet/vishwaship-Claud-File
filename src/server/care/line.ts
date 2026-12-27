import "server-only";
import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { activeService } from "@/server/integrations/services";
import { queueOwnerCall } from "@/server/owner-call";
import { RAHUL_DEFAULTS } from "@/lib/rahul";
import { rahulFetch, speak } from "@/server/rahul/voice";
import { safeEqual, sha256 } from "@/server/security/crypto";
import { newId } from "@/server/util/ids";
import { asTopic, CARE_PHRASES, careMobile, careOpen, careRecorded, type CarePhrase, type CareSettings, cleanCareSettings, ringOrder, SUPPORT_KEY, topicForKeys, vobizXml, xmlText } from "@/lib/care-line";

/**
 * Customer care line on Vobiz (vobiz.ai/docs/xml). Vobiz asks `answer` for every incoming call and does what the XML
 * says: menu → support menu → menu result → ring person 1 → `next` → ring person 2 … → "we will call you back".
 * Every address carries the secret of the settings row, so nobody else can write calls here.
 * A call nobody answered stays on the call-back list until staff close it. No voice server is needed for this.
 */
const KEY = "care_line";
const VOICE_KEY = "care_voice:";
const C = schema.careCalls;
type Stored = CareSettings & { token: string };
const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
const digits = (v: string) => v.replace(/\D/g, "").replace(/^0+/, "");

async function stored(): Promise<Stored | null> {
  const [r] = await (await getDb()).select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const v = r?.value as Partial<Stored> | undefined;
  return v?.token ? { ...cleanCareSettings(v), token: v.token } : null;
}
/** For the admin page; makes the secret on first use. */
export async function careSettings(): Promise<Stored> {
  const have = await stored();
  if (have) return have;
  await (await getDb()).insert(schema.pricingSettings).values({ key: KEY, value: { ...cleanCareSettings(null), token: randomBytes(24).toString("base64url") } }).onConflictDoNothing();
  return (await stored())!;
}
const voiceKey = (text: string) => VOICE_KEY + sha256(`${RAHUL_DEFAULTS.voice}|${text}`).slice(0, 32);

/** Saves, and records each rewritten sentence in Sarvam's voice when Sarvam is on. Without it Vobiz reads the text itself. */
export async function saveCareSettings(v: Partial<CareSettings>, staffId: string): Promise<{ voice: "music" | "sarvam" | "vobiz" | "failed" }> {
  const { token } = await careSettings();
  const s = cleanCareSettings(v);
  const db = await getDb();
  await db.update(schema.pricingSettings).set({ value: { ...s, token }, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, KEY));
  await audit({ actorUserId: staffId, actorKind: "staff", action: "care_line.settings", details: { people: s.agents.length, from: s.from, to: s.to, days: s.days, record: s.record } });
  const own = CARE_PHRASES.filter((p) => !careRecorded(p.key, s.phrases[p.key]));
  if (!own.length) return { voice: "music" };
  try {
    const keys = own.map((p) => voiceKey(s.phrases[p.key]));
    const have = new Set((await db.select({ k: schema.pricingSettings.key }).from(schema.pricingSettings).where(inArray(schema.pricingSettings.key, keys))).map((r) => r.k));
    for (const p of own) {
      const key = voiceKey(s.phrases[p.key]);
      if (have.has(key)) continue;
      const mp3 = await speak(s.phrases[p.key], RAHUL_DEFAULTS, "browser");
      if (!mp3) return { voice: "vobiz" };
      await db.insert(schema.pricingSettings).values({ key, value: { mp3 } }).onConflictDoNothing();
    }
    return { voice: "sarvam" };
  } catch (e) { console.error("[care-line] voice", (e as Error).message); return { voice: "failed" }; }
}
export async function careVoice(hash: string): Promise<Buffer | null> {
  if (!/^[0-9a-f]{32}$/.test(hash)) return null;
  const [r] = await (await getDb()).select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, VOICE_KEY + hash));
  const mp3 = (r?.value as { mp3?: string } | undefined)?.mp3;
  return mp3 ? Buffer.from(mp3, "base64") : null;
}

const hook = (s: Stored, step: string, q: Record<string, string | number> = {}) =>
  xmlText(`${appUrl()}/api/webhooks/care-line/${step}/?${new URLSearchParams({ k: s.token, ...Object.fromEntries(Object.entries(q).map(([a, b]) => [a, String(b)])) })}`);
/** The addresses to paste in the Vobiz application. */
export const careAddresses = (s: Stored) => ({ answer: `${appUrl()}/api/webhooks/care-line/answer/?k=${s.token}`, hangup: `${appUrl()}/api/webhooks/care-line/hangup/?k=${s.token}` });

async function say(s: Stored, ...which: CarePhrase[]): Promise<string> {
  const keys = which.map((w) => voiceKey(s.phrases[w]));
  const have = new Set((await (await getDb()).select({ k: schema.pricingSettings.key }).from(schema.pricingSettings).where(inArray(schema.pricingSettings.key, keys))).map((r) => r.k));
  return which.map((w, i) => careRecorded(w, s.phrases[w])
    ? `<Play>${appUrl()}/audio/care/${w}.mp3</Play>`
    : have.has(keys[i])
    ? `<Play>${appUrl()}/api/webhooks/care-line/voice/?h=${keys[i].slice(VOICE_KEY.length)}</Play>`
    : `<Speak voice="WOMAN" language="hi-IN">${xmlText(s.phrases[w])}</Speak>`).join("");
}
const alertTeam = async (title: string) => { await (await getDb()).insert(schema.staffAlerts).values({ id: newId("sal"), kind: "callback", title: title.slice(0, 200), href: "/admin/customer-care/", perm: "tickets.read" }); };

/** Who is calling: a customer login, else a sales lead. */
async function whoIs(mobile: string): Promise<{ name: string | null; orgId: string | null }> {
  if (!mobile) return { name: null, orgId: null };
  const db = await getDb();
  const [u] = await db.select({ name: schema.users.name, orgId: schema.users.orgId, org: schema.orgs.businessName }).from(schema.users)
    .leftJoin(schema.orgs, eq(schema.orgs.id, schema.users.orgId)).where(and(eq(schema.users.kind, "customer"), eq(schema.users.mobile, mobile))).limit(1);
  if (u) return { name: u.org || u.name, orgId: u.orgId };
  const [l] = await db.select({ name: schema.crmLeads.name }).from(schema.crmLeads).where(eq(schema.crmLeads.mobile, mobile)).limit(1);
  return { name: l?.name ?? null, orgId: null };
}

/** The same person's older missed calls need no call-back of their own. */
async function closeOlder(c: { id: string; mobile: string }, note: string) {
  if (c.mobile) await (await getDb()).update(C).set({ backAt: new Date(), backNote: note }).where(and(eq(C.mobile, c.mobile), eq(C.status, "missed"), ne(C.id, c.id), isNull(C.backAt)));
}
/** Ends a live call as "call back". Only the first of `next` / `hangup` does it, so the team is told once. */
async function missed(uuid: string, closed = false) {
  const db = await getDb();
  const [c] = await db.update(C).set({ status: "missed", closed, endedAt: new Date() }).where(and(eq(C.callUuid, uuid), eq(C.status, "live"))).returning();
  if (!c) return;
  await closeOlder(c, "इसी नंबर से फिर कॉल आई");
  await alertTeam(`${closed ? "Call while closed" : "Missed call"}: ${c.name ? `${c.name}, ` : ""}${c.mobile || "hidden number"}`);
  if (c.mobile) await queueOwnerCall({ reason: "missed_call", careCallId: c.id, why: closed ? "Grahak ne customer care number par call ki, tab office band tha." : "Grahak ne customer care number par call ki aur baat nahi ho payi." });
}

/** Rings person number `i`; after the last one the caller is told that we call back. */
async function ring(s: Stored, uuid: string, topic: string, i: number): Promise<string> {
  const v = await activeService("vobiz");
  const a = ringOrder(s.agents, asTopic(topic))[i];
  if (!a || !v) { await missed(uuid); return vobizXml(`${await say(s, "missed")}<Hangup/>`); }
  const from = digits(v.fromNumber);
  const q = { t: topic, i };
  const record = s.record ? `<Record recordSession="true" startOnDialAnswer="true" redirect="false" playBeep="false" maxLength="3600" fileFormat="mp3" action="${hook(s, "recording")}" callbackUrl="${hook(s, "recording")}" callbackMethod="POST"/>` : "";
  return vobizXml(`${i === 0 ? await say(s, "hold") : ""}${record}<Dial action="${hook(s, "next", q)}" method="POST" callbackUrl="${hook(s, "picked", q)}" callbackMethod="POST" callerId="+${from.length === 10 ? `91${from}` : from}" timeout="${s.ringSeconds}" timeLimit="3600" dialMusic="${hook(s, "music")}"><Number>+91${a.mobile}</Number></Dial>`);
}

/** One request from Vobiz; `null` = wrong secret or unknown step. */
export async function careStep(step: string, key: string, q: URLSearchParams, f: URLSearchParams, now = new Date()): Promise<string | null> {
  const s = await stored();
  if (!s || !safeEqual(s.token, key)) return null;
  if (step === "music") return vobizXml(`<Play loop="0">${appUrl()}/audio/care-hold.mp3</Play>`);
  const db = await getDb();
  const uuid = (f.get("DialALegUUID") || f.get("CallUUID") || "").slice(0, 80);
  if (!uuid) return vobizXml("<Hangup/>");
  const live = and(eq(C.callUuid, uuid), eq(C.status, "live"));
  const topic = asTopic(q.get("t")) ?? "";
  const i = Math.min(20, Math.max(0, Number.parseInt(q.get("i") ?? "0", 10) || 0));

  // hangup_url falls back to answer_url in Vobiz when it was not filled in
  if (step === "hangup" || (step === "answer" && /hangup/i.test(f.get("Event") ?? ""))) {
    const seconds = Math.min(86_400, Math.max(0, Number.parseInt(f.get("Duration") ?? "", 10) || 0));
    await db.update(C).set({ seconds, endedAt: now }).where(eq(C.callUuid, uuid));
    await missed(uuid);
    return vobizXml("");
  }
  if (step === "answer") {
    const mobile = careMobile(f.get("From") ?? "");
    await db.insert(C).values({ id: newId("care"), callUuid: uuid, mobile, ...(await whoIs(mobile)), startedAt: now }).onConflictDoNothing();
    if (!careOpen(s, now)) { await missed(uuid, true); return vobizXml(`${await say(s, "welcome", "closed")}<Hangup/>`); }
    return menu(s, "", 1, s.record ? ["welcome", "recorded"] : ["welcome"]);
  }
  if (step === "menu") {
    const before = q.get("m") === SUPPORT_KEY ? SUPPORT_KEY : "", pressed = before + (f.get("Digits") ?? "").trim();
    if (pressed === SUPPORT_KEY && !before) return menu(s, SUPPORT_KEY, 1, []);
    const d = topicForKeys(pressed);
    if (!d && i < 2) return menu(s, before, 2, []); // nothing or a wrong key: once more, then a person anyway
    if (d) await db.update(C).set({ topic: d }).where(live);
    return ring(s, uuid, d ?? "", 0);
  }
  if (step === "picked" || step === "next") {
    const done = step === "next" ? f.get("DialStatus") === "completed" : /^(answer|connected)$/i.test(f.get("DialAction") ?? "");
    if (done) {
      const a = ringOrder(s.agents, asTopic(topic))[i];
      // also after an early hangup event: a call somebody took is never on the call-back list
      const [c] = await db.update(C).set({ status: "answered", agent: a?.name ?? null, answeredAt: now }).where(and(eq(C.callUuid, uuid), ne(C.status, "answered"))).returning();
      if (c) await closeOlder(c, "बाद में बात हो गई");
      if (step === "picked") return vobizXml("");
      return vobizXml("<Hangup/>");
    }
    if (step === "picked") return vobizXml("");
    const [c] = await db.select({ status: C.status }).from(C).where(eq(C.callUuid, uuid));
    return c?.status === "live" ? ring(s, uuid, topic, i + 1) : vobizXml("<Hangup/>"); // talked already, or hung up
  }
  if (step === "recording") {
    const url = f.get("RecordUrl") || f.get("RecordFile") || "";
    if (url) await db.update(C).set({ recordUrl: url.slice(0, 1000) }).where(eq(C.callUuid, uuid));
    return vobizXml("");
  }
  return null;
}
/** `before` = keys pressed so far: "" main menu, "1" support menu. */
async function menu(s: Stored, before: string, round: number, first: CarePhrase[]) {
  const url = hook(s, "menu", { m: before, i: round });
  return vobizXml(`${first.length ? await say(s, ...first) : ""}<Gather action="${url}" method="POST" inputType="dtmf" numDigits="1" executionTimeout="6">${await say(s, before ? "support" : "main")}</Gather><Redirect method="POST">${url}</Redirect>`);
}

export async function careBoard(now = new Date()) {
  const db = await getDb();
  // Vobiz did not report the end: nobody talks for two hours
  await db.update(C).set({ status: "missed", endedAt: now }).where(and(eq(C.status, "live"), lt(C.startedAt, new Date(now.getTime() - 2 * 3600_000))));
  const day = new Date(new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) + "T00:00:00+05:30");
  const [waiting, recent, today] = await Promise.all([
    db.select().from(C).where(and(eq(C.status, "missed"), isNull(C.backAt))).orderBy(C.startedAt).limit(200),
    db.select().from(C).orderBy(desc(C.startedAt)).limit(50),
    db.select({ status: C.status, n: sql<number>`count(*)::int` }).from(C).where(sql`${C.startedAt} >= ${day.toISOString()}`).groupBy(C.status),
  ]);
  const n = (k: string) => today.find((t) => t.status === k)?.n ?? 0;
  return { waiting, recent, today: { live: n("live"), answered: n("answered"), missed: n("missed") } };
}

export async function calledBack(id: string, staffId: string, note: string) {
  const [c] = await (await getDb()).update(C).set({ backAt: new Date(), backBy: staffId, backNote: note.trim().slice(0, 300) || null }).where(and(eq(C.id, id), eq(C.status, "missed"), isNull(C.backAt))).returning();
  if (c) await audit({ actorUserId: staffId, actorKind: "staff", orgId: c.orgId ?? undefined, action: "care_line.called_back", targetType: "care_call", targetId: id });
  return !!c;
}

/** Recordings are private at Vobiz: fetched here with the account keys, and only from Vobiz's own hosts. */
export async function careRecording(id: string): Promise<Response | null> {
  const [c] = await (await getDb()).select({ url: C.recordUrl }).from(C).where(eq(C.id, id));
  const v = await activeService("vobiz");
  if (!c?.url || !v) return null;
  const r = await rahulFetch(c.url, { headers: { "X-Auth-ID": v.authId, "X-Auth-Token": v.authToken }, allowedHosts: ["vobiz.ai"], redirect: "manual", timeoutMs: 30_000 });
  return r.ok ? r : null;
}
