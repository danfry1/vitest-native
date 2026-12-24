import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SECTIONS } from "../../../website/.vitepress/sections.ts";

// The roadmap page (website/roadmap.md) names the next release in its front matter
// (`next: '0.17'`) and describes it as upcoming. Once that release ships, the page reads as
// stale, so this fails as soon as the package version reaches it: the version PR that
// publishes it has to move the page on. A release candidate of the next release keeps the
// page current; the release itself, or any later version, does not.
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "../..");
const ROADMAP = path.join(repoRoot, "website", "roadmap.md");
const read = (...parts: string[]) => fs.readFileSync(path.join(repoRoot, ...parts), "utf8");

const REPO = "https://github.com/danfry1/vitest-native";
const SITE = "https://vitest-native.danfry.dev";

/** True once `version` is the `next` release (not a candidate of it) or anything later. */
function hasReached(version: string, next: string): boolean {
  const [core, prerelease] = version.split("-", 2);
  const have = core.split(".").map(Number);
  const want = [...next.split(".").map(Number), 0, 0].slice(0, 3);
  for (let i = 0; i < 3; i++) {
    if (have[i] !== want[i]) return have[i] > want[i];
  }
  return prerelease === undefined;
}

function nextRelease(): string {
  const front = read("website", "roadmap.md").match(/^---\n([\s\S]*?)\n---\n/);
  const next = front?.[1].match(/^next:\s*['"]?(\d+\.\d+)['"]?\s*$/m)?.[1];
  if (!next) throw new Error("website/roadmap.md: front matter needs `next: '<major>.<minor>'`");
  return next;
}

describe("hasReached", () => {
  it.each([
    ["0.16.0-rc.1", false],
    ["0.16.3", false],
    ["0.17.0-rc.1", false],
    ["0.17.0", true],
    ["0.17.1", true],
    ["0.18.0-rc.1", true],
    ["1.0.0", true],
  ])("%s against 0.17 is %s", (version, reached) => {
    expect(hasReached(version, "0.17")).toBe(reached);
  });
});

describe("website/roadmap.md", () => {
  const page = fs.readFileSync(ROADMAP, "utf8");
  const next = nextRelease();

  it("names a release that has not shipped yet", () => {
    const { version } = JSON.parse(read("packages", "vitest-native", "package.json"));
    expect(
      hasReached(version, next),
      `vitest-native ${version} has reached ${next}, which website/roadmap.md still calls next. ` +
        "Rewrite the page for the release after it and update `next` in its front matter.",
    ).toBe(false);
  });

  it("heads its next section with that release and links the milestones", () => {
    expect(page).toMatch(new RegExp(`^## Next: ${next.replace(".", "\\.")}$`, "m"));
    expect(page).toContain(`${REPO}/milestones`);
  });

  it("is in the site's navigation", () => {
    const links = SECTIONS.flatMap((section) => section.pages.map((p) => p.link));
    expect(links).toContain("/roadmap");
  });

  it("is named in the release steps the version PR follows", () => {
    expect(read("CONTRIBUTING.md")).toContain("website/roadmap.md");
    expect(read(".claude", "skills", "release-rc", "SKILL.md")).toContain("website/roadmap.md");
  });
});

// GitHub shows the repository's README and npm shows the package's: both are checked.
describe.each([
  ["README.md", ["README.md"]],
  ["packages/vitest-native/README.md", ["packages", "vitest-native", "README.md"]],
])("%s", (_name, parts) => {
  const readme = read(...parts);
  const section = (heading: string) => {
    const from = readme.indexOf(`\n## ${heading}\n`);
    expect(from, heading).toBeGreaterThan(-1);
    const to = readme.indexOf("\n## ", from + 1);
    return readme.slice(from, to === -1 ? undefined : to);
  };

  it("links the roadmap and invites issues through both templates", () => {
    const invite = section("Roadmap and feedback");
    expect(invite).toContain(`${SITE}/roadmap`);
    expect(invite).toContain(`${REPO}/issues/new?template=bug_report.yml`);
    expect(invite).toContain(`${REPO}/issues/new?template=feature_request.yml`);
    for (const template of ["bug_report.yml", "feature_request.yml"]) {
      expect(fs.existsSync(path.join(repoRoot, ".github", "ISSUE_TEMPLATE", template))).toBe(true);
    }
  });

  it("links the releases index from Learn more, not one release's notes", () => {
    const learnMore = section("Learn more");
    expect(learnMore).toContain(`${SITE}/releases/`);
    expect(learnMore).not.toMatch(/\/releases\/\d/);
  });
});
