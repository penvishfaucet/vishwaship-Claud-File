import { describe, expect, it } from "vitest";
import { categoryOf, detailOf, digestAnswer, digestMail, type DigestRow, isAutoAck, rowText, splitReply } from "./digest-mail";

const now = new Date("2026-12-30T09:30:00+05:30");
const row = (awb: string, o: Partial<DigestRow> = {}): DigestRow => ({ awb, aliases: [], courier: "Delhivery", orderNumber: `VS-${awb}`, orderRef: null, bookedAt: new Date("2026-12-26T12:00:00+05:30"), daysOpen: 1, lines: [{ issue: "pickup_delayed", problem: "Not picked up." }], detail: "", files: 0, theirRef: null, ...o });
const R = (...a: string[]) => a.map((awb) => ({ awb }));
const split = (t: string, ...a: string[]) => Object.fromEntries(splitReply(t, R(...a)).parts.map((p) => [p.awb, p.text]));

describe("the mail", () => {
  it("groups by problem, oldest first, one row per AWB, HTML escaped, never says lost", () => {
    const m = digestMail({ category: "pickup", now, ref: "VSD-ABC234", account: "Our registered email ID: a@b.in", signature: "Regards,\nVishwaship", rows: [
      row("P1"), row("P9", { daysOpen: 4 }), row("C1", { lines: [{ issue: "cancel_request", problem: "Cancelled <b>" }], detail: "x & y" }) ] });
    expect(m.subject).toBe("Vishwaship Pickup issues: 3 shipments, 30 Dec 2026 [VSD-ABC234]");
    const at = (s: string) => m.text.indexOf(s);
    expect(at("1. CANCEL BEFORE PICKUP (1)")).toBeGreaterThan(0);
    expect(at("2. PICKUP NOT DONE (2)")).toBeGreaterThan(at("1. CANCEL"));
    expect(at("AWB P9")).toBeLessThan(at("AWB P1"));
    expect(m.text.split("AWB P1 ").length).toBe(2);
    expect(m.html).toContain("Cancelled &lt;b&gt;"); expect(m.html).toContain("x &amp; y");
    expect(rowText(row("L1", { lines: [{ issue: "lost", problem: "x" }] }))).not.toMatch(/lost/i);
    expect(["cancel_request", "reattempt", "lost", "rto_request", "rto_delayed", "weight_dispute", "refund", "pod_request"].map((i) => categoryOf(i as "other"))).toEqual(["pickup", "delivery", "delivery", "rto", "rto", "other", "other", "other"]);
    expect(m.text.trim().endsWith("Regards,\nVishwaship")).toBe(true);
    expect(m.text.startsWith("Ref VSD-ABC234")).toBe(true);
  });
  it("a new address and phone number are never cut away", () => {
    expect(detailOf("Dear Team,\n\nAWB: 111\nCorrected address: 12 MG Road, Jaipur 302001\nAlternate phone number: 9876543210\n\nPlease do", "111", false)).toBe("Corrected address: 12 MG Road, Jaipur 302001. Alternate phone number: 9876543210");
    const long = `Dear Team,\n\n${"The consignee waited at home the whole day and nobody came. ".repeat(8)}Please call 9876543210 before delivery.\n\nRegards,`;
    const d = detailOf(long, "111", true);
    expect(d).toContain("9876543210"); expect(d.length).toBeLessThan(400); expect(d).not.toMatch(/Dear|Regards/);
    expect(rowText(row("1", { detail: d }))).toContain("Details:");
  });
});

describe("the answer", () => {
  it("our own mail is cut, with and without > marks", () => {
    const ours = "Ref VSD-ABC234\n\nDear Team,\n\nAWB 111 | Delhivery";
    for (const t of [`111 - picked up\n\nOn Wed, 30 Dec 2026 at 09:31, Vishwaship <a@b.in>\nwrote:\n\n> ${ours.replace(/\n/g, "\n> ")}`, `111 - picked up\n\nOn\nWed, 30 Dec\n, Vishwaship wrote:\n${ours}`, `111 - picked up\n\nFrom: Vishwaship\nSent: Wednesday\nTo: us\nSubject: x\n${ours}`])
      expect(digestAnswer(t, "VSD-ABC234")).toBe("111 - picked up");
  });
  it("one line per AWB", () => expect(split("Dear Sir,\n11111 - picked up today\nAWB 22222: consignee refused\nRegards,\nRahul 33333", "11111", "22222", "33333")).toEqual({ "11111": "11111 - picked up today", "22222": "AWB 22222: consignee refused" }));
  it("table cells on their own lines", () => expect(split("11111\n\nPicked up\n\n22222\n\nDelivered", "11111", "22222")).toEqual({ "11111": "Picked up", "22222": "Delivered" }));
  it("a list with one sentence for all", () => {
    expect(split("11111\n22222\nBoth are out for delivery.", "11111", "22222")).toEqual({ "11111": "Both are out for delivery.", "22222": "Both are out for delivery." });
    expect(split("Below are out for delivery today:\n11111\n22222", "11111", "22222")).toEqual({ "11111": "Below are out for delivery today:", "22222": "Below are out for delivery today:" });
  });
  it("two answers in one line go to the right parcels", () => expect(split("11111 delivered, 22222 and 33333 out for delivery", "11111", "22222", "33333")).toEqual({ "11111": "11111 delivered", "22222": "22222 out for delivery", "33333": "33333 out for delivery" }));
  it("an AWB with nothing said about it stays open; part of a longer number is not an AWB", () => {
    expect(split("11111\n22222 picked up", "11111", "22222")).toEqual({ "22222": "22222 picked up" });
    expect(split("9911111 picked up", "11111")).toEqual({});
  });
  it("a remark after an empty line is not pinned on the last AWB", () => {
    const r = splitReply("11111 picked up\n\nAll others are under check, we will update.", R("11111", "22222"));
    expect(r.parts).toEqual([{ awb: "11111", text: "11111 picked up" }]); expect(r.rest).toContain("under check");
  });
  it("no AWB: nothing is passed on", () => expect(splitReply("Noted, we are checking.", R("11111", "22222"))).toEqual({ parts: [], rest: "Noted, we are checking." }));
  it("order number or LR works too", () => expect(splitReply("VS-77777 delivered", [{ awb: "11111", aliases: ["VS-77777"] }]).parts).toEqual([{ awb: "11111", text: "VS-77777 delivered" }]));
  it("knows a helpdesk robot", () => { expect(isAutoAck("Hi, your ticket [#131922] has been created. We will get back.")).toBe(true); expect(isAutoAck("Noted, we are checking.")).toBe(false); });
});
