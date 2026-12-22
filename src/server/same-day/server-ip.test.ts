import { beforeEach, describe, expect, it, vi } from "vitest";

const safeFetch = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/server/security/safe-fetch", () => ({ safeFetch: (...a: unknown[]) => safeFetch(...a) }));
import { serverIp } from "./server-ip";

const answer = (ipify: () => string, trace: () => string) => safeFetch.mockImplementation(async (url: string) => new Response(url.includes("ipify") ? ipify() : `fl=1\nip=${trace()}\nts=1\n`));

describe("server IP for Porter's whitelist", () => {
  beforeEach(() => { safeFetch.mockReset(); });
  it("gives the address when every check agrees", async () => {
    answer(() => "8.8.4.4", () => "8.8.4.4");
    expect(await serverIp()).toEqual({ ok: true, message: "Server IP: 8.8.4.4 (same in all 6 checks)" });
  });
  it("warns when the server leaves through several addresses", async () => {
    answer(() => "8.8.4.4", () => "8.8.8.8");
    const r = await serverIp();
    expect(r.ok).toBe(false);
    expect(r.message).toContain("8.8.4.4, 8.8.8.8");
  });
  it("never shows something that is not an IPv4 address", async () => {
    answer(() => "<html>", () => "2a02::1");
    expect((await serverIp()).message).toContain("Could not find");
    safeFetch.mockRejectedValue(new Error("down"));
    expect((await serverIp()).ok).toBe(false);
  });
});
