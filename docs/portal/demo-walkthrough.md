# Team portal demo walkthrough

Run on 2026-12-08. All people, contacts and documents are synthetic. Delivery mode: practice (mock).

## 1. Setting up the organisation

- **[SIMULATED]** **Asha (Super Admin)** passed the second sign-in step with a practice code (no email was sent).
- **Asha (Super Admin)** gave Charu the HR Manager role.
- **Asha (Super Admin)** gave Dev the HR Staff role.
- **Asha (Super Admin)** gave Gita the Finance Manager role.
- **Asha (Super Admin)** gave Hari the Finance Staff role.
- **Asha (Super Admin)** gave Indu the Interviewer role (Sales).
- **Asha (Super Admin)** gave Jai the Department Staff role (Sales).
- **Asha (Super Admin)** appointed Esha as Sales manager.
- **Asha (Super Admin)** appointed Farhan as Marketing manager.
- **Asha (Super Admin)** appointed Gita as Finance department manager as well (one person can hold two roles).
- **Asha (Super Admin)** allowed Charu (HR Manager) to see salary and KYC documents. Nobody else can.

## 2. Openings in all four departments

- **Esha (Sales Manager)** raised a hiring request for 2 × Sales Executive and sent it for headcount approval.
- **Asha (Super Admin)** approved the headcount for Sales Executive.
- **Charu (HR Manager)** published the vacancy for Sales Executive and got its application link.
- **Farhan (Marketing Manager)** raised a hiring request for 1 × Content Marketer and sent it for headcount approval.
- **Asha (Super Admin)** approved the headcount for Content Marketer.
- **Charu (HR Manager)** published the vacancy for Content Marketer and got its application link.
- **Gita (Finance Manager)** raised a hiring request for 1 × Accounts Assistant and sent it for headcount approval.
- **Asha (Super Admin)** approved the headcount for Accounts Assistant.
- **Charu (HR Manager)** published the vacancy for Accounts Assistant and got its application link.
- **Charu (HR Manager)** raised a hiring request for 1 × HR Coordinator and sent it for headcount approval.
- **Asha (Super Admin)** approved the headcount for HR Coordinator.
- **Charu (HR Manager)** published the vacancy for HR Coordinator and got its application link.

## 3. Candidates apply

- **[SIMULATED]** **Kiran Synthetic** confirmed their email with a practice code and applied. Reference VS-APP-00001. The acknowledgement message was simulated.
- **[SIMULATED]** **Lata Synthetic** confirmed their email with a practice code and applied. Reference VS-APP-00002. The acknowledgement message was simulated.
- **[SIMULATED]** **Manoj Synthetic** confirmed their email with a practice code and applied. Reference VS-APP-00003. The acknowledgement message was simulated.
- **[SIMULATED]** **Neha Synthetic** confirmed their email with a practice code and applied. Reference VS-APP-00004. The acknowledgement message was simulated.
- **[SIMULATED]** **Omkar Synthetic** confirmed their email with a practice code and applied. Reference VS-APP-00005. The acknowledgement message was simulated.
- **[SIMULATED]** **Pooja Synthetic** confirmed their email with a practice code and applied. Reference VS-APP-00006. The acknowledgement message was simulated.

## 4. Screening

- **Charu (HR Manager)** gave the six new applications to Dev (HR Staff) to screen. HR Staff can only work on applications assigned to them.
- **[SIMULATED]** **Dev (HR Staff)** screened and shortlisted Kiran, Lata, Neha and Omkar. Each got a (simulated) shortlisted message.
- **[SIMULATED]** **Charu (HR Manager)** declined Manoj with an internal reason. Manoj only sees the polite standard message.
- **[SIMULATED]** **Dev (HR Staff)** asked Pooja for information. She replies from her portal.

## 5. Interview, scorecards and the final decision (Kiran)

- **[SIMULATED]** **Dev (HR Staff)** scheduled Kiran's interview with Indu and Esha. Candidate and panel were told (simulated). Reminders are queued for 24 hours and 2 hours before.
- **[SIMULATED]** **Dev (HR Staff)** scheduled Lata's phone interview with Indu.
- **Dev (HR Staff)** marked Kiran's interview completed.
- **Indu (Interviewer)** submitted her scorecard. She can only see her own.
- **Esha (Sales Manager)** submitted her scorecard.
- **Charu (HR Manager)** recorded the final decision: Kiran is selected.

## 6. Offer, approval and signature (Kiran)

- **[SIMULATED]** **Charu (HR Manager)** passed the second sign-in step with a practice code.
- **Charu (HR Manager)** drafted the offer (inside the pay band) and sent it for approval. Pay is stored encrypted.
- **Asha (Super Admin)** approved the offer after the second sign-in step.
- **[SIMULATED]** **Charu (HR Manager)** sent the offer. The PDF was generated from the approved version; the candidate got a secure link (message simulated).
- **Kiran (candidate)** opened the secure link and accepted the offer.
- **[SIMULATED]** **Kiran (candidate)** pressed “Simulate signature”. A mock provider callback was verified and processed; no real e-signature exists.

## 7. Joining documents and activation (Kiran)

- **[SIMULATED]** **Kiran (candidate)** uploaded each joining document (generated placeholder files, not real documents).
- **Charu (HR Manager)** verified every document (needs the KYC permission and the second sign-in step; each file opening is recorded).
- **Kiran (candidate)** accepted the code of conduct and confidentiality policy (draft wording, pending legal review).
- **Charu (HR Manager)** confirmed joining. Employee VS-0009 was created once, with Sales department access and Esha as manager.
- **Charu (HR Manager)** pressed the button a second time by mistake: nothing was created twice (still VS-0009).
- **System** ran the automation round: 0 rule run(s), 0 failed. The first-week checklist was created for the new employee.

## 8. A second offer left waiting for approval (Neha, Marketing)

- **Charu (HR Manager)** sent Neha's offer for approval. It is above the pay band, so a written reason was required. It is waiting in Approvals.

## Where things stand

| Person | Department | Stage |
| --- | --- | --- |
| Kiran Synthetic | Sales | Joined (employee active) |
| Lata Synthetic | Sales | Interview scheduled |
| Manoj Synthetic | Sales | Declined |
| Neha Synthetic | Marketing | Offer waiting for founder approval (outside pay band) |
| Omkar Synthetic | Finance | Shortlisted |
| Pooja Synthetic | HR | Information requested |

Sign in as any demo person at `/admin/login/` (logins are in `.data/team-demo-credentials.txt`). Candidates sign in at `/candidate/login/` with `candidate1@example.test` … `candidate6@example.test`; the practice code is shown on screen.
