import { OPERATOR } from "@/lib/company";
import { gstinProblem } from "@/lib/gst";
import { SECURE_LABEL } from "@/lib/secure";
import { SITE } from "@/lib/site";

/**
 * Client Services Agreement between Vishwaship and a customer (owner 2026-12-22).
 * One text for the signing screen, the PDF and the stored copy. The customer scrolls through it, accepts at the end, and
 * the exact text they saw is saved with its SHA-256 (src/server/client-agreement.ts).
 *
 * CHANGING THE TEXT: always change AGREEMENT_VERSION too. Signed copies keep the text they were signed with; customers
 * on an older version are asked to sign the new one.
 *
 * Kept in step with the public Terms (src/lib/policies.ts): COD Wed/Sat, weight dispute 7 days, claim 7 days, COD 30 days.
 * Points of Indian law behind the wording:
 *  - Carriage by Road Act 2007: "common carrier" includes agents, brokers and couriers; s.8 consignor answers for the
 *    particulars; s.10 / Rule 12 set a floor of liability (10x freight, up to the declared value); s.15 unclaimed goods;
 *    s.16 notice within 180 days of booking; s.17 exceptions. So our limits say "as far as the law allows".
 *  - Contract Act s.28: a clause cannot take away the right to sue after a short time, so the claim days are for our and
 *    the courier's claim process only. s.74: only reasonable compensation, so there are no fixed fines here.
 *  - Arbitration: nobody appoints the arbitrator alone (Perkins Eastman; CORE v ECI-SPIC-SMO-MCML 2024).
 *  - IT Act s.10A (electronic contracts) and Bharatiya Sakshya Adhiniyam s.63 (electronic record, hash value).
 */
export const AGREEMENT_VERSION = "2026-12-22";
export const AGREEMENT_TITLE = "Client Services Agreement";
export const AGREEMENT_SUBTITLE = "Shipping, courier and logistics services";

/** Our most for a shipment without Vishwaship Secure (the market figure for B2C; ₹5,000 is the usual B2B docket limit). */
export const LIABILITY = { b2cRupees: 2_500, b2bRupees: 5_000 } as const;

export const BUSINESS_TYPES = ["Proprietorship", "Partnership firm", "LLP", "Private limited company", "Public limited company", "Individual", "Trust / Society / NGO", "HUF", "Other"] as const;

export type Party = {
  legalName: string; tradeName: string; businessType: string; gstin: string; address: string;
  signatoryName: string; designation: string; mobile: string; email: string; goods: string;
};
export type Section = { h: string; items: string[] };

/** The PDF's fonts have no Hindi letters, and the agreement is in English: names must be typed in English letters. */
const latin = /^[\x20-\x7E]*$/;
const FIELDS: Array<[keyof Party, string, number, number]> = [
  ["legalName", "Enter the legal name of your business (or your own full name)", 2, 160], ["tradeName", "Trade name", 0, 160],
  ["businessType", "Choose the type of business", 2, 40], ["address", "Enter your full business address", 10, 400],
  ["signatoryName", "Enter the full name of the person signing", 2, 100], ["designation", "Enter the position of the person signing (for example Owner)", 2, 80],
  ["goods", "Write what you ship (for example clothes, bath fittings)", 3, 200],
];

