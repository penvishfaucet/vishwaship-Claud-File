import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Security review, kept as a test (Phase 5). It reads the source and fails when a new team page, API, form action
 * or service is added without an access check, so the review does not have to be repeated by hand each time.
 */
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p.replace(/\\/g, "/")]; });
const read = (f: string) => readFileSync(f, "utf8");
/** Split a file into its exported async functions: [name, text up to the next export]. */
const functions = (src: string): Array<[string, string]> => src.split(/\nexport async function /).slice(1).map((p) => [p.slice(0, p.indexOf("(")), p.split(/\nexport /)[0]]);

describe("every way into the team portal checks who is asking", () => {
  it("every team page starts with requireTeam (the two 'no access' pages only show a message)", () => {
    const open = ["src/app/team/(console)/denied/page.tsx", "src/app/team/no-access/page.tsx"];
    const pages = walk("src/app/team").filter((f) => f.endsWith("/page.tsx"));
    expect(pages.length).toBeGreaterThan(30);
    expect(pages.filter((f) => !open.includes(f) && !/requireTeam\(/.test(read(f)))).toEqual([]);
    expect(read("src/app/team/(console)/layout.tsx")).toMatch(/requireTeam\(/); // the "denied" page sits inside this layout
    for (const f of open) expect(read(f)).not.toMatch(/getDb|schema\./); // and they read no data
  });

  it("every team API checks the session, or a signed short-lived link", () => {
    const routes = walk("src/app/api/team").filter((f) => f.endsWith("/route.ts"));
    expect(routes.length).toBeGreaterThan(0);
    expect(routes.filter((f) => !/apiTeam\(|readFileByLink\(/.test(read(f)))).toEqual([]);
  });

  it("every staff form action goes through run() or requireTeam(), and every candidate action through the candidate session", () => {
    for (const f of ["actions.ts", "work-actions.ts", "dept-actions.ts", "owner-actions.ts", "signup-actions.ts"]) {
      const src = read(`src/server/team/${f}`);
      expect(src.startsWith('"use server"')).toBe(true);
      const fns = functions(src);
      expect(fns.length).toBeGreaterThan(0);
      expect(fns.filter(([, body]) => !/\brun\(|requireTeam\(/.test(body)).map(([n]) => `${f}:${n}`)).toEqual([]);
    }
    // candidate side: these four are the public steps (ask for a code, apply, sign in, sign out); offer links carry their own token
    const publicSteps = ["candidateCodeAction", "applyAction", "candidateLoginAction", "candidateLogoutAction", "offerRespondAction", "offerSimulateSignAction", "offerPdfAction"];
    const cand = functions(read("src/server/team/candidate-actions.ts"));
    expect(cand.filter(([n, body]) => !publicSteps.includes(n) && !/await me\(\)/.test(body)).map(([n]) => n)).toEqual([]);
    for (const [n, body] of cand.filter(([x]) => ["candidateCodeAction", "candidateLoginAction"].includes(x))) expect(body, n).toMatch(/rateLimit\(|requestCandidateCode\(/);
  });

  it("every service that is given a person's context uses it to decide what that person may do", () => {
    const CHECK = /authorize\(|\bcan\(|listScope\(|isSuperAdmin|mayDecide\(|canSeeField\(|teamFor\(|requireStepUp\(|ctx\.userId|ctx\.sessionId|ctx\.grants|mayExport\(|\w+\(ctx[,)]/;
    const loose: string[] = [];
    for (const f of walk("src/server/team").filter((x) => x.endsWith(".ts") && !x.endsWith(".test.ts") && !/actions\.ts$/.test(x))) {
      for (const [name, body] of functions(read(f))) {
        const sig = body.slice(0, body.indexOf(")") + 1);
        if (!/ctx: (TeamContext|Pick<TeamContext)/.test(sig)) continue;
        if (!CHECK.test(body.slice(sig.length))) loose.push(`${f.replace("src/server/team/", "")}:${name}`);
      }
    }
    expect(loose).toEqual([]);
  });
});

describe("downloads and codes", () => {
  it("spreadsheet cells cannot start a formula, and downloads have one door", () => {
    const src = read("src/server/team/owner/exports.ts");
    expect(src).toMatch(/\^\[=\+\\-@\\t\\r\]/); // formula characters are neutralised
    const others = walk("src/app").filter((f) => /\/team\//.test(f) && /text\/csv/.test(read(f)));
    expect(others).toEqual(["src/app/api/team/export/route.ts"]);
  });

  it("a confirmation code is never shown on screen on the live site", () => {
    expect(read("src/server/team/settings.ts")).toMatch(/codeOnScreen = async \(\): Promise<boolean> => process\.env\.NODE_ENV !== "production" &&/);
    for (const f of ["src/server/team/stepup.ts", "src/server/team/hiring/applications.ts"]) {
      const src = read(f);
      expect(src, f).toMatch(/if \(await codeOnScreen\(\)\) return/);
      expect(src.match(/simulatedCode: code/g)?.length, f).toBe(1);
    }
  });

  it("no secret, key or password is written in the team source", () => {
    const bad = /(api[_-]?key|secret|password|token)\s*[:=]\s*["'][A-Za-z0-9_\-]{16,}["']/i;
    const hits = walk("src/server/team").concat(walk("src/app/team")).filter((f) => /\.(ts|tsx)$/.test(f) && !f.endsWith(".test.ts") && bad.test(read(f)));
    expect(hits).toEqual([]);
  });
});
