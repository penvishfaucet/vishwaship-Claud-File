import { freeTrialStatus } from "@/lib/free-trial";
import { orgFreeTrialWindow } from "@/server/free-trial";

/** Notification pages (owner 2026-12-29): when the free month ends, and why no credits are taken until then. */
export async function FreeTrialNote({ orgId, credits, perMessage }: { orgId: string; credits: number; perMessage: number }) {
  const s = freeTrialStatus(await orgFreeTrialWindow(orgId).catch(() => null));
  if (!s) return null;
  const on = s.until.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
  const each = `${perMessage} credit${perMessage === 1 ? "" : "s"} per message`;
  return (
    <section className="card mb12" style={{ padding: 14 }} aria-label="Free month">
      <div className="small">
        <b>Free month for WhatsApp updates</b>{" "}
        <span className={`chip ${s.state === "running" ? "c-active" : "c-draft"}`}>{s.state === "running" ? `${s.daysLeft} day${s.daysLeft === 1 ? "" : "s"} left` : "Ended"}</span>
        <div className="muted mt8">
          {s.state === "running"
            ? <>Free until <b>{on}</b>. No credits are taken before that; after it, {each} (offers and cart reminders cost more).{credits > 0 && <> Your {credits.toLocaleString("en-IN")} credits stay safe.</>}</>
            : <>Your free month ended on <b>{on}</b>. WhatsApp updates now use {each}.{credits < perMessage && <> <b>You have no credits left, so messages will not go out. Please buy credits.</b></>}</>}
        </div>
      </div>
    </section>
  );
}
