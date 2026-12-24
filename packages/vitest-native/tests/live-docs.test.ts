import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error: a workflow script, no types
import {
  LIVE,
  namesItsVersion,
  publishLiveDocs,
  siteProblem,
} from "../../../.github/scripts/live-docs.mjs";
import { siteVersion } from "../../../website/.vitepress/version.ts";

// The public docs described features npm did not have, because the site was built from main
// (#967). It is now built from the docs/live branch, which .github/scripts/live-docs.mjs
// moves to the release npm installs. These run it against a repository of their own.
const repoRoot = path.resolve(import.meta.dirname, "../../..");
const roots: string[] = [];
afterAll(() => roots.forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })));

let origin: string;
let clone: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** Commits a version with one page to main, and tags it unless `tag` is false. */
function commit(version: string, page: string, { tag = true } = {}) {
  const files = {
    "packages/vitest-native/package.json": JSON.stringify({ version }),
    "website/index.md": page,
    ".github/workflows/ci.yml": `name: ${version}`,
  };
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(origin, file)), { recursive: true });
    fs.writeFileSync(path.join(origin, file), text);
  }
  git(origin, "add", "-A");
  git(origin, "commit", "-q", "-m", version);
  if (tag) git(origin, "tag", "-a", `v${version}`, "-m", version);
}
const live = (file: string) => git(origin, "show", `${LIVE}:${file}`);
const publish = (latest: string, ref?: string) => publishLiveDocs({ cwd: clone, latest, ref });

beforeEach(() => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "live-docs-test-"));
  roots.push(root);
  origin = path.join(root, "origin");
  clone = path.join(root, "clone");
  fs.mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  for (const [key, value] of [
    ["user.name", "test"],
    ["user.email", "test@example.com"],
    ["commit.gpgsign", "false"],
    ["tag.gpgsign", "false"],
  ])
    git(origin, "config", key, value);
  commit("1.0.0", "one");
  git(root, "clone", "-q", "--depth=1", `file://${origin}`, clone);
  git(clone, "config", "user.name", "test");
  git(clone, "config", "user.email", "test@example.com");
}, 60_000);

// Each runs dozens of git commands, which a busy machine can take many seconds over.
describe("the public docs' branch", { timeout: 60_000 }, () => {
  it("has the release's files, and not its workflows or main's later ones", () => {
    commit("1.1.0-rc.1", "unreleased");
    publish("1.0.0");
    expect(live("website/index.md")).toBe("one");
    expect(git(origin, "ls-tree", "-r", "--name-only", LIVE)).not.toContain(".github/workflows");
  });

  it("moves to a new release on top of the last, and stays while npm's latest does", () => {
    publish("1.0.0");
    const before = git(origin, "rev-parse", LIVE);
    commit("1.1.0", "two");
    expect(publish("1.0.0")).toBe("current");
    expect(git(origin, "rev-parse", LIVE)).toBe(before);
    publish("1.1.0");
    expect(live("website/index.md")).toBe("two");
    expect(git(origin, "rev-parse", `${LIVE}^`)).toBe(before);
  });

  it("takes a docs fix for the current release, and keeps it on the next check", () => {
    publish("1.0.0");
    commit("1.0.0", "one, corrected", { tag: false });
    publish("1.0.0", "main");
    expect(live("website/index.md")).toBe("one, corrected");
    expect(publish("1.0.0")).toBe("current");
    expect(live("website/index.md")).toBe("one, corrected");
  });

  it("refuses a candidate, a version with no tag, and a ref of another version", () => {
    expect(() => publish("1.1.0-rc.1")).toThrow(/not a stable release/);
    expect(() => publish("1.2.0")).toThrow(/v1\.2\.0/);
    expect(() => publish("1.0.0", "--upload-pack=x")).toThrow(/not a commit or a branch/);
    commit("1.1.0", "two");
    expect(() => publish("1.0.0", "main")).toThrow(/main is 1\.1\.0, but npm's latest is 1\.0\.0/);
    expect(git(origin, "branch", "--list", LIVE)).toBe("");
  });

  it("is one Vercel deploys", () => {
    const { deploymentEnabled } = JSON.parse(
      fs.readFileSync(path.join(repoRoot, "vercel.json"), "utf8"),
    ).git;
    expect(LIVE.startsWith("docs/")).toBe(true);
    expect(deploymentEnabled["docs/**"]).toBe(true);
  });
});

describe("the version the site shows", () => {
  it("is checked on the public site against npm's latest", () => {
    const page = (label: string) => `<span class="site-version" data-v-1>${label}</span>`;
    expect(siteProblem(page("v0.17.0"), "0.17.0")).toBeNull();
    expect(siteProblem(page("v0.17.0"), "0.17.1")).toMatch(/shows v0\.17\.0/);
    expect(siteProblem(page("unreleased"), "0.17.0")).toMatch(/shows unreleased/);
    expect(siteProblem("<p>an old build</p>", "0.17.0")).toMatch(/shows no version/);
    expect(["0.16.2", "0.17.0", "1.0.0"].map(namesItsVersion)).toEqual([false, true, true]);
    const component = "website/.vitepress/theme/components/SiteVersion.vue";
    expect(fs.readFileSync(path.join(repoRoot, component), "utf8")).toContain(
      '<span class="site-version">{{ data.label }}</span>',
    );
  });

  it("is marked unreleased for a release candidate, wherever it is built", () => {
    expect(siteVersion({ VERCEL_ENV: "production" }, "1.0.0-rc.1")).toEqual({
      label: "v1.0.0-rc.1",
      released: false,
    });
  });

  it("is the package's on the public site and in a local build", () => {
    const released = { label: "v1.0.0", released: true };
    expect(siteVersion({}, "1.0.0")).toEqual(released);
    expect(siteVersion({ VERCEL_ENV: "production" }, "1.0.0")).toEqual(released);
    expect(siteVersion({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: LIVE }, "1.0.0")).toEqual(
      released,
    );
  });

  it("is marked unreleased on a preview of any other branch", () => {
    for (const ref of ["main", "docs/a-change"])
      expect(siteVersion({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: ref }).released).toBe(
        false,
      );
  });
});
