/**
 * The last callers that realpathed installed files with plain `fs` in a test worker (#1014)
 * take the worker's held answer (installed-realpath.mjs), the one every other caller in the
 * worker gets. Each case holds a link's answer, then relinks it without telling the worker:
 * a caller that asked the filesystem itself would name the other copy. That the plugin's
 * process holds nothing is installed-realpath-worker-only.test.ts.
 *
 * That a worker's installed registries take their spellings from registryFileSpellings is
 * tests-native/registry-held-realpath.test.ts, since only a worker installs a registry.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
import {
  forgetHeldPackage,
  holdForThisWorker,
  nativeRealpath,
  nodeRealpath,
} from "../src/native/installed-realpath.mjs";
import { inViteSpelling } from "../src/native/react-dedupe.mjs";
// @ts-expect-error — runtime .mjs, no types
import { registryFileSpellings } from "../src/native/registry.mjs";
import { libraryMockDir } from "../src/preset-map.js";

// This file stands for a test worker, whose entry turns holding on.
holdForThisWorker();

const scratch = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vn-1014-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function write(file: string, body = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

/** `name` installed under `root` as a link to one of two copies; `relink()` swaps it. */
function linkedPackage(root: string, name: string) {
  const copy = (version: string) => path.join(root, "store", `${name}@${version}`);
  for (const version of ["1", "2"]) write(path.join(copy(version), "package.json"), "{}");
  const link = path.join(root, "node_modules", name);
  const linkTo = (version: string) => {
    fs.mkdirSync(path.dirname(link), { recursive: true });
    fs.symlinkSync(copy(version), link, process.platform === "win32" ? "junction" : "dir");
  };
  linkTo("1");
  return {
    link,
    real: (version: string) => fs.realpathSync(copy(version)),
    relink() {
      fs.unlinkSync(link);
      linkTo("2");
    },
  };
}

it("finds a library mock's directory from the worker's held real path", () => {
  const root = path.join(scratch, "mock-dir");
  const pkg = linkedPackage(root, "vn-1014-mocked");
  expect(nodeRealpath(pkg.link)).toBe(pkg.real("1"));
  pkg.relink();
  const mock = { pkg: "vn-1014-mocked", file: "mock.js", available: () => true };
  expect(libraryMockDir(mock as never, root)).toBe(pkg.real("1"));
});

it("finds a library mock's new directory once its held package is forgotten", () => {
  const root = path.join(scratch, "mock-dir-forgotten");
  const pkg = linkedPackage(root, "vn-1014-reinstalled");
  const mock = { pkg: "vn-1014-reinstalled", file: "mock.js", available: () => true };
  expect(libraryMockDir(mock as never, root)).toBe(pkg.real("1"));
  // Reinstalled: the old copy is gone, and a worker that finds it gone forgets it.
  const old = pkg.real("1");
  pkg.relink();
  fs.rmSync(old, { recursive: true });
  forgetHeldPackage(old);
  expect(libraryMockDir(mock as never, root)).toBe(pkg.real("2"));
});

it("spells a registry file Node's way from the worker's held real path", () => {
  const root = path.join(scratch, "registry");
  const pkg = linkedPackage(root, "vn-1014-registry");
  const file = path.join(pkg.link, "package.json");
  expect(nodeRealpath(file)).toBe(path.join(pkg.real("1"), "package.json"));
  pkg.relink();
  expect(registryFileSpellings(file)).toEqual(
    new Set([file, path.join(pkg.real("1"), "package.json")]),
  );
});

it("spells an installed file Vite's way from the worker's held real path", () => {
  const root = path.join(scratch, "vite-spelling");
  const pkg = linkedPackage(root, "vn-1014-spelled");
  const file = path.join(pkg.link, "package.json");
  expect(nativeRealpath(file)).toBe(
    path.join(fs.realpathSync.native(pkg.real("1")), "package.json"),
  );
  pkg.relink();
  expect(inViteSpelling(file)).toBe(
    path.join(fs.realpathSync.native(pkg.real("1")), "package.json"),
  );
});

it("looks nothing up while the ESM loader is imported", async () => {
  // setup.mjs imports the loader before its entry turns holding on, so anything the
  // import looked up would be asked of the filesystem again once the worker holds.
  // React Native's root is what its stand-in policy used to look up.
  const reactNative = path.dirname(
    fs.realpathSync(createRequire(import.meta.url).resolve("react-native/package.json")),
  );
  const calls = await fsCallsDuring(
    path.dirname(reactNative),
    () => import("../src/native/loader.mjs"),
  );
  expect(calls.filter((call) => call.includes(path.basename(reactNative)))).toEqual([]);
});

type Binding = Record<string, (...args: unknown[]) => unknown>;
/** The fs binding calls (lstat, stat, readlink, realpath) under `under` while `run` runs. */
async function fsCallsDuring(under: string, run: () => Promise<unknown>) {
  const quiet = process.noDeprecation;
  process.noDeprecation = true; // process.binding is deprecated (DEP0111)
  const binding = (process as unknown as { binding(name: string): Binding }).binding("fs");
  process.noDeprecation = quiet;
  const calls: string[] = [];
  const originals = new Map<string, Binding[string]>();
  for (const op of ["lstat", "stat", "readlink", "realpath"]) {
    const original = binding[op];
    originals.set(op, original);
    binding[op] = function (this: unknown, ...args: unknown[]) {
      const at = String(args[0]);
      if (at.startsWith(under)) calls.push(`${op} ${at.slice(under.length)}`);
      return original.apply(this, args);
    };
  }
  try {
    await run();
  } finally {
    for (const [op, original] of originals) binding[op] = original;
  }
  return calls;
}
