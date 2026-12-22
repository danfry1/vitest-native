/**
 * The engine's realpath lookups of installed paths, by the filesystem calls they make, while
 * a test file loads an installed graph (#936). Several parts of the engine ask about the
 * same installed file (the require hooks, the jest-compat registry, the root check, the
 * ownership ledger), and Node's and Vite's instances of one module each ask too. Under
 * per-file isolation each test file runs in a new worker, so every repeat happens inside one
 * test file. The engine holds each answer for the worker, and works a new file out from its
 * directory's held real path with one lstat (src/native/installed-realpath.mjs).
 *
 * Counted at Node's fs binding (lstat, stat, readlink, realpath): what reaches the
 * filesystem, beneath the engine's `fs.realpathSync` and `.native` calls and the shared
 * cache's own lstats. Other engine code stats files for other reasons. The experimental
 * shared resolver (`ownershipModel: 'resolver'`) asks the same cache for an installed path
 * in a worker, and walks a project path with its own segment cache.
 *
 * The graph is built by the test, under a new directory each run, so no earlier file in a
 * reused or hot worker can have looked it up already: what the engine sees is fixed. Only
 * paths inside that directory count, since other work in the worker can look up other
 * installed files meanwhile.
 *
 * Node's own realpaths are left out: Node passes its process-wide realpath cache with each
 * of them (the second argument), and answers most from it.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { projectContext } from "../src/context.mjs";

type Binding = Record<string, (...args: unknown[]) => unknown>;
const binding = (() => {
  const quiet = process.noDeprecation;
  process.noDeprecation = true; // process.binding is deprecated (DEP0111)
  try {
    return (process as unknown as { binding(name: string): Binding }).binding("fs");
  } finally {
    process.noDeprecation = quiet;
  }
})();

/** The fs binding calls on paths inside the directory named `within`, as "op path-inside". */
function countFsCalls(within: string) {
  const calls: string[] = [];
  const realpathSync = fs.realpathSync;
  const depth = { node: 0, engine: 0 };
  const wrapped = function (this: unknown, ...args: Parameters<typeof fs.realpathSync>) {
    const whose = args.length === 1 ? "engine" : "node";
    depth[whose]++;
    try {
      return realpathSync.apply(this, args);
    } finally {
      depth[whose]--;
    }
  } as typeof fs.realpathSync;
  wrapped.native = function (this: unknown, ...args: Parameters<typeof realpathSync.native>) {
    depth.engine++;
    try {
      return realpathSync.native.apply(this, args);
    } finally {
      depth.engine--;
    }
  } as typeof realpathSync.native;
  fs.realpathSync = wrapped;
  const originals = new Map<string, Binding[string]>();
  for (const op of ["lstat", "stat", "readlink", "realpath"]) {
    const original = binding[op];
    originals.set(op, original);
    binding[op] = function (this: unknown, ...args: unknown[]) {
      const at = String(args[0]);
      const i = at.indexOf(within);
      const counted =
        depth.node === 0 &&
        (depth.engine > 0 || (op === "lstat" && /installed-realpath/.test(new Error().stack!)));
      if (i >= 0 && counted) {
        calls.push(`${op} ${at.slice(i + within.length).replaceAll("\\", "/")}`);
      }
      return original.apply(this, args);
    };
  }
  restore = () => {
    fs.realpathSync = realpathSync;
    for (const [op, original] of originals) binding[op] = original;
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

it("reaches the filesystem once per installed path while an installed graph loads", () => {
  const { entry, name } = installedGraph();
  const calls = countFsCalls(name);
  createRequire(import.meta.url)(entry);
  restore();
  expect(calls.toSorted()).toEqual(
    [
      // The scratch directory and its node_modules: walked once, then held.
      "lstat ",
      "lstat /node_modules",
      // Each directory and file the engine resolves itself (the entry, and the targets of the
      // four extensionless relative requests): one lstat each, from its directory's held path.
      "lstat /node_modules/.store",
      "lstat /node_modules/.store/graph-dep",
      "lstat /node_modules/.store/graph-dep/util.js",
      "lstat /node_modules/graph-app",
      "lstat /node_modules/graph-app/index.js",
      "lstat /node_modules/graph-app/one.js",
      "lstat /node_modules/graph-app/shared.js",
      "lstat /node_modules/graph-app/two.js",
      // The native spelling of each package root, which the root check and the ownership
      // ledger both ask about.
      "realpath /node_modules/.store/graph-dep",
      "realpath /node_modules/graph-app",
      // The shared resolver's own questions, through the same cache: the Node spelling of
      // graph-dep's link, which its directory's held path cannot answer (one lstat finds the
      // link, then Node's walk of it), and the store's entry file. Before the resolver asked
      // the cache, it made as many calls with its own segment walk, uncounted here.
      ...(projectContext()?.ownershipModel === undefined
        ? []
        : [
            "lstat ",
            "lstat /node_modules",
            "lstat /node_modules/.store/graph-dep/index.js",
            "lstat /node_modules/graph-dep",
            "lstat /node_modules/graph-dep",
            "readlink /node_modules/graph-dep",
            "stat /node_modules/graph-dep",
          ]),
    ].toSorted(),
  );
});
