// The store's home page under /s/<slug>/home/: custom domains rewrite "/" here (next.config.ts), because the bare
// /s/_domain/ destination did not reach the store home on our host.
export { default, generateMetadata } from "../page";
export const dynamic = "force-dynamic";
