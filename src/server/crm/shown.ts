import "server-only";
import { sql } from "drizzle-orm";
import { schema } from "@/server/db/client";

/**
 * Who is a lead in Sales360 (owner 2026-12-24: "only people who clicked our ads"): came from an ad, was added or
 * assigned by staff, or has a customer account. Everybody else who writes on WhatsApp stays in WhatsApp chats only.
 * Every list, count, report and reminder of leads uses this; opening one person by ID does not.
 */
export const SHOWN = sql`(${schema.crmLeads.inLeads} or ${schema.crmLeads.orgId} is not null)`;
/** The same for raw SQL with crm_leads as "l". */
export const SHOWN_L = sql`(l.in_leads or l.org_id is not null)`;
