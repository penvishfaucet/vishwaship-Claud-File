import { describe, expect, it } from "vitest";
import { renderTemplateBody, templateDef } from "@/lib/team/templates";
import { JOINING_SIGNATURE, teamEmail } from "./email-layout";

/** Synthetic values only. */
const fill = (key: string, vars: Record<string, string>) => {
  const d = templateDef(key)!;
  const all = { company_name: "Vishwaship Technology Solutions", candidate_name: "Kiran Synthetic", ...vars };
  return { subject: renderTemplateBody(d.subject!, all), body: renderTemplateBody(d.email!, all), templateKey: key };
};
const LINK = "https://vishwaship.in/join/AbCdEf_synthetic_token_123/";

describe("branded portal emails", () => {
  it("the joining invitation has the logo, a button for the link, the founder's signature and a plain-text copy", () => {
    const e = teamEmail(fill("staff_join_invite", { portal_link: LINK, due_date: "24 Dec 2026" }));
    expect(e.subject).toBe("Your joining form for Vishwaship Technology Solutions");
    expect(e.html).toContain("/brand/vishwaship-logo-on-dark.png");
    expect(e.html).toContain(`href="${LINK}"`);
    expect(e.html).toContain("Fill in my joining form");
    expect(e.html).toContain("Joining invitation");
    for (const s of [JOINING_SIGNATURE.name, "Founder &amp; CEO", "+91 63984 75325", "tel:+916398475325", "wa.me/916398475325"]) expect(e.html).toContain(s);
    // the long link is shown once as a fallback under the button, not in the middle of the sentence
    expect(e.html.split(LINK).length - 1).toBe(3); // button, fallback href, fallback text
    expect(e.text).toContain(LINK);
    expect(e.text).toContain("Tanmay Panchal\nFounder & CEO, Vishwaship Technology Solutions\nPhone / WhatsApp: +91 63984 75325");
  });

  it("the approval email shows the appointment terms as a table and the password link as a button", () => {
    const e = teamEmail(fill("staff_join_approved", {
      employee_code: "VS-0010", role_title: "Sales Executive", department: "Sales", start_date: "4 Jan 2027",
      pay_table: "Monthly salary: ₹18,000 (before the deductions the law requires)\nWorking days: 26 days in a month\nWeekly off: Sunday\nTiming: 10:00 am to 7:00 pm",
      portal_link: "https://vishwaship.in/admin/setup-password/?token=synthetic",
    }));
    expect(e.html).toContain("Set my password");
    for (const v of ["VS-0010", "Sales Executive", "₹18,000", "26 days in a month", "Sunday", "10:00 am to 7:00 pm"]) expect(e.html).toMatch(new RegExp(`<td[^>]*>${v.replace(/[()]/g, "\\$&")}`));
    expect(e.html).toContain(JOINING_SIGNATURE.name);
  });

  it("whatever a person typed is shown as text, never as HTML", () => {
    const e = teamEmail(fill("staff_join_changes", { reference_id: "VS-JOIN-0009", correction_reason: "<script>alert(1)</script> PAN photo is blurred", portal_link: LINK }));
    expect(e.html).not.toContain("<script>");
    expect(e.html).toContain("&lt;script&gt;");
  });

  it("other portal emails get the same look but no founder signature", () => {
    const e = teamEmail({ subject: "Leave approved", body: "Hi Asha,\n\nYour leave is approved.", templateKey: "leave_decision" });
    expect(e.html).toContain("/brand/vishwaship-logo-on-dark.png");
    expect(e.html).not.toContain(JOINING_SIGNATURE.phone);
    expect(e.text).toBe("Hi Asha,\n\nYour leave is approved.");
  });
});
