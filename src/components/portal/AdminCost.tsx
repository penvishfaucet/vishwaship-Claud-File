import { formatINR } from "@/lib/money";
import type { OrderCost } from "@/server/finance/admin-view-costs";

/**
 * Admin view only (owner 2026-12-12): courier cost and profit on one order, incl. GST, as in Admin → Profit & Loss.
 * Rendered only when the server sent costs (staff "Login as customer"); a customer's session never gets them.
 */
export function AdminCost({ c, compact }: { c: OrderCost | undefined | null; compact?: boolean }) {
  if (!c) return null;
  const loss = c.profit < 0;
  const pct = c.charged > 0 ? Math.round((c.profit / c.charged) * 1000) / 10 : null;
  return (
    <div className={`adm-cost${compact ? " compact" : ""}${loss ? " loss" : ""}`} title={`Admin view only · charged ${formatINR(c.charged)} incl. GST · courier cost ${formatINR(c.cost)} incl. GST${c.billed ? " (courier bill)" : " (quoted / confirmed; courier bill not in yet)"} · GST payable ${formatINR(c.gstNet)}`}>
      {!compact && <span className="adm-tag">Admin view</span>}
      <span>Cost <b>{formatINR(c.cost)}</b></span>
      <span className="adm-p">{loss ? "Loss" : "Profit"} <b>{formatINR(Math.abs(c.profit))}</b>{pct != null && !compact ? ` (${pct}%)` : ""}</span>
    </div>
  );
}
