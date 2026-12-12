/**
 * The worker's real path of an installed file (src/native/installed-realpath.mjs, #936), by
 * the filesystem calls it makes: held once per path and spelling for an installed path,
 * worked out from its directory's held real path for a new installed file, worked out on
 * every call for a project path, and never held when it fails.
 *
 * Counted at Node's fs binding (lstat, stat, readlink, realpath), beneath `fs.realpathSync`
 * and `fs.lstatSync`: what reaches the filesystem, whichever API asked. Correctness is
 * installed-realpath-oracle.test.ts.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import {
  holdForThisWorker,
  nativeRealpath,
  nodeRealpath,
} from "../src/native/installed-realpath.mjs";

// This file stands for a test worker, whose entry turns holding on.
holdForThisWorker();

const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vn-realpath-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function write(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  return file;
}
function linkDir(target: string, link: string) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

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

/** The fs binding calls under `root` while `run` runs, as "op path-under-root". */
function fsCalls(run: () => void) {
  const calls: string[] = [];
  const originals = new Map<string, Binding[string]>();
  for (const op of ["lstat", "stat", "readlink", "realpath"]) {
    const original = binding[op];
    originals.set(op, original);
    binding[op] = function (this: unknown, ...args: unknown[]) {
      const at = String(args[0]);
      const i = at.indexOf(path.basename(root));
      if (i >= 0)
        calls.push(`${op} ${at.slice(i + path.basename(root).length).replaceAll("\\", "/")}`);
      return original.apply(this, args);
    };
  }
  try {
    run();
  } finally {
    for (const [op, original] of originals) binding[op] = original;
  }
  return calls;
}

it("reaches the filesystem once for an installed path, however often it is asked", () => {
  const target = write(path.join(root, "store", "lib-1.0.0", "node_modules", "lib", "index.js"));
  const link = path.join(root, "app", "node_modules", "lib");
  linkDir(path.dirname(target), link);
  const file = path.join(link, "index.js");
  const expected = { node: fs.realpathSync(file), native: fs.realpathSync.native(file) };
  const first = fsCalls(() => {
    expect(nodeRealpath(file)).toBe(expected.node);
    expect(nativeRealpath(file)).toBe(expected.native);
  });
  expect(first.length).toBeGreaterThan(0);
  const again = fsCalls(() => {
    for (let i = 0; i < 3; i++) {
      expect(nodeRealpath(file)).toBe(expected.node);
      expect(nativeRealpath(file)).toBe(expected.native);
    }
  });
  expect(again).toEqual([]);
  // The real path it found is its own.
  expect(fsCalls(() => expect(nodeRealpath(target)).toBe(target))).toEqual([]);
});

it("works a new installed file out from its held directory: one lstat per new segment", () => {
  const dir = path.join(root, "flat", "node_modules", "pkg", "lib");
  const [a, b] = [write(path.join(dir, "a.js")), write(path.join(dir, "b.js"))];
  const c = write(path.join(dir, "nested", "c.js"));
  const expected = { b: fs.realpathSync(b), c: fs.realpathSync(c) };
  fsCalls(() => nodeRealpath(a));
  expect(fsCalls(() => expect(nodeRealpath(b)).toBe(expected.b))).toEqual([
    "lstat /flat/node_modules/pkg/lib/b.js",
  ]);
  expect(fsCalls(() => expect(nodeRealpath(c)).toBe(expected.c))).toEqual([
    "lstat /flat/node_modules/pkg/lib/nested",
    "lstat /flat/node_modules/pkg/lib/nested/c.js",
  ]);
  // Another package: the node_modules directory itself is held too.
  const other = write(path.join(root, "flat", "node_modules", "other", "x.js"));
  const real = fs.realpathSync(other);
  expect(fsCalls(() => expect(nodeRealpath(other)).toBe(real))).toEqual([
    "lstat /flat/node_modules/other",
    "lstat /flat/node_modules/other/x.js",
  ]);
});

it("reaches the filesystem on every call for a project path, as before", () => {
  const file = write(path.join(root, "project", "src", "a.ts"));
  const counts = [0, 1, 2].map(() => fsCalls(() => nodeRealpath(file)).length);
  expect(counts[0]).toBeGreaterThan(0);
  expect(counts).toEqual([counts[0], counts[0], counts[0]]);
  const native = [0, 1, 2].map(() => fsCalls(() => nativeRealpath(file)).length);
  expect(native).toEqual([1, 1, 1]);
});

it("never lets a held directory answer for a path outside node_modules", () => {
  // node_modules/ws links to a workspace package outside node_modules.
  const ws = path.join(root, "outside", "packages", "ws");
  const inside = write(path.join(ws, "a.js"));
  linkDir(ws, path.join(root, "outside", "app", "node_modules", "ws"));
  const installed = path.join(root, "outside", "app", "node_modules", "ws", "a.js");
  expect(nodeRealpath(installed)).toBe(fs.realpathSync(inside));
  // The workspace's own path is a project path: worked out afresh, so a change is seen.
  expect(fsCalls(() => nodeRealpath(inside)).length).toBeGreaterThan(0);
  fs.renameSync(inside, inside + ".moved");
  expect(() => nodeRealpath(inside)).toThrow(/ENOENT/);
  expect(() => nodeRealpath(path.join(ws, "b.js"))).toThrow(/ENOENT/);
});

it("never holds a spelling that only looks installed: node_modules/../src is a project path", () => {
  const file = write(path.join(root, "detour", "src", "a.ts"));
  const spelled = [root, "detour", "node_modules", "..", "src", "a.ts"].join(path.sep);
  fs.mkdirSync(path.join(root, "detour", "node_modules"));
  const real = fs.realpathSync(file);
  const counts = [0, 1].map(() => fsCalls(() => expect(nodeRealpath(spelled)).toBe(real)).length);
  expect(counts[0]).toBeGreaterThan(0);
  expect(counts[1]).toBe(counts[0]);
  fs.rmSync(file);
  expect(() => nodeRealpath(spelled)).toThrow(/ENOENT/);
});

it("never holds a failure: an installed path created later is found", () => {
  const file = path.join(root, "late", "node_modules", "lib", "index.js");
  expect(() => nodeRealpath(file)).toThrow(/ENOENT/);
  expect(() => nativeRealpath(file)).toThrow(/ENOENT/);
  write(file);
  expect(nodeRealpath(file)).toBe(fs.realpathSync(file));
  expect(nativeRealpath(file)).toBe(fs.realpathSync.native(file));
});
