"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, PhoneCall, PhoneOff, Send } from "lucide-react";
import { type CallFacts, type Decision, NODS, openingLine, type PhoneCall as LineCall, RAHUL_VOICES, type RahulSettings, SCENARIOS, sentences, type Turn, type Understood } from "@/lib/rahul";

/**
 * Practice call with Rahul on this computer: the browser listens and speaks, Claude thinks (api/admin/rahul).
 * One side speaks at a time: the microphone is off while Rahul talks, otherwise he would hear himself.
 */
type Phase = "idle" | "speaking" | "listening" | "thinking" | "paused" | "done";
/** One line of the live answer (api/admin/rahul, `live`). */
type Piece = { say?: string; audio?: string | null; voiceError?: string; done?: Omit<Reply, "audio" | "voiceError">; error?: string };
type Rec = {
  lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
};
type Reply = { say: string; end: boolean; understood: Understood; decision: Decision; ms: number; costUsd: number; audio: string | null; voiceError: string };

const recClass = () => {
  const W = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return W.SpeechRecognition ?? W.webkitSpeechRecognition ?? null;
};
const PHASE: Record<Phase, string> = { idle: "कॉल शुरू नहीं हुई", speaking: "राहुल बोल रहा है…", listening: "सुन रहा है, आप बोलिए", thinking: "राहुल सोच रहा है…", paused: "रुका हुआ है", done: "कॉल पूरी हुई" };
const MALE = /hemant|madhur|male|पुरुष/i;
const VOICE_KEY = "vs-rahul-voice";
const mp3 = (b64: string) => new Audio(`data:audio/mpeg;base64,${b64}`);
/** Silence after the last word that means "your turn"; shorter once the browser itself calls the sentence finished. */
const PAUSE_MS = 900, FINAL_MS = 600;
/** After this much silence the answer is already being fetched. If the buyer goes on, it is thrown away. */
const EARLY_MS = 250;
/** Still no answer this long after the buyer's turn ended: Rahul says "जी" meanwhile. */
const NOD_MS = 350;

