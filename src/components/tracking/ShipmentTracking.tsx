"use client";
import { useState } from "react";
import { AlertTriangle, CalendarClock, Check, ChevronDown, ChevronUp, Download, FileCheck2, KeyRound, MapPin, Pin, Route, X } from "lucide-react";
import type { EtaView } from "@/lib/eta";
import { type Milestone, type ScanLine, fmtScanStamp, fmtScanTime, latestUpdate } from "@/lib/tracking-timeline";

export type PodCardData = {
  state: "available" | "pending" | "unsupported" | "failed" | "not_delivered";
  receiverName: string | null; receiverRelation: string | null; deliveredAt: string | null;
  mime: string | null; hasSignature: boolean;
  deliveryMode: "otp" | "pod" | null;
  /** Base URL of the POD file route (customer or admin). */
  href: string;
};
export type TrackShipment = {
  id: string; awb: string | null; carrierName: string; statusLabel: string;
  milestones: Milestone[]; scans: ScanLine[]; pod?: PodCardData | null; eta?: EtaView | null;
};

const VISIBLE = 6;

/** The reason in plain words, or the courier's own words when they are already the clearest. */
const why = (x: ScanLine) => x.reason?.label ?? x.activity ?? x.text;

/** Tracking (owner 2026-12-21): current status, last scan and the reason it is stuck; the steps in a row; then one card per courier scan, newest first. */
export function ShipmentTracking({ shipments, title = "Shipment tracking" }: { shipments: TrackShipment[]; title?: string }) {
  const many = shipments.length > 1;
  return (
    <section className="card st-card" aria-label="Shipment tracking">
      <h2 className="st-h"><span className="st-ico" aria-hidden><Route size={16} /></span>{title}{many ? ` (${shipments.length} Shipments)` : ""}</h2>
      {shipments.length === 0 ? <p className="small muted st-pad">No shipment yet.</p> : shipments.map((s) => <OneShipment key={s.id} s={s} labelled={many} />)}
    </section>
  );
}

/** The estimated delivery date: the first thing a client looks for (owner 2026-12-25). */
export function EtaBox({ eta }: { eta: EtaView }) {
  return (
    <div className={`st-eta${eta.late ? " late" : ""}`}>
      <CalendarClock size={26} aria-hidden />
      <div><span>{eta.label}</span><b>{eta.date}</b><small>{eta.note}</small></div>
    </div>
  );
}

/** One shipment's stepper + scans (+ POD card). Used inside ShipmentTracking and on the public tracking pages. */
export function OneShipment({ s, labelled }: { s: TrackShipment; labelled: boolean }) {
  const [open, setOpen] = useState(false);
  const hidden = Math.max(0, s.scans.length - VISIBLE);
  const newestFirst = [...s.scans].reverse();
  const shown = open ? newestFirst : newestFirst.slice(0, VISIBLE);
  return (
    <div className="st-ship">
      {labelled && <div className="st-sub"><b>{s.carrierName}</b>{s.awb ? <span className="mono"> · {s.awb}</span> : null}<span className="st-chip">{s.statusLabel}</span></div>}
      {s.eta && <EtaBox eta={s.eta} />}
      <LatestStatus s={s} />
      <ol className="st-steps">
        {s.milestones.map((m, i) => (
          <li key={m.key + i} className={`st-step ${m.done ? "done" : ""} t-${m.tone}`}>
            <span className="st-dot" aria-hidden>{m.done ? (m.tone === "bad" ? <X size={15} strokeWidth={3} /> : <Check size={15} strokeWidth={3} />) : null}</span>
            <div className="st-lbl">{m.label}{!m.done && <span className="sr-only"> (not yet)</span>}</div>
            {m.at && <div className="st-at">{fmtScanTime(m.at)}</div>}
          </li>
        ))}
      </ol>
      {s.scans.length === 0 ? <p className="small muted st-pad">No courier scans yet. Updates appear here automatically.</p> : (
        <>
          <ul className="st-scans" aria-label="Courier scans, newest first">
            {shown.map((x, i) => (
              <li key={x.at + i} className={`${i === 0 ? "now" : ""}${x.reason ? " why" : ""}`}>
                <span className="st-row st-act"><Pin size={16} aria-hidden /><span>{x.activity ?? x.text}</span></span>
                {x.activity && x.location && <span className="st-row"><MapPin size={16} aria-hidden /><span>{x.location}</span></span>}
                <span className="st-row"><CalendarClock size={16} aria-hidden /><time dateTime={x.at}>{fmtScanStamp(x.at)}</time></span>
                {x.reason?.label && <span className="st-row st-why"><AlertTriangle size={16} aria-hidden /><span>{x.reason.label}</span></span>}
              </li>
            ))}
          </ul>
          {hidden > 0 && (
            <button type="button" className="st-more" onClick={() => setOpen(!open)} aria-expanded={open}>
              {open ? <>Show less <ChevronUp size={14} /></> : <>Show {hidden} earlier update{hidden === 1 ? "" : "s"} <ChevronDown size={14} /></>}
            </button>
          )}
        </>
      )}
      {s.pod && <PodCard pod={s.pod} awb={s.awb} />}
    </div>
  );
}

