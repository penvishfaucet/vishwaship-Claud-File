// Local preview of the team portal on the throwaway demo database (.data/pglite-team-check), port 3100.
// Never uses a real database: DATABASE_URL is blanked before Next starts.
process.env.DATABASE_URL = "";
process.env.PGLITE_DIR = "./.data/pglite-team-check";
process.env.APP_URL = "http://localhost:3100";
process.chdir(__dirname + "/..");
process.argv = [process.argv[0], "next", "dev", "--turbopack", "-p", "3100"];
require("../node_modules/next/dist/bin/next");
