/**
 * The real paths installed-realpath.mjs holds are a test worker's, never the plugin's
 * process's. The plugin's process outlives a config reload in watch mode, and a held real
 * path there would go stale when a package is reinstalled into a new store directory.
 * Holding starts when a test worker's entry turns it on (holdForThisWorker); before that,
 * and in the plugin's process, each lookup is the plain `fs` call.
 *
 * The tests run in order: this file is a process that has not turned holding on, as the
 * plugin's has not, until the last test turns it on as a worker's entry does.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import { reactNative } from "../src/index.js";
// @ts-expect-error — runtime .mjs, no types
import { nodeDispatch } from "../src/node-dispatch.mjs";
import {
  holdForThisWorker,
  nativeRealpath,
  nodeRealpath,
  // @ts-expect-error — runtime .mjs, no types
} from "../src/native/installed-realpath.mjs";
import { runPluginConfig } from "./plugin-config.js";

const scratch = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vn-worker-only-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

const channel = () =>
  nodeDispatch().channel("installed-realpath") as {
    worker?: boolean;
    node: Map<string, string>;
    native: Map<string, string>;
  };
const heldPaths = () => ({
  node: [...channel().node.keys()],
  native: [...channel().native.keys()],
});

// A pnpm-style install: node_modules/pkg is a link into the store.
const store = path.join(scratch, "store", "pkg");
fs.mkdirSync(store, { recursive: true });
fs.writeFileSync(path.join(store, "index.js"), "");
fs.mkdirSync(path.join(scratch, "app", "node_modules"), { recursive: true });
fs.symlinkSync(
  store,
  path.join(scratch, "app", "node_modules", "pkg"),
  process.platform === "win32" ? "junction" : "dir",
);
const installed = path.join(scratch, "app", "node_modules", "pkg", "index.js");

it("lets only a test worker's entries reach holdForThisWorker", () => {
  // Every file in src/ that can reach holdForThisWorker, by its import of
  // installed-realpath.mjs: the name, or an alias of it, from a named import or re-export,
  // or the whole module (`import * as`, a default import, `export *`, require or import()).
  // Only the three setup entries Vitest runs in a test worker may: the native engine's
  // per-file setup, the hot runtime's worker and jest-compat's setup. The plugin's process
  // never loads them.
  const src = path.join(import.meta.dirname, "../src");
  const MODULE = /(^|[\\/])installed-realpath(\.mjs)?$/;
  const reachers = new Set<string>();
  let scanned = 0;
  let importers = 0;
  for (const file of fs.readdirSync(src, { recursive: true }) as string[]) {
    if (!/\.(mjs|cjs|js|mts|cts|ts|tsx)$/.test(file) || /\.d\.[mc]?ts$/.test(file)) continue;
    scanned++;
    const text = fs.readFileSync(path.join(src, file), "utf8");
    const reaches = (bindings: string | null) =>
      bindings === null ||
      !/^\{[^}]*\}$/.test(bindings.trim()) ||
      /\bholdForThisWorker\b/.test(bindings);
    let imports = false;
    // `import <bindings> from "<module>"` and `export <bindings> from "<module>"`.
    for (const [, bindings, from] of text.matchAll(
      /\b(?:import|export)\s+([^;"']*?)\s+from\s*["']([^"']+)["']/g,
    )) {
      if (!MODULE.test(from)) continue;
      imports = true;
      if (reaches(bindings)) reachers.add(file.replaceAll("\\", "/"));
    }
    // require("<module>") and import("<module>"): the whole module.
    for (const [, from] of text.matchAll(/\b(?:require|import)\s*\(\s*["']([^"']+)["']\s*\)/g)) {
      if (!MODULE.test(from)) continue;
      imports = true;
      if (reaches(null)) reachers.add(file.replaceAll("\\", "/"));
    }
    if (imports) importers++;
  }
  // What it read: all of src/, and the modules that use installed-realpath for its lookups.
  expect(scanned).toBeGreaterThan(100);
  expect(importers).toBeGreaterThan(reachers.size);
  expect([...reachers].sort()).toEqual([
    "jest-compat/setup.mjs",
    "native/setup.mjs",
    "native/worker.mjs",
  ]);
});

it("holds no real path in the plugin's process after its config hook", async () => {
  // The repository's own React Native is installed, so the config spells its directory
  // (root-spelling.mjs) and realpaths it, as an app's config does.
  for (const ownershipModel of [undefined, "resolver"] as const) {
    const plugin = reactNative({
      engine: "native",
      ...(ownershipModel ? { experimental: { ownershipModel } } : {}),
    }) as never;
    const config = await runPluginConfig(plugin, { root: process.cwd() });
    expect(config.test).toBeDefined();
    expect({ ownershipModel, worker: channel().worker, ...heldPaths() }).toEqual({
      ownershipModel,
      worker: undefined,
      node: [],
      native: [],
    });
  }
});

it("answers as fs does, and holds nothing, until a worker turns holding on", () => {
  expect(nodeRealpath(installed)).toBe(fs.realpathSync(installed));
  expect(nativeRealpath(installed)).toBe(fs.realpathSync.native(installed));
  expect(heldPaths()).toEqual({ node: [], native: [] });
  // A failure throws as fs does.
  expect(() => nodeRealpath(path.join(scratch, "app", "node_modules", "gone.js"))).toThrow(
    expect.objectContaining({ code: "ENOENT" }),
  );
});

it("holds an installed path's real path once a worker turns holding on", () => {
  holdForThisWorker();
  expect(nodeRealpath(installed)).toBe(fs.realpathSync(installed));
  expect(nativeRealpath(installed)).toBe(fs.realpathSync.native(installed));
  expect(heldPaths().node).toContain(installed);
  expect(heldPaths().native).toContain(installed);
});
