import { redirect } from "next/navigation";

/** Start Work is part of the Simple CRM since 2026-12-26; old links and the phone app still open this address. */
export default function Page() { redirect("/admin/sales360/simple/?work=1"); }
