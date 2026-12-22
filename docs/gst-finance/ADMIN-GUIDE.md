# GST Accounts: admin guide

Admin → Finance → **GST Accounts**. Customers see **Billing → GST & Billing**.

| Tab | Use |
|---|---|
| Dashboard | Sales, GST, purchases, balances, charts. Every card opens its rows |
| Invoices | Prepare draft → preview → approve → issue. Upload an old invoice with its original PDF, then Publish. E-mail, PDF |
| Tax Setup | SAC and rate per service from a date. Works after CA approval |
| Ledger & Reports | Trial balance, and every account by customer or supplier |
| Bank | Upload the statement (Excel .xlsx or CSV); decide the open rows |
| COD | Opening, received, paid, still to pay per customer; problems |
| GSTR-2B | Upload the portal file and see differences |
| GST Returns | Figures, steps, ARN |
| Month Closing | Checks, CA approval, close |
| CA Approvals | The CA's decisions and the live billing switch |
| Earlier Months | Read-only check of old months |
| Customer GSTINs | Mark a GSTIN verified after looking it up on gst.gov.in |
| Store Fee | Rate per customer or plan; fee return after a buyer's return |
| Downloads | Files for the CA |

## Who can do what
| Role | Rights |
|---|---|
| owner | Everything, including closing a month and switching live billing |
| finance | Invoices, uploads, bank, review. Not CA approvals, not closing |
| ca | Reports, GSTR-2B upload, returns, CA approvals |
| customer | Only the customer's own documents and downloads |

Every action is in the audit log.

## Rules that the system enforces
- An issued invoice, note, voucher or CA decision cannot be edited or deleted, also not in the database. Use a credit or debit note.
- Numbers run without gaps per financial year: VS (invoice), VC (credit note), VD (debit note), RV (receipt voucher).
- No document in a closed month.
- "Filed" needs the ARN and the acknowledgement. "Matched" needs a row from an uploaded GSTR-2B.
- COD and recharges are never sales.

## What runs by itself
| When | What |
|---|---|
| 1st of the month | Monthly invoices, only when live billing is on |
| Daily after 9:00 | Books updated; reminders for returns, missing courier bills, bank rows, GSTR-2B, CA approvals; customers with an incomplete GST profile |
| On request | Big ZIP / PDF / book downloads |

## Before the first deployment
Migration `0129_gst_finance` only adds tables, columns and protection triggers; it does not change issued documents. **Take a database backup first** (Neon: create a branch of the main database; see [DISASTER-RECOVERY.md](../DISASTER-RECOVERY.md)). Rollback: `migrations/rollback/0129_gst_finance.down.sql`; it removes the new tables with their data.

## Not included
Sending returns to the GST portal, making an IRN, bank feeds, TCS / GSTR-8 calculation.
