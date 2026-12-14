import { describe, expect, it } from "vitest";
import { DEFAULT_CADENCE, cadencePlan, chooseOwner, cleanCadence, cleanRules, fillMessage, matchRoute, nextCadenceStep, parseStep, stepKey } from "./sales360-cadence";

const start = new Date("2026-12-14T05:00:00Z");
const h = (n: number) => new Date(start.getTime() + n * 3600_000);

describe("contact plan: 5 messages + 5 calls", () => {
  it("message first, then the call of the same number", () => {
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 0, calls: 0 }, start)).toEqual({ kind: "msg", n: 1, dueAt: h(0) });
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 1, calls: 0 }, start)).toEqual({ kind: "call", n: 1, dueAt: h(0) });
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 1, calls: 1 }, start)).toEqual({ kind: "msg", n: 2, dueAt: h(24) });
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 2, calls: 1 }, start)).toEqual({ kind: "call", n: 2, dueAt: h(24) });
  });
  it("a call made before its message: the message is next; extra calls are capped", () => {
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 0, calls: 1 }, start)?.kind).toBe("msg");
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 3, calls: 9 }, start)).toEqual({ kind: "msg", n: 4, dueAt: h(120) });
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 5, calls: 3 }, start)).toEqual({ kind: "call", n: 4, dueAt: h(120) });
    expect(nextCadenceStep(DEFAULT_CADENCE, { msgs: 5, calls: 5 }, start)).toBeNull();
    expect(stepKey(null)).toBe("done");
    expect(parseStep("call:3")).toEqual({ kind: "call", n: 3 });
    expect(parseStep("done")).toBeNull();
  });
  it("plan rows in order with done / due", () => {
    const rows = cadencePlan(DEFAULT_CADENCE, { msgs: 2, calls: 1 }, start, h(30));
    expect(rows.map((r) => `${r.kind}${r.n}`).slice(0, 4)).toEqual(["msg1", "call1", "msg2", "call2"]);
    expect(rows.filter((r) => r.done).length).toBe(3);
    expect(rows.find((r) => r.kind === "call" && r.n === 2)?.due).toBe(true);
    expect(rows.find((r) => r.kind === "msg" && r.n === 3)?.due).toBe(false);
  });
  it("settings are cleaned: empty text falls back, hours bounded", () => {
    const c = cleanCadence({ messages: [{ text: "  ", afterHours: -5 }, { text: "Hi {name}", afterHours: 9999 }], calls: [{ afterHours: "x" }] });
    expect(c.messages[0]).toEqual({ text: DEFAULT_CADENCE.messages[0].text, afterHours: 0 });
    expect(c.messages[1]).toEqual({ text: "Hi {name}", afterHours: 720 });
    expect(c.messages).toHaveLength(5);
    expect(c.calls[0].afterHours).toBe(0);
    expect(fillMessage("Hello {name}, I am {me}", "Chandrahan organic Farm", "Ankit Panchal")).toBe("Hello Chandrahan, I am Ankit");
  });
});

describe("assignment rules", () => {
  it("routes by business type / source / shipping type; first match wins", () => {
    const r = cleanRules({ people: [{ userId: "a", share: 2 }, { userId: "a", share: 5 }, { userId: "b", share: 0, dailyCap: "" }],
      routes: [{ field: "ship", value: "b2b", to: ["b"] }, { field: "source", value: "meta_form", to: ["a"] }, { field: "bad", value: "x", to: ["a"] }, { field: "business", value: "", to: ["a"] }] });
    expect(r.people).toEqual([{ userId: "a", share: 2, dailyCap: null }, { userId: "b", share: 1, dailyCap: null }]);
    expect(r.routes).toHaveLength(2);
    expect(matchRoute(r, { segment: "b2b", source: "meta_form" })?.to).toEqual(["b"]);
    expect(matchRoute(r, { segment: "b2c", source: "meta_form" })?.to).toEqual(["a"]);
    expect(matchRoute(r, { segment: "b2c", source: "website" })).toBeNull();
  });
  it("round robin by share, daily cap respected, smart by open leads", () => {
    const c = (id: string, share: number, today: number, open = 0, cap: number | null = null, lastAt = 0) => ({ id, share, dailyCap: cap, today, open, lastAt });
    expect(chooseOwner([c("a", 1, 2), c("b", 1, 1)], "round_robin")).toBe("b");
    expect(chooseOwner([c("a", 2, 2), c("b", 1, 1)], "round_robin")).toBe("a"); // 2/2 = 1 ≤ 1/1, then longest ago
    expect(chooseOwner([c("a", 1, 0, 0, null, 50), c("b", 1, 0, 0, null, 10)], "round_robin")).toBe("b");
    expect(chooseOwner([c("a", 1, 5, 0, 5), c("b", 1, 9)], "round_robin")).toBe("b");
    expect(chooseOwner([c("a", 1, 5, 0, 5)], "round_robin")).toBeNull();
    expect(chooseOwner([c("a", 1, 0, 9), c("b", 1, 3, 2)], "smart")).toBe("b");
  });
});
