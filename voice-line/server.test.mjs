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
  const asked = [], ears = [], dropped = [];
  const site = http.createServer(async (q, r) => {
    let b = ""; for await (const c of q) b += c;
    const body = JSON.parse(b), step = q.url.split("/").at(-2);
    asked.push({ step, body, auth: q.headers.authorization });
    if (body.t.startsWith("bad")) return r.writeHead(404).end("{}");
    const out = step === "start" ? { opening: { text: "नमस्ते", audio: snd("OPEN") }, phrases: { wait: snd("WAIT"), hello: snd("HELLO"), sorry: snd("SORRY"), nods: [snd("NOD"), snd("NOD")] } } : await turn(body.turns, q);
    if (step === "start" || !out) return r.writeHead(out ? 200 : 502).end(JSON.stringify(out ?? {}));
    r.on("close", () => { if (!r.writableEnded) dropped.push(body.turns.at(-1).text); });
    r.writeHead(200);
    for (const o of Array.isArray(out) ? out : [{ say: out.text, audio: out.audio }, { done: { end: out.end } }]) typeof o === "number" ? await new Promise((d) => setTimeout(d, o)) : r.write(`${JSON.stringify(o)}\n`);
    r.end();
  });
  await new Promise((d) => site.listen(0, "127.0.0.1", d));
  const sarvam = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  sarvam.on("connection", (ws, q) => { const e = { ws, q, got: [] }; ws.on("message", (m) => e.got.push(JSON.parse(m))); ears.push(e); });
  await new Promise((d) => sarvam.on("listening", d));
  const srv = await start({ SITE_URL: `http://127.0.0.1:${site.address().port}`, LINE_SECRET: SECRET, SARVAM_API_KEY: "sk", PORT: "0" },
    { sarvam: `ws://127.0.0.1:${sarvam.address().port}`, nodMs: 5000, earlyMs: 40, fillerMs: 80, quietMs: 60, ...extra });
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
  return { asked, dropped, ears, dial, base, say: (x, event = "transcript.final") => ears.at(-1).ws.send(JSON.stringify({ event, text: x })) };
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

const turnsAsked = (r) => r.asked.filter((a) => a.step === "turn").map((a) => a.body.turns);
test("the first sentence plays while the rest is still being written", async (t) => {
  const r = await rig(t, { extra: { quietMs: 5000 }, turn: () => [{ say: "एक।", audio: snd("S1") }, 300, { say: "दो?", audio: snd("S2") }, { done: { end: false } }] });
  const p = await r.dial(); await until(() => p.heard.includes("OPEN") && r.ears.length, "opening");
  r.say("हाँ"); await until(() => p.heard.includes("S1"), "first sentence");
  assert.ok(!p.heard.includes("S2"));
  await until(() => p.heard.includes("S2"), "second sentence"); await new Promise((d) => setTimeout(d, 50));
  r.say("कल"); await until(() => turnsAsked(r).length === 2, "next turn");
  assert.deepEqual(turnsAsked(r)[1].slice(1).map((x) => x.text), ["हाँ", "एक। दो?", "कल"]);
});

test("talking over the answer drops the rest of it", async (t) => {
  const r = await rig(t, { extra: { quietMs: 5000, earlyMs: 5000 }, turn: (turns) => turns.length > 2 ? [{ say: "ठीक।", audio: snd("NEW") }, { done: { end: false } }] : [{ say: "एक।", audio: snd("S1") }, 250, { say: "दो?", audio: snd("S2") }, { done: { end: true } }] });
  const p = await r.dial(IDS, false); await until(() => p.heard.includes("OPEN") && r.ears.length, "opening");
  r.say("हाँ"); await until(() => p.heard.includes("S1"), "first sentence");
  r.say("रुको", "transcript.partial"); await until(() => p.got.filter((e) => e.event === "clearAudio").length === 2, "silence");
  await new Promise((d) => setTimeout(d, 350)); assert.ok(!p.heard.includes("S2") && !p.closed);
  r.say("रुको"); await until(() => p.heard.includes("NEW"), "new answer");
  assert.deepEqual(turnsAsked(r)[1].slice(1).map((x) => x.text), ["हाँ", "एक।", "रुको"]);
});

test("the answer is fetched in the pause; dropped when the buyer goes on", async (t) => {
  const r = await rig(t, { extra: { quietMs: 5000 }, turn: () => [150, { say: "ठीक।", audio: snd("OK") }, { done: { end: false } }] });
  const p = await r.dial(); await until(() => p.heard.includes("OPEN") && r.ears.length, "opening");
  r.say("मैं घर", "transcript.partial"); await until(() => turnsAsked(r).length === 1, "early ask");
  r.say("मैं घर पर नहीं था", "transcript.partial"); await until(() => turnsAsked(r).length === 2, "second early ask");
  await until(() => r.dropped.includes("मैं घर"), "first one dropped");
  await new Promise((d) => setTimeout(d, 200)); assert.ok(!p.heard.includes("OK"), "nothing is said before the buyer has finished");
  r.say("मैं घर पर नहीं था।"); await until(() => p.heard.includes("OK"), "answer");
  assert.equal(turnsAsked(r).length, 2); // the early answer was used
});

test("a nod while thinking; the goodbye is not cut", async (t) => {
  const r = await rig(t, { extra: { quietMs: 5000, nodMs: 40, fillerMs: 5000 }, turn: () => [150, { say: "नमस्ते।", audio: snd("BYE") }, { done: { end: true } }] });
  const p = await r.dial(); await until(() => p.heard.includes("OPEN") && r.ears.length, "opening"); p.auto = false;
  r.say("हाँ"); await until(() => p.heard.includes("BYE"), "goodbye"); await new Promise((d) => setTimeout(d, 50));
  assert.deepEqual(p.heard, ["OPEN", "NOD", "BYE"]);
  const cleared = p.got.filter((e) => e.event === "clearAudio").length;
  r.say("ठीक है", "transcript.partial"); await new Promise((d) => setTimeout(d, 60));
  assert.equal(p.got.filter((e) => e.event === "clearAudio").length, cleared);
  p.ws.send(JSON.stringify({ event: "playedStream", name: p.got.filter((e) => e.event === "checkpoint").at(-1).name }));
  await until(() => p.closed, "hang up");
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
