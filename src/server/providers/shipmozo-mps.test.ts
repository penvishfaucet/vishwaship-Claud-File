import { describe, expect, it, vi } from "vitest";
import { shipmozoB2cTakesB2b, shipmozoBooksBoxes, shipmozoBoxCheck } from "./shipmozo-rules";

vi.mock("server-only", () => ({}));
const { shipmozoAdapter } = await import("./shipmozo");

const box = (count: number, grams = 5000) => ({ packages: [{ count, lengthMm: 400, breadthMm: 300, heightMm: 300, actualWeightGrams: grams }] });

describe("Shipmozo multi-carton (Admin → Courier Integrations → Shipmozo B2B → 2 or more cartons)", () => {
  it("one carton is always bookable", () => {
    expect(shipmozoBooksBoxes(box(1), {})).toBe(true);
  });
  it("2+ cartons only once the switch is on", () => {
    expect(shipmozoBooksBoxes(box(2), {})).toBe(false);
    expect(shipmozoBooksBoxes(box(2), { mpsBookingVerified: true })).toBe(true);
  });
  it("the B2C account never takes 2+ cartons (its switch is never saved on)", () => {
    expect(shipmozoB2cTakesB2b(box(2), { service: "B2C" })).toBe(false);
  });
});

// VSMY6W19MI (AWB 22784714946653, 2026-12-28): 2 boxes booked on Delhivery Heavy MPS, Shipmozo made a one-box order
describe("every box reaches Shipmozo", () => {
  const two = [{ count: 1, lengthMm: 300, breadthMm: 900, heightMm: 150, actualWeightGrams: 7000 }, { count: 1, lengthMm: 300, breadthMm: 900, heightMm: 150, actualWeightGrams: 10_000 }];
  const run = async (order: Record<string, unknown> | null, ref = "shipmozo_api:41:auto:ltl", packages = two) => {
    const calls: Array<{ path: string; body: Record<string, unknown> | null }> = [];
    const fetch = async (url: string, init: RequestInit) => {
      const path = url.split("/api/v1")[1];
      calls.push({ path, body: typeof init.body === "string" ? JSON.parse(init.body) : null });
      const data = path === "/push-order" ? { order_id: "67811AP1" } : path === "/assign-courier" ? { awb_number: "22784714946653" } : order ? [{ order_id: "67811AP1", ...order }] : null;
      return new Response(JSON.stringify(data ? { result: "1", data } : { result: "0", message: "Error" }), { status: 200 });
    };
    const ctx = { accountId: "x", mode: "live", config: { service: "B2B", mpsBookingVerified: true }, secrets: { publicKey: "pk", privateKey: "sk" }, fetch };
    const r = await shipmozoAdapter.book(ctx as never, {
      vishwashipOrderId: "ord1", mode: "B2B", pickup: { providerWarehouseRef: "9001", pincode: "226017" }, paymentType: "prepaid", codAmount: 0, declaredValue: 120_000, quote: { providerQuoteRef: ref },
      consignee: { name: "Buyer", mobile: "9123456780", line1: "Road", pincode: "561206", city: "C", state: "Karnataka" }, products: [], packages,
    } as never);
    return { r, push: calls.find((c) => c.path === "/push-order")?.body as Record<string, unknown>, assigned: calls.some((c) => c.path === "/assign-courier") };
  };
  it("several boxes: only B2B cargo rates are asked for and offered; one box keeps both lists", async () => {
    const types: string[] = [];
    const fetch = async (_u: string, init: RequestInit) => {
      const t = JSON.parse(String(init.body)).type_of_package; types.push(t);
      const row = (courier_id: number, name: string) => ({ courier_id, name, before_tax_total_charges: 500, gst: 90, total_charges: 590, pickups_automatically_scheduled: "YES" });
      return new Response(JSON.stringify({ result: "1", data: t === "B2B" ? [row(41, "GATI B2B LTL")] : [row(13, "Delhivery Heavy MPS.")] }), { status: 200 });
    };
    const ctx = { accountId: "x", mode: "live", config: { service: "B2B", mpsBookingVerified: true }, secrets: { publicKey: "pk", privateKey: "sk" }, fetch };
    const ask = async (packages: typeof two) => { const r = await shipmozoAdapter.quote(ctx as never, { mode: "B2B", originPincode: "226017", destinationPincode: "561206", paymentType: "prepaid", codAmount: 0, declaredValue: 120_000, packages } as never); return r.ok ? r.value.map((q) => q.serviceName) : r.error; };
    expect(await ask(two)).toEqual(["GATI B2B LTL"]);
    expect(types).toEqual(["B2B"]);
    expect(await ask([two[0]])).toEqual(["Delhivery Heavy MPS.", "GATI B2B LTL"]);
  });
  it("an old MPS rate is not booked with two boxes: nothing is sent", async () => {
    const { r, push, assigned } = await run({ volumetric_weight: 16200 }, "shipmozo_api:13:auto");
    expect(r).toMatchObject({ ok: false, error: { category: "unsupported" } });
    expect(push).toBeUndefined();
    expect(assigned).toBe(false);
  });
  it("a two-box cargo order is pushed as B2B with both boxes, then booked", async () => {
    const { r, push, assigned } = await run({ weight: 17000, volumetric_weight: 16200 });
    expect(push).toMatchObject({ type_of_package: "B2B", no_of_box: 2, weight: 17000, dimensions: [{ no_of_box: "1", length: "30", width: "90", height: "15", weight: "7000" }, { no_of_box: "1", weight: "10000" }] });
    expect(assigned).toBe(true);
    expect(r).toMatchObject({ ok: true, value: { awb: "22784714946653" } });
  });
  it("no courier is assigned when Shipmozo kept one box; a reply without the figure does not stop it", async () => {
    const { r, assigned } = await run({ volumetric_weight: 8100 });
    expect(assigned).toBe(false);
    expect(r).toMatchObject({ ok: false, error: { category: "validation", message: expect.stringContaining("nothing was booked or charged") } });
    expect((await run({ weight: 17000 })).assigned).toBe(true);
  });
  it("one box is pushed as before, without a box check", async () => {
    const { push, assigned } = await run({ volumetric_weight: 1 }, "shipmozo_api:13:auto", [two[0]]);
    expect(push).not.toHaveProperty("type_of_package");
    expect(assigned).toBe(true);
  });
  it("reads the box count from the order", () => {
    expect(shipmozoBoxCheck({ no_of_box: "2", volumetric_weight: 8100 }, two)).toBe("ok");
    expect(shipmozoBoxCheck({ no_of_box: 1 }, two)).toBe("wrong");
    expect(shipmozoBoxCheck({}, two)).toBe("unknown");
    expect(shipmozoBoxCheck({ volumetric_weight: "16200" }, [{ ...two[0], count: 2 }])).toBe("ok");
  });
});

