import { afterEach, expect, it, vi } from "vitest";
import { bookingFetch, onAgreementNeeded } from "./booking-fetch";

// Owner 2026-12-23: the agreement opens while booking, and the same booking goes ahead once it is accepted.
const need = () => Response.json({ error: { code: "agreement_required", message: "x" } }, { status: 403 });
const booked = () => Response.json({ ok: true, awb: "AWB1" }, { status: 201 });
const init = { method: "POST", body: "{\"quoteId\":\"q\"}" };
let off = () => {};
afterEach(() => { off(); vi.unstubAllGlobals(); });
const net = (...replies: Array<() => Response>) => { const f = vi.fn(async (..._a: unknown[]) => replies.shift()!()); vi.stubGlobal("fetch", f); return f; };

it("accepted: the same request is sent again, once", async () => {
  const f = net(need, booked), open = vi.fn(async () => true); off = onAgreementNeeded(open);
  expect(await (await bookingFetch("/book", init)).json()).toMatchObject({ awb: "AWB1" });
  expect(open).toHaveBeenCalledTimes(1);
  expect(f.mock.calls).toEqual([["/book", init], ["/book", init]]);
});
it("closed without accepting: nothing is sent again", async () => {
  const f = net(need); off = onAgreementNeeded(async () => false);
  const r = await bookingFetch("/book", init);
  expect(r.status).toBe(403); expect((await r.json()).error.message).toMatch(/Not booked yet/); expect(f).toHaveBeenCalledTimes(1);
});
it("staff view has no popup: says that the customer must accept", async () => {
  net(need);
  expect((await (await bookingFetch("/book", init)).json()).error.message).toMatch(/customer has not accepted/);
});
it("every other reply passes through untouched", async () => {
  const open = vi.fn(async () => true); off = onAgreementNeeded(open);
  net(() => Response.json({ error: { code: "forbidden", message: "no" } }, { status: 403 }), booked);
  expect((await (await bookingFetch("/book")).json()).error.message).toBe("no");
  expect((await bookingFetch("/book")).status).toBe(201);
  expect(open).not.toHaveBeenCalled();
});
