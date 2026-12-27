import { existsSync } from "node:fs";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Customer care line: whole calls played through the real webhook, with real SQL. Vobiz and Sarvam are stand-ins.
const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
let sarvam = false, vobizOn = true;
vi.mock("@/server/integrations/services", () => ({ activeService: async (a: string) => a === "vobiz" ? (vobizOn ? { authId: "MA_1", authToken: "tok", fromNumber: "911204567890", testNumber: "9876500000" } : null) : a === "sarvam" && sarvam ? { apiKey: "k" } : null }));

const L = await import("@/lib/care-line");
const S = await import("./line");
const V = await import("@/server/rahul/voice");
const { POST, GET } = await import("@/app/api/webhooks/care-line/[step]/route");
const C = schema.careCalls;

let key = "";
const OPEN = new Date("2026-12-28T06:00:00Z"); // Monday 11:30 IST
const agents = [{ name: "Asha", mobile: "9876500001", topics: ["delivery" as const] }, { name: "Ravi", mobile: "9876500002", topics: ["sales" as const] }];
const post = async (url: string, f: Record<string, string>) => {
  const u = new URL(url), step = u.pathname.split("/").filter(Boolean).pop()!;
  const r = await POST(new Request(u, { method: "POST", body: new URLSearchParams(f) }), { params: Promise.resolve({ step }) });
  return { status: r.status, xml: await r.text() };
};
const at = (step: string) => `https://vishwaship.in/api/webhooks/care-line/${step}/?k=${key}`;
const attr = (xml: string, tag: string, name: string) => new RegExp(`<${tag}[^>]* ${name}="([^"]*)"`).exec(xml)?.[1].replace(/&amp;/g, "&") ?? "";
const number = (xml: string) => /<Number>(.*?)<\/Number>/.exec(xml)?.[1];
const row = async (u: string) => (await db.select().from(C).where(eq(C.callUuid, u)))[0];
const alerts = async () => (await db.select().from(schema.staffAlerts)).map((a) => a.title);
/** Dials in and presses these keys one after another; gives the last XML. */
const dialIn = async (u: string, from: string, keys: string) => {
  let r = await post(at("answer"), { CallUUID: u, From: from, To: "911204567890", Direction: "inbound" });
  for (const d of keys ? keys : [""]) r = await post(attr(r.xml, "Gather", "action"), { CallUUID: u, Digits: d, InputType: "dtmf" });
  return r;
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.users).values({ id: "u1", kind: "staff", name: "O", email: "o@example.test", staffRole: "owner" });
  await db.insert(schema.crmLeads).values({ id: "l1", name: "Lead Mohan", mobile: "9811100001" });
}, 60_000);
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: OPEN });
  sarvam = false; vobizOn = true;
  await db.delete(C); await db.delete(schema.staffAlerts);
  key = (await S.careSettings()).token;
  await S.saveCareSettings({ agents }, "u1");
});

afterEach(() => { vi.useRealTimers(); });

describe("rules", () => {
  it("office hours are Indian time", () => {
    const s = L.CARE_DEFAULTS, o = (t: string) => L.careOpen(s, new Date(t));
    expect([o("2026-12-28T04:29:00Z"), o("2026-12-28T04:30:00Z"), o("2026-12-28T13:29:00Z"), o("2026-12-28T13:30:00Z")]).toEqual([false, true, true, false]);
    expect(o("2026-12-27T06:00:00Z")).toBe(false); // Sunday
    expect(o("2026-12-27T19:00:00Z")).toBe(false); // Monday 00:30
  });
  it("numbers", () => expect(["+91 98765 43210", "09876543210", "919876543210", "9876543210", "anonymous", ""].map(L.careMobile)).toEqual(["9876543210", "9876543210", "9876543210", "9876543210", "", ""]));
  it("the topic's people first, then the others", () => {
    expect(L.ringOrder(agents, "sales").map((a) => a.name)).toEqual(["Ravi", "Asha"]);
    expect(L.ringOrder(agents, "account")).toHaveLength(2);
  });
  it("drops wrong and double numbers", () => expect(L.cleanCareSettings({ agents: [...agents, agents[0], { name: "x", mobile: "12345", topics: [] }] }).agents).toHaveLength(2));
});

describe("recordings with music", () => {
  it("every standard sentence has its file; a rewritten one is spoken", async () => {
    for (const p of L.CARE_PHRASES) expect(existsSync(`public/audio/care/${p.key}.mp3`), p.key).toBe(true);
    expect((await S.saveCareSettings({ agents }, "u1")).voice).toBe("music");
    await S.saveCareSettings({ agents, phrases: { ...L.CARE_DEFAULTS.phrases, welcome: "नमस्ते जी।" } }, "u1");
    const a = await post(at("answer"), { CallUUID: "z1", From: "9811100030" });
    expect(a.xml).toContain("<Speak"); expect(a.xml).toContain("नमस्ते जी।"); expect(a.xml).not.toContain("care/welcome.mp3");
    expect(a.xml).toContain("care/main.mp3");
  });
  it("a saved copy of the first welcome plays today's recording", () => {
    expect(L.cleanCareSettings({ phrases: { ...L.CARE_DEFAULTS.phrases, welcome: "नमस्ते। विश्वाशिप में कॉल करने के लिए धन्यवाद।" } }).phrases.welcome).toBe(L.CARE_DEFAULTS.phrases.welcome);
  });
});

