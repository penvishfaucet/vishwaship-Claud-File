"use client";
import { AwbWaiter } from "@/components/portal/AwbWaiter";
import { ShipmentDocs } from "@/components/portal/ManifestActions";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, CheckCircle2, ChevronDown, FileText, MapPin, Minus, Package, Plus, RefreshCw, Shuffle, Trash2, Upload, X } from "lucide-react";
import { AddressForm, type SavedWarehouse } from "@/components/portal/AddressForm";
import { InvoiceAutofill } from "@/components/portal/InvoiceAutofill";
import type { ScanResult } from "@/lib/invoice-scan";
import { stateCodeOf } from "@/lib/gst";
import { bookingFetch } from "@/lib/booking-fetch";
import { formatINR } from "@/lib/money";
import { ParcelPicture, ParcelWeights, useDimFocus } from "@/components/ParcelSize";
import { DIM_UNITS, convertDim, toCm, type DimUnit } from "@/lib/dims";
import { guessPincode } from "@/lib/pincodes";
import { FOD_RULE_TEXT, fodAllowed, paymentTypeOf } from "@/lib/payment";
import { carrierLogo } from "@/lib/site";
import type { OfferView } from "@/components/public/RateCalculator";
import { PlanPriceChart, planCondition } from "@/components/public/PlanPriceChart";
import { PLAN_LABEL, type PlanInfoView, type PlanKey } from "@/lib/plans";
import { bestCarrierOf, BuyerInsight, CarrierInsight, statFor, useInsights } from "@/components/portal/DeliveryInsights";
import { carrierKey } from "@/lib/carrier-key";
import { ewayRequired, toPaise, validEway } from "@/lib/order-form";
import { SALE_TAX_RATES, discountPaise, saleTotals } from "@/lib/sale-lines";
import { OWNER_LABEL, SECURE_LABEL, SECURE_TERMS_DOC, SECURE_TERMS_VERSION, secureAllowed, secureFeeText } from "@/lib/secure";
import { orderText, sortForDisplay, pushLabel, pushedOffer } from "@/lib/push-courier";
import { PushBadge } from "@/components/PushBadge";
import { LiteBreakup, useLite } from "@/components/portal/lite/Lite";
import { LiteMarginButton } from "@/components/portal/lite/LiteMarginButton";

type WH = { id: string; label: string; city: string; pincode: string; verified: boolean; isDefault: boolean; mobileMasked?: string };
type Addr = { label: string; line1: string; line2?: string; pincode: string; city: string; state: string };
type Pkg = { count: string; l: string; b: string; h: string; w: string };
type Prod = { name: string; qty: string; price: string; hsn: string; /** optional: discount on the line (₹, or % when discPct) and tax % */ disc: string; discPct: boolean; tax: string };
const NEW_PROD: Prod = { name: "", qty: "1", price: "", hsn: "", disc: "", discPct: false, tax: "" };
const grossOf = (p: Prod) => Math.round(Number(p.qty) || 0) * toPaise(p.price);
const discountOf = (p: Prod) => discountPaise(p.disc, p.discPct, grossOf(p));
export type Library = {
  buyers: Array<{ id: string; name: string; mobile: string; email: string; addresses: Array<{ label: string; line1: string; line2?: string; pincode: string; city: string; state: string }> }>;
  products: Array<{ id: string; name: string; sku: string; price: number; hsn: string; weightKg: number; l: number; b: number; h: number }>;
  presets: Array<{ id: string; name: string; l: number; b: number; h: number; tareKg: number; isDefault: boolean }>;
  tags: Array<{ id: string; name: string; color: string }>;
};

const PRESETS: Array<{ label: string; pkg: Pkg }> = [
  { label: "Small box 20×15×10", pkg: { count: "1", l: "20", b: "15", h: "10", w: "0.5" } },
  { label: "Medium 30×25×15", pkg: { count: "1", l: "30", b: "25", h: "15", w: "2" } },
  { label: "Carton 50×40×40", pkg: { count: "1", l: "50", b: "40", h: "40", w: "12" } },
];

const STEPS = ["Addresses", "Packages", "Courier & Payment"] as const;

/** A saved draft / unbooked order loaded back into the form (Orders → Drafts → Edit draft). */
export type DraftOrder = {
  id: string; orderNumber: string; warehouseId: string; mode: "B2C" | "B2B"; payment: "prepaid" | "cod" | "fod"; cod: string; declared: string; invoice: string; eway: string; orderDate?: string; referenceId?: string; rov?: "owner" | "carrier";
  consignee: { name: string; mobile: string; altMobile?: string; email: string; line1: string; line2: string; pincode: string; city: string; state: string };
  products: Prod[]; pkgs: Pkg[];
};

