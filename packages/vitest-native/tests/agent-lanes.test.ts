import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// agents/lanes.json says which lane owns each file, and AGENTS.md and the lane files in
// agents/lanes/ are what every agent reads before working here. These checks keep both
// true: every tracked file has exactly one owner, and every path the guide names exists.
const repoRoot = path.resolve(import.meta.dirname, "../../..");

type Lane = { name: string; globs: string[] };
type LanesConfig = { shared: string[]; lanes: Lane[] };
const LANES: LanesConfig = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "agents/lanes.json"), "utf8"),
);

/** A glob as an anchored regular expression: `**` crosses segments, `*` does not. */
function globToRegExp(glob: string): RegExp {
  const source = glob
    .split("**")
    .map((part) =>
      part
        .split("*")
        .map((text) => text.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
        .join("[^/]*"),
    )
    .join(".*");
  return new RegExp(`^${source}$`);
}

const sharedPatterns = LANES.shared.map(globToRegExp);
const lanePatterns = LANES.lanes.map((lane) => ({
  name: lane.name,
  globs: lane.globs.map(globToRegExp),
}));

/** "shared", the first lane with a matching glob, or undefined if nothing owns the file. */
function laneOf(file: string): string | undefined {
  if (sharedPatterns.some((re) => re.test(file))) return "shared";
  return lanePatterns.find((lane) => lane.globs.some((re) => re.test(file)))?.name;
}
const packageRoot = path.join(repoRoot, "packages/vitest-native");
const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

const laneNames = LANES.lanes.map((lane) => lane.name);

const guideFiles = [
  "AGENTS.md",
  ...fs.readdirSync(path.join(repoRoot, "agents/lanes")).map((file) => `agents/lanes/${file}`),
];
const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), "utf8");

describe("glob matching", () => {
  it("keeps * inside one path segment and lets ** cross segments", () => {
    expect(globToRegExp("src/*").test("src/plugin.ts")).toBe(true);
    expect(globToRegExp("src/*").test("src/native/loader.mjs")).toBe(false);
    expect(globToRegExp("src/**").test("src/native/loader.mjs")).toBe(true);
    expect(globToRegExp("*.md").test("README.md")).toBe(true);
    expect(globToRegExp("*.md").test("website/index.md")).toBe(false);
  });

  it("treats dots and other regex characters in a glob literally", () => {
    expect(globToRegExp("bun.lock").test("bunxlock")).toBe(false);
  });
});

describe("lane ownership", () => {
  it("gives every tracked file a lane, or marks it shared", () => {
    const unowned = tracked.filter((file) => laneOf(file) === undefined);
    expect(unowned).toEqual([]);
  });

  it("has no glob that matches nothing", () => {
    const dead = [...LANES.shared, ...LANES.lanes.flatMap((lane) => lane.globs)].filter(
      (glob) => !tracked.some((file) => globToRegExp(glob).test(file)),
    );
    expect(dead).toEqual([]);
  });

  it("settles overlaps by order", () => {
    expect(laneOf("packages/vitest-native/src/native/boundary.mjs")).toBe("compat");
    expect(laneOf("packages/vitest-native/src/native/loader.mjs")).toBe("runtime");
    expect(laneOf("packages/vitest-native/src/preset-map.ts")).toBe("compat");
    expect(laneOf("packages/vitest-native/src/plugin.ts")).toBe("runtime");
    expect(laneOf("packages/vitest-native/package.json")).toBe("delivery");
    expect(laneOf("packages/vitest-native/README.md")).toBe("docs");
    expect(laneOf("packages/vitest-native/tests/plugin.test.ts")).toBe("shared");
  });
});