describe("a call", () => {
  it("welcome, menu, music, the right person, talked", async () => {
    const a = await post(at("answer"), { CallUUID: "c1", From: "+919811100001" });
    expect(a.xml).toContain("care/welcome.mp3"); expect(a.xml).toContain("care/recorded.mp3"); expect(attr(a.xml, "Gather", "numDigits")).toBe("1");
    const r = await post(attr(a.xml, "Gather", "action"), { CallUUID: "c1", Digits: "2" });
    expect(number(r.xml)).toBe("+919876500002"); expect(attr(r.xml, "Dial", "callerId")).toBe("+911204567890");
    expect(r.xml).toContain("care/hold.mp3"); expect(r.xml).toContain('startOnDialAnswer="true"');
    expect((await post(attr(r.xml, "Dial", "dialMusic"), {})).xml).toContain("care-hold.mp3");
    await post(attr(r.xml, "Dial", "callbackUrl"), { CallUUID: "c1", DialAction: "answer" });
    expect(await row("c1")).toMatchObject({ status: "answered", agent: "Ravi", topic: "sales", name: "Lead Mohan" });
    expect((await post(attr(r.xml, "Dial", "action"), { CallUUID: "c1", DialStatus: "completed" })).xml).toContain("<Hangup/>");
    await post(attr(r.xml, "Record", "callbackUrl"), { CallUUID: "c1", RecordUrl: "https://media.vobiz.ai/r.mp3" });
    await post(at("hangup"), { CallUUID: "c1", Duration: "95" });
    expect(await row("c1")).toMatchObject({ status: "answered", seconds: 95, recordUrl: "https://media.vobiz.ai/r.mp3" });
    expect(await alerts()).toEqual([]);
  });
  it("nobody picks up: next person, then call-back list, team told once", async () => {
    const r1 = await dialIn("c2", "9811100002", "12");
    expect(number(r1.xml)).toBe("+919876500001");
    const r2 = await post(attr(r1.xml, "Dial", "action"), { CallUUID: "c2", DialStatus: "no-answer" });
    expect(number(r2.xml)).toBe("+919876500002"); expect(r2.xml).not.toContain("care/hold.mp3");
    const r3 = await post(attr(r2.xml, "Dial", "action"), { CallUUID: "c2", DialStatus: "busy" });
    expect(r3.xml).toContain("care/missed.mp3"); expect(number(r3.xml)).toBeUndefined();
    await post(at("hangup"), { CallUUID: "c2", Duration: "50" });
    expect((await S.careBoard(OPEN)).waiting.map((c) => c.mobile)).toEqual(["9811100002"]);
    expect(await alerts()).toEqual(["Missed call: 9811100002"]);
  });
  it("no key: menu once more, then a person", async () => {
    const r1 = await dialIn("c3", "9811100003", "");
    expect(r1.xml).toContain("<Gather"); expect(number(r1.xml)).toBeUndefined();
    expect(number((await post(attr(r1.xml, "Gather", "action"), { CallUUID: "c3", Digits: "" })).xml)).toBe("+919876500001");
  });
  it("support opens its own menu; every key leads to its topic", async () => {
    const m = await dialIn("m0", "9811100020", "1");
    expect(m.xml).toContain("care/support.mp3"); expect(number(m.xml)).toBeUndefined();
    for (const [keys, topic, who] of [["11", "pickup"], ["12", "delivery", "1"], ["13", "rto"], ["14", "account"], ["2", "sales", "2"]] as const) {
      const r = await dialIn(`m${keys}`, "9811100020", keys);
      expect((await row(`m${keys}`)).topic).toBe(topic);
      expect(number(r.xml)).toBe(`+91987650000${who ?? "1"}`);
    }
  });
  it("wrong key in the support menu: support menu again, then a person", async () => {
    const r = await dialIn("w1", "9811100021", "19");
    expect(r.xml).toContain("care/support.mp3"); expect(number(r.xml)).toBeUndefined();
    expect(number((await post(attr(r.xml, "Gather", "action"), { CallUUID: "w1", Digits: "3" })).xml)).toBe("+919876500001");
    expect((await row("w1")).topic).toBe("rto");
    expect(number((await dialIn("w2", "9811100022", "199")).xml)).toBe("+919876500001");
  });
  it("a saved text of the old three-key menu is not read out", async () => {
    await S.saveCareSettings({ agents, phrases: { menu: "OLD" } as never }, "u1");
    const a = await post(at("answer"), { CallUUID: "o1", From: "9811100023" });
    expect(a.xml).not.toContain("OLD"); expect(a.xml).toContain("care/main.mp3");
  });
  it("closed office", async () => {
    vi.setSystemTime(new Date("2026-12-27T06:00:00Z"));
    const a = await post(at("answer"), { CallUUID: "c4", From: "9811100004" });
    expect(a.xml).toContain("care/closed.mp3"); expect(a.xml).not.toContain("<Gather");
    expect(await row("c4")).toMatchObject({ status: "missed", closed: true });
  });
  it("hangs up while waiting: call back; calls again and talks: list is empty", async () => {
    const r = await dialIn("c5", "9811100005", "12");
    await post(at("hangup"), { CallUUID: "c5" });
    expect((await row("c5")).status).toBe("missed");
    expect((await post(attr(r.xml, "Dial", "action"), { CallUUID: "c5", DialStatus: "cancel" })).xml).not.toContain("<Dial");
    const again = await dialIn("c6", "9811100005", "12");
    await post(attr(again.xml, "Dial", "callbackUrl"), { CallUUID: "c6", DialAction: "answer" });
    expect((await S.careBoard(OPEN)).waiting).toEqual([]);
  });
  it("answer event later than the hangup still counts as answered", async () => {
    const r = await dialIn("c7", "9811100007", "12");
    await post(at("hangup"), { CallUUID: "c7" });
    await post(attr(r.xml, "Dial", "action"), { CallUUID: "c7", DialStatus: "completed" });
    expect((await row("c7")).status).toBe("answered");
  });
  it("no team, or line keys gone: call-back instead of silence", async () => {
    await S.saveCareSettings({ agents: [] }, "u1");
    expect((await dialIn("c8", "9811100008", "12")).xml).toContain("care/missed.mp3");
    await S.saveCareSettings({ agents }, "u1"); vobizOn = false;
    expect((await dialIn("c9", "9811100009", "12")).xml).toContain("care/missed.mp3");
  });
  it("same request twice makes one call; staff close it", async () => {
    await post(at("answer"), { CallUUID: "d1", From: "9811100010" }); await post(at("answer"), { CallUUID: "d1", From: "9811100010" });
    expect(await db.select().from(C)).toHaveLength(1);
    await post(at("hangup"), { CallUUID: "d1" });
    const { id } = await row("d1");
    expect(await S.calledBack(id, "u1", "रेट बताया")).toBe(true); expect(await S.calledBack(id, "u1", "")).toBe(false);
    expect((await S.careBoard(OPEN)).waiting).toEqual([]);
  });
});

