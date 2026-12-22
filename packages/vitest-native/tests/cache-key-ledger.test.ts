/**
 * Cache-key ledger: every input that changes what the transform or the precompiled
 * registry emits must change its cache key.
 *
 * Both caches outlive the process (node_modules/.cache/vitest-native), so an input
 * missing from a key does not fail anything: a warm cache keeps serving the output
 * built from the old input. That is how the Flow-enum fix shipped invisible to every
 * warm cache until TRANSFORM_CACHE_VERSION went to 4. Each test below varies ONE
 * input and requires the key to move; removing that input from the key turns it red.
 *
 * The existing tests (registry-key.test.ts, transform-cache.test.ts) cover the
 * installed versions and the per-file disk key. This file covers the inputs they did
 * not: the format, package and transform versions, the boundary sources and the stand-ins
 * for files outside react-native in the registry key, the React Native version it is built for, Expo, the preset's name and
 * the Babel env in both keys, the optional export-namespace-from plugin, the files the
 * registry is seeded from, additional entries included (registry-location.test.ts
 * covers copies and symlinks end to end), the preset and @babel/core versions in the
 * transform's directory, the file, mtime, size and platform in its memory key, the
 * platform and a project Babel config file's bytes (babel.config.js and .babelrc.js) in
 * its disk key, the ES-module goal and interop revision in the per-file key, the
 * interop plugin's code under that revision, and the `import.meta` lowering's revision
 * and code on entries that hold `import.meta`. transform-project-babel-config.test.ts covers the
 * options a project Babel config loads.
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  REGISTRY_FORMAT_VERSION,
  registryKey,
  registryKeyInputs,
  // @ts-expect-error — runtime .mjs, no types
} from "../src/native/registry.mjs";
import {
  TRANSFORM_CACHE_VERSION,
  transformCacheDir,
  heldTransform,
  transformOptionsFor,
  transformRN,
  // @ts-expect-error — runtime .mjs, no types
} from "../src/native/transform.mjs";

const req = createRequire(import.meta.url);
const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const roots: string[] = [];
afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.doUnmock("../src/native/transform.mjs");
  vi.doUnmock("../src/native/boundary.mjs");
  vi.doUnmock("../src/native/esm-interop.mjs");
  vi.doUnmock("../src/native/babel-toolchain.mjs");
  vi.resetModules();
});

function tempRoot(prefix: string): string {
  // Real path: transform.mjs compares a file against the project root's real spelling,
  // and on macOS os.tmpdir() is a symlink (/var -> /private/var).
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  roots.push(root);
  fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "fixture" }));
  return root;
}

function writePackage(root: string, name: string, version: string, index?: string) {
  const dir = path.join(root, "node_modules", ...name.split("/"));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name, version, ...(index ? { main: "index.js" } : {}) }),
  );
  if (index) fs.writeFileSync(path.join(dir, "index.js"), index);
}

describe("registry cache key ledger", () => {
  const BASE = {
    react: "19.2.3",
    "react-native": "0.86.0",
    "@babel/core": "7.28.0",
    "@react-native/babel-preset": "0.86.0",
  };
  function projectWith(versions: Record<string, string>): string {
    const root = tempRoot("vn-key-ledger-");
    for (const [name, version] of Object.entries(versions)) writePackage(root, name, version);
    return root;
  }
  const keyWith = (key: typeof registryKey, root: string) =>
    key({ projectRoot: root, platform: "ios", reactNativeVersion: "0.86.0" }) as string;

  it("is stable when nothing changes (control)", () => {
    const root = projectWith(BASE);
    expect(keyWith(registryKey, root)).toBe(keyWith(registryKey, root));
  });

  it("changes with TRANSFORM_CACHE_VERSION: the registry stores transformed source", async () => {
    const root = projectWith(BASE);
    const before = keyWith(registryKey, root);
    vi.resetModules();
    vi.doMock("../src/native/transform.mjs", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      TRANSFORM_CACHE_VERSION: TRANSFORM_CACHE_VERSION + 1,
    }));
    const bumped = await import("../src/native/registry.mjs");
    expect(keyWith(bumped.registryKey, root)).not.toBe(before);
  });

  it("changes when a boundary mock's source changes: the mocks are compiled in", async () => {
    const root = projectWith(BASE);
    const before = keyWith(registryKey, root);
    vi.resetModules();
    vi.doMock("../src/native/boundary.mjs", async (importOriginal) => {
      const original = await importOriginal<{
        boundarySourceFor: (...args: unknown[]) => string | null;
      }>();
      return {
        ...original,
        boundarySourceFor: (...args: unknown[]) => {
          const source = original.boundarySourceFor(...args);
          return source == null ? source : `${source}\n// edited`;
        },
      };
    });
    const edited = await import("../src/native/registry.mjs");
    expect(keyWith(edited.registryKey, root)).not.toBe(before);
  });

  it("changes when a stand-in for a file outside react-native changes (expo-modules-core's Refs)", async () => {
    const root = projectWith(BASE);
    const before = keyWith(registryKey, root);
    vi.resetModules();
    vi.doMock("../src/native/boundary.mjs", async (importOriginal) => {
      const original = await importOriginal<{
        PACKAGE_STUBS: Record<string, Record<string, string>>;
      }>();
      const core = original.PACKAGE_STUBS["expo-modules-core"];
      return {
        ...original,
        PACKAGE_STUBS: {
          ...original.PACKAGE_STUBS,
          "expo-modules-core": { ...core, "build/Refs.js": `${core["build/Refs.js"]}\n// edited` },
        },
      };
    });
    const edited = await import("../src/native/registry.mjs");
    expect(keyWith(edited.registryKey, root)).not.toBe(before);
  });

  it("changes when expo is installed or upgraded: asset descriptors carry its hashes", () => {
    const without = keyWith(registryKey, projectWith(BASE));
    const expo57 = keyWith(registryKey, projectWith({ ...BASE, expo: "57.0.0" }));
    const expo58 = keyWith(registryKey, projectWith({ ...BASE, expo: "58.0.0" }));
    expect(expo57).not.toBe(without);
    expect(expo58).not.toBe(expo57);
  });

  /**
   * The key as a plain Node process computes it. This suite's own config resolves
   * `react-native` for every importer, so in-process every fixture would resolve to
   * the same file (registry-location.test.ts measures the same way).
   */
  const keyInNode = (root: string, additionalEntries: string[] = []) =>
    execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { registryKey } from ${JSON.stringify(pathToFileURL(path.join(packageRoot, "src/native/registry.mjs")).href)};
