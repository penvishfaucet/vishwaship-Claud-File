"use client";
import { useState } from "react";

type Step = { label: string; at: string; note?: string };

/** Right-hand "Activity Log / Tracking Info" box of the order summary: numbered timeline, newest first. */
export function SummaryTabs({ activity, tracking }: { activity: Step[]; tracking: Step[] }) {
  const [tab, setTab] = useState<"activity" | "tracking">(tracking.length ? "tracking" : "activity");
  const list = tab === "activity" ? activity : tracking;
  return (
    <section className="card os-tabs" aria-label="Activity and tracking">
      <div className="os-tabbar" role="tablist">
        <button type="button" role="tab" aria-selected={tab === "activity"} className={tab === "activity" ? "on" : ""} onClick={() => setTab("activity")}>Activity Log</button>
        <button type="button" role="tab" aria-selected={tab === "tracking"} className={tab === "tracking" ? "on" : ""} onClick={() => setTab("tracking")}>Tracking Info</button>
      </div>
      {list.length === 0 ? <p className="small muted" style={{ padding: "12px 4px" }}>{tab === "tracking" ? "No courier scans yet." : "Nothing yet."}</p> : (
        <ol className="os-timeline">
          {list.map((s, i) => (
            <li key={i}>
              <span className={`os-dot${i === 0 ? " on" : ""}`}>{list.length - i}</span>
              <div className="os-step"><b>{s.label}</b><span>{s.at}</span>{s.note && <em>{s.note}</em>}</div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
