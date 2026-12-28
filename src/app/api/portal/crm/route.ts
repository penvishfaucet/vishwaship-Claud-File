import { apiCrmActor } from "@/server/client-crm/actor";
import { crmGet, crmPost } from "@/server/client-crm/api";

/** Client CRM, the account owner's door (portal login). GET = Excel, POST = everything else. */
export const GET = async () => crmGet(await apiCrmActor("portal"));
export const POST = async (req: Request) => crmPost(req, await apiCrmActor("portal"));
