import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { expoSdkList, PEER_REQUIREMENTS, SUPPORTED_EXPO_SDKS } from "../src/peer-requirements.js";
import { docsUrl } from "../src/docs-url.mjs";
import { KNOWN_BAD_NODE } from "../src/node-range";
import { recommendedFloors } from "./support/recommended-floors";

// GitHub shows the repository's README.md and npm shows the package's, so the two are
// one document kept in two places. They had drifted to 575 and 1045 lines with
// different component counts and different Jest advice. The package copy differs only
// inside the contributors markers, which scripts/contributors.mjs fills in the
// repository copy alone. Their Requirements table is read from the sources the plugin
// and CI use, so a version-range change that leaves it behind fails here.
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(packageRoot, "../..");
const ROOT_README = path.join(repoRoot, "README.md");
const PACKAGE_README = path.join(packageRoot, "README.md");

const SITE_URL = docsUrl("");

const CONTRIBUTORS = /<!-- contributors:start -->[\s\S]*?<!-- contributors:end -->/;
const outsideContributors = (file: string) =>
  fs.readFileSync(file, "utf8").replace(CONTRIBUTORS, "<!-- contributors -->");

// The rows of the first table under "## Requirements", up to the next heading.
function requirementRows(file: string): Map<string, string> {
  const text = fs.readFileSync(file, "utf8");
  const from = text.indexOf("## Requirements");
  const to = text.indexOf("\n## ", from + 1);
  const section = text.slice(from, to === -1 ? undefined : to);
  return new Map(
    [...section.matchAll(/^\|\s*([^|]*?)\s*\|\s*([^|]+?)\s*\|$/gm)]
      .filter(([, name, value]) => name !== "" && !/^-+$/.test(name) && !/^-+$/.test(value))
      .map(([, name, value]) => [name, value]),
  );
}

const peer = (name: string) => PEER_REQUIREMENTS.find((p) => p.name === name)!;
const majors = (name: string) => {
  const { minimum, maximumMajor } = peer(name);
  const first = Number(minimum.split(".")[0]);
  return Array.from({ length: maximumMajor! - first }, (_, i) => `${first + i}.x`);
};
const list = (items: string[]) =>
  items.length < 3 ? items.join(" or ") : `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;

describe("README.md", () => {
  it("is the same document in the repository and in the package, outside the contributors list", () => {
    expect(outsideContributors(PACKAGE_README)).toBe(outsideContributors(ROOT_README));
  });

  // "22.13.0" is written "22.13", "22.22.3" as is.

  function expectedRequirements(site: string): Map<string, string> {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
    const { rn } = JSON.parse(
      fs.readFileSync(path.join(repoRoot, ".github", "rn-matrix.json"), "utf8"),
    );
    // One clause per supported Node line: a bounded range names its major ("22.22.3+ on Node
    // 22"), the open-ended last one does not ("26+"). "24.12.0" is written "24.12".
    const nodeRow = (manifest.engines.node as string).split("||").map((range) => {
      const floor = range.trim().match(/>=(\S+)/)![1];
      const short = floor.replace(/(\.0)+$/, "");
      const major = floor.split(".")[0];
      // A supported release that doctor warns on is named, with a link to why.
      const bad = Object.entries(KNOWN_BAD_NODE)
        .filter(([version]) => version.split(".")[0] === major)
        .map(([version, { docs }]) => `[${version}](${docs.replace(SITE_URL, site)})`);
      const except = bad.length > 0 ? ` except ${bad.join(" and ")}` : "";
      return `${short}+${range.includes("<") ? ` on Node ${major}` : ""}${except}`;
    });
    const rows = new Map([
      [
        "Node.js",
        nodeRow.length === 1
          ? nodeRow[0]
          : `${nodeRow.slice(0, -1).join(", ")}, or ${nodeRow.at(-1)}`,
      ],
      ["Vitest", list(majors("vitest"))],
      // One caret range per supported major, or the single minimum when only one major is.
      [
        "Vite",
        list(
          Object.values(peer("vite").minimumByMajor ?? { only: peer("vite").minimum }).map(
            (v) => `^${v}`,
          ),
        ),
      ],
      ["React", `${peer("react").minimum.split(".")[0]} or later`],
      ["React Native", `${rn[0]}–${rn.at(-1)}`],
      ["Expo SDK", expoSdkList("and", SUPPORTED_EXPO_SDKS)],
      [
        "React Native Testing Library",
        `${list(majors("@testing-library/react-native"))} (optional)`,
      ],
    ]);
    // A recommended floor (a release below it runs, with a startup warning) follows the range.
    for (const floor of recommendedFloors()) {
      const row = rows.get(floor.label);
      if (row === undefined) throw new Error(`no requirements row for ${floor.label}`);
      rows.set(floor.label, `${row} (${floor.version} or later recommended)`);
    }
    return rows;
  }

  it.each([
    ["README.md", PACKAGE_README, SITE_URL],
    ["website/guide/install.md", path.join(repoRoot, "website/guide/install.md"), ""],
  ])("%s states the supported versions the plugin and CI use", (_name, file, site) => {
    expect(Object.fromEntries(requirementRows(file))).toEqual(
      Object.fromEntries(expectedRequirements(site)),
    );
  });
});