/** Clean and check what the customer typed. Shared by the form and the server. */
export function checkParty(raw: Partial<Record<keyof Party, unknown>> & { noGst?: unknown }): { ok: true; party: Party } | { ok: false; field: string; error: string } {
  const v = (k: keyof Party) => String(raw[k] ?? "").replace(/\s+/g, " ").trim();
  for (const [k, msg, min, max] of FIELDS) {
    const x = v(k);
    if (x.length < min) return { ok: false, field: k, error: msg };
    if (x.length > max) return { ok: false, field: k, error: `Please use at most ${max} letters` };
    if (!latin.test(x)) return { ok: false, field: k, error: "Please write in English letters" };
  }
  if (!(BUSINESS_TYPES as readonly string[]).includes(v("businessType"))) return { ok: false, field: "businessType", error: "Choose the type of business" };
  const noGst = raw.noGst === true || raw.noGst === "1" || raw.noGst === "on";
  const gstin = noGst ? "" : v("gstin").toUpperCase();
  if (!noGst && !gstin) return { ok: false, field: "gstin", error: "Enter your GSTIN, or tick that you are not registered under GST" };
  const bad = gstin ? gstinProblem(gstin) : null;
  if (bad) return { ok: false, field: "gstin", error: bad };
  const mobile = v("mobile").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, "");
  if (!/^[6-9]\d{9}$/.test(mobile)) return { ok: false, field: "mobile", error: "Enter a valid 10-digit mobile number" };
  const email = v("email").toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/.test(email) || email.length > 160 || !latin.test(email)) return { ok: false, field: "email", error: "Enter a valid email address" };
  return { ok: true, party: { legalName: v("legalName"), tradeName: v("tradeName"), businessType: v("businessType"), gstin, address: v("address"), signatoryName: v("signatoryName"), designation: v("designation"), mobile, email, goods: v("goods") } };
}

/** Ticked at the end, before "Accept & Sign". Stored with the signed copy. */
export const DECLARATIONS = [
  "I have read this Agreement to the end, including the list of prohibited goods in Schedule A, and I accept all its terms.",
  "I am at least 18 years old and I am authorised to sign this Agreement for the Client named above.",
  "The Client will never ship weapons, ammunition, drugs, explosives or any other illegal, dangerous or prohibited goods through Vishwaship.",
] as const;

const rs = (n: number) => `Rs. ${n.toLocaleString("en-IN")}`;

