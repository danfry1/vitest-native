// Native-engine setup file (injected into test.setupFiles by the plugin). Installs
// globals, registers the ESM loader hook, installs the CJS require hooks, and
// builds any third-party preset mocks the project uses.
import { createRequire, registerHooks } from "node:module";
import * as nativeLoader from "./loader.mjs";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, test, vi } from "vitest";
import { installGlobals, installErrorUtils, installExpoRuntime } from "./globals.mjs";
import { installRequireHooks } from "./hooks.mjs";
import { installRntlJest } from "./rntl-hooks.mjs";
import { installRegistry } from "./registry.mjs";
import * as presetFactories from "../presets.mjs";
import { animatedMatchers } from "../matchers.mjs";
import {
  captureMatchers,
  keepResidentMatchers,
  matcherDifference,
  restoreMatchers,
} from "./expect-matchers.mjs";
import { isRuntimeResidentFile } from "./ownership.mjs";
import { VitestNativeError } from "../errors.mjs";
import {
  CONTEXT_ENV,
  activeLibraryRegistry,
  activeRegistry,
  assertBootContext,
  requireProjectContext,
} from "../context.mjs";
import { importPresetModule, presetModulePaths } from "../preset-modules.mjs";
import { presetFactoryContext } from "../preset-react.mjs";
import { installNitroProxy } from "./nitro.mjs";
import { createExpoNativeModuleResolver } from "./expo-native-modules.mjs";
import { beginTestFile, installLibraryJest, libraryJestFor } from "./library-jest.mjs";
import {
  GESTURE_HANDLER_SETUP,
  registerGestureHandlerButtons,
} from "./gesture-handler-buttons.mjs";
import { cacheRootFor } from "./transform.mjs";
import { installKnownNativeModules } from "./native-modules.mjs";
import { OWNERSHIP_META_KEY, installOwnershipLedger } from "./ownership-ledger.mjs";
import { installRntlAutoCleanup } from "../rntl-support.mjs";
import { registerVirtualTextHost } from "./rntl-text-host.mjs";
import { shareProjectModules } from "../jest-compat/node-registry.mjs";
import { holdForThisWorker } from "./installed-realpath.mjs";

// Non-enumerable key on the preset container: the mocks built so far in this file.
const PRESETS_BUILT = Symbol.for("vitest-native.presets-built");

const runContext = requireProjectContext();
// Under the hot runtime, does an ES module a file imports run again for the next one? On
// by default (installLoaderHooks below); VITEST_NATIVE_HOT_ESM_GEN=0 opts out too.
const esmGenerations =
  runContext.hotEsmGeneration !== false && process.env.VITEST_NATIVE_HOT_ESM_GEN !== "0";

// Hot runtime: the worker resets state left by the PREVIOUS file at the file
// boundary (runner onBeforeCollect), before any setup file — including the user's,
// which Vitest runs ahead of this one. This file only contributes the Vitest-owned
// manifest entry, which needs this module's `vi`. A no-op outside the hot runtime.
if (globalThis.__vitest_native_hot_reset) {
  // Setup re-evaluates per file, but registration is idempotent: the first
  // closure owns the worker-lifetime baseline and the manifest names any
  // restoration failure. Fake timers are the critical case — leaking them into
  // the next file breaks React rendering before an app assertion can explain it.
  globalThis.__vitest_native_register_state?.({
    id: "vitest-runtime",
    // Vitest must uninstall fake timers before descriptor restoration: its
    // uninstall owns Date and deletes it if another entry restores Date first.
    restoreOrder: -200,
    capture: () => null,
    restore: () => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    },
    verify: () => {
      if (vi.isFakeTimers()) {
        throw new VitestNativeError("HOT_STATE_RESTORE_FAILED", "fake timers remain enabled");
      }
    },
  });
  // Matchers and equality testers a test file adds to `expect` (#808): see
  // native/expect-matchers.mjs. Captured when this first registers, so after the first
  // file's own setup files, which every later file runs again. Not without ESM
  // generations: an ES module then runs once per worker, and the matchers one adds when
  // it is imported would be gone from the second file on.
  if (esmGenerations) {
    globalThis.__vitest_native_register_state?.({
      id: "vitest.expect-matchers",
      capture: () => {
        const snapshot = captureMatchers(expect);
        keepResidentMatchers(snapshot, isRuntimeResidentFile);
        return snapshot;
      },
      restore: (snapshot) => restoreMatchers(snapshot),
      verify: (snapshot) => {
        const difference = matcherDifference(snapshot);
        if (difference) throw new VitestNativeError("HOT_STATE_RESTORE_FAILED", difference);
      },
    });
  }
  // RNTL's per-file hooks (cleanup, act environment) for a resident RNTL are
  // registered by the worker when a file imports it: see native/rntl-hooks.mjs. Do
  // NOT import or require RNTL here instead — a load from setup in the first file
  // creates the evaluation-order hazard that corrupted rendering (Rocket.Chat).
}

