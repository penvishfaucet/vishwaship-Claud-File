/** Phase 3: help tips shown inside the client screens. Plain words, one place to edit. */
export const HELP_TIPS = {
  home: { title: "How to use this page", points: [
    "The tiles at the top show what needs you today. Tap a tile to go straight to that list.",
    "“To ship” are orders that still need a courier or a pickup.",
    "“Failed delivery” needs your choice (reattempt, new address or return) before the time shown, or the courier returns the parcel.",
  ] },
  create: { title: "Create a shipment in under a minute", points: [
    "Pick a saved pickup address and a saved product, or type new ones.",
    "Type the delivery pincode: city and state fill in, and couriers that do not deliver there are left out.",
    "The courier marked “Recommended” follows your own rule. Change the rule under Daily work settings.",
    "After booking, print the label and add the parcel to a manifest from the order page.",
  ] },
  bulk: { title: "Uploading many orders", points: [
    "Download the template, fill one order per row, and upload it as CSV or Excel.",
    "Rows with a problem are shown with the reason. Fix them on the screen; you do not need to upload again.",
    "Nothing is booked or charged until you confirm.",
  ] },
  ndr: { title: "What to do with a failed delivery", points: [
    "Reattempt: we send your request to the courier at once. You can add another phone number, a date and a message.",
    "The Action column shows when it reached the courier and when they replied. Not delivered after 12 hours? You can ask again.",
    "Update address: give a better address or phone number, then the courier tries again.",
    "Return: the parcel comes back to you. Return charges apply as per your rate card.",
    "Act before the time in the “Act by” column. After that the courier usually returns the parcel.",
  ] },
  billing: { title: "Your money, in short", points: [
    "Wallet: shipping charges are taken when you book. Recharge any time; nothing is ever charged to you automatically.",
    "COD: money collected from buyers is paid to your bank on Wednesdays and Saturdays after delivery.",
    "Invoices are made automatically and can be downloaded here.",
    "If a courier charged for more weight than you declared, raise a dispute with a photo under Weight Discrepancy.",
  ] },
  support: { title: "Getting help", points: [
    "Open a ticket from any order with “Need Help”, so the order details are attached for you.",
    "Each ticket goes to the team that handles that kind of problem, and shows the time by which we will reply.",
    "You can follow the status and reply here at any time.",
  ] },
} as const;
export type HelpTipKey = keyof typeof HELP_TIPS;
