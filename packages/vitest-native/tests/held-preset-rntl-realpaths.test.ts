/**
 * The Skia and Reanimated presets, the native module scan and the RNTL hooks take an
 * installed file's real path from the worker's held answer (installed-realpath.mjs), the one
 * every other caller in the worker gets (#1024). Each case holds a link's answer, then
 * relinks it without telling the worker: a caller that asked the filesystem itself would
 * name the other copy. That the plugin's process holds nothing is
 * installed-realpath-worker-only.test.ts.
 */
import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
import { holdForThisWorker, nodeRealpath } from "../src/native/installed-realpath.mjs";
import { reactNativeRootFor } from "../src/native/native-modules.mjs";
// @ts-expect-error — runtime .mjs, no types
import { registerRntlHooksOnImport } from "../src/native/rntl-hooks.mjs";
import { mockCorrections } from "../src/presets/reanimated.js";
import { skia } from "../src/presets/skia.js";
import { installRntlAutoCleanup } from "../src/rntl-support.mjs";

// This file stands for a test worker, whose entry turns holding on.
holdForThisWorker();

const scratch = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vn-1024-"));
const cache = Module._cache as Record<string, unknown>;
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
afterEach(() => {
  // Before the suite's own RNTL cleanup, which looks through Node's cache for entries.
  for (const file of Object.keys(cache)) if (file.startsWith(scratch)) delete cache[file];
  vi.unstubAllGlobals();
});

const linkDir = (target: string, link: string) => {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
};

/**
 * `name` installed under `scratch/<root>` as pnpm lays it out: a link to one of two copies,
 * each holding `files(version)`. `relink()` swaps the first copy for the second.
 */
function linkedPackage(
  root: string,
  name: string,
  files: (version: string) => Record<string, string>,
) {
  const project = path.join(scratch, root);
  const copy = (version: string) =>
    path.join(project, "node_modules", ".pnpm", `pkg@${version}`, "node_modules", name);
  for (const version of ["1", "2"]) {
    const all = { "package.json": JSON.stringify({ name, version }), ...files(version) };
    for (const [file, body] of Object.entries(all)) {
      const at = path.join(copy(version), file);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      fs.writeFileSync(at, body);
    }
  }
  const link = path.join(project, "node_modules", name);
  linkDir(copy("1"), link);
  return {
    project,
    link,
    real: (version: string, file = "") => path.join(fs.realpathSync(copy(version)), file),
    relink() {
      fs.unlinkSync(link);
      linkDir(copy("2"), link);
    },
  };
}

it("the skia preset reads the held copy", () => {
  const name = "@shopify/react-native-skia";
  const pkg = linkedPackage("skia", name, (version) => ({
    "lib/module/index.js": `export const fromCopy${version} = 1;\n`,
  }));
  nodeRealpath(pkg.link);
  pkg.relink();
  const names = skia().modules[name].exportsFor!({ projectRoot: pkg.project, platform: "ios" });
  expect(names).toEqual(["fromCopy1"]);
});

it("the skia preset reads the new copy once a reinstall removed the held one", () => {
  const name = "@shopify/react-native-skia";
  const pkg = linkedPackage("skia-reinstalled", name, (version) => ({
    "lib/module/index.js": `export const fromCopy${version} = 1;\n`,
  }));
  nodeRealpath(pkg.link);
  const old = pkg.real("1");
  pkg.relink();
  fs.rmSync(old, { recursive: true });
  const names = skia().modules[name].exportsFor!({ projectRoot: pkg.project, platform: "ios" });
  expect(names).toEqual(["fromCopy2"]);
});

it("the reanimated preset finds the index Node loaded by its held real path", () => {
  const pkg = linkedPackage("reanimated", "react-native-reanimated", () => ({
    "src/index.ts": "",
  }));
  const index = path.join(pkg.link, "src/index.ts");
  // The index as Node holds it once the mock has loaded it: under its real path.
  class Keyframe {
    of = "Reanimated";
  }
  const required = createRequire(path.join(pkg.link, "package.json"));
  const loaded = new Module(required.resolve(index));
  Object.assign(loaded, { filename: loaded.id, loaded: true, exports: { Keyframe } });
  cache[loaded.id] = loaded;
  expect(nodeRealpath(index)).toBe(loaded.id);
  pkg.relink();
  const fixed = mockCorrections({} as never, { Keyframe: {} }, pkg.link, true, {} as never);
  expect(fixed.Keyframe).toBe(Keyframe);
});

it("React Native's root for the native module scan is the held one", () => {
  const pkg = linkedPackage("native-modules", "react-native", () => ({}));
  expect(reactNativeRootFor(pkg.project)).toBe(pkg.real("1"));
  // Node keeps the path it resolved, so the copy itself becomes a link to the other one.
  const first = pkg.real("1");
  fs.rmSync(first, { recursive: true });
  linkDir(pkg.real("2"), first);
  expect(reactNativeRootFor(pkg.project)).toBe(first);
});

/** A stand-in RNTL, held and loaded by Node, then relinked. */
function relinkedRntl(root: string) {
  const runs = vi.fn();
  const cleanup = vi.fn();
  vi.stubGlobal("__vn1024", { runs, cleanup });
  const pkg = linkedPackage(root, "@testing-library/react-native", (version) => ({
    "build/index.js":
      `globalThis.__vn1024.runs(${version});\n` +
      `exports.cleanup = () => globalThis.__vn1024.cleanup(${version});\n`,
  }));
  const entry = path.join(pkg.link, "build", "index.js");
  createRequire(import.meta.url)(entry);
  expect(nodeRealpath(entry)).toBe(pkg.real("1", "build/index.js"));
  pkg.relink();
  return { entry, runs, cleanup };
}

it("RNTL's hooks find the resident entry by its held real path", async () => {
  const { entry, runs } = relinkedRntl("rntl-hooks");
  const evaluator = { runExternalModule: async () => ({}) };
  registerRntlHooksOnImport(evaluator);
  await (evaluator.runExternalModule as (id: string) => Promise<unknown>)(entry);
  // Once when Node loaded it, and again for the file that imports the resident entry.
  expect(runs.mock.calls).toEqual([[1], [1]]);
});

it("RNTL's cleanup finds the entry in a file's module graph by its held real path", async () => {
  const { entry, cleanup } = relinkedRntl("rntl-graph");
  // The rest of the worker's state stays: Vitest reports the test's hooks through its `rpc`
  // before `afterEach` puts the global back.
  vi.stubGlobal("__vitest_worker__", {
    ...(globalThis as { __vitest_worker__?: object }).__vitest_worker__,
    filepath: "/a.test.ts",
    evaluatedModules: {
      getModuleById: () => undefined,
      getModulesByFile: () => [{ meta: { externalize: entry } }],
    },
  });
  // As without Vitest's globals, where RNTL registers no cleanup of its own.
  vi.stubGlobal("afterEach", undefined);
  let hook: (() => Promise<void>) | undefined;
  installRntlAutoCleanup((fn: () => Promise<void>) => (hook = fn), { trackImports: true });
  await hook!();
  expect(cleanup.mock.calls).toEqual([[1]]);
});