// A test worker: real paths under node_modules are held from here (installed-realpath.mjs).
holdForThisWorker();
// Under the hot runtime a worker serves many files, all from the project it booted for.
assertBootContext();
const projectRoot = runContext.projectRoot;
const diagnostics = runContext.diagnostics;
const platform = runContext.platform;
const reactNativeVersion = runContext.reactNativeVersion || "0.0.0";
// Extra node_modules packages to transform (from the plugin's `transform` option).
const transformPkgs = runContext.transform ?? [];
// Asset extensions the Node require hook loads as Metro asset modules (matches the Vite graph).
const assetExts = runContext.assetExts ?? [];
const sourceExts = runContext.sourceExts ?? ["js", "jsx", "json", "ts", "tsx"];

// --- Third-party preset mocks ---
//
// Native-runtime libraries (Reanimated's worklets, gesture-handler natives, …)
// cannot execute in Node, so the native engine shadows them with the same
// self-contained mocks the mock engine uses. The plugin resolves which presets
// are active (sync, from installed packages) and passes their names here.
//
// Redirection happens in three places that must agree:
//   1. the Vite plugin's resolveId/load (the app/test graph's direct imports),
//   2. the ESM loader hook (bare imports reaching Node, incl. nested inside
//      externalized third-party libs),
//   3. the CJS require hook (nested require() from externalized libs).
// All three read the mock object from globalThis.__vitest_native_preset_mocks
// (populated below). (2) and (3) close the gap where a third-party library pulls
// in a preset package itself — those requests never reach Vite.
const presetNames = runContext.presetNames ?? [];
// Per-preset config (preset name → JSON config), e.g. navigation route params.
// Presets are rebuilt here from their name, so any factory options come via the context.
// Copied: the context is frozen, and a preset factory owns what it is given.
const presetConfig = structuredClone(runContext.presetConfig ?? {});

// Discover preset module (package) names + their export lists WITHOUT building the
// mocks yet — building can lazily touch react-native, so the require hooks must be
// installed first. The plugin read the export lists while resolving its config and
// passes them here, with null for a module whose package is not installed (not
// shadowed). A module with exportsFor (skia) reads its own by parsing the installed
// package with Vite, which this worker must not repeat: it would load Vite into
// every test file's worker.
const providedPresetExports = runContext.presetExports ?? {};
const presetDefs = []; // [{ pkg, mod, presetName }]
const presetExports = {}; // pkg -> string[] (named exports, for the ESM loader)
const presetPreparations = [];
/** Records a preset's shadowed modules, and starts its preparation. */
function adopt(preset) {
  let shadows = false;
  for (const [pkg, mod] of Object.entries(preset.modules)) {
    const provided = providedPresetExports[pkg];
    if (provided === null) continue;
    if (provided === undefined && typeof mod.exportsFor === "function") {
      throw new VitestNativeError(
        "PRESET_UNAVAILABLE",
        `the ${preset.name} preset reads the named exports of '${pkg}' from the ` +
          `installed package, and the plugin passed none for this project. The plugin ` +
          `sets them (the context's presetExports) for each project it configures.`,
      );
    }
    shadows = true;
    presetDefs.push({ pkg, mod, presetName: preset.name });
    presetExports[pkg] = provided ?? mod.exports ?? [];
  }
  if (shadows && typeof preset.prepare === "function") presetPreparations.push(preset.prepare());
}
// vitest-native's presets, rebuilt by name.
for (const name of presetNames) {
  const factory = presetFactories[name];
  if (typeof factory === "function") adopt(factory(presetConfig[name]));
}
// Preset modules of the project's own (presets: ['./path']) are imported once the
// require hooks below exist, so a module that imports react-native at its top level
// loads. The ESM loader takes its export lists before then, from the plugin's.
const presetModuleFiles = presetModulePaths();
if (presetModuleFiles.length > 0) {
  for (const [pkg, names] of Object.entries(providedPresetExports)) {
    if (names !== null && !(pkg in presetExports)) presetExports[pkg] = names;
  }
}
// A preset's async preparation (the skia preset loads CanvasKit) completes before any
// test file imports, so its mock can be built synchronously on first use. The promise
// is published under the same name as the mock engine's (setup.ts).
globalThis.__vitest_native_presets_ready = Promise.all(presetPreparations);
await globalThis.__vitest_native_presets_ready;

