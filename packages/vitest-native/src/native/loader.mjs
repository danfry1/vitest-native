// Node ESM loader hook (registered via module.register). Intercepts import() of RN —
// which Module._extensions cannot — Flow-stripping and serving boundary mock source.
import { nodeDispatch } from "../node-dispatch.mjs";
import Module, { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { projectContext } from "../context.mjs";
import { cjsConditionsWithout } from "./export-condition-recovery.mjs";
import { ownershipResolverInputs, workerSharedResolver } from "./shared-resolver.mjs";
import path from "node:path";
import { compileFunction } from "node:vm";
import fs from "node:fs";
import {
  heldTransform,
  isModuleGoal,
  transformRN,
  isFlow,
  cjsExportNames,
  cjsReexports,
  needsTransform,
} from "./transform.mjs";
import { boundarySourceFor } from "./boundary.mjs";
import { anchoredImportParent, inViteSpelling, isDeduped } from "./react-dedupe.mjs";
import { nativeAssetModuleSource } from "./assets.mjs";
import {
  extensionsFor,
  hasKnownExtension,
  resolveRelativePlatformFile,
  resolveDeepPackageFile,
} from "./resolve.mjs";
import {
  NODE_MODULES_PATH,
  containsPath,
  isUtilitySubpath,
  isVitestOwnFile,
  packageNameOf,
  isPackageEntryFile,
  presetPackageOfFile,
  requestForPackageFile,
  subpathLeafOf,
} from "./match.mjs";
import {
  createNativeOwnershipPolicy,
  workerOwnershipPolicy,
  workerPackageLookup,
  isResidentPackageName,
  isRuntimeResidentFile,
  isTestRuntimeResidentFile,
  parseNativeOwnershipManifest,
} from "./ownership.mjs";

// Any file living under a node_modules directory. Platform-extension resolution
// (`.native.js` etc.) applies to every node_modules package, not just RN, matching
// Metro — which resolves platform variants project-wide. (Without this, e.g.
// `@react-navigation/native` silently loads its `.js`/web variant instead of
// `.native.js`, breaking the navigation lifecycle with no error.)
// React Native's main entry (`react-native/index.js`).
const RN_INDEX = /[\\/]react-native[\\/]index\.js$/;
const TRANSFORMABLE = /\.(jsx?|tsx?|mjs|cjs)$/;
const NODE_MODULES_TS = /[\\/]node_modules[\\/].*(?<!\.d)\.tsx?$/;
// Extensions/index candidates for bundler-style extensionless resolution.

/**
 * Bundler-style resolution for an extensionless relative import: try `base+ext`
 * then `base/index+ext`. Metro/webpack accept these; Node's strict ESM resolver
 * doesn't, which breaks externalized libs that ship ESM with extensionless imports
 * (e.g. @expo/vector-icons' `import './createIconSet'`, react-native-webview's
 * `./WebView`). Returns the on-disk path, or null.
 */
function resolveExtensionless(base) {
  const extensions = HAS_SOURCE_PROFILE
    ? extensionsFor(PLATFORM, SOURCE_EXTS)
    : [".js", ".cjs", ".mjs", ".json", ".jsx", ".ts", ".tsx"];
  for (const ext of extensions) {
    const f = base + ext;
    if (fs.existsSync(f)) return f;
  }
  for (const ext of extensions) {
    const f = path.join(base, "index" + ext);
    if (fs.existsSync(f)) return f;
  }
  return null;
}
// Synthetic URL scheme for preset mocks served to the ESM graph (see below).
const PRESET_SCHEME = "vitest-native-preset:";
// Under the hot runtime the URL carries the generation, as a stamped file does (see
// versionable): Node keeps an ES module by URL for the worker's life, and the module reads
// the preset mocks of the file that first evaluates it. Unstamped, every later file's ES
// imports of a preset package got the first file's mocks, so a file's mockReturnValue or
// call assertion reached another file's mock. One URL per generation is one module per
// test file, however many of its ES modules import the package.
function presetURL(specifier) {
  const gen = generationOf();
  return gen > 0 ? `${PRESET_SCHEME}${specifier}?vnhot=${gen}` : PRESET_SCHEME + specifier;
}
// A preset reached by resolved file: only CommonJS that this loader compiled requires
// through that path (see presetRequestForFile), and on Node 22.13 that `require` reads
// a CommonJS cache an ES module job never fills ("Cannot read properties of undefined
// (reading 'exports')"). So it is served as CommonJS, through the same function the
// require hook uses for the package name (hooks.mjs).
const PRESET_CJS_SCHEME = "vitest-native-preset-cjs:";
let PROJECT_ROOT = process.cwd();
let PLATFORM = "ios";
let REACT_NATIVE_VERSION = "0.0.0";
let SOURCE_EXTS = ["js", "jsx", "json", "ts", "tsx"];
let HAS_SOURCE_PROFILE = false;
let DIAGNOSTICS = false;
let isExtra = () => false;
// The worker's policy, from initialize(). Until then a stand-in for the working directory,
// built on first use: importing this module (setup.mjs does, before its entry turns the
// worker's held real paths on) looks nothing up.
let ownership = null;
const ownershipPolicy = () =>
  (ownership ??= createNativeOwnershipPolicy({
    projectRoot: PROJECT_ROOT,
    ...workerPackageLookup(),
  }));
// Preset package name → its mock's named-export list (from the preset definition).
let presetExports = {};
// Asset file extensions (without leading dot, lower-cased) the loader serves as Metro asset modules.
let assetExtSet = new Set();

/**
 * Hot-runtime ESM generation (on under the hot runtime; `VITEST_NATIVE_HOT_ESM_GEN=0`
 * opts out, see setup.mjs).
 *
 * Node's ESM registry has no invalidation API, so a package a TEST FILE reaches
 * through `import` keeps its module state for the whole run — the per-file reset
 * can only clear the CommonJS cache. That is the hot runtime's one measured
 * correctness hole at scale (see validation/idiomatic/scale, `extstore`).
 *
 * The registry is keyed by full URL, query included, so stamping a generation onto
 * the URL makes the next file's import a different module and Node evaluates it
 * again. The counter lives in a SharedArrayBuffer because loader hooks run on their
 * own thread; the worker bumps it in the per-file reset.
 *
 * Node keeps every generation in its ESM load cache for the worker's life. A CommonJS
 * module is served through a generation facade, so a retired generation keeps only
 * that facade (see generationFacade below); a true-ESM package keeps its whole
 * instance, its module scope being the module record.
 */
let genView = null;
const generationOf = () => (genView ? Atomics.load(genView, 0) : 0);
// The test stack itself: Vitest's runtime, the chai it asserts through, and this
// engine. The worker's runtime holds instances of these from boot — the runner's
// SnapshotClient, chai's extended Assertion, the engine's registry and hooks — and a
// test file reaches the SAME packages through Node's ESM path. Stamping those
// resolutions hands the file a twin runtime: `toMatchSnapshot` then asks a
// SnapshotClient no one set up, `vi.useFakeTimers` flips a copy of the timer state
// the runner never reads, and matchers extend a chai the expect chain doesn't use.
//
// The workspace gates cannot catch a miss here: in-repo, this package and the
// validation suites resolve OUTSIDE node_modules, so the NODE_MODULES_PATH guard
// below exempts the engine by accident of layout. Only a packed install — the
// bake-off apps — puts the whole test stack under node_modules where stamping can
// reach it. That is how this list was earned: react-native-paper under the hot
// runtime, 603/678 -> 473/648, every extra failure a twin-runtime symptom. The
// actual resident package rules live once in ownership.mjs.
//
// A file outside node_modules is stamped when the ownership policy gives it to Node
// and resets it per file: a workspace member the engine compiles (a detected React
// Native library, or one named in `transform`). Node loads it, so the reset drops its
// CommonJS entry, and Node's ESM registry would otherwise keep the previous file's
// copy behind every `import` of it. Any other file outside node_modules is the
// project's own source, which Vite owns, or this engine and the test stack in-repo,
// which must stay resident, so nothing else there is stamped, except a vendored React
// Native, which runs again per file as an installed one does (versionable). A workspace
// package named like a resident one (a vendored fork of React, the testing library or
// the test stack) stays resident, as it would under node_modules; its name is the
// Node-loaded package whose directory, already looked up by the policy, holds the file.
// The answer depends only on the path, so it is kept per file.
const workspaceStamp = new Map();
function nodeOwnedPerFile(file) {
  let stamp = workspaceStamp.get(file);
  if (stamp === undefined) {
    const policy = ownershipPolicy();
    const decision = policy.decideFile(file);
    stamp = decision.owner === "node" && decision.reset === "per-file";
    if (stamp) {
      const name = policy.nodeTransformPackages.find((pkg) => {
        const dir = policy.packageDirOf(pkg);
        return Boolean(dir) && containsPath(dir, file);
      });
      if (name !== undefined && isResidentPackageName(name)) stamp = false;
    }
    workspaceStamp.set(file, stamp);
  }
  return stamp;
}
/** React Native's main index, whose exports are lazy getters (see loadModule). */
function isReactNativeIndex(file) {
  const rnPath = ownershipPolicy().reactNativePathFor(file);
  return rnPath !== null && RN_INDEX.test(rnPath);
}

// A name added with `Object.defineProperty`, unless reading it only throws that React Native
// removed it: a library's own export of that name must not meet a second one.
const ADDED_NAME =
  /\bObject\.defineProperty\(\s*module\.exports,\s*["']([\w$]+)["'],\s*\{[^{}]*?\bget\(\)\s*\{(?!\s*invariant\(\s*false\b)/g;

/**
 * The names React Native's index exports: the members of its `module.exports = { … }`
 * (getters, and since 0.86 a plain method), read at their two-space indent. With `hidden`,
 * also those it adds with `Object.defineProperty`, which `Object.keys` leaves out, so an
 * `export *` compiled to CommonJS does not pass them on.
 */
function reactNativeIndexNames(source, { hidden = false } = {}) {
  const [, members = ""] = /^module\.exports = \{\n([\s\S]*?)^\}/m.exec(source) ?? [];
  const found = [
    ...members.matchAll(/^ {2}(?:get\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^>\n]*>)?\s*[(:,]/gm),
    ...(hidden ? source.matchAll(ADDED_NAME) : []),
  ];
  const names = new Set(found.map((m) => m[1]));
  names.delete("default");
  names.delete("__esModule");
  return [...names];
}

/** Should this resolved file carry a generation stamp? */
function versionable(url) {
  if (!genView || !url.startsWith("file:")) return false;
  const norm = fileURLToPath(url).replace(/\\/g, "/");
  // React Native runs again for every file (its registry is reset, registry.mjs), so an
  // unstamped import would keep the first file's module beside the one a require() gets.
  if (ownershipPolicy().isReactNativeFile(norm)) return true;
  if (!NODE_MODULES_PATH.test(norm)) return nodeOwnedPerFile(norm);
  return !isRuntimeResidentFile(norm) && !isTestRuntimeResidentFile(norm);
}

let SHARED_RESOLVER = null;
// experimental.nodeMocks: a module the test mocks is served to Node's ESM imports too
// (resolveMocked, mockModule), through Node's CommonJS loader's per-file mock step
// (jest-compat/node-registry.mjs).
let NODE_MOCKS = false;

export function initialize(data) {
  if (data && data.projectRoot) PROJECT_ROOT = data.projectRoot;
  PLATFORM = data?.platform === "android" ? "android" : "ios";
  if (data && data.reactNativeVersion) REACT_NATIVE_VERSION = data.reactNativeVersion;
  HAS_SOURCE_PROFILE = Array.isArray(data?.sourceExts);
  SOURCE_EXTS = HAS_SOURCE_PROFILE ? data.sourceExts : ["js", "jsx", "json", "ts", "tsx"];
  // The project context arrives by reference in `data`: this may be its own thread.
  const context = data?.context ? projectContext(data.context) : null;
  DIAGNOSTICS = context?.diagnostics === true;
  NODE_MOCKS = context?.nodeMocks === true;
  // experimental.ownershipModel: the resolver Vite and the require hooks use, from the
  // same record, checked here against the conditions Node applies in this worker.
  // Never built with the flag off.
  const sharedInputs = ownershipResolverInputs(
    context,
    "ESM loader",
    cjsConditionsWithout("react-native"),
  );
  // The same core as the require hooks: on the Node floor this loader runs in-thread.
  SHARED_RESOLVER = sharedInputs === null ? null : workerSharedResolver(sharedInputs, "esm");
  const configuredOwnership = parseNativeOwnershipManifest(context?.ownership);
  // The same inputs as the require hooks' (hooks.mjs), so the thread builds one policy.
  ownership = workerOwnershipPolicy(
    {
      projectRoot: PROJECT_ROOT,
      projectDirs: configuredOwnership?.projectDirs ?? [],
      reactNativeRoots: configuredOwnership?.reactNativeRoots ?? [],
      serverDepsInlineAll: configuredOwnership?.enforcement === "overridden-by-inline-all",
      runtimeTransforms: data?.transformPkgs ?? [],
    },
    context,
  );
  isExtra = ownership.matchesNodeTransformedFile;
  workspaceStamp.clear();
  if (data && data.presetExports) presetExports = data.presetExports;
  if (data && data.assetExts)
    assetExtSet = new Set(data.assetExts.map((e) => String(e).replace(/^\./, "").toLowerCase()));
  if (data && data.hotGenerationBuffer) genView = new Int32Array(data.hotGenerationBuffer);
  // In-thread, `data.hotGeneration` is the worker's hot-generation channel itself
  // (setup.mjs): the facades and the per-file reset reach this module through it.
  generationFacades = Boolean(genView) && data?.inThread === true && Boolean(data.hotGeneration);
  // Released only through Vitest's interop proxy (see pinFacade), so not at all without it.
  runnerImportSite =
    generationFacades && context?.hotReleaseGenerations !== false
      ? vitestModuleEvaluatorURL(PROJECT_ROOT)
      : null;
  if (generationFacades) {
    Object.assign(data.hotGeneration, {
      bind: bindFacade,
      recordNames: recordExportNames,
      release: releaseGenerations,
    });
  }
}

// A `require()` inside a CommonJS module this loader compiled and returned with its
// source arrives here already resolved, as a file URL (see presetPackageOfFile). Map a
// file inside a preset package back to the request the bare-name redirect above would
// have seen — recovered from the package's own manifest (requestForPackageFile) — and
// apply the same exemptions to it: the entry → the package name, any other file → its
// subpath (served by leaf name, as `pkg/Swipeable` is).
const manifestMemo = new Map();
function packageManifest(pkgDir) {
  if (!manifestMemo.has(pkgDir)) {
    let manifest = null;
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
    } catch {
      // No readable manifest: the subpath is used as written.
    }
    manifestMemo.set(pkgDir, manifest);
  }
  return manifestMemo.get(pkgDir);
}

function presetRequestForFile(specifier, parent) {
  const file = specifier.startsWith("file:")
    ? fileURLToPath(specifier)
    : path.isAbsolute(specifier)
      ? specifier
      : null;
  if (!file) return null;
  const hit = presetPackageOfFile(file, parent, (pkg) =>
    Object.prototype.hasOwnProperty.call(presetExports, pkg),
  );
  if (!hit) return null;
  const ext = /\.([a-z0-9]+)$/i.exec(hit.subpath)?.[1]?.toLowerCase() ?? "";
  if (ext === "json" || assetExtSet.has(ext)) return null;
  const norm = file.replace(/\\/g, "/");
  const pkgDir = norm.slice(0, norm.length - hit.subpath.length - 1);
  const request = requestForPackageFile(hit.pkg, hit.subpath, packageManifest(pkgDir));
  if (isUtilitySubpath(request)) return null;
  const shadowed =
    request === hit.pkg ||
    Object.prototype.hasOwnProperty.call(presetExports, request) ||
    shadowsSubpath(hit.pkg, request);
  return shadowed ? request : null;
}

// A subpath of a preset package is the mock's only when the mock exports its leaf
// (react-native-gesture-handler/Swipeable → mock.Swipeable). Any other subpath is the
// real file, as `jest.mock(pkg)` leaves a package's subpaths to their own files under
// Jest; serving the root mock for it gave the importer the wrong module's exports.
function shadowsSubpath(pkg, specifier) {
  const leaf = subpathLeafOf(specifier);
  return leaf !== null && (presetExports[pkg] || []).includes(leaf);
}

/** Whether the preset redirect (resolveBefore) serves `specifier`. */
function isPresetSpecifier(specifier) {
  if (Object.prototype.hasOwnProperty.call(presetExports, specifier)) return true;
  if (specifier.endsWith(".json") || isUtilitySubpath(specifier)) return false;
  const specExt = /\.([a-z0-9]+)$/i.exec(specifier);
  if (specExt && assetExtSet.has(specExt[1].toLowerCase())) return false;
  const pkg = packageNameOf(specifier);
  return (
    pkg !== specifier &&
    Object.prototype.hasOwnProperty.call(presetExports, pkg) &&
    shadowsSubpath(pkg, specifier)
  );
}

function resolveBefore(specifier, context, presets = true) {
  // Preset redirect (ESM): a bare import of a preset package — whether from the
  // test graph or, crucially, nested inside an externalized third-party lib — is
  // redirected to a synthetic module that re-exports the runtime preset mock. This
  // mirrors the Vite plugin's virtual:preset modules for the Node ESM path.
  // A subpath import is redirected when the mock exports its leaf
  // (react-native-gesture-handler/Swipeable); any other loads its real file
  // (shadowsSubpath).
  // Exempt: JSON subpaths (package.json version gates), asset subpaths, and
  // Node-safe utility entries (jest-utils, mock, plugin) — those pass through
  // to the real file.
  if (presets && isPresetSpecifier(specifier)) {
    return { done: { url: presetURL(specifier), shortCircuit: true } };
  }

  const parent =
    context.parentURL && context.parentURL.startsWith("file:")
      ? fileURLToPath(context.parentURL)
      : null;
  // Not when resolving the file a preset stands in for (resolveMocked passes presets: false).
  const presetRequest = presets ? presetRequestForFile(specifier, parent) : null;
  if (presetRequest) {
    const file = specifier.startsWith("file:") ? fileURLToPath(specifier) : specifier;
    const query = new URLSearchParams({ request: presetRequest, file });
    return {
      done: { url: `${PRESET_CJS_SCHEME}?${query}`, format: "commonjs", shortCircuit: true },
    };
  }
  // React and its renderers: one copy, resolved from the anchor (react-dedupe.mjs) in
  // place of the importer, by this realm's own rule for which build: the shared resolver's
  // under an ownership model (`require` wins, as below), else Node's with this import's
  // conditions (resolvePlain, resolveDeduped).
  const dedupeFrom =
    parent && isDeduped(specifier)
      ? anchoredImportParent(specifier, projectContext()?.projectRoot ?? PROJECT_ROOT)
      : null;
  if (dedupeFrom) {
    const from = fileURLToPath(dedupeFrom);
    const shared =
      SHARED_RESOLVER === null
        ? null
        : SHARED_RESOLVER.resolve(specifier, from, (id) => createRequire(from).resolve(id));
    const resolved = shared
      ? { url: pathToFileURL(inViteSpelling(shared)).href, shortCircuit: true }
      : undefined;
    return { parent, resolved, dedupeFrom };
  }
  let resolved;
  if (
    parent &&
    (NODE_MODULES_PATH.test(parent) ||
      ownershipPolicy().isReactNativeFile(parent) ||
      isExtra(parent)) &&
    specifier.startsWith(".") &&
    !hasKnownExtension(specifier, SOURCE_EXTS, assetExtSet)
  ) {
    const hit = resolveRelativePlatformFile(specifier, parent, PLATFORM, SOURCE_EXTS);
    // Not returned directly: `json` is a Metro source extension, so this can now
    // land on a .json file, which still needs the import attribute injected below.
    if (hit) resolved = { url: pathToFileURL(hit).href, shortCircuit: true };
  }
  if (!resolved && SHARED_RESOLVER !== null && parent) {
    // `require` wins, as in the other realms: a package without an `exports` target is
    // answered by Node's CommonJS resolution (`main`).
    const shared = SHARED_RESOLVER.resolve(specifier, parent, (id) =>
      createRequire(parent).resolve(id),
    );
    if (shared) resolved = { url: pathToFileURL(shared).href, shortCircuit: true };
  }

  return { parent, resolved };
}

/** Node's resolver failed: fall back the way Metro would, or rethrow. */
function resolveRecover(err, specifier, parent) {
  let resolved;
  // Fallback: an extensionless relative import that Node's ESM resolver rejected
  // but a bundler (Metro) would accept. Common in externalized RN libs shipping
  // ESM with extensionless imports. Resolve it on disk ourselves.
  if (
    parent &&
    specifier.startsWith(".") &&
    !hasKnownExtension(specifier, SOURCE_EXTS, assetExtSet)
  ) {
    const hit = resolveExtensionless(path.resolve(path.dirname(parent), specifier));
    if (hit) resolved = { url: pathToFileURL(hit).href, shortCircuit: true };
  }
  // RN 0.87's exports map rejects the deep self-references its own Babel
  // preset emits (react-native/src/private/...); Metro resolves them via its
  // legacy-deep-imports condition. Mirror Metro by path (see resolve.mjs).
  if (!resolved) {
    const deep = resolveDeepPackageFile(
      specifier,
      parent ? path.dirname(parent) : PROJECT_ROOT,
      PLATFORM,
      SOURCE_EXTS,
    );
    if (deep) resolved = { url: pathToFileURL(deep).href, shortCircuit: true };
  }
  if (!resolved) throw err;
  return resolved;
}

function resolveAfter(resolved, context) {
  // A subpath that resolved to a preset package's own entry (`pkg/src`) is the package,
  // and gets the root mock, as by name (isPackageEntryFile).
  // Only a file inside node_modules can be a preset package's: checked on the URL first,
  // so every other resolution pays no path conversion.
  if (resolved.url.startsWith("file:") && resolved.url.includes("/node_modules/")) {
    const file = fileURLToPath(resolved.url);
    const parent = context.parentURL?.startsWith("file:") ? fileURLToPath(context.parentURL) : null;
    const hit = presetPackageOfFile(file, parent, (pkg) =>
      Object.prototype.hasOwnProperty.call(presetExports, pkg),
    );
    if (hit && isPackageEntryFile(hit.pkg, file, parent)) {
      return { url: presetURL(hit.pkg), shortCircuit: true };
    }
  }
  // JSON imports without an explicit `with { type: 'json' }` attribute throw
  // ERR_IMPORT_ATTRIBUTE_MISSING on Node 22+. RN ecosystem packages do
  // `import pkg from './package.json'` unconditionally (e.g. @react-navigation).
  // Inject the attribute so Node's OWN native JSON module loader handles it —
  // leaning on the platform rather than synthesizing a module source.
  if (resolved.url.endsWith(".json")) {
    return {
      ...resolved,
      importAttributes: {
        ...(resolved.importAttributes ?? context.importAttributes),
        type: "json",
      },
      shortCircuit: true,
    };
  }

  // Stamp the hot generation so the next test file re-evaluates this module rather
  // than reusing the ESM registry's copy. `fileURLToPath` ignores the query, so
  // `load` and every on-disk read below are unaffected.
  if (versionable(resolved.url)) {
    const gen = generationOf();
    if (gen > 0 && !resolved.url.includes("vnhot=")) {
      // A require() from compiled code this loader served as source: served as Node's
      // CommonJS loader serves a require, behind no generation facade (#847).
      if (requiredFromServedSource(context.parentURL)) {
        const lazy =
          requireOnly(context.parentURL) && isReactNativeIndex(fileURLToPath(resolved.url));
        return {
          ...resolved,
          url: `${resolved.url}?vnhot=${gen}${NODE_SERVED}${lazy ? REQUIRE_ONLY : ""}`,
          shortCircuit: true,
        };
      }
      const url = `${resolved.url}?vnhot=${gen}`;
      pinFacade(url, context.parentURL);
      return { ...resolved, url, shortCircuit: true };
    }
  }
  return resolved;
}

// Node caches default resolutions by (specifier, parent URL). Under the hot runtime a
// parent URL carries the generation stamp (`?vnhot=N`, see versionable), so every test
// file re-resolved every externalized import from scratch — profiled as Node
// re-reading package.json scopes to decide module formats, the largest remaining cost
// after the loader moved in-thread. Resolution never depends on the stamp, which only
// forces re-evaluation, so successful default resolutions are kept per unstamped parent:
// the same caching Node does, made generation-aware. Failures are not kept, so the
// Metro-style fallbacks in resolveRecover run as before.
const STAMP = /[?&]vnhot=\d+/;
const stampedResolutions = new Map();
function stampedResolutionKey(specifier, context) {
  const parent = context.parentURL;
  if (typeof parent !== "string" || !STAMP.test(parent)) return null;
  return [
    specifier,
    parent.replace(STAMP, ""),
    (context.conditions ?? []).join(","),
    JSON.stringify(context.importAttributes ?? {}),
  ].join("\0");
}

// The hooks run in-thread (module.registerHooks, see installLoaderHooks in setup.mjs):
// synchronous, on the calling thread, with no cross-thread round trip per resolve and load.
/**
 * Whether an in-thread hook call (module.registerHooks) comes from `require()` rather
 * than `import`. An import's context always lists its conditions, "import" among them.
 * A require's lists "require" from Node 22.19 and 24.6, but is an empty object `{}` on
 * 22.15–22.18 and 24.0–24.4 (measured on each), so anything but a list with "import" in
 * it is a require. Read as an import there, every require reached this loader, which
 * compiled Babel's own files as Babel loaded them ("Reentrant preset detected").
 */
export function isRequireContext(context) {
  const conditions = context?.conditions;
  if (!Array.isArray(conditions)) return true;
  return !conditions.includes("import");
}

export function resolveSync(specifier, context, nextResolve) {
  if (NODE_MOCKS) {
    const mocked = resolveMocked(specifier, context, nextResolve);
    if (mocked !== null) return mocked;
  }
  return resolvePlain(specifier, context, nextResolve, true);
}

// experimental.nodeMocks: the query that marks a mocked import's URL (R2). A mocked
// module is its own entry in Node's ESM cache, apart from Vitest's load of the real
// file, and a new one for each registration (and so each test file).
const MOCK_PARAM = "vitest-native-mock";
// The query that marks an import past a mock of the CommonJS file it reaches (realModule).
const REAL_PARAM = "vitest-native-real";
const REAL_NEXT = "&vnnext";

/**
 * A module Node loaded importing a mocked module: the mocked file's URL, marked. Decided
 * here, where the importer is known (R1): Vitest's own loads (its evaluator, loading an
 * original) are never mocked, and a mock outranks a preset, as in the CommonJS
 * dispatcher. Otherwise the resolution it made to find out, when that is the plain one
 * (no preset applies), or null.
 */
function resolveMocked(specifier, context, nextResolve) {
  const mockFor = globalThis.__vitest_native_node_mock_for;
  if (mockFor?.markFor === undefined) return null;
  // The imports realModule makes, and a generation facade's of the module it stands for
  // (generationFacade): decided already, for the import that reached them. Vitest's own load
  // of an original would otherwise get the mock here, asked for by the facade.
  if (specifier.includes(`${REAL_PARAM}=`) || specifier.includes(NODE_SERVED)) return null;
  const parent =
    typeof context.parentURL === "string" && context.parentURL.startsWith("file:")
      ? fileURLToPath(context.parentURL)
      : null;
  if (parent === null || isVitestOwnFile(parent) || !mockFor.mayReach(specifier, parent)) {
    return null;
  }
  // The file a preset stands in for, which only a mock of it needs, may not resolve at
  // all (a deep path the package does not export): the preset serves it then.
  const preset = isPresetSpecifier(specifier);
  let resolved;
  try {
    resolved = resolvePlain(specifier, context, nextResolve, false);
  } catch (err) {
    if (preset) return null;
    throw err;
  }
  const plain = preset ? null : resolved;
  if (typeof resolved?.url !== "string" || !resolved.url.startsWith("file:")) return plain;
  const mark = mockFor.markFor(fileURLToPath(resolved.url), specifier, parent);
  if (mark === null) return plain;
  const join = resolved.url.includes("?") ? "&" : "?";
  if (mark === mockFor.REAL) {
    // An ES module is real by its own URL; CommonJS is evaluated by its path, as a mocked
    // import's is.
    if (plain === null || !isCommonJsFile(fileURLToPath(resolved.url))) return plain;
    return { ...resolved, url: `${resolved.url}${join}${REAL_PARAM}=1`, shortCircuit: true };
  }
  return { ...resolved, url: `${resolved.url}${join}${MOCK_PARAM}=${mark}`, shortCircuit: true };
}

// Deduped imports, per anchor, request and conditions: Node's answer from the anchor.
const dedupedResolutions = new Map();

/**
 * A deduped import resolved as Node's ESM resolver would from the anchor `from`, with the
 * import's own conditions: a dual package's `import` build, not its `require` one. In
 * Vite's spelling (react-dedupe.mjs). Undefined when the anchor cannot resolve it: the
 * import's own resolution stands, as `require`'s does.
 */
function resolveDeduped(specifier, context, nextResolve, from) {
  const key = `${from}\0${specifier}\0${(context.conditions ?? []).join(",")}`;
  let found = dedupedResolutions.get(key);
  if (found === undefined) {
    try {
      const resolved = nextResolve(specifier, { ...context, parentURL: from });
      found =
        typeof resolved?.url === "string" && resolved.url.startsWith("file:")
          ? { ...resolved, url: pathToFileURL(inViteSpelling(fileURLToPath(resolved.url))).href }
          : resolved;
    } catch {
      found = null;
    }
    dedupedResolutions.set(key, found);
  }
  return found ? { ...found, shortCircuit: true } : undefined;
}

function resolvePlain(specifier, context, nextResolve, presets) {
  const before = resolveBefore(specifier, context, presets);
  if (before.done) return before.done;
  let resolved = before.resolved;
  if (!resolved && before.dedupeFrom) {
    resolved = resolveDeduped(specifier, context, nextResolve, before.dedupeFrom);
  }
  if (!resolved) {
    const key = stampedResolutionKey(specifier, context);
    // A hit skips nextResolve, which Node accepts only from a short-circuited result.
    const hit = key ? stampedResolutions.get(key) : undefined;
    resolved = hit ? { ...hit, shortCircuit: true } : undefined;
    if (!resolved) {
      try {
        resolved = nextResolve(specifier, context);
        if (key) stampedResolutions.set(key, resolved);
      } catch (err) {
        resolved = resolveRecover(err, specifier, before.parent);
      }
    }
  }
  return resolveAfter(resolved, context);
}

/**
 * A module this loader would compile, served as a facade that requires it, so Node's
 * CommonJS loader owns the compiled module, compiled there by the require hook
 * (hooks.mjs) with the same rules this loader applies.
 *
 * Compiled code handed to Node as source ran outside that loader: Node evaluated it as
 * a module of its own, so a file React Native had already required was a second
 * instance, and a module with state split in two (expo-asset 57's
 * @react-native/assets-registry was empty, so every bundled asset was "missing from
 * the asset registry"). And Node gives such a module a `require` that resolves through
 * this loader rather than Module._load, which is where jest-compat serves a
 * `jest.mock` factory, so a package's own require of a mocked module got the real one
 * (expo-linking read the real expo-constants under jest.mock).
 *
 * Node takes the import's named exports from the facade's source with cjs-module-lexer,
 * so the compiled code is carried inside a function the facade never calls: the lexer
 * reads exactly the names it read when the code itself was served (Babel's
 * `exports.x =` and `Object.defineProperty(exports, …)` forms, re-exports), and a
 * function keeps the code's own declarations out of the facade's scope. Names the
 * lexer cannot follow (`module.exports = { A() {}, b: () => 1 }`) are added in the form
 * it does read, from the compiled code (cjsExportNames). Under the hot runtime, a
 * generation after the first is served by a generation facade instead (below).
 * Exported as a test seam.
 */
export function requireFacade(url, file, compiled) {
  const generation = generationFacade(url, file, compiled);
  if (generation !== undefined) return generation;
  // A `#!` line is valid only as a source's first characters; carried inside the
  // facade it would be a syntax error. The carried code is never run.
  const code = compiled.startsWith("#!") ? compiled.replace(/^#!.*/, "") : compiled;
  const names = [...new Set([...cjsExportNames(code), ...compiledReexports(file, code)])];
  // An `.mjs` file is an ES module wherever it is loaded, so the CommonJS loader cannot
  // own it: requiring it is Node's require(esm), which on Node 20.19 and 22.13 fails
  // for a module this loader is still loading ("Cannot require() ES Module ... in a
  // cycle"). It is served compiled, as every compiled module was before the facade. A
  // compiled module's require() of it is compiled by the CommonJS hooks where this
  // loader cannot see it (hooks.mjs), and both routes give one instance
  // (tests-native/ecosystem-mjs.test.ts).
  if (file.endsWith(".mjs")) {
    compiledSourceModules.set(url.replace(STAMP, ""), DYNAMIC_IMPORT.test(compiled));
    return {
      format: "commonjs",
      source: names.length > 0 ? `${code}\n0 && (module.exports = { ${names.join(", ")} });` : code,
      shortCircuit: true,
    };
  }
  // Carried whole, source map included (transform.mjs adds one while coverage is on):
  // the coverage provider tells this facade from the module by the facade's reaching
  // past the end of the compiled code (coverage-v8.mjs, nodeScripts).
  return {
    format: "commonjs",
    source: [
      `module.exports = require("node:module").createRequire(${JSON.stringify(url)})(${JSON.stringify(file)});`,
      `0 && function () {\n${code}\n};`,
      ...(names.length > 0 ? [`0 && (module.exports = { ${names.join(", ")} });`] : []),
    ].join("\n"),
    shortCircuit: true,
  };
}

/**
 * The code this loader compiles `file` to, or null for a file Node runs as published (or
 * React Native's own, which has its own facade). The decisions loadModule makes, for a
 * file reached by `require` rather than loaded here.
 */
function compiledCodeOf(file) {
  const norm = file.replace(/\\/g, "/");
  if (ownershipPolicy().reactNativePathFor(file) !== null) return null;
  if (!isExtra(norm)) {
    return NODE_MODULES_TS.test(norm) ? transformRN(file, undefined, PROJECT_ROOT, PLATFORM) : null;
  }
  const stub = boundarySourceFor(norm, PLATFORM, REACT_NATIVE_VERSION);
  if (stub != null) return stub;
  if (!TRANSFORMABLE.test(norm)) return null;
  const held = heldTransform(file, PROJECT_ROOT, PLATFORM);
  if (held !== undefined) return held;
  const src = fs.readFileSync(file, "utf8");
  return needsTransform(file, src) ? transformRN(file, src, PROJECT_ROOT, PLATFORM) : null;
}

/**
 * The names a CommonJS module re-exports from files this loader compiles.
 *
 * Node builds an imported CommonJS module's named exports with cjs-module-lexer, and for
 * a re-export (`module.exports = { ...require("./avatar") }`, `__exportStar(require(…))`)
 * it reads the re-exported file from disk to lex it there. That read passes no loader
 * hook, so for a file the engine compiles Node lexes the published source instead: JSX in
 * a `.js` file (an esbuild build left untransformed), which the lexer cannot read, so the
 * names were dropped. An esbuild-built library meets this through its ES build: the
 * index's `export * from "./avatar"` compiles to Babel's `Object.keys(_avatar).forEach`
 * re-export, and avatar.js is JSX. The namespace held only `default`, and Vitest takes a
 * namespace with `__esModule` as it is, so `import * as Avatar` gave `Avatar.Root ===
 * undefined`. Here each re-exported file is followed (cjsReexports), and the names of
 * one this loader compiles are read from its compiled code, through its own re-exports
 * too. For the compiled modules this loader serves (requireFacade); a module Node loads
 * as published is loaded through the CommonJS loader first, and its names are read from
 * the loaded module.
 */
function compiledReexports(file, code, seen = new Set([file])) {
  const names = new Set();
  for (const specifier of cjsReexports(code)) {
    // Unresolvable: Node fails the require itself, with its own error.
    const target = resolvedOrNull(file, specifier);
    if (target === null || seen.has(target) || !path.isAbsolute(target)) continue;
    seen.add(target);
    // Its getters are not exports the lexer sees.
    if (isReactNativeIndex(target)) {
      for (const name of reactNativeIndexNames(readOrNull(target) ?? "")) names.add(name);
      continue;
    }
    // Failing to compile: the require compiles it, and reports its own error.
    const compiled = compiledCodeOrFailure(target);
    if (compiled === COMPILE_FAILED) continue;
    if (compiled !== null) for (const name of cjsExportNames(compiled)) names.add(name);
    const source = compiled ?? readOrNull(target);
    if (source !== null)
      for (const name of compiledReexports(target, source, seen)) names.add(name);
  }
  return [...names];
}

const COMPILE_FAILED = Symbol("compile failed");

function compiledCodeOrFailure(file) {
  try {
    return compiledCodeOf(file);
  } catch {
    return COMPILE_FAILED;
  }
}

function resolvedOrNull(from, specifier) {
  try {
    return createRequire(from).resolve(specifier);
  } catch {
    return null;
  }
}

function readOrNull(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * A file Node loads as published. True ESM among them is recorded in the ownership ledger
 * (ownership-ledger.mjs), through the engine's dispatcher channel, before Node evaluates
 * the module: this loader runs in the worker's thread (module.registerHooks). CommonJS is
 * never recorded here: Node evaluates it through Module._load, which the ledger observes
 * (nodeDispatch().onNodeEvaluation), and that record knows when the hot reset drops it.
 */
function recordModule(url, result) {
  if (result?.format !== "module") return;
  nodeDispatch().channel("ownership").nodeEsm?.(url);
}
function loadAsPublished(url, context, nextLoad) {
  const result = nextLoad(url, context);
  if (typeof result?.then === "function") {
    return result.then((settled) => {
      recordModule(url, settled);
      return settled;
    });
  }
  recordModule(url, result);
  return result;
}

/**
 * A mocked module for an ES module Node loaded (R4): an ES module whose default export is
 * the mock's `default` and whose named exports are the mock's own keys, as the test's
 * import reads them. It takes the value it was built from over the worker's dispatcher
 * (R3): requiring the file by its path would ask for the real module, as under Jest.
 */
function mockModule(url, value) {
  nodeDispatch().channel("mocks").hand(url, value);
  // `module.exports` is the name Node 23 gives a CommonJS module's own value in its
  // namespace, so `{ ...(await importOriginal()), … }` carries the real module under it, and
  // Node's `require` of an ES module returns that export in place of the mock.
  const names = Object.keys(value).filter(
    (name) => name !== "default" && name !== "__esModule" && name !== "module.exports",
  );
  return {
    format: "module",
    source: [
      `const mocks = globalThis[Symbol.for("vitest-native.node-dispatch")].channel("mocks");`,
      `const m = mocks.take(${JSON.stringify(url)});`,
      `export default m.default;`,
      ...names.map(
        (name, i) =>
          `const e${i} = m[${JSON.stringify(name)}];\nexport { e${i} as ${JSON.stringify(name)} };`,
      ),
    ].join("\n"),
    shortCircuit: true,
  };
}

/**
 * Whether Node runs `file` as CommonJS: `.cjs`, or `.js` outside a `type: module` package
 * that has no ES module syntax, which Node looks for where no `type` is given.
 */
function isCommonJsFile(file) {
  if (file.endsWith(".cjs")) return true;
  if (!file.endsWith(".js") || isModuleGoal(file)) return false;
  try {
    const code = fs.readFileSync(file, "utf8").replace(/^#!.*/, "");
    compileFunction(code, ["exports", "require", "module", "__filename", "__dirname"]);
    return true;
  } catch {
    return false; // An ES module, or code the engine compiles, which is required by path.
  }
}

/**
 * The real CommonJS module of a mocked file, for an import past the mock: a package's own
 * import of its file by path (#917). Node evaluates CommonJS an import reached by its path
 * with no parent, which is served the mock an import by name asked for. Here Node's own
 * import of the file follows a module that says its load is the real one (`mocks.real`),
 * so its names and evaluation order are Node's.
 */
function realModule(url, file) {
  if (url.includes(REAL_NEXT)) {
    return {
      format: "module",
      source: `globalThis[Symbol.for("vitest-native.node-dispatch")].channel("mocks").real(${JSON.stringify(file)});`,
      shortCircuit: true,
    };
  }
  const inner = JSON.stringify(url + NODE_SERVED);
  return {
    format: "module",
    source: [
      `import ${JSON.stringify(url + REAL_NEXT)};`,
      `export * from ${inner};`,
      `export { default } from ${inner};`,
      // Node asks for no load of a file it holds already, which would leave it expected.
      `globalThis[Symbol.for("vitest-native.node-dispatch")].channel("mocks").real(null);`,
    ].join("\n"),
    shortCircuit: true,
  };
}

/**
 * Hot generation facades: what keeps a finished test file's packages from staying in
 * memory for the rest of the run.
 *
 * Node keeps every module it loads through `import` in its ESM load cache, keyed by
 * URL, with no public way to evict one, so each generation URL (`?vnhot=N`, see
 * versionable) stays there for the worker's life. Served as CommonJS, as Node serves
 * a CommonJS package and as requireFacade serves a compiled one, that entry pins the
 * whole instance three ways: the namespace's export cells hold `module.exports` and
 * each named export's value, the module record holds the CommonJS `Module`, and
 * Node's CommonJS translator keeps that `Module` in a map of its own (`cjsCache`),
 * with its exports, its children and its source. A test file that imports a large
 * CommonJS package left one full copy of it behind per file.
 *
 * So from its second generation on, a CommonJS module reached through `import` is
 * served as a small ES module instead. It requires the file through Node's CommonJS
 * loader, which owns the instance in `Module._cache` alone, where the per-file reset
 * drops it, and binds each export with `let`. When the generation is retired those
 * bindings are cleared, so what the load cache keeps is the facade and nothing it
 * pointed to. Nothing reaches Node's `cjsCache`.
 *
 * An ES module's export list is fixed by its source, so the facade has to know the
 * names before it runs. They are Node's own: the first generation of each module is
 * served exactly as before, behind a facade that re-exports it and records the names
 * its namespace has. That generation stays for the run, as does one that a file
 * outside the reset imports (pinFacade): a fixed cost per module, not per file. The
 * names are kept with what they were read from (the compiled code, or the file's size
 * and time), so an edited module records them again.
 *
 * Only with the in-thread hooks (setup.mjs): a facade reaches this module through the
 * worker's hot-generation channel on `globalThis`, which a loader thread does not
 * share. On the loader thread every generation is served as before.
 */
let generationFacades = false;
const GENERATION = /[?&]vnhot=(\d+)/;
const NODE_SERVED = "&vnnode";
// Added for React Native's index when only require()s ask for it (requireOnly).
const REQUIRE_ONLY = "&vnrequire";
// Unstamped URL -> { fingerprint, id } from the generation that recorded its names.
const exportNames = new Map();
// The modules served through facades (see facadeModule), by id.
const facadeModules = [];
// Unstamped URL -> the fingerprint of the generation now recording it.
const recording = new Map();
// Facades not yet released: [generation, url, release].
let liveFacades = [];
// Generation URLs a file outside the per-file reset imported, so never released.
const pinnedFacades = new Set();
// The URL of the module from which Vitest's module runner imports a test file's
// externalized modules (pinFacade), or null to release nothing.
let runnerImportSite = null;

// Unstamped URLs of compiled modules this loader hands Node as CommonJS source (an `.mjs`
// file, see requireFacade). Node gives such source a `require` that resolves through
// this loader, with import conditions, so its require()s arrive here looking like
// imports. A generation facade is an ES module, and a require() must get the module's
// `module.exports`: on Node 22 an ES facade reached this way failed to link
// (ERR_VM_MODULE_LINK_FAILURE, "is from a module not been linked", #847), and a facade
// imported from outside the runner is pinned for the run (pinFacade). Served as
// `&vnnode`, the request is the module Node's CommonJS loader owns, the instance the
// file's own import of it reaches, and dropped per file by the hot reset.
//
// Each is kept with whether its code has an `import()`, which arrives here looking the
// same as its require()s. Only an `import()` needs a namespace with named exports.
const compiledSourceModules = new Map();
// A comment after `import` counts as one: at worst the index is read whole.
const DYNAMIC_IMPORT = /\bimport\s*[(/]/;
function requiredFromServedSource(parentURL) {
  return typeof parentURL === "string" && compiledSourceModules.has(parentURL.replace(STAMP, ""));
}
/** Whether every request from this served source is a require(), so needs no named exports. */
function requireOnly(parentURL) {
  return compiledSourceModules.get(parentURL.replace(STAMP, "")) === false;
}

/**
 * Vitest's module evaluator, the module whose `import(file)` loads a test file's
 * externalized modules (`runExternalModule`): resolved from the installed Vitest's own
 * `#module-evaluator` import map entry, as Vitest resolves it, in Node's real-path
 * spelling, which is how Node reports an importer. Null when it cannot be found.
 */
function vitestModuleEvaluatorURL(projectRoot) {
  try {
    const manifestPath = createRequire(path.join(projectRoot, "package.json")).resolve(
      "vitest/package.json",
    );
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const target = manifest.imports?.["#module-evaluator"]?.default;
    if (typeof target !== "string") return null;
    return pathToFileURL(fs.realpathSync(path.resolve(path.dirname(manifestPath), target))).href;
  } catch {
    return null;
  }
}

/** Whether `source` (a string or bytes) is the file's content on disk. */
function isFileSource(file, source) {
  try {
    const disk = fs.readFileSync(file);
    return typeof source === "string"
      ? disk.toString("utf8") === source
      : Buffer.from(source.buffer, source.byteOffset, source.byteLength).equals(disk);
  } catch {
    return false;
  }
}

function fingerprintOf(file) {
  try {
    const stat = fs.statSync(file);
    return `${stat.size}:${stat.mtimeMs}`;
  } catch {
    return undefined;
  }
}

/**
 * The generation facade for `url`, or undefined to serve it as before. `fingerprint`
 * identifies the module's current source: the compiled code, or the file's stat.
 */
function generationFacade(url, file, fingerprint, loadResult = "returned") {
  if (!generationFacades || url.includes(NODE_SERVED) || file.endsWith(".mjs")) return undefined;
  const stamp = GENERATION.exec(url);
  if (!stamp || fingerprint === undefined) return undefined;
  const key = url.replace(STAMP, "");
  const known = exportNames.get(key);
  if (known && known.fingerprint === fingerprint) {
    return { format: "module", source: releasableFacade(known.id, stamp[1]), shortCircuit: true };
  }
  recording.set(key, { fingerprint, loadResult });
  const inner = JSON.stringify(url + NODE_SERVED);
  return {
    format: "module",
    source: [
      `import * as ns from ${inner};`,
      `globalThis.__vitest_native_hot_generation.recordNames(${JSON.stringify(key)}, ${JSON.stringify(file)}, Object.keys(ns));`,
      `export * from ${inner};`,
      `export { default } from ${inner};`,
    ].join("\n"),
    shortCircuit: true,
  };
}

/**
 * A generation of a CommonJS module as an ES module whose bindings can be cleared. The
 * module's `let` bindings are the only per-generation state, and the one function in it
 * clears them; requiring the module and reading its exports is shared (bindFacade), so a
 * released facade keeps its bindings and little else. `id` is the module's entry in
 * facadeModules, which holds its file and the export names Node gave its namespace.
 * Exported as a test seam.
 */
export function releasableFacade(id, generation) {
  const { names, moduleExports } = facadeModules[id];
  const locals = names.map((_, index) => `v${index}`);
  return [
    `let [e, ${locals.join(", ")}] = globalThis.__vitest_native_hot_generation.bind(${id}, ${generation}, () => {`,
    `  ${["e", ...locals].join(" = ")} = undefined;`,
    `});`,
    `export { e as default${moduleExports ? ', e as "module.exports"' : ""}${names
      .map((name, index) => `, ${locals[index]} as ${JSON.stringify(name)}`)
      .join("")} };`,
  ].join("\n");
}

/**
 * The facadeModules entry for a module: its unstamped URL, its file and the names its
 * namespace had when Node served it as CommonJS. Exported as a test seam.
 */
export function facadeModule(url, file, namespaceNames, loadResult = "returned") {
  // A new entry each time: a facade already served keeps the names it was written with.
  const key = url.replace(STAMP, "");
  const id = facadeModules.length;
  facadeModules[id] = {
    url: key,
    file,
    names: namespaceNames.filter((name) => name !== "default" && name !== "module.exports"),
    moduleExports: namespaceNames.includes("module.exports"),
    loadResult,
  };
  return id;
}

/**
 * Evaluate a facade's module: require it through Node's CommonJS loader and return
 * `module.exports` and each named export, bound as Node binds them (translators.js,
 * createCJSModuleWrap): a name only when it is an own property, read once, and a getter
 * that throws read as undefined. `release` clears the facade's bindings; it is called
 * when the generation is retired (releaseGenerations). Exported as a test seam.
 */
export function bindFacade(id, generation, release) {
  const { file, names, loadResult } = facadeModules[id];
  // As Node's CommonJS translator loads it: through Module._load with no parent, so a
  // `Module._load` override (a jest.mock) applies as it does in the first generation and
  // without the hot runtime, and `module.parent` is undefined. A Node release whose
  // default load asks for that reload (`shouldBeReloadedByCJSLoader`, before 24.18) reads
  // the module Node cached and ignores what an override returned; later releases use it.
  const returned = Module._load(file, undefined, false);
  const exports = loadResult === "cached" ? (Module._cache[file]?.exports ?? {}) : returned;
  liveFacades.push([generation, `${facadeModules[id].url}?vnhot=${generation}`, release]);
  return [exports, ...names.map((name) => namedExportValue(exports, name))];
}

/** A named export's value as Node binds it: undefined when not own, or when its getter throws. */
function namedExportValue(exports, name) {
  if (exports == null || !Object.prototype.hasOwnProperty.call(exports, name)) return undefined;
  try {
    return exports[name];
  } catch {
    return undefined;
  }
}

function recordExportNames(key, file, names) {
  const pending = recording.get(key);
  recording.delete(key);
  if (pending !== undefined) {
    exportNames.set(key, {
      fingerprint: pending.fingerprint,
      id: facadeModule(key, file, names, pending.loadResult),
    });
  }
}

/**
 * Release the facades of every generation before the previous one. The previous
 * file's are kept one file longer: a timer or promise it left running still finds its
 * imports while the next file starts, as it did before facades.
 */
export function releaseGenerations(current) {
  const kept = [];
  let released = 0;
  for (const entry of liveFacades) {
    if (entry[0] >= current - 1) kept.push(entry);
    else if (!pinnedFacades.has(entry[1])) {
      entry[2]();
      released++;
    }
  }
  liveFacades = kept;
  return released;
}

/**
 * Only a test file's own import of a generation may be released: the one Vitest's
 * module runner makes from its module evaluator (runnerImportSite). The file's modules
 * are reset with it, and what the file left running reads the module through Vitest's
 * interop proxy, which falls back to the default export it captured when a released
 * named binding reads undefined. Any other importer can outlive the file and read the
 * bindings later, so the generation it imports is never released: a module outside the
 * per-file reset (the test stack, a resident package, a resident's absolute-path
 * import), and a stamped ES module, which Node's load cache keeps evaluated for the run
 * (a snapshot serializer, a timer or a resident's import of it can call it files later).
 */
function pinFacade(url, parentURL) {
  if (generationFacades && (runnerImportSite === null || parentURL !== runnerImportSite)) {
    pinnedFacades.add(url);
  }
}

/** `load` never awaits: every path returns a result or `nextLoad(...)` directly. */
export function loadSync(url, context, nextLoad) {
  if (!generationFacades || !GENERATION.test(url) || url.includes(NODE_SERVED)) {
    return loadModule(url, context, nextLoad);
  }
  let fromNode = false;
  const result = loadModule(url, context, (nextUrl, nextContext) => {
    fromNode = true;
    return nextLoad(nextUrl, nextContext);
  });
  if (!fromNode || result.format !== "commonjs") return result;
  const file = fileURLToPath(url);
  // Only the file as it is on disk, which Node's CommonJS loader would load anyway: a
  // facade requires the file, so source another hook supplied is served as it is. Node's
  // default load leaves the source out, or reads the file (marked as one to reload
  // through Module._load before Node 24.18, not marked since), so it is compared.
  const reload = result.shouldBeReloadedByCJSLoader === true;
  if (result.source != null && !reload && !isFileSource(file, result.source)) return result;
  return generationFacade(url, file, fingerprintOf(file), reload ? "cached" : "returned") ?? result;
}

function loadModule(url, context, nextLoad) {
  // Serve the synthetic preset module. The generated source reads the mock built
  // by the native setup file from globalThis (this source executes in the main
  // realm, so globalThis is the populated one), mirroring the Vite virtual:preset.
  if (url.startsWith(PRESET_CJS_SCHEME)) {
    const query = new URLSearchParams(url.slice(url.indexOf("?") + 1));
    const source = `module.exports = globalThis.__vitest_native_preset_require(${JSON.stringify(
      query.get("request"),
    )}, ${JSON.stringify(query.get("file"))});`;
    return { format: "commonjs", source, shortCircuit: true };
  }
  if (url.startsWith(PRESET_SCHEME)) {
    const specifier = url.slice(PRESET_SCHEME.length).replace(STAMP, "");
    // A subpath the preset shadows as a module of its own is served from that module
    // (see the plugin's virtual:preset load hook).
    const pkg = Object.prototype.hasOwnProperty.call(presetExports, specifier)
      ? specifier
      : packageNameOf(specifier);
    const names = presetExports[pkg] || [];
    // For a subpath import, prefer the mock export matching the leaf module name
    // (pkg/lib/Swipeable → mock.Swipeable) — real deep entries export that one
    // thing as their default. Root imports (and unknown leaves) keep the
    // factory-default-then-namespace behavior; unknown leaves warn under
    // diagnostics since the namespace default is usually not what the importer
    // wanted.
    const leaf = specifier === pkg ? null : subpathLeafOf(specifier);
    const fallback = `("default" in _m ? _m["default"] : _m)`;
    const source = [
      `const _m = (globalThis.__vitest_native_preset_mocks || {})[${JSON.stringify(pkg)}] || {};`,
      ...names.map((n) => `export const ${n} = _m[${JSON.stringify(n)}];`),
      ...(leaf
        ? [
            `const _hit = ${JSON.stringify(leaf)} in _m;`,
            `if (!_hit && ${DIAGNOSTICS}) console.warn(${JSON.stringify(
              `[vitest-native] '${specifier}' has no matching export on the '${pkg}' preset mock; serving the root mock namespace.`,
            )});`,
            `export default (_hit ? _m[${JSON.stringify(leaf)}] : ${fallback});`,
          ]
        : [`export default ${fallback};`]),
    ].join("\n");
    return { format: "module", source, shortCircuit: true };
  }

  if (!url.startsWith("file:")) return nextLoad(url, context);
  const file = fileURLToPath(url);
  const norm = file.replace(/\\/g, "/");

  // Only a URL resolveMocked marked is a mock; every other load of the file is real.
  if (NODE_MOCKS && url.includes(`${MOCK_PARAM}=`)) {
    const mockFor = globalThis.__vitest_native_node_mock_for;
    const mark = Number(new URL(url).searchParams.get(MOCK_PARAM));
    const value = mockFor === undefined ? undefined : mockFor.forImport(mark);
    if (value !== undefined && value !== mockFor.NONE) return mockModule(url, value);
  }

  if (NODE_MOCKS && url.includes(`${REAL_PARAM}=`) && !url.includes(NODE_SERVED)) {
    return realModule(url, file);
  }

  // Asset imports (`import logo from './logo.png'`, `import font from './Icon.ttf'`)
  // from ANY package: Node's ESM loader can't parse a binary asset as a module and
  // throws. Serve the module Metro generates for it (assets.mjs) — the same one the
  // CJS require hook (hooks.mjs) and the Vite graph serve, registering into React
  // Native's own asset registry through Node's CommonJS loader. Applies regardless of
  // whether the importing package is RN or in `transform`, since assets are pulled in
  // by ecosystem libs too (e.g. `@react-navigation/elements`' back-icon.png).
  const ext = path.extname(norm).slice(1).toLowerCase();
  if (ext && assetExtSet.has(ext)) {
    return {
      format: "module",
      source: nativeAssetModuleSource(file, {
        projectRoot: PROJECT_ROOT,
        platform: PLATFORM,
        format: "esm",
      }),
      shortCircuit: true,
    };
  }

  const rnPath = ownershipPolicy().reactNativePathFor(file);
  const isRN = rnPath !== null;
  // TypeScript under node_modules, from a package nothing selected for compiling. Node
  // refuses it outright ("Stripping types is currently unsupported for files under
  // node_modules"), so there is nothing to gain by passing it on: expo-modules-core
  // before SDK 58 publishes only its TypeScript source, and a project that installs an
  // Expo module without `expo` (whose dependencies are what detection follows) reached
  // it undetected. The CommonJS `.ts` hook compiles any such file (hooks.mjs).
  if (!isRN && !isExtra(norm) && NODE_MODULES_TS.test(norm)) {
    // No source: transformRN reads the file only when it holds no output for it.
    return requireFacade(url, file, transformRN(file, undefined, PROJECT_ROOT, PLATFORM));
  }
  if (!isRN && !isExtra(norm)) return loadAsPublished(url, context, nextLoad);

  if (isRN) {
    // RN's main index exports everything via lazy getters (`module.exports = {
    // get Appearance() {…}, … }`). When Node imports that CommonJS module from an
    // externalized ESM lib, cjs-module-lexer can't see getter exports, so
    // `import { Appearance } from 'react-native'` throws "does not provide an
    // export named 'Appearance'". Serve a thin CJS re-export of the real
    // (Flow-stripped) index, plus a dead `0 && (module.exports = { … })` hint that
    // cjs-module-lexer DOES recognize — so Node sees the named exports while the
    // real getters stay lazy (no eager load of RN's whole surface). The require()
    // of react-native here goes through the separate Module._extensions hook
    // (hooks.mjs), not this loader, so there's no recursion. Names come from the
    // index's own source (reactNativeIndexNames).
    if (RN_INDEX.test(rnPath)) {
      const src = fs.readFileSync(file, "utf8");
      const names = reactNativeIndexNames(src, { hidden: true });
      const facade = [
        `const { createRequire } = require("node:module");`,
        `module.exports = createRequire(${JSON.stringify(url)})(${JSON.stringify(file)});`,
        // Node reads every export it is told of, which runs all of React Native; a
        // require() takes `module.exports` and leaves the getters lazy.
        ...(url.includes(REQUIRE_ONLY) ? [] : [`0 && (module.exports = { ${names.join(", ")} });`]),
      ].join("\n");
      return { format: "commonjs", source: facade, shortCircuit: true };
    }
    // Any other React Native module this loader would compile (a boundary stub, a Flow
    // source) is served through Node's CommonJS loader (requireFacade).
    const boundary = boundarySourceFor(rnPath, PLATFORM, REACT_NATIVE_VERSION);
    if (boundary != null) return requireFacade(url, file, boundary);
    if (norm.endsWith(".js")) {
      const src = fs.readFileSync(file, "utf8");
      if (isFlow(src))
        return requireFacade(url, file, transformRN(file, src, PROJECT_ROOT, PLATFORM));
    }
    return loadAsPublished(url, context, nextLoad);
  }

  // Configured third-party package: transform any JS/TS/JSX source to CJS, served
  // through Node's CommonJS loader (requireFacade), and tell Node what it exports.
  //
  // When Node imports a CommonJS module from ESM it decides the named exports with
  // cjs-module-lexer, which reads the source statically and gives up partway through
  // shapes it cannot follow. `module.exports = { A() {}, b: () => 1 }` — ordinary
  // hand-written CommonJS, and common in this ecosystem — yields
  // ["A", "default", "module.exports"]: `b` is missing and a name that is not an
  // export appears. Plain Node behaviour, reproducible with no plugin involved; it
  // became reachable when these packages moved from Vite's graph (whose interop
  // enumerates the real object at run time) to Node's.
  //
  // The dead `0 && (module.exports = { … })` hint is the form the lexer does
  // understand — the same trick react-native's index facade uses below. Names are
  // read from the transform's own output rather than by requiring the module: this
  // hook runs on the module-loader thread, where the CJS require hooks that compile
  // JSX are not installed, so a require here fails with "Unexpected token '<'".
  // Boundary stubs outside react-native (expo's dev-server message socket). The CJS
  // `.ts` hook applies them; without this, a package this loader compiles reached the
  // real `messageSocket.native.ts`, which throws "Cannot create devtools websocket
  // connections in embedded environments" — `import 'expo'` failed in every test.
  const stub = boundarySourceFor(norm, PLATFORM, REACT_NATIVE_VERSION);
  if (stub != null) return requireFacade(url, file, stub);

  if (TRANSFORMABLE.test(norm)) {
    // Compiled before and unchanged since (the hot runtime re-loads it per test file):
    // answered without reading it to decide again, as the require hook does.
    const held = heldTransform(file, PROJECT_ROOT, PLATFORM);
    if (held !== undefined) return requireFacade(url, file, held);
    const src = fs.readFileSync(file, "utf8");
    // Only compile what Node cannot run as published — see needsTransform. A file V8
    // accepts is handed straight back to Node, which is how the toolchain packages a
    // closure walk drags in stop reaching the Babel preset at all.
    if (!needsTransform(file, src)) return loadAsPublished(url, context, nextLoad);
    return requireFacade(url, file, transformRN(file, src, PROJECT_ROOT, PLATFORM));
  }
  return loadAsPublished(url, context, nextLoad);
}
