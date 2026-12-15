import "@/styles/recharge.css";
import Link from "next/link";
import { BookOpen, History, Wallet } from "lucide-react";
import { PlanCountdown } from "@/components/portal/PlanCountdown";
import { RechargeBack } from "@/components/portal/RechargeBack";
import { RechargeV2 } from "@/components/portal/RechargeV2";
import { formatINR } from "@/lib/money";
import { rechargeLimits } from "@/server/payments/limits";
import { getPaymentSettings, usableGateways } from "@/server/payments/settings";
import { planBook } from "@/server/plans";
import { portalContext } from "@/server/portal/context";

export const metadata = { title: "Recharge Wallet — Vishwaship" };

type SP = { amount?: string; next?: string };
/** Continue links after a recharge: only our own pages. */
const NEXT: Record<string, { href: string; label: string }> = {
  deposit: { href: "/portal/store/managed-ads/", label: "Continue to pay the security deposit" },
  plan: { href: "/portal/plan/", label: "Back to My Plan" },
};

/**
 * Recharge Wallet (owner 2026-12-15): every tap on the wallet balance or on Recharge opens this page directly,
 * not the Passbook. Older links (/portal/billing/…?recharge=1 or ?amount=) redirect here.
 */
export default async function RechargePage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
  const ctx = await portalContext();
  const pay = await getPaymentSettings();
  const [gws, lim, plans] = await Promise.all([usableGateways(), rechargeLimits(ctx.org.id, pay), planBook(ctx.org.id).catch(() => null)]);
  const m = pay.manual;
  return (
    <div className="rc-page">
      <header className="rc-top">
        <RechargeBack />
        <h1>Recharge Wallet</h1>
        <span className="rc-top-bal" aria-label={`Wallet balance ${formatINR(ctx.walletAvailable)}`}><Wallet size={20} aria-hidden /> <b>{formatINR(ctx.walletAvailable)}</b></span>
      </header>
      {ctx.walletReserved ? <p className="tiny muted rc-hold">On hold for bookings: {formatINR(ctx.walletReserved)}</p> : null}
      <RechargeV2
        balancePaise={ctx.walletAvailable}
        gateways={gws.map((g) => g.gateway)}
        demo={!gws.length && process.env.NODE_ENV !== "production"}
        online={lim.online}
        manual={m.enabled && m.upiId && m.qrKey ? { upiId: m.upiId, payeeName: m.payeeName, hasQr: true, instructions: m.instructions, discountBps: m.discountBps, minPaise: lim.manual.minPaise, maxPaise: lim.manual.maxPaise, reviewMessage: m.reviewMessage } : null}
        initialAmount={/^[1-9]\d{0,6}$/.test(sp.amount ?? "") ? String(Math.max(Number(sp.amount), Math.ceil(lim.online.minPaise / 100))) : undefined}
        note={lim.note}
        next={sp.next && Object.hasOwn(NEXT, sp.next) ? NEXT[sp.next] : undefined}
      />
      {plans?.offered && <p className="small rc-plans">Plans: <PlanCountdown book={plans} />{" · "}<Link className="link-navy" href="/portal/plan/">See plans →</Link></p>}
      <nav className="rc-links" aria-label="Wallet history">
        <Link className="btn btn-outline" href="/portal/billing/passbook/"><BookOpen size={16} aria-hidden /> Passbook</Link>
        <Link className="btn btn-outline" href="/portal/billing/recharges/"><History size={16} aria-hidden /> All Recharges</Link>
      </nav>
    </div>
  );
}
