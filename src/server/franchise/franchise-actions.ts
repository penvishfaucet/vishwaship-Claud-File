"use server";
import { redirect } from "next/navigation";
import { setCustomerPrice } from "./commission";
import { FranchiseError } from "./service";
import { requireFranchise } from "./session";

/** Franchise dashboard: set one customer's price (percent), or reset it to Vishwaship's standard rate. */
export async function saveCustomerPrice(fd: FormData) {
  const { session, franchise } = await requireFranchise();
  const orgId = String(fd.get("orgId") ?? "");
  const reset = String(fd.get("reset") ?? "") === "1";
  const raw = String(fd.get("percent") ?? "").trim();
  let q: string;
  try {
    await setCustomerPrice(session.userId, franchise, orgId, reset ? null : raw === "" ? NaN : Number(raw));
    q = `ok=${encodeURIComponent(reset ? "Price set back to Vishwaship standard" : "Price saved. New quotes use it at once.")}`;
  } catch (e) {
    if (!(e instanceof FranchiseError)) throw e;
    q = `err=${encodeURIComponent(e.message)}`;
  }
  redirect(`/franchise/pricing/?${q}`);
}

/** Franchise P&L: add / delete one of the franchise's own expenses. */
export async function saveFranchiseExpense(fd: FormData) {
  const { session, franchise } = await requireFranchise();
  const { ExpenseInput, addExpense } = await import("./pnl");
  const p = ExpenseInput.safeParse({ category: fd.get("category"), spentOn: fd.get("spentOn"), amountRupees: fd.get("amount"), note: fd.get("note") ?? "" });
  const back = String(fd.get("back") ?? "");
  const qs = back.startsWith("from=") ? `${back}&` : "";
  if (!p.success) redirect(`/franchise/profit/?${qs}err=${encodeURIComponent(p.error.issues[0].message)}`);
  await addExpense(session.userId, franchise.id, p.data);
  redirect(`/franchise/profit/?${qs}ok=${encodeURIComponent("Expense added")}`);
}

export async function removeFranchiseExpense(fd: FormData) {
  const { session, franchise } = await requireFranchise();
  const { deleteExpense } = await import("./pnl");
  await deleteExpense(session.userId, franchise.id, String(fd.get("id") ?? ""));
  redirect(`/franchise/profit/?ok=${encodeURIComponent("Expense removed")}`);
}
