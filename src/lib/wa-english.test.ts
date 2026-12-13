import { describe, expect, it } from "vitest";
import { OLD_WA_TEMPLATE_TEXT, WA_TEMPLATES, upgradeQuickMessages } from "./crm";
import { ORG_SETTING_SCHEMAS } from "./org-settings";

describe("default WhatsApp messages are formal English (owner 2026-12-14)", () => {
  it("built-in quick messages have no Hinglish; a saved old default moves to English, an edited one stays", () => {
    for (const m of WA_TEMPLATES) expect(m.text, m.key).not.toMatch(/[ऀ-ॿ]|\b(aap|aapka|kijiye|dijiye|batayein|hai|ji)\b/i);
    const saved = [
      { key: "intro", label: "x", text: OLD_WA_TEMPLATE_TEXT.intro },
      { key: "followup", label: "y", text: "My own follow-up" },
    ];
    const up = upgradeQuickMessages(saved);
    expect(up[0].text).toBe(WA_TEMPLATES.find((t) => t.key === "intro")!.text);
    expect(up[1].text).toBe("My own follow-up");
  });
  it("buyer messages: a saved Hindi language choice reads as English", () => {
    expect(ORG_SETTING_SCHEMAS.cod_message.parse({ language: "hi" }).language).toBe("en");
    expect(ORG_SETTING_SCHEMAS.cod_message.parse({}).language).toBe("en");
  });
});
