/**
 * The worker's real path of an installed file (src/native/installed-realpath.mjs, #936):
 * held once per path and spelling for an installed path, worked out on every call for a
 * project path, and never held when it fails.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import { nativeRealpath, nodeRealpath } from "../src/native/installed-realpath.mjs";

const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vn-realpath-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

function write(file: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "");
  return file;
}

/** Calls of each spelling of fs.realpathSync on `file` while `run` runs. */
function realpaths(file: string, run: () => void) {
  const calls = { node: 0, native: 0 };
  const js = fs.realpathSync;
  const native = js.native;
  const counted = function (this: unknown, ...args: Parameters<typeof fs.realpathSync>) {
    if (args[0] === file) calls.node++;
    return js.apply(this, args);
  } as typeof fs.realpathSync;
  counted.native = function (this: unknown, ...args: Parameters<typeof native>) {
    if (args[0] === file) calls.native++;
    return native.apply(this, args);
  } as typeof native;
  fs.realpathSync = counted;
  try {
    run();
  } finally {
    fs.realpathSync = js;
  }
  return calls;
}

it("realpaths an installed path once per spelling, however often it is asked", () => {
  const target = write(path.join(root, "store", "lib-1.0.0", "node_modules", "lib", "index.js"));
  const link = path.join(root, "app", "node_modules", "lib");
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(path.dirname(target), link, process.platform === "win32" ? "junction" : "dir");
  const file = path.join(link, "index.js");
  const expected = { node: fs.realpathSync(file), native: fs.realpathSync.native(file) };
  const calls = realpaths(file, () => {
    for (let i = 0; i < 3; i++) {
      expect(nodeRealpath(file)).toBe(expected.node);
      expect(nativeRealpath(file)).toBe(expected.native);
    }
  });
  expect(calls).toEqual({ node: 1, native: 1 });
  // The real path it found is its own, without another call.
  const real = realpaths(target, () => expect(nodeRealpath(target)).toBe(target));
  expect(real).toEqual({ node: 0, native: 0 });
});

it("realpaths a project path on every call, as before", () => {
  const file = write(path.join(root, "project", "src", "a.ts"));
  const calls = realpaths(file, () => {
    for (let i = 0; i < 3; i++) {
      nodeRealpath(file);
      nativeRealpath(file);
    }
  });
  expect(calls).toEqual({ node: 3, native: 3 });
});

it("never holds a failure: an installed path created later is found", () => {
  const file = path.join(root, "late", "node_modules", "lib", "index.js");
  expect(() => nodeRealpath(file)).toThrow(/ENOENT/);
  expect(() => nativeRealpath(file)).toThrow(/ENOENT/);
  write(file);
  expect(nodeRealpath(file)).toBe(fs.realpathSync(file));
  expect(nativeRealpath(file)).toBe(fs.realpathSync.native(file));
});
