import { describe, expect, it } from "vitest";
import { crmHref, safeCrmNext } from "./crm-paths";

describe("crmHref: old app addresses open Sales360", () => {
  it.each([
    ["/crm/", "/admin/sales360/"], ["/crm/?source=app", "/admin/sales360/"], ["/crm/?appv=1", "/admin/sales360/"], ["/crm/more/", "/admin/sales360/"],
    ["/crm/lead/ld_1/", "/admin/sales360/lead/ld_1/"], ["/crm/work/", "/admin/sales360/work/?cat=all"],
    ["/crm/leads/", "/admin/sales360/leads/"], ["/crm/leads/?q=ravi", "/admin/sales360/leads/?q=ravi"], ["/crm/leads/?x=hot", "/admin/sales360/crm/leads/?x=hot"],
    ["/crm/whatsapp/", "/admin/chats/"], ["/crm/chat/ld_1/", "/admin/chats/?lead=ld_1"], ["/crm/bulk/?job=j1", "/admin/sales360/crm/leads/"],
    ["/crm/team/u1/?tab=calls", "/admin/sales360/crm/team/u1/?tab=calls"], ["/crm/reports/missing-summaries/", "/admin/sales360/crm/reports/missing-summaries/"],
    ["/crm/login/", "/crm/login/"], ["/admin/sales360/tasks/", "/admin/sales360/tasks/"], ["https://meet.google.com/x", "https://meet.google.com/x"],
  ])("%s → %s", (a, b) => expect(crmHref(a)).toBe(b));
});
describe("safeCrmNext", () => {
  it("keeps CRM screens only", () => {
    expect(safeCrmNext("/crm/lead/1/")).toBe("/crm/lead/1/");
    expect(safeCrmNext("/admin/sales360/tasks/")).toBe("/admin/sales360/tasks/");
    for (const bad of ["//evil.com/crm/", "https://evil.com", "/admin/staff/", "/crm/login/", null, "/crm/\\evil"]) expect(safeCrmNext(bad)).toBe("/crm/");
  });
});