// Preset-shadowed packages join the Node-side transform set. Their bare and
// subpath imports are redirected to the preset mock before any file loads, so the
// only real files reachable from them are the deliberately exempted pass-throughs
// (package.json subpaths, assets, and Node-safe utility entries such as `mock`,
// `plugin`, `jest-utils`). Some of those ship Metro-only source —
// react-native-worklets' lib/module/mock.js mixes ESM `import` with
// `module.exports`, which served as published throws "module is not defined in
// ES module scope" or, on Node 24 (whose global `module` is the Module
// constructor), loads SILENTLY with empty exports —
// and the preset shadow is exactly what keeps such packages OUT of the detected
// ecosystem list, so nothing else will ever compile them. Membership here only
// makes their files eligible: needsTransform still gates every compile, so a
// pass-through Node can already run is served untouched.
const nodeTransformPkgs = [...new Set([...transformPkgs, ...Object.keys(presetExports)])];

// Before anything else loads through Node: the guard records every evaluation from here
// on, on both sides (docs/ownership-guard.md). Once per worker; the hot worker installs
// it at boot instead.
const ownershipLedger = installOwnershipLedger({ projectRoot });
// Every dual evaluation this file caused, once its tests are done: one a library
// swallowed (`try { require(x) } catch {}` turns the error into "x is missing") still
// fails the file in error mode, and the reporter prints them all at the end of the run
// whatever the reporter or `silent` setting (ownership-reporter in plugin.ts).
const ownershipStart = ownershipLedger.conflicts.length;
// No declared parameters: Vitest 5 parses a hook's first parameter as a fixture
// pattern and passes the file suite second, Vitest 4 passes it first.
afterAll(function () {
  // oxlint-disable-next-line prefer-rest-params -- a rest parameter is parsed as a fixture too
  const file = [...arguments].find((arg) => arg && typeof arg === "object" && "tasks" in arg);
  const found = ownershipLedger.conflicts.slice(ownershipStart);
  if (file && typeof file === "object") {
    file.meta ??= {};
    file.meta[OWNERSHIP_META_KEY] = {
      mode: ownershipLedger.mode,
      conflicts: found.map(({ file: f, first, second, route, cause, via }) => ({
        file: f,
        first,
        second,
        route,
        cause,
        via,
      })),
      allowUsed: [...ownershipLedger.allowUsed],
    };
  }
  if (ownershipLedger.mode === "error" && found.length > 0) {
    throw new VitestNativeError(
      "SOURCE_EVALUATED_TWICE",
      `${found.length} file(s) were evaluated by both Node and Vite during this test file ` +
        `(ownership: 'error'), including any whose error a try/catch swallowed:\n` +
        found.map((c) => c.message).join("\n\n"),
    );
  }
});
installGlobals({ projectRoot, platform });
// Before React Native loads: its lookups ask the boundary which modules exist.
installKnownNativeModules(projectRoot);
// RNTL 13+ auto-registers matchers through the global expect when imported.
// Expose Vitest's expect only when the consumer has not enabled globals.
if (typeof globalThis.expect === "undefined") {
  Object.defineProperty(globalThis, "expect", {
    configurable: true,
    enumerable: false,
    value: expect,
    writable: true,
  });
}
// RNTL registers its afterEach cleanup only through a global afterEach; without
// test.globals, register it here (see rntl-support.mjs). When files share a worker
// (the hot runtime, or `isolate: false`) RNTL stays in Node's module cache across
// files, so the cache cannot say whether this file loaded it: rntl-hooks.mjs and the
// require hook (hooks.mjs) report each load instead.
installRntlAutoCleanup(afterEach, {
  trackImports:
    Boolean(globalThis.__vitest_native_hot_reset) ||
    globalThis.__vitest_worker__?.config?.isolate === false,
});
// Install the loader hooks once per WORKER, not per file: under the hot runtime this setup
// file re-evaluates per test file in a persistent worker, and re-registering
// would stack a new loader-hook layer on every file. (installGlobals and
// installRequireHooks are internally guarded the same way.)
/**
 * Install the ESM loader hooks (loader.mjs) on this thread with `module.registerHooks()`,
 * which runs them synchronously beside the require hooks. Every supported Node has
 * reliable in-thread hooks (engines.node starts at 22.22.3 and 24.12 for that reason).
 *
 * In-thread hooks also run for `require()`. CommonJS is already handled by the require
 * hooks (hooks.mjs), so those calls go straight to Node's default resolution.
 */
