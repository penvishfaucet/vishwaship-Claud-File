import { describe, expect, it } from "vitest";
import { ISSUE_KEYS } from "./support-agent";
import { type SupportBox, boxByRules, boxOfIssue, isSupportBox } from "./support-boxes";
import { CHAT_TOPICS } from "./support-chat";

const chat = (text: string, status: string | null = null, topic: string | null = null) => boxByRules({ category: "chat", topic, text, status });

describe("support boxes: the word rules", () => {
  it.each<[string, string | null, SupportBox]>([
    ["Pickup nahi hua abhi tak", "pickup_pending", "pickup"],
    ["पिकअप कब होगा?", null, "pickup"],
    ["mera parcel kab tak milega", "in_transit", "delivery"],
    ["AWB 123 is stuck since 5 days", "in_transit", "delivery"],
    ["please reattempt tomorrow", "ndr", "ndr"],
    ["fake attempt kiya hai delivery boy ne", "ndr", "ndr"],
    ["RTO kab tak wapas aayega", "rto_in_transit", "rto"],
    ["COD ka paisa nahi aaya", "delivered", "cod"],
    ["parcel delivered ho gaya par COD payment nahi mila, status update nahi", "delivered", "cod"],
    ["RTO delivered dikha raha hai par hume wapas nahi mila", "rto_delivered", "rto"],
    ["COD order delivered show ho raha hai par customer ko nahi mila", "delivered", "not_received"],
    ["weight zyada laga diya", "delivered", "weight"],
    ["KYC approve nahi ho raha", null, "account"],
    ["product damage ho gaya", "delivered", "lost_damage"],
    ["Parcel delivered ho gaya hai but portal me in transit dikha raha hai", "in_transit", "wrong_transit"],
    ["Customer has already received it, status not updated", "in_transit", "wrong_transit"],
    ["पार्सल डिलीवर हो गया है पर स्टेटस अपडेट नहीं हुआ", "in_transit", "wrong_transit"],
    ["Status delivered dikha raha hai par customer ko mila nahi", "delivered", "not_received"],
    ["marked as delivered but customer has not received", "in_transit", "not_received"],
    ["कस्टमर को पार्सल नहीं मिला", "delivered", "not_received"],
    ["parcel nahi mila abhi tak", "in_transit", "delivery"],
    ["not delivered yet", "in_transit", "delivery"],
    ["hello", null, "other"],
    ["hello", "pickup_pending", "pickup"],
  ])("%s (%s) → %s", (text, status, box) => expect(chat(text, status)).toBe(box));

  it("the category of the form and the quick reply decide when the words do not", () => {
    for (const [category, box] of [["pickup", "pickup"], ["reattempt", "ndr"], ["return", "rto"], ["lost_damage", "lost_damage"], ["wallet_recharge", "account"], ["kyc", "account"], ["cod_remittance", "cod"], ["weight_dispute", "weight"]] as const)
      expect(boxByRules({ category, text: "please help" })).toBe(box);
    expect(boxByRules({ category: "wallet_recharge", text: "Manual wallet recharge: status not received" })).toBe("account");
  });

  it("every quick reply and every issue the AI names has a box", () => {
    for (const t of CHAT_TOPICS) expect(chat(`${t.label}: please check`, null, t.key), t.key).toBe({ delay: "delivery", other: "other" }[t.key as string] ?? t.key);
    for (const k of ISSUE_KEYS) if (k !== "other") expect(["cancel_request"].includes(k) || isSupportBox(boxOfIssue(k)), k).toBe(true);
  });
});
