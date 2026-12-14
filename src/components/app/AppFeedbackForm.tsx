"use client";
import { useEffect, useState } from "react";
import { Star } from "lucide-react";
import { isAndroid, isIos } from "./app-client";

const LABELS = ["", "Poor", "Needs work", "Okay", "Good", "Excellent"];

/** Beta feedback form on /download-app/ (saved to app_feedback; Admin → App Notifications shows it). */
export function AppFeedbackForm() {
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  const [err, setErr] = useState("");
  const [os, setOs] = useState<"android" | "ios" | "other">("other");
  useEffect(() => { setOs(isIos() ? "ios" : isAndroid() ? "android" : "other"); }, []);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!rating) { setErr("Please choose a rating (1 to 5 stars)."); setState("error"); return; }
    const fd = new FormData(e.currentTarget);
    setState("sending"); setErr("");
    const r = await fetch("/api/public/app-feedback/", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ rating, message: String(fd.get("message") ?? ""), name: String(fd.get("name") ?? ""), contact: String(fd.get("contact") ?? ""), phoneOs: os }),
    }).catch(() => null);
    if (r?.ok) { setState("done"); return; }
    const j = (await r?.json().catch(() => ({}))) as { error?: { message?: string } } | undefined;
    setErr(j?.error?.message ?? "Could not send. Please check your internet and try again."); setState("error");
  };

  if (state === "done") return <div className="abf-done" role="status"><b>Thank you! 🙏</b><span>Your feedback reached the Vishwaship team. It helps us make the app ready for the Play Store and App Store.</span></div>;
  return (
    <form className="abf" onSubmit={submit}>
      <div className="abf-stars" role="radiogroup" aria-label="Your rating" onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={`${n} star${n > 1 ? "s" : ""}`} onMouseEnter={() => setHover(n)} onClick={() => setRating(n)}>
            <Star size={30} fill={(hover || rating) >= n ? "#f5a524" : "none"} color={(hover || rating) >= n ? "#f5a524" : "#c3cad8"} aria-hidden />
          </button>
        ))}
        <span className="abf-lbl">{LABELS[hover || rating] || "Tap to rate"}</span>
      </div>
      <label className="abf-f"><span>What did you like? What should we improve?</span>
        <textarea name="message" required minLength={3} maxLength={1500} rows={4} placeholder="e.g. Booking is fast. Please add … / This screen was confusing …" /></label>
      <div className="abf-2">
        <label className="abf-f"><span>Your name (optional)</span><input name="name" maxLength={80} autoComplete="name" /></label>
        <label className="abf-f"><span>Mobile or email (optional)</span><input name="contact" maxLength={120} autoComplete="tel" placeholder="So we can reply" /></label>
      </div>
      {state === "error" && <p className="abf-err" role="alert">{err}</p>}
      <button className="abp-go abf-send" disabled={state === "sending"}>{state === "sending" ? "Sending…" : "Send feedback"}</button>
    </form>
  );
}
