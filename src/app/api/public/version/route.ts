/**
 * GET /api/public/version — when the running build was made (the response is fixed at build time).
 * Lets us confirm that a push has really gone live: the time changes with every deploy. Nothing private is returned.
 */
export const dynamic = "force-static";

const BUILT_AT = new Date().toISOString();

export function GET() {
  return Response.json({ builtAt: BUILT_AT });
}
