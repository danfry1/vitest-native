/**
 * scripts/scratch-install.mjs: a throwaway fixture install keeps the release cooldown and
 * the repository's resolutions, so it cannot pull young transitive packages. Nothing here
 * touches the network: bun, the registry's publish times and semver are stubbed.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import {
  chooseOverrides,
  nonRegistryPackages,
  scratchInstall,
} from "../scripts/scratch-install.mjs";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-11-09T12:00:00Z");
const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** A bun.lock as bun writes it: trailing commas, `[id, registry, meta, integrity]` rows. */
function bunLock(
  top: Record<string, string>,
  packages: Record<string, [string, Record<string, string>?]>,
): string {
  const rows = Object.entries(packages)
    .map(
      ([key, [id, deps]]) =>
        `    "${key}": ["${id}", "", ${JSON.stringify(deps ? { dependencies: deps } : {})}, "sha512-x"],`,
    )
    .join("\n");
  return `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": {\n      "name": "scratch",\n      "dependencies": ${JSON.stringify(top)},\n    },\n  },\n  "packages": {\n${rows}\n  },\n}\n`;
}

const REPO_LOCK = bunLock(
  {},
  {
    vite: ["vite@8.3.5", { rolldown: "1.2.15" }],
    rolldown: ["rolldown@1.2.15"],
    "@react-native/codegen": ["@react-native/codegen@0.88.0"],
    debug: ["debug@4.4.0"],
    "foo/debug": ["debug@2.6.9"],
    react: ["react@19.2.4"],
    picomatch: ["picomatch@4.0.3"],
  },
);

/** Exact-or-caret satisfaction, enough for these fixtures. */
const satisfies = (pairs: [string, string][]) =>
  pairs.map(([version, range]) =>
    range.startsWith("^")
      ? version.split(".")[0] === range.slice(1).split(".")[0] && version >= range.slice(1)
      : version === range,
  );

function scratch(dependencies: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-scratch-"));
  temps.push(dir);
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "scratch", dependencies }),
  );
  return dir;
}

/** A bun stub: each `--lockfile-only` writes the lock for the overrides now in package.json. */
function fakeBun(resolve: (overrides: Record<string, string>) => string) {
  const calls: string[][] = [];
  const exec = (command: string, args: string[], cwd: string) => {
    calls.push([command, ...args]);
    if (args.includes("--lockfile-only")) {
      const manifest = JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"));
      fs.writeFileSync(path.join(cwd, "bun.lock"), resolve(manifest.overrides ?? {}));
    }
  };
  return { exec, calls };
}

/** The scratch tree: react-native's pinned codegen, and vite at whatever is newest or overridden. */
const scratchResolution = (overrides: Record<string, string>) =>
  bunLock(
    { "react-native": "0.86.3", react: "19.2.8" },
    {
      "react-native": [
        "react-native@0.86.3",
        { "@react-native/codegen": "0.86.3", vite: "^8.3.0" },
      ],
      "@react-native/codegen": ["@react-native/codegen@0.86.3"],
      react: ["react@19.2.8"],
      // vite pins its rolldown exactly, as the real one does.
      vite: [
        `vite@${overrides.vite ?? "8.3.7"}`,
        { rolldown: overrides.vite ? "1.2.15" : "1.2.18" },
      ],
      rolldown: [`rolldown@${overrides.vite ? "1.2.15" : "1.2.18"}`],
    },
  );

/**
 * A chain longer than the resolution rounds (5), as the `@babel/*` helpers were: each
 * link's scratch copy asks `^7.0.5` of the next, the repository's copy `^7.0.0`.
 */
const CHAIN = ["h0", "h1", "h2", "h3", "h4", "h5", "h6"];
const CHAIN_REPO_LOCK = bunLock(
  {},
  Object.fromEntries(
    CHAIN.map((name, i): [string, [string, Record<string, string>?]] => [
      name,
      [`${name}@7.0.0`, CHAIN[i + 1] ? { [CHAIN[i + 1]]: "^7.0.0" } : undefined],
    ]),
  ),
);
const chainResolution = (overrides: Record<string, string>) =>
  bunLock(
    { app: "1.0.0" },
    {
      app: ["app@1.0.0", { h0: "^7.0.0" }],
      ...Object.fromEntries(
        CHAIN.map((name, i): [string, [string, Record<string, string>?]] => {
          const version = overrides[name] ?? "7.0.5";
          return [
            name,
            [`${name}@${version}`, CHAIN[i + 1] ? { [CHAIN[i + 1]]: `^${version}` } : undefined],
          ];
        }),
      ),
    },
  );

