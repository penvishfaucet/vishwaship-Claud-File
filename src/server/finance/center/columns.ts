import { chargedIncl, costIncl, incl, result, type Line } from "./engine";
import { marginPct } from "@/lib/finance-center";

/** The shipment table, A to AY: the same columns on the screen, in Excel and in the CSV. Money in paise. f = Excel formula ({r} = row). */
export type Col = { head: string; kind: "text" | "date" | "int" | "kg" | "money" | "pct"; get: (l: Line) => string | number | Date | null; f?: string; group?: string };
const pre = (m: { pre: number }) => m.pre, T = "text" as const, R = "money" as const;
export const COLS: Col[] = [
  { head: "AWB Number", kind: T, get: (l) => l.awb ?? "Not given yet" }, { head: "Customer / Merchant Name", kind: T, get: (l) => l.customer }, { head: "Customer ID", kind: T, get: (l) => l.merchantId }, { head: "Consignee Name", kind: T, get: (l) => l.consignee }, { head: "Order ID", kind: T, get: (l) => l.orderNumber },
  { head: "Booking Date", kind: "date", get: (l) => l.bookedAt }, { head: "Delivery Date", kind: "date", get: (l) => l.deliveredAt }, { head: "Courier Partner", kind: T, get: (l) => l.courier }, { head: "Service Type", kind: T, get: (l) => l.mode }, { head: "Payment Mode", kind: T, get: (l) => l.payMode }, { head: "Shipment Status", kind: T, get: (l) => l.statusText },
  { head: "Boxes", kind: "int", get: (l) => l.boxes }, { head: "Actual Weight (kg)", kind: "kg", get: (l) => l.actualGrams }, { head: "Chargeable Weight (kg)", kind: "kg", get: (l) => l.chargeGrams },
  { head: "Forward Courier Cost excl. GST", kind: R, get: (l) => pre(l.coFwd) }, { head: "Courier GST (forward)", kind: R, get: (l) => l.coFwd.gst }, { head: "Forward Courier Cost incl. GST", kind: R, get: (l) => incl(l.coFwd), f: "O{r}+P{r}" },
  { head: "Customer Forward Charges excl. GST", kind: R, get: (l) => pre(l.chFwd) }, { head: "Customer GST (forward)", kind: R, get: (l) => l.chFwd.gst }, { head: "Customer Forward Charges incl. GST", kind: R, get: (l) => incl(l.chFwd), f: "R{r}+S{r}" },
  { head: "Courier RTO Charges excl. GST", kind: R, get: (l) => pre(l.coRto) }, { head: "Courier RTO GST", kind: R, get: (l) => l.coRto.gst }, { head: "Courier RTO Charges incl. GST", kind: R, get: (l) => incl(l.coRto), f: "U{r}+V{r}" },
  { head: "Customer RTO Charges excl. GST", kind: R, get: (l) => pre(l.chRto) }, { head: "Customer RTO GST", kind: R, get: (l) => l.chRto.gst }, { head: "Customer RTO Charges incl. GST", kind: R, get: (l) => incl(l.chRto), f: "X{r}+Y{r}" },
  { head: "Courier Weight Adjustment excl. GST", kind: R, get: (l) => pre(l.coWeight) }, { head: "Customer Weight Adjustment excl. GST", kind: R, get: (l) => pre(l.chWeight) }, { head: "Courier COD Charges excl. GST", kind: R, get: (l) => pre(l.coCod) }, { head: "Customer COD Charges excl. GST", kind: R, get: (l) => pre(l.chCod) },
  { head: "Other Courier Charges excl. GST", kind: R, get: (l) => pre(l.coOther) - l.coMsg - l.coAi }, { head: "Other Customer Charges excl. GST", kind: R, get: (l) => pre(l.chOther) },
  { head: "Total Courier GST", kind: R, get: (l) => l.coFwd.gst + l.coRto.gst + l.coWeight.gst + l.coCod.gst + l.coOther.gst }, { head: "Total Customer GST", kind: R, get: (l) => l.gstOut },
  { head: "Total Courier Cost incl. GST", kind: R, get: costIncl, f: "O{r}+U{r}+AA{r}+AC{r}+AE{r}+AT{r}+AG{r}" }, { head: "Total Customer Charges incl. GST", kind: R, get: chargedIncl, f: "R{r}+X{r}+AB{r}+AD{r}+AF{r}+AH{r}" },
  { head: "Customer Wallet Debit", kind: R, get: (l) => l.walletDebit }, { head: "Customer Refund / Wallet Credit", kind: R, get: (l) => l.walletCredit }, { head: "Net Deducted from Customer", kind: R, get: (l) => l.walletDebit - l.walletCredit, f: "AK{r}-AL{r}" },
  { head: "Refund Received from Courier (already taken out of cost)", kind: R, get: (l) => l.courierRefund }, { head: "Net Courier Cost incl. GST", kind: R, get: costIncl, f: "AI{r}" }, { head: "COD Collection Amount (customer's money)", kind: R, get: (l) => l.codPaise },
  { head: "Eligible Input GST (CA to confirm)", kind: R, get: (l) => l.gstIn }, { head: "Output GST", kind: R, get: (l) => l.gstOut, f: "AH{r}" }, { head: "Net GST Impact", kind: R, get: (l) => l.gstOut - l.gstIn, f: "AR{r}-AQ{r}" },
  { head: "Other Direct Shipment Expenses", kind: R, get: (l) => l.coMsg + l.coAi }, { head: "Gross Profit / Loss", kind: R, get: (l) => l.profit, f: "(R{r}+X{r}+AB{r}+AD{r}+AF{r})-(O{r}+U{r}+AA{r}+AC{r}+AE{r})-AT{r}+(AQ{r}-AG{r})" },
  { head: "Gross Profit Margin", kind: "pct", get: (l) => marginPct(l.profit, l.revenue), f: 'IF(R{r}+X{r}+AB{r}+AD{r}+AF{r}>0,AU{r}/(R{r}+X{r}+AB{r}+AD{r}+AF{r}),"")' },
  { head: "Reconciliation Status", kind: T, get: (l) => l.recon }, { head: "Finalization Status", kind: T, get: (l) => (l.final ? "Final" : "Provisional") },
  { head: "Remarks", kind: T, get: (l) => [result(l), l.basis, ...l.remarks.filter((r) => r !== "Loss")].filter(Boolean).join("; ") },
];
/** 0 → A, 26 → AA */
export const letter = (i: number): string => (i < 26 ? "" : letter(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));
