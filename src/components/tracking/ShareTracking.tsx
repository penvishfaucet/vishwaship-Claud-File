"use client";
import { useCallback, useEffect, useState } from "react";
import { Check, Copy, ExternalLink, Mail, MessageSquare, Share2 } from "lucide-react";
import { Dialog } from "@/components/portal/orders/ui";

type Link = { url: string; awb: string | null; orderNumber: string; carrier: string; buyerName: string | null; buyerMobile: string | null; message: string };

const WA = "#25D366";
function WaIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden fill="currentColor">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.3-.4.8-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z" />
    </svg>
  );
}

const tile: React.CSSProperties = { display: "flex", alignItems: "center", gap: 10, padding: "11px 14px", borderRadius: 12, border: "1px solid #d5dae5", background: "#fff", color: "#051C46", fontWeight: 600, fontSize: 14, textDecoration: "none", cursor: "pointer", width: "100%", textAlign: "left" };
const dot = (bg: string): React.CSSProperties => ({ display: "inline-grid", placeItems: "center", width: 32, height: 32, borderRadius: 999, background: bg, color: "#fff", flex: "0 0 auto" });

/**
 * "Share tracking" button: opens a popup with the buyer's public tracking link and one-tap WhatsApp / SMS / email /
 * phone share. Works in the customer portal and the admin console (picks the API from the page path).
 */
export function ShareTrackingBtn({ shipmentId, label, className }: { shipmentId: string; label?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button type="button" className={className ?? "ov-copy"} title="Share tracking link" aria-label="Share tracking link" onClick={(e) => { e.stopPropagation(); setOpen(true); }}>
        <Share2 size={15} aria-hidden />{label && <span>{label}</span>}
      </button>
      {open && <ShareTrackingDialog shipmentId={shipmentId} onClose={close} />}
    </>
  );
}

export function ShareTrackingDialog({ shipmentId, onClose }: { shipmentId: string; onClose: () => void }) {
  const [d, setD] = useState<Link | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState("");
  const [copied, setCopied] = useState<"link" | "msg" | null>(null);
  useEffect(() => {
    const api = window.location.pathname.startsWith("/admin") ? "/api/admin" : "/api/portal";
    void fetch(`${api}/shipments/${shipmentId}/share`, { cache: "no-store" }).then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (r.ok) { setD(j); setMsg(j.message); } else setErr(j.error?.message ?? "Could not create the tracking link");
    }).catch(() => setErr("Could not create the tracking link"));
  }, [shipmentId]);
  const copy = (what: "link" | "msg", text: string) => navigator.clipboard?.writeText(text).then(() => { setCopied(what); setTimeout(() => setCopied(null), 1600); }).catch(() => undefined);
  const enc = encodeURIComponent(msg);
  const [canNative, setCanNative] = useState(false);
  useEffect(() => setCanNative(typeof navigator.share === "function"), []);
  return (
    <Dialog title="Share tracking link" sub={d ? `Order ${d.orderNumber}${d.awb ? ` · AWB ${d.awb}` : ""}${d.carrier ? ` · ${d.carrier}` : ""}` : undefined} onClose={onClose}>
      {err && <p className="t-bad small" role="alert">{err}</p>}
      {!d && !err && <p className="small muted" role="status">Creating the link…</p>}
      {d && (
        <div style={{ display: "grid", gap: 14 }}>
          <div>
            <span className="tiny muted">Live tracking link (anyone with it can see this shipment&apos;s status)</span>
            <div style={{ display: "flex", gap: 8, marginTop: 6, alignItems: "stretch" }}>
              <input readOnly value={d.url} aria-label="Tracking link" className="input mono" style={{ flex: 1, minWidth: 0, fontSize: 13 }} onFocus={(e) => e.currentTarget.select()} />
              <button type="button" className="ov-btn navy" onClick={() => copy("link", d.url)}>{copied === "link" ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}{copied === "link" ? "Copied" : "Copy link"}</button>
            </div>
          </div>
          <div>
            <label htmlFor="share-msg" className="tiny muted">Message (you can edit it)</label>
            <textarea id="share-msg" className="input" rows={3} value={msg} onChange={(e) => setMsg(e.target.value)} style={{ width: "100%", marginTop: 6, fontSize: 13, resize: "vertical" }} />
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))", gap: 8 }}>
            {d.buyerMobile && (
              <a style={{ ...tile, borderColor: WA }} href={`https://wa.me/${d.buyerMobile}?text=${enc}`} target="_blank" rel="noopener noreferrer">
                <span style={dot(WA)}><WaIcon /></span><span>WhatsApp to buyer<div className="tiny muted" style={{ fontWeight: 400 }}>{d.buyerName ?? "Buyer"} · +{d.buyerMobile.slice(0, 2)} {d.buyerMobile.slice(2)}</div></span>
              </a>
            )}
            <a style={tile} href={`https://wa.me/?text=${enc}`} target="_blank" rel="noopener noreferrer">
              <span style={dot(WA)}><WaIcon /></span><span>WhatsApp<div className="tiny muted" style={{ fontWeight: 400 }}>Choose any chat or group</div></span>
            </a>
            <a style={tile} href={`sms:${d.buyerMobile ? `+${d.buyerMobile}` : ""}?&body=${enc}`}>
              <span style={dot("#0057B8")}><MessageSquare size={16} aria-hidden /></span><span>SMS{d.buyerMobile ? " to buyer" : ""}</span>
            </a>
            <a style={tile} href={`mailto:?subject=${encodeURIComponent(`Tracking for order ${d.orderNumber}`)}&body=${enc}`}>
              <span style={dot("#C2410C")}><Mail size={16} aria-hidden /></span><span>Email</span>
            </a>
            <button type="button" style={tile} onClick={() => copy("msg", msg)}>
              <span style={dot("#051C46")}>{copied === "msg" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}</span><span>{copied === "msg" ? "Message copied" : "Copy message"}</span>
            </button>
            {canNative && (
              <button type="button" style={tile} onClick={() => { void navigator.share({ title: `Order ${d.orderNumber}`, text: msg }).catch(() => undefined); }}>
                <span style={dot("#4f5d78")}><Share2 size={16} aria-hidden /></span><span>More apps…</span>
              </button>
            )}
            <a style={tile} href={d.url} target="_blank" rel="noopener noreferrer">
              <span style={dot("#4f5d78")}><ExternalLink size={16} aria-hidden /></span><span>Open tracking page</span>
            </a>
          </div>
        </div>
      )}
    </Dialog>
  );
}