describe("safety", () => {
  it("wrong secret writes nothing", async () => {
    expect((await post(at("answer").replace(key, "nope"), { CallUUID: "x", From: "9811100011" })).status).toBe(404);
    expect((await post(at("other"), { CallUUID: "x" })).status).toBe(404);
    expect(await db.select().from(C)).toHaveLength(0);
  });
  it("text cannot break the XML", async () => {
    await S.saveCareSettings({ agents, phrases: { ...L.CARE_DEFAULTS.phrases, welcome: 'A & B <Dial> "x"' } }, "u1");
    expect((await post(at("answer"), { CallUUID: "x1", From: "9811100012" })).xml).toContain("A &amp; B &lt;Dial&gt;");
  });
  it("Sarvam's voice is made once and played", async () => {
    let made = 0; sarvam = true;
    V.__setRahulFetch(async () => { made++; return Response.json({ audios: [Buffer.from("mp3!").toString("base64")] }); });
    const own = { agents, phrases: { ...L.CARE_DEFAULTS.phrases, welcome: "नमस्ते जी।" } };
    expect((await S.saveCareSettings(own, "u1")).voice).toBe("sarvam"); await S.saveCareSettings(own, "u1");
    expect(made).toBe(1); // only the rewritten sentence
    const a = await post(at("answer"), { CallUUID: "x2", From: "9811100013" });
    expect(a.xml).not.toContain("<Speak");
    const g = await GET(new Request(/<Play>(.*?)<\/Play>/.exec(a.xml)![1]), { params: Promise.resolve({ step: "voice" }) });
    expect([g.headers.get("content-type"), await g.text()]).toEqual(["audio/mpeg", "mp3!"]);
    V.__setRahulFetch(null);
  });
  it("account keys go only to Vobiz's own hosts", async () => {
    await db.insert(C).values([{ id: "r1", callUuid: "r1", recordUrl: "https://evil.example/r.mp3" }, { id: "r2", callUuid: "r2" }]);
    await expect(S.careRecording("r1")).rejects.toThrow(); expect(await S.careRecording("r2")).toBeNull();
  });
});
