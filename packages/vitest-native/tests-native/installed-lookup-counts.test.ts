/**
 * The engine's own lookups of installed paths, by count, while a test file loads an
 * installed graph (#936). Several parts of the engine ask about the same installed file
 * (the require hooks, the jest-compat registry, the root check, the ownership ledger),
 * and Node's and Vite's instances of one module each ask too. Under per-file isolation
 * each test file runs in a new worker, so every repeat happens inside one test file.
 *
 * The graph is built by the test, under a new directory each run, so no earlier file in
 * a reused or hot worker can have resolved it already: what the engine sees is fixed.
 *
 * Node's own `toRealPath` calls are not counted: Node passes its process-wide realpath
 * cache with each of them, and answers from it.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";

type Realpath = typeof fs.realpathSync;

/**
 * Counts realpaths of the graph's own installed paths. Other work in the worker can realpath
 * other installed files meanwhile (a fixture another config resolves, on Windows), so only
 * paths inside this test's scratch directory count: its name is unique, and it survives the
 * temp directory's other spellings (a Windows short name, macOS's /private).
 */
function countRealpaths(within: string) {
  const js = fs.realpathSync;
  const native = js.native;
  const calls = { js: new Map<string, number>(), native: new Map<string, number>() };
  const count = (map: Map<string, number>, file: unknown) => {
    if (typeof file === "string" && file.includes(within)) map.set(file, (map.get(file) ?? 0) + 1);
  };
  const wrapped = function (this: unknown, ...args: Parameters<Realpath>) {
    // The engine's calls pass no options. Node's own pass its realpath cache.
    if (args.length === 1) count(calls.js, args[0]);
    return js.apply(this, args);
  } as Realpath;
  wrapped.native = function (this: unknown, ...args: Parameters<Realpath["native"]>) {
    count(calls.native, args[0]);
    return native.apply(this, args);
  } as Realpath["native"];
  fs.realpathSync = wrapped;
  restore = () => {
    fs.realpathSync = js;
  };
  return calls;
}
let restore = () => {};
let scratch: string | undefined;
afterEach(() => {
  restore();
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true });
  scratch = undefined;
});

/**
 * An installed package that reaches its own files by extensionless relative requests,
 * which the engine resolves itself (Metro's platform order). Several files require
 * `./shared`, so a lookup that is not held is repeated. Its dependency is reached through
 * a symlink, as bun and pnpm install them, so each path has a second spelling.
 */
function installedGraph() {
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), "vn-936-"));
  const modules = path.join(scratch, "node_modules");
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  const app = path.join(modules, "graph-app");
  write(path.join(app, "package.json"), '{"name":"graph-app","main":"index.js"}');
  write(path.join(app, "index.js"), 'require("./one"); require("./two"); require("./shared");');
  write(path.join(app, "one.js"), 'require("./shared"); require("graph-dep");');
  write(path.join(app, "two.js"), 'require("./shared"); require("graph-dep");');
  write(path.join(app, "shared.js"), "module.exports = 1;");
  const store = path.join(modules, ".store", "graph-dep");
  write(path.join(store, "package.json"), '{"name":"graph-dep","main":"index.js"}');
  write(path.join(store, "index.js"), 'require("./util"); require("./util");');
  write(path.join(store, "util.js"), "module.exports = 2;");
  fs.symlinkSync(store, path.join(modules, "graph-dep"), "junction");
  return { entry: path.join(app, "index.js"), name: path.basename(scratch) };
}

// Where a path sits in the installed tree, the same on every platform and run.
const installedAs = (file: string) =>
  file
    .split(/[\\/]node_modules[\\/]/)
    .pop()!
    .replaceAll("\\", "/");
const asked = (map: Map<string, number>) => [...map.keys()].map(installedAs).sort();

it("realpaths each installed path at most once per spelling while an installed graph loads", () => {
  const { entry, name } = installedGraph();
  const calls = countRealpaths(name);
  createRequire(import.meta.url)(entry);
  restore();
  // Node's spelling: the files the engine resolves itself (the entry, and the targets of
  // the four extensionless relative requests), and each package root.
  expect(asked(calls.js)).toEqual([
    ".store/graph-dep",
    ".store/graph-dep/util.js",
    "graph-app",
    "graph-app/index.js",
    "graph-app/one.js",
    "graph-app/shared.js",
    "graph-app/two.js",
  ]);
  // The native spelling: each package root, which both the root check and the ownership
  // ledger ask about.
  expect(asked(calls.native)).toEqual([".store/graph-dep", "graph-app"]);
  expect([...calls.js].filter(([, n]) => n > 1)).toEqual([]);
  expect([...calls.native].filter(([, n]) => n > 1)).toEqual([]);
});