function installLoaderHooks(data) {
  if (typeof registerHooks !== "function") {
    // A runtime that reports a supported Node version without Node's in-thread hooks
    // (Bun reports Node 26) cannot run the native engine's loader.
    throw new VitestNativeError(
      "UNSUPPORTED_NODE",
      `This runtime reports Node ${process.versions.node} but has no \`module.registerHooks\`, ` +
        `which the native engine's loader needs. Run Vitest with Node 22.22.3 or later on Node 22, ` +
        `24.12.0 or later on Node 24, or Node 26 and later.`,
    );
  }
  nativeLoader.initialize({
    ...data,
    inThread: true,
    hotGeneration: globalThis.__vitest_native_hot_generation,
  });
  const fromRequire = nativeLoader.isRequireContext;
  registerHooks({
    resolve: (specifier, context, nextResolve) =>
      fromRequire(context)
        ? nextResolve(specifier, context)
        : nativeLoader.resolveSync(specifier, context, nextResolve),
    load: (url, context, nextLoad) =>
      fromRequire(context) ? nextLoad(url, context) : nativeLoader.loadSync(url, context, nextLoad),
  });
}

if (!globalThis.__vitest_native_loader_registered) {
  globalThis.__vitest_native_loader_registered = true;
  // Hot ESM generation (see loader.mjs): closes the hot runtime's one measured
  // correctness hole, where a package a test file `import`s keeps its module state
  // for the whole run because Node's ESM registry cannot be invalidated. Only
  // meaningful under the hot runtime — `__vitest_native_hot_reset` is installed by
  // the hot worker before this setup file runs, and nothing bumps the counter
  // otherwise. Set VITEST_NATIVE_HOT_ESM_GEN=0 to opt out (and to mutation-test the
  // isolation gate that covers this).
  if (globalThis.__vitest_native_hot_reset && esmGenerations) {
    // The hot-generation channel: the counter, and what the in-thread loader adds to
    // it for its generation facades (loader.mjs initialize).
    const counter = new Int32Array(new SharedArrayBuffer(4));
    counter[0] = 1;
    globalThis.__vitest_native_hot_generation = { counter };
  }
  installLoaderHooks({
    projectRoot,
    platform,
    reactNativeVersion,
    transformPkgs: nodeTransformPkgs,
    presetExports,
    assetExts,
    sourceExts: runContext.sourceExts,
    context: process.env[CONTEXT_ENV],
    hotGenerationBuffer: globalThis.__vitest_native_hot_generation?.counter.buffer,
  });
}
// Serve React Native from the precompiled registry when the plugin produced one
// (see registry.mjs), or when the one it is compiling in the background has landed
// (activeRegistry). Installed BEFORE the require hooks so their preset-mock
// redirect wraps this one and keeps precedence. Any module the registry cannot
// serve — a computed require, a package in `transform` — falls through to the
// hooks below, so this is purely a faster path to the same modules.
// A registry still compiling in the background (activeRegistry) has no library registry
// yet, unless a hand-off names the one built beside it (activeLibraryRegistry).
const registryFile = activeRegistry(runContext);
if (registryFile) {
  const installed = installRegistry(
    registryFile,
    projectRoot,
    sourceExts,
    activeLibraryRegistry(runContext),
  );
  if (diagnostics) {
    console.log(
      `[vitest-native] (native) precompiled RN registry ${installed ? "installed" : "unavailable; using per-file module loading"}`,
    );
  }
}
// The NitroModules boundary's install() calls this (see nitro.mjs).
globalThis.__vitest_native_install_nitro = () => installNitroProxy(projectRoot);
const nodeCompiles = installRequireHooks(
  projectRoot,
  nodeTransformPkgs,
  platform,
  reactNativeVersion,
  assetExts,
  sourceExts,
);
// After the hooks: the polyfill is Flow-typed and compiled by them (see globals.mjs).
installErrorUtils(projectRoot);
// Before any test or user setup file imports RNTL: its fake-timer support reads a
// `jest` of its own (see rntl-hooks.mjs).
installRntlJest(vi);
// Libraries' own test support (their jestSetup and mock files) runs with a `jest` of
// its own, with Jest's module-registry semantics (library-jest.mjs).
installLibraryJest(vi, { expect, describe, it, test, beforeEach, afterEach, beforeAll, afterAll });
// Each test file keeps only what a still-loaded library support module registered,
// under every pool: the hot runtime and `isolate: false` reuse a worker.
beginTestFile();
// The setup files of libraries that run as themselves (LIBRARY_SETUP_FILES in
// preset-map.ts), ahead of the project's, as a Jest suite lists them. Run afresh for
// every test file, so each file's mocks are new ones, as under Jest.
for (const request of runContext.librarySetupFiles ?? []) {
  const load = createRequire(path.join(projectRoot, "package.json"));
  // Not installed in this project: nothing to run.
  const file = resolvedOrNull(load, request);
  if (file === null) continue;
  delete load.cache[file];
  load(request);
  // What the package's own setup leaves real and a test cannot press: Gesture Handler
  // 3's button host (gesture-handler-buttons.mjs), registered as if from its jestSetup.js.
  if (request === GESTURE_HANDLER_SETUP) {
    registerGestureHandlerButtons(libraryJestFor(vi, file));
  }
}
// Through Vitest, so a TypeScript preset module loads. Its export lists already
// reached the ESM loader from the plugin; a module the plugin did not read would be
// served by the real package there.
for (const file of presetModuleFiles) {
  const preset = await importPresetModule(vi, file);
  const unread = Object.keys(preset.modules).filter((pkg) => !(pkg in providedPresetExports));
  if (unread.length > 0) {
    throw new VitestNativeError(
      "PRESET_UNAVAILABLE",
      `the preset module ${file} shadows ${unread.join(", ")}, which the plugin did not ` +
        `read while resolving its config (the context's presetExports). The plugin reads ` +
        `preset modules once, when the run starts: restart it after changing one.`,
    );
  }
  adopt(preset);
}
// The preset modules' preparations join the built-in presets' (above).
globalThis.__vitest_native_presets_ready = Promise.all(presetPreparations);
await globalThis.__vitest_native_presets_ready;

