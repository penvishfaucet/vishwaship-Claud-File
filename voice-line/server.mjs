/**
 * Rahul's voice server: carries the live sound of one phone call. Runs on a small VPS, because the website's host
 * accepts no incoming WebSockets.
 *   Vobiz ⇄ this server (8 kHz mu-law)   → Sarvam (speech to text) → website /api/webhooks/rahul-line/turn/ (Claude, rules, voice)
 * It decides nothing and stores nothing: no recordings, no transcripts, no phone numbers.
 * Env: SITE_URL, LINE_SECRET (same as in Admin → API Keys & Services → Vobiz), SARVAM_API_KEY, PORT.
 */
import http from "node:http";
import { timingSafeEqual } from "node:crypto";
import { pathToFileURL } from "node:url";
import WebSocket, { WebSocketServer } from "ws";

const BYTES_PER_MS = 8; // 8 kHz mu-law
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const letters = (s) => String(s ?? "").replace(/[^\p{L}\p{N}]/gu, "").length;
const words = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
const sameWords = (a, b) => words(a) === words(b);

export class Call {
  constructor(phone, ids, cfg) {
    Object.assign(this, { phone, ids, cfg, streamId: "", turns: [], run: 0, playing: false, playEnd: 0, thinking: false, told: "", last: false, guessed: "", early: null, asked: null, marks: 0, quiet: 0, over: false, started: false, waiting: [], ear: null });
    this.limit = setTimeout(() => this.finish(), cfg.maxCallMs);
    phone.on("message", (m) => { try { this.fromPhone(JSON.parse(m)); } catch (e) { this.log("bad phone message", e); } });
    phone.on("close", () => this.finish());
    phone.on("error", () => this.finish());
  }
  log(what, e) { console.error(`[call ${this.ids.c}] ${what}${e ? `: ${e.message}` : ""}`); }

