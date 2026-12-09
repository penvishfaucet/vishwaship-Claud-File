# Admin guide — team portal

For the Super Admin (the owner, and one more trusted person). Everything here is under **Admin** in the menu, unless it says otherwise.

## Your first day

1. **People & roles** → "Add existing staff". Then for each person: role, department, manager.
2. **Departments** → make sure each department has a manager.
3. **People & roles** → add a second Super Admin. You cannot approve your own requests.
4. **Settings** → check offer and approval timings, and how long declined candidates are kept.
5. **Data and downloads** → check that today's backup exists.

## Roles in one line each

| Role | Can do |
|---|---|
| Super Admin | Everything. Final approval of offers, salaries and payroll |
| HR Manager | Hiring, people, attendance, leave, exits. Cannot see salary unless you grant it |
| HR Staff | Day-to-day hiring and requests. Cannot reject a candidate |
| Department Manager | Their own department: team, tasks, leave, and their workspace (Sales or Marketing) |
| Department Staff | Their own work, and their own leads or campaigns |
| Finance Manager | Checks payroll, approves bills and rate exceptions |
| Finance Staff | Prepares payroll, records bills and payments |
| Interviewer | Only the interviews they are on |

A person sees only their own department. Change what a role can do under **Permissions**. Every change needs a reason and is recorded.

## Protected information

Salary, KYC documents and bank details are hidden from everyone but you. To let someone see one of them: **People & roles** → the person → grant, with a reason and, if you wish, an end date. Each time such information is opened it is recorded under **Audit log → Views of protected information**.

## The second step ("Confirm it is you")

Asked before: seeing salary, KYC or bank details; changing permissions; approving an offer or a salary; releasing payroll; removing personal data. It lasts 15 minutes. It uses your authenticator app if you have set one up, otherwise a code sent to your work email.

## What only you can approve

- Every offer, and every salary on record.
- Every payroll release (after Finance has prepared and checked it).
- A campaign budget, expense or bill above your limits.
- A rate exception below the lowest margin Finance may approve.

Open **Approvals**. Each request says who asked, what it is, and by when. Approve, send back for changes, or reject (a note is needed for the last two).

## Adding staff with a sign-up link

1. Open **Staff sign-up links** and press **Send a new sign-up link**. Enter the person's name (email, role and department are optional). Copy the link and send it on WhatsApp or email. It works for 14 days.
2. The person confirms their mobile number by OTP, fills in basic, personal, address, identity, qualification, experience and bank details, uploads photo, Aadhaar, PAN, proof of age, proof of address, certificate and biodata, then reads and signs the staff agreement and presses **Submit for approval**. They get an email saying it has gone for approval.
3. You get a notice. Open the form, check the details, open the documents (you are asked to confirm it is you).
4. Fill in **role, department, monthly salary, start date, working days in a month, weekly off and daily timing** and press **Approve and add as staff**. The person is added as staff and gets an email with these terms and a link to set their password.
5. If something is wrong, use **Send back for correction** (they correct, sign again and resubmit) or **Decline**.

In practice mode the emails are simulated. The staff agreement text should be read once by your lawyer before you use it with real staff.

## Owner dashboard

One page: what is waiting for a decision, the sales pipeline, payments and COD, campaign spend, hiring, attendance today, and whether handoffs, automation and backups are healthy. Each box opens the screen where the work is done. Red numbers need attention.

You can give this page to a manager (**Permissions** → Owner dashboard → view). They will see only the parts and rows they could already see elsewhere.

## When someone is away

**People & roles** → the person → set a stand-in, with an end date. Their waiting approvals move to the stand-in. Nobody can approve their own request, with or without a stand-in.

## When someone leaves

HR starts the exit (HR → Exits). You approve it. On the last day HR completes the handover: open tasks, calls and approvals move to the named person and the portal roles close. **Also** switch off their staff login in the Admin console → Staff the same day.

## Automation

**Automation** lists every rule (reminders, escalations, daily tasks), whether it is on, and its last runs. You can switch a rule off or change its timing. Failed runs have a Retry button. No rule approves, pays or rejects anything.

The same page has the switch between **practice mode** (messages are stored and labelled "Simulated") and **live** (real email).

## Data and downloads

- **Backups**: one each night, kept 30 days. A button makes today's now. Bringing data back is done by the technical person from the runbook.
- **Keeping period**: declined and withdrawn candidates past the period are listed. "Remove their personal data" blanks who they were and deletes their files; it cannot be undone and asks for a reason and the second step.
- **Download limits**: how many downloads a person may make in a day, and the most rows in one file.
- **Download log**: who downloaded what, when, and how many rows.

## Audit log

Who did what, when, with the state before and after. It cannot be edited or deleted. Search by person, record or reason.

## Good habits

- Give the smallest access that lets a person do their work. Use an end date on grants.
- Never share a login. Each action is recorded against the person signed in.
- Look at the Owner dashboard each morning and the download log each week.