// Preset mocks are built on first use in each file, not up front. A project with
// twenty auto-detected presets otherwise builds ~900 vi.fn() mocks for every test
// file, most of which never import those packages — and Vitest keeps every vi.fn()
// it has ever created (for clearAllMocks), so under worker reuse each file's unused
// mocks stayed reachable for the rest of the run. Accessors are redefined for every
// file, so each file still gets its own fresh mock the moment it needs one.
const g = globalThis;
g.__vitest_native_preset_mocks = g.__vitest_native_preset_mocks || Object.create(null);
const builtPresetMocks = new Map();
Object.defineProperty(g.__vitest_native_preset_mocks, PRESETS_BUILT, {
  configurable: true,
  enumerable: false,
  writable: true,
  value: builtPresetMocks,
});
for (const { pkg, mod, presetName } of presetDefs) {
  Object.defineProperty(g.__vitest_native_preset_mocks, pkg, {
    configurable: true,
    enumerable: true,
    get() {
      if (!builtPresetMocks.has(pkg)) {
        builtPresetMocks.set(
          pkg,
          mod.factory(presetFactoryContext(pkg, projectRoot, { check: true })),
        );
        if (diagnostics) {
          console.log(`[vitest-native] (native) built preset mock: ${pkg} (${presetName})`);
        }
      }
      return builtPresetMocks.get(pkg);
    },
    set(value) {
      builtPresetMocks.set(pkg, value);
    },
  });
}

