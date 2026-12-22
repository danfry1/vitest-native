// The real path of an installed file, worked out once per worker (#936).
//
// Several parts of the engine need the real path of the same installed file: the require
// hooks (`asNodeResolves`), the jest-compat registry (`canonical`), the root check
// (root-spelling.mjs) and the ownership ledger. Each kept its own cache, and Node's and
// Vite's instances of one module each kept one too, so one file was realpathed several
// times in a test file.
//
// `fs.realpathSync` walks the whole path with an lstat per segment, and sibling files share
// every segment but the last. It builds its answer segment by segment, so a file that is not
// a symlink has its directory's real path plus its own name: one lstat, with the directory's
// real path held too. Anything else (a symlink, a missing file, a `node_modules` directory,
// whose parent is a project directory) is worked out by `fs.realpathSync`.
// installed-realpath-oracle.test.ts holds this to `fs.realpathSync`.
//
// Only `node_modules` paths are held, for the life of the worker: a `node_modules`
// directory and what is under it, spelled as an absolute, normalized path (so
// `node_modules/../src` is not one). Watch mode does not watch them, and Node holds the real
// path of every file it resolves for the life of the process (its CommonJS realpath cache).
// A held directory only answers for paths inside it, so never for a project path. A project
// path is realpathed on every call, as before. A failure is never held: the caller decides
// what a missing path means. When a caller finds a held answer gone (a package removed or
// reinstalled during the run), it drops that package's answers (forgetHeldPackage), and
// every lookup built on them drops its own (onForgetHeldPackage).
//
// Only a test worker holds anything, from the moment its entry turns holding on
// (holdForThisWorker: native/setup.mjs, the hot runtime's native/worker.mjs and
// jest-compat/setup.mjs). Until then, and always in the plugin's process, both lookups
// are the plain `fs` calls. The plugin's process outlives a config reload in watch mode,
// and a package reinstalled meanwhile (pnpm moves it to a new store directory) would leave
// a held real path pointing at the old one. A test worker lasts one run.
//
// The two spellings are held apart (runtime lane, "Choose the realpath spelling"):
// `nodeRealpath` keeps the spelling a path was given in, as `Module._cache` keys do, and
// `nativeRealpath` gives the long name in on-disk case, as Vite ids do.
import fs from "node:fs";
import path from "node:path";
import { nodeDispatch } from "../node-dispatch.mjs";
import { NODE_MODULES_PATH, containsPath } from "./match.mjs";

// One per worker, through the dispatcher's channel: Node's and Vite's instances of this
// module share it.
const held = nodeDispatch().channel("installed-realpath");
const nodeSpelling = (held.node ??= new Map());
const nativeSpelling = (held.native ??= new Map());

// A `node_modules` directory, or anything under one: match.mjs's rule for a file under one,
// asked of the path as a directory.
const inNodeModules = (file) => NODE_MODULES_PATH.test(file + path.sep);
const isNodeModulesPath = (file) =>
  typeof file === "string" && inNodeModules(file) && path.resolve(file) === file;

/**
 * Whether nodeRealpath and nativeRealpath hold `file`'s answer for the worker: an absolute,
 * normalized `node_modules` path. Any other path is realpathed on every call.
 */
export const isHeldPath = isNodeModulesPath;

function realpathVia(map, realpath, file) {
  let real = map.get(file);
  if (real === undefined) {
    if (!isNodeModulesPath(file)) return realpath(file);
    real = realpath(file);
    map.set(file, real);
    // A real path is its own: the next caller often asks about the answer itself.
    if (isNodeModulesPath(real)) map.set(real, real);
  }
  return real;
}

// `fs.realpathSync(file)` for a `node_modules` path, from its directory's held real path when
// the directory is a `node_modules` path too: inside `node_modules`, or the `node_modules`
// directory itself. It walks what `fs.realpathSync` walks, in the same order: the directory
// first, which fails with the same code for a missing or unreadable prefix, then an lstat of
// the same resolved path for the last segment. A symlink or a missing last segment goes to
// `fs.realpathSync`.
function fromDirectory(file) {
  const dir = path.dirname(file);
  // realpathVia passes a path it will not hold here too: `node_modules/../src` resolves `..`
  // as fs does, never from a held directory's real path. Node's spelling, as nodeRealpath's.
  if (!isNodeModulesPath(file) || !inNodeModules(dir)) return fs.realpathSync(file);
  const real = path.join(realpathVia(nodeSpelling, fromDirectory, dir), path.basename(file));
  const stats = fs.lstatSync(real, { throwIfNoEntry: false });
  if (stats !== undefined && !stats.isSymbolicLink()) return real;
  // A symlink or a missing last segment: Node's spelling, and its error, from fs itself.
  return fs.realpathSync(file);
}

/**
 * Hold answers from now on, for the rest of this worker: called by a test worker's entry,
 * never in the plugin's process. The flag is on the worker's own dispatcher (globalThis is
 * the worker thread's, or the forked process's), so it never reaches another worker or
 * the process that started it.
 */
export function holdForThisWorker() {
  held.worker = true;
}

// The directory of the package `file` is in: the one after its last `node_modules` segment
// (two for a scope), or, for a package linked from outside any `node_modules` (a store or
// workspace directory), the file's own directory.
function packageRootOf(file) {
  const parts = file.split(path.sep);
  const at = parts.lastIndexOf("node_modules");
  if (at < 0) return path.dirname(file);
  const end = at + (parts[at + 1]?.startsWith("@") ? 3 : 2);
  return end < parts.length ? parts.slice(0, end).join(path.sep) : path.dirname(file);
}

const forgetters = (held.forgetters ??= new Set());

/**
 * A caller found `file`, a real path this worker held as an answer, gone: its package was
 * removed or reinstalled during the run. Drop every held answer inside that package, in
 * both spellings, with the paths that led to one, and tell each lookup built on them
 * (onForgetHeldPackage). Every other held answer stays: a path asked again is worked out
 * afresh, as fs.realpathSync would answer it then. Nothing else drops held answers.
 */
export function forgetHeldPackage(file) {
  if (typeof file !== "string" || !path.isAbsolute(file)) return;
  const root = packageRootOf(path.resolve(file));
  const gone = (p) => typeof p === "string" && containsPath(root, p);
  for (const [key, real] of nodeSpelling) {
    if (gone(key) || gone(real)) {
      nodeSpelling.delete(key);
      nativeSpelling.delete(key);
    }
  }
  for (const [key, real] of nativeSpelling) if (gone(key) || gone(real)) nativeSpelling.delete(key);
  for (const forget of forgetters) forget(gone);
}

/**
 * Run `forget(gone)` whenever forgetHeldPackage drops a package, for a lookup that keeps
 * answers built on held ones: `gone(path)` says whether `path` is inside that package.
 */
export function onForgetHeldPackage(forget) {
  forgetters.add(forget);
}

/**
 * `fs.realpathSync(file)`, held for the worker when `file` is a `node_modules` path. Throws
 * an error with the code it throws.
 */
export function nodeRealpath(file) {
  // Node's spelling until the worker holds.
  if (held.worker !== true) return fs.realpathSync(file);
  return realpathVia(nodeSpelling, fromDirectory, file);
}

/**
 * `fs.realpathSync.native(file)`, held for the worker when `file` is a `node_modules` path.
 * Throws as it does.
 */
export function nativeRealpath(file) {
  // The OS spelling (long names, on-disk case) until the worker holds.
  if (held.worker !== true) return fs.realpathSync.native(file);
  return realpathVia(nativeSpelling, fs.realpathSync.native, file);
}
