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
// runner, as the test's import of it would be: one factory run, one instance. Two kinds of
// mock are left alone. One the package does not declare a path to: its factory should not
// run for nothing. And one with a synchronous factory, which a `require` runs when it needs
// it: run early, it would read the test's variables before the test set them.
//
// A build can need the load that waits for it: a factory that imports the package, or a
// project file that does. Vitest sees such a cycle only between modules it evaluates, so
// what waits for what is recorded here, and a wait that closes a cycle is given up. The
// package then loads as it did without this, and fails by name if it reads the mock. Vitest
// 5.0 does not say which factory an import is made in, so there nothing is built early.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodeRealpath } from "./installed-realpath.mjs";
import { packageNameOf } from "./match.mjs";

const WRAPPED = Symbol.for("vitest-native.mock-settling");

// Packages not walked through: React Native and its own packages, which the engine serves
// from its precompiled registry, and build tools that Expo and Worklets declare but no app
// code loads. They are most of an Expo app's dependency tree (about 370 of `expo`'s 470).
const NOT_WALKED =
  /^(?:react-native|typescript|metro|metro-.+|babel-.+|@babel\/(?!runtime$).+|@react-native\/.+|@expo\/(?:cli|config|config-.+|metro|metro-config))$/;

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

// The mocks of a literal specifier in the code Vite served: `vi.mock("x", …)`, and whether
// what follows is an async function, something else, or options. Comments and strings are
// matched first, so that a mock written in one is passed over.
const GAP = String.raw`(?:\s|//.*|/\*[^]*?\*/)*`;
const STRING = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|` + "`(?:\\\\.|[^`\\\\])*`";
const MOCKS = new RegExp(
  String.raw`\.(?:mock|doMock)\(${GAP}(${STRING})${GAP},${GAP}(async\b|\{|[^\s])|//.*|/\*[^]*?\*/|${STRING}`,
  "g",
);

/**
 * The specifiers `code` mocks with a factory, each with whether every factory it gives that
 * specifier is written as an async function.
 */
export function factoryMocksIn(code) {
  const found = new Map();
  for (const [, specifier, factory] of code.matchAll(MOCKS)) {
    if (specifier === undefined || factory === "{" || factory === ")") continue;
    const raw = specifier.slice(1, -1);
    found.set(raw, factory === "async" && found.get(raw) !== false);
  }
  return found;
}

/** What factoryMocksIn found in each served module, by what the module runner holds for it. */
const mocksByModule = new WeakMap();
/**
 * What the runner served for the current file's modules, in the order they were first asked
 * for, by the file's mock registry: a hot worker makes one for each file, and
 * `vi.resetModules()` keeps it.
 */
const servedTo = new WeakMap();
function served(mocker) {
  const registry = mocker.getMockerRegistry();
  let modules = servedTo.get(registry);
  if (modules === undefined) servedTo.set(registry, (modules = new Set()));
  return modules;
}

/**
 * Whether the last module of this file to mock `entry`'s specifier with a factory does so
 * with an async function: a test file's mock replaces its setup file's. Vitest wraps every
 * factory in a synchronous arrow, so the factory itself cannot say, short of running it. One
 * this misses, such as a function that returns a promise, is not built early, and fails by
 * name as before.
 */
function hasAsyncFactory(entry, mocker) {
  let answer = false;
  for (const meta of served(mocker)) {
    let mocks = mocksByModule.get(meta);
    if (mocks === undefined) mocksByModule.set(meta, (mocks = factoryMocksIn(meta.code)));
    answer = mocks.get(entry.raw) ?? answer;
  }
  return answer;
}

/** Installed packages waiting for a mock: `{ id, mockId, release }`. */
const waits = new Set();
/** The modules each mock being built has asked for and not got yet, by the mock's id. */
const asked = new Map();

/**
 * Whether the module `id` cannot finish loading before `target` has: it is `target`, or
 * imports it, directly or through others that are loading too. One that has finished may
 * hold an import of `target` that it makes later, and waits for nothing.
 */
function waitsOn(modules, id, target) {
  const seen = new Set([target]);
  for (const found of seen) {
    if (found === id) return true;
    for (const importer of modules.getModuleById(found)?.importers ?? []) {
      const module = modules.getModuleById(importer);
      if (module?.promise && !module.evaluated) seen.add(importer);
    }
  }
  return false;
}

/** Whether the build of `mockId` cannot end before the package `id` has loaded. */
function needs(mocker, mockId, id) {
  const modules = mocker.moduleRunner.evaluatedModules;
  const seen = new Set([mockId]);
  for (const building of seen) {
    for (const module of asked.get(building) ?? []) {
      if (waitsOn(modules, module, id)) return true;
      for (const wait of waits) if (waitsOn(modules, module, wait.id)) seen.add(wait.mockId);
    }
    // A factory that imports another mock waits for that one's factory.
    for (const [other, pending] of mocker.pendingFactories) {
      if (pending.waiting?.has(building)) seen.add(other);
    }
  }
  return false;
}

/** Give up each wait for a mock whose build needs the package that waits. */
function releaseCycles(mocker) {
  for (const wait of waits) if (needs(mocker, wait.mockId, wait.id)) wait.release();
}

/**
 * Record the modules this file is served, and what each mock's build asks the runner for,
 * and look for cycles as that changes.
 */
function recordRequests(mocker) {
  const awaitEvaluation = mocker.awaitEvaluation;
  mocker.awaitEvaluation = function (module, request) {
    if (typeof module.meta?.code === "string") served(mocker).add(module.meta);
    const held = mocker.currentFactories().map((mockId) => {
      let modules = asked.get(mockId);
      if (modules === undefined) asked.set(mockId, (modules = []));
      modules.push(module.id);
      return [mockId, modules];
    });
    if (waits.size > 0) releaseCycles(mocker);
    const result = awaitEvaluation.call(this, module, request);
    if (held.length === 0) return result;
    return Promise.resolve(result).finally(() => {
      for (const [mockId, modules] of held) {
        modules.splice(modules.indexOf(module.id), 1);
        if (modules.length === 0 && asked.get(mockId) === modules) asked.delete(mockId);
      }
    });
  };
}

/** Have Vitest build the mock `entry` is, for the package `id`, unless that needs `id`. */
async function settle(id, entry, mocker, mocks) {
  const runner = mocker.moduleRunner;
  const wait = { id, mockId: `mock:${entry.id}`, release: undefined };
  // Asked from inside the mock's own build, whose original's graph gets the original.
  if (mocker.isResolvingMock(wait.mockId) || needs(mocker, wait.mockId, id)) return;
  const released = new Promise((resolve) => {
    wait.release = resolve;
  });
  waits.add(wait);
  const build = async () => {
    try {
      const module = await runner.fetchModule(entry.url);
      // No callstack: Vitest would take the waiting package for part of a cycle it can end
      // with the exports so far, and a package Node is to load has none, so the factory
      // would read `undefined`. releaseCycles ends it.
      await runner.cachedRequest(entry.url, module, []);
    } catch (error) {
      // Not this package's failure unless it loads the mock, which then reports this.
      mocks.failed(entry, error);
    }
  };
  try {
    await Promise.race([build(), released]);
  } finally {
    waits.delete(wait);
  }
}

/** Settle the mocks the external module `id` can reach and that a require could not get. */
async function settleMocksFor(id, mocker, mocks) {
  const file = fileOfId(id);
  const packageDir = file === null ? null : installedPackageDir(file);
  if (packageDir === null) return;
  let names;
  for (const mock of mocks.unready()) {
    // The module's own original, loaded for importOriginal, vi.importActual or an automock.
    if (mock.file === file || mock.file === nodeRealpath(file)) continue;
    names ??= packagesReachedFrom(packageDir);
    if (!names.has(mock.packageName)) continue;
    // A require runs a synchronous factory when it needs it.
    const { entry } = mock;
    if (entry.type === "manual" && !hasAsyncFactory(entry, mocker)) continue;
    await settle(id, entry, mocker, mocks);
  }
}

/**
 * Make Vitest's evaluator settle the mocks an external module can reach before it loads.
 * Idempotent. Without the mocker methods it needs (Vitest 5.0), nothing is changed.
 */
export function settleMocksBeforeExternals(mocks) {
  const mocker = globalThis.__vitest_mocker__;
  const evaluator = mocker?.moduleRunner?.evaluator;
  const run = evaluator?.runExternalModule;
  if (!mocks.servesNode || typeof run !== "function" || run[WRAPPED]) return;
  const found = ["awaitEvaluation", "currentFactories", "isResolvingMock"].every(
    (method) => typeof mocker[method] === "function",
  );
  if (!found || !(mocker.pendingFactories instanceof Map)) return;
  recordRequests(mocker);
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
