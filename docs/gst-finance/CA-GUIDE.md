# GST Accounts: guide for the CA

The owner makes a staff login with the role **ca** (Admin → Staff). It can read finance, see supplier bills, download reports, record CA decisions and approve months and returns. It cannot issue invoices, move money or close a month.

## Once, before live billing
1. Read [CA-CONFIGURATION.md](CA-CONFIGURATION.md).
2. **CA Approvals**: record each decision with your letter or e-mail reference.
3. **Tax Setup**: approving "Tax classification" approves all pending rows. Reject or replace single rows first if you disagree.
4. **Earlier Months**: look at each month and tell the owner the correction procedure.

## Every month
1. **Customer GSTINs**: see which registrations are not checked on the GST portal.
2. **Finance & GST → Courier Purchases**: mark each courier bill eligible, ineligible or blocked for credit.
3. **GSTR-2B**: upload the Excel or JSON of the month. Results: matched, tax differs, number differs, wrong GSTIN, duplicate, missing in our books, not reported by the supplier.
4. **Bank** and **COD**: open rows need an explanation.
5. **GST Returns**: Verified → CA approved → Exported (GSTR-1 + 3B workbook) → file on gst.gov.in → Filed (ARN + acknowledgement) → Reconciled.
   If a figure changes after "Verified", the page asks to verify again.
6. **Month Closing**: run the checks, approve; the owner closes. After that nothing can be dated in the month.
7. **Downloads**: books workbook (trial balance, P&L, balance sheet working, party balances, journal), sales and purchase registers, all PDFs.

## What the books contain
Automatic double entries from the wallet ledger, issued documents, courier bills and payments, COD receipts and payouts, Early COD fees, vouchers and matched bank rows. Entries are append-only; a change at the source posts the difference as a new entry.

Not in the platform, so you add them: capital, opening balances before the platform, fixed assets, depreciation, loans, salaries, cash, income tax and electronic cash / credit ledger movements.

| Account | Meaning |
|---|---|
| 1100 Customers | Issued invoices minus what wallets and COD paid. A credit balance = used, not invoiced yet |
| 1010 Gateway clearing | Recharges through a gateway until the settlement is matched in Bank |
| 1390 Input GST under review | GST on supplier bills without your decision |
| 2100 Wallets | Unused customer money |
| 2300 / 2310 COD payable / unidentified | Money of merchants. Never income |
| 2900 Adjustments to review | Wallet entries with no tax document behind them |

## Limits you should know
- GSTR-8 and section 9(5) figures are not calculated.
- No connection to the GST portal, an IRP or a bank: files are uploaded, results are typed in.
- Order of set-off under section 49 is done on the portal.
- Older documents without a stored tax split are split from the customer's present GSTIN; the reports mark them.
