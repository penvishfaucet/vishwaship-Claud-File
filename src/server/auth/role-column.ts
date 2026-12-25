import "server-only";
import { sql } from "drizzle-orm";
import { schema } from "@/server/db/client";
import type { StaffRole } from "./rbac";

/** users.staff_role with the extra roles, "sales+finance", for a select list. Same string as joinRoles(). */
export const ROLE_COL = sql<StaffRole | null>`(case when ${schema.users.staffRole} is null or ${schema.users.staffRole}::text = 'owner' or jsonb_array_length(${schema.users.extraRoles}) = 0 then ${schema.users.staffRole}::text
  else ${schema.users.staffRole}::text || '+' || (select string_agg(x, '+') from jsonb_array_elements_text(${schema.users.extraRoles}) x) end)`;
