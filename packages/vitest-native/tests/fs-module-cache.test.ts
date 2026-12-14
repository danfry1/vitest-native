import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  babelConfigFingerprint,
  dependencyFingerprint,
  fsModuleCacheKey,
  shouldDefaultFsModuleCache,
} from "../src/fs-module-cache.js";
import { reactNative } from "../src/index.js";
import { runPluginConfig } from "./plugin-config.js";

// Vitest's own cache key ignores plugin versions and what a plugin reads from disk, so
// the plugin adds them. A stale entry would serve last version's transform silently.
const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
function dir(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vn-fs-cache-"));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

describe("dependencyFingerprint", () => {
  it("changes when the lockfile changes", () => {
    const root = dir({ "package.json": "{}", "package-lock.json": '{"a":1}' });
    const before = dependencyFingerprint(root);
    fs.writeFileSync(path.join(root, "package-lock.json"), '{"a":2}');
    expect(dependencyFingerprint(root)).not.toBe(before);
  });

  it("finds a workspace lockfile above a package", () => {
    const root = dir({ "pnpm-lock.yaml": "x: 1", "apps/app/package.json": "{}" });
    const app = path.join(root, "apps/app");
    const before = dependencyFingerprint(app);
    fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "x: 2");
    expect(dependencyFingerprint(app)).not.toBe(before);
  });

  it("falls back to package.json without a lockfile", () => {
    const root = dir({ "package.json": '{"dependencies":{"a":"1"}}' });
    const before = dependencyFingerprint(root);
    fs.writeFileSync(path.join(root, "package.json"), '{"dependencies":{"a":"2"}}');
    expect(dependencyFingerprint(root)).not.toBe(before);
  });
});

