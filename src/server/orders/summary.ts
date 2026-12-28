import "server-only";
import { and, asc, desc, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { saleTotals } from "@/lib/sale-lines";
import { statusLabel } from "@/lib/status";
import { partnerCodeFor } from "@/server/carriers/specs";

/**
 * Everything the order summary page shows (portal and Admin share one layout, modelled on the courier panels the
 * owner uses): order / shipment facts, warehouse, receiver, billing, products with totals, other details, what the
 * client was charged (incl. weight discrepancy and RTO), the activity log and the courier's tracking scans.
 * `customerSafe` leaves out courier raw scan text and anything internal.
 */
export type SummaryLine = { label: string; amount: number; note?: string; /** shown instead of the amount (e.g. "incl. in freight") */ display?: string; sub?: boolean };
export type SummaryStep = { label: string; at: Date; note?: string };
export type Addr = { name?: string; mobile?: string; /** receiver's optional second number */ altMobile?: string; email?: string; address: string };

export async function orderSummary(orderId: string, opts: { orgId?: string; customerSafe: boolean }) {
  const db = await getDb();
  const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!order || (opts.orgId && order.orgId !== opts.orgId)) return null;
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, order.orgId));
  const pkgs = await db.select().from(schema.packages).where(eq(schema.packages.orderId, orderId));
  const [latest] = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, orderId)).orderBy(desc(schema.shipments.createdAt)).limit(1);
  // a shipment cancelled while the order is open again (wallet-negative auto-cancel → on hold, to be booked again) is not the order's shipment any more
  const shipment = latest && latest.bookingStatus === "cancelled" && order.status !== "cancelled" ? undefined : latest;
  const [quote] = shipment ? await db.select().from(schema.quotes).where(eq(schema.quotes.id, shipment.quoteId)) : [];
  // courier partner code of the account it was booked through (e.g. VISW001B2C): the code customers already see on rates, never the partner's name
  const [acct] = shipment ? await db.select({ adapter: schema.providerAccounts.adapter, cfg: schema.providerAccounts.configPublic }).from(schema.providerAccounts).where(eq(schema.providerAccounts.id, shipment.providerAccountId)) : [];
  const partnerCode = acct ? partnerCodeFor(acct.adapter, acct.cfg as Record<string, unknown>) : null;
  const [warehouse] = order.warehouseId ? await db.select().from(schema.warehouses).where(eq(schema.warehouses.id, order.warehouseId)) : [];
  const events = shipment ? await db.select().from(schema.shipmentEvents).where(eq(schema.shipmentEvents.shipmentId, shipment.id)).orderBy(desc(schema.shipmentEvents.occurredAt)) : [];
  const disputes = shipment ? await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, shipment.id)).orderBy(asc(schema.weightDisputes.createdAt)) : [];
  const [rto] = shipment ? await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.shipmentId, shipment.id)) : [];

  const meta = (order.meta ?? {}) as { referenceId?: string; orderDate?: string; billing?: { name?: string; mobile?: string; email?: string; line1?: string; line2?: string; city?: string; state?: string; pincode?: string }; billingSame?: boolean;
    shippingChargesPaise?: number; packageType?: string; rovType?: string; productsTotalPaise?: number; grandTotalPaise?: number };
  const c = order.consignee as { name?: string; mobile?: string; email?: string; line1?: string; line2?: string; city?: string; state?: string; pincode?: string };
  const addr = (a: { line1?: string | null; line2?: string | null; city?: string | null; state?: string | null; pincode?: string | null }) => [a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).join(", ");
  const pickup = (order.pickupSnapshot as { label?: string; line1?: string; line2?: string; city?: string; state?: string; pincode?: string } | null) ?? warehouse ?? null;

  // weights (packages are per box)
  const boxes = pkgs.reduce((t, p) => t + p.count, 0);
  const entered = pkgs.reduce((t, p) => t + p.count * p.actualWeightGrams, 0);
  const volumetric = pkgs.reduce((t, p) => t + p.count * Math.ceil((p.lengthMm * p.breadthMm * p.heightMm) / 5000), 0);
  const dims = pkgs.map((p) => `${p.count > 1 ? `${p.count}× ` : ""}${p.lengthMm / 10} × ${p.breadthMm / 10} × ${p.heightMm / 10}`).join(", ");

  // products and invoice totals
  type P = { name: string; sku?: string; hsn?: string; qty: number; unitPrice: number; discount?: number; taxBps?: number; lineTotal?: number };
  const products = ((order.products ?? []) as P[]).map((p) => ({ ...p, lineTotal: p.lineTotal ?? p.qty * p.unitPrice - (p.discount ?? 0) }));
  const bill = saleTotals(products);
  const subTotal = meta.productsTotalPaise ?? products.reduce((t, p) => t + p.lineTotal, 0);
  const shippingCharges = meta.shippingChargesPaise ?? 0;
  const grandTotal = meta.grandTotalPaise ?? subTotal + shippingCharges;

  // what the client was charged: booking lines (pre-GST) + GST, then weight discrepancy and RTO (incl. GST)
  // Owner 2026-12-02: every summary shows the breakup — base freight, COD charge, GST (FOD charge on its own line).
  const priced = quote?.priced as { lines?: Array<{ code?: string; label: string; sellPreTax: number }>; gst?: number; total?: number } | undefined;
  const lines: SummaryLine[] = [];
  // FoD: the receiver pays the freight to the courier at delivery. shipment.receiverFreightPaise is kept equal to the
  // courier's actual figure (weight/service.ts), so the difference from the booking amount is shown as its own line and
  // the total always equals what the courier collects + what the wallet paid (owner 2026-12-09).
  const fodShip = shipment?.freightPayer === "receiver";
  const fodCalc = disputes.map((d) => d.calc as { fod?: boolean; receiverBeforePaise?: number } | null).find((c) => c?.fod && c.receiverBeforePaise != null);
  const bookedReceiver = (quote?.priced as { payer?: { receiver?: number } } | undefined)?.payer?.receiver ?? fodCalc?.receiverBeforePaise ?? shipment?.receiverFreightPaise ?? 0;
  if (shipment) {
    const pl = (priced?.lines ?? []).filter((l) => l.sellPreTax);
    const isCod = (l: { code?: string }) => l.code === "cod_fee";
    const isFod = (l: { code?: string; label: string }) => !isCod(l) && /fod/i.test(l.label);
    const base = pl.filter((l) => !isCod(l) && !isFod(l));
    const codOrder = order.paymentType === "cod" || order.codAmountPaise > 0;
    if (pl.length) {
      lines.push({ label: "Base freight", amount: base.reduce((t, l) => t + l.sellPreTax, 0), note: base.length > 1 ? base.map((l) => `${l.label} ${(l.sellPreTax / 100).toFixed(2)}`).join(" · ") : undefined });
      const cod = pl.filter(isCod).reduce((t, l) => t + l.sellPreTax, 0);
      if (cod) lines.push({ label: "COD charge", amount: cod });
      else if (codOrder) lines.push({ label: "COD charge", amount: 0, display: "incl. in freight", note: "COD is included in the base freight on this order" });
      for (const l of pl.filter(isFod)) lines.push({ label: l.label, amount: l.sellPreTax });
      if (priced?.gst) lines.push({ label: "GST (18%)", amount: priced.gst });
    } else lines.push({ label: "Shipping charges (incl. GST)", amount: shipment.sellPaise + (fodShip ? bookedReceiver : 0) });
  }
  const kg = (g: number) => `${(g / 1000).toFixed(2)} kg`;
  for (const d of disputes) {
    if (d.status === "waived") continue;
    if (d.chargedAt) lines.push({ label: "Weight discrepancy (incl. GST)", amount: d.chargePaise, note: `booked ${kg(d.declaredGrams)} → courier ${kg(d.carrierGrams)}` });
  }
  if (shipment && fodShip) {
    const wd = disputes.filter((d) => d.status !== "waived" && !d.chargedAt && (d.calc as { fod?: boolean } | null)?.fod).at(-1);
    const diff = shipment.receiverFreightPaise - bookedReceiver;
    if (wd) lines.push({ label: "Weight discrepancy — FoD, receiver pays (incl. GST)", amount: diff, note: `booked ${kg(wd.declaredGrams)} → courier ${kg(wd.carrierGrams)} · not debited from your wallet` });
    else if (diff) lines.push({ label: "Courier freight revised — FoD, receiver pays (incl. GST)", amount: diff, note: "not debited from your wallet" });
  }
  if (rto && rto.chargedPaise > 0) lines.push({ label: "RTO charges (incl. GST)", amount: rto.chargedPaise });
  const extras = shipment ? await db.select().from(schema.courierExtraCharges).where(and(eq(schema.courierExtraCharges.shipmentId, shipment.id), eq(schema.courierExtraCharges.state, "charged"))) : [];
  if (extras.length) lines.push({ label: "Additional courier charges (incl. GST)", amount: extras.reduce((t, x) => t + x.chargePaise, 0) });
  const charged = lines.reduce((t, l) => t + l.amount, 0);
  // who pays the total (FoD only): the receiver at delivery, the rest from the client's wallet
  const split: SummaryLine[] = shipment && fodShip ? [
    { label: "Receiver pays the courier at delivery", amount: shipment.receiverFreightPaise, note: `FoD freight incl. GST${order.codAmountPaise > 0 ? " · the COD amount is collected in addition" : ""}` },
    { label: "Paid from your wallet", amount: charged - shipment.receiverFreightPaise },
  ] : [];

  // activity log (Vishwaship side) and tracking (courier scans)
  const activity: SummaryStep[] = [{ label: "Order created", at: order.createdAt }];
  if (shipment) {
    activity.push({ label: `Booked with ${shipment.carrierName}`, at: shipment.createdAt, note: shipment.awb ? `AWB ${shipment.awb}` : undefined });
    if (shipment.pickupDate && shipment.pickupStatus !== "not_scheduled") activity.push({ label: "Pickup scheduled", at: shipment.pickupDate, note: shipment.pickupRef ? `ref ${shipment.pickupRef}` : undefined });
    for (const d of disputes) {
      activity.push({ label: "Weight discrepancy raised", at: d.createdAt, note: `${kg(d.declaredGrams)} → ${kg(d.carrierGrams)}` });
      if (d.chargedAt) activity.push({ label: "Weight discrepancy debited from wallet", at: d.chargedAt });
    }
    for (const h of (rto?.history as Array<{ at: string; walletDeltaPaise: number }> | undefined) ?? []) if (h.walletDeltaPaise)
      activity.push({ label: h.walletDeltaPaise > 0 ? "RTO charge debited from wallet" : "RTO charge returned to wallet", at: new Date(h.at), note: `₹${(Math.abs(h.walletDeltaPaise) / 100).toFixed(2)} incl. GST` });
    if (shipment.deliveredAt) activity.push({ label: "Delivered", at: shipment.deliveredAt });
  }
  if (order.status === "cancelled") activity.push({ label: "Cancelled", at: shipment?.lastEventAt ?? order.createdAt });
  activity.sort((a, b) => b.at.getTime() - a.at.getTime());
  const tracking: SummaryStep[] = events.map((e) => ({ label: statusLabel(e.status), at: e.occurredAt, note: [e.location, opts.customerSafe ? null : e.rawStatus].filter(Boolean).join(" · ") || undefined }));

  return {
    order, shipment: shipment ?? null, org: org ?? null,
    header: { orderNumber: order.orderNumber, status: shipment?.status ?? order.status, isShipment: !!shipment },
    details: {
      orderDate: meta.orderDate ? new Date(meta.orderDate) : order.createdAt, channel: order.source,
      dims: dims || "—", boxes, enteredGrams: entered, volumetricGrams: volumetric, chargeableGrams: shipment?.chargeableWeightGrams ?? null, courierGrams: shipment?.carrierWeightGrams ?? null,
      courier: shipment ? { name: shipment.carrierName, service: shipment.serviceName, awb: shipment.awb, lr: shipment.lrNumber, status: shipment.status } : null,
      orderValue: order.declaredValuePaise, paymentType: order.paymentType, codAmount: order.codAmountPaise, mode: order.mode,
      packageType: meta.packageType ?? (order.mode === "B2B" ? "B2B (multi-box)" : boxes > 1 ? "Multi-box" : "Single box"),
      docs: {
        eway: (order.meta as { docs?: { eway?: { name: string } } } | null)?.docs?.eway ? `/api/portal/orders/${order.id}/documents/?kind=eway` : null,
        invoice: (order.meta as { docs?: { invoice?: { name: string } } } | null)?.docs?.invoice ? `/api/portal/orders/${order.id}/documents/?kind=invoice` : null,
      },
      ewayBill: order.ewayBill, invoiceNumber: order.invoiceNumber, referenceId: meta.referenceId ?? order.externalOrderId ?? null,
    },
    warehouse: pickup ? { label: pickup.label ?? "Pickup", address: addr(pickup) } : null,
    direction: order.direction,
    receiver: { name: c.name, mobile: c.mobile, altMobile: (c as { altMobile?: string }).altMobile, email: c.email, address: addr(c) } satisfies Addr,
    billing: meta.billing && !meta.billingSame ? ({ name: meta.billing.name, mobile: meta.billing.mobile, email: meta.billing.email, address: addr(meta.billing) } satisfies Addr) : null,
    products, bill: bill.discount || bill.tax ? { gross: bill.gross, discount: bill.discount, taxable: bill.taxable, tax: bill.tax } : null, subTotal, shippingCharges, grandTotal,
    other: { createdAt: order.createdAt, rovType: meta.rovType ?? null, reseller: org?.businessName ?? null, gstin: order.buyerGstin ?? org?.gstin ?? null, freightPayer: shipment?.freightPayer ?? null, receiverFreight: shipment?.receiverFreightPaise ?? 0 },
    transactions: { lines, total: charged, split, partnerCode },
    activity, tracking,
  };
}
export type OrderSummaryData = NonNullable<Awaited<ReturnType<typeof orderSummary>>>;
