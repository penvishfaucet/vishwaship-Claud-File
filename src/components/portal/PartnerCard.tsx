import { Mail, MessageCircle, Phone } from "lucide-react";
import { partnerFor } from "@/server/franchise/branding";

/** "Your local partner" for customers of a franchise that set up its branding. Server component. */
export async function PartnerCard({ orgId }: { orgId: string }) {
  const p = await partnerFor(orgId).catch(() => null);
  if (!p) return null;
  const wa = p.whatsapp.replace(/\D/g, "").replace(/^(?=\d{10}$)/, "91");
  return (
    <div className="card mb12" style={{ padding: 12, display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {p.logo && <img src={p.logo} alt="" width={44} height={44} style={{ objectFit: "contain", borderRadius: 8, background: "#fff" }} />}
      <div style={{ flex: "1 1 180px" }}><div className="tiny muted">Your local Vishwaship partner</div><b>{p.name}</b></div>
      <div className="row wrap" style={{ gap: 6 }}>
        {p.phone && <a className="btn btn-sm btn-outline" href={`tel:${p.phone.replace(/[\s-]/g, "")}`}><Phone size={14} aria-hidden /> Call</a>}
        {wa && <a className="btn btn-sm btn-outline" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer"><MessageCircle size={14} aria-hidden /> WhatsApp</a>}
        {p.email && <a className="btn btn-sm btn-outline" href={`mailto:${p.email}`}><Mail size={14} aria-hidden /> Email</a>}
      </div>
    </div>
  );
}
