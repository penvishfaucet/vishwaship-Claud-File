/**
 * Customer rate page (owner 2026-11-30): the same personal rate page as /franchise-rate-list/for/<id>/, at an address
 * without "franchise" — this is the link customers get by email. Older /franchise-rate-list/for/ links keep working.
 */
export { default, generateMetadata } from "../../franchise-rate-list/for/[id]/page";
export const dynamic = "force-dynamic";
