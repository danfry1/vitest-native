// What one test file has learned about installed files: their stat and their bytes.
//
// The hot runtime loads the same library again in every test file, and within one file
// asks about its files again and again: Node resolves every `require` before it looks in
// its cache, and each generation of an ES module import loads the file again. Each time
// checked the disk afresh: one stat to confirm a held resolution still names a file, one
// to key the held compiled output, and one read to confirm Node's source is the file's
// (#935). Inside one test file those answers cannot
// change in a way the engine must notice, so the first answer is kept until the file
// ends.
//
// Jest keeps the same per-file view: its Runtime holds one file-content cache per test
// file (`_cacheFS`, jest-runner's runTest.js). Jest also empties it on
// `jest.resetModules()`; this memo is not cleared there, because a reset here renews
// project modules only and never loads an installed file again (isResettable in
// jest-compat/node-registry.mjs; website/guide/jest-compat.md, "Remaining differences"),
// so the memo is not consulted after one. tests-native/hot-jest-compat/11 pins that: a
// reset that renews installed packages must clear this memo too.
//
// Intended difference: Jest resolves through caches of file existence and package.json
// contents that last the whole run (jest-resolve's fileWalkers.js, cleared only by
// clearDefaultResolverCache in @jest/core's runJest.js). Here a held resolution is
// checked again at every test file, so a package removed between files is seen sooner.
//
// Scope, deliberately narrow:
// - Only paths under node_modules. Project files stay fresh within a test file: a test
//   may write its own fixture, load it, rewrite it and load it again, and must get the new
//   content. Installed packages are not edited by the test that loads them.
// - Only answers that found the file. A missing file is asked again each time, so a
//   file that appears later in the same test file is still found.
// - Only under the hot runtime's ESM generation, the counter its per-file reset advances
//   at every test file's start (worker.mjs). That counter is the test-file boundary:
//   when it moves, everything held is forgotten and the disk is asked again, so a
//   package edited, or a file deleted, between two test files is seen by the second.
//   Without it (per-file workers, `VITEST_NATIVE_HOT_ESM_GEN=0`) every call goes to the
//   disk, as before.
//
// The counter, not a call from the reset into this module: the setup file's copy of the
// ESM loader is evaluated by Vite's module runner, so this file has one instance there
// and one in Node, and both read the same counter.
import fs from "node:fs";

const NODE_MODULES = /[\\/]node_modules[\\/]/;

let generation = 0;
const stats = new Map();
const sources = new Map();

/** Whether `file`'s answers are kept for the current test file. */
function held(file) {
  if (typeof file !== "string" || !NODE_MODULES.test(file)) return false;
  const counter = globalThis.__vitest_native_hot_generation?.counter;
  if (counter === undefined) return false;
  const now = Atomics.load(counter, 0);
  if (now !== generation) {
    generation = now;
    stats.clear();
    sources.clear();
  }
  return true;
}

/** `fs.statSync(file)`, or undefined when there is nothing there. */
export function statOf(file) {
  if (!held(file)) return fs.statSync(file, { throwIfNoEntry: false });
  let stat = stats.get(file);
  if (stat === undefined) {
    stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat !== undefined) stats.set(file, stat);
  }
  return stat;
}

/** `fs.readFileSync(file)` as bytes; throws as it does when the file cannot be read. */
export function bytesOf(file) {
  if (!held(file)) return fs.readFileSync(file);
  let bytes = sources.get(file);
  if (bytes === undefined) {
    bytes = fs.readFileSync(file);
    sources.set(file, bytes);
  }
  return bytes;
}
