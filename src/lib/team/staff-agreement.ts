/**
 * Staff agreement shown and signed on the sign-up link. Plain words, one version number: change the text → raise
 * AGREEMENT_VERSION, so every signature stays tied to the exact text that was signed (its SHA-256 is stored).
 *
 * It is written to follow Indian law in general terms (Indian Contract Act 1872, Information Technology Act 2000,
 * Digital Personal Data Protection Act 2023, the POSH Act 2013, the applicable State Shops and Establishments Act and
 * the labour and tax laws on wages, provident fund, insurance, gratuity and TDS). It is NOT a substitute for a
 * lawyer: the company must have it reviewed for its State and its kind of staff before relying on it.
 */
export const AGREEMENT_VERSION = 1;

export interface AgreementTerms { probationMonths: number; noticeDays: number; probationNoticeDays: number; place: string }
export const AGREEMENT_DEFAULTS: AgreementTerms = { probationMonths: 3, noticeDays: 30, probationNoticeDays: 7, place: "the place of the Company's registered office in India" };

export interface AgreementParty { company: string; name: string; parentName: string; address: string; jobTitle: string; department: string; today: string }

/**
 * Agreement of a staff member added in Admin → Staff (src/lib/staff-joining.ts): the pay terms are known, so they are
 * printed inside it, and there is no joining form. Its own version: raise it when any wording below changes.
 */
export const DIRECT_AGREEMENT_VERSION = "2026-12-26";
export interface DirectAppointment { employeeCode: string; terms: Array<[string, string]> }