  async site(step, body = {}) {
    const r = await fetch(`${this.cfg.site}/api/webhooks/rahul-line/${step}/`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.secret}` },
      body: JSON.stringify({ ...this.ids, ...body }), signal: AbortSignal.timeout(this.cfg.siteTimeoutMs),
    });
    if (!r.ok) throw new Error(`website HTTP ${r.status}`);
    return r.json();
  }

  /** Asks the website for Rahul's answer to `turns`. It comes sentence by sentence, one JSON line each. */
  ask(turns) {
    const stop = new AbortController();
    const res = fetch(`${this.cfg.site}/api/webhooks/rahul-line/turn/`, {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.cfg.secret}` },
      body: JSON.stringify({ ...this.ids, turns }), signal: AbortSignal.any([stop.signal, AbortSignal.timeout(this.cfg.siteTimeoutMs)]),
    });
    res.catch(() => { /* dropped, or reported by buyerSaid */ });
    return { turns, stop, res };
  }
  async *pieces(a) {
    const r = await a.res;
    if (!r.ok) throw new Error(`website HTTP ${r.status}`);
    const dec = new TextDecoder();
    let rest = "";
    for await (const chunk of r.body) {
      const lines = (rest + dec.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop();
      for (const l of lines) if (l.trim()) yield JSON.parse(l);
    }
  }

  fromPhone(m) {
    if (m.event === "start") return void this.begin(m.start.streamId);
    if (m.event === "media" && m.media?.payload) return this.hear(m.media.payload);
    if (m.event === "playedStream" && m.name === `m${this.marks}`) this.played();
  }

  async begin(streamId) {
    if (this.started) return;
    this.started = true; this.streamId = streamId;
    try {
      const s = await this.site("start"); // refuses an unknown or finished call
      if (this.over) return;
      this.phrases = s.phrases;
      this.turns.push({ who: "rahul", text: s.opening.text });
      this.openEar();
      this.play(s.opening.audio);
    } catch (e) { this.log("start", e); this.finish(); }
  }

  openEar() {
    const q = new URLSearchParams({ model: "saaras:v4", language_code: "hi-IN", stream_type: "fast", encoding: "mulaw", sample_rate: "8000", endpointing: "vad", silence_duration_ms: String(this.cfg.pauseMs) });
    const ear = this.ear = new WebSocket(`${this.cfg.sarvam}/speech-to-text-realtime/ws?${q}`, { headers: { "API-SUBSCRIPTION-KEY": this.cfg.sarvamKey } });
    ear.on("open", () => { for (const a of this.waiting.splice(0)) this.hear(a); });
    ear.on("message", (d) => {
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m.event === "transcript.partial" && letters(m.text) >= 2) { this.buyerSpeaks(); this.guess(m.text.trim()); }
      else if (m.event === "transcript.final" && letters(m.text)) this.buyerSaid(m.text.trim());
      else if (m.event === "error") this.log(`Sarvam ${m.code}`, { message: m.message });
    });
    ear.on("error", (e) => this.log("Sarvam", e));
    ear.on("close", () => { if (!this.over && this.ear === ear) this.giveUp(); }); // deaf: say sorry and end
  }
  hear(payload) {
    if (this.ear?.readyState === WebSocket.OPEN) this.ear.send(JSON.stringify({ event: "audio_input", audio: payload }));
    else if (this.waiting.length < 250) this.waiting.push(payload); // at most 5 s
  }

  send(o) { if (this.phone.readyState === WebSocket.OPEN) this.phone.send(JSON.stringify({ streamId: this.streamId, ...o })); }
  /** Plays sound; the checkpoint after it tells us when the buyer has heard it all. */
  play(b64, last = false) {
    const b = Buffer.from(b64, "base64");
    clearTimeout(this.quietTimer); clearTimeout(this.playTimer);
    this.playing = true; this.last = last;
    this.playEnd = Math.max(Date.now(), this.playEnd) + b.length / BYTES_PER_MS; // the phone line plays one sound after the other
    for (let i = 0; i < b.length; i += 8000) this.send({ event: "playAudio", media: { contentType: "audio/x-mulaw", sampleRate: 8000, payload: b.subarray(i, i + 8000).toString("base64") } });
    this.send({ event: "checkpoint", name: `m${++this.marks}` });
    // never hang on a lost checkpoint
    const mark = this.marks;
    this.playTimer = setTimeout(() => { if (mark === this.marks) this.played(); }, this.playEnd - Date.now() + 3000);
  }
  played() {
    if (!this.playing || this.over) return;
    this.playing = false; this.playEnd = 0; clearTimeout(this.playTimer);
    if (this.last) return this.finish();
    if (!this.thinking) this.awaitBuyer();
  }
  awaitBuyer() {
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => (++this.quiet > 2 ? this.giveUp() : this.play(this.phrases.hello)), this.cfg.quietMs);
  }
  giveUp() { if (!this.over && !this.last) { this.run++; this.thinking = false; this.asked?.stop.abort(); this.dropEarly(); this.play(this.phrases?.sorry ?? "", true); } }

  /** The buyer talks over Rahul: he stops at once. His goodbye is not cut. */
  buyerSpeaks() {
    if (this.last) return;
    // he was in the middle of his answer: the rest of it is not wanted any more
    if (this.thinking && this.told) { this.run++; this.thinking = false; this.asked?.stop.abort(); clearTimeout(this.waitTimer); }
    if (this.playing) { this.playing = false; this.playEnd = 0; this.marks++; clearTimeout(this.playTimer); this.send({ event: "clearAudio" }); }
    if (!this.thinking) this.awaitBuyer(); // a sound that never becomes words must not leave the line silent
  }
  /** The call so far plus these words. Still thinking about the first half of a sentence: both halves are one. */
  withBuyer(text) {
    const end = this.turns.at(-1);
    return end?.who === "buyer" ? [...this.turns.slice(0, -1), { who: "buyer", text: `${end.text} ${text}`.slice(0, 1000) }] : [...this.turns, { who: "buyer", text: text.slice(0, 1000) }];
  }
  dropEarly() { clearTimeout(this.earlyTimer); this.guessed = ""; this.early?.stop.abort(); this.early = null; }
  /** Words not final yet, but no new ones for a moment: the answer is fetched already. If the buyer goes on, it is thrown away. */
  guess(text) {
    if (this.over || this.last || text === this.guessed) return;
    this.dropEarly(); this.guessed = text;
    this.earlyTimer = setTimeout(() => { if (!this.over && !this.last) this.early = this.ask(this.withBuyer(text)); }, this.cfg.earlyMs);
  }

  async buyerSaid(text) {
    if (this.over || this.last) return;
    this.buyerSpeaks(); this.quiet = 0;
    this.asked?.stop.abort();
    const turns = this.turns = this.withBuyer(text), mine = ++this.run;
    let a = null;
    if (this.early && this.early.turns.length === turns.length && sameWords(this.early.turns.at(-1).text, turns.at(-1).text)) { a = this.early; this.early = null; }
    this.dropEarly();
    this.thinking = true; this.told = "";
    for (const t of [this.quietTimer, this.waitTimer, this.nodTimer]) clearTimeout(t);
    const waiting = () => mine === this.run && this.thinking && !this.told && !this.playing;
    const nods = this.phrases.nods ?? [];
    this.nodTimer = setTimeout(() => { if (waiting() && nods.length) this.play(nods[(turns.length >> 1) % nods.length]); }, this.cfg.nodMs);
    this.waitTimer = setTimeout(() => { if (waiting()) this.play(this.phrases.wait); }, this.cfg.fillerMs);
    let done = null;
    for (let i = 0; i < 2 && !done && !this.told; i++) {
      this.asked = a ?? this.ask(turns); a = null;
      try {
        for await (const p of this.pieces(this.asked)) {
          if (mine !== this.run || this.over) return;
          if (p.error || (p.say && !p.audio)) throw new Error(p.error || p.voiceError || "no voice");
          if (p.say) {
            this.told = `${this.told} ${p.say}`.trim();
            this.turns = [...turns, { who: "rahul", text: this.told }];
            this.play(p.audio);
          }
          if (p.done) done = p.done;
        }
      } catch (e) { if (mine === this.run && !this.over) this.log("turn", e); }
      if (mine !== this.run || this.over) return;
    }
    clearTimeout(this.waitTimer); clearTimeout(this.nodTimer); this.thinking = false;
    if (!this.told) return this.giveUp();
    if (done?.end) { this.last = true; if (!this.playing) this.finish(); } else if (!this.playing) this.awaitBuyer();
  }

  finish() {
    if (this.over) return;
    this.over = true; this.run++;
    for (const t of [this.limit, this.quietTimer, this.playTimer, this.waitTimer, this.nodTimer]) clearTimeout(t);
    this.asked?.stop.abort(); this.dropEarly();
    this.send({ event: "stop" });
    try { if (this.ear?.readyState === WebSocket.OPEN) this.ear.send(JSON.stringify({ event: "end" })); this.ear?.close(); } catch { /* already gone */ }
    setTimeout(() => this.phone.close(), 500).unref();
  }
}

