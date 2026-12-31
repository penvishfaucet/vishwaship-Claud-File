import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import { PDFDocument, PDFName, PDFRawStream, rgb } from "pdf-lib";
import * as schema from "@/server/db/schema";
import { layoutBrandText } from "@/lib/label-brand";
import { ORG_SETTING_SCHEMAS } from "@/lib/org-settings";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

// --- a live courier stand-in: label() answers from `carrierReply`; book() must never be called by a download
let carrierReply: Array<() => unknown> = [];
const carrierCalls: string[] = [];
const fakeAdapter = {
  key: "fake", label: vi.fn(async (_ctx: unknown, ref: { awb: string }, fmt: string) => { carrierCalls.push(`${ref.awb}:${fmt}`); const next = carrierReply.shift(); return next ? next() : { ok: false, error: { message: "no label", retryable: false } }; }),
  book: vi.fn(() => { throw new Error("a label download must never book"); }),
};
vi.mock("@/server/providers/registry", async (orig) => ({ ...(await orig<object>()), adapterFor: () => fakeAdapter, providerContext: async () => ({ accountId: "pa_live", mode: "live", config: {}, secrets: {}, fetch: async () => new Response("") }) }));
// --- label links: a redirect, an expired link, and a good file
const files = new Map<string, () => Response>();
vi.mock("@/server/security/safe-fetch", () => ({ safeFetch: async (url: string) => (files.get(url) ?? (() => new Response("missing", { status: 404 })))() }));

const { renderLabels, renderSampleLabel, sellerMarkFor } = await import("./render");
type LabelBrandSetting = import("./render").LabelBrandSetting;
const { delhiveryB2bAdapter } = await import("@/server/providers/delhivery-b2b");
const PT = 72 / 25.4;
const ORG = "org_lbl", OTHER = "org_lbl2";
const LONG_ADDR = "Plot 1234, Shri Ganesh Industrial Estate Phase Two, Behind Old Railway Goods Shed, Near Hanuman Mandir Chauraha, Opposite Bharat Petroleum Pump, Gate Number Seven";

async function pdfPages(bytes: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise;
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const vp = p.getViewport({ scale: 1 });
    const items = (await p.getTextContent()).items.filter((x) => "str" in x) as Array<{ str: string; transform: number[] }>;
    out.push({ w: vp.width, h: vp.height, rotate: p.rotate, view: p.view, text: items.map((x) => x.str).join(" "), items, ops: await p.getOperatorList(), OPS: pdfjs.OPS });
  }
  return out;
}

// ---- independent Code 128 reader: rebuilds the bar/space widths from the drawn rectangles and decodes them
const C128 = ["212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212","112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131","311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321","112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121","313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111","314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114","122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212","124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113","114311","411113","411311","113141","114131","311141","411131","211412","211214","211232"];
function decodeBarcodes(page: Awaited<ReturnType<typeof pdfPages>>[number]): string[] {
  const { fnArray, argsArray } = page.ops; const O = page.OPS;
  const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
  let stack: Array<[number, number]> = [], t: [number, number] = [0, 0];
  for (let i = 0; i < fnArray.length; i++) {
    const f = fnArray[i], a = argsArray[i] as unknown[];
    if (f === O.save) stack.push([...t]);
    else if (f === O.restore) t = stack.pop() ?? [0, 0];
    else if (f === O.transform) { const m = a as number[]; t = [t[0] + m[4], t[1] + m[5]]; }
    else if (f === O.constructPath) { const mm = Array.from(a[2] as ArrayLike<number>); if (mm.length === 4) rects.push({ x: t[0] + mm[0], y: t[1] + mm[1], w: mm[2] - mm[0], h: mm[3] - mm[1] }); }
  }
  const bands = new Map<string, typeof rects>();
  for (const r of rects) if (r.h > 10 && r.w < 6) { const k = `${r.y.toFixed(2)}:${r.h.toFixed(2)}`; bands.set(k, [...(bands.get(k) ?? []), r]); }
  const out: string[] = [];
  for (const bars of bands.values()) {
    if (bars.length < 10) continue;
    bars.sort((a, b) => a.x - b.x);
    const mod = Math.min(...bars.map((b) => b.w));
    const el: number[] = [];
    bars.forEach((b, i) => { el.push(Math.round(b.w / mod)); if (i < bars.length - 1) el.push(Math.round((bars[i + 1].x - b.x - b.w) / mod)); });
    const codes: number[] = [];
    for (let i = 0; i + 6 <= el.length - 7; i += 6) codes.push(C128.indexOf(el.slice(i, i + 6).join("")));
    if (codes[0] !== 104 || codes.some((c) => c < 0)) continue;
    const data = codes.slice(1, -1), check = codes.at(-1)!;
    if ((104 + data.reduce((s, c, i) => s + c * (i + 1), 0)) % 103 !== check) continue;
    // set B, with switches to set C (digit pairs) and back
    let setC = false, s = "";
    for (const c of data) { if (!setC && c === 99) setC = true; else if (setC && c === 100) setC = false; else s += setC ? String(c).padStart(2, "0") : String.fromCharCode(c + 32); }
    out.push(s);
  }
  return out;
}

let n = 0;
async function ship(o: { org?: string; provider?: string; mode?: "B2B" | "B2C"; awb?: string | null; pieces?: string[]; boxes?: number; pay?: "prepaid" | "cod"; address?: string; status?: string }) {
  const id = `${++n}`;
  await db.insert(schema.orders).values({ id: `o${id}`, orgId: o.org ?? ORG, orderNumber: `VS-L${id}`, mode: o.mode ?? "B2B", paymentType: o.pay ?? "prepaid", codAmountPaise: o.pay === "cod" ? 123456 : 0,
    declaredValuePaise: 75_000_00, warehouseId: "wh_l", status: "booked", invoiceNumber: `INV-${id}`, meta: { grandTotalPaise: 75_000_00 },
    products: [{ name: "Steel Almirah", qty: 2, unitPrice: 25_000_00 }, { name: "Office Chair", qty: 1, unitPrice: 25_000_00 }],
    pickupSnapshot: { label: "Main Godown", line1: "Plot 7, Sidcul", city: "Haridwar", state: "Uttarakhand", pincode: "249403", mobile: "9876500000" },
    consignee: { name: "Shree Balaji Traders Pvt Ltd", mobile: "9123456780", line1: o.address ?? "45 Ring Road", line2: "Lajpat Nagar", city: "New Delhi", state: "Delhi", pincode: "110024" } });
  await db.insert(schema.packages).values({ id: `p${id}`, orderId: `o${id}`, count: o.boxes ?? 1, lengthMm: 500, breadthMm: 400, heightMm: 400, actualWeightGrams: 20_000 });
  const awb = o.awb === undefined ? `2200${String(n).padStart(8, "0")}` : o.awb;
  await db.insert(schema.shipments).values({ id: `s${id}`, orgId: o.org ?? ORG, orderId: `o${id}`, providerAccountId: "pa_live", provider: o.provider ?? "demo", carrierCode: "delhivery", carrierName: "Delhivery",
    serviceName: "B2B Surface", awb, lrNumber: (o.mode ?? "B2B") === "B2B" ? awb : null, pieceIds: o.pieces ?? null, bookingStatus: "confirmed", pickupStatus: "scheduled", status: o.status ?? "booked",
    quoteId: "q", sellPaise: 300_000, costPaise: 250_000, chargeableWeightGrams: 20_000 });
  return `s${id}`;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: ORG, name: "Penvish", businessName: "Penvish Bath Fittings", gstin: "05AAAPZ1234F1Z5" }, { id: OTHER, name: "X", businessName: "Other Co" }]);
  await db.insert(schema.orgSettings).values({ orgId: ORG, key: "invoice_settings", value: { businessName: "Penvish Bath Fittings LLP", gstin: "05ABCPZ9876K1Z2" } });
  await db.insert(schema.providerAccounts).values({ id: "pa_live", adapter: "delhivery_b2b", category: "shipping", label: "Delhivery B2B", mode: "live", status: "enabled" });
  await db.insert(schema.warehouses).values({ id: "wh_l", orgId: ORG, label: "Main Godown", contactName: "R", mobile: "9876500000", line1: "Plot 7, Sidcul", pincode: "249403", city: "Haridwar", state: "Uttarakhand", code: "W1" });
});

describe("Vishwaship B2B label", { timeout: 20_000 }, () => {
  it("one carton: delivery + pickup mapping, shipper's own GSTIN, invoice value, products, LRN and carton barcodes that decode", async () => {
    const sid = await ship({ pieces: ["22009988776601"] });
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.skipped).toEqual([]);
    const [p, docPage] = await pdfPages(r.pdf!);
    // B2B: the shipment document comes first (stapled with the invoice), then one label per carton
    expect(docPage.text).toContain("SHIPMENT DOCUMENT");
    expect(docPage.text).toMatch(/Staple this\s+document\s+with\s+the\s+invoice/);
    expect(docPage.text).toContain("MPS: Documents");
    expect(p.text).toContain("Paste on carton 1 of 1");
    expect(r.notices.join(" ")).toContain("staple the shipment document with the invoice");
    expect([p.w, p.h].map((x) => +x.toFixed(2))).toEqual([288, 432]);
    for (const t of ["Shipping address :", "Shree Balaji Traders Pvt Ltd", "45 Ring Road, Lajpat Nagar", "PIN 110024", "Return address :", "Penvish Bath Fittings LLP", "05ABCPZ9876K1Z2", "Plot 7, Sidcul", "249403", "INV-", "Rs. 75,000.00", "Steel Almirah x2", "Office Chair", "VS-L", "LRN: 2200", "Box : 1/1", "B2B", "PREPAID"]) expect(p.text).toContain(t);
    // table order, as on the courier's label: ID at the top, the barcode, then the shipping and return addresses
    const yOf = (s: string) => p.items.find((i) => i.str.includes(s))!.transform[5];
    expect(yOf("LRN: 2200")).toBeGreaterThan(yOf("Box : 1/1"));
    expect(yOf("Box : 1/1")).toBeGreaterThan(yOf("Shipping address"));
    expect(yOf("Shipping address")).toBeGreaterThan(yOf("Return address"));
    const [row] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, sid));
    // as on the courier label: one barcode per box (its carton waybill); the LRN is printed at the top
    expect(decodeBarcodes(p)).toEqual(["22009988776601"]);
    expect(p.text).toContain(`LRN: ${row.awb}`);
    // terms at the foot, below every mandatory detail
    expect(p.text).toContain("vishwaship.in/terms");
    expect(yOf("vishwaship.in/terms")).toBeLessThan(yOf("Return address"));
  });

  it("multi-carton: one label per carton, each with its own carton barcode", async () => {
    const pieces = ["22001111000101", "22001111000102", "22001111000103"];
    const sid = await ship({ boxes: 3, pieces });
    const r = await renderLabels(ORG, [sid], "thermal_4x4");
    const all = await pdfPages(r.pdf!);
    const doc = all.at(-1)!, pages = all.slice(0, -1);
    expect(doc.text).toContain("SHIPMENT DOCUMENT");
    expect(doc.text).toContain("MPS: Documents");
    expect(pages).toHaveLength(3);
    pages.forEach((p, i) => { expect(p.text).toContain(`Box : ${i + 1}/3`); expect(p.text).toContain(i === 0 ? "MASTER" : "CHILD"); expect(p.text).toContain(`Master: ${pieces[0]}`); expect(decodeBarcodes(p)).toContain(pieces[i]); });
  });

  it("only Delhivery B2B has a shipment document: a B2B order with another courier gets carton labels only (AWB)", async () => {
    const sid = await ship({ boxes: 2, provider: "bluedart", awb: "77001122334" });
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(2); // 2 cartons, no document
    expect(pages.map((pg) => pg.text).join(" ")).not.toMatch(/SHIPMENT DOCUMENT|MPS: Documents|LRN/);
    expect(pages[0].text).toContain("AWB: 77001122334");
  });

  it("COD: the amount is not on the Vishwaship label nor in its PDF data", async () => {
    const sid = await ship({ pay: "cod", mode: "B2C", provider: "bluedart" });
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    const [p] = await pdfPages(r.pdf!);
    expect(p.text).toContain("COD");
    expect(p.text).not.toMatch(/1,234\.56|1234\.56|Rs\.? ?1,?234/); // (the receiver's phone 9123456780 legitimately contains "123456")
    const raw = Buffer.from(r.pdf!).toString("latin1");
    expect(raw).not.toMatch(/1,234\.56|1234\.56/);
    const d = await PDFDocument.load(r.pdf!);
    expect(`${d.getTitle()} ${d.getSubject() ?? ""} ${d.getKeywords() ?? ""}`).not.toMatch(/1234|COD/);
  });

  it("A4 never refuses a label: one too big for its A4 · 4-per-page slot is printed on a larger part of the sheet, with every word", async () => {
    const huge = Array(9).fill(LONG_ADDR).join(", ");
    const sid = await ship({ address: huge, pieces: ["22007777000009"] });
    for (const f of ["a4_4up", "a4_2up", "a4_1up"] as const) {
      const r = await renderLabels(ORG, [sid], f);
      expect(r.skipped, f).toEqual([]);
      const [p] = await pdfPages(r.pdf!);
      const flat = p.text.replace(/,/g, "").replace(/\s+/g, " ");
      for (const w of LONG_ADDR.replace(/,/g, "").split(" ")) expect(flat, f).toContain(w);
    }
  });

  it("long address and names wrap fully on 4×6 and 3×4 (address, PIN and barcode never clipped)", async () => {
    const sid = await ship({ address: LONG_ADDR, pieces: ["22007777000001"] });
    for (const f of ["thermal_4x6", "thermal_3x4"] as const) {
      const r = await renderLabels(ORG, [sid], f);
      if (!r.pdf) { expect(r.skipped[0].reason).toMatch(/Use/); continue; }
      const [p] = await pdfPages(r.pdf);
      const words = LONG_ADDR.replace(/,/g, "").split(" ");
      const flat = p.text.replace(/,/g, "").replace(/\s+/g, " ");
      for (const w of words) expect(flat).toContain(w);
      expect(p.text).toContain("PIN 110024");
      for (const it of p.items) { expect(it.transform[4]).toBeGreaterThanOrEqual(0); expect(it.transform[5]).toBeGreaterThanOrEqual(0); expect(it.transform[5]).toBeLessThanOrEqual(p.view[3]); }
      expect(decodeBarcodes(p).length).toBeGreaterThanOrEqual(1);
    }
  });
});

