import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { parseBankSms } from "@/lib/bank-sms";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
let auto = true;
vi.mock("./settings", async () => {
  const { PAYMENT_DEFAULTS } = await import("@/lib/recharge");
  return { getPaymentSettings: async () => ({ ...PAYMENT_DEFAULTS, manual: { ...PAYMENT_DEFAULTS.manual, enabled: true, autoVerify: auto, smsKey: "k", smsSenders: "" } }) };
});

const { manualQuote } = await import("@/lib/recharge");
const R = await import("./recharge");
const B = await import("./bank-credits");

const ORG = "org_a";
const proof = { key: "x.png", name: "x.png", mime: "image/png" };
const submit = (utr: string, rupees = 1000) => R.submitManual({ orgId: ORG, userId: "usr_c", rechargePaise: rupees * 100, discountBps: 50, reportedPaidPaise: manualQuote(rupees * 100, 50).payablePaise, utr, paidAt: new Date(), remarks: "", proof });
const status = async (id: string) => (await db.select().from(schema.recharges).where(eq(schema.recharges.id, id)))[0].status;
const balance = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "A", businessName: "A Traders" });
  await db.insert(schema.wallets).values({ id: "wal_a", orgId: ORG });
});

describe("bank SMS parser", () => {
  const cases: Array<[string, number, string]> = [
    ["Money Received - INR 995.00 in your A/c XX1234 on 14-12-26 from VPA abc@okaxis (UPI 434512345678)", 99500, "434512345678"],
    ["Dear UPI user A/C X1234 credited by Rs995.00 on 14Dec26 trf from ASHA Refno 434512345678. If not u? call 1800111109. -SBI", 99500, "434512345678"],
    ["ICICI Bank Account XX123 credited:Rs. 1,990.00 on 14-Dec-26. Info UPI-434512345679-ASHA. Available Balance is Rs. 12,000.00", 199000, "434512345679"],
    ["INR 995.00 credited to A/c no. XX1234 on 14-12-26 at 10:20:11 IST. Info- UPI/P2A/434512345678/ASHA TRADERS", 99500, "434512345678"],
    ["Received Rs.995.00 in your Kotak Bank a/c X1234 from abc@ybl on 14-12-26.UPI Ref:434512345678.", 99500, "434512345678"],
    ["Avl Bal Rs 5,000.00. Rs 250 credited to your a/c XX99 UPI Ref No 434512345670", 25000, "434512345670"],
  ];
  it.each(cases)("%s", (t, amt, utr) => { expect(parseBankSms(t)).toEqual({ ok: true, amountPaise: amt, utr }); });
  it("ignores debits, OTPs and collect requests", () => {
    expect(parseBankSms("Rs 995.00 debited from A/c XX1234 and credited to abc@ybl UPI Ref 434512345678").ok).toBe(false);
    expect(parseBankSms("123456 is your OTP for UPI transaction of Rs 995.00 credited ...").ok).toBe(false);
    expect(parseBankSms("abc@ybl has requested money Rs 995.00 from you on UPI. Ref 434512345678").ok).toBe(false);
  });
});

describe("auto-verify", () => {
  it("SMS arrives after the request → credited once, wallet up by the full recharge", async () => {
    const r = await submit("434500000001");
    const res = await B.ingestBankMessage({ text: "Rs.995.00 credited to a/c XX1234 by VPA a@ybl UPI Ref No 434500000001", sender: "AD-HDFCBK", source: "sms" });
    expect(res.status).toBe("matched");
    expect(await status(r.id)).toBe("credited");
    expect(await balance()).toBe(100000);
    // the same SMS forwarded again changes nothing
    expect((await B.ingestBankMessage({ text: "Rs.995.00 credited to a/c XX1234 by VPA a@ybl UPI Ref No 434500000001", sender: "AD-HDFCBK", source: "sms" })).status).toBe("duplicate");
    expect(await balance()).toBe(100000);
  });
  it("SMS arrives before the request → credited when the customer submits", async () => {
    await B.ingestBankMessage({ text: "Rs.497.50 credited to a/c XX1234 UPI Ref No 434500000002", sender: "VM-SBIUPI", source: "sms" });
    const r = await submit("434500000002", 500);
    expect((await B.autoMatchRecharge(r.id)).credited).toBe(true);
    expect(await status(r.id)).toBe("credited");
  });
  it("amount differs → stays for Admin", async () => {
    const r = await submit("434500000003");
    const res = await B.ingestBankMessage({ text: "Rs.900.00 credited to a/c XX1234 UPI Ref No 434500000003", sender: "AD-HDFCBK", source: "sms" });
    expect(res.status).toBe("amount_mismatch");
    expect(await status(r.id)).toBe("pending_verification");
  });
  it("SMS from a mobile number is ignored (fake SMS)", async () => {
    const r = await submit("434500000004");
    const res = await B.ingestBankMessage({ text: "Rs.995.00 credited to a/c XX1234 UPI Ref No 434500000004", sender: "+919876543210", source: "sms" });
    expect(res.status).toBe("ignored");
    expect(await status(r.id)).toBe("pending_verification");
  });
  it("auto-verify off → only a note, no credit", async () => {
    auto = false;
    const r = await submit("434500000005");
    await B.ingestBankMessage({ text: "Rs.995.00 credited to a/c XX1234 UPI Ref No 434500000005", sender: "AD-HDFCBK", source: "sms" });
    expect(await status(r.id)).toBe("pending_verification");
    auto = true;
  });
});
