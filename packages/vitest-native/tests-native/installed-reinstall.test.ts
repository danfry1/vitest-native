/**
 * The module loader after an installed package is reinstalled during the run (#1007). pnpm
 * moves the package to a new store directory and removes the old one. Node keeps the real
 * paths and resolutions it made for the life of the process, so plain Node goes on naming
 * the old copy. The engine's loader, its require hook's held resolutions, the worker's held
 * real paths and, under `ownershipModel`, the shared resolver, gives Node's answers.
 * That the shared resolver, the worker's held real paths and its package lookup then agree
 * on the new copy is tests/worker-package-lookup.test.ts.
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";

const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "vn-reinstall-"));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

// The same steps for the engine (here) and for plain Node (a child process with none of
// vitest-native's hooks), each on its own copy of the layout: install l@1 and load it from
// one directory, reinstall as l@2, evict the module as the hot reset does between test
// files, then ask again from that directory and from another.
function steps(
  makeRequire: typeof import("node:module").createRequire,
  files: typeof import("node:fs"),
  paths: typeof import("node:path"),
  dir: string,
) {
  const copy = (v: string) =>
    paths.join(dir, "node_modules", ".pnpm", "l@" + v, "node_modules", "l");
  const write = (file: string, text: string) => {
    files.mkdirSync(paths.dirname(file), { recursive: true });
    files.writeFileSync(file, text);
  };
  for (const v of ["1", "2"]) {
    write(paths.join(copy(v), "package.json"), JSON.stringify({ name: "l", main: "n.js" }));
    write(paths.join(copy(v), "n.js"), "module.exports = " + v + ";");
  }
  const link = paths.join(dir, "node_modules", "l");
  const relink = (v: string) =>
    files.symlinkSync(copy(v), link, process.platform === "win32" ? "junction" : "dir");
  relink("1");
  const a = makeRequire(paths.join(dir, "a.js"));
  const b = makeRequire(paths.join(dir, "sub", "b.js"));
  const ask = (run: () => unknown) => {
    try {
      return String(run()).replace(dir, "<dir>");
    } catch (error) {
      return (error as { code?: string }).code;
    }
  };
  const before = [ask(() => a("l")), ask(() => a.resolve("l"))];
  files.unlinkSync(link);
  relink("2");
  files.rmSync(paths.dirname(paths.dirname(copy("1"))), { recursive: true });
  delete a.cache[paths.join(copy("1"), "n.js")];
  return [
    before,
    [ask(() => a("l")), ask(() => a.resolve("l")), ask(() => b("l")), ask(() => b.resolve("l"))],
  ];
}

it("gives Node's answers after a package is reinstalled", () => {
  const plain = JSON.parse(
    execFileSync(
      process.execPath,
      [
        "-e",
        `const run = ${steps.toString()}; const dir = require("fs").realpathSync(process.argv[1]);` +
          `console.log(JSON.stringify(run(require("node:module").createRequire, require("fs"), require("path"), dir)))`,
        fs.mkdtempSync(path.join(root, "plain-")),
      ],
      { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } },
    ),
  ) as [string[], string[]];
  // Plain Node: the old copy, from its caches, until the module is evicted; then the file
  // it held is gone.
  const old = "<dir>/node_modules/.pnpm/l@1/node_modules/l/n.js".replaceAll("/", path.sep);
  expect(plain).toEqual([
    ["1", old],
    ["ENOENT", old, "ENOENT", old],
  ]);
  expect(steps(createRequire, fs, path, fs.mkdtempSync(path.join(root, "engine-")))).toEqual(plain);
});
