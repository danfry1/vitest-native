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
// project file that does. What a build starts itself cannot wait for the package unless it
// asks for something started before it, so the first time it does, the wait for that mock is
// given up. That is more often than there is a cycle. The package then loads as it did
// without this, and fails by name if it reads the mock. Vitest 5.0 does not say which mock's
// build an import is made in, so there nothing is built early. Only what is asked of Vitest's
// runner is seen: a factory that awaits a promise made elsewhere, of an import of the
// package, still waits for ever.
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
// what follows is an async function, something else, or options. Comments, strings and
// regular expressions are matched first, so that a mock written in one is passed over. Each
// comment matches in one way only, or a long one would take exponential time.
const COMMENT = String.raw`//[^\n]*(?:\n|$)|/\*(?:[^*]|\*(?!/))*\*/`;
const GAP = String.raw`(?:\s|${COMMENT})*`;
const STRING = String.raw`"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|` + "`(?:\\\\[^]|[^`\\\\])*`";
// Where a value starts: elsewhere a slash divides.
const REGEXP = String.raw`(?<=(?:[(,=:[!&|?{};]|=>|\breturn)\s*)/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+/`;
const MOCKS = new RegExp(
  String.raw`\.(?:mock|doMock)\(${GAP}(${STRING})${GAP},${GAP}(async\b|\{|[^\s])|${COMMENT}|${STRING}|${REGEXP}`,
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

/** Installed packages waiting for a mock to be built: `{ mockId, release }`. */
const waits = new Set();
/**
 * The mocks whose build asked for something already under way outside it, each with the
 * build (Vitest's record of it) that did.
 */
const entangled = new Map();
/** The builds each module started loading in, as Vitest keeps them (`buildsNow`). */
const startedIn = new WeakMap();

/**
 * The mock builds the current async context is part of, outermost first. One object for each
 * build: a mock registered again while it is built has two under one id.
 */
const buildsNow = (mocker) => mocker.factoryContexts.getStore() ?? [];

/** The builds of `mockIds` now wait for what they did not start: nothing may wait for them. */
function entangle(mocker, mockIds) {
  for (const mockId of mockIds) {
    const build = mocker.pendingFactories.get(mockId);
    if (build !== undefined) entangled.set(mockId, build);
  }
  for (const wait of waits) if (mockIds.includes(wait.mockId)) wait.release();
}

/**
 * Record the modules this file is served, and the modules and automocks that fail. Give up
 * waiting for a mock once its build asks for a module or a mock already under way that it
 * did not start. Vitest calls its wait listeners, in the asking build's context, when a mock
 * being built is asked for.
 */
function recordRequests(mocker, failedModules) {
  const awaitEvaluation = mocker.awaitEvaluation;
  mocker.waitListeners.add(() => entangle(mocker, mocker.currentFactories()));
  mocker.awaitEvaluation = function (module, request) {
    if (typeof module.meta?.code === "string") served(mocker).add(module.meta);
    const builds = buildsNow(mocker);
    if (!module.promise) {
      startedIn.set(module, builds);
      const result = awaitEvaluation.call(this, module, request);
      // Vite marks a module that threw as evaluated, with the exports it had by then. A load
      // that ends after the module was reset and loaded again says nothing about the new one.
      const load = module.promise;
      const isCurrent = () => module.promise === load;
      if (load) recordOutcome(load, module, isCurrent, failedModules);
      return result;
    }
    if (!module.evaluated && builds.length > 0) {
      const own = startedIn.get(module) ?? [];
      const others = builds.filter((build) => !own.includes(build));
      entangle(
        mocker,
        others.map((build) => build.mockId),
      );
    }
    return awaitEvaluation.call(this, module, request);
  };
  // An automock can also fail once its original has loaded: Vitest copies the exports one by
  // one, and a getter among them may throw. The copies made by then stay on its module.
  const resolveMockOnce = mocker.resolveMockOnce;
  mocker.resolveMockOnce = function (mockId, callstack, resolve) {
    const moduleNow = () => mocker.moduleRunner.evaluatedModules.getModuleById(mockId);
    return resolveMockOnce.call(this, mockId, callstack, () => {
      const before = moduleNow()?.mockedExports;
      const build = resolve();
      const module = moduleNow();
      const copies = module?.mockedExports;
      if (copies !== undefined && copies !== before) {
        recordOutcome(build, module, () => module.mockedExports === copies, failedModules);
      }
      return build;
    });
  };
}

/** Keep in `failedModules` whether `work` on `module` failed, if it is current when it ends. */
function recordOutcome(work, module, isCurrent, failedModules) {
  work.then(
    () => isCurrent() && failedModules.delete(module),
    (error) => isCurrent() && failedModules.set(module, error),
  );
}

/** Have Vitest build the mock `entry` is, unless its build may need the package waiting. */
async function settle(entry, mocker, mocks) {
  const runner = mocker.moduleRunner;
  const mockId = `mock:${entry.id}`;
  let redirect = null;
  if (entry.type === "redirect") {
    try {
      redirect = await runner.fetchModule(entry.redirect);
    } catch (error) {
      // Such as a syntax error in the file: this package's failure only if it loads the mock.
      mocks.failed(entry, error);
      return;
    }
  }
  // From here to where the wait is recorded nothing is awaited, or a build could become
  // entangled in between, unseen.
  // Asked from inside the mock's own build, whose original's graph gets the original.
  if (mocker.isResolvingMock(mockId)) return;
  const building = mocker.pendingFactories.get(mockId);
  if (building !== undefined && entangled.get(mockId) === building) return;
  // A `__mocks__` file is a module like any other to Vitest, so it can be loading without a
  // record of who asked for what. It may need this package.
  if (redirect?.promise && !redirect.evaluated && building === undefined) return;
  const build = async () => {
    try {
      // No callstack: Vitest would take the waiting package for part of a cycle it can end
      // with the exports so far, and a package Node is to load has none, so the factory
      // would read `undefined`.
      if (redirect !== null) {
        // Recorded as a build, so that what it asks for is known to be asked for by this mock.
        await mocker.resolveMockOnce(mockId, [], () =>
          runner.cachedRequest(entry.redirect, redirect, [], undefined, true),
        );
      } else {
        await runner.cachedRequest(entry.url, await runner.fetchModule(entry.url), []);
      }
    } catch (error) {
      // As above.
      mocks.failed(entry, error);
    }
  };
  const wait = { mockId, release: undefined };
  const released = new Promise((resolve) => {
    wait.release = resolve;
  });
  waits.add(wait);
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
    await settle(entry, mocker, mocks);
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
  const found = ["awaitEvaluation", "currentFactories", "isResolvingMock", "resolveMockOnce"].every(
    (method) => typeof mocker[method] === "function",
  );
  if (!found || !(mocker.pendingFactories instanceof Map)) return;
  if (!(mocker.waitListeners instanceof Set)) return;
  if (typeof mocker.factoryContexts?.getStore !== "function") return;
  recordRequests(mocker, mocks.failedModules);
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
