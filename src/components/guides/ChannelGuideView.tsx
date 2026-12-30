"use client";
import { useState } from "react";
import type { ChannelGuide } from "@/lib/channel-guides";
import { GuideVideo } from "./GuideVideo";

/** Method tabs + video walkthrough + written numbered steps for one channel. */
export function ChannelGuideView({ guide, compact = false }: { guide: ChannelGuide; compact?: boolean }) {
  const [m, setM] = useState(0);
  const method = guide.methods[m];
  return (
    <div>
      {!compact && <p style={{ margin: "0 0 10px", lineHeight: 1.55 }}>{guide.intro}</p>}
      <p className="small" style={{ margin: "0 0 10px" }}><b>Time:</b> {guide.time} · <b>You need:</b> {guide.needs.join(" · ")}</p>
      {guide.methods.length > 1 && (
        <div role="tablist" aria-label={`${guide.name} ways to connect`} style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 10 }}>
          {guide.methods.map((x, n) => (
            <button key={x.name} type="button" role="tab" aria-selected={m === n} onClick={() => setM(n)}
              style={{ border: `1px solid ${m === n ? "#0B6E99" : "#cfd8e6"}`, background: m === n ? "#0B6E99" : "#fff", color: m === n ? "#fff" : "#102a5c", borderRadius: 999, padding: "6px 12px", fontWeight: 600, fontSize: "var(--t-s,12px)", cursor: "pointer" }}>
              {x.name}
            </button>
          ))}
        </div>
      )}
      {method.note && <p className="small" style={{ margin: "0 0 10px", background: "#FFF4C7", color: "#5c4700", borderRadius: 8, padding: "8px 10px" }}>{method.note}</p>}
      <div style={{ display: "grid", gridTemplateColumns: compact ? "1fr" : "minmax(0,1.15fr) minmax(0,1fr)", gap: 18, alignItems: "start" }} className="cg-grid">
        <GuideVideo guide={guide} method={m} />
        <ol style={{ margin: 0, paddingLeft: 0, listStyle: "none", display: "grid", gap: 8 }}>
          {method.steps.map((s, n) => (
            <li key={n} style={{ display: "grid", gridTemplateColumns: "26px 1fr", gap: 10, alignItems: "start" }}>
              <span aria-hidden style={{ width: 26, height: 26, borderRadius: "50%", background: s.app === "Vishwaship" ? "#F0712C" : "#0B6E99", color: "#fff", fontWeight: 700, fontSize: "var(--t-s,12px)", display: "flex", alignItems: "center", justifyContent: "center" }}>{n + 1}</span>
              <div style={{ fontSize: "var(--t-s,13px)", lineHeight: 1.45 }}>
                <span className="tiny muted" style={{ display: "block" }}>{s.app}{s.path?.length ? ` › ${s.path.join(" › ")}` : ""}</span>
                <b>{s.title}</b>{s.click ? <> — click <span style={{ background: "var(--m-fef1e8,#FEF1E8)", color: "var(--m-b24a0f,#B24A0F)", borderRadius: 4, padding: "0 5px", fontWeight: 600 }}>{s.click}</span></> : null}
                {s.detail && <span style={{ display: "block", color: "var(--m-4a5470,#4a5470)" }}>{s.detail}</span>}
                {s.fields?.length ? <span style={{ display: "block", fontFamily: "ui-monospace,Consolas,monospace", fontSize: "var(--t-s,11.5px)", color: "var(--m-4a5470,#4a5470)" }}>{s.fields.join(" · ")}</span> : null}
                <span style={{ display: "block", color: "var(--m-6b7183,#6b7183)", fontSize: "var(--t-s,12px)" }}>{s.hi}</span>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <style>{`@media (max-width: 820px){ .cg-grid{ grid-template-columns: 1fr !important; } }`}</style>
    </div>
  );
}
