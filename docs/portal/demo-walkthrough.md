# Team portal demo walkthrough

Run on 2026-12-09. All people, contacts and documents are synthetic. Delivery mode: practice (mock).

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
- **System** ran the automation round: 4 rule run(s), 0 failed. The first-week checklist is created by the joining rule as soon as the employee is activated.

## 8. A second offer left waiting for approval (Neha, Marketing)

- **Charu (HR Manager)** sent Neha's offer for approval. It is above the pay band, so a written reason was required. It is waiting in Approvals.

## 9. Daily work (Phase 2)

- **[SIMULATED]** **Esha (Sales Manager)** gave Jai a task with a three-step checklist, due today. Jai was told (message simulated).
- **Jai (Sales Staff)** ticked the first step. The task moved to “in progress” by itself.
- **Esha (Sales Manager)** has one task for Jai that was due yesterday, so the overdue escalation has something to show.
- **Esha (Sales Manager)** created a task for “the next free person”. The portal gave it to whoever in Sales is available with the least open work.
- **Esha (Sales Manager)** set a repeating task for every working day. The portal creates it each morning for each Sales staff member; people on approved leave are skipped.
- **Jai (Sales Staff)** checked in for the day.
- **Esha (Sales Manager)** approved Jai's one-day leave. It went into attendance and reduced the balance by itself.
- **Indu (Interviewer, Sales)** asked for a long leave. It is longer than a manager may approve, so it is waiting for HR in Approvals.
- **Jai (Sales Staff)** logged “no answer” on a prospect call. The next follow-up call was created by itself for the next working day.
- **Charu (HR Manager) and Esha (Sales Manager)** posted announcements: one for everyone, one for the Sales team only.
- **Jai (Sales Staff)** asked HR for a letter from My profile. It is waiting under Employee requests.
- **Esha (Sales Manager)** raised an Add Staff request to transfer Hari to Sales. Nothing changes yet: it is with HR, and then needs Super Admin approval.
- **[SIMULATED]** **Gita (Finance Manager)** added a placeholder payslip for Jai after the second sign-in step. Only Jai and authorised Finance staff can open it.
- **System** ran the automation rounds: 6 rule run(s), 0 failed. Kiran's onboarding (first-week task, welcome call, the manager's orientation task) was created at activation; overdue tasks were escalated; managers get a digest on working mornings and evenings.

## 10. Department workspaces (Phase 4)

- **Farhan (Marketing Manager)** planned a campaign, sent a creative for approval (his own creative goes to the Super Admin) and asked Finance for a budget. Nothing is spent and no ad platform is called.
- **[SIMULATED]** **System** took in two synthetic leads: one through the campaign tracking link, one with a source it does not recognise (kept as unknown, never guessed).
- **Farhan (Marketing Manager)** handed the first lead to Jai in Sales. Jai has a call to make within 2 hours.
- **Jai (Sales Staff)** filled in discovery, drafted a quote below the standard margin and asked for a rate exception. The quote cannot be sent until Finance decides. No price was changed.
- **Jai (Sales Staff)** claimed a small expense. It is waiting for his manager.
- **Hari (Finance Staff)** recorded a bill. It cannot be marked paid until the Finance Manager approves it.
- **[SIMULATED]** **Charu (HR Manager)** entered a salary for three existing staff; Asha (Super Admin) approved each with the second sign-in step. Until then they could not be included in payroll.
- **[SIMULATED]** **Charu (HR Manager)** recorded synthetic attendance for 2026-11: Jai for the whole month, Esha for 20 days. Hari has none, so his pay for the month works out to zero until HR corrects it.
- **Charu (HR Manager)** confirmed attendance for 2026-11 and sent it to Finance. Hari can now prepare payroll; Gita checks it; a Super Admin releases it. Nothing is paid by the portal.

## 11. Owner dashboard, downloads and keeping periods (Phase 5)

- **[SIMULATED]** **System** aged 1 declined application to 200 days, so it shows as due for removal under Admin → Data and downloads. Nothing is removed until the Super Admin presses the button.
- **Esha (Sales Manager)** downloaded her open leads (1 rows). The download is in the download log and the audit log.
- **Asha (Super Admin)** can open the Owner dashboard: approvals waiting, pipeline, payments and COD, campaign spend, hiring, attendance, and whether backups and automation are running.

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
