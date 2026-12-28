import { apiCrmActor } from "@/server/client-crm/actor";
import { crmGet, crmPost } from "@/server/client-crm/api";

/** Client CRM, the account's own sales staff (client_staff login). GET = Excel, POST = everything else. */
export const GET = async () => crmGet(await apiCrmActor("staff"));
export const POST = async (req: Request) => crmPost(req, await apiCrmActor("staff"));
