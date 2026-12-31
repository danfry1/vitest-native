/**
 * The RN matrix's latest-supported column installs the newest release of each peer's
 * newest supported major (.github/scripts/latest-supported.mjs), read from the same peer
 * requirements the startup checks enforce, so a range change moves the column too.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import {
  latestLibrarySpecs,
  latestSupportedSpecs,
  newestBefore,
  probedLibraries,
} from "../../../.github/scripts/latest-supported.mjs";
// @ts-expect-error — runtime .mjs, no types
import { mismatches, splitSpec, withOverrides } from "../../../.github/scripts/install-exact.mjs";
import { PEER_REQUIREMENTS } from "../src/peer-requirements";
import { SUPPORTED_LIBRARY_VERSIONS } from "../src/preset-map";

describe("latest-supported specs", () => {
  it("installs every capped peer at its newest supported major, with Vitest's coverage provider in lockstep", () => {
    const specs: string[] = latestSupportedSpecs();
    for (const peer of PEER_REQUIREMENTS.filter((p) => p.maximumMajor !== undefined)) {
      expect(specs).toContain(`${peer.name}@^${peer.maximumMajor! - 1}`);
    }
    const vitest = specs.find((s) => s.startsWith("vitest@"))!;
    expect(specs).toContain(`@vitest/coverage-v8@${vitest.slice("vitest@".length)}`);
  });

  it("follows a range change", () => {
    expect(
      latestSupportedSpecs([
        { name: "vitest", minimum: "6.0.0", maximumMajor: 7 },
        { name: "react", minimum: "19.0.0" },
      ]),
    ).toEqual(["vitest@^6", "@vitest/coverage-v8@^6"]);
  });

  it("picks the newest release old enough to install, by version, not by date", () => {
    const published = {
      "4.9.0": "2026-12-01",
      "4.10.0": "2026-12-02",
      "4.8.2": "2026-12-03",
      "4.11.0": "2026-12-20",
      "5.0.0-beta.1": "2026-12-01",
    };
    const pick = (cutoff: string) =>
      newestBefore(Object.keys(published), published, Date.parse(cutoff));
    expect(pick("2026-12-10")).toBe("4.10.0");
    expect(pick("2026-12-21")).toBe("4.11.0");
    expect(pick("2026-11-01")).toBeUndefined();
  });

  it("installs each conformance-checked library at its supported range", () => {
    const specs: string[] = latestLibrarySpecs();
    expect(specs.length).toBeGreaterThan(0);
    for (const [name, range] of Object.entries(SUPPORTED_LIBRARY_VERSIONS)) {
      expect(specs).toContain(`${name}@${range}`);
    }
    expect(latestLibrarySpecs({ "react-native-reanimated": ">=5.0.0 <6" }, [])).toEqual([
      "react-native-reanimated@>=5.0.0 <6",
    ]);
  });

  // Four of twelve were installed at their newest, so a gap on a newer screens or
  // keyboard-controller showed only once this repository updated to it.
  it("moves every library a conformance probe checks, within its major when it has no range", () => {
    const probed: string[] = probedLibraries();
    expect(probed).toEqual(
      expect.arrayContaining(["react-native-screens", "react-native-keyboard-controller"]),
    );
    const moved = latestLibrarySpecs().map((spec: string) => splitSpec(spec).name);
    expect(probed.filter((name) => !moved.includes(name))).toEqual([]);
    expect(latestLibrarySpecs({}, ["react-native-screens"])).toEqual(["react-native-screens@^4"]);
    expect(() => latestLibrarySpecs({}, ["not-installed"])).toThrow("not-installed");
  });
});

describe("the install of those releases", () => {
  const wanted = ["vite@8.4.5", "@vitest/coverage-v8@5.1.2"].map((spec) => splitSpec(spec));

  it("reads a scoped name, and refuses a spec with no version", () => {
    expect(wanted[1]).toEqual({ name: "@vitest/coverage-v8", version: "5.1.2" });
    expect(() => splitSpec("@vitest/coverage-v8")).toThrow("names no version");
  });

  it("moves an override of a package it installs, and no other", () => {
    const manifest = { name: "root", overrides: { vite: "8.3.8", "shell-quote": "1.11.0" } };
    expect(withOverrides(manifest, wanted)).toEqual({
      name: "root",
      overrides: { vite: "8.4.5", "shell-quote": "1.11.0" },
    });
  });

  it("names each package installed at another version", () => {
    const installed = (name: string) => (name === "vite" ? "8.3.8" : "5.1.2");
    expect(mismatches(wanted, installed)).toEqual(["vite is 8.3.8, not 8.4.5"]);
  });
});

// `bun add` can keep the locked version, and the job then tests nothing new.
it("every workflow installs other releases through install-exact.mjs", () => {
  const github = new URL("../../../.github/", import.meta.url);
  const files = fs
    .readdirSync(github, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.ya?ml$/.test(file));
  expect(files.length).toBeGreaterThan(5);
  const adds = files.flatMap((file) =>
    fs
      .readFileSync(new URL(file.replaceAll("\\", "/"), github), "utf8")
      .split("\n")
      .filter(
        (line) => !/^\s*#/.test(line) && /\bbun\s+(add|update|upgrade|a|i\s+\S*@)\b/.test(line),
      )
      .map((line) => `${file}: ${line.trim()}`),
  );
  expect(adds).toEqual([]);
});
