"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Reminder on every portal page until the customer signs the Client Services Agreement (not on the signing page itself). */
export function AgreementBanner({ must, updated }: { must: boolean; updated: boolean }) {
  if (usePathname()?.startsWith("/portal/agreement")) return null;
  return (
    <div className="card mb12 row wrap between" role="status" style={{ padding: "12px 16px", gap: 10 }}>
      <span><b>{updated ? "Your Vishwaship agreement has been updated." : "Please sign your agreement with Vishwaship."}</b> <span className="small">{must ? "You can book shipments after you sign it." : "It takes a few minutes, and you get a PDF copy."}</span></span>
      <Link className="btn btn-orange btn-sm" href="/portal/agreement/">Read &amp; Sign</Link>
    </div>
  );
}
