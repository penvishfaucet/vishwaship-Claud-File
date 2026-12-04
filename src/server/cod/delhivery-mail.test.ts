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

async function xlsx(rows: unknown[][], ...more: unknown[][][]) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  [rows, ...more].forEach((sheet, i) => { const ws = wb.addWorksheet(i ? `Sheet${i + 1}` : "COD"); sheet.forEach((r) => ws.addRow(r)); });
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const ship = async (n: number, lr: string, cod: number) => {
  await db.insert(schema.orders).values({ id: `o_dm${n}`, orgId: O, orderNumber: `VSD${n}`, mode: "B2B", paymentType: "cod", codAmountPaise: cod, declaredValuePaise: cod, status: "booked", consignee: { name: "A", city: "Pune", state: "MH" } });
  await db.insert(schema.shipments).values({ id: `s_dm${n}`, orgId: O, orderId: `o_dm${n}`, providerAccountId: "pa_dlb", provider: "delhivery-b2b", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Delhivery B2B", awb: lr, lrNumber: lr,
    bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 80_000, costPaise: 70_000, chargeableWeightGrams: 20_000, deliveredAt: new Date("2026-11-25T12:00:00+05:30") });
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: O, name: O, businessName: "Delhivery COD Co" });
  await db.insert(schema.wallets).values({ id: `w_${O}`, orgId: O, postedPaise: 0 });
  await db.insert(schema.providerAccounts).values({ id: "pa_dlb", adapter: "delhivery-b2b", category: "shipping", label: "Delhivery B2B", mode: "live", status: "enabled", configPublic: {} });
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
    expect((await dm.delhiveryCodMailStatus()).last?.message).toMatch(/2 AWB\/LR, 2 received in full/);
  });

  it("is safe to repeat: a mail already read is not imported again", async () => {
    const before = (await db.select().from(schema.codReceiptImports)).length;
    const r = await dm.syncDelhiveryCodMail({ reader });
    expect(r).toMatchObject({ ok: true, codMails: 1, untrusted: 1, rows: 0 }); // only the unverified one is looked at again
    expect((await db.select().from(schema.codReceiptImports)).length).toBe(before);
    expect(await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.awb, "323198958"))).toHaveLength(0);
  });

  it("Delhivery's real mail (COD Reconciliation + report link): downloads the Excel, records each LR and the remittance", async () => {
    await ship(4, "323404758", 413_000); // ₹4,130
    const text = "Client Name: PENVISH B2B\nRemittance Number: R2839782026120400000\nRemittance Date: 2026-12-04\nRemittance Amount: 4130.00\nTransaction ID: AXISP00865970759\n\nPFB the link for remittance report :\n\nhttps://u.dlhvr.in/DLHVRY/GL8k50Oo\n\nFor any futher queries please contact codremittances@delhivery.com";
    const real = { key: "<rec1@delhivery.com>", from: "noreply@delhivery.com", subject: "COD Reconciliation | PENVISH B2B | 2026-12-04", auth: GOOD_AUTH, date: new Date(), attachments: [], html: null, text };
    // first sheet: a summary (one "AWB count" row); the LR list is on the second sheet
    const sheet = await xlsx([["Remittance Number", "Total AWB", "Remittance Amount"], ["R2839782026120400000", 1, 4130]],
      [["LRN", "Waybill", "Consignee", "COD Amount", "Delivered On"], ["323404758", "1234567890123", "B", 4130, new Date("2026-11-28")]]);
    const asked: string[] = [];
    const fetchReport = vi.fn(async (u: string) => { asked.push(u); return { ok: true as const, content: sheet, filename: "remittance.xlsx" }; });
    const r = await dm.syncDelhiveryCodMail({ reader: async (_m, _p, _s, skip) => (skip.has(real.key) ? [] : [real]), fetchReport });
    expect(asked).toEqual(["https://u.dlhvr.in/DLHVRY/GL8k50Oo"]);
    expect(r).toMatchObject({ ok: true, codMails: 1, rows: 1, matched: 1, flagged: 0 });
    const [rec] = await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.awb, "323404758"));
    expect(rec).toMatchObject({ status: "matched", utr: "AXISP00865970759", shipmentId: "s_dm4", amountPaise: 413_000 });
    const st = await dm.delhiveryCodMailStatus();
    expect(st.remits[0]).toMatchObject({ ref: "R2839782026120400000", day: "2026-12-04", amountPaise: 413_000, utr: "AXISP00865970759", rows: 1, matched: 1, matchedPaise: 413_000, status: "read" });
    // read once
    await dm.syncDelhiveryCodMail({ reader: async (_m, _p, _s, skip) => (skip.has(real.key) ? [] : [real]), fetchReport });
    expect(fetchReport).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("a report link that cannot be opened is retried next run and shown in Admin, nothing recorded", async () => {
    const text = "Remittance Number: R999\nRemittance Date: 2026-12-05\nRemittance Amount: 3000.00\nTransaction ID: AXISP00000000001\nPFB the link for remittance report : https://u.dlhvr.in/DLHVRY/zzzz";
    const m = { key: "<rec2@delhivery.com>", from: "noreply@delhivery.com", subject: "COD Reconciliation | PENVISH B2B | 2026-12-05", auth: GOOD_AUTH, date: new Date(), attachments: [], html: null, text };
    const fetchReport = vi.fn(async () => ({ ok: false as const, error: "u.dlhvr.in answered HTTP 403" }));
    const reader = async (_m: unknown, _p: string, _s: Date, skip: Set<string>) => (skip.has(m.key) ? [] : [m]);
    const r = await dm.syncDelhiveryCodMail({ reader, fetchReport });
    expect(r).toMatchObject({ ok: true, codMails: 1, rows: 0 });
    expect(r.message).toMatch(/1 report\(s\) not read yet/);
    await dm.syncDelhiveryCodMail({ reader, fetchReport });
    expect(fetchReport).toHaveBeenCalledTimes(2); // still tried, not forgotten
    const st = await dm.delhiveryCodMailStatus();
    expect(st.remits.find((x) => x.ref === "R999")).toMatchObject({ status: "waiting", amountPaise: 300_000, utr: "AXISP00000000001" });
    expect(await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.awb, "323198958"))).toHaveLength(0);
  });

  it("Delhivery's real CSV report (box waybills as =\"…\", our order id + box no.) is matched to the LR, boxes added up", async () => {
    const ins = async (oid: string, sid: string, lr: string, cod: number, pieces: string[] | null) => {
      await db.insert(schema.orders).values({ id: oid, orgId: O, orderNumber: oid.toUpperCase(), mode: "B2B", paymentType: "cod", codAmountPaise: cod, declaredValuePaise: 500_000, status: "booked", consignee: { name: "A", city: "Pune", state: "MH" } });
      await db.insert(schema.shipments).values({ id: sid, orgId: O, orderId: oid, providerAccountId: "pa_dlb", provider: "delhivery-b2b", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Delhivery B2B", awb: lr, lrNumber: lr, pieceIds: pieces,
        bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 80_000, costPaise: 70_000, chargeableWeightGrams: 20_000, deliveredAt: new Date("2026-11-25T12:00:00+05:30") });
    };
    await ins("ord_csvaaaa1111bbbb", "s_csv1", "323500001", 50_000, ["24919700000011"]); // by box waybill
    await ins("ord_csvcccc2222dddd", "s_csv2", "323500002", 30_000, null);               // by order id + box no.
    await ins("ord_csveeee3333ffff", "s_csv3", "323500003", 40_000, ["24919700000031", "24919700000032"]); // 2 boxes
    const csv = [
      "waybill_num,order_id,remittance_number,pickup_date,destination_city,destination_pin,package_type,product_value,cod_amount,cod,cop_amount,cop,status,status_date,payable,is_mps,mps_amount,mps,payment_mode,txn_type,product_description,transaction_id,transaction_date",
      `"=""24919700000011""",Some Name,R77,2026-11-16 17:13:05,Raxaul,845305,COD,10500.00,500.00,500.00,0.00,0.00,Delivered,2026-11-25 10:04:34,500.00,mps,500.00,500.00,QR,CR,Clothes,"",""`,
      `"=""24919700000099""",ordcsvcccc2222dddd1,R77,2026-11-21 11:54:58,Khammam,507001,COD,9450.00,300.00,300.00,0.00,0.00,Delivered,2026-11-26 12:33:21,300.00,mps,300.00,300.00,"",CR,CLOTH,"",""`,
      `"=""24919700000031""",ordcsveeee3333ffff1,R77,2026-11-21 11:55:35,Gandoh,182204,COD,10500.00,250.00,250.00,0.00,0.00,Delivered,2026-11-26 12:49:14,250.00,mps,250.00,250.00,"",CR,CLOTH,"",""`,
      `"=""24919700000032""",ordcsveeee3333ffff2,R77,2026-11-21 11:55:35,Gandoh,182204,COD,10500.00,150.00,150.00,0.00,0.00,Delivered,2026-11-26 12:49:14,150.00,mps,150.00,150.00,"",CR,CLOTH,"",""`,
      `"=""24919700000077""",Unknown Person,R77,2026-11-21 11:55:35,Gandoh,182204,COD,10500.00,99.00,99.00,0.00,0.00,Delivered,2026-11-26 12:49:14,99.00,mps,99.00,99.00,"",CR,CLOTH,"",""`,
    ].join("\n");
    const m = { key: "<csv@delhivery.com>", from: "noreply@delhivery.com", subject: "COD Reconciliation | PENVISH B2B | 2026-12-03", auth: GOOD_AUTH, date: new Date(), attachments: [], html: null,
      text: "Remittance Number: R77\nRemittance Date: 2026-12-03\nRemittance Amount: 1299.00\nTransaction ID: AXISP00000000777\nPFB the link for remittance report :\nhttps://u.dlhvr.in/DLHVRY/csv1" };
    const r = await dm.syncDelhiveryCodMail({ reader: async (_m, _p, _s, skip) => (skip.has(m.key) ? [] : [m]), fetchReport: async () => ({ ok: true, content: Buffer.from(csv), filename: "R77_1.csv" }) });
    expect(r).toMatchObject({ ok: true, codMails: 1, matched: 3, flagged: 1 });
    const got = Object.fromEntries((await db.select().from(schema.codReceipts)).filter((x) => x.awb.startsWith("3235") || x.awb === "24919700000077").map((x) => [x.awb, [x.status, x.amountPaise, x.shipmentId, x.utr]]));
    expect(got).toEqual({
      "323500001": ["matched", 50_000, "s_csv1", "AXISP00000000777"],
      "323500002": ["matched", 30_000, "s_csv2", "AXISP00000000777"],
      "323500003": ["matched", 40_000, "s_csv3", "AXISP00000000777"], // ₹250 + ₹150 boxes
      "24919700000077": ["unknown_awb", 9_900, null, "AXISP00000000777"],
    });
  }, 60_000);

  it("every rupee Delhivery paid is shown with its AWB; staff link an unknown AWB to an order or mark it paid, and a re-read keeps that", async () => {
    let st = await dm.delhiveryCodMailStatus();
    let r77 = st.remits.find((x) => x.ref === "R77")!;
    expect(r77.amountPaise).toBe(129_900);
    expect(r77.capturedPaise).toBe(129_900); // = what Delhivery paid: 500 + 300 + (250 + 150) + 99
    expect(r77.lines.map((l) => [l.awb, l.lr, l.status, l.amountPaise])).toEqual([
      ["323500001", "323500001", "matched", 50_000], ["323500002", "323500002", "matched", 30_000], ["323500003", "323500003", "matched", 40_000], ["24919700000077", null, "unknown_awb", 9_900]]);
    expect(r77).toMatchObject({ settled: 3, open: 1, settledPaise: 120_000 });

    // the ₹99 AWB was booked on Delhivery's own panel: staff link it to the order they made for it
    await db.insert(schema.orders).values({ id: "ord_manual99", orgId: O, orderNumber: "VSMANUAL99", mode: "B2B", paymentType: "cod", codAmountPaise: 9_900, declaredValuePaise: 50_000, status: "booked", consignee: { name: "A", city: "Pune", state: "MH" } });
    await db.insert(schema.shipments).values({ id: "s_manual99", orgId: O, orderId: "ord_manual99", providerAccountId: "pa_dlb", provider: "delhivery-b2b", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Delhivery B2B", awb: "323599999", lrNumber: "323599999",
      bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 80_000, costPaise: 70_000, chargeableWeightGrams: 20_000, deliveredAt: new Date("2026-11-25T12:00:00+05:30") });
    const unknown = r77.lines.find((l) => l.status === "unknown_awb")!;
    expect(await rc.linkReceipt(unknown.id, "nope-123", "u_staff")).toMatchObject({ ok: false });
    expect(await rc.linkReceipt(unknown.id, "323500001", "u_staff")).toMatchObject({ ok: false, message: expect.stringMatching(/already has a courier payment/) });
    const linked = await rc.linkReceipt(unknown.id, "vsmanual99", "u_staff");
    expect(linked).toMatchObject({ ok: true, receipt: { status: "matched", shipmentId: "s_manual99", resolvedBy: "u_staff" } });
    st = await dm.delhiveryCodMailStatus();
    r77 = st.remits.find((x) => x.ref === "R77")!;
    expect(r77).toMatchObject({ open: 0, settledPaise: 129_900, capturedPaise: 129_900 });
    const lines = await cc.codLines({ orgId: O, now: new Date("2026-12-04T12:00:00+05:30") });
    expect(lines.find((l) => l.awb === "323599999")?.bucket).not.toBe("awaiting_courier");

    // Delhivery sends the same report again: staff's link is kept
    const again = await rc.importCodReceipts([{ line: 1, awb: "24919700000077", amountPaise: 9_900, utr: "AXISP00000000777", remittedOn: null }], { source: "delhivery_mail", actorUserId: null, commit: true });
    expect(again).toMatchObject({ matched: 1, flagged: 0 });
    const [kept] = await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.awb, "24919700000077"));
    expect(kept).toMatchObject({ status: "matched", shipmentId: "s_manual99" });
  });

  it("mark paid outside the portal: leaves 'to check', never paid by a payout, kept on re-read", async () => {
    const [x] = await db.insert(schema.codReceipts).values({ id: "crc_out", awb: "24919700000088", amountPaise: 12_300, status: "unknown_awb" }).returning();
    const r = await rc.markReceiptOutside(x.id, "paid to client by UPI", "u_staff");
    expect(r).toMatchObject({ ok: true, receipt: { status: "outside", note: "paid to client by UPI" } });
    const again = await rc.importCodReceipts([{ line: 1, awb: "24919700000088", amountPaise: 12_300, utr: null, remittedOn: null }], { source: "delhivery_mail", actorUserId: null, commit: true });
    expect(again).toMatchObject({ flagged: 0 });
    const [kept] = await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.awb, "24919700000088"));
    expect(kept.status).toBe("outside");
    // a matched one cannot be marked outside (it is paid by the payout)
    const m = (await db.select().from(schema.codReceipts).where(eq(schema.codReceipts.awb, "323500001")))[0];
    expect(await rc.markReceiptOutside(m.id, "", "u_staff")).toMatchObject({ ok: false });
  });

  it("Delhivery's 'LRN … Update payment mode / COD amount' mails are not COD remittances", () => {
    expect(dm.isCodMail("LRN: 323502363 - Update shipment details - Update payment mode / COD amount", "The COD amount was updated. Payment mode: COD")).toBe(false);
    expect(dm.isCodMail("COD Reconciliation | PENVISH B2B | 2026-12-04", "Remittance Number: R1")).toBe(true);
  });

  it("a notice like 'COD Remittance Delay Due to Bank Holiday' is not a remittance and no link is opened", async () => {
    const fetchReport = vi.fn(async () => ({ ok: false as const, error: "x" }));
    const r = await dm.codRowsFromDelhiveryMail({ subject: "Important Update: COD Remittance Delay Due to Bank Holiday", text: "Dear partner, COD remittance will be delayed due to a bank holiday. Visit https://one.delhivery.com and https://www.delhivery.com", html: null, attachments: [] }, fetchReport);
    expect(r.cod).toBe(false);
    expect(fetchReport).not.toHaveBeenCalled();
  });

  it("a report with no LR rows says what its sheets looked like (column names only)", async () => {
    const sheet = await xlsx([["Remittance Number", "Total AWB", "Remittance Amount"], ["R1", 3, 4130]]);
    const r = await dm.codRowsFromDelhiveryMail({ subject: "COD Reconciliation | X | 2026-12-04", text: "Remittance Number: R1\nhttps://u.dlhvr.in/DLHVRY/abc", html: null, attachments: [] },
      async () => ({ ok: true, content: sheet, filename: "r.xlsx" }));
    expect(r.rows).toEqual([]);
    expect(r.notes.join(" ")).toMatch(/sheet "COD" 2 row\(s\), no LR values \[Remittance Number, Total AWB, Remittance Amount\]/);
  });

  it("finds only Delhivery report links", () => {
    expect(dm.reportLinks("see https://u.dlhvr.in/DLHVRY/GL8k50Oo and https://evil.example/x.xlsx and https://one.delhivery.com/r?id=1&x=2.", null))
      .toEqual(["https://u.dlhvr.in/DLHVRY/GL8k50Oo", "https://one.delhivery.com/r?id=1&x=2"]);
  });

  it("says what to do when no mailbox is saved", async () => {
    await db.update(schema.supportMailboxes).set({ active: false });
    const r = await dm.syncDelhiveryCodMail({ reader });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/Support Agent → Mailboxes/);
    await db.update(schema.supportMailboxes).set({ active: true });
  });
});
