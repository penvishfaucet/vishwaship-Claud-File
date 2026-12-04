import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const { encryptJson } = await import("@/server/security/crypto");
const dm = await import("./delhivery-mail");
const rc = await import("./receipts");
const cc = await import("./center");
const O = "org_dm";
const GOOD_AUTH = ["mx.google.com; dkim=pass header.i=@delhivery.com header.s=s1 header.b=abc; spf=pass (google.com: domain of noreply@delhivery.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=noreply@delhivery.com; dmarc=pass (p=REJECT) header.from=delhivery.com"];

async function xlsx(rows: unknown[][]) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("COD");
  rows.forEach((r) => ws.addRow(r));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: O, name: O, businessName: "Delhivery COD Co" });
  await db.insert(schema.wallets).values({ id: `w_${O}`, orgId: O, postedPaise: 0 });
  await db.insert(schema.providerAccounts).values({ id: "pa_dlb", adapter: "delhivery-b2b", category: "shipping", label: "Delhivery B2B", mode: "live", status: "enabled", configPublic: {} });
  const ship = async (n: number, lr: string, cod: number) => {
    await db.insert(schema.orders).values({ id: `o_dm${n}`, orgId: O, orderNumber: `VSD${n}`, mode: "B2B", paymentType: "cod", codAmountPaise: cod, declaredValuePaise: cod, status: "booked", consignee: { name: "A", city: "Pune", state: "MH" } });
    await db.insert(schema.shipments).values({ id: `s_dm${n}`, orgId: O, orderId: `o_dm${n}`, providerAccountId: "pa_dlb", provider: "delhivery-b2b", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Delhivery B2B", awb: lr, lrNumber: lr,
      bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 80_000, costPaise: 70_000, chargeableWeightGrams: 20_000, deliveredAt: new Date("2026-11-25T12:00:00+05:30") });
  };
  await ship(1, "220079606", 1_250_000); // ₹12,500
  await ship(2, "323116432", 480_050);   // ₹4,800.50
  await ship(3, "323198958", 300_000);   // not remitted yet
  await db.insert(schema.supportMailboxes).values({ id: "mb_1", label: "Owner", email: "owner@example.com", displayName: "Owner", kind: "gmail", secretsEnc: encryptJson({ password: "app-pass" }) });
});

describe("genuine Delhivery mail", () => {
  it("needs a DKIM or SPF pass for delhivery.com from the receiving server", () => {
    expect(dm.isGenuineDelhivery("noreply@delhivery.com", GOOD_AUTH)).toBe(true);
    expect(dm.isGenuineDelhivery("Delhivery <cod@mail.delhivery.com>", ["mx.google.com; dkim=pass header.d=mail.delhivery.com"])).toBe(true);
    expect(dm.isGenuineDelhivery("noreply@delhivery.com", [])).toBe(false);
    expect(dm.isGenuineDelhivery("noreply@delhivery.com", ["mx.google.com; dkim=fail header.i=@delhivery.com; spf=softfail smtp.mailfrom=x@evil.com"])).toBe(false);
    expect(dm.isGenuineDelhivery("noreply@delhivery.com", ["mx.google.com; dkim=pass header.i=@evildelhivery.com"])).toBe(false);
    expect(dm.isGenuineDelhivery("cod@evil.com", GOOD_AUTH)).toBe(false);
    // only the top-most header is ours; a forged lower one is ignored
    expect(dm.isGenuineDelhivery("noreply@delhivery.com", ["mx.google.com; dkim=none", GOOD_AUTH[0]])).toBe(false);
  });
});

