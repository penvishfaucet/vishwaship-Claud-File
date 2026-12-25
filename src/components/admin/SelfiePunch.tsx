"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Start / end the working day with a selfie. Live front camera; when the browser gives no camera, the phone's own camera
 * app; when nothing works, a written reason (the manager sees it). The time is the server's.
 */
export function SelfiePunch({ side }: { side: "in" | "out" }) {
  const video = useRef<HTMLVideoElement>(null), stream = useRef<MediaStream | null>(null), pick = useRef<HTMLInputElement>(null);
  const [mode, setMode] = useState<"idle" | "opening" | "live" | "shot" | "none">("idle");
  const [shot, setShot] = useState<{ blob: Blob; url: string; via: string } | null>(null);
  const [note, setNote] = useState(""), [busy, setBusy] = useState(false), [err, setErr] = useState(""), [done, setDone] = useState("");
  const stop = useCallback(() => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; }, []);
  useEffect(() => stop, [stop]);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);
  useEffect(() => { if (mode === "live" && video.current && stream.current) { video.current.srcObject = stream.current; void video.current.play().catch(() => {}); } }, [mode]);

  async function open() {
    setErr(""); setShot(null); setMode("opening");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("none");
      stop();
      stream.current = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 960 } }, audio: false });
      setMode("live");
    } catch (e) {
      setMode("none");
      setErr((e as Error).name === "NotAllowedError" ? "The camera is blocked. Allow the camera for this site in the browser, then try again." : "The camera did not open.");
    }
  }
  /** Small JPEG (720 px) from the video or a picked photo. */
  function toJpeg(src: CanvasImageSource, w: number, h: number, via: string) {
    const k = Math.min(1, 720 / Math.max(w, h)), c = document.createElement("canvas");
    c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext("2d")!.drawImage(src, 0, 0, c.width, c.height);
    c.toBlob((b) => { if (!b) { setErr("The picture could not be taken. Please try again."); return; } setShot({ blob: b, url: URL.createObjectURL(b), via }); setMode("shot"); stop(); }, "image/jpeg", 0.8);
  }
  function snap() {
    const v = video.current;
    if (!v?.videoWidth) { setErr("The camera is still starting. Please try again in a moment."); return; }
    setErr(""); toJpeg(v, v.videoWidth, v.videoHeight, "live");
  }
  async function picked(f: File | undefined) {
    if (!f) return;
    try { const b = await createImageBitmap(f); setErr(""); toJpeg(b, b.width, b.height, "camera_app"); } catch { setErr("This picture could not be read. Please take it again."); }
  }
  async function send() {
    setBusy(true); setErr("");
    try {
      const fd = new FormData();
      fd.set("side", side); fd.set("via", shot?.via ?? "none"); fd.set("note", note);
      if (shot) fd.set("photo", shot.blob, "selfie.jpg");
      const r = await fetch("/api/admin/attendance/", { method: "POST", body: fd }), j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error?.message ?? "It could not be saved. Please try again."); return; }
      setDone(j.message);
      setTimeout(() => window.location.assign("/admin/my-day/"), 1500);
    } catch { setErr("No internet connection. Please try again."); } finally { setBusy(false); }
  }

  if (done) return <p className="hr-done" role="status">{done}</p>;
  return (
    <div className="hr-punch">
      <div className="hr-cam">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {mode === "shot" && shot ? <img src={shot.url} alt="Your selfie" /> : mode === "live" ? <video ref={video} playsInline muted aria-label="Camera" /> : <span>{mode === "opening" ? "Opening the camera…" : "Your selfie comes here"}</span>}
      </div>
      <div className="hr-acts">
        {(mode === "idle" || mode === "opening") && <button className="btn btn-orange" onClick={open} disabled={mode === "opening"}>Open camera</button>}
        {mode === "live" && <button className="btn btn-orange" onClick={snap}>Take selfie</button>}
        {mode === "shot" && <><button className="btn btn-orange" onClick={send} disabled={busy}>{busy ? "Saving…" : side === "in" ? "Start my work" : "End my work"}</button><button className="btn btn-outline" onClick={open} disabled={busy}>Take again</button></>}
        {mode === "none" && <>
          <button className="btn btn-orange" onClick={open} disabled={busy}>Try again</button>
          <button className="btn btn-outline" onClick={() => pick.current?.click()} disabled={busy}>Use the phone camera</button>
          <div className="field"><label htmlFor="hr-why">Camera not working? Write why</label><input id="hr-why" className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <button className="btn btn-outline" onClick={send} disabled={busy || note.trim().length < 5}>{busy ? "Saving…" : `${side === "in" ? "Start" : "End"} without a selfie`}</button>
        </>}
        <input ref={pick} type="file" accept="image/*" capture="user" hidden onChange={(e) => void picked(e.target.files?.[0])} />
        {err && <p className="err small" role="alert">{err}</p>}
      </div>
    </div>
  );
}