/** Top summary: current status, the last scan (what, where, when) and, as the last line, why the shipment is held or was not delivered. */
function LatestStatus({ s }: { s: TrackShipment }) {
  const u = latestUpdate(s.scans);
  if (!u) return <div className="st-latest t-info" role="status"><dl><div><dt>Current status</dt><dd><b>{s.statusLabel}</b></dd></div></dl></div>;
  const { scan, reason } = u;
  const tone = scan.status === "delivered" || scan.status === "reverse_delivered" ? "ok" : scan.status === "cancelled" || scan.status === "lost" ? "bad" : reason ? "warn" : "info";
  return (
    <div className={`st-latest t-${tone}`} role="status">
      <dl>
        <div><dt>Current status</dt><dd><b>{s.statusLabel}</b>{reason?.reason?.hold && <span className="st-tag">On hold</span>}</dd></div>
        <div><dt>Last scan</dt><dd>{scan.activity ?? scan.text}<small>{scan.location}{scan.location && <br />}<time dateTime={scan.at}>{fmtScanStamp(scan.at)}</time></small></dd></div>
        {reason && <div className="st-reason"><dt>Reason</dt><dd><b>{why(reason)}</b></dd></div>}
      </dl>
    </div>
  );
}

export function PodCard({ pod, awb }: { pod: PodCardData; awb: string | null }) {
  if (pod.state === "not_delivered") return null;
  const isPdf = pod.mime === "application/pdf";
  return (
    <div className="st-pod" aria-label="Proof of Delivery">
      <div className="st-pod-h"><FileCheck2 size={16} aria-hidden /><b>Proof of Delivery</b>
        {pod.deliveryMode === "otp" ? <span className="st-mode otp"><KeyRound size={12} aria-hidden /> OTP based delivery</span>
          : pod.deliveryMode === "pod" ? <span className="st-mode pod"><FileCheck2 size={12} aria-hidden /> POD based delivery</span> : null}
      </div>
      {pod.state === "available" ? (
        <div className="st-pod-body">
          <a className="st-pod-prev" href={pod.href} target="_blank" rel="noopener">
            {isPdf ? <span className="st-pod-pdf">PDF</span> : <img src={pod.href} alt={`Proof of delivery${awb ? ` for AWB ${awb}` : ""}`} loading="lazy" />}
          </a>
          <div className="st-pod-info">
            <dl className="kv-list" style={{ margin: 0 }}>
              {pod.receiverName && <><dt>Received by</dt><dd>{pod.receiverName}{pod.receiverRelation ? ` (${pod.receiverRelation})` : ""}</dd></>}
              {pod.deliveredAt && <><dt>Delivered</dt><dd>{fmtScanTime(pod.deliveredAt)}</dd></>}
            </dl>
            <div className="row wrap" style={{ gap: 8 }}>
              <a className="btn btn-orange btn-sm" href={`${pod.href}?download=1`}><Download size={15} /> Download POD</a>
              {pod.hasSignature && <a className="btn btn-outline btn-sm" href={`${pod.href}?part=signature`} target="_blank" rel="noopener">Signature</a>}
            </div>
          </div>
        </div>
      ) : (
        <p className="small muted" style={{ margin: 0 }}>
          {pod.deliveryMode === "otp" ? "Delivered after the receiver confirmed the OTP. Couriers usually do not upload a POD document for OTP deliveries; if they do, it will appear here."
            : pod.state === "pending" ? "Delivered — the courier usually shares the POD within a few hours. It will appear here automatically."
            : pod.state === "unsupported" ? "POD not available from this courier."
            : "The courier has not shared a POD for this shipment. Raise a ticket if you need one."}
        </p>
      )}
    </div>
  );
}
