"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { FILE_LIMITS, VOICE_MAX_SECONDS, voiceFileName } from "@/lib/support";

/**
 * Voice in the Support Chat (owner 2026-12-25), two separate things:
 *  - useRecorder: records a voice message and gives back a normal file (sent like any attachment);
 *  - useDictation: speech to text while the person speaks, word for word as the browser hears it (never rewritten).
 * The microphone is used only after a tap and is released as soon as the recording ends.
 */

export type VoiceLang = "hi-IN" | "en-IN";
type SpeechResult = { isFinal: boolean; 0: { transcript: string } };
type Rec = {
  lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void; abort(): void;
  onresult: ((e: { results: ArrayLike<SpeechResult> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null;
};
const speechClass = () => {
  if (typeof window === "undefined") return null;
  const W = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
  return W.SpeechRecognition ?? W.webkitSpeechRecognition ?? null;
};
const isTouch = () => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;
const MIC_BLOCKED = "Microphone is blocked. Allow it for this site (lock icon in the address bar) and tap again.";

const LANG_KEY = "vs-voice-lang";
export function useVoiceLang(): [VoiceLang, (l: VoiceLang) => void] {
  const [lang, set] = useState<VoiceLang>("hi-IN");
  useEffect(() => { try { if (localStorage.getItem(LANG_KEY) === "en-IN") set("en-IN"); } catch { /* private mode */ } }, []);
  return [lang, (l) => { set(l); try { localStorage.setItem(LANG_KEY, l); } catch { /* ignore */ } }];
}

const join = (a: string, b: string) => { const x = a.trimEnd(), y = b.trim(); return x && y ? `${x} ${y}` : x || y; };

/** `onText` gets everything said since start (not only the newest words). `quiet`: runs beside a recording, so its errors are not shown. */
export function useDictation(onText: (said: string) => void, onError: (m: string) => void) {
  const [listening, setListening] = useState(false);
  const rec = useRef<Rec | null>(null);
  const cb = useRef({ onText, onError }); cb.current = { onText, onError };

  const stop = useCallback(() => { const r = rec.current; rec.current = null; try { r?.stop(); } catch { /* already ended */ } }, []);
  /** Ends at once; words still on their way are thrown away. */
  const cancel = useCallback(() => {
    const r = rec.current; rec.current = null;
    if (r) { r.onresult = null; r.onend = null; try { r.abort(); } catch { /* already ended */ } }
    setListening(false);
  }, []);
  const start = useCallback((lang: VoiceLang, quiet = false) => {
    const SR = speechClass();
    if (!SR) { if (!quiet) cb.current.onError("Speaking to write works in Google Chrome, Edge or Safari. You can send a voice message instead."); return; }
    cancel();
    const r = new SR();
    // Android repeats words in continuous mode: there each sentence is its own run, started again until Stop
    const single = isTouch();
    r.lang = lang; r.continuous = !single; r.interimResults = true;
    let done = "", now = "", failed = false;
    r.onresult = (e) => {
      now = "";
      for (let i = 0; i < e.results.length; i++) now = join(now, e.results[i][0].transcript);
      cb.current.onText(join(done, now));
    };
    r.onerror = (e) => {
      if (e.error === "no-speech") return; // a pause: goes on by itself
      failed = true;
      if (quiet || e.error === "aborted") return;
      cb.current.onError(e.error === "not-allowed" || e.error === "service-not-allowed" ? MIC_BLOCKED : e.error === "network" ? "No internet for speech to text. Try again." : "Could not hear you. Tap and speak again.");
    };
    r.onend = () => {
      done = join(done, now); now = "";
      if (rec.current === r && !failed) { try { r.start(); return; } catch { /* ends below */ } }
      if (rec.current === r) rec.current = null;
      if (!rec.current) setListening(false);
    };
    rec.current = r;
    try { r.start(); setListening(true); } catch { rec.current = null; if (!quiet) cb.current.onError("Could not start the microphone. Tap again."); }
  }, [cancel]);
  useEffect(() => cancel, [cancel]);
  return { listening, start, stop, cancel };
}

const TYPES = ["audio/mp4;codecs=mp4a.40.2", "audio/webm;codecs=opus", "audio/mp4", "audio/webm", "audio/ogg;codecs=opus"];

export type RecorderState = "idle" | "starting" | "recording";
/** `onLimit` is called when the longest length is reached; the caller then stops as if the person had tapped Stop. */
export function useRecorder(onError: (m: string) => void, onLimit: () => void) {
  const [state, setState] = useState<RecorderState>("idle");
  const [seconds, setSeconds] = useState(0);
  const mr = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const run = useRef(0); // a tap on Delete while the browser still asks for permission makes the late answer void
  const began = useRef(0);
  const chunks = useRef<Blob[]>([]);
  const cb = useRef({ onError, onLimit }); cb.current = { onError, onLimit };

  const release = useCallback(() => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; mr.current = null; }, []);
  const cancel = useCallback(() => {
    run.current++;
    const r = mr.current;
    if (r) { r.ondataavailable = null; r.onstop = null; if (r.state !== "inactive") r.stop(); }
    release(); setState("idle");
  }, [release]);

  const start = useCallback(async () => {
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) { cb.current.onError("This browser cannot record audio. Please use Google Chrome."); return false; }
    const mine = ++run.current;
    setState("starting"); setSeconds(0);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      if (mine !== run.current) { s.getTracks().forEach((t) => t.stop()); return false; }
      stream.current = s;
      const mimeType = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
      const r = new MediaRecorder(s, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
      chunks.current = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.current.push(e.data); };
      mr.current = r; began.current = Date.now();
      r.start(1000);
      setState("recording");
      return true;
    } catch (e) {
      if (mine !== run.current) return false;
      release(); setState("idle");
      const n = (e as Error).name;
      cb.current.onError(n === "NotAllowedError" || n === "SecurityError" ? MIC_BLOCKED : n === "NotFoundError" ? "No microphone found on this device." : "Could not start the microphone. Close other apps that use it and try again.");
      return false;
    }
  }, [release]);

  /** Ends the recording and gives the file (null: nothing usable was recorded). */
  const stop = useCallback(() => new Promise<File | null>((done) => {
    const r = mr.current;
    if (!r) { done(null); return; }
    const secs = Math.max(1, Math.round((Date.now() - began.current) / 1000)), short = Date.now() - began.current < 700;
    const finish = () => {
      const type = (r.mimeType || "audio/webm").split(";")[0];
      const blob = new Blob(chunks.current, { type });
      release(); setState("idle");
      if (short || !blob.size) { cb.current.onError("Too short. Tap the mic, speak, then send."); done(null); return; }
      if (blob.size > FILE_LIMITS.audio) { cb.current.onError("This recording is too long. Please record a shorter one."); done(null); return; }
      done(new File([blob], voiceFileName(secs, type), { type }));
    };
    r.onstop = finish;
    if (r.state === "inactive") finish(); else r.stop();
  }), [release]);

  useEffect(() => {
    if (state !== "recording") return;
    const t = setInterval(() => {
      const s = Math.floor((Date.now() - began.current) / 1000);
      setSeconds(s);
      if (s >= VOICE_MAX_SECONDS) { clearInterval(t); cb.current.onLimit(); }
    }, 250);
    return () => clearInterval(t);
  }, [state]);
  useEffect(() => cancel, [cancel]);
  return { state, seconds, start, stop, cancel };
}

/** Speech to text can run beside a recording only on a computer: a phone gives the microphone to one of them. */
export const canTranscribeWhileRecording = () => !isTouch() && !!speechClass();
