# Vishwaship — Security Incident Response Policy

**Status:** In force.
**Approved by:** Monty Panchal (owner)  **Date:** 9 December 2026
**Review:** once a year, and after every incident.

## हिंदी सार

अगर ग्राहकों या खरीदारों का data (नाम, फ़ोन, पता, KYC, bank विवरण) चोरी हो जाए, गलत हाथ में चला जाए या खो जाए, तो:

1. जिसे भी पता चले, वह **तुरंत** Incident Owner को बताए (नीचे नाम और नंबर)।
2. **पहले 1 घंटे में** नुकसान रोका जाए: शक वाले login बंद, password और keys बदले जाएँ।
3. **6 घंटे के अंदर** CERT-In को रिपोर्ट दी जाए।
4. **72 घंटे के अंदर** Data Protection Board, जिन लोगों का data गया है उन्हें, और जिन Shopify stores का data शामिल है उन sellers तथा Shopify को बताया जाए।
5. हर घटना का लिखित रिकॉर्ड रखा जाए और बाद में कमी सुधारी जाए।

## 1. Scope

This policy covers every event that affects, or may affect, the confidentiality, integrity or availability of personal data held by Vishwaship: seller account and KYC data, bank details, shipment data (buyer name, phone, address), and data received from connected stores such as Shopify.

Examples: unauthorised login to the admin panel or a seller account, leaked API key or access token, lost or stolen staff device, data sent to the wrong party, database or file-storage exposure, malware, loss of data without a usable backup.

## 2. Roles

| Role | Person | Contact |
|---|---|---|
| Incident Owner (decides, approves notices) | Monty Panchal (owner) | 9997404427 |
| Technical Lead (contain, investigate, fix) | Anju Barua | 6398475325 |
| Grievance Officer (replies to affected people) | Grievance Officer, Vishwaship | support@vishwaship.com |

If a role is vacant, the Incident Owner holds it.

## 3. Severity

| Level | Meaning | Example |
|---|---|---|
| High | Personal data was, or probably was, seen or taken by someone not allowed | Admin account taken over; database dump exposed; store access token leaked |
| Medium | A weakness was found or an attack was blocked; no evidence data left | Repeated failed admin logins; key committed by mistake and rotated before use |
| Low | No personal data involved | Public page defaced; short outage |

## 4. Steps

1. **Report (immediately).** Anyone who notices a possible incident tells the Incident Owner by phone at once and writes to support@vishwaship.com with what they saw and when. Do not delete anything.
2. **Contain (within 1 hour).** Sign out all sessions of affected accounts and disable them; change the passwords; rotate affected secrets (database password, courier and payment API keys, store access tokens — for Shopify, disconnect the store so its token is wiped and ask the seller to reconnect; the Incident Owner and Technical Lead decide together whether the data-encryption key must also be changed); block the source IP where known; take the affected feature offline if the leak is ongoing.
3. **Assess (within 24 hours).** Using the audit log, server logs and provider dashboards, establish: what happened, from when to when, which data and how many people and sellers are affected, and whether the data was only exposed or actually taken. Record the severity.
4. **Notify (High severity).**
   - CERT-In: within 6 hours of noticing, at incident@cert-in.org.in.
   - Data Protection Board of India and each affected person: without delay and within 72 hours, as required by the Digital Personal Data Protection Act, 2023.
   - Affected sellers: within 72 hours, by email and in their portal — what happened, which of their buyers' data is involved, what we did, what they should do.
   - Shopify: when data received through the Shopify app is involved, inform Shopify Partner Support within 72 hours.
   - Courier, payment or hosting partners when their keys or systems are involved.
5. **Fix.** Remove the cause, restore data from backup if needed, and confirm the fix before bringing the feature back.
6. **Record and review (within 7 days).** Write a short report: timeline, cause, data and people affected, notices sent with dates, fixes made, and what will change so it does not happen again. Keep reports for 8 years.

## 5. Prevention we maintain

- All traffic over HTTPS; passwords stored only as hashes; bank details and third-party credentials encrypted.
- Staff access by role; staff passwords of at least 12 characters; sensitive actions (exports, acting as a customer, KYC review, payouts) written to the audit log.
- Secrets kept only in the hosting environment, never in the code repository.
- Access removed on the day a staff member leaves.

## 6. Contact for reports

support@vishwaship.com — Grievance Officer, Vishwaship, Haridwar, Uttarakhand, India.