async function post<T>(body: unknown): Promise<T> {
  const r = await fetch("/api/admin/rahul/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!r.ok || !j) throw new Error(j?.error?.message ?? "इंटरनेट या सर्वर की दिक्कत। फिर से कोशिश करें।");
  return j;
}

const ask = (facts: CallFacts, turns: Turn[], signal: AbortSignal) =>
  fetch("/api/admin/rahul/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "turn", live: true, facts, turns }), signal });
async function* pieces(r: Response): AsyncGenerator<Piece> {
  if (!r.ok || !r.body) {
    const j = (await r.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(j?.error?.message ?? "इंटरनेट या सर्वर की दिक्कत। फिर से कोशिश करें।");
  }
  const reader = r.body.getReader(), dec = new TextDecoder();
  for (let rest = ""; ;) {
    const { value, done } = await reader.read();
    rest += dec.decode(value, { stream: !done });
    const lines = rest.split("\n"); rest = lines.pop()!;
    for (const l of lines) if (l.trim()) yield JSON.parse(l) as Piece;
    if (done) return;
  }
}

type Line = { ready: boolean; missing: string; number: string };
type Props = { settings: RahulSettings; ready: boolean; voiceOn: boolean; line: Line; call: LineCall | null; canTalk: boolean; canTrain: boolean };
export function RahulLab({ settings, ready, voiceOn, line, call, canTalk, canTrain }: Props) {
  const [cfg, setCfg] = useState(settings);
  const [pick, setPick] = useState(SCENARIOS[0].key);
  const [facts, setFacts] = useState<CallFacts>(SCENARIOS[0].facts);
  const [phase, setPhase] = useState<Phase>("idle");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [hearing, setHearing] = useState("");
  const [typed, setTyped] = useState("");
  const [last, setLast] = useState<Reply | null>(null);
  const [stats, setStats] = useState({ n: 0, ms: 0, usd: 0 });
  const [err, setErr] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voice, setVoice] = useState("");
  const run = useRef(0); // every start, stop or interruption makes older callbacks void
  const rec = useRef<Rec | null>(null);
  const log = useRef<Turn[]>([]);
  const quiet = useRef(0);
  const sound = useRef<HTMLAudioElement | null>(null);
  const early = useRef<{ text: string; stop: AbortController; res: Promise<Response> } | null>(null); // answer asked for before the buyer's turn was surely over
  const asking = useRef<AbortController | null>(null);
  const nods = useRef<string[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const live = useRef({ cfg, facts, voices, voice }); live.current = { cfg, facts, voices, voice };

  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const load = () => {
      const v = speechSynthesis.getVoices().filter((x) => /^hi/i.test(x.lang));
      setVoices(v);
      let saved = ""; try { saved = localStorage.getItem(VOICE_KEY) ?? ""; } catch { /* private mode */ }
      setVoice((cur) => cur || (v.find((x) => x.name === saved) ?? v.find((x) => MALE.test(x.name)) ?? v[0])?.name || "");
    };
    load(); speechSynthesis.addEventListener("voiceschanged", load);
    return () => speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" }); }, [turns, hearing]);

  /** Silences both sides and voids everything still under way. */
  const hush = useCallback(() => {
    run.current++;
    asking.current?.abort(); asking.current = null;
    const r = rec.current; rec.current = null;
    if (r) { r.onresult = null; r.onend = null; r.onerror = null; try { r.abort(); } catch { /* already ended */ } }
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    if (sound.current) { sound.current.onended = null; sound.current.onerror = null; sound.current.pause(); sound.current = null; }
    setHearing("");
    return run.current;
  }, []);
  const dropEarly = useCallback(() => { early.current?.stop.abort(); early.current = null; }, []);
  useEffect(() => () => { hush(); dropEarly(); }, [hush, dropEarly]);

  const add = (t: Turn) => { log.current = [...log.current, t]; setTurns(log.current); };

  /** `audio` = Sarvam's sound; without it, or if it cannot play, the browser's own voice reads the text. */
  function speak(text: string, then: () => void, audio?: string | null) {
    const mine = hush();
    setPhase("speaking");
    say(mine, text, then, audio);
  }
  function say(mine: number, text: string, then: () => void, audio?: string | null) {
    if (audio) {
      const a = mp3(audio); sound.current = a;
      let gone = false;
      const own = () => { if (!gone && mine === run.current) { gone = true; say(mine, text, then); } };
      a.onended = () => { if (!gone && mine === run.current) { gone = true; then(); } };
      a.onerror = own;
      a.play().catch(own);
      return;
    }
    const { voices: vs, voice: name, cfg: c } = live.current;
    const v = vs.find((x) => x.name === name);
    const parts = "speechSynthesis" in window ? sentences(text) : [];
    const next = (i: number) => {
      if (mine !== run.current) return;
      if (i >= parts.length) { then(); return; }
      const u = new SpeechSynthesisUtterance(parts[i]);
      if (v) u.voice = v;
      u.lang = "hi-IN"; u.rate = c.speed;
      let gone = false;
      const on = () => { if (!gone) { gone = true; clearTimeout(guard); next(i + 1); } };
      // some browsers never report the end of a sentence
      const guard = setTimeout(on, 4000 + parts[i].length * 160 / c.speed);
      u.onend = on; u.onerror = on;
      speechSynthesis.speak(u);
    };
    next(0);
  }

  function listen() {
    const mine = hush();
    const SR = recClass();
    if (!SR) { setErr("माइक से बात Google Chrome या Edge में होती है। यहाँ नीचे लिखकर जवाब दें।"); setPhase("paused"); return; }
    const r = new SR();
    const touch = window.matchMedia("(pointer: coarse)").matches; // Android repeats words in continuous mode
    r.lang = "hi-IN"; r.continuous = !touch; r.interimResults = true;
    let heard = "", changed = 0, timer: ReturnType<typeof setTimeout> | undefined, soon: ReturnType<typeof setTimeout> | undefined, failed = false;
    dropEarly();
    r.onresult = (e) => {
      if (mine !== run.current) return;
      const all = Array.from(e.results), now = all.map((x) => x[0].transcript.trim()).join(" ").trim();
      const final = all.length > 0 && all[all.length - 1].isFinal, same = now === heard;
      if (!same) changed = Date.now();
      heard = now;
      setHearing(heard);
      if (touch || !heard || (same && !final)) return; // the same words again are not new speech: the pause goes on
      clearTimeout(timer);
      timer = setTimeout(() => { if (mine === run.current) { quiet.current = 0; void answer(heard); } }, Math.max(0, Math.min(final ? FINAL_MS : PAUSE_MS, changed + PAUSE_MS - Date.now())));
      if (same && early.current) return;
      clearTimeout(soon); dropEarly();
      soon = setTimeout(() => {
        if (mine !== run.current) return;
        const text = heard.slice(0, 1000), stop = new AbortController();
        const res = ask(live.current.facts, [...log.current, { who: "buyer", text }], stop.signal);
        res.catch(() => { /* dropped, or reported by answer() */ });
        early.current = { text, stop, res };
      }, EARLY_MS);
    };
    r.onerror = (e) => {
      if (mine !== run.current || e.error === "no-speech" || e.error === "aborted") return;
      failed = true;
      setErr(e.error === "not-allowed" || e.error === "service-not-allowed" ? "माइक बंद है। ऊपर पता-पट्टी के ताले पर टैप करके माइक चालू करें।" : e.error === "audio-capture" ? "इस कंप्यूटर पर माइक नहीं मिला। नीचे लिखकर जवाब दें।" : "आवाज़ नहीं सुन पाए। फिर से बोलें या लिखें।");
    };
    r.onend = () => {
      clearTimeout(timer); clearTimeout(soon);
      if (mine !== run.current) return;
      rec.current = null;
      if (heard) { quiet.current = 0; void answer(heard); return; }
      if (!failed && ++quiet.current < 3) { listen(); return; }
      quiet.current = 0; setPhase("paused");
    };
    rec.current = r;
    setPhase("listening");
    try { r.start(); } catch { setErr("माइक शुरू नहीं हुआ। फिर से कोशिश करें।"); setPhase("paused"); }
  }

  /** `text` empty: ask again for the buyer's last line, after an error. */
  async function answer(text: string) {
    const said = text.trim().slice(0, 1000);
    const mine = hush();
    setErr(""); setTyped("");
    if (said) add({ who: "buyer", text: said });
    setPhase("thinking");
    const began = Date.now(), before = log.current;
    const ready = early.current?.text === said && said ? early.current : null;
    if (ready) early.current = null; else dropEarly();
    const stop = ready?.stop ?? new AbortController();
    asking.current = stop;
    const queue: Array<{ text: string; audio?: string | null }> = [];
    let wake = () => {}, over = false, wait = 0;
    // plays what has arrived, in order; a stopped call never wakes it again
    const playing = (async () => {
      for (;;) {
        while (!queue.length) { if (over) return; await new Promise<void>((ok) => { wake = ok; }); }
        const p = queue.shift()!;
        if (mine !== run.current) return;
        await new Promise<void>((ok) => say(mine, p.text, ok, p.audio));
      }
    })();
    const put = (text: string, audio?: string | null) => { queue.push({ text, audio }); wake(); };
    const nod = setTimeout(() => { const n = log.current.length >> 1; const a = nods.current[n % NODS.length]; if (mine === run.current && a) put(NODS[n % NODS.length], a); }, NOD_MS);
    let told = "", failed = "", end = false;
    try {
      let done = false;
      for await (const p of pieces(await (ready?.res ?? ask(live.current.facts, before, stop.signal)))) {
        if (mine !== run.current) return;
        if (p.error) throw new Error(p.error);
        if (p.say) {
          clearTimeout(nod);
          if (!told) { wait = Date.now() - began; setPhase("speaking"); }
          told = `${told} ${p.say}`.trim();
          log.current = [...before, { who: "rahul", text: told }]; setTurns(log.current);
          if (p.voiceError) setErr(p.voiceError);
          put(p.say, p.audio);
        }
        if (p.done) {
          const j = p.done; done = true; end = j.end;
          setLast({ ...j, audio: null, voiceError: "" }); setStats((s) => ({ n: s.n + 1, ms: s.ms + wait, usd: s.usd + j.costUsd }));
        }
      }
      if (!done) throw new Error("राहुल का जवाब बीच में कट गया। फिर से बोलें।");
    } catch (e) { failed = (e as Error).message; }
    clearTimeout(nod);
    if (mine !== run.current) return;
    over = true; wake();
    await playing;
    if (mine !== run.current) return;
    asking.current = null;
    if (failed) { setErr(failed); setPhase("paused"); } else if (end) setPhase("done"); else listen();
  }

  async function start() {
    log.current = []; quiet.current = 0;
    setTurns([]); setLast(null); setErr(""); setStats({ n: 0, ms: 0, usd: 0 });
    const hello = openingLine(cfg, facts);
    add({ who: "rahul", text: hello });
    if (!voiceOn) { speak(hello, listen); return; }
    nods.current = [];
    void Promise.all(NODS.map((t) => post<{ audio: string | null }>({ op: "speak", text: t }))).then((x) => { nods.current = x.map((y) => y.audio ?? ""); }, () => { /* the call works without them */ });
    const mine = hush();
    setPhase("speaking");
    let audio: string | null = null;
    try { audio = (await post<{ audio: string | null }>({ op: "speak", text: hello })).audio; } catch (e) { if (mine === run.current) setErr((e as Error).message); }
    if (mine === run.current) speak(hello, listen, audio);
  }
  const stop = () => { hush(); dropEarly(); setPhase("done"); };
  const choose = (key: string) => { const s = SCENARIOS.find((x) => x.key === key)!; setPick(key); setFacts(s.facts); };

  const on = phase !== "idle" && phase !== "done";
  const waiting = turns[turns.length - 1]?.who === "buyer"; // an answer failed: can be asked again
  const field = (k: keyof CallFacts, label: string, num = false) => (
    <div className="field"><label htmlFor={`rf-${k}`}>{label}</label>
      <input id={`rf-${k}`} className="input" type={num ? "number" : "text"} min={num ? 0 : undefined} disabled={on} value={facts[k]} onChange={(e) => setFacts({ ...facts, [k]: num ? Math.max(0, Number(e.target.value) || 0) : e.target.value })} /></div>
  );

  return (
    <div className="rahul">
      <section className="card rahul-side">
        <h2>1. आप कौन-से ग्राहक बनेंगे?</h2>
        <div className="rahul-pick">
          {SCENARIOS.map((s) => <button key={s.key} type="button" className={pick === s.key ? "on" : ""} aria-pressed={pick === s.key} disabled={on} onClick={() => choose(s.key)}>{s.title}</button>)}
        </div>
        <p className="note small">{SCENARIOS.find((s) => s.key === pick)!.tip}</p>
        <details><summary>पार्सल की जानकारी बदलें</summary>
          <div className="rahul-facts">{field("buyerName", "ग्राहक का नाम")}{field("storeName", "दुकान")}{field("product", "सामान")}{field("courier", "कूरियर")}{field("codAmount", "COD (₹)", true)}{field("failReason", "कूरियर की बताई वजह")}{field("address", "पता")}</div>
        </details>
        {voiceOn ? <p className="tiny muted">राहुल Sarvam की आवाज़ में बोलेगा।</p> : voices.length > 0
          ? <div className="field"><label htmlFor="rv">राहुल की आवाज़ (टेस्ट के लिए)</label>
            <select id="rv" className="input" value={voice} onChange={(e) => { setVoice(e.target.value); try { localStorage.setItem(VOICE_KEY, e.target.value); } catch { /* private mode */ } }}>{voices.map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}</select></div>
          : <p className="tiny muted">इस ब्राउज़र में हिंदी आवाज़ नहीं मिली, इसलिए राहुल शायद सुनाई न दे। Google Chrome में खोलें।</p>}
      </section>

      <section className="card rahul-call" aria-label="टेस्ट कॉल">
        <div className="rahul-top">
          <div className={`rahul-dot ${phase}`} aria-hidden><Mic size={22} /></div>
          <div><b>{cfg.name}</b><div className="small muted" role="status">{PHASE[phase]}</div></div>
          {on ? <button type="button" className="btn rahul-end" onClick={stop}><PhoneOff size={17} aria-hidden /> कॉल काटें</button>
            : <button type="button" className="btn btn-orange" onClick={() => void start()} disabled={!ready || !canTalk || !facts.buyerName.trim()}><PhoneCall size={17} aria-hidden /> {phase === "done" ? "फिर से कॉल" : "टेस्ट कॉल शुरू करें"}</button>}
        </div>
        <div className="rahul-log" ref={box}>
          {turns.length === 0 && <p className="small muted">बटन दबाइए। राहुल बोलेगा, फिर माइक अपने आप चालू होगा। माइक की अनुमति माँगे तो “Allow” करें।</p>}
          {turns.map((t, i) => <p key={i} className={t.who}><small>{t.who === "rahul" ? cfg.name : "आप (ग्राहक)"}</small>{t.text}</p>)}
          {hearing && <p className="buyer hearing"><small>सुन रहा है</small>{hearing}</p>}
        </div>
        {err && <p className="small err" role="alert">{err}</p>}
        {on && (
          <div className="rahul-act">
            {phase === "speaking" && <button type="button" className="btn" onClick={listen}><Mic size={16} aria-hidden /> बीच में बोलें</button>}
            {phase === "paused" && (waiting
              ? <button type="button" className="btn btn-navy" onClick={() => void answer("")}>फिर से कोशिश करें</button>
              : <button type="button" className="btn btn-navy" onClick={() => { setErr(""); listen(); }}><Mic size={16} aria-hidden /> बोलिए</button>)}
            <form onSubmit={(e) => { e.preventDefault(); if (typed.trim() && phase !== "thinking" && !waiting) void answer(typed); }}>
              <input className="input" aria-label="लिखकर जवाब दें" placeholder="या लिखकर जवाब दें" maxLength={1000} value={typed} onChange={(e) => setTyped(e.target.value)} />
              <button className="btn" aria-label="भेजें" disabled={!typed.trim() || phase === "thinking" || waiting}><Send size={16} aria-hidden /></button>
            </form>
          </div>
        )}
      </section>

      <section className="card rahul-side" aria-live="polite">
        <h2>2. राहुल ने क्या समझा</h2>
        {!last ? <p className="small muted">बात शुरू होते ही यहाँ दिखेगा।</p> : <>
          <div className={`rahul-out ${last.decision.action}`}><b>{last.decision.title}</b>{last.decision.detail && <span>{last.decision.detail}</span>}</div>
          {last.understood.summaryHi && <p className="small">{last.understood.summaryHi}</p>}
          {(last.understood.newAddress || last.understood.landmark) && <p className="small"><b>नया पता:</b> {[last.understood.newAddress, last.understood.landmark].filter(Boolean).join(" · ")}</p>}
          <p className="tiny muted">आपकी बात पूरी होने के बाद जवाब औसतन {(stats.ms / stats.n / 1000).toFixed(1)} सेकंड में शुरू हुआ · इस कॉल में Claude का खर्च ${stats.usd.toFixed(3)}</p>
        </>}
        <p className="tiny muted">यह सिर्फ़ टेस्ट है: किसी ग्राहक को फ़ोन नहीं जाता, न कूरियर या ऑर्डर में कुछ बदलता है।</p>
        {canTrain && <Training cfg={cfg} onSaved={setCfg} disabled={on} voiceOn={voiceOn} />}
        {canTrain && <PhoneTest line={line} first={call} facts={facts} disabled={on || !ready} name={cfg.name} />}
      </section>
    </div>
  );
}

function Training({ cfg, onSaved, disabled, voiceOn }: { cfg: RahulSettings; onSaved: (s: RahulSettings) => void; disabled: boolean; voiceOn: boolean }) {
  const [v, setV] = useState(cfg);
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [trying, setTrying] = useState(false);
  async function hear() {
    setTrying(true); setMsg("");
    try { const j = await post<{ audio: string | null }>({ op: "speak", text: `नमस्ते! मैं ${v.name}, विश्वशिप का एआई असिस्टेंट। आपका पार्सल कल किस समय भेजें?`, voice: v.voice, speed: v.speed }); if (j.audio) await mp3(j.audio).play(); }
    catch (x) { setMsg((x as Error).message); }
    setTrying(false);
  }
  async function save(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setMsg("");
    try { const j = await post<{ settings: RahulSettings }>({ op: "settings", ...v }); setV(j.settings); onSaved(j.settings); setMsg("सेव हो गया। अगली टेस्ट कॉल में लागू होगा।"); }
    catch (x) { setMsg((x as Error).message); }
    setBusy(false);
  }
  return (
    <form onSubmit={save} className="rahul-train">
      <h2>3. राहुल को सिखाएँ</h2>
      <div className="field"><label htmlFor="rn">नाम (हिंदी में लिखें)</label><input id="rn" className="input" maxLength={30} value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></div>
      {voiceOn
        ? <div className="field"><label htmlFor="rvs">आवाज़</label><div className="rahul-voice">
          <select id="rvs" className="input" value={v.voice} onChange={(e) => setV({ ...v, voice: e.target.value })}>{RAHUL_VOICES.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
          <button type="button" className="btn" onClick={() => void hear()} disabled={trying || disabled}>{trying ? "रुकिए…" : "सुनें"}</button></div></div>
        : <p className="small">असली आवाज़ के लिए Sarvam की key लगाएँ: <a href="/admin/services/">API Keys &amp; Services</a></p>}
      <div className="field"><label htmlFor="rs">बोलने की रफ़्तार: {v.speed.toFixed(1)}</label><input id="rs" type="range" min={0.7} max={1.4} step={0.1} value={v.speed} onChange={(e) => setV({ ...v, speed: Number(e.target.value) })} /></div>
      <div className="field"><label htmlFor="rt">आपके निर्देश</label><textarea id="rt" className="input" rows={5} maxLength={6000} placeholder="जैसे: ग्राहक नाराज़ हो तो पहले माफ़ी माँगो। रविवार की डिलीवरी मत बोलो।" value={v.training} onChange={(e) => setV({ ...v, training: e.target.value })} /></div>
      <button className="btn btn-navy" disabled={busy || disabled}>{busy ? "सेव हो रहा है…" : "सेव करें"}</button>
      {msg && <p className="small" role="status">{msg}</p>}
    </form>
  );
}

/** A real call, only to the owner's own number saved with the Vobiz keys. */
function PhoneTest({ line, first, facts, disabled, name }: { line: Line; first: LineCall | null; facts: CallFacts; disabled: boolean; name: string }) {
  const [call, setCall] = useState(first);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const live = !!call && call.status !== "ended";
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => { post<{ call: LineCall | null }>({ op: "last_call" }).then((j) => setCall(j.call), () => { /* next try in 3 s */ }); }, 3000);
    return () => clearInterval(t);
  }, [live]);
  async function ring() {
    setBusy(true); setMsg("");
    try { setCall((await post<{ call: LineCall }>({ op: "call", facts })).call); } catch (x) { setMsg((x as Error).message); }
    setBusy(false);
  }
  return (
    <div className="rahul-train">
      <h2>4. अपने फ़ोन पर टेस्ट</h2>
      {!line.ready ? <p className="small">अभी बाकी है: {line.missing}। <a href="/admin/services/">API Keys &amp; Services</a></p> : <>
        <p className="small">कॉल सिर्फ़ आपके सेव किए नंबर {line.number} पर जाएगी, ऊपर चुने गए ग्राहक के रूप में।</p>
        <button type="button" className="btn btn-navy" onClick={() => void ring()} disabled={busy || live || disabled}><PhoneCall size={16} aria-hidden /> {live ? "कॉल चल रही है…" : "मेरे फ़ोन पर कॉल करो"}</button>
      </>}
      {msg && <p className="small err" role="alert">{msg}</p>}
      {call && <div className="rahul-phone">
        <p className="tiny muted">{new Date(call.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · {call.status === "calling" ? "घंटी जा रही है" : call.status === "talking" ? "बात चल रही है" : "कॉल पूरी हुई"}{call.note ? ` · ${call.note}` : ""}</p>
        {call.decision && call.decision.action !== "none" && <div className={`rahul-out ${call.decision.action}`}><b>{call.decision.title}</b><span>{call.summaryHi}</span></div>}
        {call.turns.length > 0 && <details><summary>पूरी बात देखें</summary>{call.turns.map((t, i) => <p key={i} className="small"><b>{t.who === "rahul" ? name : "आप"}:</b> {t.text}</p>)}</details>}
      </div>}
    </div>
  );
}