describe("the agent guide", () => {
  it("lists exactly the lanes in agents/lanes.json, each with its own file", () => {
    const linked = [...read("AGENTS.md").matchAll(/\[(\w+)\]\(agents\/lanes\/(\w+)\.md\)/g)].map(
      (m) => m[1],
    );
    expect(linked).toEqual(laneNames);
    expect(
      guideFiles
        .filter((file) => file.startsWith("agents/lanes/"))
        .map((f) => path.basename(f, ".md"))
        .sort(),
    ).toEqual([...laneNames].sort());
  });

  it("names only paths that exist", () => {
    // Backticked tokens that look like paths. A leading `/` means the repository root;
    // otherwise a path is relative to packages/vitest-native, then to the root.
    const PATH = /`(\/?[\w.-]+(?:\/[\w.*{},-]*)+|[\w-]+\.(?:mjs|ts|json|md|yml|lock|sh))`/g;
    // Build output, ignored directories and git refs: named so agents know them, never tracked.
    const NOT_FILES = new Set([
      "dist/",
      "build-stamp.json",
      ".vitest/",
      ".tmp/",
      "coverage/",
      "origin/main",
    ]);
    const missing: string[] = [];
    for (const file of guideFiles) {
      for (const [, token] of read(file).matchAll(PATH)) {
        if (NOT_FILES.has(token)) continue;
        const fromRoot = token.startsWith("/");
        const clean = token.replace(/^\//, "").replace(/\/$/, "");
        const expanded = clean.includes("{")
          ? clean.replace(/\{([^}]*)\}/, "\0").split("\0").length === 2
            ? (clean.match(/\{([^}]*)\}/)?.[1] ?? "")
                .split(",")
                .map((part) => clean.replace(/\{[^}]*\}/, part.trim()))
            : [clean]
          : [clean];
        for (const candidate of expanded) {
          const bases = fromRoot ? [repoRoot] : [packageRoot, repoRoot];
          const found = candidate.includes("*")
            ? bases.some((base) => {
                const prefix = path.relative(repoRoot, base);
                const re = globToRegExp(prefix ? `${prefix}/${candidate}` : candidate);
                return tracked.some((f) => re.test(f));
              })
            : bases.some((base) => fs.existsSync(path.join(base, candidate))) ||
              tracked.some((f) => f.endsWith(`/${candidate}`) || f === candidate);
          if (!found) missing.push(`${file}: ${token}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("keeps machine-specific and private paths out", () => {
    const leaks = guideFiles.flatMap((file) =>
      [...read(file).matchAll(/~\/|\/Users\/|\/private\/tmp|vitest-native-planning/g)].map(
        (m) => `${file}: ${m[0]}`,
      ),
    );
    expect(leaks).toEqual([]);
  });
});

// The guide is the contract every contributor works to, so what it says about the process
// must match how the project works, and each rule must stay short enough to read as one.
describe("the guide's rules", () => {
  const agents = read("AGENTS.md");
  const laneFiles = guideFiles.filter((file) => file.startsWith("agents/lanes/"));

  it("keeps every lane-file bullet to one short rule", () => {
    // Incident history belongs in the code comment or test where the trap lives; a lane
    // file keeps the rule and names that place.
    const MAX = 300;
    const bullets = laneFiles.flatMap((file) =>
      read(file)
        .split("\n")
        .filter((line) => line.startsWith("- "))
        .map((line) => ({ file, line })),
    );
    expect(bullets.length).toBeGreaterThan(100);
    const long = bullets
      .filter(({ line }) => line.length > MAX)
      .map(({ file, line }) => `${file} (${line.length}): ${line.slice(0, 60)}…`);
    expect(long).toEqual([]);
  });

  it("states the merge process: who merges, on what conditions, and what only the maintainer decides", () => {
    const merging = /### Merging\n([\s\S]*?)\n## /.exec(agents)?.[1] ?? "";
    for (const term of [
      "lead agent",
      "independent review",
      "did not write",
      "reviewed again",
      "required checks are green",
      "review thread is resolved",
      "next in the merge order",
      "--match-head-commit",
      "Only the maintainer",
      "release tags",
      "2FA",
      "new dependencies",
    ])
      expect(merging, term).toContain(term);
    expect(agents).not.toMatch(/a maintainer's\s+merge/);
  });

  it("names the two ways a behaviour change ships, as ADR 0016-a and the releases do", () => {
    expect(agents).toMatch(/A change still on trial[\s\S]*?flag table/);
    expect(agents).toMatch(/A decided change to a default or behaviour\s+ships in a minor release/);
    expect(agents).not.toMatch(/Every behaviour change goes behind the flag table/);
    const adr = fs.readFileSync(
      path.join(packageRoot, "docs/adr/0001-b-capped-flag-table.md"),
      "utf8",
    );
    expect(adr).toContain("- **Status:** Superseded by [0016-a](0016-a-one-flag-table.md)");
  });

  it('gives "Behaviour change:" to changed behaviour and "Breaking:" to raised requirements', () => {
    const delivery = read("agents/lanes/delivery.md");
    expect(delivery).toMatch(/changed default or behaviour[^\n]*"Behaviour change:"/);
    expect(delivery).toMatch(/raised requirement[^\n]*"Breaking:"/);
    const sources = [...guideFiles, "CONTRIBUTING.md"];
    const wrong = sources.filter((file) =>
      /behaviou?r changes?[^.\n]*"Breaking:"/i.test(read(file)),
    );
    expect(wrong).toEqual([]);
  });

  it("lets check-changeset decide when a changeset is needed", () => {
    expect(agents).not.toMatch(/- a changeset is added;/);
    expect(agents).toMatch(/changeset if `scripts\/check-changeset\.mjs` requires one/);
  });

  it("names no standard it does not link", () => {
    expect(agents).not.toMatch(/workflow standard/);
  });
});
