// experimental.nodeMocks: a mock is ready before Node loads a package that reads it.
//
// Node's `require` cannot wait. A package that reads a mocked dependency while it loads
// (expo-linking reads expo-constants) failed by name when that mock's factory was async,
// or Vitest builds it only on import (an automock, a `__mocks__` file), unless the test
// imported the mocked package first (#322). `async (importOriginal) => …` is the usual way
// to write a partial mock, so this does that import for the test.
//
// Vitest loads an installed package through its module evaluator's runExternalModule,
// which is async: the last point that can wait. Before it, each mock that is not ready and
// that the package can reach through its declared dependencies is imported by Vitest's own
// runner, as the test's import of it would be: one factory run, one instance. A mock the
// package does not declare a path to is left alone, so a factory whose module nothing
// loads still does not run; if the package reaches it all the same, it fails by name.
//
// The import is given the callstack of the module that waits, which is what Vitest's
// mocker finds cycles by: a factory that imports the waiting package gets its exports so
// far instead of waiting for itself. Vitest 5.0 cannot tell such a cycle, and would hang,
// so there nothing is imported early.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodeRealpath } from "./installed-realpath.mjs";
import { packageNameOf } from "./match.mjs";

const WRAPPED = Symbol.for("vitest-native.mock-settling");

// Packages not walked through: React Native, which the engine serves from its precompiled
// registry, and build tools that Expo and Worklets declare but no app code loads. They are
// most of an Expo app's dependency tree (about 370 of `expo`'s 470 packages).
const NOT_WALKED =
  /^(?:react-native|typescript|metro|metro-.+|babel-.+|@babel\/.+|@react-native\/.+|@expo\/(?:cli|config|config-.+|metro|metro-.+))$/;

/** The manifest and real directory of `name` as required from `fromDir`, or null. */
function dependencyOf(name, fromDir) {
  for (let dir = fromDir; ; dir = path.dirname(dir)) {
    if (path.basename(dir) !== "node_modules") {
      const found = packageAt(path.join(dir, "node_modules", name));
      if (found !== null) return found;
    }
    if (path.dirname(dir) === dir) return null;
  }
}

/** Each package directory asked for, by its path as written: installed files do not change. */
const packages = new Map();
function packageAt(dir) {
  let found = packages.get(dir);
  if (found !== undefined) return found;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    found = {
      dir: nodeRealpath(dir),
      name: manifest.name,
      dependencies: Object.keys({
        ...manifest.dependencies,
        ...manifest.peerDependencies,
        ...manifest.optionalDependencies,
      }),
    };
  } catch {
    found = null; // Not installed here, or unreadable: Node looks further up.
  }
  packages.set(dir, found);
  return found;
}

/**
 * The names of the packages the one at `packageDir` can load: its own, and its declared
 * dependencies' and theirs. An npm alias counts under both of its names.
 */
const reached = new Map();
export function packagesReachedFrom(packageDir) {
  let names = reached.get(packageDir);
  if (names !== undefined) return names;
  reached.set(packageDir, (names = new Set()));
  const root = packageAt(packageDir);
  const walked = new Set();
  const queue = root === null ? [] : [root];
  for (let pkg = queue.pop(); pkg !== undefined; pkg = queue.pop()) {
    if (walked.has(pkg.dir)) continue;
    walked.add(pkg.dir);
    if (typeof pkg.name === "string") names.add(pkg.name);
    for (const name of pkg.dependencies) {
      names.add(name);
      if (NOT_WALKED.test(name)) continue;
      const dependency = dependencyOf(name, pkg.dir);
      if (dependency !== null) queue.push(dependency);
    }
  }
  return names;
}

/** The installed package directory `file` is in, or null outside node_modules. */
function installedPackageDir(file) {
  const norm = file.replace(/\\/g, "/");
  const marker = "/node_modules/";
  const at = norm.lastIndexOf(marker);
  if (at === -1) return null;
  const start = at + marker.length;
  return file.slice(0, start + packageNameOf(norm.slice(start)).length);
}

/** The path of an external module's id, which is a `file:` URL or a path. */
function fileOfId(id) {
  try {
    return id.startsWith("file:") ? fileURLToPath(id) : id.replace(/[?#].*$/, "");
  } catch {
    return null;
  }
}

/**
 * The exports of a package that waits for the mock of `mocked`: none yet. Reading one names
 * the cycle, where an empty object would put `undefined` in the mock.
 */
function notLoadedYet(id, mocked) {
  const fail = () => {
    throw new Error(
      `the mock of '${mocked}' reads ${fileOfId(id)}, which loads '${mocked}' itself and so ` +
        `waits for this mock. Read it when the mock is used, not while the mock is built.`,
    );
  };
  return new Proxy(Object.create(null), {
    // `then`: an awaited import asks whether its value is a promise.
    get: (_target, key) => (key === "then" || typeof key === "symbol" ? undefined : fail()),
    has: fail,
    ownKeys: fail,
  });
}

/** Have Vitest build each mock the external module `id` can reach and that is not ready. */
async function settleMocksFor(id, mocker, mocks) {
  const file = fileOfId(id);
  const packageDir = file === null ? null : installedPackageDir(file);
  if (packageDir === null) return;
  const runner = mocker.moduleRunner;
  let names;
  for (const mock of mocks.unready()) {
    // The module's own original, loaded for importOriginal, vi.importActual or an automock.
    if (mock.file === file || mock.file === nodeRealpath(file)) continue;
    names ??= packagesReachedFrom(packageDir);
    if (!names.has(mock.packageName)) continue;
    // Being built by what this load is part of: its original's own graph gets the original.
    if (mocker.isResolvingMock(`mock:${mock.entry.id}`)) continue;
    const waiting = runner.evaluatedModules.getModuleById(id);
    if (waiting === undefined) return;
    const callstack = [...(runner._callstacks?.get(waiting) ?? []), id];
    // What Vitest gives a factory that imports the waiting package: its exports so far.
    const soFar = waiting.exports === undefined ? notLoadedYet(id, mock.entry.raw) : undefined;
    if (soFar !== undefined) waiting.exports = soFar;
    try {
      const module = await runner.fetchModule(mock.entry.url);
      await runner.cachedRequest(mock.entry.url, module, callstack);
    } catch (error) {
      // Not this package's failure unless it loads the mock, which then reports this.
      mocks.failed(mock.entry, error);
    } finally {
      if (soFar !== undefined && waiting.exports === soFar) waiting.exports = undefined;
    }
  }
}

/**
 * Make Vitest's evaluator settle the mocks an external module can reach before it loads.
 * Idempotent. Without the methods it needs (Vitest 5.0), nothing is wrapped.
 */
export function settleMocksBeforeExternals(mocks) {
  const mocker = globalThis.__vitest_mocker__;
  const evaluator = mocker?.moduleRunner?.evaluator;
  const run = evaluator?.runExternalModule;
  if (!mocks.servesNode || typeof run !== "function" || run[WRAPPED]) return;
  if (
    typeof mocker.isResolvingMock !== "function" ||
    typeof mocker.isWaitingForFactory !== "function"
  ) {
    return;
  }
  const wrapped = async function (id) {
    if (typeof id === "string" && !(this?.stubs != null && id in this.stubs)) {
      await settleMocksFor(id, mocker, mocks);
    }
    return run.call(this, id);
  };
  // Another wrapper's mark (rntl-hooks.mjs) still holds: it is under this one.
  for (const mark of Object.getOwnPropertySymbols(run)) wrapped[mark] = run[mark];
  wrapped[WRAPPED] = true;
  evaluator.runExternalModule = wrapped;
}
