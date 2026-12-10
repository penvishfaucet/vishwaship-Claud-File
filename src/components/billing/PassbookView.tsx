import Link from "next/link";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { formatINR } from "@/lib/money";
import type { PassbookItem } from "@/server/passbook";
import { PassbookCopy } from "./PassbookCopy";

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
const dirLabel = (i: PassbookItem) => (i.direction === "credit" ? "Credit" : i.direction === "debit" ? "Debit" : "Not credited");
/** Always two decimals, to the paisa: "-153.16" / "+28.32". */
const num = (p: number) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const amt = (i: PassbookItem) => `${i.direction === "credit" ? "+" : i.direction === "debit" ? "-" : ""}${num(i.amountPaise)}`;
export const PASSBOOK_PAGE_SIZE = 25;

/**
 * Wallet passbook (owner 2026-12-10): one table — Date · Order Details · Narration · Transaction ID · Amount · Balance —
 * and every line opens to say why the wallet moved and how the amount is made up, to the paisa. On phones each line
 * becomes a card with the same fields. `links` decide where Order / recharge links go (Customer Portal or Admin);
 * `pager` shows 25 lines a page.
 */
export function PassbookView({ items, balance, links, pager }: {
  items: PassbookItem[]; balance?: { availablePaise: number; postedPaise: number; reservedPaise: number };
  links: { order: (id: string, orderNumber: string) => string; recharge: (id: string) => string };
  pager?: { page: number; href: (page: number) => string };
}) {
  const pages = Math.max(1, Math.ceil(items.length / PASSBOOK_PAGE_SIZE));
  const page = pager ? Math.min(Math.max(1, pager.page), pages) : 1;
  const shown = pager ? items.slice((page - 1) * PASSBOOK_PAGE_SIZE, page * PASSBOOK_PAGE_SIZE) : items;
  return (
    <div className="passbook">
      {balance && (
        <div className="pb-bal" aria-label="Wallet balance">
          <span className="pb-bal-t">Current wallet balance</span>
          <b className="pb-bal-v">{formatINR(balance.availablePaise)}</b>
          <span className="pb-bal-s">Posted {formatINR(balance.postedPaise)}{balance.reservedPaise ? ` · on hold for bookings ${formatINR(balance.reservedPaise)}` : ""}</span>
        </div>
      )}
      {!items.length ? <div className="card empty"><p className="muted">No wallet transactions for these filters.</p></div> : (
        <div className="pbt" role="table" aria-label="Wallet transactions">
          <div className="pbt-head pbt-grid" role="row">
            <span role="columnheader">Date</span><span role="columnheader">Order Details</span><span role="columnheader">Narration</span>
            <span role="columnheader">Transaction ID</span><span role="columnheader" className="pbt-r">Amount (₹)</span><span role="columnheader" className="pbt-r">Balance (₹)</span><span aria-hidden />
          </div>
          {shown.map((i) => (
            <details key={i.id} className={`pbt-row ${i.direction}`}>
              <summary className="pbt-grid" title="Open to see how this amount is made up">
                <span className="pbt-c pbt-date" data-l="Date">{when(i.at)}</span>
                <span className="pbt-c pbt-order" data-l="Order Details">
                  {i.orderNumber ? <span>Order ID: {i.orderId ? <Link className="pbc-link" href={links.order(i.orderId, i.orderNumber)}>{i.orderNumber}</Link> : <b className="pbc-link">{i.orderNumber}</b>}</span> : <b>{i.title}</b>}
                  {i.awb && <span className="pbt-awb">AWB: <span className="pbc-link">{i.awb}</span> <PassbookCopy value={i.awb} label="AWB" /></span>}
                </span>
                <span className="pbt-c" data-l="Narration">{i.narration}{i.direction === "none" || /fail|pend|revers|hold/i.test(i.status) ? <span className={`chip ${i.statusChip}`} style={{ marginLeft: 8 }}>{i.status}</span> : null}</span>
                <span className="pbt-c pbt-ref" data-l="Transaction ID">{i.reference ?? "--"}</span>
                <b className={`pbt-c pbt-r pbt-amt ${i.direction}`} data-l="Amount (₹)" title={dirLabel(i)}>{amt(i)}</b>
                <span className="pbt-c pbt-r pbt-balv" data-l="Balance (₹)">{i.balanceAfterPaise != null ? num(i.balanceAfterPaise) : "--"}</span>
                <span className="pbt-chev" aria-hidden><ChevronDown size={18} /></span>
              </summary>
              <div className="pbt-exp">
                <Why i={i} />
                <dl className="pbt-facts">
                  <div><dt>Entry</dt><dd>{i.title} · {dirLabel(i)}</dd></div>
                  {i.balanceAfterPaise != null && i.direction !== "none" && <div><dt>Balance before → after</dt><dd>{formatINR(i.balanceAfterPaise + (i.direction === "credit" ? -i.amountPaise : i.amountPaise))} → {formatINR(i.balanceAfterPaise)}</dd></div>}
                  {i.description && i.description !== i.title && <div><dt>Note recorded</dt><dd>{i.description}</dd></div>}
                </dl>
                {i.rechargeId && <p className="small" style={{ margin: 0 }}><Link className="link-navy" href={links.recharge(i.rechargeId)}>View recharge</Link></p>}
              </div>
            </details>
          ))}
        </div>
      )}
      {pager && pages > 1 && (
        <nav className="pbt-pager" aria-label="Passbook pages">
          {page > 1 ? <Link href={pager.href(page - 1)} aria-label="Previous page"><ChevronLeft size={16} /></Link> : <span className="off" aria-hidden><ChevronLeft size={16} /></span>}
          {Array.from({ length: pages }, (_, k) => k + 1).filter((n) => n === 1 || n === pages || Math.abs(n - page) <= 2).map((n, k, a) => (
            <span key={n} style={{ display: "contents" }}>{k > 0 && n - a[k - 1] > 1 ? <span className="gap" aria-hidden>…</span> : null}
              {n === page ? <b aria-current="page">{n}</b> : <Link href={pager.href(n)}>{n}</Link>}</span>
          ))}
          {page < pages ? <Link href={pager.href(page + 1)} aria-label="Next page"><ChevronRight size={16} /></Link> : <span className="off" aria-hidden><ChevronRight size={16} /></span>}
          <span className="pbt-count">{(page - 1) * PASSBOOK_PAGE_SIZE + 1}–{Math.min(page * PASSBOOK_PAGE_SIZE, items.length)} of {items.length}</span>
        </nav>
      )}
    </div>
  );
}

/** Why the wallet moved and how the amount is made up — on every entry. */
function Why({ i }: { i: PassbookItem }) {
  return (
    <div className="pb-why">
      <p className="pb-reason"><b>Why: </b>{i.reason}</p>
      {i.breakdown.length > 0 && (
        <dl className="pb-bd" aria-label="How this amount is made up">
          {i.breakdown.map((l, k) => <div key={k} className={l.label === "Total" ? "pb-bd-t" : undefined}><dt>{l.label}</dt><dd>{formatINR(l.paise)}</dd></div>)}
        </dl>
      )}
      {i.pair && <p className="pb-net">Net effect of the two lines on your wallet: <b>-{num(i.pair.netPaise)}</b></p>}
    </div>
  );
}
