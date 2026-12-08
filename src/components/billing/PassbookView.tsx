import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { PassbookItem } from "@/server/passbook";
import { PassbookCopy } from "./PassbookCopy";

const when = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: true });
const dirLabel = (i: PassbookItem) => (i.direction === "credit" ? "Credit" : i.direction === "debit" ? "Debit" : "Not credited");

/** "-261.96 (₹)" / "+236 (₹)": the passbook card amount (owner 2026-12-08, same as the mobile app). */
const cardAmt = (i: PassbookItem) => `${i.direction === "credit" ? "+" : i.direction === "debit" ? "-" : ""}${(i.amountPaise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })} (₹)`;
const bal = (p: number) => `₹ ${(p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false })}`;

/**
 * Wallet passbook (owner 2026-12-08): one card per transaction, the same on desktop and phones —
 * Order ID (or the entry's name) with the signed amount, AWB with a copy button, narration, transaction ID, date and
 * the balance after it. Why the wallet moved and how the amount is made up open under "Details".
 * `links` decide where Order / recharge links go (Customer Portal or Admin).
 */
export function PassbookView({ items, balance, links }: { items: PassbookItem[]; balance?: { availablePaise: number; postedPaise: number; reservedPaise: number }; links: { order: (id: string, orderNumber: string) => string; recharge: (id: string) => string } }) {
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
        <ul className="pbc-list" aria-label="Wallet transactions">
          {items.map((i) => (
            <li key={i.id} className="pbc">
              <div className="pbc-row pbc-top">
                <span className="pbc-k">{i.orderNumber
                  ? <>Order ID: {i.orderId ? <Link className="pbc-link" href={links.order(i.orderId, i.orderNumber)}>{i.orderNumber}</Link> : <b className="pbc-link">{i.orderNumber}</b>}</>
                  : <b>{i.title}</b>}</span>
                <b className={`pbc-amt ${i.direction}`} title={dirLabel(i)}>{cardAmt(i)}</b>
              </div>
              {i.awb && (
                <div className="pbc-row pbc-awb">
                  <span className="pbc-k">AWB: <span className="pbc-link">{i.awb}</span></span>
                  <PassbookCopy value={i.awb} label="AWB" />
                </div>
              )}
              <div className="pbc-line">Narration: {i.title}{i.direction === "none" || /fail|pend|revers|hold/i.test(i.status) ? <span className={`chip ${i.statusChip}`} style={{ marginLeft: 8 }}>{i.status}</span> : null}</div>
              <div className="pbc-line">Transaction ID: <span className="pbc-ref">{i.reference ?? "--"}</span></div>
              <div className="pbc-row pbc-foot">
                <span>Date: {when(i.at)}</span>
                <span className="pbc-bal">Balance: {i.balanceAfterPaise != null ? bal(i.balanceAfterPaise) : "--"}</span>
              </div>
              <details className="pbc-more">
                <summary>Details</summary>
                <p className="pb-desc">{i.description}</p>
                <Why i={i} />
                {i.rechargeId && <p className="small" style={{ margin: "6px 0 0" }}><Link className="link-navy" href={links.recharge(i.rechargeId)}>View recharge</Link></p>}
              </details>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Why the wallet moved and how the amount is made up — shown on every entry, never hidden. */
function Why({ i }: { i: PassbookItem }) {
  return (
    <div className="pb-why">
      <p className="pb-reason"><b>Why: </b>{i.reason}</p>
      {i.breakdown.length > 0 && (
        <dl className="pb-bd" aria-label="How this amount is made up">
          {i.breakdown.map((l, k) => <div key={k} className={l.label === "Total" ? "pb-bd-t" : undefined}><dt>{l.label}</dt><dd>{formatINR(l.paise)}</dd></div>)}
        </dl>
      )}
    </div>
  );
}
