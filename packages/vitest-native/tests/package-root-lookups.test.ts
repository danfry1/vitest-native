/**
 * The package-root lookup of library-jest.mjs, by count (#936). Each file a library loads
 * asks which package it belongs to, and the walk up to the nearest named package.json used
 * to be remembered only for the directory it started from. Sibling directories under one
 * installed package then checked and read the same manifests again, once per directory.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, it, vi } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import { isSupportFile } from "../src/native/library-jest.mjs";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-package-root-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
afterEach(() => vi.restoreAllMocks());

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

/** fs.existsSync and fs.readFileSync calls on each path under `dir`, while `run` runs. */
function lookups(dir: string, run: () => void) {
  const calls = new Map<string, number>();
  const count = (file: unknown) => {
    if (typeof file === "string" && file.startsWith(dir)) {
      calls.set(file, (calls.get(file) ?? 0) + 1);
    }
  };
  const exists = fs.existsSync;
  const read = fs.readFileSync;
  vi.spyOn(fs, "existsSync").mockImplementation((file) => (count(file), exists(file)));
  vi.spyOn(fs, "readFileSync").mockImplementation(
    ((file: fs.PathOrFileDescriptor, options) => (
      count(file),
      read(file, options)
    )) as typeof fs.readFileSync,
  );
  run();
  vi.restoreAllMocks();
  return calls;
}

it("walks each installed directory once, however many sibling directories ask", () => {
  const pkg = path.join(root, "app", "node_modules", "some-lib");
  write(path.join(pkg, "package.json"), JSON.stringify({ name: "some-lib" }));
  // A manifest without a name, as `lib/commonjs/package.json` holds only `"type"`.
  write(path.join(pkg, "lib", "commonjs", "package.json"), JSON.stringify({ type: "commonjs" }));
  const files = ["a", "b", "c", "d/e", "d/f"].map((dir) =>
    path.join(pkg, "lib", "commonjs", dir, "index.js"),
  );
  const calls = lookups(pkg, () => {
    for (const file of files) expect(isSupportFile(file)).toBe(false);
  });
  // Each directory, manifest and Expo module config was looked at by the walk.
  expect(calls.get(path.join(pkg, "package.json"))).toBeGreaterThan(0);
  expect(calls.get(path.join(pkg, "lib", "commonjs", "package.json"))).toBeGreaterThan(0);
  // Once each: an existence check, and a read where it exists.
  const repeated = [...calls].filter(([file, n]) => n > (fs.existsSync(file) ? 2 : 1));
  expect(repeated).toEqual([]);
});

it("walks a project directory again from each new starting directory, as before", () => {
  const project = path.join(root, "project");
  write(path.join(project, "package.json"), JSON.stringify({ name: "project" }));
  // A directory below one asked about, that directory itself, then a sibling: each walk
  // reaches the project's manifest, whatever was asked before it.
  const files = ["src/a/index.ts", "src/index.ts", "src/b/index.ts"].map((file) =>
    path.join(project, file),
  );
  const calls = lookups(project, () => {
    for (const file of files) expect(isSupportFile(file)).toBe(false);
  });
  // A project path is held only for the directory a walk started from, as before: its
  // ancestors are not, so a project manifest added between watch runs is found by a walk
  // from any directory not asked about yet.
  expect(calls.get(path.join(project, "package.json"))).toBe(2 * files.length);
});
