# GST Compliance Configuration: for the Chartered Accountant

Vishwaship Technology Solutions (proprietor Monty Panchal), GSTIN 05CZSPP7978K3Z3, Haridwar, Uttarakhand.
Prepared 22 December 2026. This is a working paper for the CA's decision, not a legal opinion.

The platform does not issue automatic monthly tax invoices until decisions 1 to 4 below are recorded in **Admin → GST Accounts → CA Approvals** (with your name, the reference of your letter or e-mail, and preferably the paper) and the owner switches live billing on.

How sure each legal point is: **[O]** read in an official document or a copy of it, **[S]** read in a secondary source, **[NC]** not confirmed. The consolidated official PDFs we read are old (Act: September 2020, Rules: June 2021), so please check the live text before signing.

## What we ask you to decide

| # | Decision | Needed before live billing | Recorded as |
|---|---|---|---|
| 1 | SAC, rate and place-of-supply rule of every service (table below) | Yes | Tax classification |
| 2 | Is unused wallet money an advance for services, or a genuine refundable deposit? | Yes | Wallet recharges: advance / deposit |
| 3 | Do section 52 (TCS, GSTR-8) or section 9(5) apply? | Yes | E-commerce operator: applies / does not apply |
| 4 | How earlier months, missing invoices and old long numbers are corrected | Yes | Earlier months |
| 5 | Place of supply for customers without a GSTIN | No (default: customer's address) | Unregistered place of supply |
| 6 | Date of the monthly invoice | No (default: last day of the billed month) | Invoice date |

## 1. Services as billed today

All are set at 18% forward charge, on the full selling price (Vishwaship as principal). They are today's live treatment, **pending your approval**.

| Service | SAC used | Question for you |
|---|---|---|
| Courier shipping, RTO, extra weight, COD handling charge | 996812 | Courier services at 18% [O]. Is each courier-partner shipment a "courier service"? B2B cargo / LTL may instead be goods transport (5% without credit or 18%) or multimodal (5% / 18%). |
| Same-day local delivery | 996813 | **Biggest risk.** From 1 November 2026 notifications 06/2026-CT(R) and 09/2026-CT(R) treat "delivery services, other than postal and courier" separately: 5% without credit in some cases, and under section 9(5) the operator pays [O, copy]. "Courier" is not defined there. |
| WhatsApp, NDR calls, notifications | 998429 | No code names WhatsApp messages. 998429 and 998419 are candidates [NC]. |
| Online Store fee, store plan and subscription | 998439 | Online software; 998314 / 998315 are alternatives. |
| Early COD fee | 997159 | Is it a taxable service fee or partly interest? |
| Marketing and other services | 998361 where used, else as entered | Advertising 998361 / 998365. |

A change is a new row with a start date in **Tax Setup**. It is used only after you approve it, and never changes an issued invoice.

## 2. Wallet recharges

- Advances for services are taxable when received; the relief in notification 66/2017 is only for goods [O].
- A deposit is not consideration until it is applied, section 2(31) proviso [O].
- We found no ruling on a closed prepaid wallet used for several services [NC]. Voucher rules in sections 12(4) and 13(4) were omitted from 1 October 2025 [S]; see also Circular 243/37/2024 [O].

**If you choose "advance":** for each month from the approval on, the platform makes one receipt voucher (RV series, Rule 50) per customer for money received in the month and unused at its end, and an adjustment when later invoices use it. These feed GSTR-1 tables 11A and 11B. The instructions of tables 11A/11B on netting within a month are [NC]: please confirm. Money already in wallets on the approval date is **not** vouchered by the platform; tell us how to treat it.

**If you choose "deposit":** the balance stays a liability, no GST until it is used. This should reflect the real terms: refundable on request. It must not be chosen only to postpone tax.

## 3. E-commerce operator

- Vishwaship runs the store software **and**, for COD orders, the couriers collect the buyer's money, which Vishwaship then releases to the merchant. If this is "collecting the consideration" for supplies made through an electronic platform, section 52 TCS (0.5% in total from 10 July 2024, notification 15/2024-CT [O]) and GSTR-8 apply. See Circular 194/06/2023 on several operators in one sale.
- Prepaid store orders go to the merchant's own gateway account.
- If you decide "applies", the platform records it but **does not calculate TCS or GSTR-8**. That work has to be specified with you first.

## 4. Earlier months

- Old invoice numbers such as `VS/INV/2026-27/00012` have more than the 16 characters allowed by Rule 46(b) [O]. New documents use `VS/26-27/00001`.
- Store fees taken from COD payouts, Early COD fees and same-day delivery charges were charged with GST but never put on a tax invoice. **GST Accounts → Earlier Months** lists the affected customers and amounts month by month. The first new invoice of a customer only covers the month it is made for; it does not pick up older months.
- The platform never makes a back-dated invoice. Please state the correction procedure (invoice now with interest, GSTR-1A, amendment, and so on).

## 5. Place of supply

- Goods transport including courier, section 12(8) IGST: registered customer → the customer's location; unregistered → where the goods are handed over for transport [O]. The default setting uses the customer's address for both; choose "handover" to use the pickup State for unregistered customers. The platform then makes separate invoices per State.
- Other services, section 12(2): the recipient's location.
- The return (RTO) leg is treated like the forward leg [NC].
- The delivery PIN is never used alone.

## 6. Invoice date

Invoices are made on the 1st for the month before. Rule 47 allows 30 days from the supply. For a shipment on the 1st of a 31-day month that means the 31st. "Continuous supply", section 31(5), needs a contract of more than three months with periodic payments. We found no express permission for one monthly invoice for a wallet customer [NC]. Options: dated the last day of the billed month (today's practice), or the day it is made.

## COD

COD collected from buyers is the merchant's sale. In the books it is a liability (account 2300), it is on no invoice and in no turnover, and the settlement statement says "NOT A TAX INVOICE". Under the signed customer agreement, payouts today deduct the Online Store fee, the Early COD fee and negative wallet balances. Those fees are now billed on the tax invoice as "settled from COD".

## Returns, credit and records

- GSTR-1 on the 11th and GSTR-3B on the 20th; under QRMP the 13th and, for Uttarakhand, the 24th [S]. The platform shows the monthly dates.
- HSN / SAC summary: 4 digits up to ₹5 crore turnover, 6 above [S]. The workbook prints 6.
- B2C large: inter-State invoices above ₹1 lakh from August 2024 [S].
- Credit notes: until 30 November after the financial year or the annual return, if earlier [S].
- Input credit counts in the working only if you marked the bill **eligible** and an uploaded GSTR-2B contains it. Section 16(2)(aa) and the 30 November limit were written from memory: please check. Bills unpaid for 180 days are listed.
- E-invoicing is required above ₹5 crore turnover [S]. The platform is not connected to an Invoice Registration Portal; it only stores an IRN you received from one.

## Sources

- CGST Rules: https://cbic-gst.gov.in/pdf/01062021-CGST-Rules-2017-Part-A-Rules.pdf · CGST Act: https://cbic-gst.gov.in/pdf/CGST-Act-Updated-30092020.pdf
- IGST Act: https://www.mahagst.gov.in/public/uploads/mvatservices/1760513935IGST_Act.pdf
- Advances: https://gstcouncil.gov.in/sites/default/files/e-version-gst-flyers/51_GST_Flyer_Chapter6.pdf
- SAC list: https://gstcouncil.gov.in/sites/default/files/2024-05/notification11-cgst-annexure.pdf · explanatory notes: https://gstcouncil.gov.in/sites/default/files/2024-02/explanatory_notes_01oct19.pdf
- Notification 15/2025-CT(R), copy: https://bcasonline.org/wp-content/uploads/2025/09/No.15-2025-Central-Tax-Rate.pdf
- Notifications 06/2026 and 09/2026-CT(R), copies: https://www.caalley.com/gst26/cgst-rate-notification-06.pdf, https://www.caalley.com/gst26/cgst-rate-notification-09.pdf
- Council press release, October 2026: https://www.gstcouncil.gov.in/sites/default/files/2026-10/press_release_0.pdf
