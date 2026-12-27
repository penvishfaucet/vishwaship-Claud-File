import { describe, expect, it } from "vitest";
import { courierDate, etaView } from "./eta";

const now = new Date("2026-12-25T18:00:00Z"); // 25 Dec, 11:30 pm in India
const ist = (s?: string) => s && new Date(new Date(s).getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

describe("courierDate", () => {
  it("reads every way the partners write a day, day before month", () => {
    for (const t of ["2026-12-28", "28-12-2026", "28/12/2026", "28 Dec 2026", "28 December 2026", "2026-12-28 14:00:00", "2026-12-28T18:29:59.999Z", "28-12-2026 10:00"]) expect(ist(courierDate(t, now)), t).toBe("2026-12-28");
    expect(ist(courierDate("05/01/2027", now))).toBe("2027-01-05");
    expect(ist(courierDate("1 Jan 2027", now))).toBe("2027-01-01");
  });
  it("no date, impossible or far away dates are not a date", () => {
    for (const t of ["", "--", null, undefined, "NA", "0000-00-00", "32-12-2026", "31-02-2027", "1970-01-01", "12 Foo 2026", "3-5 days"]) expect(courierDate(t, now), String(t)).toBeUndefined();
  });
});

describe("etaView", () => {
  const s = { status: "in_transit", etaDate: "2026-12-30T18:29:59Z", etaByCourier: true };
  it("shows the courier's day in Indian time and says whose date it is", () => {
    expect(etaView(s, now)).toMatchObject({ label: "Estimated delivery", late: false, note: "Date given by the courier" });
    expect(etaView(s, now)!.date).toMatch(/30 Dec/);
    expect(etaView({ ...s, etaByCourier: false }, now)!.note).toMatch(/Our estimate/);
  });
  it("today is not late, yesterday is", () => {
    expect(etaView({ ...s, etaDate: "2026-12-25T06:00:00Z" }, now)!.late).toBe(false);
    expect(etaView({ ...s, etaDate: "2026-12-24T18:00:00Z" }, now)).toMatchObject({ late: true, label: "Delivery was expected by" });
  });
  it("late but moving: a new day from the last scan, called our estimate", () => {
    const at = new Date("2026-12-27T06:00:00Z"); // Sunday
    const p = { status: "in_transit", etaDate: "2026-12-24T12:00:00Z", lastEventAt: "2026-12-26T00:45:00Z" };
    const v = etaView(p, at)!;
    expect(v).toMatchObject({ revised: true, late: true, label: "New estimated delivery" });
    expect(ist(v.iso)).toBe("2026-12-29"); // Saturday + 2 working days
    expect(v.note).toMatch(/Our new estimate.*24 Dec/);
    expect(ist(etaView({ ...p, status: "at_delivery_center" }, at)!.iso)).toBe("2026-12-28");
    expect(ist(etaView({ ...p, status: "out_for_delivery", lastEventAt: "2026-12-26T04:00:00Z" }, at)!.iso)).toBe("2026-12-27");
    // two days without a scan: tomorrow at the earliest, never a Sunday
    expect(ist(etaView({ ...p, status: "ndr", lastEventAt: "2026-12-24T09:00:00Z" }, new Date("2026-12-26T09:00:00Z"))!.iso)).toBe("2026-12-28");
  });
  it("late and standing still, or not picked up: no invented day", () => {
    const at = new Date("2026-12-27T06:00:00Z"), p = { status: "in_transit", etaDate: "2026-12-20T12:00:00Z" };
    expect(etaView({ ...p, lastEventAt: "2026-12-23T00:00:00Z" }, at)).toMatchObject({ revised: false, late: true });
    expect(etaView({ ...p, status: "pickup_pending", lastEventAt: "2026-12-27T00:00:00Z" }, at)).toMatchObject({ revised: false, late: true });
  });
  it("a date that has not passed is never replaced", () => {
    expect(etaView({ ...s, lastEventAt: now }, now)).toMatchObject({ revised: false, iso: "2026-12-30T18:29:59.000Z" });
  });
  it("nothing once the parcel is finished or on its way back", () => {
    for (const status of ["delivered", "cancelled", "rto_in_transit", "rto_delivered", "lost"]) expect(etaView({ ...s, status }, now)).toBeNull();
    expect(etaView({ ...s, etaDate: null }, now)).toBeNull();
  });
});
