// The install specs for the RN matrix's `latest-supported` column: for each peer with a
// supported ceiling, the newest release of the newest supported major (`vitest@^5`) that is
// as old as bunfig's minimumReleaseAge.
// Read from the package's own peer requirements (src/peer-requirements.ts, the source the
// startup checks use), so the column moves when a range does (docs/upstream-policy.md).
// `@vitest/coverage-v8` follows Vitest's major: a provider and runtime from different
// releases fail to load.
//
//   node .github/scripts/latest-supported.mjs   →   vitest@5.1.2 vite@8.4.5 …
//
// With --libraries: every library the conformance probes check, each at the newest release
// inside its supported range (SUPPORTED_LIBRARY_VERSIONS in src/preset-map.ts) or, for a
// library without one, inside the major the package develops against, one spec per line:
//
//   node .github/scripts/latest-supported.mjs --libraries   →   react-native-reanimated@4.9.0 …
//
// Exact versions, because `bun add` with a range keeps the locked version when the range
// admits it, and the check would then run on what the lockfile already has.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { PEER_REQUIREMENTS } from "../../packages/vitest-native/src/peer-requirements.ts";
import { SUPPORTED_LIBRARY_VERSIONS } from "../../packages/vitest-native/src/preset-map.ts";

const PACKAGE = new URL("../../packages/vitest-native/", import.meta.url);

export function latestSupportedSpecs(peers = PEER_REQUIREMENTS) {
  const specs = [];
  for (const peer of peers) {
    if (peer.maximumMajor === undefined) continue; // no ceiling: React follows React Native
    const newest = peer.maximumMajor - 1;
    specs.push(`${peer.name}@^${newest}`);
    if (peer.name === "vitest") specs.push(`@vitest/coverage-v8@^${newest}`);
  }
  return specs;
}

/** The libraries the conformance probes check, read from the probes themselves. */
export function probedLibraries() {
  const probes = new URL("tests-native/conformance/", PACKAGE);
  return fs
    .readdirSync(probes)
    .filter((file) => file.endsWith(".test.tsx"))
    .map((file) => {
      const source = fs.readFileSync(new URL(file, probes), "utf8");
      const name = /extractContract\(\s*"([^"]+)"/.exec(source)?.[1];
      if (name === undefined) throw new Error(`${file} names no library to check`);
      return name;
    });
}

/**
 * The library install specs, newest release wins: each library at its supported range, and
 * each other probed one within the major of its version in devDependencies.
 */
export function latestLibrarySpecs(
  ranges = SUPPORTED_LIBRARY_VERSIONS,
  probed = probedLibraries(),
) {
  const { devDependencies } = JSON.parse(fs.readFileSync(new URL("package.json", PACKAGE), "utf8"));
  const others = probed
    .filter((name) => !(name in ranges))
    .map((name) => {
      const major = /^\d+/.exec(devDependencies[name] ?? "")?.[0];
      if (major === undefined) throw new Error(`${name} has no exact version in devDependencies`);
      return [name, `^${major}`];
    });
  return [...Object.entries(ranges), ...others].map(([name, range]) => `${name}@${range}`);
}

/** The newest of `versions` (each with its publish date) published before `cutoff`. */
export function newestBefore(versions, published, cutoff) {
  const parts = (version) => version.split(".").map(Number);
  const [newest] = versions
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version))
    .filter((version) => Date.parse(published[version]) <= cutoff)
    .sort((a, b) => {
      const [x, y] = [parts(a), parts(b)];
      return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
    });
  return newest;
}

/**
 * `name@range` as `name@version`: the newest release in the range that is as old as
 * bunfig's minimumReleaseAge, read from the npm registry.
 */
export function exactSpec(spec) {
  const cutoff = Date.now() - minimumReleaseAge();
  const view = (...args) =>
    JSON.parse(execFileSync("npm", ["view", ...args, "--json"], { encoding: "utf8" }));
  const name = spec.slice(0, spec.indexOf("@", 1));
  const version = newestBefore([view(spec, "version")].flat(), view(name, "time"), cutoff);
  if (version === undefined) throw new Error(`no release of ${spec} is old enough to install`);
  return `${name}@${version}`;
}

/** bunfig's minimumReleaseAge, in milliseconds. */
function minimumReleaseAge() {
  const bunfig = fs.readFileSync(new URL("../../bunfig.toml", import.meta.url), "utf8");
  return Number(/^minimumReleaseAge\s*=\s*(\d+)/m.exec(bunfig)[1]) * 1000;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const libraries = process.argv.includes("--libraries");
  const specs = libraries ? latestLibrarySpecs() : latestSupportedSpecs();
  console.log(specs.map((spec) => exactSpec(spec)).join(libraries ? "\n" : " "));
}