export const AGREEMENT_SECTIONS: Section[] = [
  { h: "1. Parties and how this Agreement works", items: [
    `This Agreement is between ${OPERATOR.name}, a sole proprietorship of ${OPERATOR.proprietor}, GSTIN ${OPERATOR.gstin}, head office: ${OPERATOR.address} ("Vishwaship"), and the client whose details are given above ("Client"). Each includes its legal heirs, successors and permitted assigns.`,
    `"Courier Partner" means any courier, transport or logistics company, or aggregator, through which a shipment is booked or carried. "Platform" means the Vishwaship websites, apps and APIs. "Receiver" means the person to whom a shipment is addressed. "Law" means every law, rule and government order in force in India, as changed or replaced from time to time.`,
    "This Agreement applies to every shipment booked from the Client's account by any means (website, app, bulk upload, API, connected store, or by Vishwaship's staff at the Client's request), from the date the Client accepts it.",
    "Schedules A and B are part of this Agreement. The Vishwaship Terms, Refund, Shipping and Privacy policies on the Platform also apply. If they differ from this Agreement, this Agreement applies.",
  ] },
  { h: "2. What Vishwaship does", items: [
    "Vishwaship runs a shipping platform. It compares rates, books shipments with independent Courier Partners, provides labels and tracking, helps with pickups, undelivered shipments and claims, and passes on cash-on-delivery (COD) money.",
    "The physical pickup, carriage, storage and delivery are done by the Courier Partner chosen at booking. That Courier Partner's conditions of carriage and list of goods it does not accept also apply to the shipment.",
    "Pickup and delivery times shown on the Platform are estimates, not guarantees.",
    "Vishwaship or the Courier Partner may refuse, hold or return a shipment that does not follow this Agreement, the Law or the Courier Partner's rules.",
    "Vishwaship is not the seller, buyer, owner or insurer of the goods. Nothing in this Agreement makes the parties partners, or employer and employee.",
  ] },
  { h: "3. The Client's account and KYC", items: [
    "The Client will give true, complete and current details and KYC documents (such as PAN, GST certificate, identity and address proof, and bank proof) and will tell Vishwaship within 7 days if they change.",
    "The Client allows Vishwaship to verify these details and documents in any way the Law permits.",
    "The Client is responsible for everything done from its account, API keys and connected stores, and will keep passwords and OTPs private. It will tell Vishwaship at once if it suspects misuse.",
    "The account is for the Client's own business. The Client will not let anyone else ship from it, and will not resell the services, without Vishwaship's written permission. If it ships for another person, it is responsible for that shipment as if it were its own.",
  ] },
  { h: "4. Prohibited goods - strictly not allowed", items: [
    "The Client will not book, pack or hand over any goods listed in Schedule A, or any other goods whose sale, possession or transport is banned or restricted by Law or by the Courier Partner. This includes weapons, ammunition, explosives, narcotic drugs, and anything that can harm people, animals, property or the environment.",
    "This applies even if the goods are only a part of the shipment, are a sample or a gift, are packed by someone else, or are accepted by the pickup person by mistake. Acceptance of a parcel does not mean that Vishwaship or the Courier Partner has checked or approved its contents.",
    "Goods that are legal only with a licence, permit, prescription or special packing may be booked only with the prior written approval of Vishwaship and the Courier Partner, and with all required documents.",
    "The Client will check its own goods, staff, suppliers and sellers so that no prohibited goods enter its shipments.",
  ] },
  { h: "5. If prohibited or illegal goods are found", items: [
    "Vishwaship and the Courier Partner may, without prior notice where the Law or safety requires it: stop, open and hold the shipment; hand it over to the police or another authority; report the matter; give the authority the Client's details, KYC and shipment records; and suspend the Client's account and other shipments.",
    "The Client alone is responsible for the contents and for all civil and criminal consequences. The Client will compensate Vishwaship under clause 17 for loss, damage, fines, legal costs and Courier Partner charges caused by the shipment.",
    "No refund of shipping charges and no claim for the goods will be payable for that shipment, except where the Law requires it.",
    "The Client accepts that Vishwaship does not open or inspect shipments as a routine, relies on the Client's declaration, and has no knowledge of contents that were not declared or were declared wrongly.",
  ] },
  { h: "6. Correct declaration - shipments are \"said to contain\"", items: [
    "For every shipment the Client will give the true description, quantity, weight, size and value of the goods, the correct names, addresses and phone numbers, and the correct COD amount. The booking details are the Client's written declaration for the shipment and Vishwaship and the Courier Partner rely on them.",
    "All shipments are accepted on a \"said to contain\" basis. Vishwaship and the Courier Partner do not confirm the contents, quantity, quality or value.",
    "The Client is responsible for loss, tax, penalty or damage caused by wrong, incomplete or missing details, as also provided in section 8 of the Carriage by Road Act, 2007.",
    "Empty parcels, parcels with different goods from those declared, and bookings made to cheat a buyer, a Courier Partner or Vishwaship are fraud.",
  ] },
  { h: "7. Tax invoice, e-way bill and other documents", items: [
    "The Client will put a correct GST tax invoice (or bill of supply / delivery challan where the Law allows) with every shipment of goods and give any other document the Law requires.",
    "Where an e-way bill is required (generally when the consignment value is more than Rs. 50,000, or a lower limit set by a State), the Client will generate a valid e-way bill before pickup, and for the return journey where needed.",
    "Tax, penalty, detention or delay because of a missing or wrong invoice, e-way bill, HSN code, value or GSTIN is the Client's responsibility.",
    "The Client is responsible for its own licences and registrations, for example under GST, food safety, drugs and cosmetics, legal metrology and consumer protection laws.",
  ] },
  { h: "8. Packing and labels", items: [
    "The Client will pack goods in strong, sealed, tamper-evident packing that can survive normal handling by road, rail and air, including sorting machines, stacking and drops.",
    "The Client will paste the label exactly as downloaded, one on each box, use one tracking number (AWB) for one shipment only, and remove old labels.",
    "The Client will keep photos or a video of the goods, the packing and the sealed box with its weight and size. These are needed for damage claims and weight disputes.",
    "Vishwaship is not responsible for damage or leakage caused by weak, unsuitable or second-hand packing, or by the nature of the goods. If a shipment damages other goods, vehicles or premises, or injures a person, the Client is responsible for it.",
  ] },
  { h: "9. Fragile, liquid, perishable and valuable goods", items: [
    "Fragile goods (such as glass, ceramic, crockery, marble, tiles, sanitary ware, mirrors, lamps, screens, idols and musical instruments), liquids, and food or other perishable goods should not be booked unless the chosen Courier Partner accepts them.",
    "If the Client books them, it does so at its own risk. As far as the Law allows, no claim is payable for breakage, leakage, spoilage or melting of such goods, even if a \"Fragile\" sticker is used.",
    "A \"Fragile\" or \"Handle with care\" sticker is a request only. It does not change the service or increase anyone's liability.",
    "Cash, jewellery, precious metals and stones, and original documents that cannot be replaced must not be shipped.",
  ] },
  { h: "10. Pickup, delivery, undelivered shipments and returns (RTO)", items: [
    "The Client will keep shipments packed and ready at the registered pickup address and take a signed manifest or pickup proof. A shipment counts as handed over only after the Courier Partner's pickup scan or signed proof.",
    "Delivery to the address, to a person present there, or by OTP or signature is valid delivery. The Courier Partner's delivery record is accepted as proof unless the Client shows that it is wrong.",
    "If a shipment is not delivered, the Client will answer the undelivered (NDR) request in time. If it is refused, unclaimed or cannot be delivered, it is returned to the Client (RTO) and forward and return charges are payable.",
    "The Client will accept returned shipments and write any visible damage or shortage on the delivery proof.",
    "If the Client does not accept a return or does not collect its goods, storage charges of the Courier Partner are payable. If the goods are still not taken within 30 days of a written notice, they may be sold or disposed of as the Law allows. The sale money is first used for unpaid charges and the balance is paid to the Client. Perishable or dangerous goods may be disposed of earlier.",
  ] },
  { h: "11. Charges, wallet and GST", items: [
    "Shipping is prepaid from the Client's Vishwaship wallet at the rate shown at booking, plus GST. Rates may change; the new rate applies to bookings made after the change.",
    "Later charges of the Courier Partner for the shipment are payable by the Client. These include higher weight or size, RTO, re-attempts, address change, storage, remote area, and any tax or penalty caused by the Client.",
    "If the wallet goes below zero the Client will recharge it at once. Until then, new bookings may be stopped and shipments not yet picked up may be cancelled.",
    "The Client allows Vishwaship to adjust any amount due from the wallet and from COD money payable to the Client. Each adjustment is shown in the account passbook or statement.",
    "Errors in an invoice should be reported within 7 days of the invoice date so that they can be corrected in the same tax period.",
  ] },
  { h: "12. Weight and size differences", items: [
    "The charge is based on the higher of the actual weight and the volumetric weight worked out by the Courier Partner's formula.",
    "If the Courier Partner measures a higher weight or size, the difference plus GST is charged to the wallet and shown on the Platform.",
    "The Client may dispute it within 7 days on the Platform, with photos of the packed box showing the weight and size. If the dispute is accepted, the extra charge is returned to the wallet. If it is not disputed in time, the charge is treated as accepted.",
    "Repeatedly declaring a lower weight or size is a breach of this Agreement.",
  ] },
  { h: "13. Cash on delivery (COD)", items: [
    "For COD shipments Vishwaship and the Courier Partner collect money only on the Client's behalf. The sale is between the Client and the Receiver.",
    "COD money is paid to the Client's verified bank account on the next Wednesday or Saturday after delivery, once the Courier Partner has paid it to Vishwaship, after adjusting amounts due. The Client is responsible for giving correct bank details.",
    "If COD money was paid for a shipment that was not actually delivered, was later returned, or was paid twice, the Client will return it, or Vishwaship may adjust it.",
    "Vishwaship may hold the COD money of the shipments concerned, for as long as reasonably needed, when there is a genuine complaint of fraud, fake or wrong goods, a police or court order, or a hold by the Courier Partner. It will tell the Client the reason unless the Law forbids it.",
    "A mistake in a COD payment should be reported within 30 days of the payment.",
  ] },
  { h: "14. Insurance and Vishwaship Secure", items: [
    "Vishwaship is not an insurance company, and the shipping charge does not include insurance. The Client is advised to take its own transit insurance for goods worth more than the limits in clause 15.",
    `For B2B shipments the Client may choose "${SECURE_LABEL}" at booking, where it is offered, by paying its charge. It is a protection service and not an insurance policy. Its own terms, accepted at booking, decide what is covered and how much is paid.`,
    "Without that cover, shipments travel at Owner's Risk and only the limited liability in clause 15 applies.",
  ] },
  { h: "15. Loss and damage - limit of liability", items: [
    `If a shipment is lost, stolen or damaged after pickup and before delivery, and no Vishwaship Secure cover applies, the most that is payable for that shipment is the lowest of: (a) the value of the lost or damaged goods on the invoice, without GST; (b) the amount the Courier Partner accepts and pays for that shipment; and (c) ${rs(LIABILITY.b2cRupees)} for a B2C shipment or ${rs(LIABILITY.b2bRupees)} for a B2B docket.`,
    "The Client has seen these limits, understands that the shipping rates are based on them, and can choose Vishwaship Secure (where offered) or its own insurance for a higher value.",
    "Nothing is payable for: prohibited or wrongly declared goods; poor packing; goods in clause 9 that were booked at the Client's risk; shortage from a box delivered with its seal intact; normal wear, leakage or internal defects; seizure or delay by an authority; or events in clause 20. This applies as far as the Law allows.",
    "Vishwaship is not liable for indirect loss, such as loss of profit, sales, customers or reputation, or for delay, except where the Law makes it liable.",
    "Any other liability of Vishwaship under this Agreement in any month is limited to the shipping charges (without GST) it received from the Client in the previous month.",
    "No clause of this Agreement removes or reduces a liability that the Law does not allow to be removed or reduced, including under the Carriage by Road Act, 2007 where it applies, or liability for Vishwaship's own fraud or wilful wrongdoing. If the Law sets a higher minimum for a shipment, that minimum applies.",
  ] },
  { h: "16. How to make a claim", items: [
    "Damage or shortage: the Receiver should write it on the delivery proof before signing and take photos. The Client should raise the claim on the Platform within 48 hours of delivery, and not later than 7 days.",
    "Loss: the Client should raise the claim within 7 days of the shipment being marked lost, or of the expected delivery date if there is no movement.",
    "The Client will give the invoice, packing photos or video, photos of the damage, the delivery proof with remarks, the e-way bill where required, and any other document the Courier Partner asks for. The goods and packing must be kept until the claim is closed.",
    "Courier Partners refuse late claims or claims without proof, and Vishwaship may then be unable to recover anything for the Client. These time limits are for this claim process. They do not shorten the time that the Law gives to send a legal notice or go to court.",
    "If a lost shipment is found and delivered or returned after a claim is paid, the Client will return the claim amount. A false claim is fraud.",
  ] },
  { h: "17. The Client's responsibility to compensate (indemnity)", items: [
    "The Client will compensate and protect Vishwaship, its proprietor, staff and Courier Partners against claims, loss, damage, fines, taxes, penalties and reasonable legal costs that arise from: (a) the contents of its shipments, including any prohibited, illegal, fake or harmful goods; (b) wrong declarations or missing documents; (c) its packing; (d) its sale, products, advertising or dealings with buyers; (e) infringement of anyone's brand, copyright or other rights; (f) misuse of its account; or (g) its breach of this Agreement or the Law.",
    "This does not cover loss to the extent that it was caused by the fault of the person asking to be compensated.",
    "Vishwaship will tell the Client about such a claim within a reasonable time, unless the Law forbids it, and the Client will help with papers and information.",
    "This clause continues after this Agreement ends.",
  ] },
  { h: "18. The Client's sales and buyers", items: [
    "The Client is the seller of its goods. It is responsible for their quality, safety, price, taxes, warranty, returns and refunds, and for following the Consumer Protection Act, 2019, the Consumer Protection (E-Commerce) Rules, 2020 and other laws that apply to it.",
    "The Client will not ship fake, copied, stolen, expired or unsafe goods, and will answer buyers' complaints promptly.",
    "If a buyer, brand owner or authority complains about the Client's goods, the Client will reply to it directly and give Vishwaship the information it reasonably asks for within 48 hours.",
  ] },
  { h: "19. Data protection, privacy and communication", items: [
    "Each party will follow the data protection laws that apply to it, including the Digital Personal Data Protection Act, 2023 as its provisions come into force, and the Information Technology Act, 2000.",
    "The Client confirms that it may lawfully share its buyers' names, addresses and phone numbers with Vishwaship and Courier Partners for delivery. It will use delivery data only for its orders.",
    "Vishwaship uses data as described in its Privacy Policy. The Client agrees that its details, KYC and shipment records may be given to Courier Partners, payment partners, insurers, courts, the police and other authorities when needed for the service, for a claim, or by Law.",
    "The Client agrees to receive service messages about its account and shipments by phone, SMS, WhatsApp, email and on the Platform.",
    "Each party will keep the other's private business information confidential, except where disclosure is needed for the service or required by Law.",
  ] },
  { h: "20. Events outside anyone's control", items: [
    "Neither party is liable for delay or failure caused by events it could not reasonably prevent, such as natural disasters, extreme weather, fire, accident, epidemic, war, terrorism, riots, strikes, curfew, road closures, government orders, or failure of power, internet or telecom networks. Reasonable care must still be taken to reduce the loss.",
    "This does not excuse payment of money already due.",
  ] },
  { h: "21. Suspension and ending this Agreement", items: [
    "This Agreement continues until it is ended. Either party may end it by giving 30 days' written notice.",
    "Vishwaship may suspend the account or end this Agreement at once if the Client ships prohibited goods, gives false KYC or declarations, commits fraud, misuses the Platform, does not pay amounts due, or if an authority or Courier Partner requires it. For other breaches Vishwaship will first give 7 days to correct them.",
    "On ending, the Client will pay all amounts due. Vishwaship will complete shipments already picked up and, after adjusting amounts due and pending charges, return the balance of the wallet and COD money.",
    "Clauses that by their nature should continue do so, including clauses 5, 11, 13, 15, 17, 19 and 22.",
  ] },
  { h: "22. Law, disputes and courts", items: [
    "This Agreement is governed by the laws of India.",
    `The parties will first try to settle any dispute by discussion. The Client may write to ${SITE.email}. Each party will give the other 30 days for this.`,
    "If it is not settled, the dispute will be decided by a sole arbitrator under the Arbitration and Conciliation Act, 1996. The arbitrator will be independent and chosen by both parties together. Neither party may appoint the arbitrator alone. If they do not agree within 30 days, the arbitrator will be appointed as provided in section 11 of that Act.",
    "The seat of arbitration is Haridwar, Uttarakhand. Hearings may be held online. The language is English or Hindi.",
    "Subject to this, the courts having jurisdiction over Haridwar, Uttarakhand have exclusive jurisdiction. Nothing here stops a party from asking a court for urgent relief, making a police complaint, or using a right that the Law does not allow to be given up.",
  ] },
  { h: "23. General", items: [
    "Changes: a new version of this Agreement applies to the Client after the Client accepts it. The copy signed earlier stays available in the Client's account.",
    "Notices: Vishwaship may send notices to the email or mobile number in this Agreement or on the Platform. The Client may send notices to the email or head office of Vishwaship.",
    "If any part of this Agreement is held invalid, the rest continues. A delay in using a right does not mean that it is given up.",
    "The Client may not transfer this Agreement without Vishwaship's written consent. Vishwaship may transfer it to a business that takes over its services, by notice to the Client.",
    "The Client has had the chance to read this Agreement, ask questions and take its own legal advice before accepting it.",
  ] },
  { h: "24. Electronic acceptance and copies", items: [
    "This Agreement is made electronically. The Client accepts it by typing the signatory's name, ticking the declarations and pressing \"Accept & Sign\" from its logged-in account. The parties agree that this binds the Client in the same way as signing on paper, as recognised by section 10A of the Information Technology Act, 2000. No physical signature or stamp of either party is needed for it to take effect.",
    "Vishwaship keeps the accepted text together with the name, date and time, account, IP address, device details and a digital fingerprint (SHA-256 hash) of the text. The parties agree that these records may be produced as evidence as provided in the Bharatiya Sakshya Adhiniyam, 2023.",
    "One copy is kept by Vishwaship. The Client can download its copy as a PDF at any time from its profile on the Platform.",
    "If stamp duty is payable on this Agreement under the Law, the parties will complete it when required.",
  ] },
  { h: "Schedule A - Prohibited goods", items: [
    "Weapons: guns, pistols, air guns, firearm parts and replicas, ammunition, swords, daggers and other weapons, military or police equipment (including goods covered by the Arms Act, 1959).",
    "Explosives and fire hazards: explosives, detonators, gunpowder, fireworks, crackers, flares, matches, lighters, petrol, diesel, kerosene, LPG, gas cylinders, aerosols and flammable paints, thinners, solvents and adhesives (including goods covered by the Explosives Act, 1884 and the Explosive Substances Act, 1908).",
    "Drugs: narcotic drugs and psychotropic substances of any kind or quantity, such as ganja, charas, heroin, cocaine and MDMA, their raw materials and equipment (Narcotic Drugs and Psychotropic Substances Act, 1985). Medicines, unless the Client holds the licence and the Courier Partner has approved them (Drugs and Cosmetics Act, 1940).",
    "Alcohol, tobacco and similar: liquor, cigarettes, gutkha, tobacco products, hookah, and e-cigarettes, vapes and their parts (Prohibition of Electronic Cigarettes Act, 2019).",
    "Hazardous goods: acids, corrosives, poisons, pesticides, bleach, toxic or infectious substances, medical waste, radioactive material, asbestos, dry ice, compressed gas, magnetised material, vehicle batteries, loose or damaged lithium batteries, power banks (unless the Courier Partner accepts them), and machines containing fuel or oil.",
    "Animals, plants and human remains: live or dead animals, birds and insects, ivory, skins, horns, shells and other wildlife articles (Wild Life (Protection) Act, 1972), protected plants, red sanders and sandalwood, human organs, remains, ashes and body fluids.",
    "Money and valuables: currency notes and coins, bearer cheques, share certificates, prepaid and gift cards, credit or debit cards, gold, silver, platinum, diamonds, precious stones and jewellery (artificial jewellery is allowed).",
    "Fake and stolen goods: counterfeit, copied, pirated, smuggled or stolen goods, and goods that break a trade mark, copyright, patent or design.",
    "Illegal or offensive material: obscene or sexually explicit material, any material showing the abuse of children, material that supports terrorism or promotes hatred or violence, and maps or material against the integrity of India.",
    "Identity and official items: passports, Aadhaar cards, blank or forged certificates, active or used SIM cards, government seals, uniforms or badges, and lottery tickets or gambling items.",
    "Antiquities and art treasures (Antiquities and Art Treasures Act, 1972), and goods whose export, import or movement is restricted under the Customs Act, 1962 or foreign trade laws.",
    "Perishable goods such as fresh food, meat, dairy, flowers and plants, unless the Courier Partner accepts them.",
    "Drones, radio transmitters, jammers, spy devices and similar equipment without the required government approval.",
    "Any other goods banned by Law, or by the Courier Partner's list, or that may harm people, animals, property, other shipments or the environment.",
  ] },
  { h: "Schedule B - Main laws the Client agrees to follow", items: [
    "Carriage and transport: Carriage by Road Act, 2007 and its Rules of 2011; Carriage by Air Act, 1972; Motor Vehicles Act, 1988; rules on carrying dangerous goods.",
    "Tax and trade: Central Goods and Services Tax Act, 2017, State and Integrated GST laws and the e-way bill rules; Customs Act, 1962; Foreign Trade (Development and Regulation) Act, 1992.",
    "Prohibited goods: Arms Act, 1959; Explosives Act, 1884; Explosive Substances Act, 1908; Narcotic Drugs and Psychotropic Substances Act, 1985; Prohibition of Electronic Cigarettes Act, 2019; Wild Life (Protection) Act, 1972; Environment (Protection) Act, 1986; Antiquities and Art Treasures Act, 1972.",
    "Products and buyers: Consumer Protection Act, 2019 and E-Commerce Rules, 2020; Legal Metrology Act, 2009; Food Safety and Standards Act, 2006; Drugs and Cosmetics Act, 1940; Trade Marks Act, 1999; Copyright Act, 1957.",
    "Crime, money and data: Bharatiya Nyaya Sanhita, 2023; Prevention of Money Laundering Act, 2002; Information Technology Act, 2000; Digital Personal Data Protection Act, 2023.",
    "This list is for guidance. Every other Law that applies to the Client or its goods must also be followed.",
  ] },
];

