import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gitEnv, gitFixture } from "./git-fixture";

// Vercel runs website/scripts/skip-unless-site-changed.sh before each deployment: exit 0
// skips it. A pull request's branch used to build whenever main had changed the site since
// Vercel's last deployment, because the script diffed from that newer main commit. This
// runs the script in a scratch repository: main and a branch, as Vercel sees them.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SCRIPT = path.join(repoRoot, "website/scripts/skip-unless-site-changed.sh");

let repo = "";
afterAll(() => {
  if (repo) fs.rmSync(repo, { recursive: true, force: true });
});
/** Exit code of the script for a deployment of `head`, after Vercel's last one at `previous`. */
function skipScript(head: string, previous?: string): number {
  const run = spawnSync("bash", [SCRIPT], {
    cwd: repo,
    encoding: "utf8",
    env: { ...gitEnv, VERCEL_GIT_COMMIT_SHA: head, VERCEL_GIT_PREVIOUS_SHA: previous ?? "" },
  });
  return run.status ?? -1;
}

const SKIP = 0;
const BUILD = 1;

describe.skipIf(process.platform === "win32")("the Vercel skip script", () => {
  let start = "";
  let featureCode = "";
  let mainDocs = "";
  let mainCode = "";
  let branchDocs = "";
  let orphan = "";
  let mainTwoCommits = "";
  beforeAll(() => {
    const fixture = gitFixture("site-skip-", [
      { name: "start", branch: "main", files: { "website/index.md": "# one\n" } },
      {
        name: "featureCode",
        branch: "feature",
        parent: "start",
        files: { "packages/vitest-native/src/plugin.ts": "// code\n" },
      },
      { name: "mainDocs", branch: "main", files: { "website/index.md": "# two\n" } },
      {
        name: "mainCode",
        branch: "main",
        files: { "packages/vitest-native/src/other.ts": "// code\n" },
      },
      // A push of two commits whose site change is not in the last one.
      { name: "mainSiteThree", branch: "main", files: { "website/index.md": "# three\n" } },
      {
        name: "mainTwoCommits",
        branch: "main",
        files: { "packages/vitest-native/src/third.ts": "// code\n" },
      },
      {
        name: "branchDocs",
        branch: "docs-branch",
        parent: "start",
        files: { "website/guide.md": "# guide\n" },
      },
      // No parent: site-data's orphan commit, holding only the matrix page.
      { name: "orphan", branch: "site-data", files: { "fidelity-matrix.md": "matrix\n" } },
    ]);
    repo = fixture.root;
    ({ start, featureCode, mainDocs, mainCode, mainTwoCommits, branchDocs, orphan } = fixture.sha);
  });

  it("skips a branch that changes no site input, though main changed the site since", () => {
    expect(skipScript(featureCode, mainDocs)).toBe(SKIP);
    expect(skipScript(featureCode)).toBe(SKIP);
  });

  it("builds a branch that changes the site", () => {
    expect(skipScript(branchDocs, mainDocs)).toBe(BUILD);
    expect(skipScript(branchDocs)).toBe(BUILD);
  });

  it("builds main when the site changed since its last deployment, and only then", () => {
    expect(skipScript(mainDocs, start)).toBe(BUILD);
    expect(skipScript(mainCode, mainDocs)).toBe(SKIP);
  });

  it("builds a push of several commits when one of them changed the site", () => {
    expect(skipScript(mainTwoCommits, mainCode)).toBe(BUILD);
  });

  it("builds when there is nothing to compare with", () => {
    expect(skipScript(start)).toBe(BUILD);
    // The previous deployment shares no history with this one (site-data's orphan commit).
    expect(skipScript(featureCode, orphan)).toBe(BUILD);
  });
});

// The site-data branch holds the fidelity matrix page for the site's build, not a site, so
// the commit the matrix workflow pushes there turns Vercel's deployments off for it.
describe("the site-data branch", () => {
  it("carries a vercel.json that turns its deployments off", () => {
    const workflow = fs.readFileSync(
      path.join(repoRoot, ".github/workflows/native-rn-matrix.yml"),
      "utf8",
    );
    expect(workflow).toContain(
      `printf '{ "git": { "deploymentEnabled": false } }\\n' > vercel.json`,
    );
    expect(workflow).toContain("git add fidelity-matrix.md vercel.json");
  });
});

// Every push to a branch Vercel watches creates a deployment, even one the skip script then
// cancels, and the plan caps deployments per day. Only main and docs/ branches deploy.
describe("which branches Vercel deploys", () => {
  const config = JSON.parse(fs.readFileSync(path.join(repoRoot, "vercel.json"), "utf8"));
  it("is main and docs/ branches only", () => {
    expect(config.git.deploymentEnabled).toEqual({ "**": false, main: true, "docs/**": true });
  });
  it("is stated in CONTRIBUTING.md", () => {
    const contributing = fs.readFileSync(path.join(repoRoot, "CONTRIBUTING.md"), "utf8");
    expect(contributing).toContain("Vercel deploys only `main` and branches named `docs/…`");
  });
});
