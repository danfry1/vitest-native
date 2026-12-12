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

it("turns holding on only from a test worker's entries", () => {
  // Every call of holdForThisWorker in src/: the three setup entries Vitest runs in a test
  // worker (the native engine's per-file setup, the hot runtime's worker, jest-compat's
  // setup). The plugin's process never loads them.
  const src = path.join(import.meta.dirname, "../src");
  const callers: string[] = [];
  for (const file of fs.readdirSync(src, { recursive: true }) as string[]) {
    if (!/\.(mjs|ts)$/.test(file) || /\.d\.m?ts$/.test(file)) continue;
    const text = fs.readFileSync(path.join(src, file), "utf8");
    const calls = text.split("holdForThisWorker();").length - 1;
    for (let k = 0; k < calls; k++) callers.push(file.replaceAll("\\", "/"));
  }
  expect(callers.sort()).toEqual([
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