process.stdout.write(registryKey({ projectRoot: ${JSON.stringify(root)}, platform: "ios", reactNativeVersion: "0.86.0", additionalEntries: ${JSON.stringify(additionalEntries)} }));`,
      ],
      { encoding: "utf8" },
    );
  const withReactNative = () => {
    const root = projectWith(BASE);
    writePackage(root, "react-native", BASE["react-native"], "module.exports = {};");
    return root;
  };

  it("changes with the react-native entry it is seeded from: it bakes in absolute paths", () => {
    // Two projects with identical versions differ only in where react-native resolves.
    const a = withReactNative();
    expect(keyInNode(a)).toBe(keyInNode(a));
    expect(keyInNode(withReactNative())).not.toBe(keyInNode(a));
  });

  it("changes with the asset registry it resolves: image assets register through it", () => {
    const root = withReactNative();
    const before = keyInNode(root);
    const image = path.join(root, "node_modules", "react-native", "Libraries", "Image");
    fs.mkdirSync(image, { recursive: true });
    fs.writeFileSync(path.join(image, "AssetRegistry.js"), "module.exports = {};");
    expect(keyInNode(root)).not.toBe(before);
  });

  it("changes with the Babel env (BABEL_ENV, else NODE_ENV)", () => {
    const root = projectWith(BASE);
    vi.stubEnv("BABEL_ENV", "");
    vi.stubEnv("NODE_ENV", "test");
    const test = keyWith(registryKey, root);
    vi.stubEnv("NODE_ENV", "development");
    const development = keyWith(registryKey, root);
    vi.stubEnv("BABEL_ENV", "production");
    const babelEnv = keyWith(registryKey, root);
    expect(development).not.toBe(test);
    expect(babelEnv).not.toBe(development);
  });

  it("hashes its inputs, which carry the format version and this package's version", () => {
    // Neither can be varied from a fixture: both are this package's own constants.
    const options = {
      projectRoot: projectWith(BASE),
      platform: "ios",
      reactNativeVersion: "0.86.0",
    };
    const inputs = registryKeyInputs(options) as string[];
    const ownVersion = JSON.parse(
      fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ).version;
    expect(inputs).toContain(`f${REGISTRY_FORMAT_VERSION}`);
    expect(inputs).toContain(ownVersion);
    // Also keyed through the boundary mocks and the registry's file name, and the
    // resolved seed files key each additional entry, but held directly as well.
    expect(inputs).toContain("ios");
    expect(registryKeyInputs({ ...options, additionalEntries: ["react-native/deep-a"] })).toContain(
      "entry:react-native/deep-a",
    );
    const hashed = crypto.createHash("sha1").update(inputs.join("\0")).digest("hex").slice(0, 16);
    expect(registryKey(options)).toBe(hashed);
  });

  it("changes with the React Native version it is built for: boundary mocks report it", () => {
    const root = projectWith(BASE);
    const key = (reactNativeVersion: string) =>
      registryKey({ projectRoot: root, platform: "ios", reactNativeVersion }) as string;
    expect(key("0.86.1")).not.toBe(key("0.86.0"));
    // Directly, not only through the boundary mocks that happen to report it today:
    // the installed react-native here is 0.86.0, so only the parameter says 0.86.1.
    const inputs = registryKeyInputs({
      projectRoot: root,
      platform: "ios",
      reactNativeVersion: "0.86.1",
    }) as string[];
    expect(inputs).toContain("0.86.1");
  });

  it("changes with the preset's name, not only its version: the two presets' versions overlap", () => {
    // Both projects install expo, so only the preset differs: React Native's preset
    // wins when present, Expo's (expo/internal/babel-preset) applies otherwise.
    const { "@react-native/babel-preset": _preset, ...rest } = BASE;
    const withExpo = { ...rest, expo: "57.0.0" };
    const expoPreset = projectWith({ ...withExpo, "babel-preset-expo": "0.86.0" });
    const internal = path.join(expoPreset, "node_modules", "expo", "internal");
    fs.mkdirSync(internal, { recursive: true });
    fs.writeFileSync(
      path.join(internal, "babel-preset.js"),
      'module.exports = require("babel-preset-expo");',
    );
    fs.writeFileSync(
      path.join(expoPreset, "node_modules", "babel-preset-expo", "index.js"),
      "module.exports = () => ({});",
    );
    const reactNativePreset = projectWith({ ...withExpo, "@react-native/babel-preset": "0.86.0" });
    expect(keyWith(registryKey, expoPreset)).not.toBe(keyWith(registryKey, reactNativePreset));
  });

  it("changes with the file an additional entry resolves to, not only its name", () => {
    const root = withReactNative();
    const entry = "react-native/Libraries/Ledger/Deep";
    const before = keyInNode(root, [entry]);
    const dir = path.join(root, "node_modules", "react-native", "Libraries", "Ledger");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "Deep.js"), "module.exports = {};");
    expect(keyInNode(root, [entry])).not.toBe(before);
  });
});

describe("transform cache directory ledger", () => {
  /** A project whose stub preset resolves without loading Babel. */
  function transformRoot({
    exportNamespaceFrom = false,
    preset = "module.exports = () => ({});",
    presetVersion = "0.0.1-ledger",
    // A stand-in @babel/core with this version, for keys that only read its manifest.
    babelVersion = undefined as string | undefined,
  } = {}): string {
    const root = tempRoot("vn-transform-ledger-");
    writePackage(root, "@react-native/babel-preset", presetVersion, preset);
    const babelScope = path.join(root, "node_modules", "@babel");
    fs.mkdirSync(babelScope, { recursive: true });
    if (babelVersion) writePackage(root, "@babel/core", babelVersion, "module.exports = {};");
    else {
      fs.symlinkSync(
        path.dirname(fs.realpathSync(req.resolve("@babel/core/package.json"))),
        path.join(babelScope, "core"),
        "junction",
      );
    }
    if (exportNamespaceFrom) {
      writePackage(
        root,
        "@babel/plugin-transform-export-namespace-from",
        "7.0.0",
        "module.exports = () => ({ visitor: {} });",
      );
    }
    return root;
  }
  const dirName = (root: string) => {
    transformOptionsFor(root, path.join(root, "a.js"));
    return path.basename(transformCacheDir(root) as string);
  };

  it("keys the Babel env: the preset's dev JSX transform emits different code", () => {
    vi.stubEnv("BABEL_ENV", "development");
    const development = dirName(transformRoot());
    vi.stubEnv("BABEL_ENV", "production");
    const production = dirName(transformRoot());
    expect(development).toContain("-development-");
    expect(production).toContain("-production-");
    expect(development.replace("-development-", "-")).toBe(production.replace("-production-", "-"));
  });

  it("keys the export-namespace-from plugin's presence: it rewrites `export * as ns`", () => {
    const withPlugin = transformRoot({ exportNamespaceFrom: true });
    const withoutPlugin = transformRoot();
    const plugins = (root: string) =>
      (transformOptionsFor(root, path.join(root, "a.js")).plugins as string[]).length;
    expect(plugins(withPlugin)).toBe(1);
    expect(plugins(withoutPlugin)).toBe(0);
    expect(dirName(withPlugin)).not.toBe(dirName(withoutPlugin));
  });

  it("keys TRANSFORM_CACHE_VERSION", () => {
    expect(dirName(transformRoot())).toContain(`-v${TRANSFORM_CACHE_VERSION}`);
  });

  /**
   * One file in a package whose `type` decides its goal. The goal comes from the
   * package.json, not the file's bytes, so it must key the per-file entry itself.
   */
  function goalPackage(root: string, type: "module" | "commonjs"): string {
    const dir = path.join(root, "node_modules", "goal-lib");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "goal-lib", type }));
    const file = path.join(dir, "index.js");
    fs.writeFileSync(file, "export const value = 1;\n");
    return file;
  }
  const entries = (root: string) =>
    fs.readdirSync(transformCacheDir(root) as string).filter((name) => name.endsWith(".js"));

  it("keys a file's ES-module goal: only ESM-goal output carries the default-import interop", async () => {
    const root = transformRoot();
    const file = goalPackage(root, "commonjs");
    transformRN(file, undefined, root);
    expect(entries(root)).toHaveLength(1);
    goalPackage(root, "module");
    // A fresh module instance: the in-memory layer is keyed on the file's stat alone.
    vi.resetModules();
    const fresh = await import("../src/native/transform.mjs");
    fresh.transformRN(file, undefined, root);
    expect(entries(root)).toHaveLength(2);
  });

  it("keys the interop runtime's revision on ESM-goal entries", async () => {
    const root = transformRoot();
    const file = goalPackage(root, "module");
    transformRN(file, undefined, root);
    expect(entries(root)).toHaveLength(1);
    vi.resetModules();
    vi.doMock("../src/native/esm-interop.mjs", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      ESM_INTEROP_RUNTIME: "vitest-native.esmInterop.ledger",
    }));
    const bumped = await import("../src/native/transform.mjs");
    bumped.transformRN(file, undefined, root);
    expect(entries(root)).toHaveLength(2);
  });

  // The fingerprint of the code that writes the interop keys it too, so an edit to that
  // code needs no bump for warm caches to miss.
  it("keys the interop's fingerprint on ESM-goal entries", async () => {
    const root = transformRoot();
    const file = goalPackage(root, "module");
    transformRN(file, undefined, root);
    expect(entries(root)).toHaveLength(1);
    vi.resetModules();
    vi.doMock("../src/native/esm-interop.mjs", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      ESM_INTEROP_FINGERPRINT: "ledger-fingerprint",
    }));
    const edited = await import("../src/native/transform.mjs");
    edited.transformRN(file, undefined, root);
    expect(entries(root)).toHaveLength(2);
  });

  // A library's ES modules are stored compiled in the library registry, so the interop
  // keys that layer as it keys the transform cache.
  it("keys the library registry on the interop's revision and fingerprint", async () => {
    const args = ["base", ["lib-a"], ["/r/node_modules/lib-a/index.js"]];
    const { libraryRegistryKey } = await import("../src/native/registry.mjs");
    const key = libraryRegistryKey(...args);
    for (const mocked of [
      { ESM_INTEROP_FINGERPRINT: "ledger-fingerprint" },
      { ESM_INTEROP_RUNTIME: "vitest-native.esmInterop.ledger" },
    ]) {
      vi.resetModules();
      vi.doMock("../src/native/esm-interop.mjs", async (importOriginal) => ({
        ...(await importOriginal<Record<string, unknown>>()),
        ...mocked,
      }));
      const edited = await import("../src/native/registry.mjs");
      expect(edited.libraryRegistryKey(...args), JSON.stringify(mocked)).not.toBe(key);
      vi.doUnmock("../src/native/esm-interop.mjs");
    }
  });

  it("keys the import.meta lowering's revision on entries that hold import.meta, and only those", async () => {
    const root = transformRoot();
    const dir = path.join(root, "node_modules", "meta-lib");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "meta-lib" }));
    const meta = path.join(dir, "meta.js");
    const plain = path.join(dir, "plain.js");
    fs.writeFileSync(meta, "module.exports = import.meta.dirname;\n");
    fs.writeFileSync(plain, "module.exports = 1;\n");
    transformRN(meta, undefined, root);
    transformRN(plain, undefined, root);
    expect(entries(root)).toHaveLength(2);
    vi.resetModules();
    vi.doMock("../src/native/babel-toolchain.mjs", async (importOriginal) => ({
      ...(await importOriginal<Record<string, unknown>>()),
      IMPORT_META_LOWERING: "import-meta-cjs-ledger",
    }));
    const bumped = await import("../src/native/transform.mjs");
    bumped.transformRN(plain, undefined, root);
    // A file without import.meta keeps its entry: the token is not in its key.
    expect(entries(root)).toHaveLength(2);
    bumped.transformRN(meta, undefined, root);
    expect(entries(root)).toHaveLength(3);
  });

  it("keys the preset's and @babel/core's versions", () => {
    expect(dirName(transformRoot({ presetVersion: "0.0.2-ledger" }))).not.toBe(
      dirName(transformRoot()),
    );
    expect(dirName(transformRoot({ babelVersion: "7.0.1" }))).not.toBe(
      dirName(transformRoot({ babelVersion: "7.0.0" })),
    );
  });

  it("keys the in-memory layer on the file, its mtime and its size", () => {
    // One module instance throughout: this is the layer the other cases reset past.
    const root = transformRoot({
      preset: `module.exports = (api) => ({ plugins: [() => ({ visitor: { Program: { exit(p, state) {
        p.pushContainer("body", api.types.expressionStatement(
          api.types.stringLiteral("compiled:" + state.file.code.trim())));
      } } } })] });`,
    });
    const dir = path.join(root, "node_modules", "mem-lib");
    fs.mkdirSync(dir, { recursive: true });
    const a = path.join(dir, "a.js");
    const b = path.join(dir, "b.js");
    const write = (file: string, source: string, at: string) => {
      fs.writeFileSync(file, source);
      fs.utimesSync(file, new Date(at), new Date(at));
    };
    write(a, "var x = 1;", "2026-01-01T00:00:00Z");
    write(b, "var y = 2;", "2026-01-01T00:00:00Z");
    // Same mtime and size, different files.
    expect(transformRN(a, undefined, root)).toContain("compiled:var x = 1;");
    expect(transformRN(b, undefined, root)).toContain("compiled:var y = 2;");
    expect(heldTransform(a, root)).toContain("compiled:var x = 1;");
    // Same size, later mtime.
    write(a, "var x = 3;", "2026-01-02T00:00:00Z");
    expect(heldTransform(a, root)).toBeUndefined();
    expect(transformRN(a, undefined, root)).toContain("compiled:var x = 3;");
    // Same mtime, different size.
    write(a, "var x = 45;", "2026-01-02T00:00:00Z");
    expect(transformRN(a, undefined, root)).toContain("compiled:var x = 45;");
  });

  it("keys the preset's name, not only its version: the two presets' versions overlap", () => {
    const expo = expoOnlyRoot("0.0.1-ledger");
    expect(dirName(expo)).not.toBe(dirName(transformRoot()));
  });

  it("keys the platform, in memory and on disk: the preset sees it through Babel's caller", () => {
    // A preset that writes the caller's platform into the output.
    const root = transformRoot({
      preset: `module.exports = (api) => {
        const platform = api.caller((caller) => caller && caller.platform);
        return { plugins: [() => ({ visitor: { Program: { exit(p) {
          p.pushContainer("body", api.types.expressionStatement(api.types.stringLiteral(String(platform))));
        } } } })] };
      };`,
    });
    const file = path.join(root, "node_modules", "plat-lib", "index.js");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "module.exports = 1;\n");
    expect(transformRN(file, undefined, root, "ios")).toContain('"ios"');
    expect(transformRN(file, undefined, root, "android")).toContain('"android"');
  });

  it.each(["babel.config.js", ".babelrc.js"])(
    "keys the bytes of a project's %s: an inline plugin is not in the loaded options",
    async (configName) => {
      const root = transformRoot();
      const config = (marker: string) =>
        fs.writeFileSync(
          path.join(root, configName),
          `module.exports = { plugins: [() => ({ visitor: { Program: { exit(p) {
          p.pushContainer("body", require("@babel/core").types.expressionStatement(
            require("@babel/core").types.stringLiteral(${JSON.stringify(marker)})));
        } } } })] };`,
        );
      const app = path.join(root, "src", "app.js");
      fs.mkdirSync(path.dirname(app), { recursive: true });
      fs.writeFileSync(app, "module.exports = 1;\n");
      config("first");
      expect(transformRN(app, undefined, root)).toContain('"first"');
      config("second-edit");
      // A fresh module instance: the in-memory layer is keyed on the app file's stat.
      vi.resetModules();
      const fresh = await import("../src/native/transform.mjs");
      expect(fresh.transformRN(app, undefined, root)).toContain('"second-edit"');
    },
  );
});

/**
 * The transform's own Babel options, fingerprinted per TRANSFORM_CACHE_VERSION.
 *
 * Preset, Babel and plugin VERSIONS are keyed by the directory, so they are
 * normalised out (paths become package names). What remains is what this package
 * decides: which plugins run and in what order, the preset options, the caller. A
 * change to any of those changes the output with no version moving, which is the
 * Flow-enum incident exactly (a plugin added ahead of the preset). Bump
 * TRANSFORM_CACHE_VERSION in src/native/transform.mjs and ADD a row here; never edit
 * a recorded row, or a warm cache serves the old output to everyone who has one.
 */
type Branch = "reactNative" | "expo";
const OPTION_FINGERPRINTS: Record<number, Record<Branch, string>> = {
  4: { reactNative: "75157f5fe5752a49", expo: "5cda116238ba12e4" },
};

function packageName(file: string): string {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf("node_modules");
  if (at === -1) return path.relative(packageRoot, file);
  return parts[at + 1].startsWith("@") ? `${parts[at + 1]}/${parts[at + 2]}` : parts[at + 1];
}

/**
 * An Expo project with no React Native preset: the branch Expo SDK 56+ projects take
 * by default (babel-preset.mjs resolves expo/internal/babel-preset). Stubs only, so
 * nothing but option resolution runs.
 */
function expoOnlyRoot(presetVersion = "57.0.0"): string {
  const root = tempRoot("vn-transform-ledger-expo-");
  writePackage(root, "expo", "57.0.0");
  fs.mkdirSync(path.join(root, "node_modules", "expo", "internal"), { recursive: true });
  fs.writeFileSync(
    path.join(root, "node_modules", "expo", "internal", "babel-preset.js"),
    'module.exports = require("babel-preset-expo");',
  );
  writePackage(root, "babel-preset-expo", presetVersion, "module.exports = () => ({});");
  const babelScope = path.join(root, "node_modules", "@babel");
  fs.mkdirSync(babelScope, { recursive: true });
  fs.symlinkSync(
    path.dirname(fs.realpathSync(req.resolve("@babel/core/package.json"))),
    path.join(babelScope, "core"),
    "junction",
  );
  return root;
}

function fingerprintOf(root: string) {
  const options = transformOptionsFor(root, path.join(root, "fixture.js"), "ios");
  const {
    filename: _filename,
    plugins,
    presets,
    ...rest
  } = options as {
    filename: string;
    plugins: string[];
    presets: [string, unknown][];
  };
  const normalised = {
    ...rest,
    // The optional plugin is applied when the project installs it, and its presence
    // is keyed by the directory's `-ns` suffix (tested above), so it is left out
    // here: the fingerprint must not depend on what an install happens to contain.
    plugins: plugins
      .map(packageName)
      .filter((name) => name !== "@babel/plugin-transform-export-namespace-from"),
    presets: presets.map(([preset, presetOptions]) => [packageName(preset), presetOptions]),
  };
  const fingerprint = crypto
    .createHash("sha1")
    .update(JSON.stringify(normalised))
    .digest("hex")
    .slice(0, 16);
  return { plugins: normalised.plugins, presets: normalised.presets, normalised, fingerprint };
}

describe("transform output guard", () => {
  const branches: [Branch, () => string][] = [
    ["reactNative", () => packageRoot],
    ["expo", expoOnlyRoot],
  ];

  it("measures both preset branches", () => {
    // Guards the fingerprints against measuring nothing: the Flow-enum plugin is the
    // one whose addition required version 4, and the Expo root must take Expo's preset.
    expect(fingerprintOf(packageRoot).plugins).toContain("babel-plugin-transform-flow-enums");
    expect(fingerprintOf(expoOnlyRoot()).presets.map(([name]) => name)).toEqual(["expo"]);
  });

  it.each(branches)(
    "records a fingerprint of the %s branch's Babel options for this TRANSFORM_CACHE_VERSION",
    (branch, rootFor) => {
      const { normalised, fingerprint } = fingerprintOf(rootFor());
      const recorded = OPTION_FINGERPRINTS[TRANSFORM_CACHE_VERSION]?.[branch];
      const reused = Object.entries(OPTION_FINGERPRINTS).find(
        ([version, value]) =>
          value[branch] === fingerprint && Number(version) !== TRANSFORM_CACHE_VERSION,
      );
      expect(reused, "these options were already recorded under another version").toBeUndefined();
      expect(
        fingerprint,
        recorded === undefined
          ? `no ${branch} fingerprint recorded for TRANSFORM_CACHE_VERSION ${TRANSFORM_CACHE_VERSION}: add ${branch}: "${fingerprint}"`
          : `the transform's Babel options (${branch} preset) changed under TRANSFORM_CACHE_VERSION ${TRANSFORM_CACHE_VERSION}, so warm caches would keep the old output. Bump it in src/native/transform.mjs and add a row ${TRANSFORM_CACHE_VERSION + 1} with ${branch}: "${fingerprint}". Options: ${JSON.stringify(normalised)}`,
      ).toBe(recorded);
    },
  );
});

