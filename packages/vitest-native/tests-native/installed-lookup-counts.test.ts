/**
 * The engine's own lookups of installed paths, by count, while a test file loads a
 * library graph (#936). Several parts of the engine ask about the same installed file
 * (the require hooks, the jest-compat registry, the root check, the ownership ledger),
 * and Node's and Vite's instances of one module each ask too. Under per-file isolation
 * each test file runs in a new worker, so every repeat happens inside one test file.
 *
 * Node's own `toRealPath` calls are not counted: Node passes its process-wide realpath
 * cache with each of them, and answers from it.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import { afterEach, expect, it } from "vitest";

const INSTALLED = /[\\/]node_modules[\\/]/;
type Realpath = typeof fs.realpathSync;

function countRealpaths() {
  const js = fs.realpathSync;
  const native = js.native;
  const calls = { js: new Map<string, number>(), native: new Map<string, number>() };
  const count = (map: Map<string, number>, file: unknown) => {
    if (typeof file === "string" && INSTALLED.test(file)) map.set(file, (map.get(file) ?? 0) + 1);
  };
  const wrapped = function (this: unknown, ...args: Parameters<Realpath>) {
    // The engine's calls pass no options. Node's own pass its realpath cache.
    if (args.length === 1) count(calls.js, args[0]);
    return js.apply(this, args);
  } as Realpath;
  wrapped.native = function (this: unknown, ...args: Parameters<Realpath["native"]>) {
    count(calls.native, args[0]);
    return native.apply(this, args);
  } as Realpath["native"];
  fs.realpathSync = wrapped;
  restore = () => {
    fs.realpathSync = js;
  };
  return calls;
}
let restore = () => {};
afterEach(() => restore());

const most = (map: Map<string, number>) =>
  [...map].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);

it("realpaths each installed path at most once per spelling while a library graph loads", () => {
  const calls = countRealpaths();
  const require = createRequire(import.meta.url);
  require("react-native-svg");
  require("react-native-safe-area-context");
  require("react-native-screens");
  require("@shopify/flash-list");
  restore();
  // The check is only as good as what it saw.
  expect(calls.js.size + calls.native.size).toBeGreaterThan(20);
  expect(most(calls.js)).toEqual([]);
  expect(most(calls.native)).toEqual([]);
});