export function start(env, extra = {}) {
  const cfg = { site: env.SITE_URL?.replace(/\/+$/, ""), secret: env.LINE_SECRET, sarvamKey: env.SARVAM_API_KEY, sarvam: "wss://api.sarvam.ai",
    pauseMs: 600, earlyMs: 250, nodMs: 350, fillerMs: 4000, quietMs: 8000, maxCallMs: 300_000, siteTimeoutMs: 30_000, maxCalls: 5, ...extra };
  if (!cfg.site || !cfg.sarvamKey || (cfg.secret ?? "").length < 32) throw new Error("Set SITE_URL, SARVAM_API_KEY and LINE_SECRET (32+ characters)");
  const server = http.createServer((q, r) => {
    const ok = q.url === "/health" && same(q.headers.authorization ?? "", `Bearer ${cfg.secret}`);
    r.writeHead(q.url !== "/health" ? 404 : ok ? 200 : 401).end(ok ? "ok" : "");
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  server.on("upgrade", (q, socket, head) => {
    const u = new URL(q.url, "http://x"), ids = { c: u.searchParams.get("c") ?? "", t: u.searchParams.get("t") ?? "" };
    if (u.pathname !== "/call" || !/^[\w-]{8,40}$/.test(ids.c) || !/^[\w-]{20,80}$/.test(ids.t) || wss.clients.size >= cfg.maxCalls) return socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    wss.handleUpgrade(q, socket, head, (ws) => {
      const call = new Call(ws, ids, cfg);
      setTimeout(() => { if (!call.started) call.finish(); }, 10_000).unref();
    });
  });
  return new Promise((done) => server.listen(Number(env.PORT ?? 8080), "127.0.0.1", () => done(server)));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start(process.env).then((s) => console.log(`Rahul's voice server listens on ${s.address().port}`));
}