describe("print formats", { timeout: 20_000 }, () => {
  it("thermal rolls: exact PDF page sizes; narrow rolls rotate so the barcode runs along the long side", async () => {
    const sid = await ship({ pieces: ["22005555000001"] });
    const want: Record<string, [number, number]> = { thermal_4x6: [101.6, 152.4], thermal_3x4: [76.2, 101.6], thermal_4x4: [101.6, 101.6], thermal_2x4: [50.8, 101.6], thermal_38x100: [38, 100] };
    for (const [f, mm] of Object.entries(want)) {
      const r = await renderLabels(ORG, [sid], f as never);
      if (!r.pdf) { expect(f).toMatch(/2x4|38x100/); expect(r.skipped[0].reason).toMatch(/Use Thermal 4 × 6 inches/); continue; }
      const [p] = await pdfPages(r.pdf);
      expect(p.w).toBeCloseTo(mm[0] * PT, 1); // printed size after rotation
      expect(p.h).toBeCloseTo(mm[1] * PT, 1);
      if (mm[0] < 60) expect(p.rotate).toBe(90);
    }
  });

  it("38 × 100 mm single-carton B2C label fits and its AWB decodes", async () => {
    const sid = await ship({ mode: "B2C", provider: "bluedart" });
    const r = await renderLabels(ORG, [sid], "thermal_38x100");
    if (!r.pdf) throw new Error(r.skipped.map((s) => s.reason).join());
    const [p] = await pdfPages(r.pdf);
    expect(decodeBarcodes(p)).toHaveLength(1);
  });

  it("A4 4 per page (2 × 2): labels in order, unused slots blank; A4 2 per page: top then bottom", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) ids.push(await ship({ mode: "B2C", provider: "bluedart" }));
    const r = await renderLabels(ORG, ids, "a4_4up");
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(2);
    expect(pages[0].w).toBeCloseTo(595.28, 1); expect(pages[0].h).toBeCloseTo(841.89, 1);
    const slot = (p: typeof pages[number]) => p.items.filter((i) => i.str === "Shipping address :").map((i) => [i.transform[4] < p.w / 2 ? "L" : "R", i.transform[5] > p.h / 2 ? "T" : "B"].join(""));
    expect(slot(pages[0])).toEqual(["LT", "RT", "LB", "RB"]);
    expect(slot(pages[1])).toEqual(["LT"]);
    // printer-safe margin: nothing within 5 mm of the sheet edge
    for (const p of pages) for (const it of p.items) { expect(it.transform[4]).toBeGreaterThan(5 * PT); expect(it.transform[5]).toBeGreaterThan(5 * PT); }
    const order = pages[0].items.filter((i) => /^OID: VS-L/.test(i.str)).map((i) => i.str);
    expect(order.join(" ")).toMatch(new RegExp(ids.slice(0, 4).map((id) => `VS-L${id.slice(1)}`).join(".*")));

    const r2 = await renderLabels(ORG, ids.slice(0, 3), "a4_2up");
    const p2 = await pdfPages(r2.pdf!);
    expect(p2).toHaveLength(2);
    expect(p2[0].items.filter((i) => i.str === "Shipping address :").map((i) => (i.transform[5] > p2[0].h / 2 ? "T" : "B"))).toEqual(["T", "B"]);
  });
});

describe("thermal 38 × 200 mm", { timeout: 20_000 }, () => {
  it("page is 38 × 200 mm, rotated so the barcode runs along the roll, and the AWB decodes", async () => {
    const sid = await ship({ mode: "B2C", provider: "bluedart" });
    const r = await renderLabels(ORG, [sid], "thermal_38x200");
    expect(r.skipped).toEqual([]);
    const [p] = await pdfPages(r.pdf!);
    expect([p.view[2], p.view[3]].map((x) => Math.round(x / PT))).toEqual([200, 38]);
    expect(p.rotate).toBe(90);
    expect(decodeBarcodes(p).length).toBeGreaterThanOrEqual(1);
  });
});

describe("A4 sheets for one shipment", { timeout: 30_000 }, () => {
  const delivers = (p: Awaited<ReturnType<typeof pdfPages>>[number]) => p.items.filter((i) => i.str === "Shipping address :");

  it("A4 · 1 label per page: one label on each sheet", async () => {
    const ids = [await ship({ mode: "B2C", provider: "bluedart" }), await ship({ mode: "B2C", provider: "bluedart" })];
    const r = await renderLabels(ORG, ids, "a4_1up");
    expect(r.skipped).toEqual([]);
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(2);
    for (const p of pages) { expect(p.w).toBeCloseTo(595.28, 1); expect(delivers(p)).toHaveLength(1); }
  });

  it("A4 · all labels on one page: 1, 2 and 3 cartons each fit one sheet; two shipments never share a sheet", async () => {
    for (const boxes of [1, 2, 3]) {
      const sid = await ship({ boxes, pieces: Array.from({ length: boxes }, (_, i) => `99${boxes}00${i}`) });
      const r = await renderLabels(ORG, [sid], "a4_fit");
      expect(r.skipped).toEqual([]);
      const pages = await pdfPages(r.pdf!);
      expect(pages).toHaveLength(1);
      expect(delivers(pages[0])).toHaveLength(boxes + 1); // + the B2B shipment document
      expect(pages[0].text).toContain("SHIPMENT DOCUMENT");
      // (barcode decoding is covered on thermal pages: the test decoder cannot split two barcodes side by side in the 2 × 2 grid)
    }
    const a = await ship({ mode: "B2C", provider: "bluedart" }), b = await ship({ mode: "B2C", provider: "bluedart" });
    const pages = await pdfPages((await renderLabels(ORG, [a, b], "a4_fit")).pdf!);
    expect(pages).toHaveLength(2);
  });

  it("A4 · label + invoice: labels on the top half, the shipper's invoice below the cut line, no COD amount", async () => {
    const sid = await ship({ boxes: 2, pieces: ["7700001", "7700002"], pay: "cod", mode: "B2C", provider: "bluedart" });
    const r = await renderLabels(ORG, [sid], "a4_doc");
    expect(r.skipped).toEqual([]);
    const [p, ...more] = await pdfPages(r.pdf!);
    expect(more).toHaveLength(0);
    const labels = delivers(p);
    expect(labels).toHaveLength(2);
    for (const l of labels) expect(l.transform[5]).toBeGreaterThan(p.h / 2);
    const inv = p.items.find((i) => i.str === "INVOICE")!;
    expect(inv.transform[5]).toBeLessThan(p.h / 2);
    for (const t of ["cut here", "Penvish Bath Fittings LLP", "05ABCPZ9876K1Z2", "Bill / ship to", "Shree Balaji Traders Pvt Ltd", "Steel Almirah", "Office Chair", "Rs. 25,000.00", "Rs. 50,000.00", "Total Rs. 75,000.00", "COD"]) expect(p.text).toContain(t);
    expect(p.text).not.toContain("1,234.56"); // the COD amount (₹1,234.56) is never printed
    // optional discount + tax on a product: own columns and lines, inside the lower half
    const sidT = await ship({ mode: "B2C", provider: "bluedart" });
    await db.update(schema.orders).set({ products: [{ name: "Steel Almirah", hsn: "9403", qty: 2, unitPrice: 25_000_00, discount: 5_000_00, taxBps: 1800, lineTotal: 53_100_00 }, { name: "Office Chair", qty: 1, unitPrice: 25_000_00 }] }).where(eq(schema.orders.id, sidT.replace("s", "o")));
    const [pt] = await pdfPages((await renderLabels(ORG, [sidT], "a4_doc")).pdf!);
    for (const t of ["TAX INVOICE", "Discount", "- Rs. 5,000.00", "Taxable value", "Rs. 70,000.00", "IGST 18%", "Rs. 8,100.00", "Total Rs. 78,100.00"]) expect(pt.text).toContain(t);
    expect(p.text).not.toMatch(/TAX INVOICE|Taxable|Discount/);
    // B2B, 3 cartons: sheet 1 = shipment document + invoice (stapled together), sheet 2 = the 3 carton labels
    const sid3 = await ship({ boxes: 3, pieces: ["7710001", "7710002", "7710003"] });
    const p3 = await pdfPages((await renderLabels(ORG, [sid3], "a4_doc")).pdf!);
    expect(p3).toHaveLength(2);
    expect(p3[0].text).toContain("SHIPMENT DOCUMENT");
    expect(p3[0].text).toContain("INVOICE");
    expect(delivers(p3[1])).toHaveLength(3);
    expect(p3[1].text).not.toContain("SHIPMENT DOCUMENT");
  });
});

describe("downloads are safe", { timeout: 20_000 }, () => {
  it("another account's shipment is not found for a customer; Admin (no org filter) can download it", async () => {
    const theirs = await ship({ org: OTHER, mode: "B2C", provider: "bluedart" });
    expect((await renderLabels(ORG, [theirs], "thermal_4x6")).skipped[0]).toMatchObject({ reason: "Not found" });
    expect((await renderLabels(null, [theirs], "thermal_4x6")).pdf).not.toBeNull();
  });

  it("bulk with a partial failure: available labels download; the pending one is listed for Retry", async () => {
    const good = await ship({ mode: "B2C", provider: "bluedart" });
    const pending = await ship({ mode: "B2C", provider: "bluedart", awb: null });
    const cancelled = await ship({ mode: "B2C", provider: "bluedart", status: "cancelled" });
    const r = await renderLabels(ORG, [good, pending, cancelled], "a4_2up");
    expect(r.pages).toBe(1);
    expect(r.skipped).toEqual(expect.arrayContaining([
      expect.objectContaining({ shipmentId: pending, retryable: true }), expect.objectContaining({ shipmentId: cancelled, retryable: false }),
    ]));
  });

  it("demo shipments never print in production", async () => {
    const sid = await ship({ provider: "demo", mode: "B2C" });
    const env = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    try { expect((await renderLabels(ORG, [sid], "thermal_4x6")).skipped[0].reason).toMatch(/Demo shipment/); }
    finally { (process.env as Record<string, string>).NODE_ENV = env!; }
  });
});