describe("Delhivery B2B COD mail rows", () => {
  it("reads 9-digit B2B LR numbers from a body without a header row, with whole ₹ amounts", () => {
    const rows = rc.codRowsFromMail("COD Remittance Advice", "Dear customer, COD remitted. UTR No: HDFC12345678 Remittance Date: 01-12-2026\n220079606 Pune ₹ 12,500\n323116432 Delhi 4,800.50");
    expect(rows.map((r) => [r.awb, r.amountPaise, r.utr])).toEqual([["220079606", 1_250_000, "HDFC12345678"], ["323116432", 480_050, "HDFC12345678"]]);
  });
  it("reads an attached Excel sheet; the UTR in the mail fills rows without one", async () => {
    const sheet = await xlsx([["COD Remittance"], ["LR No", "Consignee", "COD Amount", "Delivered Date"], ["220079606", "A", 12500, "25-11-2026"], ["Total", "", 12500, ""]]);
    const r = await dm.codRowsFromDelhiveryMail({ subject: "COD remittance for your account", text: "Please find attached. UTR: AXIS998877", html: null, attachments: [{ filename: "cod.xlsx", content: sheet }] });
    expect(r.rows).toEqual([expect.objectContaining({ awb: "220079606", amountPaise: 1_250_000, utr: "AXIS998877" })]);
  }, 60_000); // first exceljs load is slow
  it("skips Delhivery mails that are not about COD", async () => {
    const r = await dm.codRowsFromDelhiveryMail({ subject: "Weekly invoice", text: "Your freight invoice 220079606 is 999.00", html: null, attachments: [] });
    expect(r.rows).toEqual([]);
  });
});

describe("syncDelhiveryCodMail", () => {
  const mails: import("./delhivery-mail").CodMail[] = [
    { key: "<m1@delhivery.com>", from: "noreply@delhivery.com", subject: "COD Remittance - Vishwaship", auth: GOOD_AUTH, date: new Date(), attachments: [], html: null,
      text: "COD amount has been remitted to your account.\nUTR: ICIC00001111  Payment Date: 02-12-2026\nLRN | Amount\n220079606 | 12500.00\n323116432 | 4800.50" },
    { key: "<fake@x>", from: "noreply@delhivery.com", subject: "COD Remittance", auth: ["mx.google.com; spf=fail smtp.mailfrom=x@evil.com"], date: new Date(), attachments: [], html: null,
      text: "COD remitted. UTR: FAKE12345678\n323198958 3000.00" },
  ];
  const reader = vi.fn(async (_m: unknown, password: string, _since: Date, skip: Set<string>) => { expect(password).toBe("app-pass"); return mails.filter((m) => !skip.has(m.key)); });

  it("test run (read only) records nothing", async () => {
    const r = await dm.syncDelhiveryCodMail({ commit: false, reader });
    expect(r).toMatchObject({ ok: true, codMails: 2, untrusted: 1, rows: 2, matched: 2 });
    expect(await db.select().from(schema.codReceipts)).toHaveLength(0);
  });

  it("records genuine COD as received in full, ignores the forged mail, and the COD Center moves it out of 'awaiting courier'", async () => {
    const r = await dm.syncDelhiveryCodMail({ reader });
    expect(r).toMatchObject({ ok: true, mailboxes: 1, codMails: 2, untrusted: 1, rows: 2, matched: 2, flagged: 0, totalPaise: 1_730_050 });
    const rec = await db.select().from(schema.codReceipts);
    expect(rec.map((x) => [x.awb, x.status, x.utr, x.shipmentId]).sort()).toEqual([["220079606", "matched", "ICIC00001111", "s_dm1"], ["323116432", "matched", "ICIC00001111", "s_dm2"]]);
    const lines = await cc.codLines({ orgId: O, now: new Date("2026-12-03T12:00:00+05:30") });
    const b = Object.fromEntries(lines.map((l) => [l.awb, l.bucket]));
    expect(b["220079606"]).not.toBe("awaiting_courier");
    expect(b["323198958"]).toBe("awaiting_courier"); // the forged mail did not mark it received
    expect((await dm.delhiveryCodMailStatus())?.message).toMatch(/2 AWB\/LR, 2 received in full/);
  });

  it("is safe to repeat: a mail already read is not imported again", async () => {
    const before = (await db.select().from(schema.codReceiptImports)).length;
    const r = await dm.syncDelhiveryCodMail({ reader });
    expect(r).toMatchObject({ ok: true, codMails: 1, untrusted: 1, rows: 0 }); // only the unverified one is looked at again
    expect((await db.select().from(schema.codReceiptImports)).length).toBe(before);
    expect(await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.awb, "323198958"))).toHaveLength(0);
  });

  it("says what to do when no mailbox is saved", async () => {
    await db.update(schema.supportMailboxes).set({ active: false });
    const r = await dm.syncDelhiveryCodMail({ reader });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Support Agent → Mailboxes/);
    await db.update(schema.supportMailboxes).set({ active: true });
  });
});
