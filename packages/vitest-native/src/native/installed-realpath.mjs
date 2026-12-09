// The real path of an installed file, worked out once per worker (#936).
//
// Several parts of the engine need the real path of the same installed file: the require
// hooks (`asNodeResolves`), the jest-compat registry (`canonical`), the root check
// (root-spelling.mjs) and the ownership ledger. Each kept its own cache, and Node's and
// Vite's instances of one module each kept one too, so one file was realpathed several
// times in a test file. Each `fs.realpathSync` walks the path with an lstat per segment.
//
// Only paths under `node_modules` are held, for the life of the worker: watch mode does
// not watch it, and Node holds the real path of every file it resolves for the life of
// the process (its CommonJS realpath cache). A project path is realpathed on every call,
// as before. A failure is never held: the caller decides what a missing path means.
//
// The two spellings are held apart (runtime lane, "Choose the realpath spelling"):
// `nodeRealpath` keeps the spelling a path was given in, as `Module._cache` keys do, and
// `nativeRealpath` gives the long name in on-disk case, as Vite ids do.
import fs from "node:fs";
import { nodeDispatch } from "../node-dispatch.mjs";
import { NODE_MODULES_PATH } from "./match.mjs";

// One per worker, through the dispatcher's channel: Node's and Vite's instances of this
// module share it.
const held = nodeDispatch().channel("installed-realpath");
const nodeSpelling = (held.node ??= new Map());
const nativeSpelling = (held.native ??= new Map());

function realpathVia(map, realpath, file) {
  if (typeof file !== "string" || !NODE_MODULES_PATH.test(file)) return realpath(file);
  let real = map.get(file);
  if (real === undefined) {
    real = realpath(file);
    map.set(file, real);
    // A real path is its own: the next caller often asks about the answer itself.
    if (NODE_MODULES_PATH.test(real)) map.set(real, real);
  }
  return real;
}

/** `fs.realpathSync(file)`, held for the worker when `file` is installed. Throws as it does. */
export function nodeRealpath(file) {
  return realpathVia(nodeSpelling, fs.realpathSync, file);
}

/** `fs.realpathSync.native(file)`, held for the worker when `file` is installed. Throws as it does. */
export function nativeRealpath(file) {
  return realpathVia(nativeSpelling, fs.realpathSync.native, file);
}