export function CreateShipment(props: { warehouses: WH[]; walletPaise: number; b2bThresholdGrams: number; direction: "forward" | "reverse"; initial: { destination?: string; weightKg?: string; mode?: "B2B" | "B2C"; payment?: "prepaid" | "cod" | "fod"; codAmount?: string; packages?: Pkg[]; calc?: { carrierCode: string; serviceName: string; totalPaise: number; plan?: PlanKey }; draft?: DraftOrder; startCourier?: boolean }; library?: Library; /** invoice autofill is offered (Claude key set) */ invoiceScan?: boolean }) {
  const dr = props.initial.draft;
  const lib = props.library ?? { buyers: [], products: [], presets: [], tags: [] };
  const myPresets: Array<{ label: string; pkg: Pkg }> = lib.presets.map((p) => ({ label: `${p.name} ${p.l}×${p.b}×${p.h}`, pkg: { count: "1", l: String(p.l), b: String(p.b), h: String(p.h), w: String(Math.max(p.tareKg, 0.1)) } }));
  const allPresets = [...myPresets, ...PRESETS];
  const defBox = myPresets[lib.presets.findIndex((p) => p.isDefault)];
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [saveBuyer, setSaveBuyer] = useState(false);
  const [whs, setWhs] = useState<WH[]>(props.warehouses);
  const def = props.warehouses.find((w) => w.isDefault) ?? props.warehouses[0];
  const [dialog, setDialog] = useState<null | "add" | "change">(null);
  const [verifying, setVerifying] = useState(false);
  const [whNote, setWhNote] = useState<string | null>(null);
  const [whBusy, setWhBusy] = useState<string | null>(null);
  const [fe, setFe] = useState<{ line1?: string; pin?: string; pinRetry?: boolean; mobile?: string }>({});
  const [pinState, setPinState] = useState<"idle" | "loading">("idle");
  /** the PIN is missing from the India Post list: allowed, but the customer types the city */
  const [pinNote, setPinNote] = useState(false);
  const [match, setMatch] = useState<null | { id: string; name: string; email: string; addresses: Addr[] }>(null);
  const [matchState, setMatchState] = useState<"idle" | "loading" | "none">("idle");
  const latestPin = useRef("");
  const latestMobile = useRef("");
  const [step, setStep] = useState(0);
  const [warehouseId, setWarehouseId] = useState(dr && props.warehouses.some((w) => w.id === dr.warehouseId) ? dr.warehouseId : def.id);
  const [pickupDate, setPickupDate] = useState(new Date(Date.now() + 86400_000).toISOString().slice(0, 10));
  const [c, setC] = useState(dr ? { ...dr.consignee, altMobile: dr.consignee.altMobile ?? "" } : { name: "", mobile: "", altMobile: "", email: "", line1: "", line2: "", pincode: props.initial.destination ?? "", city: "", state: "" });
  const [orderNumber, setOrderNumber] = useState(dr?.orderNumber ?? "");
  const todayIst = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const [orderDate, setOrderDate] = useState(dr?.orderDate || todayIst);
  const [referenceId, setReferenceId] = useState(dr?.referenceId ?? "");
  const initPay = dr?.payment ?? props.initial.payment ?? "prepaid";
  const initCod = dr?.cod ?? props.initial.codAmount ?? "";
  const [freight, setFreight] = useState<"prepaid" | "fod">(initPay === "fod" ? "fod" : "prepaid");
  const [codOn, setCodOn] = useState(initPay === "cod" || (initPay === "fod" && Number(initCod) > 0));
  const [fodNote, setFodNote] = useState<string | null>(null);
  const payment = paymentTypeOf(freight, codOn);
  const [notices, setNotices] = useState<string[]>([]);
  // Franchise Lite: prices on this screen carry the account's own margin; the wallet still pays our price
  const lite = useLite();
  const price = (o: OfferView) => ((o.payer?.receiver ?? 0) > 0 ? o.payer!.sender : lite.price(o.payer?.sender ?? o.total));
  // Phase 3: the offer suggested by the client's own rule (Settings → Daily work). Null when the feature is off.
  const [reco, setReco] = useState<{ quoteId: string; reason: string } | null>(null);
  const [cod, setCod] = useState(initCod);
  const [declared, setDeclared] = useState(dr?.declared ?? "");
  const [invoice, setInvoice] = useState(dr?.invoice ?? "");
  const [eway, setEway] = useState(dr?.eway ?? "");
  // B2B: Owner's Risk (default) or Vishwaship Secure — carrier's risk, 2% of invoice value (min ₹300) + GST
  const [rov, setRov] = useState<"owner" | "carrier">(dr?.rov ?? "owner");
  // Secure terms pop-up: choosing carrier's risk opens it; only "I accept" sets it (owner 2026-12-14)
  const [termsOpen, setTermsOpen] = useState(false);
  const [termsTick, setTermsTick] = useState(false);
  // E-Way Bill copy + invoice copy (owner 2026-12-08): uploaded to the order right after it is saved
  const [docFiles, setDocFiles] = useState<{ eway: File | null; invoice: File | null }>({ eway: null, invoice: null });
  const [docsSent, setDocsSent] = useState<{ eway?: string; invoice?: string }>({});
  const [panels, setPanels] = useState({ order: true, invoice: true });
  const [products, setProducts] = useState<Prod[]>(dr?.products.length ? dr.products : [NEW_PROD]);
  const [pkgs, setPkgs] = useState<Pkg[]>(dr?.pkgs.length ? dr.pkgs : props.initial.packages?.length ? props.initial.packages : [defBox && !props.initial.weightKg ? { ...defBox.pkg } : { count: "1", l: "20", b: "15", h: "10", w: props.initial.weightKg ?? "0.5" }]);

  const [offers, setOffers] = useState<OfferView[] | null>(null);
  const [planInfo, setPlanInfo] = useState<PlanInfoView | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(dr?.id ?? null);
  const [saved, setSaved] = useState<null | { id: string; as: "draft" | "ready"; codHold: boolean }>(null);
  const [done, setDone] = useState<{ awb: string | null; shipmentId: string; state: string } | null>(null);

  // Box sizes are typed in cm, inch or feet; everything below (volumetric, rates, booking, couriers) uses cm.
  const [unit, setUnit] = useState<DimUnit>("cm");
  const u = DIM_UNITS.find((x) => x.id === unit)!.short;
  const inUnit = (pk: Pkg): Pkg => ({ ...pk, l: convertDim(pk.l, "cm", unit), b: convertDim(pk.b, "cm", unit), h: convertDim(pk.h, "cm", unit) });
  const changeUnit = (to: DimUnit) => { if (to === unit) return; setPkgs(pkgs.map((pk) => ({ ...pk, l: convertDim(pk.l, unit, to), b: convertDim(pk.b, unit, to), h: convertDim(pk.h, unit, to) }))); setUnit(to); };
  const cmPkgs = useMemo(() => pkgs.map((p) => ({ ...p, l: toCm(p.l, unit), b: toCm(p.b, unit), h: toCm(p.h, unit) })), [pkgs, unit]);

  // the animated parcel shows the box being typed (owner 2026-12-24)
  const at = useDimFocus();
  const pi = Math.min(at.box, pkgs.length - 1);
  const wh = whs.find((w) => w.id === warehouseId) ?? whs[0];
  const weights = useMemo(() => {
    let actual = 0, vol = 0, boxes = 0;
    const per = cmPkgs.map((p) => {
      const n = Number(p.count) || 0, l = p.l, b = p.b, h = p.h, w = Number(p.w) || 0;
      const v = (l * b * h) / 5000;
      actual += w * n; vol += v * n; boxes += n;
      return { v, w, n };
    });
    return { actual, vol, boxes, per };
  }, [cmPkgs]);
  const suggested: "B2C" | "B2B" = Math.max(weights.actual, weights.vol) * 1000 >= props.b2bThresholdGrams ? "B2B" : "B2C";
  const mode = suggested; // fixed by weight: the customer cannot switch it
  // FOD only for parcels over 15 kg: below that the freight goes back to Prepaid (COD stays as chosen)
  const chargeKg = Math.max(weights.actual, weights.vol);
  const fodOk = fodAllowed(chargeKg);
  useEffect(() => { if (!fodOk && freight === "fod") { setFreight("prepaid"); setFodNote(`FOD is ${FOD_RULE_TEXT.toLowerCase()}, so freight is set to Prepaid.`); } }, [fodOk, freight]);
  // products − discount + tax (both optional): the same maths as the saved order and the printed invoice
  const bill = saleTotals(products.map((p) => ({ qty: Number(p.qty) || 0, unitPrice: toPaise(p.price), discount: discountOf(p), taxBps: Math.round((Number(p.tax) || 0) * 100) })));
  const grandTotal = bill.total / 100;
  const declaredValue = Number(declared) || grandTotal;
  // E-Way Bill number + copy are shown only while the invoice value is ₹50,000 or more (owner 2026-12-08)
  const ewayNeed = ewayRequired(Math.round(declaredValue * 100));
  const setProd = (i: number, patch: Partial<Prod>) => setProducts((l) => l.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  /** typing a saved product's "name (SKU)" from the search list fills its HSN, price and box */
  const setProductName = (i: number, name: string) => {
    const sp = lib.products.find((x) => `${x.name} (${x.sku})` === name);
    if (!sp) { setProd(i, { name }); return; }
    setProd(i, { name, price: String(sp.price), hsn: sp.hsn });
    if (sp.weightKg > 0 && pkgs.length === 1 && sp.l > 0) setPkgs([inUnit({ count: "1", l: String(sp.l), b: String(sp.b), h: String(sp.h), w: String(sp.weightKg) })]);
  };
  const newOrderId = () => `VS${Date.now().toString().slice(-6)}${Math.floor(1000 + Math.random() * 9000)}`;
  // every bookable price: each courier on Bronze / Silver / Gold (owner 2026-12-03) — the customer picks one
  const variants = (o: OfferView): OfferView[] => o.plans ? (Object.values(o.plans).filter(Boolean) as OfferView[]) : [o];
  const chosen = offers?.flatMap(variants).find((o) => o.quoteId === selected) ?? null;
  /** the price to select for a courier: the plan picked in the Rate Calculator, else the account's best active plan */
  const pickFor = (o: OfferView, plan?: PlanKey | null) => (plan && o.plans?.[plan] && !(planInfo && planCondition(planInfo[plan]).blocked) ? o.plans[plan]!.quoteId : o.quoteId);

  async function lookupPin(v: string) {
    latestPin.current = v;
    setPinState("loading"); setPinNote(false); setFe((x) => ({ ...x, pin: undefined, pinRetry: false }));
    // a brief server restart or network blip should not stop the form: ask once more before giving up
    const ask = async () => {
      for (let i = 0; ; i++) {
        try {
          const r = await fetch(`/api/portal/pincode/${v}`);
          if ((r.status >= 500 || r.status === 429) && i === 0) throw new Error(`HTTP ${r.status}`);
          return { r, j: await r.json().catch(() => ({})) };
        } catch (e) {
          if (i > 0) throw e;
          await new Promise((res) => setTimeout(res, 1500));
          if (latestPin.current !== v) throw e;
        }
      }
    };
    try {
      const { r, j } = await ask();
      if (latestPin.current !== v) return; // a newer PIN was typed — ignore this late answer
      if (r.ok) {
        setC((s) => (s.pincode === v ? { ...s, city: j.city || s.city, state: j.state || s.state } : s));
        setPinNote(!!j.unlisted);
      }
      else if (r.status === 404 || r.status === 422) setFe((x) => ({ ...x, pin: j.error?.message ?? "No match for this PIN code" }));
      else if (r.status === 401) setFe((x) => ({ ...x, pin: "Your session has ended — log in again to look up the PIN." }));
      else throw new Error(`HTTP ${r.status}`);
    } catch {
      if (latestPin.current !== v) return;
      // still down: suggest the state from the PIN itself so the user can carry on
      const g = guessPincode(v);
      if (g.state) setC((s) => (s.pincode === v ? { ...s, city: s.city || g.city || "", state: s.state || g.state! } : s));
      setFe((x) => ({ ...x, pin: g.state ? "PIN lookup is slow right now — check City and State, then continue." : "Could not look up this PIN right now.", pinRetry: true }));
    }
    finally { if (latestPin.current === v) setPinState("idle"); }
  }
  const setPin = (pin: string) => {
    const v = pin.replace(/\D/g, "").slice(0, 6);
    if (v === c.pincode) return;
    // new PIN → clear the old locality, then look it up automatically once complete
    setC((s) => ({ ...s, pincode: v, city: "", state: "" }));
    setFe((x) => ({ ...x, pin: undefined, pinRetry: false }));
    latestPin.current = v; setPinNote(false);
    if (/^[1-9]\d{5}$/.test(v)) void lookupPin(v);
    else if (v.length === 6) setFe((x) => ({ ...x, pin: "Enter a valid 6-digit PIN code" }));
  };
  const fillFrom = (b: { name: string; email: string; mobile?: string }, a: Addr) => {
    latestPin.current = a.pincode;
    setC((s) => ({ ...s, name: b.name, email: b.email || s.email, line1: a.line1, line2: a.line2 ?? "", pincode: a.pincode, city: a.city, state: a.state }));
    setFe({});
  };
  async function lookupMobile(m: string) {
    latestMobile.current = m;
    setMatchState("loading");
    try {
      const r = await fetch(`/api/portal/buyers/lookup?mobile=${m}`);
      const j = await r.json().catch(() => ({}));
      if (latestMobile.current !== m) return; // number changed while looking up
      if (r.ok && j.match) {
        setMatch(j.match); setMatchState("idle");
        if (j.match.addresses.length === 1) fillFrom(j.match, j.match.addresses[0]);
      } else { setMatch(null); setMatchState("none"); }
    } catch { if (latestMobile.current === m) { setMatch(null); setMatchState("idle"); } }
  }
  /** the state printed on the uploaded bill, kept to catch a misread PIN code */
  const [billPlace, setBillPlace] = useState<{ pincode: string; state: string } | null>(null);
  /** Uploaded invoice → form. The receiver is replaced as a whole, so two customers' details never mix. */
  function fillFromInvoice(s: ScanResult, file: File) {
    const n = s.consignee;
    if (n.name || n.line1 || n.pincode) {
      latestMobile.current = n.mobile; latestPin.current = n.pincode;
      setMatch(null); setMatchState("idle"); setPinState("idle"); setPinNote(false); setFe({});
      setC({ ...n });
      setBillPlace(n.pincode && n.state ? { pincode: n.pincode, state: n.state } : null);
      if (n.pincode) void lookupPin(n.pincode);
    }
    if (s.products.length) { setProducts(s.products); setDeclared(s.declared); }
    setInvoice(s.invoiceNumber); setEway(s.ewayBill); setReferenceId(s.referenceId);
    if (s.invoiceDate) setOrderDate(s.invoiceDate);
    const bx = s.boxes;
    if (bx) setPkgs((l) => [{ ...l[0], count: bx.count, w: bx.w || l[0].w }]);
    setDocFiles((x) => ({ ...x, invoice: file })); setDocsSent((x) => ({ ...x, invoice: undefined }));
    setOffers(null); setSelected(null); setErr(null);
  }
  const billState = billPlace && billPlace.pincode === c.pincode ? stateCodeOf(billPlace.state) : null;
  const pinMismatch = !!billState && pinState === "idle" && !!stateCodeOf(c.state) && stateCodeOf(c.state) !== billState;
  const setMobile = (raw: string) => {
    setC((s) => ({ ...s, mobile: raw }));
    const m = raw.replace(/\D/g, "").replace(/^(91|0)(?=[6-9]\d{9}$)/, "");
    latestMobile.current = m;
    if (/^[6-9]\d{9}$/.test(m)) void lookupMobile(m); else { setMatch(null); setMatchState("idle"); }
  };
  useEffect(() => { if (/^[1-9]\d{5}$/.test(c.pincode) && !c.city && !c.state) void lookupPin(c.pincode); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  /** Switch the pickup warehouse for THIS shipment only; rates and pickup date are re-checked. */
  function chooseWarehouse(id: string, note?: string) {
    const next = whs.find((w) => w.id === id);
    setWarehouseId(id);
    setDialog(null); setVerifying(false);
    if (offers) { setOffers(null); setSelected(null); }
    const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const pd = pickupDate < today ? new Date(Date.now() + 86400_000).toISOString().slice(0, 10) : pickupDate;
    if (pd !== pickupDate) setPickupDate(pd);
    setWhNote(note ?? (next && next.pincode !== wh?.pincode ? `Pickup changed to ${next.label} (${next.pincode}). Courier rates will be refreshed before you book.` : null));
  }
  async function setDefaultWarehouse(id: string) {
    setWhBusy(id);
    const r = await fetch(`/api/portal/warehouses/${id}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "set_default" }) });
    setWhBusy(null);
    if (r.ok) setWhs((l) => l.map((w) => ({ ...w, isDefault: w.id === id })));
    else setWhNote((await r.json().catch(() => ({}))).error?.message ?? "Could not set default");
  }

  function validateStep(i: number): string | null {
    if (i === 0) {
      if (!wh) return "Add a pickup warehouse first.";
      if (!wh.verified) return "Verify this pickup mobile with OTP before continuing.";
      if (c.name.trim().length < 2) return "Enter the consignee name.";
      if (!/^[6-9]\d{9}$/.test(c.mobile.replace(/\D/g, "").replace(/^91(?=\d{10}$)/, ""))) return "Enter a valid 10-digit consignee mobile.";
      if (c.altMobile.trim() && !/^[6-9]\d{9}$/.test(c.altMobile.replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, ""))) return "Enter a valid 10-digit alternate number, or leave it empty.";
      if (!c.line1.trim()) { setFe((x) => ({ ...x, line1: "Please enter Address line 1" })); return "Please enter Address line 1"; }
      if (c.line1.trim().length < 3) { setFe((x) => ({ ...x, line1: "Address line 1 is too short" })); return "Address line 1 is too short"; }
      if (!/^[1-9]\d{5}$/.test(c.pincode)) return "Delivery PIN code must be 6 digits.";
      if (!c.city || !c.state) return pinState === "loading" ? "Finding city and state for this PIN — one moment." : "Enter City / District and State.";
    }
    if (i === 1) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(orderDate)) return "Choose the order date.";
      if (orderDate > todayIst) return "Order date cannot be in the future.";
      if (products.some((p) => !p.name.trim() || !(Number(p.qty) > 0))) return "Each product needs a name and quantity.";
      if (products.some((p) => Number(p.disc) < 0 || discountOf(p) > grossOf(p))) return "Discount can't be more than the product amount.";
      if (pkgs.some((p) => !(Number(p.count) > 0 && Number(p.l) > 0 && Number(p.b) > 0 && Number(p.h) > 0 && Number(p.w) > 0))) return "Each box needs length, breadth, height and weight.";
      if (!(declaredValue > 0)) return "Enter the declared (invoice) value.";
      if (codOn && !(Number(cod) > 0)) return "Enter the COD amount to collect.";
      if (freight === "fod" && !fodOk) return `FOD is ${FOD_RULE_TEXT.toLowerCase()}.`;
      if (mode === "B2B" && rov === "carrier" && !secureAllowed(Math.round(declaredValue * 100))) return "Vishwaship Secure covers invoice values up to ₹5,00,000 per docket. Choose Owner's Risk for this shipment.";
      if (ewayNeed && !validEway(eway)) return "E-Way Bill needed: invoice value is ₹50,000 or more — enter the 12-digit E-Way Bill number. Couriers do not ship without it.";
    }
    return null;
  }

  async function next() {
    const e = validateStep(step);
    if (e) { setErr(e); return; }
    setErr(null);
    if (step === 1) await fetchQuotes();
    setStep((s) => Math.min(2, s + 1));
  }

  // delivery history for this PIN and buyer (courier step)
  const insights = useInsights(c.pincode, c.mobile, step === 2);
  const bestCarrier = bestCarrierOf(offers ?? [], insights);

  async function fetchQuotes() {
    setBusy(true); setOffers(null); setSelected(null);
    try {
      const r = await fetch("/api/portal/quote?withB2b=1", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        mode, originPincode: wh.pincode, destinationPincode: c.pincode, paymentType: payment,
        codAmountRupees: codOn ? Number(cod) : 0, declaredValueRupees: declaredValue, rov: mode === "B2B" ? rov : undefined,
        packages: cmPkgs.map((p) => ({ count: Number(p.count), lengthCm: p.l, breadthCm: p.b, heightCm: p.h, weightKg: Number(p.w) })),
      }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error?.message ?? "Could not fetch rates");
      // Delhivery B2C first, then cheapest first (owner 2026-12-26, src/lib/push-courier.ts); unavailable last (2026-11-30)
      const list = sortForDisplay(j.offers as OfferView[]);
      setOffers(list); setNotices(j.notices ?? []); setPlanInfo(j.plans ?? null);
      const suggested = j.recommended ? list.find((o) => o.quoteId === j.recommended.quoteId && !o.pending) : undefined;
      setReco(suggested ? { quoteId: suggested.quoteId, reason: String(j.recommended.reason ?? "") } : null);
      // Coming from the public Rate Calculator: preselect the same service so any price change is visible.
      const same = props.initial.calc ? list.find((o) => o.carrierCode === props.initial.calc!.carrierCode && o.serviceName === props.initial.calc!.serviceName) : undefined;
      const first = list.find((o) => !o.pending && !o.warning) ?? list.find((o) => !o.pending);
      const okPlan = (p?: PlanKey) => (p && j.plans && !planCondition(j.plans[p]).blocked ? p : null);
      if (same) setSelected(same.plans?.[props.initial.calc!.plan as PlanKey] && okPlan(props.initial.calc!.plan) ? same.plans[props.initial.calc!.plan!]!.quoteId : same.quoteId);
      else if (suggested) setSelected(suggested.quoteId);
      else if (first) setSelected(first.quoteId);
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  // Orders → "Assign Courier" on an unbooked order: open straight at the courier step with live rates (owner 2026-11-30).
  // If the saved details are incomplete, stay on the step that needs fixing and say why.
  useEffect(() => {
    if (!props.initial.startCourier || !dr) return;
    const e0 = validateStep(0);
    if (e0) { setErr(e0); return; }
    const e1 = validateStep(1);
    if (e1) { setErr(e1); setStep(1); return; }
    setStep(2);
    void fetchQuotes();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Attach the chosen E-Way Bill / invoice copies to the saved order (once each). */
  async function uploadDocs(id: string) {
    for (const kind of ["eway", "invoice"] as const) {
      const f = docFiles[kind];
      if (!f || (kind === "eway" && !ewayNeed)) continue;
      const fd = new FormData(); fd.set("kind", kind); fd.set("file", f);
      const r = await fetch(`/api/portal/orders/${id}/documents`, { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message ?? `Could not upload the ${kind === "eway" ? "E-Way Bill" : "invoice"} copy`);
      setDocFiles((x) => ({ ...x, [kind]: null }));
      setDocsSent((x) => ({ ...x, [kind]: f.name }));
    }
  }

  /** Create or update the order. "draft" → Drafts tab; "ready" → New tab, waiting for a courier. */
  async function saveOrder(as: "draft" | "ready"): Promise<{ orderId: string; codHold: boolean }> {
    const named = products.filter((p) => p.name.trim());
    const body = {
      orderNumber: orderNumber.trim() || undefined, mode, direction: props.direction, paymentType: payment, saveAs: as,
      codAmountRupees: codOn ? Number(cod) || 0 : 0, declaredValueRupees: declaredValue, warehouseId,
      consignee: { ...c, mobile: c.mobile, altMobile: c.altMobile.trim() || undefined, email: c.email || undefined, line2: c.line2 || undefined },
      products: (as === "draft" && !named.length ? [{ ...NEW_PROD, name: "Item" }] : as === "draft" ? named : products)
        .map((p) => ({ name: p.name, qty: Number(p.qty) || 1, unitPriceRupees: Number(p.price) || 0, hsn: p.hsn || undefined, discountRupees: discountOf(p) ? discountOf(p) / 100 : undefined, taxPct: Number(p.tax) || undefined })),
      packages: cmPkgs.map((p) => ({ count: Number(p.count), lengthCm: p.l, breadthCm: p.b, heightCm: p.h, weightKg: Number(p.w) })),
      orderDate, referenceId: referenceId.trim(), invoiceNumber: invoice || undefined, ewayBill: ewayNeed ? eway || undefined : undefined, tagIds, saveBuyer,
      rovType: mode === "B2B" ? rov : "owner", secureTermsVersion: mode === "B2B" && rov === "carrier" ? SECURE_TERMS_VERSION : undefined,
    };
    const r = await fetch(orderId ? `/api/portal/orders/${orderId}` : "/api/portal/orders", { method: orderId ? "PUT" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.issues?.[0]?.message ?? j.error?.message ?? "Could not save the order");
    setOrderId(j.orderId);
    await uploadDocs(j.orderId as string);
    return { orderId: j.orderId as string, codHold: !!j.codHold };
  }

  /** Save as Draft (address step done) or Save (all details valid, courier assigned later from Orders → New). */
  async function saveOnly(as: "draft" | "ready") {
    const e = as === "draft" ? validateStep(0) : validateStep(0) ?? validateStep(1);
    if (e) { setErr(e); if (as === "ready" && !validateStep(0)) setStep(1); return; }
    setBusy(true); setErr(null);
    try { const sv = await saveOrder(as); setSaved({ id: sv.orderId, as, codHold: sv.codHold }); }
    catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  async function book() {
    if (!chosen) return;
    if (new Date(chosen.expiresAt).getTime() < Date.now()) { setErr("This quote expired. Refreshing rates…"); await fetchQuotes(); return; }
    const youPay = chosen.payer?.sender ?? chosen.total;
    if (youPay > props.walletPaise) { setErr(`Insufficient wallet balance. You need ${formatINR(youPay - props.walletPaise)} more.`); return; }
    setBusy(true); setErr(null);
    try {
      const sv = await saveOrder("ready");
      const id = sv.orderId;
      if (sv.codHold) { setDone({ awb: null, shipmentId: "", state: "cod_hold" }); return; }
      let r = await bookingFetch(`/api/portal/orders/${id}/book`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteId: chosen.quoteId }) });
      let j = await r.json();
      if (j.error?.code === "price_changed") {
        // the courier's live rate moved since quoting: charge only after the customer accepts the new price
        if (!confirm(lite.on ? `The courier's price changed. The new price is ${formatINR(lite.price(j.error.newTotal))}. Book at this price?` : `${j.error.message}

Book at ${formatINR(j.error.newTotal)}?`)) throw new Error("Booking not submitted — the price changed. Choose a courier again or confirm the new price.");
        r = await bookingFetch(`/api/portal/orders/${id}/book`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ quoteId: j.error.newQuoteId }) });
        j = await r.json();
      }
      if (r.status === 202) { setDone({ awb: null, shipmentId: "", state: "ambiguous" }); return; }
      // the courier refused this PIN: show fresh rates (it is no longer offered here) with the reason
      if (j.error?.code === "not_serviceable") { const m = j.error.message as string; await fetchQuotes(); setErr(m); return; }
      if (!r.ok) throw new Error(j.error?.message ?? "Booking failed");
      setDone({ awb: j.awb, shipmentId: j.shipmentId, state: j.state });
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  if (saved) {
    return (
      <div className="card" style={{ padding: 28, maxWidth: 640 }} role="status">
        <CheckCircle2 size={36} color="var(--green)" />
        <h2 style={{ fontSize: 20 }}>{saved.as === "draft" ? "Saved as draft" : saved.codHold ? "Order saved — waiting for buyer COD confirmation" : "Order saved — courier not assigned yet"}</h2>
        <p className="muted">{saved.as === "draft" ? "Find it under Orders → Drafts. Open it any time to finish and assign a courier." : saved.codHold ? "We sent the buyer a WhatsApp Confirm / Cancel message. You can assign a courier once they confirm." : "It is in Orders → New. Assign a courier there when you are ready; it then moves to Courier Assigned and Pickups & Manifests."}</p>
        <div className="row wrap mt16" style={{ gap: 8 }}>
          {saved.as === "draft"
            ? <><Link className="btn btn-orange" href={`/portal/orders/new/?draft=${saved.id}`}>Continue editing</Link><Link className="btn btn-outline" href="/portal/orders/?tab=drafts">Open Drafts</Link></>
            : <><Link className="btn btn-orange" href={`/portal/orders/${saved.id}/`}>Assign courier now</Link><Link className="btn btn-outline" href="/portal/orders/?tab=new">Go to Orders → New</Link></>}
          <Link className="btn btn-outline" href="/portal/orders/new/">Create another</Link>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="card" style={{ padding: 28, maxWidth: 640 }} role="status">
        <CheckCircle2 size={36} color="var(--green)" />
        {done.state === "cod_hold" ? (
          <><h2 style={{ fontSize: 20 }}>Order created — waiting for buyer confirmation</h2><p className="muted">Your COD confirmation subscription is on, so we’ve sent the buyer a WhatsApp Confirm / Cancel message. The order will be released for booking once they confirm.</p></>
        ) : done.state === "ambiguous" ? (
          <><h2 style={{ fontSize: 20 }}>Booking is being confirmed</h2><p className="muted">The courier didn’t respond in time. Your funds are on hold (not charged) while we check with the courier. No duplicate booking will be created.</p></>
        ) : (
          <>
            <h2 style={{ fontSize: 20 }}>Shipment booked</h2>
            <dl className="kv-list mt12">
              <dt>AWB / LR</dt>{done.awb ? <dd className="mono">{done.awb}</dd> : <dd>{orderId ? <AwbWaiter orderId={orderId} onAwb={(awb) => setDone((d) => (d ? { ...d, awb, state: "confirmed" } : d))} /> : "Awaiting courier manifest"}</dd>}
              <dt>Courier</dt><dd>{chosen?.carrierName} · {chosen?.serviceName}</dd>
              <dt>Charged</dt><dd>{chosen && formatINR(chosen.total)}</dd>
              <dt>Pickup</dt><dd>Requested for {new Date(pickupDate).toLocaleDateString("en-IN", { day: "numeric", month: "short" })}</dd>
            </dl>
            {chosen?.isDemo && <p className="mt8"><span className="demo-badge">DEMO BOOKING — not sent to a real courier</span></p>}
            {done.awb && done.shipmentId ? <ShipmentDocs shipmentId={done.shipmentId} awb={done.awb} /> : <p className="small muted mt8">Download Label and Download Manifest appear on the order once the courier assigns the AWB.</p>}
          </>
        )}
        <div className="row wrap mt16" style={{ gap: 8 }}>
          {orderId && <Link className="btn btn-orange" href={`/portal/orders/${orderId}/`}>View order &amp; label</Link>}
          <Link className="btn btn-outline" href="/portal/orders/new/">Create another</Link>
        </div>
      </div>
    );
  }

  const summary = (
    <aside className="card sticky-side" style={{ padding: 18 }} aria-label="Shipment summary">
      <h2 className="b" style={{ fontSize: 15, margin: "0 0 10px" }}>Summary</h2>
      <dl className="kv-list">
        <dt>From</dt><dd>{wh.label}, {wh.pincode}</dd>
        <dt>To</dt><dd>{c.pincode ? `${c.city || ""} ${c.pincode}` : "—"}</dd>
        <dt>Type</dt><dd>{mode} · {freight === "fod" ? "FOD (receiver pays freight)" : "Prepaid"}{codOn ? ` · COD ${formatINR(Math.round(Number(cod || 0) * 100))}` : ""}</dd>
        <dt>Boxes</dt><dd>{weights.boxes}</dd>
        <dt>Actual wt.</dt><dd>{weights.actual.toFixed(2)} kg</dd>
        <dt>Volumetric</dt><dd>{weights.vol.toFixed(2)} kg</dd>
        <dt>Chargeable</dt><dd>{chosen ? `${(chosen.chargeableWeightGrams / 1000).toFixed(2)} kg (quoted)` : "After courier quote"}</dd>
        <dt>Wallet</dt><dd>{formatINR(props.walletPaise)}</dd>
        {chosen && (chosen.payer && chosen.payer.receiver > 0
          ? <><dt>Receiver pays</dt><dd style={{ color: "var(--orange)", fontSize: 18 }}>{formatINR(chosen.payer.receiver)}</dd><dt>You pay</dt><dd>{formatINR(chosen.payer.sender)}</dd></>
          : <><dt>Total</dt><dd style={{ color: "var(--orange)", fontSize: 18 }}>{formatINR(price(chosen))}</dd></>)}
      </dl>
      <p className="tiny muted mt8">Carrier re-weigh may revise the chargeable weight after pickup.</p>
    </aside>
  );

  return (
    <div>
      <ol className="stepper mb16" aria-label="Steps">
        {STEPS.map((s, i) => <li key={s} className={i === step ? "cur" : i < step ? "done" : ""} aria-current={i === step ? "step" : undefined}>{i < step && !busy ? <button type="button" className="step-link" onClick={() => { setErr(null); setStep(i); }} aria-label={`Go back to ${s}`}><span className="n">{i + 1}</span>{s}</button> : <><span className="n">{i + 1}</span>{s}</>}</li>)}
      </ol>
      {step > 0 && <button type="button" className="btn btn-sm btn-outline mb12 create-back" onClick={() => { setErr(null); setStep((x) => Math.max(0, x - 1)); }} disabled={busy}>← Back to {STEPS[step - 1]}</button>}
      <div className="split-2-1 create-grid" style={{ gap: 16, alignItems: "start" }}>
        <div className="col" style={{ gap: 16 }}>
          {step === 0 && (
            <>
              {props.invoiceScan && <InvoiceAutofill onFill={fillFromInvoice} />}
              <section className="card" style={{ padding: 18 }}>
                <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Pickup</h2>
                <div className="grid2 pickup-grid" style={{ gap: 12 }}>
                  <div>
                    <div className="field"><label htmlFor="wh">Pickup address</label>
                      <select id="wh" className="select" value={warehouseId} onChange={(e) => chooseWarehouse(e.target.value)}>
                        {whs.map((w) => <option key={w.id} value={w.id}>{w.label} — {w.city} {w.pincode}{w.verified ? "" : " (mobile not verified)"}</option>)}
                      </select>
                    </div>
                    <div className="row wrap pickup-actions" style={{ gap: 8, marginTop: 8 }}>
                      <button type="button" className="btn btn-sm btn-orange" onClick={() => setDialog("add")}><Plus size={14} /> Add New Warehouse</button>
                      <button type="button" className="btn btn-sm btn-outline" onClick={() => setDialog("change")}><MapPin size={14} /> Change Warehouse</button>
                    </div>
                  </div>
                  <div className="field"><label htmlFor="pd">Pickup date</label><input id="pd" className="input" type="date" value={pickupDate} min={new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)} onChange={(e) => setPickupDate(e.target.value)} /></div>
                </div>
                {whNote && <p className="note small mt8" role="status">{whNote}</p>}
                {wh && (wh.verified
                  ? <p className="small mt8 t-credit">✓ Pickup mobile {wh.mobileMasked ?? ""} verified</p>
                  : <div className="err-box small mt8" role="alert">This pickup mobile{wh.mobileMasked ? ` (${wh.mobileMasked})` : ""} isn’t verified yet.{" "}
                      {!verifying ? <button type="button" className="linkbtn" onClick={() => setVerifying(true)}>Verify with OTP</button>
                        : <AddressForm verifyId={wh.id} mobile={wh.mobileMasked} onVerified={(id) => { setWhs((l) => l.map((w) => (w.id === id ? { ...w, verified: true } : w))); setVerifying(false); setWhNote("Pickup mobile verified."); }} />}
                    </div>)}
              </section>
              {dialog && (
                <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) setDialog(null); }}>
                  <div className="modal" role="dialog" aria-modal="true" aria-labelledby="wh-dlg-h" onKeyDown={(e) => { if (e.key === "Escape") setDialog(null); }}>
                    <div className="row between" style={{ marginBottom: 8 }}>
                      <h2 id="wh-dlg-h" className="b" style={{ fontSize: 16, margin: 0 }}>{dialog === "add" ? "Add New Warehouse" : "Change Warehouse"}</h2>
                      <button type="button" className="icon-btn" aria-label="Close" onClick={() => setDialog(null)} autoFocus><X size={18} /></button>
                    </div>
                    {dialog === "add" ? (
                      <AddressForm
                        onCancel={() => setDialog(null)}
                        onSaved={(w: SavedWarehouse) => { setWhs((l) => [...l, w]); chooseWarehouse(w.id, `Added ${w.label} and selected it for this shipment. Verify its pickup mobile with the OTP below.`); setDialog("add"); setVerifying(false); }}
                        onVerified={(id) => { setWhs((l) => l.map((w) => (w.id === id ? { ...w, verified: true } : w))); setDialog(null); setWhNote("New warehouse saved, selected and verified."); }} />
                    ) : (
                      whs.length === 0 ? <p className="muted small">No saved warehouses yet. <button type="button" className="linkbtn" onClick={() => setDialog("add")}>Add one</button></p> : (
                        <ul className="plain-list wh-pick" aria-label="Your warehouses">
                          {whs.map((w) => (
                            <li key={w.id} className={w.id === warehouseId ? "on" : ""}>
                              <div style={{ minWidth: 0 }}>
                                <b className="small">{w.label}</b>{w.id === warehouseId && <span className="chip c-active" style={{ marginLeft: 6 }}>Selected</span>}{w.isDefault && <span className="chip c-draft" style={{ marginLeft: 6 }}>Default</span>}
                                <div className="tiny muted">{w.city} {w.pincode} · mobile {w.mobileMasked ?? "—"} · {w.verified ? <span className="t-credit">verified</span> : <span className="t-debit">not verified</span>}</div>
                              </div>
                              <span className="row" style={{ gap: 6 }}>
                                {w.id !== warehouseId && <button type="button" className="btn btn-sm btn-navy" onClick={() => chooseWarehouse(w.id)}>Use for this shipment</button>}
                                {!w.isDefault && <button type="button" className="btn btn-sm btn-outline" disabled={whBusy === w.id} onClick={() => setDefaultWarehouse(w.id)}>{whBusy === w.id ? "Saving…" : "Set as Default"}</button>}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )
                    )}
                    <p className="tiny muted mt8">Your shipment draft is kept — closing this window changes nothing.</p>
                  </div>
                </div>
              )}
              <section className="card" style={{ padding: 18 }}>
                <div className="row between wrap" style={{ gap: 8, marginBottom: 8 }}>
                  <h2 className="b" style={{ fontSize: 15, margin: 0 }}>{props.direction === "reverse" ? "Return from (customer)" : "Deliver to"}</h2>
                  {lib.buyers.length > 0 && <><label className="sr-only" htmlFor="savedBuyer">Saved customer</label>
                  <select id="savedBuyer" className="select" style={{ maxWidth: 260 }} value="" onChange={(e) => {
                    const [bid, ai] = e.target.value.split("|"); const b = lib.buyers.find((x) => x.id === bid); const a = b?.addresses[Number(ai)];
                    if (b && a) setC((s) => ({ name: b.name, mobile: b.mobile, altMobile: s.altMobile, email: b.email, line1: a.line1, line2: a.line2 ?? "", pincode: a.pincode, city: a.city, state: a.state }));
                  }}><option value="">Use saved customer…</option>{lib.buyers.flatMap((b) => b.addresses.map((a, i) => <option key={`${b.id}${i}`} value={`${b.id}|${i}`}>{b.name} · {a.label} · {a.city} {a.pincode}</option>))}</select></>}
                </div>
                <div className="grid2" style={{ gap: 12 }}>
                  <div className="field"><label htmlFor="cn">Name <span aria-hidden className="t-debit">*</span></label><input id="cn" className="input" value={c.name} onChange={(e) => setC({ ...c, name: e.target.value })} autoComplete="off" /></div>
                  <div className="field"><label htmlFor="cm">Mobile number <span aria-hidden className="t-debit">*</span></label><input id="cm" className="input" inputMode="tel" autoComplete="off" value={c.mobile} onChange={(e) => setMobile(e.target.value)} onPaste={(e) => { const t = e.clipboardData.getData("text"); if (t) { e.preventDefault(); setMobile(t.trim()); } }} />
                    {matchState === "loading" && <span className="tiny muted">Looking up saved customers…</span>}
                    {match && match.addresses.length === 1 && <span className="tiny t-credit">Filled from saved customer {match.name}</span>}
                    {matchState === "none" && <span className="tiny muted">New customer — enter the details below.</span>}
                  </div>
                  <div className="field"><label htmlFor="cm2">Alternate number (optional)</label><input id="cm2" className="input" inputMode="tel" autoComplete="off" placeholder="Second number to reach the receiver" value={c.altMobile} onChange={(e) => setC({ ...c, altMobile: e.target.value })} /></div>
                  {match && match.addresses.length > 1 && (
                    <fieldset className="addr-pick" style={{ gridColumn: "1 / -1" }}>
                      <legend className="small b">{match.name} has {match.addresses.length} saved addresses — choose one</legend>
                      {match.addresses.map((a, i) => <button key={i} type="button" className="btn btn-sm btn-outline" onClick={() => fillFrom(match, a)}>{a.label}: {a.line1}, {a.city} {a.pincode}</button>)}
                    </fieldset>
                  )}
                  <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="c1">Address line 1 <span aria-hidden className="t-debit">*</span></label><input id="c1" className={`input${fe.line1 ? " invalid" : ""}`} required aria-required="true" aria-invalid={!!fe.line1} aria-describedby={fe.line1 ? "c1-err" : undefined} value={c.line1} onChange={(e) => { setC({ ...c, line1: e.target.value }); if (fe.line1 && e.target.value.trim()) setFe((x) => ({ ...x, line1: undefined })); }} onBlur={() => { if (!c.line1.trim()) setFe((x) => ({ ...x, line1: "Please enter Address line 1" })); }} />
                    {fe.line1 && <span id="c1-err" className="field-err" role="alert">{fe.line1}</span>}</div>
                  <label className="check small" style={{ gridColumn: "1 / -1", order: 99 }}><input type="checkbox" checked={saveBuyer} onChange={(e) => setSaveBuyer(e.target.checked)} /> {match ? "Save these details to this saved customer" : "Save to Customers for next time"}</label>
                  <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="c2">Address line 2 (optional)</label><input id="c2" className="input" value={c.line2} onChange={(e) => setC({ ...c, line2: e.target.value })} /></div>
                  <div className="field"><label htmlFor="cp">PIN code <span aria-hidden className="t-debit">*</span></label><input id="cp" className={`input hl${fe.pin ? " invalid" : ""}`} inputMode="numeric" maxLength={6} aria-invalid={!!fe.pin} aria-describedby={fe.pin ? "cp-err" : undefined} value={c.pincode} onChange={(e) => setPin(e.target.value)} />
                    {pinState === "loading" && <span className="tiny muted">Finding city and state…</span>}
                    {pinMismatch && <span className="field-err" role="alert">The bill says {billPlace!.state}, but this PIN code is in {c.state}. Please check the PIN code.</span>}
                    {pinNote && pinState === "idle" && !fe.pin && <span className="tiny muted" role="status">This PIN code is not in the India Post list. Check it and enter the city yourself — couriers may still deliver here.</span>}
                    {fe.pin && <span id="cp-err" className="field-err" role="alert">{fe.pin}{fe.pinRetry && <> <button type="button" className="linkbtn" onClick={() => lookupPin(c.pincode)}><RefreshCw size={12} /> Retry</button></>}</span>}</div>
                  <div className="field"><label htmlFor="cc">City / district <span aria-hidden className="t-debit">*</span></label><input id="cc" className="input" value={c.city} onChange={(e) => setC({ ...c, city: e.target.value })} /></div>
                  <div className="field"><label htmlFor="cs">State <span aria-hidden className="t-debit">*</span></label><input id="cs" className="input" value={c.state} onChange={(e) => setC({ ...c, state: e.target.value })} /></div>
                  <div className="field"><label htmlFor="ce">Recipient Email (Optional)</label><input id="ce" className="input" type="email" value={c.email} onChange={(e) => setC({ ...c, email: e.target.value })} aria-describedby="ce-hint" />
                    <span id="ce-hint" className="tiny muted">Leave empty if you don&apos;t have it — the courier gets your account email instead, so booking is not blocked.</span></div>
                </div>
              </section>
            </>
          )}
          {step === 1 && (
            <>
              {/* Order Details (owner 2026-12-08): order ID + tags + products, kept apart from the invoice */}
              <section className="op-panel">
                <button type="button" className="op-head" aria-expanded={panels.order} aria-controls="op-order" onClick={() => setPanels((x) => ({ ...x, order: !x.order }))}>
                  <span className="op-ico" aria-hidden><Package size={16} /></span><span className="op-title">Order Details</span><ChevronDown size={18} className={`op-chev${panels.order ? " on" : ""}`} aria-hidden />
                </button>
                {panels.order && (
                  <div id="op-order" className="op-body">
                    <div className="op-grid">
                      <div className="field"><label htmlFor="on">Order ID</label>
                        <div className="op-join">
                          <input id="on" className="input" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} placeholder="Auto-generated if empty" />
                          <button type="button" className="op-addon" title="Generate an Order ID" aria-label="Generate an Order ID" onClick={() => setOrderNumber(newOrderId())}><Shuffle size={16} /></button>
                        </div></div>
                      <div className="field"><label htmlFor="od">Order Date <span aria-hidden className="t-debit">*</span></label>
                        <div className="op-join"><span className="op-addon pre" aria-hidden><CalendarDays size={16} /></span><input id="od" className="input" type="date" max={todayIst} value={orderDate} onChange={(e) => setOrderDate(e.target.value)} /></div></div>
                      <div className="field"><label htmlFor="rid">Reference ID</label><input id="rid" className="input" maxLength={60} placeholder="Reference ID" value={referenceId} onChange={(e) => setReferenceId(e.target.value)} /></div>
                      {lib.tags.length > 0 && <fieldset style={{ border: 0, padding: 0, margin: 0, gridColumn: "1 / -1" }}><legend className="small b">Tags</legend><div className="row wrap" style={{ gap: 6 }}>{lib.tags.map((t) => { const on = tagIds.includes(t.id); return <button key={t.id} type="button" className="chip" aria-pressed={on} onClick={() => setTagIds(on ? tagIds.filter((x) => x !== t.id) : [...tagIds, t.id])} style={{ background: on ? t.color : "transparent", color: on ? "#fff" : t.color, border: `1px solid ${t.color}`, cursor: "pointer" }}>{t.name}</button>; })}</div></fieldset>}
                    </div>

                    <h3 className="op-sub">Product Details</h3>
                    {lib.products.length > 0 && <datalist id="op-saved-products">{lib.products.map((p) => <option key={p.id} value={`${p.name} (${p.sku})`} />)}</datalist>}
                    {products.map((p, i) => (
                      <div key={i} className="op-prod">
                        <span className="op-num" aria-hidden>{i + 1}</span>
                        {products.length > 1 && <button type="button" className="op-del" aria-label={`Remove product ${i + 1}`} onClick={() => setProducts(products.filter((_, j) => j !== i))}><Trash2 size={15} /></button>}
                        <div className="op-grid">
                          <div className="field"><label htmlFor={`pn${i}`}>Product Name <span aria-hidden className="t-debit">*</span></label>
                            <input id={`pn${i}`} className="input" placeholder={lib.products.length ? "Enter name or search" : "Enter product name"} list={lib.products.length ? "op-saved-products" : undefined} value={p.name} onChange={(e) => setProductName(i, e.target.value)} /></div>
                          <div className="field"><label htmlFor={`ph${i}`}>HSN</label><input id={`ph${i}`} className="input" placeholder="HSN" value={p.hsn} onChange={(e) => setProd(i, { hsn: e.target.value })} /></div>
                          <div className="field"><label htmlFor={`pq${i}`}>Quantity <span aria-hidden className="t-debit">*</span></label>
                            <div className="op-qty">
                              <button type="button" aria-label="Decrease quantity" disabled={(Number(p.qty) || 0) <= 1} onClick={() => setProd(i, { qty: String(Math.max(1, (Number(p.qty) || 1) - 1)) })}><Minus size={16} /></button>
                              <input id={`pq${i}`} inputMode="numeric" value={p.qty} onChange={(e) => setProd(i, { qty: e.target.value.replace(/\D/g, "").slice(0, 5) })} onBlur={() => { if (!(Number(p.qty) > 0)) setProd(i, { qty: "1" }); }} />
                              <button type="button" aria-label="Increase quantity" onClick={() => setProd(i, { qty: String(Math.min(10_000, (Number(p.qty) || 0) + 1)) })}><Plus size={16} /></button>
                            </div></div>
                          <div className="field"><label htmlFor={`pp${i}`}>Unit Price</label>
                            <div className="op-join"><span className="op-addon pre" aria-hidden>₹</span><input id={`pp${i}`} className="input" type="number" min="0" placeholder="Unit Price" value={p.price} onChange={(e) => setProd(i, { price: e.target.value })} /></div></div>
                          <div className="field"><label htmlFor={`pd${i}`}>Discount <span className="muted">(optional)</span></label>
                            <div className="op-join"><input id={`pd${i}`} className="input" type="number" min="0" step="any" placeholder="0" value={p.disc} onChange={(e) => setProd(i, { disc: e.target.value })} aria-invalid={discountOf(p) > grossOf(p) || undefined} />
                              <select className="op-unit" aria-label="Discount in rupees or percent" value={p.discPct ? "pct" : "rs"} onChange={(e) => setProd(i, { discPct: e.target.value === "pct" })}><option value="rs">₹</option><option value="pct">%</option></select></div>
                            {discountOf(p) > grossOf(p) && <span className="tiny t-debit">More than the product amount.</span>}</div>
                          <div className="field"><label htmlFor={`pt${i}`}>Tax / GST <span className="muted">(optional)</span></label>
                            <select id={`pt${i}`} className="input" value={p.tax} onChange={(e) => setProd(i, { tax: e.target.value })}>
                              <option value="">No tax</option>
                              {[...new Set([...SALE_TAX_RATES.map(String), ...(p.tax ? [p.tax] : [])])].map((r) => <option key={r} value={r}>{r}%</option>)}
                            </select>
                            {p.tax && <span className="tiny muted">Added on the price after discount.</span>}</div>
                        </div>
                      </div>
                    ))}
                    <div className="op-add-row"><button type="button" className="op-add" aria-label="Add another product" title="Add another product" onClick={() => setProducts([...products, NEW_PROD])}><Plus size={18} /></button></div>
                    {(bill.discount > 0 || bill.tax > 0) && (
                      <dl className="op-bill">
                        <div><dt>Products</dt><dd>{formatINR(bill.gross)}</dd></div>
                        {bill.discount > 0 && <div><dt>Discount</dt><dd>− {formatINR(bill.discount)}</dd></div>}
                        {bill.tax > 0 && <div><dt>Taxable value</dt><dd>{formatINR(bill.taxable)}</dd></div>}
                        {bill.byRate.map((r) => <div key={r.bps}><dt>Tax {r.bps / 100}%</dt><dd>{formatINR(r.tax)}</dd></div>)}
                      </dl>
                    )}
                    <div className="op-total"><span>Grand Total:</span><b>{formatINR(Math.round(grandTotal * 100))}</b></div>
                  </div>
                )}
              </section>

              {/* Invoice Details: invoice no. / value / copy; E-Way Bill fields appear only from ₹50,000 */}
              <section className="op-panel">
                <button type="button" className="op-head" aria-expanded={panels.invoice} aria-controls="op-invoice" onClick={() => setPanels((x) => ({ ...x, invoice: !x.invoice }))}>
                  <span className="op-ico" aria-hidden><FileText size={16} /></span><span className="op-title">Invoice Details</span><ChevronDown size={18} className={`op-chev${panels.invoice ? " on" : ""}`} aria-hidden />
                </button>
                {panels.invoice && (
                  <div id="op-invoice" className="op-body">
                    <div className="op-grid">
                      <div className="field"><label htmlFor="inv">Invoice Number</label><input id="inv" className="input" placeholder="Enter Invoice Number" value={invoice} onChange={(e) => setInvoice(e.target.value)} /></div>
                      <div className="field"><label htmlFor="dv">Invoice Value <span aria-hidden className="t-debit">*</span></label>
                        <div className="op-join"><span className="op-addon pre" aria-hidden>₹</span><input id="dv" className="input" type="number" min="1" value={declared} onChange={(e) => setDeclared(e.target.value)} placeholder={grandTotal ? String(grandTotal) : "Invoice Value"} /></div>
                        <span className="tiny muted">{declared ? "Typed value is used." : "Left empty = Grand Total of the products."}</span></div>
                      <div className="field" style={{ gridColumn: "span 2" }}><label htmlFor="invf">Upload Invoice</label>
                        <label className="op-file" htmlFor="invf"><Upload size={15} aria-hidden /><span>{docFiles.invoice?.name ?? docsSent.invoice ?? "Choose PDF / photo (max 5 MB)"}</span></label>
                        <input id="invf" className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setDocFiles((x) => ({ ...x, invoice: e.target.files?.[0] ?? null }))} />
                        {docsSent.invoice && <span className="tiny t-credit">Uploaded ✓</span>}</div>
                    </div>
                    {ewayNeed && (
                      <div className="op-eway" role="region" aria-label="E-Way Bill" aria-live="polite">
                        <p className="small b op-eway-note">Invoice value is ₹50,000 or more — a GST E-Way Bill is required. Couriers do not pick up the shipment without it.</p>
                        <div className="op-grid">
                          <div className="field" style={{ gridColumn: "span 2" }}><label htmlFor="ew">E-Way Bill Number <span aria-hidden className="t-debit">*</span></label>
                            <input id="ew" className="input" inputMode="numeric" maxLength={12} placeholder="12-digit E-Way Bill number" value={eway} onChange={(e) => setEway(e.target.value.replace(/\D/g, ""))} aria-required="true" />
                            {eway && !validEway(eway) && <span className="tiny t-debit">E-Way Bill number has 12 digits.</span>}</div>
                          <div className="field" style={{ gridColumn: "span 2" }}><label htmlFor="ewf">Upload E-Way Bill</label>
                            <label className="op-file" htmlFor="ewf"><Upload size={15} aria-hidden /><span>{docFiles.eway?.name ?? docsSent.eway ?? "PDF / photo from ewaybillgst.gov.in (max 5 MB)"}</span></label>
                            <input id="ewf" className="sr-only" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setDocFiles((x) => ({ ...x, eway: e.target.files?.[0] ?? null }))} />
                            {docsSent.eway && <span className="tiny t-credit">Uploaded ✓</span>}</div>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              {mode === "B2B" && (
                <section className="card" style={{ padding: 18, border: "2px solid #16a34a", background: "linear-gradient(180deg,#f0fdf4,#fff 70%)", boxShadow: "0 0 0 4px rgba(22,163,74,.10)" }} aria-labelledby="rov-h">
                  {/* owner 2026-12-14: shown for every B2B order, in green (owner 2026-12-14: green builds trust; was red) */}
                  <div className="row between wrap" style={{ gap: 8, marginBottom: 10 }}>
                    <h2 id="rov-h" className="b" style={{ fontSize: 16, margin: 0, color: "#15803d" }}>🛡️ Protect this B2B shipment</h2>
                    <span className="tiny b" style={{ background: "#16a34a", color: "#fff", borderRadius: 999, padding: "3px 10px" }}>Choose one</span>
                  </div>
                  <div className="stack" style={{ gap: 10 }} role="radiogroup" aria-labelledby="rov-h">
                    <label className="row" style={{ gap: 10, alignItems: "flex-start", padding: 12, borderRadius: 10, cursor: "pointer", border: rov === "owner" ? "2px solid #64748b" : "1px solid #e5e7eb", background: "#fff" }}>
                      <input type="radio" name="rov" checked={rov === "owner"} onChange={() => setRov("owner")} style={{ marginTop: 3 }} />
                      <span><b>{OWNER_LABEL}</b> <span className="tiny muted">(no extra charge)</span><br /><span className="tiny muted">On loss or damage only the courier&apos;s own small liability applies — usually up to ₹5,000 or a Certificate of Facts.</span></span>
                    </label>
                    <label className="row" style={{ gap: 10, alignItems: "flex-start", padding: 12, borderRadius: 10, cursor: "pointer", border: rov === "carrier" ? "2px solid #16a34a" : "1px solid #86efac", background: rov === "carrier" ? "#dcfce7" : "#fff" }}>
                      <input type="radio" name="rov" checked={rov === "carrier"} onChange={() => { if (rov !== "carrier") { setTermsTick(false); setTermsOpen(true); } }} style={{ marginTop: 3, accentColor: "#16a34a" }} />
                      <span><b style={{ color: "#15803d" }}>{SECURE_LABEL}</b> <span className="tiny b" style={{ color: "#15803d" }}>Recommended</span><br />
                        <span className="small b">{secureFeeText(Math.round(declaredValue * 100))}</span><br />
                        <span className="tiny muted">Loss or transit damage paid to your wallet, invoice value up to ₹5,00,000. Charged separately from shipping.</span></span>
                    </label>
                  </div>
                  {rov === "carrier" && (
                    <p className="tiny" style={{ margin: "8px 0 0", color: "#166534" }}>✓ Terms &amp; conditions accepted (version {SECURE_TERMS_VERSION}). <a className="link" href="/api/public/secure-terms" target="_blank" rel="noreferrer">View PDF</a> · Only couriers that accept carrier&apos;s risk are shown in the next step.</p>
                  )}
                </section>
              )}
              {termsOpen && (
                <div className="modal-back" onMouseDown={(ev) => { if (ev.target === ev.currentTarget) setTermsOpen(false); }}>
                  <div className="modal" role="dialog" aria-modal="true" aria-labelledby="sec-dlg-h" style={{ maxWidth: 720 }} onKeyDown={(ev) => { if (ev.key === "Escape") setTermsOpen(false); }}>
                    <div className="row between" style={{ marginBottom: 8 }}>
                      <h2 id="sec-dlg-h" className="b" style={{ fontSize: 16, margin: 0, color: "#15803d" }}>{SECURE_LABEL} — Terms &amp; Conditions</h2>
                      <button type="button" className="icon-btn" aria-label="Close" onClick={() => setTermsOpen(false)} autoFocus><X size={18} /></button>
                    </div>
                    <p className="small" style={{ margin: "0 0 8px" }}>Charge for this order: <b>{secureFeeText(Math.round(declaredValue * 100))}</b>. Read how a claim is made and which documents and proof are needed. <a className="link b" href="/api/public/secure-terms" target="_blank" rel="noreferrer">Open / download PDF</a></p>
                    <div style={{ maxHeight: "50vh", overflowY: "auto", border: "1px solid #e5e7eb", borderRadius: 8, padding: "4px 12px", background: "#fafafa" }}>
                      {SECURE_TERMS_DOC.map((sec) => (
                        <div key={sec.h}><h3 className="small b" style={{ margin: "10px 0 4px", color: "#15803d" }}>{sec.h}</h3>
                          <ul className="tiny" style={{ margin: 0, paddingLeft: 18 }}>{sec.items.map((t) => <li key={t} style={{ marginBottom: 3 }}>{t}</li>)}</ul></div>
                      ))}
                    </div>
                    <label className="row small" style={{ gap: 8, alignItems: "flex-start", marginTop: 10 }}>
                      <input type="checkbox" checked={termsTick} onChange={(ev) => setTermsTick(ev.target.checked)} style={{ marginTop: 3, accentColor: "#16a34a" }} />
                      <span>I have read the Vishwaship Secure terms &amp; conditions (version {SECURE_TERMS_VERSION}), including the claim process and the documents required, and I accept them.</span>
                    </label>
                    <div className="row" style={{ gap: 8, justifyContent: "flex-end", marginTop: 12 }}>
                      <button type="button" className="btn" onClick={() => setTermsOpen(false)}>Cancel — keep Owner&apos;s Risk</button>
                      <button type="button" className="btn primary" disabled={!termsTick} style={{ background: termsTick ? "#16a34a" : undefined, borderColor: termsTick ? "#16a34a" : undefined }} onClick={() => { setRov("carrier"); setTermsOpen(false); }}>I accept — add Secure</button>
                    </div>
                  </div>
                </div>
              )}

              <section className="card" style={{ padding: 18 }}>
                <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Payment</h2>
                <div className="cod-box">
                  <label className="cod-toggle">
                    <input type="checkbox" role="switch" aria-label="Cash on Delivery" aria-checked={codOn} checked={codOn} onChange={(e) => setCodOn(e.target.checked)} />
                    <span className="cod-toggle-track" aria-hidden><span className="cod-toggle-knob" /></span>
                    <span>{codOn ? "Cash on Delivery is ON" : "Click to choose 'Cash on Delivery'"}</span>
                  </label>
                  {codOn && (
                    <div className="field" style={{ marginTop: 8 }}>
                      <label htmlFor="ca">COD amount to collect (₹) <span aria-hidden className="t-debit">*</span></label>
                      <input id="ca" className="input" type="number" min="1" inputMode="decimal" value={cod} onChange={(e) => setCod(e.target.value)} placeholder="e.g. 2500" style={{ maxWidth: 220 }} />
                      <span className="tiny muted">The receiver pays exactly this amount to the courier, and it is remitted to you. The courier&apos;s COD fee, if any, is shown with the courier rates in the next step — it is not taken from this amount.</span>
                      {(bill.discount > 0 || bill.tax > 0) && Number(cod) !== declaredValue && <button type="button" className="btn btn-sm btn-outline" style={{ alignSelf: "flex-start", marginTop: 6 }} onClick={() => setCod(String(declaredValue))}>Use invoice value {formatINR(Math.round(declaredValue * 100))}</button>}
                      {freight === "fod" && <span className="tiny" style={{ color: "#0057B8" }}>FOD + COD is delivered by Delhivery B2B only.</span>}
                    </div>
                  )}
                </div>
              </section>
              <section className="card" style={{ padding: 18 }}>
                <div className="row between wrap" style={{ gap: 8 }}>
                  <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Packages</h2>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <label className="sr-only" htmlFor="preset">Package preset</label>
                    <select id="preset" className="select" style={{ maxWidth: 200 }} value="" onChange={(e) => { const p = allPresets[Number(e.target.value)]; if (p) setPkgs([...pkgs, inUnit(p.pkg)]); }}>
                      <option value="">Add from preset…</option>{allPresets.map((p, i) => <option key={p.label + i} value={i}>{i < myPresets.length ? "★ " : ""}{p.label}</option>)}
                    </select>
                  </div>
                </div>
                <div className="row wrap mt12" style={{ gap: 8, alignItems: "center" }} role="radiogroup" aria-label="Box size unit">
                  <span className="small b">Box size in</span>
                  {DIM_UNITS.map((x) => <button key={x.id} type="button" role="radio" aria-checked={unit === x.id} className={`btn btn-sm ${unit === x.id ? "btn-orange" : "btn-outline"}`} onClick={() => changeUnit(x.id)}>{x.label}</button>)}
                  {unit !== "cm" && <span className="tiny muted">Converted to cm for rates and booking</span>}
                </div>
                <div className="mt12"><ParcelPicture cm={cmPkgs[pi]} typed={{ l: Number(pkgs[pi].l) || 0, b: Number(pkgs[pi].b) || 0, h: Number(pkgs[pi].h) || 0 }} unit={u} active={at.dim} title={pkgs.length > 1 ? `Box ${pi + 1}: how to measure` : undefined} /></div>
                <div className="box-list" {...at.bind}>
                  {pkgs.map((p, i) => {
                    const set = (k: "count" | "l" | "b" | "h" | "w", v: string) => setPkgs(pkgs.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
                    return (
                      <div key={i} className="box-card" aria-label={`Box ${i + 1}`}>
                        <div className="box-card-h"><b>Box {i + 1}</b>{pkgs.length > 1 && <button type="button" className="icon-btn" aria-label={`Remove box ${i + 1}`} onClick={() => setPkgs(pkgs.filter((_, j) => j !== i))}><Trash2 size={16} /></button>}</div>
                        <div className="box-dims">
                          <div className="field"><label htmlFor={`bl${i}`}>Length ({u})</label><input id={`bl${i}`} data-dim={`${i}:l`} className="input" type="number" min="0" inputMode="decimal" value={p.l} onChange={(e) => set("l", e.target.value)} /></div>
                          <div className="field"><label htmlFor={`bb${i}`}>Breadth ({u})</label><input id={`bb${i}`} data-dim={`${i}:b`} className="input" type="number" min="0" inputMode="decimal" value={p.b} onChange={(e) => set("b", e.target.value)} /></div>
                          <div className="field"><label htmlFor={`bh${i}`}>Height ({u})</label><input id={`bh${i}`} data-dim={`${i}:h`} className="input" type="number" min="0" inputMode="decimal" value={p.h} onChange={(e) => set("h", e.target.value)} /></div>
                        </div>
                        <div className="box-dims">
                          <div className="field"><label htmlFor={`bw${i}`}>Weight of this box (kg)</label><input id={`bw${i}`} data-dim={`${i}:`} className="input" type="number" min="0" step="0.01" inputMode="decimal" value={p.w} onChange={(e) => set("w", e.target.value)} /></div>
                          <div className="field"><label htmlFor={`bc${i}`}>Same boxes</label><input id={`bc${i}`} className="input" type="number" min="1" inputMode="numeric" value={p.count} onChange={(e) => set("count", e.target.value)} /></div>
                          <div className="box-vol tiny muted">{unit !== "cm" && cmPkgs[i]?.l > 0 && cmPkgs[i]?.b > 0 && cmPkgs[i]?.h > 0 && <>{cmPkgs[i].l} × {cmPkgs[i].b} × {cmPkgs[i].h} cm · </>}Volumetric {weights.per[i]?.v.toFixed(2) ?? "0.00"} kg</div>
                        </div>
                      </div>
                    );
                  })}
                  <button type="button" className="btn btn-outline box-add" onClick={() => setPkgs([...pkgs, { count: "1", l: "", b: "", h: "", w: "" }])}><Plus size={16} /> Add box</button>
                  <p className="tiny muted" style={{ margin: 0 }}>Different size or weight? Add another box. Several identical boxes? Set “Same boxes”.</p>
                </div>
                <ParcelWeights actual={weights.actual} vol={weights.vol} count={weights.boxes} />
                <fieldset className="pay-box mt12">
                  <legend className="small b">Freight payment</legend>
                  <div className="seg2" role="radiogroup" aria-label="Who pays the freight">
                    <button type="button" role="radio" aria-checked={freight === "prepaid"} className={freight === "prepaid" ? "on" : ""} onClick={() => { setFreight("prepaid"); setFodNote(null); }}><b>Prepaid</b><span>You pay the freight</span></button>
                    <button type="button" role="radio" aria-checked={freight === "fod"} aria-disabled={!fodOk} className={freight === "fod" ? "on" : ""} disabled={!fodOk} onClick={() => { setFreight("fod"); setFodNote(null); }}><b>FOD</b><span>{fodOk ? "Receiver pays the freight" : FOD_RULE_TEXT}</span></button>
                  </div>
                  {fodNote && <p className="tiny muted" role="status" style={{ margin: "6px 0 0" }}>{fodNote}</p>}
                </fieldset>
              </section>
            </>
          )}
          {step === 2 && (
            <section className="card" style={{ padding: 18 }} aria-busy={busy}>
              {/* actions at the top too, so a long list of rates never pushes "Save & Assign" out of sight (owner 2026-11-30) */}
              <div className="row between wrap" style={{ gap: 8 }}>
                <h2 className="b" style={{ fontSize: 15, margin: 0 }}>Choose courier <span className="tiny muted" style={{ fontWeight: 400 }}>· {orderText(offers ?? [])}</span></h2>
                <div className="row wrap" style={{ gap: 8 }}>
                  <LiteMarginButton />
                  <button type="button" className="btn btn-sm btn-outline" onClick={fetchQuotes} disabled={busy}>Refresh rates</button>
                  <button type="button" className="btn btn-sm btn-outline" onClick={() => saveOnly("draft")} disabled={busy}>Save as Draft</button>
                  <button type="button" className="btn btn-sm btn-navy" onClick={() => saveOnly("ready")} disabled={busy}>Save</button>
                  <button type="button" className="btn btn-sm btn-orange" onClick={book} disabled={busy || !chosen}>{busy ? "Booking…" : chosen ? `Save & Assign · ${formatINR(price(chosen))}${chosen.payer && chosen.payer.receiver > 0 ? " (FOD)" : ""}` : "Save & Assign Courier"}</button>
                </div>
              </div>
              {busy && !offers && <p className="muted mt12">Fetching live rates…</p>}
              {offers && offers.length === 0 && <p className="muted mt12">{payment === "fod" ? (codOn ? "FOD + COD is not available for this route — it is offered only on Delhivery B2B. Choose Prepaid with Cash on Delivery, or FOD without it." : "FOD (freight paid by the receiver) is not available for this route. It is offered only on Delhivery B2B — choose Prepaid for now.") : "No courier services this route for these details. Try changing payment, weight or B2C/B2B."}</p>}
              {offers && notices.length > 0 && <details className="mt8 small"><summary className="muted">{notices.length} service{notices.length === 1 ? "" : "s"} gave no rate — why?</summary><ul className="tiny muted" style={{ margin: "6px 0 0", paddingLeft: 18 }}>{notices.map((n) => <li key={n}>{n}</li>)}</ul><button type="button" className="btn btn-sm btn-outline mt8" onClick={fetchQuotes} disabled={busy}>Retry</button></details>}
              {offers?.some((o) => o.isDemo) && <p className="mt8"><span className="demo-badge">DEMO RATES</span></p>}
              {offers && props.initial.calc && (() => {
                const k = props.initial.calc;
                const found = offers.find((o) => o.carrierCode === k.carrierCode && o.serviceName === k.serviceName);
                const same = found && k.plan && found.plans?.[k.plan] ? found.plans[k.plan]! : found;
                if (!same) return <p className="note small mt8" role="status">The service you picked in the Rate Calculator ({k.serviceName}) is not available for these details now. Choose one of the live rates below.</p>;
                if (price(same) === k.totalPaise) return <p className="note small mt8" role="status">Same price as in the Rate Calculator: <b>{formatINR(price(same))}</b> for {same.carrierName} · {same.serviceName}.</p>;
                return <p className="note small mt8" role="alert"><b>Price updated:</b> {same.carrierName} · {same.serviceName} was {formatINR(k.totalPaise)} in the Rate Calculator and is now <b>{formatINR(price(same))}</b> for your account and pickup address. Check before booking.</p>;
              })()}
              {offers && offers.length > 0 && (codOn || freight === "fod") && (
                <p className="rate-tip" role="note">
                  {freight === "fod" && codOn ? "FOD and COD add courier charges to every rate below." : freight === "fod" ? "FOD adds a courier charge to every rate below." : "Cash on Delivery adds a courier charge to every rate below."}
                  {" "}<b>Ship Prepaid{codOn ? " without COD" : ""} to avoid {freight === "fod" && codOn ? "these charges" : "this charge"}.</b>
                </p>
              )}
              {offers && offers.length > 0 && <BuyerInsight buyer={insights?.buyer ?? null} cod={codOn} />}
              <div className="rate-list mt12" role="radiogroup" aria-label="Courier options">
                {offers?.map((o) => {
                  const push = pushedOffer(offers); // our Delhivery B2C: green card (owner 2026-12-26)
                  const logo = carrierLogo(o.carrierCode);
                  // extra charges shown with the same GST as the rate (so they add up with the total the customer pays)
                  const gstRate = o.total > o.gst ? o.gst / (o.total - o.gst) : 0;
                  const withGst = (paise: number) => Math.round(paise * (1 + gstRate));
                  const codLine = o.lines.filter((l) => l.code === "cod_fee").reduce((t, l) => t + l.sellPreTax, 0);
                  const fodLine = o.lines.filter((l) => /\bfod\b/i.test(l.label)).reduce((t, l) => t + l.sellPreTax, 0);
                  const payLines = o.lines.filter((l) => l.code === "cod_fee" || /\bfod\b/i.test(l.label));
                  const mine = variants(o).find((v) => v.quoteId === selected);
                  const shown = mine ?? o; // the price of the plan picked on this card
                  const fod = shown.payer && shown.payer.receiver > 0;
                  return (
                    <label key={o.quoteId} className={`rate-card${mine ? " on" : ""}${o.pending ? " off" : ""}${push === o ? " push-on" : ""}`}>
                      {push === o && <PushBadge label={pushLabel(o, offers)} />}
                      <input type="radio" name="quote" checked={!!mine} onChange={() => setSelected(pickFor(o, chosen?.plan))} disabled={!!o.pending} />
                      <span className="rate-main">
                        <span className="rate-top">
                          {logo ? <img className="rate-logo" src={logo} alt="" /> : null}
                          <span className="rate-name">{o.carrierName}<small>{o.serviceName}</small>{reco?.quoteId === o.quoteId && push !== o && <span className="chip c-active" title={reco.reason} style={{ marginLeft: 6 }}>{push ? "By your rule" : "Recommended"}</span>}</span>
                          <span className="rate-price">{formatINR(fod ? shown.payer!.receiver : price(shown))}{fod ? <small>paid by receiver</small> : shown.plan && o.plans ? <small>{PLAN_LABEL[shown.plan]} plan</small> : null}</span>
                        </span>
                        <span className="rate-meta">{o.mode}{o.etaDays ? ` · ${o.etaDays} day${o.etaDays === 1 ? "" : "s"}` : ""} · {(o.chargeableWeightGrams / 1000).toFixed(1)} kg{fod && shown.payer!.sender > 0 ? ` · ${formatINR(shown.payer!.sender)} charged to you` : fod ? " · nothing charged to you" : " · incl. GST"}</span>
                        {(() => {
                          // Vishwaship Secure (owner 2026-12-14): shipping and the Secure charge shown apart
                          const sec = shown.lines.filter((l) => l.label === SECURE_LABEL).reduce((t, l) => t + l.sellPreTax, 0);
                          if (!sec) return null;
                          const secIncl = withGst(sec);
                          return <span className="rate-extra"><span className="chip-x ok">Shipping {formatINR((fod ? shown.total : price(shown)) - secIncl)}</span><span className="chip-x ok">🛡️ {SECURE_LABEL} {formatINR(secIncl)} <small>incl. GST</small></span></span>;
                        })()}
                        {o.plans && !o.pending && !lite.on && <PlanPriceChart plans={o.plans} info={planInfo} name={`${o.carrierName} ${o.serviceName}`} selected={mine?.quoteId ?? null} onSelect={setSelected} />}
                        {(insights || o.scores) && <CarrierInsight stat={statFor(insights, o.carrierCode)} best={bestCarrier === carrierKey(o.carrierCode)} scores={o.scores} />}
                        {(codOn || freight === "fod") && (
                          <span className="rate-extra">
                            {/* the courier's COD / FOD charge with the same margin, already inside the rate (owner 2026-12-02) */}
                            {payLines.map((l, i) => <span key={i} className="chip-x">{l.label} {formatINR(withGst(l.sellPreTax))} <small>incl. in rate</small></span>)}
                            {codOn && codLine === 0 && <span className="chip-x soft">COD charge included in the rate</span>}
                            {freight === "fod" && fodLine === 0 && <span className="chip-x soft">FOD charge included in the rate</span>}
                          </span>
                        )}
                        {o.pending && <span className="rate-pending" role="note">Rate pending confirmation — {o.pending}. Not bookable yet.</span>}
                        {o.warning && <span className="tiny" role="note" style={{ display: "block", color: "#a83a00", fontWeight: 600, marginTop: 4 }}>⚠ {o.warning}</span>}
                        {lite.on ? <LiteBreakup payable={shown.total} fod={!!fod} lines={shown.lines} gst={shown.gst} /> : <details className="rate-break" onClick={(e) => e.stopPropagation()}>
                          <summary>Price breakup</summary>
                          <span className="rate-lines">{shown.lines.map((l, i) => <span key={i}><span>{l.label}</span><span>{formatINR(l.sellPreTax)}</span></span>)}<span><span>GST</span><span>{formatINR(shown.gst)}</span></span><span className="b"><span>Total</span><span>{formatINR(shown.total)}</span></span>{o.partnerCode ? <span className="muted"><span>Partner code</span><span>{o.partnerCode}</span></span> : null}</span>
                        </details>}
                      </span>
                    </label>
                  );
                })}
              </div>
              {chosen && <p className="tiny muted mt8">Quote valid until {new Date(chosen.expiresAt).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}. {chosen.payer && chosen.payer.receiver > 0 ? `The courier collects ${formatINR(chosen.payer.receiver)} freight from the receiver at delivery; ${chosen.payer.sender > 0 ? `${formatINR(chosen.payer.sender)} is held from your wallet and charged when the courier confirms.` : "nothing is charged to your wallet."}` : `${lite.on ? "The booking charge" : "Amount"} is held from your wallet and charged only when the courier confirms.`}</p>}
            </section>
          )}
          {err && <p className="err" role="alert">{err}</p>}
          <div className="create-nav">
            {step > 0 ? <button type="button" className="btn btn-outline create-nav-back" onClick={() => { setErr(null); setStep((x) => Math.max(0, x - 1)); }} disabled={busy}>Back</button> : <span />}
            <div className="create-nav-r">
              <button type="button" className="btn btn-outline" onClick={() => saveOnly("draft")} disabled={busy}>Save as Draft</button>
              {step > 0 && <button type="button" className="btn btn-navy" onClick={() => saveOnly("ready")} disabled={busy}>Save</button>}
              {step === 0 && <button type="button" className="btn btn-orange" onClick={next} disabled={busy}>{busy ? "Please wait…" : "Next"}</button>}
              {step === 1 && <button type="button" className="btn btn-orange" onClick={next} disabled={busy}>{busy ? "Please wait…" : "Save & Assign Courier"}</button>}
              {step === 2 && <button type="button" className="btn btn-orange" onClick={book} disabled={busy || !chosen}>{busy ? "Booking…" : chosen ? `Save & Assign · ${formatINR(price(chosen))}${chosen.payer && chosen.payer.receiver > 0 ? " (FOD)" : ""}` : "Save & Assign Courier"}</button>}
            </div>
          </div>
        </div>
        <div className="only-desktop">{summary}</div>
      </div>
    </div>
  );
}