/** Without `direct` the text is byte for byte the one of the joining form (its fingerprint is stored with old signatures). */
export function agreementText(p: AgreementParty, t: AgreementTerms = AGREEMENT_DEFAULTS, direct?: DirectAppointment): string {
  const role = p.jobTitle ? `${p.jobTitle}${p.department ? ` (${p.department})` : ""}` : "the role told to the Staff Member by the Company";
  const noProbation = !!direct && !t.probationMonths;
  return [
    `STAFF AGREEMENT`,
    `Version ${direct ? DIRECT_AGREEMENT_VERSION : AGREEMENT_VERSION}. Made on ${p.today}.`,
    ``,
    `BETWEEN ${p.company} ("the Company")`,
    `AND ${p.name || "[name]"}${p.parentName ? `, son / daughter / spouse of ${p.parentName}` : ""}${p.address ? `, living at ${p.address}` : ""} ("the Staff Member").`,
    ...(direct ? [`Employee ID: ${direct.employeeCode}`, ``, `APPOINTMENT TERMS`, ...direct.terms.map(([k, v]) => `${k}: ${v}`)] : []),
    ``,
    `1. APPOINTMENT`,
    `1.1 The Company appoints the Staff Member as ${role}. The appointment starts on the start date in the Appointment Terms.`,
    direct ? `1.2 "Appointment Terms" means the terms printed at the top of this Agreement. They are part of it. New Appointment Terms take effect only when the Company offers them in writing and the Staff Member accepts them.`
      : `1.2 "Appointment Terms" means the written terms the Company sends to the Staff Member when it approves this joining form: the role, start date, salary, working days and working hours. The Appointment Terms are part of this Agreement. If the Staff Member does not agree with them, the Staff Member must say so in writing before the start date; starting work means the Staff Member accepts them.`,
    direct ? `1.3 This Agreement takes effect when the Staff Member signs it. It replaces earlier terms between the two sides about the same work; money already earned stays payable.`
      : `1.3 This Agreement takes effect only when the Company approves the joining form. If the Company does not approve it, neither side owes the other anything under it.`,
    ``,
    `2. PROBATION`,
    noProbation ? `2.1 There is no probation period.`
      : `2.1 The first ${t.probationMonths} months are a probation period. The Company may extend it once, in writing, by up to the same length.`,
    noProbation ? `2.2 The Staff Member is a confirmed member of staff from the start date.`
      : `2.2 The Staff Member is confirmed when the Company says so in writing, or when the probation period (and any extension) ends without notice of termination.`,
    ``,
    `3. DUTIES`,
    `3.1 The Staff Member will do the work of the role honestly and carefully, follow the lawful and reasonable instructions of the Company, and follow the Company's written policies as they are from time to time.`,
    `3.2 While employed, the Staff Member will not work for, or have a business interest in, any business that competes with the Company, and will tell the Company about any conflict of interest.`,
    `3.3 The Staff Member will record attendance, tasks and leave in the Company's systems truthfully.`,
    ``,
    `4. WORKING HOURS, WEEKLY OFF AND LEAVE`,
    `4.1 Working days and hours are as written in the Appointment Terms. They will stay within the limits of the Shops and Establishments Act that applies to the Company's establishment, including its rules on daily and weekly hours, rest intervals, a weekly day off and overtime.`,
    ...(direct ? [
      `4.2 The weekly off, the holidays on the Company's holiday list and the free leave written in the Appointment Terms are paid. Leave and holidays are never less than the law requires. The Staff Member tells the Company in the portal before a leave, and in an emergency as soon as possible.`,
      `4.3 Attendance. On every working day the Staff Member records the start and the end of work in the Company's portal with a selfie taken at that moment. The time of the Company's server counts. Recording attendance for someone else, or with an old or another person's picture, is falsifying records. If the camera or the portal does not work, the Staff Member writes the reason in the portal or tells the Company the same day, and nothing is cut for a fault that is not theirs.`,
      `4.4 Absence. A day of absence beyond the free leave is not paid: one day's salary is the monthly salary divided by the calendar days of that month. Coming late or leaving early is cut only in proportion to the time missed, as written in the Appointment Terms. No fine is taken on top of this.`,
      `4.5 The Staff Member sees their attendance, leave and the salary worked out from it in the portal, and may ask for a correction before the salary is paid and within 30 days after it.`,
    ] : [`4.2 Leave and holidays are as in the Company's leave policy, and never less than the law requires.`]),
    ``,
    `5. SALARY AND DEDUCTIONS`,
    direct ? `5.1 The salary, and any commission or incentive, are as written in the Appointment Terms. A fixed salary will not be less than the minimum wage that applies to the Staff Member's work. It is paid for each month on the pay day in the Appointment Terms, to the Staff Member's bank account or UPI, and never later than the law allows. Commission or incentive is worked out from the Company's records, which the Staff Member may ask to see for their own customers.`
      : `5.1 The salary is as written in the Appointment Terms. It will not be less than the minimum wage that applies to the Staff Member's work. It is paid monthly to the Staff Member's bank account, within the time the law allows.`,
    `5.2 The Company will make the deductions the law requires or allows, such as income tax (TDS), provident fund, employees' state insurance and professional tax, where they apply. Where the law makes the Staff Member eligible for provident fund, state insurance, bonus, gratuity or maternity benefit, the Staff Member will receive them as the law provides.`,
    `5.3 Salary is confidential between the Staff Member and the Company.`,
    ...(direct ? [`5.4 Money, COD amounts, goods or equipment of the Company or its customers that the Staff Member holds must be accounted for. Loss or damage caused by the Staff Member's proven neglect or dishonesty may be recovered only after the Staff Member has been heard, and only as far as the law allows.`] : []),
    ``,
    `6. CONFIDENTIAL INFORMATION`,
    `6.1 "Confidential Information" means anything about the Company, its customers, couriers, prices, rates, margins, software, business plans or staff that is not public.`,
    `6.2 During the employment and after it ends, the Staff Member will not use Confidential Information except for the Company's work, and will not give it to anyone outside the Company, unless the law requires it.`,
    `6.3 Customer data (names, addresses, phone numbers, shipments, KYC documents and payments) must be opened only when the work needs it, and never copied, photographed, forwarded or downloaded to a personal device or account.`,
    ``,
    `7. COMPANY PROPERTY AND WORK PRODUCT`,
    `7.1 Logins, devices, SIM cards, documents and data given for work belong to the Company and must be returned, with all copies, on the last working day or earlier when asked.`,
    `7.2 Logins are personal and must not be shared. The Staff Member is responsible for what is done under their login.`,
    `7.3 Everything the Staff Member creates in the course of the work (documents, designs, content, software, customer lists and ideas) belongs to the Company from the moment it is created, and the Staff Member assigns all rights in it to the Company.`,
    ``,
    `8. CONDUCT`,
    `8.1 The Staff Member will treat colleagues, customers and partners with respect. Harassment of any kind, including sexual harassment, is prohibited. Complaints of sexual harassment are handled as required by the Sexual Harassment of Women at Workplace (Prevention, Prohibition and Redressal) Act, 2013.`,
    `8.2 The Staff Member will not offer, give, ask for or accept a bribe or an improper benefit, and will not misuse the Company's money or a customer's money, COD amounts or wallet balance.`,
    `8.3 Theft, fraud, falsifying records, serious breach of confidentiality, violence, working under the influence of alcohol or drugs, or absence for 8 days in a row without telling the Company, are serious misconduct.`,
    ``,
    `9. AFTER THE EMPLOYMENT ENDS`,
    `9.1 For 12 months after the last working day, the Staff Member will not, using the Company's Confidential Information, ask the Company's customers to move their business away, and will not ask the Company's staff to leave.`,
    `9.2 Nothing in this Agreement stops the Staff Member from working for anyone or carrying on any lawful trade after the employment ends.`,
    ``,
    `10. ENDING THE EMPLOYMENT`,
    noProbation ? `10.1 Either side may end the employment with ${t.noticeDays} days' written notice. The Company may pay salary for the notice period instead of asking the Staff Member to work it.`
      : `10.1 During probation either side may end the employment with ${t.probationNoticeDays} days' written notice. After confirmation either side may end it with ${t.noticeDays} days' written notice. The Company may pay salary for the notice period instead of asking the Staff Member to work it.`,
    `10.2 The Company may end the employment without notice for serious misconduct, after telling the Staff Member what is alleged and giving a fair chance to answer.`,
    `10.3 On the last working day the Staff Member will hand over all work and property. The Company will pay everything that is due, less lawful deductions, within the time the law allows.`,
    ``,
    `11. THE STAFF MEMBER'S DETAILS AND DOCUMENTS`,
    direct ? `11.1 The Staff Member confirms that the details they give to the Company are true, and that the Staff Member is at least 18 years old and free to take up this work. A false statement or document is a ground to end the employment.`
      : `11.1 The Staff Member confirms that everything in the joining form and every document uploaded with it is true and belongs to the Staff Member, and that the Staff Member is at least 18 years old and free to take up this employment. A false statement or document is a ground to end the employment.`,
    `11.2 The Staff Member agrees that the Company may check the details and documents given (identity, address, age, education and past employment), itself or through a verification agency.`,
    `11.3 Personal data. The Company collects the Staff Member's personal data (contact details, date of birth, identity and address documents, education, past employment, bank details and a photograph${direct ? ", and the daily attendance selfies with their time and network address" : ""}) for these purposes only: to decide on and manage the employment, to pay salary, to meet legal duties (tax, provident fund, insurance and labour records) and to keep its systems and customers safe. It is kept securely, seen only by people who need it for these purposes, shared only with government bodies, banks and service providers where these purposes require it, and kept only as long as the purposes or the law require. The Staff Member consents to this, and may at any time ask to see or correct the data, withdraw consent for anything the law does not require, or complain to the Company, in line with the Digital Personal Data Protection Act, 2023. Where an Aadhaar document is given, it is given voluntarily as proof of identity and address, and the Staff Member may give another accepted document instead.`,
    ``,
    `12. GENERAL`,
    `12.1 This Agreement, the Appointment Terms and the Company's written policies are the whole agreement about the employment. A change is valid only in writing from the Company and accepted by the Staff Member.`,
    `12.2 If a part of this Agreement cannot be enforced, the rest stays in force. Where the law gives the Staff Member a better right than this Agreement, the law applies.`,
    `12.3 Indian law governs this Agreement. The courts at ${t.place} have jurisdiction.`,
    direct ? `12.4 Electronic signature. The Staff Member signs this Agreement electronically by typing their full name and confirming, from their own login. Both sides agree that this is a valid way to make this contract under the Information Technology Act, 2000, and that the Company's record of the signature (name, login, date, time, network address and the fingerprint of this text) is proof of it.`
      : `12.4 Electronic signature. The Staff Member signs this Agreement electronically by typing their full name and confirming, after verifying their mobile number with a one-time password. Both sides agree that this is a valid way to make this contract under the Information Technology Act, 2000, and that the Company's record of the signature (name, verified mobile number, date, time, network address and the fingerprint of this text) is proof of it.`,
  ].join("\n");
}
