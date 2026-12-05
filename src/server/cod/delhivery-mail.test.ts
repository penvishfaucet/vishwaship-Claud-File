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

const O = "org_dm";
const GOOD_AUTH = ["mx.google.com; dkim=pass header.i=@delhivery.com header.s=s1 header.b=abc; spf=pass (google.com: domain of noreply@delhivery.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=noreply@delhivery.com; dmarc=pass (p=REJECT) header.from=delhivery.com"];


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


const REAL_TEXT = "Client Name: PENVISH B2B\nRemittance Number: R2839782026120400000\nRemittance Date: 2026-12-04\nRemittance Amount: 4130.00\nTransaction ID: AXISP00865970759\n\nPFB the link for remittance report :\n\nhttps://u.dlhvr.in/DLHVRY/GL8k50Oo\n\nFor any futher queries please contact codremittances@delhivery.com";
const mail = (key: string, subject: string, text: string, auth = GOOD_AUTH): import("./delhivery-mail").CodMail => ({ key, from: "noreply@delhivery.com", subject, text, html: null, auth, date: new Date("2026-12-04T12:00:00+05:30") });

describe("Delhivery COD mails: listed only, file uploaded by staff", () => {
  const NOW = new Date("2026-12-05T10:00:00+05:30");
  const all = [
    mail("<rec1@delhivery.com>", "COD Reconciliation | PENVISH B2B | 2026-12-04", REAL_TEXT),
    mail("<fake@x>", "COD Reconciliation | PENVISH B2B | 2026-12-04", "Remittance Number: R999999999999\nRemittance Amount: 99999.00", ["mx.google.com; spf=fail smtp.mailfrom=x@evil.com"]),
    mail("<holiday@delhivery.com>", "Important Update: COD Remittance Delay Due to Bank Holiday", "Dear partner, COD remittance will be delayed due to a bank holiday. https://one.delhivery.com"),
    mail("<lrn@delhivery.com>", "LRN: 323502363 - Update shipment details - Update payment mode / COD amount", "The COD amount was updated."),
  ];
  const asked: Array<Set<string>> = [];
  const reader = vi.fn(async (_m: unknown, password: string, _since: Date, skip: Set<string>) => { expect(password).toBe("app-pass"); asked.push(new Set(skip)); return all.filter((m) => !skip.has(m.key)); });

  it("lists the genuine remittance mail with date, number, amount, UTR and link; records nothing", async () => {
    const r = await dm.syncDelhiveryCodMail({ reader, now: NOW });
    expect(r).toMatchObject({ ok: true, newMails: 1, untrusted: 1 });
    const s = await dm.delhiveryCodMails();
    expect(s.pending).toEqual([expect.objectContaining({ ref: "R2839782026120400000", day: "2026-12-04", amountPaise: 413_000, utr: "AXISP00865970759", link: "https://u.dlhvr.in/DLHVRY/GL8k50Oo", uploaded: false })]);
    expect(await db.select().from(schema.codReceipts)).toEqual([]);
  });

  it("is safe to repeat: mails read before are not read again, nothing doubles", async () => {
    const r = await dm.syncDelhiveryCodMail({ reader, now: NOW });
    expect(r).toMatchObject({ ok: true, newMails: 0 });
    expect(asked.at(-1)!.has("<rec1@delhivery.com>")).toBe(true);
    expect(asked.at(-1)!.has("<fake@x>")).toBe(false); // a look-alike is never remembered as read
    expect((await dm.delhiveryCodMails()).mails).toHaveLength(1);
  });

  it("uploading the report records only portal AWBs, never one already recorded, and the mail leaves the list", async () => {
    const ins = async (oid: string, sid: string, lr: string, cod: number, pieces: string[] | null) => {
      await db.insert(schema.orders).values({ id: oid, orgId: O, orderNumber: oid.toUpperCase(), mode: "B2B", paymentType: "cod", codAmountPaise: cod, declaredValuePaise: 500_000, status: "booked", consignee: { name: "A", city: "Pune", state: "MH" } });
      await db.insert(schema.shipments).values({ id: sid, orgId: O, orderId: oid, providerAccountId: "pa_dlb", provider: "delhivery-b2b", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Delhivery B2B", awb: lr, lrNumber: lr, pieceIds: pieces,
        bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 80_000, costPaise: 70_000, chargeableWeightGrams: 20_000, deliveredAt: new Date("2026-11-25T12:00:00+05:30") });
    };
    await ins("ord_csvaaaa1111bbbb", "s_csv1", "323500001", 50_000, ["24919700000011"]); // by box waybill
    await ins("ord_csvcccc2222dddd", "s_csv2", "323500002", 30_000, null);               // by order id + box no.
    await ins("ord_csveeee3333ffff", "s_csv3", "323500003", 40_000, ["24919700000031", "24919700000032"]); // 2 boxes
    const head = "waybill_num,order_id,remittance_number,pickup_date,destination_city,destination_pin,package_type,product_value,cod_amount,cod,cop_amount,cop,status,status_date,payable,is_mps,mps_amount,mps,payment_mode,txn_type,product_description,transaction_id,transaction_date";
    const line = (wb: string, order: string, amt: string) => `"=""${wb}""",${order},R2839782026120400000,2026-11-21 11:55:35,Gandoh,182204,COD,10500.00,${amt},${amt},0.00,0.00,Delivered,2026-11-26 12:49:14,${amt},mps,${amt},${amt},"",CR,CLOTH,"",""`;
    const csv = [head, line("24919700000011", "Some Name", "500.00"), line("24919700000099", "ordcsvcccc2222dddd1", "300.00"), line("24919700000031", "ordcsveeee3333ffff1", "250.00"),
      line("24919700000032", "ordcsveeee3333ffff2", "150.00"), line("24919700000077", "Unknown Person", "99.00")].join("\n");
    const grid = (await import("@/server/orders/bulk")).parseCsv(csv);
    expect(dm.remitRefsOfFile(grid, "R2839782026120400000_1796369665.csv")).toEqual(["R2839782026120400000"]);
    expect(dm.remitRefsOfFile([["a"]], "R2839782026120400000_1796369665.csv")).toEqual(["R2839782026120400000"]);
    const rows = rc.codRowsFromGrid(grid).rows;

    const preview = await rc.importNewCodReceipts(rows, { source: "courier_file", fileName: "x.csv", actorUserId: "u", commit: false });
    expect(preview.rows.map((x) => [x.awb, x.status, x.message ?? null])).toEqual([
      ["323500001", "matched", null], ["323500002", "matched", null], ["323500003", "matched", null], // ₹250 + ₹150 boxes
      ["24919700000077", "invalid", "Not in the portal — not recorded"],
    ]);
    const r = await rc.importNewCodReceipts(rows, { source: "courier_file", fileName: "R2839782026120400000_1796369665.csv", actorUserId: "u", commit: true });
    expect(r).toMatchObject({ matched: 3, flagged: 0, totalPaise: 120_000, skipped: 1 });
    await dm.markRemitsUploaded(dm.remitRefsOfFile(grid, null));
    const got = Object.fromEntries((await db.select().from(schema.codReceipts)).map((x) => [x.awb, [x.status, x.amountPaise, x.shipmentId]]));
    expect(got).toEqual({ "323500001": ["matched", 50_000, "s_csv1"], "323500002": ["matched", 30_000, "s_csv2"], "323500003": ["matched", 40_000, "s_csv3"] });
    expect((await dm.delhiveryCodMails()).pending).toEqual([]);

    // the same AWBs in a later file are skipped, nothing is recorded again — but the file itself is listed as uploaded,
    // with its courier and the whole file's total (owner 2026-12-05)
    const again = await rc.importNewCodReceipts(rows, { source: "courier_file", fileName: "again.csv", actorUserId: "u", commit: true, courier: "delhivery", ...rc.fileTotals(rows) });
    expect(again).toMatchObject({ matched: 0, totalPaise: 0, skipped: 4 });
    expect(again.rows.filter((x) => x.message === "Already recorded — skipped")).toHaveLength(3);
    const [imp] = await db.select().from(schema.codReceiptImports).where(eq(schema.codReceiptImports.id, again.importId!));
    expect(imp).toMatchObject({ courier: "delhivery", rows: 0, totalPaise: 0, fileRows: rows.length, fileTotalPaise: rc.fileTotals(rows).fileTotalPaise });
    expect(imp.fileTotalPaise).toBeGreaterThan(120_000); // includes the row that is not ours
  }, 60_000);

  it("a remittance whose file name carries its number counts as uploaded (older automatic reads too)", async () => {
    await dm.syncDelhiveryCodMail({ now: NOW, reader: async (_m, _p, _s, skip) => [mail("<rec2@delhivery.com>", "COD Reconciliation | PENVISH B2B | 2026-11-27", REAL_TEXT.replace(/R2839782026120400000/, "R2839782026112700000").replace("2026-12-04", "2026-11-27"))].filter((m) => !skip.has(m.key)) });
    expect((await dm.delhiveryCodMails()).pending.map((m) => m.ref)).toEqual(["R2839782026112700000"]);
    await db.insert(schema.codReceiptImports).values({ id: "cri_old", source: "delhivery_mail", fileName: "R2839782026112700000 · COD Reconciliation | PENVISH B2B | 2026-11-27" });
    const s = await dm.delhiveryCodMails();
    expect(s.pending).toEqual([]);
    expect(s.mails.map((m) => m.day)).toEqual(["2026-12-04", "2026-11-27"]); // newest first
  });

  it("knows COD remittance mails from Delhivery's other mails", () => {
    expect(dm.isCodMail("LRN: 323502363 - Update shipment details - Update payment mode / COD amount", "The COD amount was updated. Payment mode: COD")).toBe(false);
    expect(dm.isCodMail("COD Reconciliation | PENVISH B2B | 2026-12-04", "Remittance Number: R1")).toBe(true);
    expect(dm.remitMail(all[2], "x")).toBeNull(); // bank-holiday notice: no remittance number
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