describe("fsModuleCacheKey", () => {
  it("changes with this package's version, the plugin state and the dependencies", () => {
    const own = dir({ "package.json": '{"version":"1.0.0"}' });
    const project = dir({ "package.json": "{}", "bun.lock": "v1" });
    const base = fsModuleCacheKey(own, project, { platform: "ios" });
    expect(fsModuleCacheKey(own, project, { platform: "ios" })).toBe(base);
    expect(fsModuleCacheKey(own, project, { platform: "android" })).not.toBe(base);
    fs.writeFileSync(path.join(own, "package.json"), '{"version":"1.0.1"}');
    expect(fsModuleCacheKey(own, project, { platform: "ios" })).not.toBe(base);
    fs.writeFileSync(path.join(own, "package.json"), '{"version":"1.0.0"}');
    fs.writeFileSync(path.join(project, "bun.lock"), "v2");
    expect(fsModuleCacheKey(own, project, { platform: "ios" })).not.toBe(base);
  });

  // In a workspace or linked checkout the version stays put while dist/ is rebuilt, so the
  // key covers the built code there (#1006). An installed package keeps today's key. The
  // fingerprint is taken once per process: a fresh module instance stands for a new one.
  // This suite runs the plugin from src/: "dist" stands for the built plugin.
  const keyInNewProcess = async (...args: Parameters<typeof fsModuleCacheKey>) => {
    vi.resetModules();
    const fresh = await import("../src/fs-module-cache.js");
    return fresh.fsModuleCacheKey(...args);
  };

  it("changes when a linked checkout's dist/ is rebuilt, from the next process", async () => {
    const own = dir({ "package.json": '{"version":"1.0.0"}', "dist/plugin.mjs": "a" });
    const project = dir({ "package.json": "{}", "bun.lock": "v1" });
    const base = await keyInNewProcess(own, project, {}, "dist");
    fs.writeFileSync(path.join(own, "dist/plugin.mjs"), "b");
    expect(await keyInNewProcess(own, project, {}, "dist")).not.toBe(base);
    fs.writeFileSync(path.join(own, "dist/plugin.mjs"), "a");
    expect(await keyInNewProcess(own, project, {}, "dist")).toBe(base);
    fs.mkdirSync(path.join(own, "dist/native"));
    fs.writeFileSync(path.join(own, "dist/native/hooks.mjs"), "c");
    expect(await keyInNewProcess(own, project, {}, "dist")).not.toBe(base);
  });

  it("keeps the key of the code this process loaded when dist/ is rebuilt mid-session", () => {
    // The old code still runs from the ESM cache: its entries must not take the new key.
    const own = dir({ "package.json": '{"version":"1.0.0"}', "dist/plugin.mjs": "a" });
    const project = dir({ "package.json": "{}", "bun.lock": "v1" });
    const base = fsModuleCacheKey(own, project, {}, "dist");
    fs.writeFileSync(path.join(own, "dist/plugin.mjs"), "b");
    expect(fsModuleCacheKey(own, project, {}, "dist")).toBe(base);
  });

  it("covers dist/ when node_modules links to a checkout", async () => {
    const checkout = dir({ "package.json": '{"version":"1.0.0"}', "dist/plugin.mjs": "a" });
    const project = dir({ "package.json": "{}", "bun.lock": "v1" });
    const linked = path.join(project, "node_modules/vitest-native");
    fs.mkdirSync(path.dirname(linked), { recursive: true });
    fs.symlinkSync(checkout, linked, "junction");
    const base = await keyInNewProcess(linked, project, {}, "dist");
    fs.writeFileSync(path.join(checkout, "dist/plugin.mjs"), "b");
    expect(await keyInNewProcess(linked, project, {}, "dist")).not.toBe(base);
  });

  it("covers src/ instead when this process runs the plugin from source (#1017)", async () => {
    // This suite loads the plugin from src/, as the repository's own config does: an edit
    // there changes what the transforms emit with no rebuild, and dist/ says nothing of it.
    const own = dir({
      "package.json": '{"version":"1.0.0"}',
      "src/plugin.ts": "a",
      "dist/plugin.mjs": "a",
    });
    const project = dir({ "package.json": "{}", "bun.lock": "v1" });
    const base = await keyInNewProcess(own, project, {});
    fs.writeFileSync(path.join(own, "src/plugin.ts"), "b");
    expect(await keyInNewProcess(own, project, {})).not.toBe(base);
    fs.writeFileSync(path.join(own, "src/plugin.ts"), "a");
    expect(await keyInNewProcess(own, project, {})).toBe(base);
    fs.writeFileSync(path.join(own, "dist/plugin.mjs"), "b");
    expect(await keyInNewProcess(own, project, {})).toBe(base);
  });

  // Reads the build: skipped until there is one.
  const builtDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist");
  it.skipIf(!fs.existsSync(path.join(builtDir, "index.mjs")))(
    "keeps the built plugin's key on dist/, where its key code lives directly",
    () => {
      // fs-module-cache.ts names the directory it runs from: the build must put it in a
      // file directly under dist/, or a linked checkout's key would cover nothing.
      const holders = fs
        .readdirSync(builtDir, { recursive: true, encoding: "utf8" })
        .filter((name) => name.endsWith(".mjs"))
        .filter((name) =>
          fs.readFileSync(path.join(builtDir, name), "utf8").includes("function digestLinkedCode("),
        );
      expect(holders.length).toBeGreaterThan(0);
      for (const name of holders) expect(path.dirname(name), name).toBe(".");
    },
  );

  it("keeps an installed package's key as it was, without reading dist/", () => {
    const project = dir({ "package.json": "{}", "bun.lock": "v1" });
    const own = path.join(project, "node_modules/vitest-native");
    fs.mkdirSync(path.join(own, "dist"), { recursive: true });
    fs.writeFileSync(path.join(own, "package.json"), '{"version":"1.0.0"}');
    fs.writeFileSync(path.join(own, "dist/plugin.mjs"), "a");
    const state = { platform: "ios" };
    // The key as it was before #1006, byte for byte: no cache miss on upgrade.
    const before = createHash("sha1")
      .update(
        `vitest-native@1.0.0\0${dependencyFingerprint(project)}\0` +
          `${babelConfigFingerprint(project)}\0${JSON.stringify(state)}`,
      )
      .digest("hex");
    const dist = path.join(own, "dist");
    const touched: string[] = [];
    for (const name of ["readFileSync", "readdirSync", "statSync", "openSync"] as const) {
      const real = fs[name] as (...args: unknown[]) => unknown;
      const spy = vi.spyOn(fs, name).mockImplementation(((...args: unknown[]) => {
        if (String(args[0]).startsWith(dist)) touched.push(`${name} ${String(args[0])}`);
        return real.apply(fs, args);
      }) as never);
      onTestFinished(() => spy.mockRestore());
    }
    expect(fsModuleCacheKey(own, project, state, "dist")).toBe(before);
    expect(fsModuleCacheKey(own, project, state, "src")).toBe(before);
    expect(touched).toEqual([]);
    fs.writeFileSync(path.join(own, "dist/plugin.mjs"), "b");
    expect(fsModuleCacheKey(own, project, state)).toBe(before);
  });
});

