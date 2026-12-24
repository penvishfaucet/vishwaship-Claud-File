# Live Sheet (Sales360 → Simple CRM)

One tab per position for all leads, as a Google Sheet that stays in sync and as an Excel file.

- Rules and columns: `src/lib/live-sheet.ts`. Server: `src/server/sales360/live-sheet.ts`. Google side: `src/lib/live-sheet-script.ts`.
- The owner connects it once: the button makes a key (only its hash is stored in `pricing_settings`, key `sales360_live_sheet`) and shows the script to paste.
- Edits in the orange columns are sent at once; changes on the website reach the sheet within 5 minutes (account links up to 5 minutes more, by the reconcile job).
- Tabs of customers with an account follow KYC, first credited recharge and first booking; they cannot be set by hand.
- The key can only read this lead list and change salesman, note, follow-up and status. "Stop" or a new key ends the old sheet.
- Only leads are listed (owner 2026-12-24): people who came from an ad, staff's own entries and customers with an account. A plain WhatsApp chat stays in WhatsApp chats. The rule is `src/server/crm/shown.ts`, column `crm_leads.in_leads` (migration 0137).