describe("scratch-install", () => {
  it("refuses a top level that is not exact versions", async () => {
    const dir = scratch({ "react-native": "^0.86.3", vitest: "file:../vitest-native.tgz" });
    const { exec, calls } = fakeBun(scratchResolution);
    await expect(scratchInstall(dir, { exec, satisfies, repoLockText: REPO_LOCK })).rejects.toThrow(
      "react-native@^0.86.3",
    );
    expect(calls).toEqual([]);
  });

  it("overrides to the repository's single resolution only where every range accepts it", () => {
    const overrides = chooseOverrides({
      repoLock: JSON.parse(REPO_LOCK.replace(/,(\s*[}\]])/g, "$1")),
      scratchLock: JSON.parse(
        bunLock(
          { react: "19.2.8", "react-native": "0.86.3" },
          {
            "react-native": [
              "react-native@0.86.3",
              {
                "@react-native/codegen": "0.86.3",
                picomatch: "2.3.1",
                vite: "^8.3.0",
                debug: "^4.0.0",
              },
            ],
            "@react-native/codegen": ["@react-native/codegen@0.86.3"],
            // Two ranges, neither met by the repository's 4.0.3, ahead of vite: each
            // candidate's verdicts must stay its own.
            picomatch: ["picomatch@2.3.1"],
            "debug/picomatch": ["picomatch@1.2.0", {}],
            vite: ["vite@8.3.7", { rolldown: "1.2.18" }],
            rolldown: ["rolldown@1.2.18"],
            debug: ["debug@4.4.3", { picomatch: "^1.0.0" }],
            react: ["react@19.2.8"],
          },
        ).replace(/,(\s*[}\]])/g, "$1"),
      ),
      topLevel: new Set(["react", "react-native"]),
      satisfies,
    });
    // vite: one repo version inside ^8.3.0. codegen: RN asks for its own exact release.
    // rolldown: vite 8.3.7 asks for 1.2.18 exactly, but the repository's vite asks for the
    // repository's 1.2.15, so it follows vite's override in the same pass. debug: the
    // repository resolves two versions. react: the approval's.
    expect(overrides).toEqual({ vite: "8.3.5", rolldown: "1.2.15" });
  });

  it("refuses a resolution with a package younger than the cooldown, before installing", async () => {
    const dir = scratch({ "react-native": "0.86.3", react: "19.2.8" });
    const { exec, calls } = fakeBun(scratchResolution);
    const publishTime = (name: string) => NOW - (name === "@react-native/codegen" ? 1 : 30) * DAY;
    await expect(
      scratchInstall(dir, {
        exec,
        satisfies,
        publishTime,
        now: NOW,
        repoLockText: REPO_LOCK,
        log() {},
      }),
    ).rejects.toThrow("@react-native/codegen@0.86.3 (1.0 d)");
    expect(calls.some((call) => call.includes("--frozen-lockfile"))).toBe(false);
  });

  it("resolves each round afresh, as bun keeps a locked version over a new override", async () => {
    const dir = scratch({ "react-native": "0.86.3", react: "19.2.8" });
    // bun with a lock in place keeps the vite it locked (8.3.7), whatever the override now
    // says; only a resolution without a lock applies the override.
    const { exec, calls } = fakeBun((overrides) => {
      const kept = fs.existsSync(path.join(dir, "bun.lock"));
      return scratchResolution(kept ? {} : overrides);
    });
    const result = await scratchInstall(dir, {
      exec,
      satisfies,
      publishTime: () => NOW - 30 * DAY,
      now: NOW,
      repoLockText: REPO_LOCK,
      log() {},
    });
    expect(result.overrides).toEqual({ vite: "8.3.5", rolldown: "1.2.15" });
    expect(fs.readFileSync(path.join(dir, "bun.lock"), "utf8")).toContain('"vite@8.3.5"');
    expect(calls.at(-1)).toContain("--frozen-lockfile");
  });

  it("runs every bun call with the cooldown and without install scripts", async () => {
    const dir = scratch({ "react-native": "0.86.3", react: "19.2.8" });
    const { exec, calls } = fakeBun(scratchResolution);
    const result = await scratchInstall(dir, {
      exec,
      satisfies,
      publishTime: () => NOW - 30 * DAY,
      now: NOW,
      repoLockText: REPO_LOCK,
      log() {},
    });
    expect(calls).toEqual([
      ["bun", "install", "--lockfile-only", "--ignore-scripts", "--minimum-release-age=604800"],
      ["bun", "install", "--lockfile-only", "--ignore-scripts", "--minimum-release-age=604800"],
      ["bun", "install", "--frozen-lockfile", "--ignore-scripts", "--minimum-release-age=604800"],
    ]);
    // The first pass chose the repository's vite and, as it asks for it, the repository's
    // rolldown; the second resolution found nothing more to override.
    expect(result.overrides).toEqual({ vite: "8.3.5", rolldown: "1.2.15" });
    expect(fs.readFileSync(path.join(dir, "bunfig.toml"), "utf8")).toContain(
      "minimumReleaseAge = 604800",
    );
  });
  it("finds every package not from the registry, but a top-level tarball the caller names", () => {
    const dir = "/scratch";
    const tarball = "/tmp/pack/vitest-native-0.15.0-rc.4.tgz";
    const lock = JSON.parse(
      bunLock(
        { "vitest-native": `file:${tarball}`, "other-tarball": "file:../other.tgz" },
        {
          // bun records a `file:` dependency by its path alone.
          "vitest-native": [`vitest-native@${tarball}`],
          "other-tarball": ["other-tarball@../other.tgz"],
          react: ["react@19.2.8"],
          "@scope/from-github": ["@scope/from-github@github:someone/repo#0123abc"],
          "from-ssh": ["from-ssh@git+ssh://git@github.com/someone/repo.git#0123abc"],
          "from-url": ["from-url@https://example.com/from-url-1.0.0.tgz"],
          // A nested copy is not the caller's, even at the same path.
          "react/vitest-native": [`vitest-native@${tarball}`],
          "local-path": ["local-path@file:../somewhere"],
        },
      ).replace(/,(\s*[}\]])/g, "$1"),
    );
    const manifest = {
      dependencies: { "vitest-native": `file:${tarball}`, "other-tarball": "file:../other.tgz" },
    };
    expect(nonRegistryPackages(lock, { manifest, dir, tarballs: [tarball] })).toEqual([
      "@scope/from-github@github:someone/repo#0123abc",
      "from-ssh@git+ssh://git@github.com/someone/repo.git#0123abc",
      "from-url@https://example.com/from-url-1.0.0.tgz",
      "local-path@file:../somewhere",
      "other-tarball@../other.tgz",
      `vitest-native@${tarball}`,
    ]);
    // Named by no caller, the top level's own tarball is refused too.
    expect(nonRegistryPackages(lock, { manifest, dir })).toContain(`vitest-native@${tarball}`);
  });

  it("installs the packed tarball the caller names, as the consumer gate does", async () => {
    const tarball = path.join(
      fs.realpathSync(os.tmpdir()),
      "pack",
      "vitest-native-0.15.0-rc.4.tgz",
    );
    const dir = scratch({
      "react-native": "0.86.3",
      react: "19.2.8",
      "vitest-native": `file:${tarball}`,
    });
    const withTarball = (overrides: Record<string, string>) =>
      scratchResolution(overrides).replace(
        '    "rolldown": [',
        `    "vitest-native": ["vitest-native@${tarball.replaceAll("\\", "/")}", "", {}, "x"],\n    "rolldown": [`,
      );
    const options = {
      satisfies,
      publishTime: () => NOW - 30 * DAY,
      now: NOW,
      repoLockText: REPO_LOCK,
      log() {},
    };
    const refused = fakeBun(withTarball);
    await expect(scratchInstall(dir, { ...options, exec: refused.exec })).rejects.toThrow(
      "not from the registry",
    );
    const { exec, calls } = fakeBun(withTarball);
    await scratchInstall(dir, { ...options, exec, tarballs: [tarball] });
    expect(calls.at(-1)).toContain("--frozen-lockfile");
  });

  it("names the copy bun left when an override does not apply, instead of retrying it", async () => {
    const dir = scratch({ "react-native": "0.86.3", react: "19.2.8" });
    // bun applies the vite override at the top of the tree but keeps a nested 8.3.7.
    const { exec, calls } = fakeBun((overrides) =>
      scratchResolution(overrides).replace(
        '    "rolldown": [',
        '    "react-native/vite": ["vite@8.3.7", "", { "dependencies": { "rolldown": "1.2.18" } }, "x"],\n    "rolldown": [',
      ),
    );
    const error = await scratchInstall(dir, {
      exec,
      satisfies,
      publishTime: () => NOW - 30 * DAY,
      now: NOW,
      repoLockText: REPO_LOCK,
      log() {},
    }).catch((e: Error) => e);
    expect(String(error)).toContain("bun did not apply these overrides: vite@8.3.5");
    expect(String(error)).toContain("vite@8.3.7 at react-native/vite");
    expect(String(error)).toContain("react-native@0.86.3 dependencies ^8.3.0");
    // One resolution, one with the override, one more that adds nothing new.
    expect(calls.filter((call) => call.includes("--lockfile-only")).length).toBe(2);
  });

  it("settles a chain of overrides in one pass, judging each asker as its override leaves it", () => {
    // A newer line in the scratch tree asks `^7.0.5` of the next link; the repository's
    // copy of each asks `^7.0.0`. Only an asker's own override frees the link below it.
    const overrides = chooseOverrides({
      repoLock: JSON.parse(CHAIN_REPO_LOCK.replace(/,(\s*[}\]])/g, "$1")),
      scratchLock: JSON.parse(chainResolution({}).replace(/,(\s*[}\]])/g, "$1")),
      topLevel: new Set(["app"]),
      satisfies,
    });
    expect(overrides).toEqual(Object.fromEntries(CHAIN.map((name) => [name, "7.0.0"])));
  });

  it("installs a chain of overrides deeper than the resolution rounds", async () => {
    const dir = scratch({ app: "1.0.0" });
    const { exec, calls } = fakeBun(chainResolution);
    const result = await scratchInstall(dir, {
      exec,
      satisfies,
      publishTime: () => NOW - 30 * DAY,
      now: NOW,
      repoLockText: CHAIN_REPO_LOCK,
      log() {},
    });
    expect(result.overrides).toEqual(Object.fromEntries(CHAIN.map((name) => [name, "7.0.0"])));
    // One resolution, one with every override, one more that adds nothing new.
    expect(calls.filter((call) => call.includes("--lockfile-only")).length).toBe(2);
    expect(calls.at(-1)).toContain("--frozen-lockfile");
  });

  it("leaves both copies of a package needed on two majors, without an override", async () => {
    const dir = scratch({ app: "1.0.0" });
    // app asks x on 7, y asks it on 8; the repository has only 7.0.0.
    const twoMajors = () =>
      bunLock(
        { app: "1.0.0" },
        {
          app: ["app@1.0.0", { x: "^7.0.0", y: "1.0.0" }],
          x: ["x@7.0.5"],
          y: ["y@1.0.0", { x: "^8.0.0" }],
          "y/x": ["x@8.0.1"],
        },
      );
    const { exec, calls } = fakeBun(twoMajors);
    const result = await scratchInstall(dir, {
      exec,
      satisfies,
      publishTime: () => NOW - 30 * DAY,
      now: NOW,
      repoLockText: bunLock({}, { x: ["x@7.0.0"] }),
      log() {},
    });
    expect(result.overrides).toEqual({});
    expect(
      result.fresh.map((p: { name: string; version: string }) => `${p.name}@${p.version}`),
    ).toEqual(["app@1.0.0", "x@7.0.5", "x@8.0.1", "y@1.0.0"]);
    expect(calls.filter((call) => call.includes("--lockfile-only")).length).toBe(1);
    expect(calls.at(-1)).toContain("--frozen-lockfile");
  });

  it("refuses a transitive package from git before checking ages or installing", async () => {
    const dir = scratch({ "react-native": "0.86.3", react: "19.2.8" });
    const { exec, calls } = fakeBun((overrides) =>
      scratchResolution(overrides).replace(
        '    "rolldown": [',
        '    "from-git": ["from-git@github:someone/repo#0123abc", "", {}, "x"],\n    "rolldown": [',
      ),
    );
    const looked: string[] = [];
    await expect(
      scratchInstall(dir, {
        exec,
        satisfies,
        publishTime: (name: string) => (looked.push(name), NOW - 30 * DAY),
        now: NOW,
        repoLockText: REPO_LOCK,
        log() {},
      }),
    ).rejects.toThrow("from-git@github:someone/repo#0123abc");
    expect(looked).toEqual([]);
    expect(calls.some((call) => call.includes("--frozen-lockfile"))).toBe(false);
  });
});