/**
 * The ES-module interop plugin and its runtime, fingerprinted per ESM_INTEROP_RUNTIME.
 * Babel appends the plugin to ESM-goal files on its own thread (babel-toolchain.mjs),
 * outside the options fingerprinted above, and its code is keyed only by that token. The
 * runtime is shared through globalThis under that token by every install in a process.
 * Comment lines are left out so a comment edit needs no bump. When this fails, rename
 * ESM_INTEROP_RUNTIME in src/native/esm-interop-runtime.mjs and ADD a row.
 */
const INTEROP_FINGERPRINTS: Record<string, string> = {
  "vitest-native.esmInterop.2": "7dfaf9e53b94b8cc",
  "vitest-native.esmInterop.3": "4ace0132593cb40e",
};

describe("ES-module interop guard", () => {
  it("records a fingerprint of the interop plugin's code for this ESM_INTEROP_RUNTIME", async () => {
    const { ESM_INTEROP_RUNTIME } = await import("../src/native/esm-interop.mjs");
    const code = ["src/native/esm-interop.mjs", "src/native/esm-interop-runtime.mjs"]
      .map((file) => fs.readFileSync(path.join(packageRoot, file), "utf8"))
      .join("\n")
      // Line endings as checked out (Windows may convert them) do not count.
      .split(/\r?\n/)
      .filter((line) => !/^\s*(?:\/\/|\/\*\*|\*)/.test(line))
      .join("\n");
    const fingerprint = crypto.createHash("sha1").update(code).digest("hex").slice(0, 16);
    const reused = Object.entries(INTEROP_FINGERPRINTS).find(
      ([token, value]) => value === fingerprint && token !== ESM_INTEROP_RUNTIME,
    );
    expect(reused, "this interop code was already recorded under another token").toBeUndefined();
    expect(
      fingerprint,
      `the ES-module interop plugin changed under ${ESM_INTEROP_RUNTIME}, so warm caches would keep its old output. Rename ESM_INTEROP_RUNTIME in src/native/esm-interop-runtime.mjs and add a row for it with "${fingerprint}".`,
    ).toBe(INTEROP_FINGERPRINTS[ESM_INTEROP_RUNTIME]);
  });
});

