import { describe, expect, it, vi } from "vitest";

// A franchise working in its customer's account cannot touch KYC, the COD payout bank, courier keys or webhooks.
let session: Record<string, unknown> | null = null;
vi.mock("server-only", () => ({}));
vi.mock("@/server/auth/session", async () => {
  const real = await vi.importActual<typeof import("@/server/auth/session")>("@/server/auth/session");
  return { ...real, apiCustomer: async () => session };
});
vi.mock("@/server/cod/payouts", () => ({ payoutAccount: async () => ({ last4: "1234" }), savePayoutAccount: async () => { throw new Error("must not be called"); } }));

const codBank = await import("./cod-bank/route");
const kyc = await import("./kyc/route");
const own = await import("./own-providers/route");
const hooks = await import("./webhooks/route");
const { franchiseActing } = await import("@/server/auth/session");

const post = (body: unknown) => new Request("http://x/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("franchise acting for a customer", () => {
  it("is told apart from an admin view", () => {
    expect(franchiseActing({ impersonatorKind: "franchise" })).toBe(true);
    expect(franchiseActing({ impersonatorKind: "staff" })).toBe(false);
    expect(franchiseActing(null)).toBe(false);
  });

  it("gets 403 on bank, KYC, courier accounts and webhooks", async () => {
    session = { userId: "u_c", orgId: "org_c", impersonatorId: "u_fr", impersonatorKind: "franchise" };
    expect((await codBank.GET()).status).toBe(403);
    expect((await codBank.POST(post({ holderName: "Asha", accountNumber: "123456789", confirmAccount: "123456789", ifsc: "HDFC0001234" }))).status).toBe(403);
    expect((await kyc.POST(post({}))).status).toBe(403);
    expect((await own.POST(post({}))).status).toBe(403);
    expect((await hooks.PUT(post({ url: "https://example.test/hook" }))).status).toBe(403);
    expect((await hooks.PATCH()).status).toBe(403);
  });

  it("the customer themself still reaches the bank page", async () => {
    session = { userId: "u_c", orgId: "org_c", impersonatorId: null, impersonatorKind: null };
    expect((await codBank.GET()).status).toBe(200);
  });
});