/** Client details as printed at the top of the agreement. */
export const partyRows = (p: Party): Array<[string, string]> => [
  ["Client (legal name)", p.legalName], ["Trade name", p.tradeName || "Same as legal name"], ["Type of business", p.businessType],
  ["GSTIN", p.gstin || "Not registered under GST (as declared by the Client)"], ["Business address", p.address], ["Goods shipped", p.goods],
  ["Signed by", `${p.signatoryName}, ${p.designation}`], ["Mobile", p.mobile], ["Email", p.email],
];

/** The complete text that is hashed: version, client details, every clause and the declarations. */
export function agreementText(p: Party): string {
  return [
    `${AGREEMENT_TITLE} - ${AGREEMENT_SUBTITLE}`, `Version ${AGREEMENT_VERSION}`, "",
    ...partyRows(p).map(([k, v]) => `${k}: ${v}`), "",
    ...AGREEMENT_SECTIONS.flatMap((s) => [s.h, ...s.items.map((t, i) => `(${i + 1}) ${t}`), ""]),
    "Declarations by the Client", ...DECLARATIONS.map((d, i) => `(${i + 1}) ${d}`),
  ].join("\n");
}

/** Who must sign before booking (Admin → Client Agreements). off = signing is not shown to customers at all. */
export type AgreementMode = "off" | "ask" | "new" | "all";
export const AGREEMENT_SETTING = "client_agreement";
export type AgreementSetting = { mode: AgreementMode; /** ISO time the "new customers" rule started */ since: string | null };
export const MODE_TEXT: Record<AgreementMode, { label: string; help: string }> = {
  off: { label: "Off", help: "Customers do not see the agreement. Use this while you and your lawyer read it." },
  ask: { label: "Ask everyone", help: "Every customer gets the agreement as a popup in the portal, once a day until it is signed. Bookings are not stopped." },
  new: { label: "Must for new customers", help: "Customers who join from now on must sign before their first booking. Old customers only get the popup." },
  all: { label: "Must for everyone", help: "No customer can book a shipment until the agreement is signed." },
};
export const BOOKING_MESSAGE = "Please read and sign the Client Services Agreement first: Profile > Client Agreement. Then you can book shipments.";
