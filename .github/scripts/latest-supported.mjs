// The install specs for the RN matrix's `latest-supported` column: for each peer with a
// supported ceiling, the newest release of the newest supported major (`vitest@^5`).
// Read from the package's own peer requirements (src/peer-requirements.ts, the source the
// startup checks use), so the column moves when a range does (docs/upstream-policy.md).
// `@vitest/coverage-v8` follows Vitest's major: a provider and runtime from different
// releases fail to load. bunfig's minimumReleaseAge still applies to what this resolves.
//
//   node .github/scripts/latest-supported.mjs   →   vitest@^5 vite@^8 …
//
// With --libraries: the libraries whose presets and mocks the conformance probes check,
// each at the newest release inside its supported range (SUPPORTED_LIBRARY_VERSIONS in
// src/preset-map.ts) that is as old as bunfig's minimumReleaseAge, one spec per line:
//
//   node .github/scripts/latest-supported.mjs --libraries   →   react-native-reanimated@4.9.0 …
//
// An exact version, because `bun add` with a range keeps the locked version when the range
// admits it, and the check would then run on what the lockfile already has.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { PEER_REQUIREMENTS } from "../../packages/vitest-native/src/peer-requirements.ts";
import { SUPPORTED_LIBRARY_VERSIONS } from "../../packages/vitest-native/src/preset-map.ts";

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

/** The library install specs: each library at its supported range, newest release wins. */
export function latestLibrarySpecs(ranges = SUPPORTED_LIBRARY_VERSIONS) {
  return Object.entries(ranges).map(([name, range]) => `${name}@${range}`);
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

/** `name@range` as `name@version`, read from the npm registry. */
function exactSpec(spec, cutoff) {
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
  if (process.argv.includes("--libraries")) {
    const cutoff = Date.now() - minimumReleaseAge();
    console.log(
      latestLibrarySpecs()
        .map((spec) => exactSpec(spec, cutoff))
        .join("\n"),
    );
  }
  else console.log(latestSupportedSpecs().join(" "));
}
