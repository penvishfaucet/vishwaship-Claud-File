import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const answer = vi.hoisted(() => ({ fn: vi.fn() }));
vi.mock("@/server/security/safe-fetch", () => ({ safeFetch: answer.fn }));
const { lookupPincode } = await import("./pincode");

const reply = (j: unknown) => ({ ok: true, status: 200, json: async () => j });
const NONE = [{ Message: "No records found", Status: "Error", PostOffice: null }];

describe("PIN lookup", () => {
  beforeEach(() => answer.fn.mockReset());
  it("a PIN missing from the India Post list is not refused: state from the PIN, city left to the customer", async () => {
    answer.fn.mockResolvedValue(reply(NONE));
    expect(await lookupPincode("783386")).toEqual({ status: "found", city: "", state: "Assam", source: "offline", partial: true, unlisted: true });
    expect(answer.fn).toHaveBeenCalledTimes(2); // asked twice, then remembered
    await lookupPincode("783386");
    expect(answer.fn).toHaveBeenCalledTimes(2);
  });
  it("a PIN that belongs to no state stays invalid", async () => {
    answer.fn.mockResolvedValue(reply(NONE));
    expect(await lookupPincode("999999")).toEqual({ status: "not_found" });
    expect(await lookupPincode("012345")).toEqual({ status: "not_found" });
  });
  it("a listed PIN keeps its district", async () => {
    answer.fn.mockResolvedValue(reply([{ Status: "Success", PostOffice: [{ Name: "Barpara", District: "Bongaigaon", State: "Assam" }] }]));
    expect(await lookupPincode("783380")).toEqual({ status: "found", city: "Bongaigaon", state: "Assam", locality: "Barpara", source: "india_post" });
  });
});
