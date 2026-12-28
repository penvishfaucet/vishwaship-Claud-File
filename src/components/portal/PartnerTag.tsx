/** Staff only (owner 2026-12-29): courier partner an order was booked through. Rendered only when the server sent it; a customer's session never gets it. */
export function PartnerTag({ p }: { p: { label: string; code: string | null } | null | undefined }) {
  if (!p) return null;
  return <span className="ov-partner" title="Courier partner this order was booked through (Admin only)">{p.label}{p.code ? <span className="ov-partner-code">{p.code}</span> : null}</span>;
}
