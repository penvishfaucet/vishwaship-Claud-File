"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
/** A distinct short tone per notification category (in-app; the Android app uses its own channel sounds). */
let ctx: AudioContext | null = null;
export function playSound(category: string) {
  try {
    ctx = ctx ?? new (window.AudioContext || (window as any).webkitAudioContext)();
    const notes: Record<string, number[]> = {
      new_lead: [660, 880], assigned: [523, 659, 784], whatsapp: [880, 988], followup: [587, 698], overdue: [440, 370, 440],
      meeting: [784, 659], recharge: [523, 784, 1047], conversion: [659, 784, 988, 1319], instruction: [494, 494], escalation: [330, 262, 330, 262],
    };
    const seq = notes[category] ?? [700];
    let t = ctx.currentTime;
    for (const f of seq) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = category === "escalation" || category === "overdue" ? "square" : "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.18);
      t += 0.17;
    }
  } catch { /* sound not allowed until the first tap */ }
}

/** Turn on phone notifications for this login (Web Push; the Android app shows them in its own channels). */
export async function enablePush(): Promise<string> {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return "This phone / browser does not support notifications. Install the Vishwaship CRM app.";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return "Notifications are blocked. Allow them in the phone settings for this app.";
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  const r = await fetch("/api/crm/push/", { credentials: "include" });
  if (!r.ok) return "Could not turn on notifications. Please sign in again.";
  const { publicKey } = await r.json();
  const pad = "=".repeat((4 - (publicKey.length % 4)) % 4);
  const raw = atob((publicKey + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const key = Uint8Array.from(raw, (c) => c.charCodeAt(0));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }));
  const s = await fetch("/api/crm/push/", { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(sub.toJSON()) });
  return s.ok ? "Notifications are on for this phone." : "Could not turn on notifications.";
}
