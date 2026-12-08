# Hiring: every allowed stage change

Generated from `src/lib/team/transitions.ts` by `scripts/team-transitions-doc.ts`. Do not edit by hand; change the table and run the script again.

The server refuses any stage change that is not listed here. Each change is written to the audit log with who did it and when.

## Hiring request

Final stages (no further change): Rejected (`rejected`), Closed (`closed`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Draft (`draft`), Changes requested (`changes_requested`) | `submit` | Waiting for approval (`submitted`) | Department Manager or HR Manager who raised it | `requisition.edit` | Role title, headcount, employment type and reporting manager are filled; Salary band minimum is not above the maximum | `staff_action_needed` | Fix the missing fields and submit again. Drafts are kept. |
| Waiting for approval (`submitted`) | `approve` | Approved (`approved`) | Super Admin (headcount approval) | `requisition.approve` | The approver is not the person who raised the request; The request has not been edited since it was submitted | none | If it was edited meanwhile, the approval is cancelled and a new one is requested automatically. |
| Waiting for approval (`submitted`) | `request_changes` | Changes requested (`changes_requested`) | Super Admin | `requisition.approve` | A reason is given | `staff_action_needed` | The requester edits and submits again. |
| Waiting for approval (`submitted`) | `reject` | Rejected (`rejected`) | Super Admin | `requisition.reject` | A reason is given | `staff_action_needed` | Raise a new request; a rejected one is kept for the record. |
| Approved (`approved`) | `close` | Closed (`closed`) | HR Manager or Super Admin | `requisition.edit` | A reason is given | none | Raise a new request if the role is needed again. |

## Opening

Final stages (no further change): Filled (`filled`), Closed (`closed`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Open (`open`) | `pause` | Paused (`paused`) | HR Manager | `requisition.share` | nothing extra | none | Resume the vacancy; the application link works again. |
| Paused (`paused`) | `resume` | Open (`open`) | HR Manager | `requisition.share` | nothing extra | none | Pause it again. |
| Open (`open`), Paused (`paused`) | `close` | Closed (`closed`) | HR Manager | `requisition.share` | nothing extra | none | Publish a new vacancy from an approved request. |
| Open (`open`), Paused (`paused`) | `fill` | Filled (`filled`) | System, when the last opening is filled by a joining | not a staff permission (see who) | Employees joined for this vacancy = openings | none | If a joiner does not show, HR reopens by publishing again. |

## Application

Final stages (no further change): Rejected (`rejected`), Withdrawn (`withdrawn`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| New application (`received`) | `start_screening` | In screening (`screening`) | HR Staff or HR Manager | `application.edit` | nothing extra | none | No harm: move on or put on hold. |
| New application (`received`), In screening (`screening`) | `shortlist` | Shortlisted (`shortlisted`) | HR Staff or HR Manager | `application.edit` | nothing extra | `application_shortlisted` | Put on hold or reject with a reason. |
| New application (`received`), In screening (`screening`), Shortlisted (`shortlisted`), Interviewing (`interviewing`) | `hold` | On hold (`on_hold`) | HR Staff or HR Manager | `application.edit` | A reason is given (internal) | none | Resume to continue from screening. |
| On hold (`on_hold`) | `resume` | In screening (`screening`) | HR Staff or HR Manager | `application.edit` | nothing extra | none | Put on hold again. |
| New application (`received`), In screening (`screening`), Shortlisted (`shortlisted`) | `request_info` | Information requested (`info_requested`) | HR Staff or HR Manager | `application.send` | The question for the candidate is written | `info_requested` | Mark the information as received when the candidate replies by any channel. |
| Information requested (`info_requested`) | `info_received` | In screening (`screening`) | HR Staff, HR Manager, or the candidate replying in their portal | `application.edit` | nothing extra | none | Request information again if it is incomplete. |
| Shortlisted (`shortlisted`), In screening (`screening`) | `interview_scheduled` | Interviewing (`interviewing`) | System, when the first interview is scheduled | not a staff permission (see who) | An interview exists for this application | none | Cancel the interview and put the application on hold. |
| Interviewing (`interviewing`) | `select` | Selected (`selected`) | HR Manager (final HR decision) | `decision.create` | At least one interview is completed; A final HR decision of "recommend" is recorded with a summary | none | Selection only allows an offer to be drafted. Reject with a reason if it was a mistake. |
| New application (`received`), In screening (`screening`), Shortlisted (`shortlisted`), On hold (`on_hold`), Information requested (`info_requested`), Interviewing (`interviewing`), Selected (`selected`) | `reject` | Rejected (`rejected`) | HR Manager or Super Admin (a named person; never automatic) | `application.reject` | An internal reason is given; A separate message for the candidate is written or the default is confirmed; Any open offer is revoked first | `application_declined` | A rejection is final. The candidate may apply to another vacancy. |
| New application (`received`), In screening (`screening`), Shortlisted (`shortlisted`), On hold (`on_hold`), Information requested (`info_requested`), Interviewing (`interviewing`), Selected (`selected`) | `withdraw` | Withdrawn (`withdrawn`) | The candidate, from their portal | not a staff permission (see who) | The candidate is signed in and owns the application | none | Final. The candidate may apply again to another vacancy. |

## Interview

Final stages (no further change): Completed (`completed`), Cancelled (`cancelled`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Scheduled (`scheduled`), Rescheduled (`rescheduled`), No-show (`no_show`) | `reschedule` | Rescheduled (`rescheduled`) | HR Staff or HR Manager | `interview.edit` | New start and end time, end after start; A reason is given | `interview_rescheduled` | Reschedule again; reminders follow the new time. |
| Scheduled (`scheduled`), Rescheduled (`rescheduled`) | `complete` | Completed (`completed`) | HR Staff, HR Manager or a panel member | `interview.edit` | nothing extra | none | Scorecards stay open for the panel. |
| Scheduled (`scheduled`), Rescheduled (`rescheduled`) | `no_show` | No-show (`no_show`) | HR Staff, HR Manager or a panel member | `interview.edit` | nothing extra | none | Reschedule, or reject the application with a reason. |
| Scheduled (`scheduled`), Rescheduled (`rescheduled`), No-show (`no_show`) | `cancel` | Cancelled (`cancelled`) | HR Staff or HR Manager | `interview.edit` | A reason is given | none | Schedule a new interview for the same round. |

## Offer

Final stages (no further change): Accepted (`accepted`), Declined (`declined`), Expired (`expired`), Revoked (`revoked`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Draft (`draft`) | `submit` | Waiting for founder approval (`pending_approval`) | HR Manager | `offer.edit` | The application is selected; Pay structure, start date and template are filled; Perks are only from the approved catalogue; If pay is outside the salary band, a written reason is given (flagged out of band) | `staff_action_needed` | Approver can request changes; the offer returns to draft. |
| Waiting for founder approval (`pending_approval`) | `approve` | Approved (`approved`) | Super Admin (founder approval, every offer) | `offer.approve` | The approver is not the person who drafted the offer; The second sign-in step was passed in the last 15 minutes; The offer version is the one that was submitted | none | Approved terms are frozen. Any material edit creates a new version and needs approval again. |
| Waiting for founder approval (`pending_approval`) | `request_changes` | Draft (`draft`) | Super Admin | `offer.approve` | A reason is given | `staff_action_needed` | HR edits and submits again. |
| Approved (`approved`) | `send` | Sent to candidate (`sent`) | HR Manager | `offer.send` | The PDF is generated from the approved version (its hash matches); A secure link is created for the candidate | `offer_sent` | Resend creates a fresh link and cancels the old one. |
| Sent to candidate (`sent`) | `accept` | Accepted (`accepted`) | The candidate, through their secure link | not a staff permission (see who) | The link is active and not expired; The offer has not expired | none | Acceptance starts the signature request. If signing fails, HR resends. |
| Sent to candidate (`sent`) | `decline` | Declined (`declined`) | The candidate, through their secure link | not a staff permission (see who) | The link is active and not expired | none | HR may draft an amended offer (a new version). |
| Sent to candidate (`sent`) | `expire` | Expired (`expired`) | System, at the expiry time | not a staff permission (see who) | Expiry time has passed with no response | none | HR may draft a new version, which needs approval again. |
| Draft (`draft`), Waiting for founder approval (`pending_approval`), Approved (`approved`), Sent to candidate (`sent`) | `revoke` | Revoked (`revoked`) | HR Manager or Super Admin | `offer.revoke` | A reason is given | none | All links for the offer stop working at once. Draft a new version if needed. |

## Signature

Final stages (no further change): Signed (`signed`), Declined (`declined`), Expired (`expired`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Requested (`requested`) | `sign` | Signed (`signed`) | E-sign provider callback (verified), or the labelled simulation in development | not a staff permission (see who) | Callback signature is valid; The provider event was not processed before; The signed document hash equals the approved offer version | `kyc_requested` | A repeated callback is ignored. A forged one is rejected and logged. |
| Requested (`requested`) | `decline` | Declined (`declined`) | E-sign provider callback (verified) | not a staff permission (see who) | Callback signature is valid | none | HR contacts the candidate; a new request can be made by resending the offer. |
| Requested (`requested`) | `expire` | Expired (`expired`) | System or provider | not a staff permission (see who) | nothing extra | none | Resend the offer to create a new request. |

## Joining document

Final stages (no further change): Verified (`verified`), Rejected (`rejected`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Requested (`requested`), Needs correction (`needs_correction`) | `submit` | Waiting for approval (`submitted`) | The candidate, from their portal | not a staff permission (see who) | The offer is signed; The file is a PDF, JPG or PNG up to 5 MB; When re-uploading, the previous attempt is kept | `kyc_submitted` | Upload again if the wrong file was chosen, before HR reviews it. |
| Waiting for approval (`submitted`) | `verify` | Verified (`verified`) | HR Manager (a named person) | `kyc.approve` | The reviewer holds the KYC documents field grant; The second sign-in step was passed | none | Reopen with a reason if verified by mistake. |
| Waiting for approval (`submitted`) | `needs_correction` | Needs correction (`needs_correction`) | HR Manager | `kyc.reject` | A reason the candidate can understand is given | `kyc_correction` | The candidate uploads again with a note. |
| Waiting for approval (`submitted`) | `reject` | Rejected (`rejected`) | HR Manager | `kyc.reject` | A reason is given | `kyc_correction` | HR can request the document again, which opens a new attempt. |
| Verified (`verified`), Rejected (`rejected`) | `reopen` | Needs correction (`needs_correction`) | HR Manager | `kyc.reject` | A reason is given (recorded in the audit log) | `kyc_correction` | The candidate uploads again. |

## Employee

Final stages (no further change): Active (`active`), No-show (`no_show`), Exited (`exited`).

| From | Action | To | Who may do it | Permission checked | Must be true first | Messages sent | If it goes wrong |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Joining pending (`pending_joining`), Joining deferred (`deferred`) | `activate` | Active (`active`) | HR Manager, confirmed by name (joining approval) | `employee.create` | The offer is signed; Every required document is verified; The start date is confirmed; Required policies are accepted; The person confirming is authorised and it is not their own record | `joining_confirmed` | The action is safe to repeat: a second click returns the same employee. |
| Joining pending (`pending_joining`) | `defer` | Joining deferred (`deferred`) | HR Manager | `employee.edit` | A new start date and a reason are given | none | Activate on the new date, or mark no-show. |
| Joining pending (`pending_joining`), Joining deferred (`deferred`) | `no_show` | No-show (`no_show`) | HR Manager | `employee.edit` | A reason is given | none | Final for this offer. The vacancy stays open for another candidate. |