describe("carrier label (courier's original)", { timeout: 20_000 }, () => {
  async function pdfBytes(text: string) { const d = await PDFDocument.create(); d.addPage([288, 432]).drawText(text, { x: 20, y: 200, size: 12, color: rgb(0, 0, 0) }); return d.save(); }

  it("PDF bytes, base64 inside JSON, and a redirected link all become PDF pages; repeated downloads never book or charge", async () => {
    const sid = await ship({ mode: "B2B", provider: "delhivery_b2b", pieces: ["1"] });
    const before = { ships: (await db.select().from(schema.shipments)).length, ledger: (await db.select().from(schema.ledgerEntries)).length };
    const pdf = await pdfBytes("CARRIER-PDF");
    const b64 = Buffer.from(await pdfBytes("CARRIER-B64")).toString("base64");
    files.set("https://labels.example/one.pdf", () => new Response(null, { status: 302, headers: { location: "https://cdn.labels.example/one.pdf" } }));
    files.set("https://cdn.labels.example/one.pdf", () => new Response(Buffer.from(pdf), { status: 200 }));
    carrierReply = [
      () => ({ ok: true, value: { pdf, formatsAvailable: [] } }),
      () => ({ ok: true, value: { pdf: Buffer.from(JSON.stringify({ success: true, data: [{ label: b64 }] })), formatsAvailable: [] } }),
      () => ({ ok: true, value: { images: ["https://labels.example/one.pdf"], formatsAvailable: [] } }),
    ];
    for (const want of ["CARRIER-PDF", "CARRIER-B64", "CARRIER-PDF"]) {
      const r = await renderLabels(ORG, [sid], "original");
      expect(r.skipped).toEqual([]);
      expect((await pdfPages(r.pdf!))[0].text).toContain(want);
    }
    expect(fakeAdapter.book).not.toHaveBeenCalled();
    expect((await db.select().from(schema.shipments)).length).toBe(before.ships);
    expect((await db.select().from(schema.ledgerEntries)).length).toBe(before.ledger);
    const [row] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, sid));
    expect(row.labelStatus).toBe("available");
  });

  it("an expired label link is refreshed once from the courier; a pending label is retryable", async () => {
    const sid = await ship({ mode: "B2B", provider: "delhivery_b2b", pieces: ["1"] });
    const pdf = await pdfBytes("FRESH");
    files.set("https://labels.example/old.pdf", () => new Response("expired", { status: 403 }));
    files.set("https://labels.example/new.pdf", () => new Response(Buffer.from(pdf), { status: 200 }));
    carrierReply = [() => ({ ok: true, value: { url: "https://labels.example/old.pdf", formatsAvailable: [] } }), () => ({ ok: true, value: { url: "https://labels.example/new.pdf", formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "original");
    expect((await pdfPages(r.pdf!))[0].text).toContain("FRESH");
    carrierReply = [() => ({ ok: false, error: { message: "Delhivery has not generated labels for this LR yet", retryable: true } }), () => ({ ok: false, error: { message: "Delhivery has not generated labels for this LR yet", retryable: true } })];
    const p = await renderLabels(ORG, [sid], "original");
    expect(p.skipped[0]).toMatchObject({ shipmentId: sid, retryable: true });
  });

  it("COD carrier label: notice that the courier's label shows the COD amount", async () => {
    const sid = await ship({ mode: "B2C", provider: "delhivery_b2c", pay: "cod" });
    carrierReply = [async () => ({ ok: true, value: { pdf: await pdfBytes("COD LABEL"), formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "original");
    expect(r.notices.join()).toMatch(/COD amount/);
  });
});

describe("Delhivery B2B label reply formats", () => {
  const ctxWith = (reply: () => Response) => ({ accountId: `acct_${Math.random()}`, mode: "live" as const, config: {}, secrets: { username: "u", password: "p" },
    fetch: async (url: string) => (url.endsWith("/ums/login") ? new Response(JSON.stringify({ jwt: "t" })) : reply()) });
  it("PDF file, PNG file, JSON with links, JSON with base64 per carton, and an empty reply", async () => {
    const pdf = Buffer.from("%PDF-1.4 test");
    let r = await delhiveryB2bAdapter.label(ctxWith(() => new Response(pdf)), { providerOrderRef: "x", awb: "220011" }, "thermal_3x4");
    expect(r.ok && r.value.pdf).toBeTruthy();
    r = await delhiveryB2bAdapter.label(ctxWith(() => new Response(Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]))), { providerOrderRef: "x", awb: "220011" }, "thermal_3x4");
    expect(r.ok && r.value.images?.[0]).toMatch(/^data:image\/png;base64,/);
    r = await delhiveryB2bAdapter.label(ctxWith(() => new Response(JSON.stringify({ data: { label_urls: ["https://s3.example/a.png", "https://s3.example/b.png"] } }))), { providerOrderRef: "x", awb: "220011" }, "thermal_3x4");
    expect(r.ok && r.value.images).toEqual(["https://s3.example/a.png", "https://s3.example/b.png"]);
    r = await delhiveryB2bAdapter.label(ctxWith(() => new Response(JSON.stringify([{ wbn: "1", label: "A".repeat(300) }]))), { providerOrderRef: "x", awb: "220011" }, "thermal_3x4");
    expect(r.ok && r.value.images?.[0]).toMatch(/^data:application\/octet-stream;base64,A+$/);
    r = await delhiveryB2bAdapter.label(ctxWith(() => new Response(JSON.stringify({ success: true, data: [] }))), { providerOrderRef: "x", awb: "220011" }, "thermal_3x4");
    expect(r).toMatchObject({ ok: false, error: { retryable: true, message: expect.stringMatching(/not generated/) } });
  });
});

describe("Vishwaship label with the courier's own barcodes (A4 · 4 per page, thermal 4 × 6)", { timeout: 60_000 }, () => {
  const P128 = ["212222","222122","222221","121223","121322","131222","122213","122312","132212","221213","221312","231212","112232","122132","122231","113222","123122","123221","223211","221132","221231","213212","223112","312131","311222","321122","321221","312212","322112","322211","212123","212321","232121","111323","131123","131321","112313","132113","132311","211313","231113","231311","112133","112331","132131","113123","113321","133121","313121","211331","231131","213113","213311","213131","311123","311321","331121","312113","312311","332111","314111","221411","431111","111224","111422","121124","121421","141122","141221","112214","112412","122114","122411","142112","142211","241211","221114","413111","241112","134111","111242","121142","121241","114212","124112","124211","411212","421112","421211","212141","214121","412121","111143","111341","131141","114113","114311","411113","411311","113141","114131","311141","411131","211412","211214","211232","2331112"];
  /** Code 128 widths as a courier prints them: set C for even-length digit strings (Delhivery), else set B. */
  function widths(text: string) {
    const codes = /^(\d\d)+$/.test(text) ? [105, ...text.match(/\d\d/g)!.map(Number)] : [104, ...[...text].map((c) => c.charCodeAt(0) - 32)];
    codes.push(codes.reduce((t, c, i) => t + c * (i === 0 ? 1 : i), 0) % 103, 106);
    return codes.map((c) => P128[c]).join("");
  }
  /** A courier label image: barcodes at given rows (2 px modules), an optional 2D-code-like block, a table line. */
  async function courierPng(codes: Array<[string, number]>, opts: { matrix?: boolean; w?: number; h?: number } = {}) {
    const UPNG = (await import("@pdf-lib/upng")).default as unknown as { encode: (a: ArrayBuffer[], w: number, h: number, c: number) => ArrayBuffer };
    const W = opts.w ?? 400, H = opts.h ?? 500, px = new Uint8Array(W * H * 4).fill(255);
    const dot = (x: number, y: number) => { const p = (y * W + x) * 4; px[p] = px[p + 1] = px[p + 2] = 0; };
    for (let x = 5; x < W - 5; x++) { dot(x, 5); dot(x, H - 6); }
    for (const [text, y0] of codes) {
      let x = 40, dark = true;
      for (const d of widths(text)) { const w = Number(d) * 2; if (dark) for (let xx = x; xx < x + w; xx++) for (let y = y0; y < y0 + 40; y++) dot(xx, y); x += w; dark = !dark; }
    }
    if (opts.matrix) {
      let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
      for (let my = 0; my < 14; my++) for (let mx = 0; mx < 14; mx++) if (mx === 0 || my === 13 || (my === 0 && mx % 2 === 0) || (mx === 13 && my % 2 === 1) || rnd() < 0.45) for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) dot(20 + mx * 5 + x, 60 + my * 5 + y);
    }
    return `data:image/png;base64,${Buffer.from(UPNG.encode([px.buffer], W, H, 0)).toString("base64")}`;
  }

  it("reads Code 128 set C and set B, and finds the 2D code", async () => {
    const { scanLabelImage } = await import("./barcode-read");
    const { decodePng } = await import("./image-brand");
    const img = await courierPng([["24919710016203", 200], ["61041AP392196925018", 300]], { matrix: true, w: 600 });
    const d = decodePng(Buffer.from(img.split(",")[1], "base64"));
    const scan = scanLabelImage(d.rgba, d.width, d.height);
    expect(scan.codes.map((c) => c.text)).toEqual(["24919710016203", "61041AP392196925018"]);
    expect(scan.matrix).not.toBeNull();
    expect(scan.matrix!.w).toBeGreaterThanOrEqual(70);
  });

  it("Delhivery B2B, 2 cartons: Delhivery's 3 barcodes (2 cartons + document) on 3 Vishwaship labels, A4 · 4 per page", async () => {
    const sid = await ship({ mode: "B2B", provider: "delhivery_b2b", boxes: 2, pieces: ["24919710016181", "24919710016192"], awb: "323196600" });
    const imgs = await Promise.all(["24919710016181", "24919710016192", "24919710016203"].map((c) => courierPng([[c, 200]], { matrix: true })));
    carrierCalls.length = 0;
    carrierReply = [() => ({ ok: true, value: { images: imgs, formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "a4_4up");
    expect(r.skipped).toEqual([]);
    expect(carrierCalls[0]).toMatch(/:a4$/); // the courier's largest render reads best
    expect(r.labels).toBe(3);
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(1); // 3 labels on one A4 sheet
    expect([Math.round(pages[0].w), Math.round(pages[0].h)]).toEqual([595, 842]);
    const t = pages[0].text;
    // on 4 × 6 (one label per page) each barcode decodes on its own: carton 1, carton 2, document
    carrierReply = [() => ({ ok: true, value: { images: imgs, formatsAvailable: [] } })];
    const thermal = await pdfPages((await renderLabels(ORG, [sid], "thermal_4x6")).pdf!);
    expect(thermal.map((pg) => decodeBarcodes(pg))).toEqual([["24919710016181"], ["24919710016192"], ["24919710016203"]]);
    expect(thermal[2].text).toContain("MPS: Documents");
    expect(thermal[2].text).toContain("Not for a carton");
    expect(t).toContain("Master: 24919710016181");
    expect(t).toContain("MPS: Documents");
    expect(t).toContain("LRN: 323196600");
    expect(t).toContain("Box : 1/2"); expect(t).toContain("Box : 2/2");
    expect(t).not.toMatch(/PENVISH/);
  });

  it("Shipmozo AWB: one Vishwaship 4 × 6 label with both of Shipmozo's barcodes (AWB and its order id), no document", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: "22784714402661" });
    carrierReply = [async () => ({ ok: true, value: { images: [await courierPng([["22784714402661", 150], ["61041AP392196925018", 320]], { w: 812, h: 1218 })], formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.skipped).toEqual([]);
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(1);
    expect([Math.round(pages[0].w), Math.round(pages[0].h)]).toEqual([288, 432]);
    expect(decodeBarcodes(pages[0]).sort()).toEqual(["22784714402661", "61041AP392196925018"]);
    expect(pages[0].text).toContain("AWB: 22784714402661");
    expect(pages[0].text).not.toMatch(/SHIPMENT DOCUMENT|LRN/);
  });

  it("a long courier order id (Velocity/Ekart ord_…) never blocks the label: A4 · 4 per page, A4 · 2 per page and 4 × 6 all download", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: "VETP0135435220" });
    for (const fmt of ["a4_4up", "a4_2up", "thermal_4x6", "thermal_4x4"] as const) {
      carrierReply = [async () => ({ ok: true, value: { images: [await courierPng([["VETP0135435220", 150], ["ord_mxnsu7v3nenfzitdnicftf18", 320]], { w: 812, h: 1218 })], formatsAvailable: [] } })];
      const r = await renderLabels(ORG, [sid], fmt);
      expect(r.skipped, fmt).toEqual([]);
      const pages = await pdfPages(r.pdf!);
      expect(pages.length, fmt).toBeGreaterThan(0);
      expect(decodeBarcodes(pages[0]), fmt).toContain("VETP0135435220");
      expect(pages[0].text, fmt).toContain("ord_mxnsu7v3nenfzitdnicftf18");
    }
  });

  /** Shipmozo's file for a Delhivery B2B LR: ONE page with the master carton label and the "MPS: Documents" label,
   *  each barcode a small JPEG (2 px modules), the account name written one letter per Tj ("SHIPMOZO B2BC"). */
  async function shipmozoLrPdf(codes: string[]) {
    const sharp = (await import("sharp")).default;
    const { StandardFonts, PDFHexString, beginText, endText, setFontAndSize, moveText, showText, setTextMatrix } = await import("pdf-lib");
    const d = await PDFDocument.create(); const page = d.addPage([574.6, 821.8]);
    const font = await d.embedFont(StandardFonts.HelveticaBold);
    page.node.setFontDictionary(PDFName.of("F9"), font.ref);
    for (const [k, code] of codes.entries()) {
      const W = 244, H = 52, px = new Uint8Array(W * H * 3).fill(255);
      let x = 9, dark = true;
      for (const dgt of widths(code)) { const w = Number(dgt) * 2; if (dark) for (let xx = x; xx < x + w && xx < W; xx++) for (let y = 0; y < H; y++) px.fill(0, (y * W + xx) * 3, (y * W + xx) * 3 + 3); x += w; dark = !dark; }
      const jpg = await d.embedJpg(await sharp(Buffer.from(px), { raw: { width: W, height: H, channels: 3 } }).jpeg({ quality: 80 }).toBuffer());
      const top = 821.8 - k * 410;
      page.drawImage(jpg, { x: 360, y: top - 140, width: 207, height: 40 });
      page.drawText(`LRN: 323404758   Master: ${codes[0]}`, { x: 20, y: top - 40, size: 9, font });
      // "SHIPMOZO B2BC" letter by letter in one text block (routing box), then the return address line
      for (const [line, y] of [["SHIPMOZO\tB2BC", top - 200], ["SHIPMOZO\tB2BC,Arihant vihar khankhal", top - 380]] as const) {
        const ops = [beginText(), setFontAndSize("F9", 11), setTextMatrix(1, 0, 0, 1, 20, y)];
        for (const ch of line) { ops.push(showText(PDFHexString.of(Buffer.from(ch === "\t" ? " " : ch, "latin1").toString("hex"))), moveText(7, 0)); }
        ops.push(endText());
        page.pushOperators(...ops);
      }
    }
    return d.save();
  }

  it("Shipmozo-booked Delhivery B2B LR: one courier page with 2 JPEG barcodes → 2 Vishwaship labels (master + MPS: Documents), 4 × 6 and A4", async () => {
    const codes = ["25449515998716", "25449515998720"];
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: codes[0], boxes: 1 });
    await db.update(schema.shipments).set({ lrNumber: "323404758" }).where(eq(schema.shipments.id, sid));
    const pdf = await shipmozoLrPdf(codes);
    carrierReply = [() => ({ ok: true, value: { pdf, formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.notices.join()).not.toMatch(/courier's own label/);
    expect(r.labels).toBe(2);
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(2);
    expect(pages.map((p) => [Math.round(p.w), Math.round(p.h)])).toEqual([[288, 432], [288, 432]]);
    expect(pages.map((p) => decodeBarcodes(p))).toEqual([[codes[0]], [codes[1]]]);
    expect(pages[0].text).toContain("LRN: 323404758"); expect(pages[0].text).toContain("Box : 1/1");
    expect(pages[1].text).toContain("MPS: Documents"); expect(pages[1].text).toContain(`Master: ${codes[0]}`);
    for (const p of pages) expect(p.text).not.toMatch(/shipmozo/i);

    carrierReply = [() => ({ ok: true, value: { pdf, formatsAvailable: [] } })];
    const r4 = await renderLabels(ORG, [sid], "a4_4up");
    expect(r4.labels).toBe(2);
    const a4 = await pdfPages(r4.pdf!);
    expect(a4).toHaveLength(1); // both labels side by side on one sheet (the test reader cannot split bars on one row)
    for (const c of codes) expect(a4[0].text).toContain(c);
    expect(a4[0].text).not.toMatch(/shipmozo/i);
  });

  it("courier's own label for that LR: no logo stamped on it (another layout), SHIPMOZO B2BC → VISHWASHIP everywhere", async () => {
    const codes = ["25449515998731", "25449515998742"];
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: codes[0], boxes: 1 });
    await db.update(schema.shipments).set({ lrNumber: "323404759" }).where(eq(schema.shipments.id, sid));
    const pdf = await shipmozoLrPdf(codes);
    carrierReply = [() => ({ ok: true, value: { pdf, formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "original");
    const [p] = await pdfPages(r.pdf!);
    expect(p.text).not.toMatch(/shipmozo/i);
    expect(p.text.match(/VISHWASHIP/g)).toHaveLength(4);
    expect(p.text.replace(/\s/g, "")).toContain(",Arihantviharkhankhal"); // the rest of the address stays
    const images = p.ops.fnArray.filter((f: number) => f === p.OPS.paintImageXObject).length;
    expect(images).toBe(2); // only the courier's two barcode images: no logo drawn over them
  });

  it("a thermal label image with the AWB and an order-id barcode stays one label", async () => {
    const { labelsOnPage } = await import("./render");
    const c = (text: string) => ({ text, x0: 0, x1: 100, y0: 0, y1: 10 });
    expect(labelsOnPage([{ codes: [c("22784714402661"), c("61041AP392196925018")], matrix: null }])).toHaveLength(1);
    expect(labelsOnPage([{ codes: [c("22784714402661")], matrix: null }, { codes: [c("61041AP392196925018")], matrix: null }])).toHaveLength(1);
    expect(labelsOnPage([{ codes: [c("25449515998716")], matrix: null }, { codes: [], matrix: null }, { codes: [c("25449515998720")], matrix: null }])).toHaveLength(2);
  });

  it("Velocity: barcodes drawn as ICC-based images in its PDF are read, so its shipments get the Vishwaship labels (AWB as the main barcode)", async () => {
    const sid = await ship({ mode: "B2C", provider: "velocity", awb: "38539513011374" });
    const velocityPdf = async () => {
      const d = await PDFDocument.create(); const pg = d.addPage([298, 420]);
      const im = await d.embedPng(Buffer.from((await courierPng([["38539513011374", 20], ["ord_mxg107zmp37vat3ax2", 80]], { w: 700, h: 140 })).split(",")[1], "base64"));
      pg.drawImage(im, { x: 9, y: 200, width: 280, height: 56 });
      const re = await PDFDocument.load(await d.save());
      const icc = re.context.register(re.context.flateStream(new Uint8Array(8), { N: 3 }));
      for (const [, o] of re.context.enumerateIndirectObjects()) if (o instanceof PDFRawStream && String(o.dict.get(PDFName.of("Subtype"))) === "/Image" && String(o.dict.get(PDFName.of("ColorSpace"))) === "/DeviceRGB") o.dict.set(PDFName.of("ColorSpace"), re.context.obj([PDFName.of("ICCBased"), icc]));
      return re.save();
    };
    for (const f of ["full_4x6", "thermal_4x6", "full_a4_4up"] as const) {
      carrierReply = [async () => ({ ok: true, value: { pdf: await velocityPdf(), formatsAvailable: [] } })];
      const r = await renderLabels(ORG, [sid], f);
      expect(r.skipped).toEqual([]);
      expect(r.notices.join()).not.toMatch(/courier's own label/);
      expect(r.labels).toBe(1);
      const [p] = await pdfPages(r.pdf!);
      expect(p.text).toMatch(f === "thermal_4x6" ? /AWB: 38539513011374/ : /AWB# 38539513011374/);
      if (f !== "thermal_4x6") expect(p.text).toContain("Ship to:");
      expect(decodeBarcodes(p)).toEqual(expect.arrayContaining(["38539513011374", "ord_mxg107zmp37vat3ax2"]));
    }
  });

  it("7 boxes under one AWB (TCI Express LTL through Shipmozo), one courier label: 7 Vishwaship labels, Box 1/7 … 7/7, each with that AWB", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: "410000487046", boxes: 7 });
    await db.update(schema.shipments).set({ lrNumber: null, carrierName: "TCI Express", serviceName: "TCI Express LTL" }).where(eq(schema.shipments.id, sid));
    for (const [f, sheets] of [["thermal_4x6", 7], ["full_4x6", 7], ["a4_4up", 2], ["full_a4_4up", 2]] as const) {
      carrierReply = [async () => ({ ok: true, value: { images: [await courierPng([["410000487046", 150]], { w: 812, h: 1218 })], formatsAvailable: [] } })];
      const r = await renderLabels(ORG, [sid], f);
      expect(r.skipped).toEqual([]);
      expect(r.labels).toBe(7);
      expect(r.notices.join()).not.toMatch(/label file has/);
      const pages = await pdfPages(r.pdf!);
      expect(pages).toHaveLength(sheets);
      const all = pages.map((p) => p.text).join(" ");
      for (let i = 1; i <= 7; i++) expect(all).toMatch(new RegExp(`Box ?:? ${i}(/| of )7`));
      expect(all).not.toMatch(/SHIPMENT DOCUMENT/); // this courier makes no separate document label
      if (sheets === 7) for (const p of pages) expect(decodeBarcodes(p)).toContain("410000487046");
    }
  });

  /** Shipmozo's PDF for several boxes: per box its AWB barcode and the order id barcode, two labels on a page. */
  async function shipmozoBoxPdf(codes: string[], orderId = "67811AP278198535071") {
    const d = await PDFDocument.create();
    const strip = async (c: string) => d.embedPng(Buffer.from((await courierPng([[c, 20]], { w: 700, h: 80 })).split(",")[1], "base64"));
    const oid = await strip(orderId);
    for (let i = 0; i < codes.length; i += 2) {
      const pg = d.addPage([595, 842]);
      for (const [k, c] of codes.slice(i, i + 2).entries()) { pg.drawImage(await strip(c), { x: 10 + k * 290, y: 500, width: 270, height: 30 }); pg.drawImage(oid, { x: 10 + k * 290, y: 200, width: 270, height: 30 }); }
    }
    return d.save();
  }

  it("Shipmozo MPS, several boxes: every box carries ITS OWN AWB as in Shipmozo's file, never the master on all (22784715049564, 2026-12-31)", async () => {
    for (const codes of [["22784715049553", "22784715049564"], ["22784715049601", "22784715049612", "22784715049623"], ["22784715049704", "22784715049715", "22784715049726", "22784715049737"]]) {
      const master = codes.at(-1)!;
      const sid = await ship({ mode: "B2B", provider: "shipmozo_plus", awb: master, boxes: codes.length });
      await db.update(schema.shipments).set({ lrNumber: null, serviceName: "Delhivery Heavy MPS." }).where(eq(schema.shipments.id, sid));
      for (const f of ["thermal_4x6", "full_4x6"] as const) {
        carrierReply = [async () => ({ ok: true, value: { images: [`data:application/pdf;base64,${Buffer.from(await shipmozoBoxPdf(codes)).toString("base64")}`], formatsAvailable: [] } })];
        const r = await renderLabels(ORG, [sid], f);
        expect(r.skipped).toEqual([]); expect(r.labels).toBe(codes.length);
        const pages = await pdfPages(r.pdf!);
        expect(pages.map((p) => decodeBarcodes(p).find((c) => /^\d{14}$/.test(c)))).toEqual(codes);
        pages.forEach((p, i) => { expect(p.text).toMatch(new RegExp(`AWB[:#] ${codes[i]}`)); expect(p.text).toMatch(new RegExp(`Master(?: AWB)?: ${master}`)); expect(p.text).toMatch(new RegExp(`Box ?:? ${i + 1}(/| of )${codes.length}`)); });
      }
      for (const f of ["a4_4up", "full_a4_4up"] as const) {
        carrierReply = [async () => ({ ok: true, value: { pdf: await shipmozoBoxPdf(codes), formatsAvailable: [] } })];
        const all = (await pdfPages((await renderLabels(ORG, [sid], f)).pdf!)).map((p) => p.text).join(" ");
        for (const c of codes) expect(all).toContain(c);
      }
    }
  });

  it("Ekart B2B: each box's own packet number, drawn as bars, not as an image (2021328325, 2026-12-31)", async () => {
    const d = await PDFDocument.create();
    // the bars exactly as in Ekart's file for box 1 (x:width, three empty ones at the end)
    const real = "0:1.6 2.4:0.8 4.8:2.4 8.8:1.6 12:0.8 14.4:2.4 17.6:1.6 20:2.4 24:0.8 26.4:1.6 30.4:1.6 32.8:1.6 35.2:0.8 36.8:3.2 41.6:0.8 44:2.4 48:0.8 49.6:1.6 52.8:1.6 55.2:1.6 58.4:1.6 61.6:1.6 64.8:1.6 67.2:1.6 70.4:0.8 72.8:1.6 76:0.8 79.2:1.6 83.2:2.4 86.4:0.8 88:1.6 89.6:0 89.6:0 89.6:0"
      .split(" ").map((b) => `${b.split(":")[0]} 0 ${b.split(":")[1]} 24 re\n`).join("") + "f\n";
    const form = (code: string) => { let x = 0, dark = true, ops = ""; for (const w of [...widths(code)].map(Number)) { if (dark) ops += `${(x * 0.8).toFixed(1)} 0 ${(w * 0.8).toFixed(1)} 24 re\n`; x += w; dark = !dark; } return d.context.register(d.context.flateStream(code.endsWith("50001") ? real : ops + "f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, x, 24] })); };
    for (const box of ["20213283250001", "20213283250002"]) {
      const pg = d.addPage([288, 432]);
      pg.node.setXObject(PDFName.of("Xf1"), form(box)); pg.node.setXObject(PDFName.of("Xf2"), form("2021328325"));
      const c = d.context.register(d.context.flateStream("q 1 0 0 1 20 300 cm /Xf1 Do Q q 1 0 0 1 20 100 cm /Xf2 Do Q"));
      pg.node.set(PDFName.of("Contents"), c);
    }
    const pdf = await d.save();
    const sid = await ship({ mode: "B2B", provider: "shipmozo_plus", awb: "2021328325", boxes: 2 });
    await db.update(schema.shipments).set({ lrNumber: null, carrierName: "Ekart", serviceName: "Ekart B2B" }).where(eq(schema.shipments.id, sid));
    carrierReply = [async () => ({ ok: true, value: { pdf, formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.notices.join()).not.toMatch(/courier's own label/);
    const pages = await pdfPages(r.pdf!);
    expect(pages.map((p) => decodeBarcodes(p)[0])).toEqual(["20213283250001", "20213283250002"]);
    pages.forEach((p, i) => { expect(p.text).toContain("AWB: 2021328325"); expect(p.text).toMatch(new RegExp(`Box ?: ${i + 1}/2`)); });
  });

  it("an MPS order the courier booked as ONE box (22784714946653): no label, and it says to cancel and book again", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo_plus", awb: "22784714946653", boxes: 2 });
    await db.update(schema.shipments).set({ lrNumber: null, serviceName: "Delhivery Heavy MPS." }).where(eq(schema.shipments.id, sid));
    carrierReply = [async () => ({ ok: true, value: { pdf: await shipmozoBoxPdf(["22784714946653"]), formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.labels).toBe(0); expect(r.skipped[0]).toMatchObject({ retryable: false, reason: expect.stringMatching(/only 1 box in this booking.*order has 2/) });
  });

  it("one docket number and a one-label PDF for 7 boxes (TCI): 7 labels with that number", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: "410000487123", boxes: 7 });
    await db.update(schema.shipments).set({ lrNumber: null, carrierName: "TCI Express", serviceName: "TCI Express LTL" }).where(eq(schema.shipments.id, sid));
    carrierReply = [async () => ({ ok: true, value: { pdf: await shipmozoBoxPdf(["410000487123"]), formatsAvailable: [] } })];
    const pages = await pdfPages((await renderLabels(ORG, [sid], "thermal_4x6")).pdf!);
    expect(pages.map((p) => decodeBarcodes(p)[0])).toEqual(Array(7).fill("410000487123"));
  });

  it("Shipmozo MPS, several boxes, only the master label came: no label with a wrong barcode, asked to try again", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: "22784715049800", boxes: 2 });
    await db.update(schema.shipments).set({ lrNumber: null, serviceName: "Delhivery Surface 10kg MPS" }).where(eq(schema.shipments.id, sid));
    carrierReply = [async () => ({ ok: true, value: { images: [await courierPng([["22784715049800", 150]], { w: 812, h: 1218 })], formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.labels).toBe(0); expect(r.skipped[0]).toMatchObject({ retryable: true });
  });

  it("every other courier with several boxes: each box carries its own waybill, never one number on all when the boxes have their own", async () => {
    const own = ["4400123456", "4400123457", "4400123458"]; let lr = "", k = 500999340800;
    const main = async (sid: string) => { const r = await renderLabels(ORG, [sid], "thermal_4x6"); return { r, codes: r.pdf ? (await pdfPages(r.pdf)).map((p) => decodeBarcodes(p)[0]) : [] }; };
    for (const provider of ["shypfy", "quickpost_b2b"]) {
      // a label per box that shows the shared number first and the box's own waybill second
      lr = String(k++);
      let sid = await ship({ mode: "B2B", provider, awb: lr, boxes: 3, pieces: own });
      carrierReply = [async () => ({ ok: true, value: { images: await Promise.all(own.map((c) => courierPng([[lr, 60], [c, 500]], { w: 812, h: 1218 }))), formatsAvailable: [] } })];
      let x = await main(sid);
      expect(x.r.skipped).toEqual([]); expect(x.codes).toEqual(own);
      // one label only: the waybills that came with the booking
      const one = [async () => ({ ok: true as const, value: { images: [await courierPng([[lr, 150]], { w: 812, h: 1218 })], formatsAvailable: [] } })];
      lr = String(k++);
      sid = await ship({ mode: "B2B", provider, awb: lr, boxes: 3, pieces: own });
      carrierReply = [...one]; x = await main(sid);
      expect(x.codes).toEqual(own);
      // one label and not every box's waybill: no label rather than a wrong one
      lr = String(k++);
      sid = await ship({ mode: "B2B", provider, awb: lr, boxes: 3, pieces: own.slice(0, 2) });
      carrierReply = [...one]; x = await main(sid);
      expect(x.r.labels).toBe(0); expect(x.r.skipped[0]).toMatchObject({ retryable: true });
    }
  });

  it("which barcode belongs to which box: own numbers, one docket number, docket + package numbers, and never a guess", async () => {
    const { boxCodes } = await import("./box-codes");
    const o = "61041AP583950092554";
    expect(boxCodes(["1003", o, "1007", o], 2, "1007")).toEqual([["1003"], ["1007"]]);
    expect(boxCodes(["500", o, "500", o, "500", o], 3, "500")).toEqual([["500"], ["500"], ["500"]]);
    expect(boxCodes(["500", "81", "500", "82"], 2, "500")).toEqual([["81", "500"], ["82", "500"]]);
    expect(boxCodes(["1003", o], 2, "1003")).toBeNull(); // fewer labels than boxes
    expect(boxCodes(["1003", "1003", "1007"], 3, "1007")).toBeNull();
    // no barcode of the docket itself (XpressBees LTL), or beside each box's own (Ekart B2B)
    expect(boxCodes(["MPS53296250001524", "MPS53296250001525"], 2, "953296260500742")).toEqual([["MPS53296250001524"], ["MPS53296250001525"]]);
    expect(boxCodes(["20213283250001", "2021328325", "20213283250002", "2021328325"], 2, "2021328325")).toEqual([["20213283250001", "2021328325"], ["20213283250002", "2021328325"]]);
    expect(boxCodes(["22784715049564", "KAN/PIN-561206"], 2, "22784715049564")).toBeNull(); // one label: its AWB and a routing code
  });

  it("7 boxes, courier barcode unreadable: still 7 Vishwaship labels from the booking, each with the AWB", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: "410000487099", boxes: 7 });
    await db.update(schema.shipments).set({ lrNumber: null }).where(eq(schema.shipments.id, sid));
    for (const f of ["thermal_4x6", "full_4x6"] as const) {
      carrierReply = [async () => ({ ok: true, value: { images: [await courierPng([])], formatsAvailable: [] } })];
      const r = await renderLabels(ORG, [sid], f);
      expect(r.skipped).toEqual([]);
      expect(r.labels).toBe(7);
      const pages = await pdfPages(r.pdf!);
      expect(pages).toHaveLength(7);
      for (const p of pages) expect(decodeBarcodes(p)).toContain("410000487099");
    }
  });

  it("the courier's file covers fewer boxes than booked (3 labels for 5 boxes): the 3 are printed as they are and a notice says so", async () => {
    const sid = await ship({ mode: "B2B", provider: "shipmozo", awb: "410000487055", boxes: 5 });
    await db.update(schema.shipments).set({ lrNumber: null }).where(eq(schema.shipments.id, sid));
    carrierReply = [async () => ({ ok: true, value: { images: await Promise.all(["410000487055", "410000487056", "410000487057"].map((c) => courierPng([[c, 150]]))), formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.labels).toBe(3);
    expect(r.notices.join()).toMatch(/3 label\(s\) for 5 boxes/);
  });

  it("single-AWB booking whose courier barcode cannot be read: the Vishwaship label is drawn from the booking (its own AWB), never the courier's label", async () => {
    const sid = await ship({ mode: "B2C", provider: "velocity", awb: "38539513011399" });
    for (const f of ["thermal_4x6", "a4_4up", "full_4x6", "full_a4_4up"] as const) {
      carrierReply = [async () => ({ ok: true, value: { images: [await courierPng([])], formatsAvailable: [] } })];
      const r = await renderLabels(ORG, [sid], f);
      expect(r.skipped).toEqual([]);
      expect(r.labels).toBe(1);
      expect(r.notices.join()).not.toMatch(/courier's own label/);
      const pages = await pdfPages(r.pdf!);
      expect(pages).toHaveLength(1);
      expect(pages[0].text).toMatch(/AWB[:#] 38539513011399/);
      expect(decodeBarcodes(pages[0])).toContain("38539513011399"); // the AWB the courier assigned: nothing to mismatch
    }
  });

  it("an LR booking (carton waybills) whose barcodes cannot be read is never guessed: it gets the courier's own label, with a notice", async () => {
    const sid = await ship({ mode: "B2B", provider: "delhivery_b2b" });
    carrierReply = [async () => ({ ok: true, value: { images: [await courierPng([])], formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect(r.labels).toBe(0);
    expect(await pdfPages(r.pdf!)).toHaveLength(1); // the courier's page
    expect(r.notices.join()).toMatch(/courier's own label is included/);
  });

  it("Fship's label link does not open: the Vishwaship label is drawn with the AWB Fship gave", async () => {
    const sid = await ship({ mode: "B2C", provider: "fship", awb: "FSPP0004462070" });
    carrierReply = [];
    const r = await renderLabels(ORG, [sid], "thermal_4x6");
    expect([r.labels, r.skipped]).toEqual([1, []]);
    expect(await pdfPages(r.pdf!)).toHaveLength(1);
  });

  it("the normal and Full details labels each come in two sizes (A4 · 4 per page, thermal 4 × 6), plus the courier's own label; older choices map to them", async () => {
    const { labelFormatsFor, normalizeLabelFormat } = await import("./formats");
    expect(labelFormatsFor("delhivery_b2b").map((x) => x.key)).toEqual(["a4_4up", "thermal_4x6", "full_a4_4up", "full_4x6", "original"]);
    expect(labelFormatsFor("demo").map((x) => x.key)).toEqual(["a4_4up", "thermal_4x6", "full_a4_4up", "full_4x6"]);
    expect(labelFormatsFor("delhivery_b2c", { customer: true }).map((x) => x.key)).toEqual(["a4_4up", "thermal_4x6", "full_a4_4up", "full_4x6"]);
    expect(["full_a4_4up", "full_4x6"].map(normalizeLabelFormat)).toEqual(["full_a4_4up", "full_4x6"]);
    expect(["a4_fit", "a4_2up", "a4_doc"].map(normalizeLabelFormat)).toEqual(["a4_4up", "a4_4up", "a4_4up"]);
    expect(["thermal_3x4", "thermal_38x100"].map(normalizeLabelFormat)).toEqual(["thermal_4x6", "thermal_4x6"]);
    expect(normalizeLabelFormat("original")).toBe("original");
  });
});

describe("Full details label", { timeout: 30_000 }, () => {
  const save = async (name: string, pdf: Uint8Array) => { if (process.env.LABEL_OUT) (await import("node:fs")).writeFileSync(`${process.env.LABEL_OUT}/${name}.pdf`, pdf); };

  it("thermal 4 × 6: one page per label with seller, product table, pickup address and scannable AWB + order barcodes", async () => {
    const sid = await ship({ mode: "B2C", provider: "bluedart", pay: "cod" });
    const r = await renderLabels(ORG, [sid], "full_4x6");
    if (!r.pdf) throw new Error(r.skipped.map((x) => x.reason).join());
    await save("full_4x6", r.pdf);
    const [p] = await pdfPages(r.pdf);
    expect(p.w).toBeCloseTo(101.6 * PT, 1); expect(p.h).toBeCloseTo(152.4 * PT, 1);
    for (const t of ["Ship to:", "SHREE BALAJI TRADERS PVT LTD", "PIN - 110024", "MOB: 9123456780", "Seller: PENVISH BATH FITTINGS LLP", "Product Name", "Steel Almirah", "Office Chair", "Pickup / Return Address:", "MAIN GODOWN", "Invoice Value:", "COD"]) expect(p.text).toContain(t);
    expect(p.text).toContain("25,000.00"); // unit price
    expect(p.text).toContain("Collect on delivery:"); expect(p.text).toContain("Rs. 1,234.56"); // this label prints the COD amount
    const [normal] = await pdfPages((await renderLabels(ORG, [sid], "thermal_4x6")).pdf!);
    expect(normal.text).not.toContain("1,234.56"); // the normal label still never does
    const codes = decodeBarcodes(p);
    expect(codes).toContain((await db.select().from(schema.shipments).where(eq(schema.shipments.id, sid)))[0].awb);
    expect(codes).toContain(`VS-L${sid.slice(1)}`);
  });

  it("A4: up to 4 labels on one sheet, a single label alone on its sheet", async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) ids.push(await ship({ mode: "B2C", provider: "bluedart" }));
    const r = await renderLabels(ORG, ids, "full_a4_4up");
    if (!r.pdf) throw new Error(r.skipped.map((x) => x.reason).join());
    await save("full_a4_4up", r.pdf);
    const pages = await pdfPages(r.pdf);
    expect(pages).toHaveLength(2);
    expect(pages[0].w).toBeCloseTo(210 * PT, 1);
    const slot = (p: typeof pages[number]) => p.items.filter((i) => /^Ship to:/.test(i.str)).map((i) => [i.transform[4] < p.w / 2 ? "L" : "R", i.transform[5] > p.h / 2 ? "T" : "B"].join(""));
    expect(slot(pages[0])).toEqual(["LT", "RT", "LB", "RB"]);
    expect(slot(pages[1])).toEqual(["LT"]);
    expect(pages[0].text).not.toContain("Collect on delivery"); // prepaid: nothing to collect
    // printer-safe margin: nothing within 5 mm of the sheet edge
    for (const p of pages) for (const it of p.items) { expect(it.transform[4]).toBeGreaterThan(5 * PT); expect(it.transform[5]).toBeGreaterThan(5 * PT); }
    expect(decodeBarcodes(pages[1]).filter((c) => /^2200/.test(c))).toHaveLength(1);
    expect(r.skipped).toEqual([]);
  });

  it("a real order number (VS + 10 digits) prints as a scannable barcode on A4 and on 4 × 6", async () => {
    const sid = await ship({ mode: "B2C", provider: "bluedart" });
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, sid));
    for (const no of ["VS4777728158", "VS477772815", "BLOO1025", "12345678A9876"]) {
      await db.update(schema.orders).set({ orderNumber: no }).where(eq(schema.orders.id, s.orderId));
      for (const f of ["full_a4_4up", "full_4x6"] as const) {
        const r = await renderLabels(ORG, [sid], f);
        if (no === "VS4777728158") await save(`order_barcode_${f}`, r.pdf!);
        expect(decodeBarcodes((await pdfPages(r.pdf!))[0]).sort(), `${no} ${f}`).toEqual([s.awb!, no].sort());
      }
    }
  });

  it("a very long address still prints (smaller), and the customer's own logo / brand name leads the header", async () => {
    await db.insert(schema.orgSettings).values({ orgId: OTHER, key: "label_settings", value: { showLogo: true, brandMode: "text", brandText: "Manmaya Handcraft", logoSize: "l" } });
    const sid = await ship({ org: OTHER, mode: "B2C", provider: "bluedart", address: LONG_ADDR });
    for (const f of ["full_4x6", "full_a4_4up"] as const) {
      const r = await renderLabels(OTHER, [sid], f);
      if (!r.pdf) throw new Error(r.skipped.map((x) => x.reason).join());
      await save(`${f}_brand`, r.pdf);
      const [p] = await pdfPages(r.pdf);
      expect(p.text).toMatch(/MANMAYA\s+HANDCRAFT/);
      expect(p.text).toContain("Gate Number Seven");
    }
  });

  it("the B2B shipment document keeps its own layout; carton labels use the Full details layout", async () => {
    const sid = await ship({ pieces: ["22007777000001", "22007777000002"], boxes: 2 });
    const r = await renderLabels(ORG, [sid], "full_4x6");
    if (!r.pdf) throw new Error(r.skipped.map((x) => x.reason).join());
    await save("full_4x6_b2b", r.pdf);
    const pages = await pdfPages(r.pdf);
    expect(pages).toHaveLength(3);
    expect(pages[0].text).toContain("Box 1 of 2");
    expect(decodeBarcodes(pages[1])).toContain("22007777000002");
    expect(pages[2].text).toMatch(/DOCUMENT/);
  });
});

describe("courier-service-provider account (AK Superfast): Seller = the shipment's pickup location, last block = Courier Service Provider", { timeout: 60_000 }, () => {
  const AK = "org_mxf45tu9ucxd20e1yckeaqdt";
  const save = async (name: string, pdf: Uint8Array) => { if (process.env.LABEL_OUT) (await import("node:fs")).writeFileSync(`${process.env.LABEL_OUT}/${name}.pdf`, pdf); };
  const MAIN = { label: "AK Superfast Main Office", contactName: "Ravi", line1: "Birpara Lanka Road, Near Mahabir Mandir", city: "Alipurduar", state: "West Bengal", pincode: "735204", mobile: "7872733335" };
  const SECOND = { label: "Sanskrit Butique Nepali School Birpara", contactName: "Anil", line1: "Birpara Hospital Para, Thana Opposite", city: "Jalpaiguri", state: "West Bengal", pincode: "735205", mobile: "8967490553" };
  /** A B2C shipment of the AK account booked from the given pickup location. */
  async function akShip(pickup: typeof MAIN, warehouseId: string) {
    const sid = await ship({ org: AK, mode: "B2C", provider: "bluedart" });
    await db.update(schema.orders).set({ pickupSnapshot: pickup, warehouseId }).where(eq(schema.orders.id, `o${sid.slice(1)}`));
    return sid;
  }
  beforeAll(async () => {
    await db.insert(schema.orgs).values({ id: AK, name: "AK", businessName: "AK Superfast Courier Service" });
    await db.insert(schema.warehouses).values([
      { id: "wh_ak_main", orgId: AK, ...MAIN, code: "A1", isDefault: true },
      { id: "wh_ak_2", orgId: AK, ...SECOND, code: "A2", isDefault: false },
    ]);
  });

  it("the override is scoped to that one account ID", async () => {
    const { COURIER_PROVIDER_LABEL_ORGS } = await import("./account-overrides");
    expect([...COURIER_PROVIDER_LABEL_ORGS]).toEqual([AK]);
  });

  it("booked from a secondary warehouse: Seller shows that warehouse, Courier Service Provider shows the account + its default warehouse", async () => {
    const sid = await akShip(SECOND, "wh_ak_2");
    for (const f of ["full_4x6", "full_a4_4up"] as const) {
      const r = await renderLabels(AK, [sid], f);
      if (!r.pdf) throw new Error(r.skipped.map((x) => x.reason).join());
      await save(`ak_second_${f}`, r.pdf);
      const [p] = await pdfPages(r.pdf);
      const yOf = (re: RegExp) => p.items.find((i) => re.test(i.str))!.transform[5];
      const flat = p.text.replace(/\s+/g, " "); // long lines wrap inside their block
      expect(flat).toContain("Seller: SANSKRIT BUTIQUE NEPALI SCHOOL BIRPARA");
      expect(flat).toContain("Birpara Hospital Para, Thana Opposite, Jalpaiguri, West Bengal, 735205");
      expect(p.text).toContain("MOBILE NO: 8967490553");
      expect(p.text).toContain("Courier Service Provider:");
      expect(p.text).not.toContain("Pickup / Return Address:");
      expect(p.text).toContain("AK SUPERFAST COURIER SERVICE");
      expect(flat).toContain("Birpara Lanka Road, Near Mahabir Mandir, Alipurduar, West Bengal, 735204");
      expect(p.text).toContain("MOBILE: 7872733335");
      // each address in its own block: the secondary one above the provider heading, the default one below it
      expect(yOf(/Birpara Hospital Para/)).toBeGreaterThan(yOf(/^Courier Service Provider:/));
      expect(yOf(/Birpara Lanka Road/)).toBeLessThan(yOf(/^Courier Service Provider:/));
    }
  });

  it("booked from the default warehouse: both blocks show that address — the warehouse name under Seller, the account name under Courier Service Provider", async () => {
    const sid = await akShip(MAIN, "wh_ak_main");
    const r = await renderLabels(AK, [sid], "full_4x6");
    await save("ak_default_full_4x6", r.pdf!);
    const [p] = await pdfPages(r.pdf!);
    expect(p.text).toContain("Seller: AK SUPERFAST MAIN OFFICE");
    expect(p.text).toContain("MOBILE NO: 7872733335");
    expect(p.text).toContain("Courier Service Provider:");
    expect(p.text).toContain("AK SUPERFAST COURIER SERVICE");
    expect(p.items.filter((i) => /Birpara Lanka Road/.test(i.str))).toHaveLength(2);
  });

  it("barcodes and AWB are exactly what the same shipment prints without the override; only the two blocks differ", async () => {
    const { COURIER_PROVIDER_LABEL_ORGS } = await import("./account-overrides");
    const sid = await akShip(SECOND, "wh_ak_2");
    const bars = (p: Awaited<ReturnType<typeof pdfPages>>[number]) => {
      const out: string[] = []; const { fnArray, argsArray } = p.ops;
      for (let i = 0; i < fnArray.length; i++) if (fnArray[i] === p.OPS.constructPath) { const mm = Array.from(argsArray[i][2] as ArrayLike<number>); if (mm.length === 4 && mm[3] - mm[1] > 10 && mm[2] - mm[0] < 6) out.push(mm.map((v) => v.toFixed(2)).join(",")); }
      return out;
    };
    for (const f of ["full_4x6", "full_a4_4up"] as const) {
      const [withIt] = await pdfPages((await renderLabels(AK, [sid], f)).pdf!);
      COURIER_PROVIDER_LABEL_ORGS.delete(AK);
      let without: typeof withIt;
      try { [without] = await pdfPages((await renderLabels(AK, [sid], f)).pdf!); } finally { COURIER_PROVIDER_LABEL_ORGS.add(AK); }
      expect(without.text).toContain("Pickup / Return Address:");
      expect(decodeBarcodes(withIt)).toEqual(decodeBarcodes(without));
      expect(decodeBarcodes(withIt).length).toBeGreaterThanOrEqual(2); // AWB + order number
      expect(bars(withIt)).toEqual(bars(without)); // every bar: same size, same place
      const awb = (p: typeof withIt) => p.items.find((i) => /^AWB# /.test(i.str))!;
      expect(awb(withIt).str).toBe(awb(without).str);
      expect(awb(withIt).transform).toEqual(awb(without).transform);
      // nothing else moved: all text outside the two blocks is identical
      // (the weight / box cell next to Ship to is the one other part that differs: AK labels print each box's size and weight)
      const boxCell = /^(Date:|Weight:|Box \d+ of \d+|Box wt:|Charged wt:|[\d.]+ x [\d.]+ x [\d.]+ cm$|B2C \|)|^$/;
      const rest = (p: typeof withIt) => { const top = p.items.find((i) => /^Seller:/.test(i.str))!.transform[5]; return p.items.filter((i) => i.transform[5] > top + 2 && !boxCell.test(i.str)).map((i) => `${i.str}@${i.transform[4].toFixed(1)},${i.transform[5].toFixed(1)}`); };
      expect(rest(withIt)).toEqual(rest(without));
    }
  });

  it("each box's label prints that box's size (cm) and weight: one box, and two boxes of different sizes", async () => {
    const one = await akShip(SECOND, "wh_ak_2");
    for (const f of ["full_4x6", "full_a4_4up"] as const) {
      const [p] = await pdfPages((await renderLabels(AK, [one], f)).pdf!);
      expect(p.text).toContain("Box 1 of 1");
      expect(p.text).toContain("50 x 40 x 40 cm");
      expect(p.text).toContain("Box wt: 20.00 kg");
    }
    const two = await akShip(SECOND, "wh_ak_2");
    const oid = `o${two.slice(1)}`;
    await db.delete(schema.packages).where(eq(schema.packages.orderId, oid));
    await db.insert(schema.packages).values([
      { id: `${oid}_a`, orderId: oid, count: 1, lengthMm: 350, breadthMm: 300, heightMm: 100, actualWeightGrams: 2_000 },
      { id: `${oid}_b`, orderId: oid, count: 1, lengthMm: 255, breadthMm: 220, heightMm: 125, actualWeightGrams: 1_500 },
    ]);
    const r = await renderLabels(AK, [two], "full_4x6");
    await save("ak_two_boxes_full_4x6", r.pdf!);
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(2);
    const sizes = pages.map((p) => p.text.match(/[\d.]+ x [\d.]+ x [\d.]+ cm/)?.[0]).sort();
    expect(sizes).toEqual(["25.5 x 22 x 12.5 cm", "35 x 30 x 10 cm"]);
    expect(pages[0].text).toContain("Box 1 of 2");
    expect(pages[1].text).toContain("Box 2 of 2");
    expect(pages.map((p) => p.text.match(/Box wt: [\d.]+ kg/)?.[0]).sort()).toEqual(["Box wt: 1.50 kg", "Box wt: 2.00 kg"]);
  });

  it("the receiver's alternate number prints under MOB on the AK label only; no line when there is none", async () => {
    const ak = await akShip(SECOND, "wh_ak_2");
    const other = await ship({ mode: "B2C", provider: "bluedart" });
    for (const sid of [ak, other]) {
      const oid = `o${sid.slice(1)}`;
      const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, oid));
      await db.update(schema.orders).set({ consignee: { ...(o.consignee as object), altMobile: "9988776655" } }).where(eq(schema.orders.id, oid));
    }
    const [akPage] = await pdfPages((await renderLabels(AK, [ak], "full_4x6")).pdf!);
    expect(akPage.text).toContain("ALT MOB: 9988776655");
    const yOf = (re: RegExp) => akPage.items.find((i) => re.test(i.str))!.transform[5];
    expect(yOf(/^ALT MOB:/)).toBeLessThan(yOf(/^MOB: /));
    const [otherPage] = await pdfPages((await renderLabels(null, [other], "full_4x6")).pdf!);
    expect(otherPage.text).not.toContain("ALT MOB");
    const [plain] = await pdfPages((await renderLabels(AK, [await akShip(SECOND, "wh_ak_2")], "full_4x6")).pdf!);
    expect(plain.text).not.toContain("ALT MOB");
  });

  it("another account keeps Seller + Pickup / Return Address — also in one bulk download with an AK shipment; the normal label is unchanged for AK", async () => {
    const ak = await akShip(SECOND, "wh_ak_2");
    const other = await ship({ mode: "B2C", provider: "bluedart" });
    const r = await renderLabels(null, [ak, other], "full_4x6"); // Admin bulk: both accounts in one file
    await save("ak_bulk_full_4x6", r.pdf!);
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(2);
    expect(pages[0].text).toContain("Courier Service Provider:");
    expect(pages[1].text).toContain("Seller: PENVISH BATH FITTINGS LLP");
    expect(pages[1].text).toContain("Pickup / Return Address:");
    expect(pages[1].text).not.toContain("Courier Service Provider");
    expect(pages[1].text).not.toContain("Box wt:"); // box size / weight lines are for AK only
    const sheet = await pdfPages((await renderLabels(null, [ak, other], "full_a4_4up")).pdf!);
    expect(sheet).toHaveLength(1);
    expect(sheet[0].items.filter((i) => i.str === "Courier Service Provider:")).toHaveLength(1);
    expect(sheet[0].items.filter((i) => i.str === "Pickup / Return Address:")).toHaveLength(1);
    for (const f of ["thermal_4x6", "a4_4up"] as const) expect((await pdfPages((await renderLabels(AK, [ak], f)).pdf!))[0].text).not.toContain("Courier Service Provider");
  });

  it("no default warehouse on file: the account name alone — never another address in its place", async () => {
    const sid = await akShip(SECOND, "wh_ak_2");
    await db.update(schema.warehouses).set({ isDefault: false }).where(eq(schema.warehouses.id, "wh_ak_main"));
    try {
      const r = await renderLabels(AK, [sid], "full_4x6");
      expect(r.skipped).toEqual([]);
      const [p] = await pdfPages(r.pdf!);
      const head = p.items.find((i) => i.str === "Courier Service Provider:")!.transform[5];
      expect(p.items.filter((i) => i.transform[5] < head - 1 && !/Shipping Partner|Terms|T&C|declared|tampered|dangerous/.test(i.str) && i.str.trim()).map((i) => i.str)).toEqual(["AK SUPERFAST COURIER SERVICE"]);
    } finally { await db.update(schema.warehouses).set({ isDefault: true }).where(eq(schema.warehouses.id, "wh_ak_main")); }
  });
});

describe("our account's name / logo on the courier's label becomes Vishwaship's", { timeout: 20_000 }, () => {
  it("Delhivery B2B: every PENVISH B2B (cell and return address) is covered and VISHWASHIP written there", async () => {
    const { replaceBrandText } = await import("./brand-text");
    const { StandardFonts } = await import("pdf-lib");
    const d = await PDFDocument.create(); const p = d.addPage([288, 432]); const font = await d.embedFont(StandardFonts.HelveticaBold);
    p.drawText("PENVISH B2B", { x: 150, y: 300, size: 8, font });
    p.drawText("PENVISH B2B,Arihant vihar khankhal", { x: 10, y: 100, size: 6, font });
    p.drawText("24919710016181", { x: 10, y: 200, size: 8, font });
    const label = await PDFDocument.load(await d.save()); // as a courier's file arrives
    expect(await replaceBrandText(label, "delhivery_b2c")).toBe(0); // only where the account name is known
    expect(await replaceBrandText(label, "delhivery_b2b")).toBe(2);
    const [pg] = await pdfPages(await label.save());
    expect(pg.text).not.toContain("PENVISH"); // gone from the PDF, not only hidden
    const at = (s: string) => pg.items.filter((i) => i.str.includes(s)).map((i) => [Math.round(i.transform[4]), Math.round(i.transform[5])]);
    expect(at("VISHWASHIP")).toEqual([[150, 300], [10, 100]]); // in the same places
    expect(pg.text).toContain(",Arihant vihar khankhal");
    expect(pg.text).toContain("24919710016181"); // everything else is untouched
  });
  it("Shipmozo: the logo box is covered, clear of barcodes, address and border (measured on a real label)", async () => {
    const { coverBranding, BRAND_COVER } = await import("./cover");
    const d = await PDFDocument.create(); d.addPage([288, 432]);
    expect(await coverBranding(d, "delhivery_b2c")).toBe(0);
    expect(await coverBranding(d, "shipmozo")).toBe(1);
    for (const r of BRAND_COVER.shipmozo) {
      expect(r.y + r.h).toBeLessThan(0.326); expect(r.x).toBeGreaterThan(0.57); expect(r.x + r.w).toBeLessThan(0.97);
      expect(r.x <= 0.604 && r.y <= 0.12 && r.x + r.w >= 0.959 && r.y + r.h >= 0.176).toBe(true);
    }
  });
});

describe("courier label images: true size, our account name replaced", { timeout: 30_000 }, () => {
  const CLIENT = [
    "#####..#####..##..####...####..####..#...##....#####...###..#####.",
    "##..##.##.....##..##.#...####.##..##.#...##....##..##.##.##.#..##.",
    "##..##.#......###.##.##..#.##.##.....##..##....#...##....##.#...#.",
    "##..##.#......#.#.##.##.##.##.####...######....#####....##..#####.",
    "#####..#####..#.####..#.##.##...####.##..##....##..##..###..#...##",
    "##.....##.....#..###..###..##.....##.#...##....#...##..##...#...##",
    "##.....##.....#..###..###..##.##..##.#...##....##..##.##....#...##",
    "##.....######.#..###...##..##..####..#...##....#####..#####.#####."];
  async function png(w: number, h: number, draw: Array<[string[], number, number]> = []) {
    const UPNG = (await import("@pdf-lib/upng")).default as unknown as { encode: (a: ArrayBuffer[], w: number, h: number, c: number) => ArrayBuffer };
    const px = new Uint8Array(w * h * 4).fill(255);
    for (const [rows, x0, y0] of draw) rows.forEach((r, y) => { for (let x = 0; x < r.length; x++) if (r[x] === "#") { const p = ((y0 + y) * w + x0 + x) * 4; px[p] = px[p + 1] = px[p + 2] = 0; } });
    // a barcode-like block that must stay untouched
    for (let y = 20; y < 60; y++) for (let x = 40; x < 360 && x < w; x += 3) { const p = (y * w + x) * 4; px[p] = px[p + 1] = px[p + 2] = 0; }
    return Buffer.from(UPNG.encode([px.buffer], w, h, 0)).toString("base64");
  }
  it("Delhivery B2B 400 px image: printed 4 in wide (not half size); PENVISH B2B → VISHWASHIP; 3 labels stay 3", async () => {
    const sid = await ship({ mode: "B2B", provider: "delhivery_b2b", boxes: 2, pieces: ["1", "2", "3"], awb: "323196599" });
    const img = await png(400, 247, [[CLIENT, 146, 133]]);
    carrierReply = [() => ({ ok: true, value: { images: [1, 2, 3].map(() => `data:image/png;base64,${img}`), formatsAvailable: [] } })];
    const r = await renderLabels(ORG, [sid], "original");
    const pages = await pdfPages(r.pdf!);
    expect(pages).toHaveLength(3);
    expect(pages.map((p) => Math.round(p.w))).toEqual([288, 288, 288]); // 400 px at 100 dpi = 4 in
    for (const p of pages) expect(p.text).toContain("VISHWASHIP");
  });
  it("an 812 px thermal image keeps 203 dpi (4 in); other couriers' images get no rename", async () => {
    const sid = await ship({ mode: "B2C", provider: "delhivery_b2c" });
    const img = await png(812, 1218, [[CLIENT, 300, 600]]);
    carrierReply = [() => ({ ok: true, value: { images: [`data:image/png;base64,${img}`], formatsAvailable: [] } })];
    const [p] = await pdfPages((await renderLabels(ORG, [sid], "original")).pdf!);
    expect([Math.round(p.w), Math.round(p.h)]).toEqual([288, 432]);
    expect(p.text).not.toContain("VISHWASHIP");
  });
  it("finds the name once per occurrence, not on other text", async () => {
    const { findBrandInImage, decodePng } = await import("./image-brand");
    const other = CLIENT.map((r) => r.split("").reverse().join(""));
    const d = decodePng(Buffer.from(await png(400, 247, [[CLIENT, 146, 133], [other, 20, 200]]), "base64"));
    expect(findBrandInImage("delhivery_b2b", d.rgba, d.width, d.height)).toEqual([{ x: 146, y: 133, w: 66, h: 8, bold: true }]);
    expect(findBrandInImage("shipmozo", d.rgba, d.width, d.height)).toEqual([]);
  });
});

describe("brand name look (Label setting): font, bold, italic, capitals, colour, size %", () => {
  const brand = { showLogo: true, brandMode: "text", brandText: "Hello Courier And Cargo" };
  /** The brand name's text runs in the PDF: text and size. */
  const runs = async (b: LabelBrandSetting, format: "a4_4up" | "thermal_4x6" | "full_a4_4up" = "a4_4up") =>
    (await pdfPages(await renderSampleLabel(format, b)))[0].items.filter((i) => /hello|courier and|cargo/i.test(i.str)).map((i) => ({ str: i.str, size: Math.hypot(i.transform[2], i.transform[3]) }));

  it("an older save (Small / Medium / Large, no look) keeps its size and capitals", async () => {
    const [old] = await runs({ ...brand, logoSize: "m" }), [now] = await runs({ ...brand, brandScale: 78 });
    expect(old.str).toBe(old.str.toUpperCase());
    expect(old.size).toBeCloseTo(now.size, 3);
  });
  it("the percentage makes the name bigger and smaller; capitals can be switched off", async () => {
    const [a] = await runs({ ...brand, brandScale: 50, brandCaps: false }), [b] = await runs({ ...brand, brandScale: 100, brandCaps: false });
    expect(b.size).toBeGreaterThan(a.size * 1.5);
    expect(b.str).toMatch(/Hello/);
  });
  it("every font, bold and italic choice uses its own PDF font; colour is A4 only", async () => {
    const seen = new Set<string>();
    for (const brandFont of ["modern", "classic", "typewriter"]) for (const brandBold of [true, false]) for (const brandItalic of [true, false]) {
      const m = await sellerMarkFor(await PDFDocument.create(), { ...brand, brandFont, brandBold, brandItalic });
      seen.add(m!.font!.name);
    }
    expect(seen.size).toBe(12);
    const doc = await PDFDocument.create();
    expect((await sellerMarkFor(doc, { ...brand, brandColor: "#b91c1c" }))!.color).toBe("#b91c1c");
    expect((await sellerMarkFor(doc, { ...brand, brandColor: "#b91c1c" }, undefined, true))!.color).toBe("#000000");
  });
  it("a name of 40 letters without spaces never leaves its box", () => {
    const { lines, size } = layoutBrandText("W".repeat(40), 128, 23, 0.3, (s) => s.length * 9.44);
    expect((lines[0].length * 9.44 * size) / 10).toBeLessThanOrEqual(128.01);
  });
});

describe("what prints on the label (Label setting) and the bigger logo area", { timeout: 60_000 }, () => {
  const ALL_OFF = { buyerPhone: false, amount: false, orderNumber: false, orderBarcode: false, address: false, phone: false, gst: false };
  const FORMATS = ["a4_4up", "thermal_4x6", "full_a4_4up", "full_4x6"] as const;
  const save = async (name: string, pdf: Uint8Array) => { if (process.env.LABEL_OUT) (await import("node:fs")).writeFileSync(`${process.env.LABEL_OUT}/${name}.pdf`, pdf); };
  const setLabel = async (value: unknown) => {
    await db.delete(schema.orgSettings).where(and(eq(schema.orgSettings.orgId, ORG), eq(schema.orgSettings.key, "label_settings")));
    if (value) await db.insert(schema.orgSettings).values({ orgId: ORG, key: "label_settings", value } as never);
  };
  const text = async (sid: string, f: (typeof FORMATS)[number], name = "") => {
    const r = await renderLabels(ORG, [sid], f);
    if (!r.pdf) throw new Error(r.skipped.map((x) => x.reason).join());
    if (name) await save(`${name}_${f}`, r.pdf);
    const [p] = await pdfPages(r.pdf);
    return { text: p.text.replace(/\s+/g, " "), codes: decodeBarcodes(p) };
  };
  afterAll(() => setLabel(null));

  it("older saves without these choices print everything, exactly as before", async () => {
    const parsed = ORG_SETTING_SCHEMAS.label_settings.parse({ showOrderValue: false });
    expect(Object.values(parsed.printFields).every(Boolean)).toBe(true);
    expect(parsed.bigLogo).toBe(false);
    const sid = await ship({ mode: "B2C", provider: "bluedart" });
    for (const f of FORMATS) {
      await setLabel(null); const before = await text(sid, f);
      await setLabel({ ...parsed }); expect(await text(sid, f), f).toEqual(before);
    }
  });

  it("everything off: phone, amounts, order number, warehouse address / phone and GSTIN are gone; AWB, address and PIN stay", async () => {
    const sid = await ship({ mode: "B2C", provider: "bluedart" });
    const [{ s, o }] = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.shipments.id, sid));
    const gstin = "05ABCPZ9876K1Z2"; // from its Invoice settings
    const pick = o.pickupSnapshot as { line1?: string; mobile?: string } | null;
    for (const f of FORMATS) {
      await setLabel(null); const on = await text(sid, f);
      expect(on.text, f).toContain("9123456780"); expect(on.text, f).toContain(o.orderNumber); expect(on.text, f).toContain(gstin); expect(on.text, f).toContain("Rs. ");
      await setLabel({ printFields: ALL_OFF }); const off = await text(sid, f, "all_off");
      for (const gone of ["9123456780", o.orderNumber, gstin, "Rs. ", "25,000.00", ...(pick?.line1 ? [pick.line1] : []), ...(pick?.mobile ? [pick.mobile] : [])]) expect(off.text, `${f}: ${gone}`).not.toContain(gone);
      for (const stays of ["PREPAID", "110024", "SHREE BALAJI TRADERS PVT LTD"]) expect(off.text.toUpperCase(), `${f}: ${stays}`).toContain(stays);
      expect(off.codes, f).toEqual([s.awb]); // the order barcode is gone, the AWB still scans
    }
  });

  it("each choice removes only its own detail; the cash to collect on COD always prints on the Full details label", async () => {
    const sid = await ship({ mode: "B2C", provider: "bluedart", pay: "cod" });
    await setLabel({ printFields: { amount: false } });
    const a = await text(sid, "full_4x6");
    expect(a.text).toContain("Collect on delivery:"); expect(a.text).toContain("Rs. 1,234.56");
    expect(a.text).not.toContain("Invoice Value"); expect(a.text).not.toContain("25,000.00"); expect(a.text).toContain("9123456780");
    await setLabel({ printFields: { orderBarcode: false } });
    const b = await text(sid, "full_4x6");
    expect(b.codes).toHaveLength(1); expect(b.text).toContain(`VS-L${sid.slice(1)}`);
    await setLabel({ printFields: { buyerPhone: false } });
    const c = await text(sid, "full_4x6");
    expect(c.text).not.toContain("9123456780"); expect(c.text).toContain("GSTIN"); expect(c.text).toContain("Invoice Value");
  });

  it("the bigger logo area enlarges the mark, and never costs a label with a very long address", async () => {
    const mark = { showLogo: true, brandMode: "text", brandText: "BLOOM" };
    const size = async (f: (typeof FORMATS)[number], bigLogo: boolean) => (await pdfPages(await renderSampleLabel(f, { ...mark, bigLogo })))[0].items.filter((i) => i.str === "BLOOM").map((i) => Math.hypot(i.transform[2], i.transform[3]))[0];
    for (const f of FORMATS) expect(await size(f, true), f).toBeGreaterThan((await size(f, false)) * 1.25);
    const sid = await ship({ mode: "B2C", provider: "bluedart" });
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, sid));
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, s.orderId));
    await db.update(schema.orders).set({ consignee: { ...(o.consignee as object), line1: `${LONG_ADDR}, ${LONG_ADDR}`, line2: "Second floor above the bank" } }).where(eq(schema.orders.id, o.id));
    await setLabel({ ...mark, bigLogo: true });
    for (const f of FORMATS) { const r = await text(sid, f, "big_long"); expect(r.text, f).toContain("BLOOM"); expect(r.codes, f).toContain(s.awb); }
  });
});

describe("white-label account (Merchant ID 134056, Hello Courier): nothing on its labels names Vishwaship", { timeout: 60_000 }, () => {
  const HC = "org_hello", REPLY = { ok: false, error: { message: "no label", retryable: false } };
  beforeAll(async () => {
    await db.insert(schema.orgs).values({ id: HC, name: "Hello", businessName: "Hello Courier", merchantId: "134056" });
  });
  const images = (p: Awaited<ReturnType<typeof pdfPages>>[number]) => p.ops.fnArray.filter((x: number) => x === p.OPS.paintImageXObject).length;

  it("every size, B2C and B2B: HELLO COURIER, only the courier's logo, no Vishwaship in text or PDF data", async () => {
    for (const mode of ["B2C", "B2B"] as const) {
      const sid = await ship({ org: HC, mode }), other = await ship({ org: OTHER, mode });
      for (const f of ["thermal_4x6", "a4_4up", "full_4x6", "full_a4_4up", "a4_doc", "thermal_4x4", "thermal_38x200"] as const) {
        if (mode === "B2B" && f === "thermal_38x200") continue; // too small for this B2B label, for every account
        const r = await renderLabels(HC, [sid], f);
        expect(r.skipped, f).toEqual([]);
        const pages = await pdfPages(r.pdf!);
        for (const p of pages) {
          expect(p.text, `${mode} ${f}`).toMatch(/HELLO\s+COURIER/);
          expect(p.text, `${mode} ${f}`).not.toMatch(/vishwaship|Shipping Partner/i);
        }
        expect((await PDFDocument.load(r.pdf!)).getCreator()).toBe("HELLO COURIER");
        // the other account's label keeps Vishwaship: exactly one more logo per label
        const o = await renderLabels(OTHER, [other], f), op = await pdfPages(o.pdf!);
        const count = (x: typeof pages) => x.reduce((t, p) => t + images(p), 0);
        expect(count(op) - count(pages), `${mode} ${f}`).toBe(o.labels);
      }
    }
  });
  it("Admin bulk with another account: each label keeps its own branding", async () => {
    const r = await renderLabels(null, [await ship({ org: HC, mode: "B2C" }), await ship({ org: OTHER, mode: "B2C" })], "thermal_4x6");
    const [a, b] = await pdfPages(r.pdf!);
    expect(a.text).not.toMatch(/vishwaship/i);
    expect(b.text).toContain("vishwaship.in/terms"); expect(b.text).not.toMatch(/HELLO\s+COURIER/);
  });
  it("its own brand name from Label setting prints when set; the sample label is white-label too", async () => {
    await db.insert(schema.orgSettings).values({ orgId: HC, key: "label_settings", value: { showLogo: true, brandMode: "text", brandText: "Hello Courier Express" } });
    const [p] = await pdfPages((await renderLabels(HC, [await ship({ org: HC, mode: "B2C" })], "full_4x6")).pdf!);
    expect(p.text).toMatch(/HELLO\s+COURIER\s+EXPRESS/); expect(p.text).not.toMatch(/vishwaship|Shipping Partner/i);
    for (const f of ["thermal_4x6", "full_a4_4up"] as const) expect((await pdfPages(await renderSampleLabel(f, {}, "HELLO COURIER")))[0].text).not.toMatch(/vishwaship|Shipping Partner/i);
  });
  it("the courier's own label (Admin, or barcodes that cannot be read): our account name and logo become HELLO COURIER", async () => {
    const { StandardFonts } = await import("pdf-lib");
    const d = await PDFDocument.create(), pg = d.addPage([297.6, 419.5]), font = await d.embedFont(StandardFonts.HelveticaBold);
    pg.drawText("SHIPMOZO B2BC", { x: 20, y: 60, size: 8, font });
    const pdf = await d.save();
    const sid = await ship({ org: HC, mode: "B2B", provider: "shipmozo", awb: "25449515990001" });
    await db.update(schema.shipments).set({ lrNumber: "323404999" }).where(eq(schema.shipments.id, sid));
    for (const f of ["original", "thermal_4x6"] as const) {
      carrierReply = [() => ({ ok: true, value: { pdf, formatsAvailable: [] } }), () => REPLY];
      const [p] = await pdfPages((await renderLabels(null, [sid], f)).pdf!);
      expect(p.text.match(/HELLO COURIER/g), f).toHaveLength(2); // the logo box and the account name
      expect(p.text).not.toMatch(/vishwaship|shipmozo/i);
      expect(images(p)).toBe(0);
    }
  });
});