// --- Shared test-helper control surface ---
//
// Helpers should manipulate the real RN modules where that is coherent. Platform
// cannot be switched after module resolution: Platform.ios/Platform.android and
// every platform-specific import have already been selected, so setPlatform()
// reports a clear configuration error instead of creating a split-brain graph.
const req = createRequire(path.join(projectRoot, "package.json"));
const RN = req("react-native");
// How each Expo native module answers (expo-native-modules.mjs), read by
// globalThis.expo.modules as a module is first required.
g.__vitest_native_expo_modules = createExpoNativeModuleResolver({
  projectRoot,
  cacheDir: () => cacheRootFor(projectRoot),
  mockFn: (implementation) => vi.fn(implementation),
});
// Before the project's setup files run, as jest-expo does (see globals.mjs).
installExpoRuntime(projectRoot, nodeCompiles);
const initialDimensions = {
  window: { ...RN.Dimensions.get("window") },
  screen: { ...RN.Dimensions.get("screen") },
};
const initialColorScheme = RN.Appearance.getColorScheme?.() ?? "light";

function emitColorScheme(colorScheme) {
  RN.Appearance.setColorScheme?.(colorScheme);
  RN.DeviceEventEmitter.emit?.("appearanceChanged", { colorScheme });
}

g.__vitest_native_control = {
  engine: "native",
  setPlatform() {
    throw new VitestNativeError(
      "WRONG_ENGINE_FOR_HELPER",
      `setPlatform() is only available with engine:'mock'. ` +
        `The native engine selects platform files when the module graph loads. ` +
        `Use reactNative({ platform: 'ios' | 'android' }) or separate Vitest projects.`,
    );
  },
  setDimensions(dims) {
    const next = { ...RN.Dimensions.get("window"), ...dims };
    RN.Dimensions.set({ window: next, screen: next });
  },
  setColorScheme(colorScheme) {
    emitColorScheme(colorScheme ?? "light");
  },
  mockNativeModule(name, implementation) {
    g.__vitest_native_module_mocks[name] = implementation;
  },
  resetAllMocks() {
    RN.Dimensions.set({
      window: { ...initialDimensions.window },
      screen: { ...initialDimensions.screen },
    });
    emitColorScheme(initialColorScheme);
    for (const name of Object.keys(g.__vitest_native_module_mocks)) {
      delete g.__vitest_native_module_mocks[name];
    }
    // Only mocks this file actually built; resetting must not build the rest.
    for (const presetMock of builtPresetMocks.values()) {
      presetMock?._reset?.();
      presetMock?._resetStore?.();
    }
    vi.clearAllMocks();
  },
};

// A library's own mock whose module body sets up globals of the test environment
// (worklets' sets requestAnimationFrame) is built now, as a Jest suite installs it in
// its setup, and after the control above, which tells it this is the native engine.
// Built later, inside a test that installed fake timers, it would replace the faked
// requestAnimationFrame while the faked cancelAnimationFrame stays.
for (const { pkg, mod } of presetDefs) {
  if (mod[Symbol.for("vitest-native.preset-built-at-setup")] === true) {
    void g.__vitest_native_preset_mocks[pkg];
  }
}

