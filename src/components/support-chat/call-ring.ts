"use client";
import { ownerAlertRings } from "@/lib/owner-alert";

/** The ring for an urgent call (owner 2026-12-31): a phone bell, about 6 seconds, loud. Only from 8 am to 10 pm. */
let ctx: AudioContext | null = null;
const audio = () => {
  const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  return C ? (ctx ??= new C()) : null;
};
/** Browsers allow sound only after the first click or key on the page. */
export function unlockSound() { try { void audio()?.resume(); } catch { /* no sound on this browser */ } }
/** False = the browser would not play it yet. */
export function ringCall(now = new Date(), test = false): boolean {
  if (!test && !ownerAlertRings(now)) return true;
  const c = audio();
  if (!c || c.state !== "running") return false;
  for (let ring = 0; ring < 3; ring++) for (let i = 0; i < 16; i++) {
    const t = c.currentTime + ring * 2 + i * 0.07, o = c.createOscillator(), g = c.createGain();
    o.type = "square"; o.frequency.value = i % 2 ? 1180 : 940;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.068);
    o.connect(g).connect(c.destination); o.start(t); o.stop(t + 0.07);
  }
  return true;
}