/**
 * The `import.meta` lowering (babel-toolchain.mjs: the values it substitutes and the
 * plugin), fingerprinted per IMPORT_META_LOWERING. Babel adds it on its own thread to
 * files that hold `import.meta`, outside the options fingerprinted above, and its code
 * is keyed only by that token. Comment lines are left out. When this fails, rename
 * IMPORT_META_LOWERING in src/native/babel-toolchain.mjs and ADD a row.
 */
const IMPORT_META_FINGERPRINTS: Record<string, string> = {
  "import-meta-cjs-1": "837b3e9c637a17e1",
};

describe("import.meta lowering guard", () => {
  it("records a fingerprint of the lowering's code for this IMPORT_META_LOWERING", async () => {
    const { IMPORT_META_LOWERING } = await import("../src/native/babel-toolchain.mjs");
    const source = fs
      .readFileSync(path.join(packageRoot, "src/native/babel-toolchain.mjs"), "utf8")
      .split(/\r?\n/);
    const start = source.findIndex((line) => line.startsWith("const IMPORT_META_VALUES"));
    const end = source.findIndex((line) => line.startsWith("function importMetaUnsupported"));
    expect(start, "IMPORT_META_VALUES not found in babel-toolchain.mjs").toBeGreaterThan(-1);
    expect(end, "importMetaUnsupported not found after the lowering").toBeGreaterThan(start);
    const code = source
      .slice(start, end)
      .filter((line) => !/^\s*(?:\/\/|\/\*\*|\*)/.test(line))
      .join("\n");
    const fingerprint = crypto.createHash("sha1").update(code).digest("hex").slice(0, 16);
    const reused = Object.entries(IMPORT_META_FINGERPRINTS).find(
      ([token, value]) => value === fingerprint && token !== IMPORT_META_LOWERING,
    );
    expect(reused, "this lowering was already recorded under another token").toBeUndefined();
    expect(
      fingerprint,
      `the import.meta lowering changed under ${IMPORT_META_LOWERING}, so warm caches would keep its old output. Rename IMPORT_META_LOWERING in src/native/babel-toolchain.mjs and add a row for it with "${fingerprint}".`,
    ).toBe(IMPORT_META_FINGERPRINTS[IMPORT_META_LOWERING]);
  });
});
