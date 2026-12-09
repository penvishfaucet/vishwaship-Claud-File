"use client";
import { useState } from "react";
import { AlertTriangle, ChevronDown, ChevronUp, Clock, Download, FileCheck2, KeyRound, MapPin, Route } from "lucide-react";
import { type Milestone, type ReasonBy, type ScanLine, fmtScanTime, latestUpdate } from "@/lib/tracking-timeline";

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
  milestones: Milestone[]; scans: ScanLine[]; pod?: PodCardData | null;
};

const VISIBLE = 6;

const REASON_BY: Record<ReasonBy, string> = { seller: "Seller / client side", buyer: "Receiver side", courier: "Courier side" };

/** Tracking: the latest status with its reason on top, the milestone stepper, then every courier scan — newest first, booking at the bottom. */
export function ShipmentTracking({ shipments, title = "Shipment tracking" }: { shipments: TrackShipment[]; title?: string }) {
  const many = shipments.length > 1;
  return (
    <section className="card st-card" aria-label="Shipment tracking">
      <h2 className="st-h"><span className="st-ico" aria-hidden><Route size={16} /></span>{title}{many ? ` (${shipments.length} Shipments)` : ""}</h2>
      {shipments.length === 0 ? <p className="small muted st-pad">No shipment yet.</p> : shipments.map((s) => <OneShipment key={s.id} s={s} labelled={many} />)}
    </section>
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
      <LatestStatus s={s} />
      <ol className="st-steps">
        {s.milestones.map((m, i) => (
          <li key={m.key + i} className={`st-step ${m.done ? "done" : ""} t-${m.tone}`}>
            <span className="st-dot" aria-hidden />
            <div><div className="st-lbl">{m.label}</div>{m.at && <div className="st-at">{fmtScanTime(m.at)}</div>}</div>
          </li>
        ))}
      </ol>
      {s.scans.length === 0 ? <p className="small muted st-pad">No courier scans yet. Updates appear here automatically.</p> : (
        <>
          <h3 className="st-hist">Scan history <span>newest first{hidden > 0 && !open ? ` · latest ${VISIBLE} of ${s.scans.length}` : ` · ${s.scans.length} update${s.scans.length === 1 ? "" : "s"}`}</span></h3>
          <ul className="st-scans">
            {shown.map((x, i) => (
              <li key={x.at + i} className={`${i === 0 ? "now" : ""}${x.reason ? " why" : ""}`}>
                <time dateTime={x.at}>{x.when}</time>
                <div className="st-scan">
                  <span className="st-act">{x.activity ?? x.text}{i === 0 && <em className="st-now">Latest</em>}</span>
                  {x.activity && x.location && <span className="st-loc"><MapPin size={12} aria-hidden /> {x.location}</span>}
                </div>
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

/** Top summary: current status, the last scan (what, where, when) and — when the shipment is held or was not delivered — the courier's reason. */
function LatestStatus({ s }: { s: TrackShipment }) {
  const u = latestUpdate(s.scans);
  if (!u) return null;
  const { scan, reason } = u;
  const tone = scan.status === "delivered" || scan.status === "reverse_delivered" ? "ok" : scan.status === "cancelled" || scan.status === "lost" ? "bad" : reason ? "warn" : "info";
  const same = reason === scan;
  return (
    <div className={`st-latest t-${tone}`} role="status">
      <div className="st-latest-top">
        <span className="st-latest-k">Latest status</span>
        <b>{s.statusLabel}</b>
        {reason?.reason?.hold && <span className="st-tag hold">On hold</span>}
      </div>
      {!same && <div className="st-latest-txt">{scan.activity ?? scan.text}</div>}
      {reason && (
        <div className="st-reason">
          <AlertTriangle size={15} aria-hidden />
          <div>
            <span className="st-reason-k">Reason</span> <b>{reason.activity ?? reason.text}</b>
            {reason.reason && <span className={`st-tag by-${reason.reason.by}`}>{REASON_BY[reason.reason.by]}</span>}
            {!same && <div className="st-reason-at">Reported {reason.when}{reason.location ? ` · ${reason.location}` : ""}</div>}
          </div>
        </div>
      )}
      <div className="st-latest-meta">
        <span><MapPin size={13} aria-hidden /> {scan.location ?? "Location not shared by the courier"}</span>
        <span><Clock size={13} aria-hidden /> <time dateTime={scan.at}>{scan.when}</time></span>
      </div>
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
