// A whole call against stand-ins for Vobiz (the phone), Sarvam (the ear) and the website.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import WebSocket, { WebSocketServer } from "ws";
import { start } from "./server.mjs";

const SECRET = "k".repeat(40), IDS = "c=call12345&t=" + "t".repeat(32);
const snd = (s) => Buffer.from(s).toString("base64");
const until = async (f, what) => { for (let i = 0; i < 300; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail(`never happened: ${what}`); };
async function rig(t, { turn, extra } = {}) {
  const asked = [], ears = [];
  const site = http.createServer(async (q, r) => {
    let b = ""; for await (const c of q) b += c;
    const body = JSON.parse(b), step = q.url.split("/").at(-2);
    asked.push({ step, body, auth: q.headers.authorization });
    if (body.t.startsWith("bad")) return r.writeHead(404).end("{}");
    const out = step === "start" ? { opening: { text: "नमस्ते", audio: snd("OPEN") }, phrases: { wait: snd("WAIT"), hello: snd("HELLO"), sorry: snd("SORRY") } } : await turn(body.turns);
    r.writeHead(out ? 200 : 502).end(JSON.stringify(out ?? {}));
  });
  await new Promise((d) => site.listen(0, "127.0.0.1", d));
  const sarvam = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  sarvam.on("connection", (ws, q) => { const e = { ws, q, got: [] }; ws.on("message", (m) => e.got.push(JSON.parse(m))); ears.push(e); });
  await new Promise((d) => sarvam.on("listening", d));
  const srv = await start({ SITE_URL: `http://127.0.0.1:${site.address().port}`, LINE_SECRET: SECRET, SARVAM_API_KEY: "sk", PORT: "0" },
    { sarvam: `ws://127.0.0.1:${sarvam.address().port}`, fillerMs: 80, quietMs: 60, ...extra });
  const base = `127.0.0.1:${srv.address().port}`;
  t.after(() => { for (const c of sarvam.clients) c.terminate(); sarvam.close(); site.closeAllConnections(); site.close(); srv.closeAllConnections(); srv.close(); });
  const dial = async (ids = IDS, auto = true) => {
    const ws = new WebSocket(`ws://${base}/call?${ids}`), p = { ws, got: [], heard: [], closed: false };
    ws.on("message", (m) => { const e = JSON.parse(m); p.got.push(e); if (e.event === "playAudio") p.heard.push(Buffer.from(e.media.payload, "base64").toString()); if (e.event === "checkpoint" && p.auto) ws.send(JSON.stringify({ event: "playedStream", name: e.name })); });
    p.auto = auto; ws.on("close", () => { p.closed = true; }); ws.on("error", () => { p.closed = true; });
    await new Promise((d) => { ws.on("open", d); ws.on("close", d); });
    if (ws.readyState === 1) ws.send(JSON.stringify({ event: "start", start: { streamId: "S1" } }));
    return p;
  };
  return { asked, ears, dial, base, say: (x, event = "transcript.final") => ears.at(-1).ws.send(JSON.stringify({ event, text: x })) };
}

test("greets, passes the sound on, answers, says goodbye and hangs up", async (t) => {
  const r = await rig(t, { extra: { quietMs: 5000 }, turn: (turns) => turns.length < 4 ? { text: "कब भेजें?", audio: snd("WHEN"), end: false } : { text: "धन्यवाद", audio: snd("BYE"), end: true } });
  const p = await r.dial();
  await until(() => p.heard.includes("OPEN") && r.ears.length, "opening");
  assert.equal(r.ears[0].q.headers["api-subscription-key"], "sk");
  assert.match(r.ears[0].q.url, /encoding=mulaw&sample_rate=8000/);
  p.ws.send(JSON.stringify({ event: "media", media: { payload: snd("abc") } }));
  await until(() => r.ears[0].got.some((m) => m.event === "audio_input" && m.audio === snd("abc")), "sound at Sarvam");
  r.say("हाँ बोलो"); await until(() => p.heard.includes("WHEN"), "answer");
  r.say("कल"); await until(() => p.closed, "hang up");
  assert.deepEqual(p.heard, ["OPEN", "WHEN", "BYE"]);
  assert.deepEqual(r.asked.at(-1).body.turns.map((x) => x.who), ["rahul", "buyer", "rahul", "buyer"]);
  assert.ok(r.asked.every((a) => a.auth === `Bearer ${SECRET}`) && p.got.some((e) => e.event === "stop"));
});

test("stops when the buyer talks over him, but not for a cough", async (t) => {
  const r = await rig(t, { extra: { quietMs: 5000 }, turn: () => ({ text: "x", audio: snd("X"), end: false }) });
  const p = await r.dial(IDS, false);
  await until(() => p.heard.includes("OPEN") && r.ears.length, "opening");
  r.say(".", "transcript.partial"); await new Promise((d) => setTimeout(d, 60));
  assert.ok(!p.got.some((e) => e.event === "clearAudio"));
  r.say("सुनो", "transcript.partial"); await until(() => p.got.some((e) => e.event === "clearAudio"), "silence");
});

test("a sentence in two halves is answered once; a slow answer gets a short filler", async (t) => {
  const seen = [];
  const r = await rig(t, { extra: { quietMs: 5000 }, turn: async (turns) => { seen.push(turns.at(-1).text); await new Promise((d) => setTimeout(d, 200)); return { text: "ठीक", audio: snd("OK"), end: false }; } });
  const p = await r.dial(); await until(() => p.heard.includes("OPEN") && r.ears.length, "opening");
  r.say("मैं घर पर"); await until(() => seen.length === 1, "first half"); r.say("नहीं था");
  await until(() => p.heard.includes("OK"), "answer"); await new Promise((d) => setTimeout(d, 150));
  assert.equal(seen.at(-1), "मैं घर पर नहीं था");
  assert.equal(p.heard.filter((x) => x === "OK").length, 1);
  assert.ok(p.heard.indexOf("WAIT") > 0 && p.heard.indexOf("WAIT") < p.heard.indexOf("OK"));
});

test("silence: asks twice, then says sorry and ends", async (t) => {
  const r = await rig(t, { turn: () => null });
  const p = await r.dial(); await until(() => p.closed, "end");
  assert.deepEqual(p.heard, ["OPEN", "HELLO", "HELLO", "SORRY"]);
});

test("website or Sarvam fails: a polite end, never dead air", async (t) => {
  const r = await rig(t, { extra: { quietMs: 5000 }, turn: () => null });
  let p = await r.dial(); await until(() => p.heard.includes("OPEN") && r.ears.length, "opening");
  r.say("हाँ जी"); await until(() => p.closed, "end after website error"); assert.equal(p.heard.at(-1), "SORRY");
  p = await r.dial(); await until(() => p.heard.includes("OPEN") && r.ears.length === 2, "second call");
  r.ears[1].ws.close(); await until(() => p.closed, "end after Sarvam closes"); assert.equal(p.heard.at(-1), "SORRY");
});

test("strangers get nothing", async (t) => {
  const r = await rig(t, { turn: () => null });
  assert.ok((await r.dial("c=1&t=2")).closed);
  const p = await r.dial("c=call12345&t=bad" + "x".repeat(30)); await until(() => p.closed, "refused"); assert.deepEqual(p.heard, []);
  assert.equal((await fetch(`http://${r.base}/health`)).status, 401);
  assert.equal((await fetch(`http://${r.base}/health`, { headers: { authorization: `Bearer ${SECRET}` } })).status, 200);
});
