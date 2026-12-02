import fs from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { threadId } from "node:worker_threads";
import { expect } from "vitest";

// Shared by pairs of test files in the hot suites (hot-isolation 22/23, hot-fresh-runtime
// c/d): what a test file learned about installed files (file-facts.mjs, #935) is kept
// for the rest of that file and forgotten when the next file starts, as Jest keeps one
// file cache per test file. Whichever file of a pair runs first changes installed files
// after loading them; the second, in the same worker, must see each change:
// - a compiled file edited (same size, a later mtime) is compiled again;
// - a nested copy removed: the request reaches the outer copy, as Node resolves it;
// - a package's entry file removed: the request fails as Node fails it.
// Keyed by this run's process (hot workers are threads of it), so a marker left by an
// interrupted run cannot pair with this one.
const root = path.join(fs.realpathSync(os.tmpdir()), `vn-file-facts-boundary-${process.pid}`);
const marker = `${root}.first`;

const write = (rel: string, source: string) => {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, source);
  return file;
};
// Through an `exports` map, which Node does not cache a resolution through, so only the
// engine's held resolution can be stale.
const exportsPackage = (dir: string, name: string, value: string) => {
  write(`${dir}/node_modules/${name}/package.json`, JSON.stringify({ name, exports: "./i.js" }));
  return write(`${dir}/node_modules/${name}/i.js`, `module.exports = ${JSON.stringify(value)};`);
};
const COMPILED = path.join(root, "node_modules/untranspiled-jsx-lib/index.js");
const ENTRY = path.join(root, "ge/node_modules/gone-entry-q/i.js");

/** The worker that ran first, or null when this file is first (and has said so). */
function claimFirst(): string | null {
  try {
    fs.mkdirSync(path.dirname(marker), { recursive: true });
    fs.writeFileSync(marker, String(threadId), { flag: "wx" });
    return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    return fs.readFileSync(marker, "utf8");
  }
}

function load() {
  // What the hot reset drops between files, dropped here too, so each load runs again.
  for (const key of Object.keys(Module._cache)) {
    if (key.startsWith(root + path.sep)) delete Module._cache[key];
  }
  // Each loaded on its own, so a failure names every case it affects.
  const attempt = (dir: string, request: string) => {
    try {
      const value = createRequire(path.join(root, dir, "parent.js"))(request) as unknown;
      // Named like a package the suite compiles (`transform` in its config), so the
      // engine compiles it: ES module syntax, which only the compiled output runs.
      return typeof value === "string" ? value : (value as { value: string }).value;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code ?? String(error);
    }
  };
  const compiled = attempt(".", "untranspiled-jsx-lib");
  const nested = attempt("ro/inner", "removed-q");
  const entry = attempt("ge", "gone-entry-q");
  return { compiled, nested, entry };
}

export function seeInstalledFilesThePreviousFileChanged() {
  const previous = claimFirst();
  if (previous === null) {
    write("node_modules/untranspiled-jsx-lib/package.json", '{"name":"untranspiled-jsx-lib"}');
    write("node_modules/untranspiled-jsx-lib/index.js", 'export const value = "a";\n');
    exportsPackage("ro", "removed-q", "outer");
    exportsPackage("ro/inner", "removed-q", "inner");
    exportsPackage("ge", "gone-entry-q", "here");
    const before = { compiled: "a", nested: "inner", entry: "here" };
    expect(load()).toEqual(before);
    expect(load(), "loaded again in the same file").toEqual(before);
    // Changed after this file has checked them: the next file must check again.
    const { mtime } = fs.statSync(COMPILED);
    fs.writeFileSync(COMPILED, 'export const value = "b";\n');
    const later = new Date(mtime.getTime() + 5000);
    fs.utimesSync(COMPILED, later, later);
    fs.rmSync(path.join(root, "ro/inner/node_modules"), { recursive: true });
    fs.rmSync(ENTRY);
    return;
  }
  try {
    expect(previous, "both files of the pair ran in one worker").toBe(String(threadId));
    expect(load(), "each change is seen").toEqual({
      compiled: "b",
      nested: "outer",
      entry: "MODULE_NOT_FOUND",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(marker, { force: true });
  }
}
