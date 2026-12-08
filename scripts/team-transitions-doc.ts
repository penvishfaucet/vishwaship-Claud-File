/**
 * Writes docs/portal/hiring-transitions.md from the transition table the server enforces
 * (src/lib/team/transitions.ts), so the document cannot drift from the code.
 * Run: node node_modules/tsx/dist/cli.mjs scripts/team-transitions-doc.ts
 */
import { writeFileSync } from "node:fs";
import { TRANSITIONS, TERMINAL, STATUS_LABEL, type RecordType } from "../src/lib/team/transitions";

const TITLES: Record<RecordType, string> = {
  requisition: "Hiring request", vacancy: "Opening", application: "Application", interview: "Interview",
  offer: "Offer", signature: "Signature", kyc: "Joining document", employee: "Employee",
};
const label = (s: string) => (STATUS_LABEL[s] ? `${STATUS_LABEL[s]} (\`${s}\`)` : `\`${s}\``);
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

const out: string[] = [
  "# Hiring: every allowed stage change",
  "",
  "Generated from `src/lib/team/transitions.ts` by `scripts/team-transitions-doc.ts`. Do not edit by hand; change the table and run the script again.",
  "",
  "The server refuses any stage change that is not listed here. Each change is written to the audit log with who did it and when.",
  "",
];
for (const record of Object.keys(TITLES) as RecordType[]) {
  const rows = TRANSITIONS.filter((t) => t.record === record);
  if (!rows.length) continue;
  out.push(`## ${TITLES[record]}`, "", `Final stages (no further change): ${TERMINAL[record].map(label).join(", ")}.`, "",
    "| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const t of rows) {
    out.push(`| ${t.from.map(label).join(", ")} | \`${t.event}\` | ${label(t.to)} | ${cell(t.actor)} | ${t.permission ? `\`${t.permission[0]}.${t.permission[1]}\`` : "not a staff permission (see who)"} | ${cell(t.prerequisites.join("; ") || "nothing extra")} | ${t.messages.map((m) => `\`${m}\``).join(", ") || "none"} | ${cell(t.recovery)} |`);
  }
  out.push("");
}
writeFileSync("docs/portal/hiring-transitions.md", out.join("\n"));
console.log(`Wrote docs/portal/hiring-transitions.md (${TRANSITIONS.length} stage changes)`);