describe("shouldDefaultFsModuleCache", () => {
  it("turns the cache on only when the user has not chosen", () => {
    expect(shouldDefaultFsModuleCache(undefined)).toBe(true);
    expect(shouldDefaultFsModuleCache({})).toBe(true);
    expect(shouldDefaultFsModuleCache({ fsModuleCache: false })).toBe(false);
    expect(shouldDefaultFsModuleCache({ experimental: { fsModuleCache: false } })).toBe(false);
  });
});

describe("the plugin", () => {
  it("enables the cache by default on Vitest 5 and leaves an explicit choice alone", async () => {
    const on = await runPluginConfig(reactNative({ engine: "mock" }) as never, { test: {} });
    expect(on.test.fsModuleCache).toBe(true);
    const off = await runPluginConfig(reactNative({ engine: "mock" }) as never, {
      test: { fsModuleCache: false } as never,
    });
    expect(off.test.fsModuleCache).toBeUndefined();
  });

  it("changes when only source changes which packages Node compiles (#692)", async () => {
    // A workspace package importing a library it does not list puts that library among the
    // packages Node compiles, with the lockfile unchanged; the key follows, through the
    // ownership policy the worker context carries.
    // @ts-expect-error — runtime .mjs, no types
    const { materialise, packageRoot } =
      await import("../validation/bug-museum/lib/materialise.mjs");
    // One directory for both, so the project's paths are the same in each key.
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "vn-fs-cache-closure-"));
    roots.push(work);
    const keyOf = async (edits: object[]) => {
      const root = materialise(
        {
          id: "own-workspace-undeclared-import",
          links: { "@m/feature": "packages/feature", "@m/lib": "packages/lib" },
        },
        { work, build: packageRoot, edits },
      );
      const plugin = reactNative({ engine: "native", hotRuntime: false }) as never as {
        configureVitest: (ctx: unknown) => void;
      };
      const resolved = await runPluginConfig(plugin as never, { root, test: {} });
      const generators: (() => string)[] = [];
      plugin.configureVitest({
        vitest: { config: {} },
        project: {
          config: { root, setupFiles: resolved.test.setupFiles },
          vite: { config: resolved },
        },
        defineCacheKeyGenerator: (g: () => string) => generators.push(g),
      });
      return generators[0]?.();
    };
    // The precompiled React Native registry is not what this is about, and building it twice
    // under the full unit suite's load took longer than the test's timeout.
    const noRegistry = process.env.VITEST_NATIVE_NO_REGISTRY;
    process.env.VITEST_NATIVE_NO_REGISTRY = "1";
    onTestFinished(() => {
      if (noRegistry === undefined) delete process.env.VITEST_NATIVE_NO_REGISTRY;
      else process.env.VITEST_NATIVE_NO_REGISTRY = noRegistry;
    });
    const importing = await keyOf([]);
    const notImporting = await keyOf([
      {
        file: "packages/feature/src/index.ts",
        find: 'import { label, store } from "@m/lib";',
        replace: 'const label = () => "";\nconst store = { value: null };',
      },
    ]);
    expect(importing).toMatch(/^[0-9a-f]{40}$/);
    expect(notImporting).toMatch(/^[0-9a-f]{40}$/);
    expect(importing).not.toBe(notImporting);
  }, 60_000);

  it.each(["defineCacheKeyGenerator"])(
    "registers its cache key with Vitest through %s",
    async (hook) => {
      const plugin = reactNative({ engine: "mock" }) as never as {
        configureVitest: (ctx: unknown) => void;
      };
      const resolved = await runPluginConfig(plugin as never, { test: {} });
      const generators: (() => string)[] = [];
      plugin.configureVitest({
        vitest: { config: {} },
        project: { config: { root: process.cwd(), setupFiles: resolved.test.setupFiles } },
        [hook]: (g: () => string) => generators.push(g),
      });
      expect(generators).toHaveLength(1);
      expect(generators[0]()).toMatch(/^[0-9a-f]{40}$/);
    },
  );
});