// 22784715049564 (2026-12-31): the usual label has the master AWB only; the PDF has every box's own AWB
describe("label of a booking with several boxes", () => {
  const run = async (boxes: number | undefined, pdf: unknown) => {
    const urls: string[] = [];
    const fetch = async (u: string) => { urls.push(u); return new Response(JSON.stringify(u.includes("type_of_label=PDF") ? pdf : { result: "1", data: [{ label: "iVBORw0KGgo" + "A".repeat(300) }] }), { status: 200 }); };
    const ctx = { accountId: "x", mode: "live", config: { service: "B2B" }, secrets: { publicKey: "pk", privateKey: "sk" }, fetch };
    return { r: await shipmozoAdapter.label(ctx as never, { providerOrderRef: "o", awb: "22784715049564", boxes }, "thermal_4x6"), urls };
  };
  const link = "https://webparex-production-bucket.s3.ap-south-1.amazonaws.com/temp/Label_1.pdf";
  it("asks for the PDF and takes it", async () => {
    for (const data of [[{ label: link }], { file_url: link }, { download: true, file_url: link }]) {
      const { r, urls } = await run(2, { result: "1", data });
      expect(urls).toHaveLength(1); expect(r).toMatchObject({ ok: true, value: { images: [link] } });
    }
  });
  it("one box: the usual label, no PDF request; a refused PDF falls back to it", async () => {
    expect((await run(undefined, null)).urls.join()).not.toContain("type_of_label");
    const { r, urls } = await run(2, { result: "0", message: "Error" });
    expect(urls).toHaveLength(2); expect(r.ok && r.value.images).toHaveLength(1);
  });
});