// --- RNTL built-in matchers (toBeOnTheScreen, toBeDisabled, toHaveStyle, …) ---
// The mock engine's setup registers these; the native engine must too, or
// `engine:'native'` users have no jest-native/RNTL matchers (and a jest-compat
// migration is worse off — jestCompatAliases no-ops its extend-expect on the
// promise that vitest-native registers them). Caught by the differential cross-check.
try {
  let matchers = null;
  let lastError;
  for (const moduleId of [
    "@testing-library/react-native/matchers",
    "@testing-library/react-native/build/matchers",
    "@testing-library/react-native/dist/matchers",
  ]) {
    try {
      matchers = req(moduleId);
      break;
    } catch (error) {
      lastError = error;
    }
  }
  if (!matchers) throw lastError;
  const fns = {};
  for (const [k, v] of Object.entries(matchers || {})) {
    if (typeof v === "function" && k !== "__esModule") fns[k] = v;
  }
  if (Object.keys(fns).length > 0) {
    expect.extend(fns);
    if (diagnostics) {
      console.log(`[vitest-native] (native) registered ${Object.keys(fns).length} RNTL matchers`);
    }
  }
} catch (e) {
  if (diagnostics) {
    console.log(`[vitest-native] (native) could not load RNTL matchers: ${e?.message}`);
  }
}

// --- RNTL: register RCTVirtualText as a text host ---
// Real RN renders a NESTED <Text> as the host "RCTVirtualText", which RNTL's text
// hosts omit. On RNTL 14 that makes a nested <Text> throw "Text strings must be
// rendered within a <Text> component"; on RNTL 13 the inner text is not a text
// element, so getByText cannot find it. rntl-text-host.mjs explains both and patches
// whichever shape the installed RNTL has (dist/ is 14, build/ is 13).
//
// Requiring the module here adds no evaluation-order hazard (see the hot-reset
// block): on 13 and 14 it is a leaf. `req` is the project-root require the matchers
// use, so both patch the same RNTL copy.
try {
  let registered = null;
  let lastError;
  for (const moduleId of [
    "@testing-library/react-native/dist/helpers/host-component-names",
    "@testing-library/react-native/build/helpers/host-component-names",
  ]) {
    let hostComponentNames;
    try {
      hostComponentNames = req(moduleId);
    } catch (error) {
      lastError = error;
      continue;
    }
    registered = registerVirtualTextHost(hostComponentNames);
    if (registered) break;
  }
  if (!registered && diagnostics) {
    const reason =
      lastError?.message ?? "host-component-names has neither HOST_TEXT_NAMES nor isHostText";
    console.log(`[vitest-native] (native) could not register RCTVirtualText text host: ${reason}`);
  }
} catch (e) {
  if (diagnostics) {
    console.log(
      `[vitest-native] (native) could not register RCTVirtualText text host: ${e?.message}`,
    );
  }
}

expect.extend(animatedMatchers);
// Snapshots print with Vitest's own ReactTestComponent plugin, as under Jest (src/setup.ts).

// One instance of a project module per test file: Node's `require` of a project file the
// test already imported gets Vite's instance. Last, after React Native and the setup's
// own loads, so those stay outside what the registry treats as the test's modules.
shareProjectModules();

// NOTE: the cosmetic React "update to LogBoxStateSubscription not wrapped in
// act()" warning (which used to appear on every interaction) is fixed at the
// source — the native boundary stubs LogBoxNotificationContainer (the dev UI
// AppContainer mounts) to render null, so LogBoxStateSubscription never mounts
// and never schedules its out-of-act setState. See boundary.mjs + the regression
// test tests-native/logbox-act.test.tsx.

/** Where `load` resolves `request`, or null when it is not installed. */
function resolvedOrNull(load, request) {
  try {
    return load.resolve(request);
  } catch {
    return null;
  }
}
