import { placeSetupFiles, runSetupFilesInOrder } from "./setup-files.js";
import type { Plugin, ResolvedConfig, UserConfig } from "vite";
import type { PoolRunnerInitializer } from "vitest/node";
import type { VitestNativeOptions, ResolvedOptions, Preset, PresetModule } from "./types.js";
import { getConfiguredPlatformExtensions, getPlatformExtensions } from "./resolve.js";
import { firstExact, platformSubpathFile } from "./native/resolve.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { createRequire } from "node:module";
import flowRemoveTypes from "flow-remove-types";
import { validateOptions, validatePeerDependency, warnUnknownOptions } from "./validate.js";
import {
  installedExpoVersion,
  isBelowSupportedReactNative,
  PEER_REQUIREMENTS,
  belowRecommendedMessage,
  SUPPORTED_EXPO_SDKS,
  unsupportedExpoSdkMessage,
  unsupportedReactNativeMessage,
} from "./peer-requirements.js";
import { docsUrl } from "./docs-url.mjs";
import { VitestNativeError, VitestNativeTypeError } from "./errors.mjs";
import { assertSupportedNode } from "./node-range.js";
import { presetFromModule } from "./preset-modules.mjs";
import { BUILT_IN_PRESET } from "./presets/built-in.js";
import { tsconfigPathAliases } from "./native/tsconfig-paths.mjs";
import {
  mergedAliasList,
  checkResolverInputs,
  identityKey,
  ownershipShadowFile,
  conditionsIn,
  createSharedResolver,
  nodeDefaultConditions,
  nodeOptionsList,
  resolverInputsHash,
  serializeResolutionAliases,
  type ResolutionAlias,
  type ResolverInputs,
  type SharedResolver,
} from "./native/shared-resolver.mjs";
import { fsModuleCacheKey, shouldDefaultFsModuleCache } from "./fs-module-cache.js";
import { knownNativeModulesFor, nativeModuleSpecsFor } from "./native/native-modules.mjs";
import { JSX_TRANSFORM, nativeEngineConfig, ownershipFields } from "./native/apply.js";
import { REACT_DEDUPE } from "./native/react-dedupe.mjs";
import {
  isPackageJsFile,
  isProjectJsFile,
  loadPackageJsx,
  loadProjectJsx,
  projectJsxOptions,
} from "./project-jsx.js";
import {
  createProjectBabel,
  isProjectSourceFile,
  missingBabelCoreNotice,
} from "./project-babel.js";
import { installedManifest } from "./installed-manifest.js";
import type { ProjectBabel } from "./project-babel.js";
import type { LoadChain } from "./project-jsx.js";
import { detectEngine } from "./native/detect.js";
import {
  aliasReachedPaths,
  detectEcosystemPackages,
  MAX_RUNTIME_FILES,
  testFileImports,
  workspaceRootOf,
} from "./native/ecosystem.js";
import { babelParser } from "./native/plain-javascript.js";
import {
  containsPath,
  dependencyDirOf,
  isPackageEntryFile,
  memoizePackageDirOf,
  packageDirOf,
} from "./native/match.mjs";
type AssetModules = typeof import("./native/assets.mjs");
import { memoryLoweredWorkers, type HotMemoryPlan } from "./native/memory.mjs";
import type { NativePoolOptions } from "./native/pool.js";
import { workerVitestMismatch } from "./native/worker-vitest.js";
import {
  OWNERSHIP_META_KEY,
  OWNERSHIP_ROUTES,
  OWNERSHIP_VIA,
  viteMarkerFor,
} from "./native/ownership-ledger.mjs";
import {
  assertHostResolvesRunningVitest,
  assertHotWorkerLoadsRunningVitest,
  runningVite,
} from "./host.js";
import {
  CONTEXT_ENV,
  ensureProjectContext,
  projectContext,
  writeProjectContext,
  type ProjectContextFields,
} from "./context.mjs";
import { cacheRootFor } from "./native/transform.mjs";
import { HangWatch, debugging, hangTimeoutFor } from "./hang-watch.mjs";
import inspector from "node:inspector";

import type { NativeOwnershipPolicy } from "./native/ownership.mjs";
import {
  createNativeOwnershipPolicy,
  findNativeInlineConflicts,
  findNativeOwnershipConflict,
} from "./native/ownership.mjs";

function uniqueExtensions(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const extension = value.replace(/^\./, "").toLowerCase();
    if (extension && !seen.has(extension)) {
      seen.add(extension);
      result.push(extension);
    }
  }
  return result;
}

function assetExtensionsFor(
  sourceExts: readonly string[],
  metroAssets: readonly string[],
  user: readonly string[],
): string[] {
  const sources = new Set(sourceExts.map((extension) => extension.toLowerCase()));
  const automatic = uniqueExtensions(metroAssets).filter((extension) => !sources.has(extension));
  // Explicit user additions are last and authoritative. This preserves the
  // existing assetExts escape hatch even when a custom Metro profile classifies
  // the same suffix as source.
  return uniqueExtensions([...automatic, ...user]);
}

/** Strip Vite's /@fs/ prefix to get a real filesystem path. */
function stripFsPrefix(id: string): string {
  return id.startsWith("/@fs/") ? id.slice(4) : id;
}

import {
  AUTO_DETECT_PRESETS,
  DEFAULT_ASSET_EXTS,
  PRESET_MODULES,
  presetForInstalled,
  autoDetectedPresetApplies,
  libraryRegistryEntries,
  LIBRARY_SETUP_FILES,
  type PresetName,
} from "./preset-map.js";

async function autoDetectPresets(diagnostics: boolean, projectRoot: string): Promise<Preset[]> {
  const detected: Preset[] = [];
  const enabled = new Set<string>();
  // Lazy import avoids pulling vitest into the Vite main process at module
  // load time. The presets module imports vi from vitest at the top level,
  // which is only safe inside Vitest worker processes. Dynamic import()
  // defers this until configResolved, where Vitest is initialized.
  const presetFactories = (await import("./presets/index.js")) as Record<string, unknown>;

  // Single require instance for all package checks — avoids creating one per package.
  const req = createRequire(path.join(projectRoot, "package.json"));

  for (const [pkgName, exportName] of Object.entries(AUTO_DETECT_PRESETS)) {
    const installed = presetForInstalled(pkgName, req) !== null;
    if (installed) {
      if (enabled.has(exportName)) continue;
      const factory = presetFactories[exportName];
      if (typeof factory === "function") {
        detected.push(factory());
        enabled.add(exportName);
        if (diagnostics) {
          console.log(`[vitest-native] Auto-detected ${pkgName} → enabled ${exportName} preset`);
        }
      }
    } else if (diagnostics) {
      console.log(
        `[vitest-native] Checked for ${pkgName}: not installed or tests itself, skipping preset`,
      );
    }
  }
  return detected;
}

/**
 * The directories a set of `test.include` globs point into, resolved against the run
 * root — the literal part of each pattern, up to its first wildcard.
 *
 * `packages/ui/src/**\/*.test.ts` names `packages/ui/src`, which is enough to know
 * the run's tests live in that package. `**\/*.test.ts` names nothing above the root
 * and is dropped: treating it as a hint would mark every workspace member as the
 * project and undo their detection entirely.
 */
export function testIncludeRoots(include: unknown, projectRoot: string): string[] {
  if (!Array.isArray(include)) return [];
  const dirs = new Set<string>();
  for (const pattern of include) {
    if (typeof pattern !== "string" || pattern.startsWith("!")) continue;
    const literal = pattern.slice(0, firstWildcard(pattern));
    const slash = literal.replace(/\\/g, "/").lastIndexOf("/");
    if (slash <= 0) continue; // Nothing above the root — no information.
    dirs.add(path.resolve(projectRoot, literal.slice(0, slash)));
  }
  return [...dirs];
}

/**
 * The files `test.setupFiles` names, resolved as Vitest resolves them (from the run
 * root: a package request first, then a path), in the spelling given and in the real
 * path's spellings, since Vite reports a module by its real path.
 *
 * Vitest evaluates every setup file in Vite whatever `server.deps.external` says, so
 * the ownership policy treats them as entries (see decideFile in native/ownership.mjs).
 */
export function setupEntryFiles(setupFiles: unknown, projectRoot: string): string[] {
  const list = Array.isArray(setupFiles) ? setupFiles : [setupFiles];
  const req = createRequire(path.join(projectRoot, "package.json"));
  const files = new Set<string>();
  for (const entry of list) {
    if (typeof entry !== "string" || entry === "") continue;
    let file: string;
    if (entry.startsWith("file:")) {
      file = fileURLToPath(entry);
    } else if (path.isAbsolute(entry)) {
      file = entry;
    } else {
      try {
        file = req.resolve(entry);
      } catch {
        file = path.resolve(projectRoot, entry);
      }
    }
    files.add(path.resolve(file));
    // A missing file is left to Vitest, which reports it by name when it runs it.
    // Both real-path spellings: Node's (`realpathSync`, the one Module._cache and
    // canonicalDir use) and the OS's (`realpathSync.native`), which differ on Windows
    // for 8.3 short names (#399).
    if (fs.existsSync(file)) {
      // Node's spelling (fs.realpathSync), the one Module._cache and canonicalDir use.
      files.add(fs.realpathSync(file));
      // The OS's spelling (realpathSync.native), which differs on Windows for 8.3 short names.
      files.add(fs.realpathSync.native(file));
    }
  }
  return [...files];
}

/**
 * Where a glob stops being a literal path.
 *
 * `!`, `+` and `@` only introduce a pattern as part of an extglob — `@(a|b)` — and
 * are ordinary characters otherwise. Treating them as wildcards on their own cut
 * `packages/@scope/ui/**\/*.test.ts` down to `packages/`, which would have named the
 * whole workspace as the project and switched detection off for every member of it.
 */
function firstWildcard(pattern: string): number {
  const plain = pattern.search(/[*?[{]/);
  const extglob = pattern.search(/[!+@]\(/);
  if (plain === -1) return extglob === -1 ? pattern.length : extglob;
  return extglob === -1 ? plain : Math.min(plain, extglob);
}

/** The nearest directory at or above `from` holding a package.json, or null. */
function nearestPackageDir(from: string): string | null {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * The `transform` option in either shape: an array of packages to compile, or an
 * object naming those and the ones to leave alone.
 *
 * `exclude` overrides everything — auto-detection, the closure walk, and the engine's
 * built-in toolchain and infrastructure lists. Those built-in lists are names the
 * engine learned from packages that broke, which means they are only ever as current
 * as the last release; `exclude` is the same decision, handed to the project.
 */
export function normalizeTransformOption(option: unknown): {
  include: string[];
  exclude: string[];
} {
  const names = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v !== "") : [];
  if (Array.isArray(option)) return { include: names(option), exclude: [] };
  if (option && typeof option === "object") {
    const shape = option as { include?: unknown; exclude?: unknown };
    const exclude = names(shape.exclude);
    // Excluding a package the same config also asks to transform is a contradiction;
    // the safer reading wins, since the cost of not compiling something is a legible
    // syntax error and the cost of compiling the wrong thing is a crash inside Babel.
    return { include: names(shape.include).filter((n) => !exclude.includes(n)), exclude };
  }
  return { include: [], exclude: [] };
}

function resolvePackageVersion(packageName: string, projectRoot: string): string | null {
  const req = createRequire(path.join(projectRoot, "package.json"));
  try {
    return (req(`${packageName}/package.json`) as { version?: string }).version ?? null;
  } catch {
    return null;
  }
}

/**
 * Whether to resolve tsconfig `paths` the way Expo's Metro does. Expo CLI enables
 * tsconfig path aliases by default (`experiments.tsconfigPaths`, docs.expo.dev/guides/
 * typescript), and the SDK 57 template imports its own components through `@/…`, so
 * without this a new Expo project's first component test fails to resolve. Bare React
 * Native's Metro does not, so neither does this. Vite resolves tsconfig paths itself
 * when `resolve.tsconfigPaths` is on.
 *
 * False when it is not an Expo project, has no tsconfig, opted out, or the user set
 * `resolve.tsconfigPaths` themselves.
 */
export function expoTsconfigPaths(projectRoot: string, userTsconfigPaths: unknown): boolean {
  if (userTsconfigPaths !== undefined) return false;
  const read = (file: string): string | null => {
    try {
      return fs.readFileSync(path.join(projectRoot, file), "utf8");
    } catch {
      return null;
    }
  };
  let manifest: { dependencies?: object; devDependencies?: object } = {};
  try {
    manifest = JSON.parse(read("package.json") ?? "{}");
  } catch {
    return false;
  }
  if (!("expo" in { ...manifest.dependencies, ...manifest.devDependencies })) return false;
  const tsconfig = read("tsconfig.json");
  if (tsconfig === null) return false;
  try {
    const app = JSON.parse(read("app.json") ?? "{}") as {
      expo?: { experiments?: { tsconfigPaths?: unknown } };
    };
    if (app.expo?.experiments?.tsconfigPaths === false) return false;
  } catch {
    // An unreadable app.json leaves Expo's default in place.
  }
  return true;
}

/**
 * One line, once per process, stating which engine this run actually uses.
 * Tests pass either way; a team that believes it's exercising real React Native
 * while running the mock (or vice versa) must be able to see it in every log.
 * Guarded via globalThis (like the require-hook install) so workspace setups
 * that call config() per project print it once.
 *
 * Written to stderr: this is the plugin's only unconditional output, and stdout
 * must stay parseable for pipelines like `vitest --reporter=json > results.json`.
 */
function printEngineBanner(
  engine: "mock" | "native",
  platform: string,
  projectRoot: string,
  presetNames: readonly string[],
  hotRuntime = false,
  ownershipModel?: string,
  nodeMocks = false,
): void {
  // Once per process, so a multi-project run prints the first project's line only: its
  // engine, runtime and presets, which another project may not share. Naming each
  // project's would need the project's name, which config() does not reliably have.
  const g = globalThis as { __vitest_native_banner_printed?: boolean };
  if (g.__vitest_native_banner_printed) return;
  g.__vitest_native_banner_printed = true;
  // The presets are named because they are applied automatically, and each replaces a
  // whole library: an app that drives a real navigator gets the navigation preset's
  // pass-through NavigationContainer, and nothing else in the log points at it. Under
  // the native engine `presetNames` is the list its workers are handed; under the mock
  // engine, the same selection recomputed (see mockEnginePresetNames). The project's
  // own preset modules are named as the config names them.
  const mocked = presetNames.length > 0 ? ` · mocked: ${presetNames.join(", ")}` : "";
  if (engine === "native") {
    const rn = resolvePackageVersion("react-native", projectRoot);
    // The runtime is named because it is chosen automatically: a test that passes
    // alone but fails after other files is the hot-runtime signal, and this is the
    // line that tells someone reading the log that it is in play.
    const runtime = hotRuntime ? ", hot runtime" : "";
    const model = ownershipModel ? `, experimental.ownershipModel: ${ownershipModel}` : "";
    // Named whether set or implied ('resolution' turns it on): it changes what a vi.mock
    // reaches, and why a require can fail with MOCK_NOT_SEEN_BY_NODE.
    const mocks = nodeMocks
      ? `, experimental.nodeMocks${ownershipModel === "resolution" && model ? " (implied)" : ""}`
      : "";
    console.error(
      `[vitest-native] engine: native — real react-native${rn ? `@${rn}` : ""}${mocked} (platform ${platform}${runtime}${model}${mocks})`,
    );
  } else {
    console.error(
      `[vitest-native] engine: mock — React Native reimplementation, cross-checked against real RN${mocked} (platform ${platform})`,
    );
  }
}

/**
 * The presets a mock-engine worker applies, for the banner. An array is the list the
 * workers are handed (the project context's `presetNames`). Otherwise each worker
 * detects its own (setup.ts: every auto-detected preset not switched off), so this is
 * a second computation of that list, not a read of it: both read AUTO_DETECT_PRESETS
 * through presetForInstalled, from the same project root, and agree as long as the
 * package resolves the same way from the main process and the worker. The native
 * engine's banner prints the list its workers are handed.
 */
function mockEnginePresetNames(
  listed: readonly Preset[] | null,
  presetsOption: unknown,
  projectRoot: string,
): string[] {
  if (listed) return listed.map((p) => p.name);
  const disabled = disabledPresetNames(presetsOption);
  // Diagnostics off: the workers log the detection themselves.
  return autoDetectPresetNames(projectRoot, false).filter((n) => !disabled.has(n));
}

/** The major of a version string, or NaN. */
/** The unsupported React Native and Expo SDK warnings already printed in this process. */
const warnedExpoProblems = new Set<string>();

function majorOf(version: string | null | undefined): number {
  return Number(version?.replace(/^[^0-9]*/, "").split(".")[0]);
}

/**
 * The names React Native's index exports.
 *
 * They cannot be read with a normal import: the index is Flow source, and its
 * exports are lazy getters that neither a bundler nor cjs-module-lexer can see.
 * They also cannot be read by requiring the module here — that would execute React
 * Native inside the Vite process, before any of the engine's globals exist.
 *
 * So they are parsed out of the `module.exports = { … }` object literal, whose
 * members sit at one indentation level. React Native uses three member shapes
 * there: lazy getters (`get View() {`), method shorthand
 * (`unstable_batchedUpdates<T>(fn) {`), and plain properties (`Systrace: …`).
 * A name missed here surfaces immediately as "does not provide an export named X"
 * rather than silently, and the facade's export surface is asserted against the
 * real module in the native suite, across every React Native version in CI.
 */
export function parseReactNativeExports(indexSource: string): string[] {
  const start = indexSource.indexOf("module.exports = {");
  if (start === -1) return [];
  // Only the object literal, which closes at the first unindented brace (`} as
  // ReactNativePublicAPI;`): code after it (`Object.defineProperty(module.exports,
  // …)` blocks) sits at the same indentation, and its keys are not members.
  const end = indexSource.slice(start).search(/^\}/m);
  const body = end === -1 ? indexSource.slice(start) : indexSource.slice(start, start + end);
  const matches = [...body.matchAll(/^ {2}(?:get\s+)?([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*[(:,]/gm)];
  const members = new Set<string>();
  for (const match of matches) {
    const name = match[1];
    if (name !== "default" && name !== "__esModule" && name !== "get") members.add(name);
  }
  return [...members];
}

/** The part of Vitest's resolved coverage options that picks the provider. */
interface CoverageProviderConfig {
  provider?: string;
  customProviderModule?: string;
  enabled?: boolean;
}

/**
 * Coverage of the files Node compiles (native/coverage-v8.mjs): `@vitest/coverage-v8`,
 * told how to read them.
 *
 * Under the native engine, Node runs part of a project's own source: workspace packages
 * written for React Native, and app source a test reaches through `require()`. V8 counts
 * what ran, which for those files is Babel's output, while @vitest/coverage-v8 maps
 * counts back through Vite's transform of the file. Vite does not own those files (the
 * plugin refuses them, see transform below), so the provider fell back to parsing the
 * original TypeScript, failed, and left the file out: "Failed to parse … Excluding it
 * from coverage". The provider installed here is @vitest/coverage-v8 with that one step
 * answered from Node's compiled output and its inline source map.
 *
 * Set on Vitest's resolved options, before Vitest loads the provider: coverage options
 * belong to the root config, and a monorepo often configures this plugin only in its
 * projects. Only `provider: 'v8'` (Vitest's default) is replaced; Istanbul and custom
 * providers are left as configured. The test workers load the same @vitest/coverage-v8
 * runtime either way.
 */
function useNativeCoverageProvider(coverage: CoverageProviderConfig | undefined): boolean {
  if (!coverage) return false;
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const module = path.resolve(dir, "native/coverage-v8.mjs");
  // Only for a run with coverage on (`--coverage` is resolved by now): with it off, the
  // options stay as configured for anything that reads them. Coverage switched on later
  // from watch mode or the UI keeps the stock provider, whose workers were not started
  // with source maps (carriesSourceMap) and so could not be mapped anyway.
  if (coverage.provider === "v8" && coverage.enabled === true) {
    coverage.provider = "custom";
    coverage.customProviderModule = module;
  }
  // Whether this run's coverage goes through it: another project may have switched it.
  return coverage.enabled === true && coverage.customProviderModule === module;
}

/**
 * The Metro asset-module generator (native/assets.mjs). It ships as runtime `.mjs`
 * for the Node hooks, so — like the registry builder below — it is reached through a
 * computed dynamic import: a static specifier would bundle a second copy into the
 * plugin entry.
 */
let assetModules: AssetModules | null = null;
async function loadAssetModules(): Promise<AssetModules> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  return (await import(pathToFileURL(path.resolve(dir, "native/assets.mjs")).href)) as AssetModules;
}

interface BridgeProject {
  provide(key: string, value: unknown): void;
  vite: {
    environments: Record<string, unknown>;
    config: { root: string; server?: { fs?: { allow?: readonly string[] } } } & object;
  };
  _transformService?: {
    fetch(
      url: string,
      importer: string | undefined,
      environment: unknown,
      cacheFs: boolean,
    ): Promise<{ file?: string } & Record<string, unknown>>;
  };
  config: { env?: Record<string, string> };
}

/**
 * The main-process half of the require bridge (native/bridge-server.mjs) for one project:
 * it answers a worker's synchronous fetch with Vitest's own fetch (the one the worker's
 * module runner makes, externalization included), for files the project's ownership
 * policy gives to Vite only.
 */
async function startRequireBridge(project: BridgeProject, vitest: unknown): Promise<void> {
  const { startBridgeServer, BRIDGE_PROVIDE_KEY } = (await import(
    pathToFileURL(
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), "native/bridge-server.mjs"),
    ).href
  )) as {
    startBridgeServer: (options: {
      fetch: (url: string, importer: string | undefined, environment: string) => Promise<object>;
      mayServe: (file: string) => boolean;
      root: string;
    }) => Promise<{ endpoint: string; token: string; close(): Promise<void> }>;
    BRIDGE_PROVIDE_KEY: string;
  };
  // The directories Vite serves project files from (server.fs.allow: by default the
  // workspace root, so a monorepo's sibling packages are inside): nothing outside them is
  // Vite's to evaluate for Node, whatever the policy says.
  const allow = project.vite.config.server?.fs?.allow ?? [];
  const roots = allow.length > 0 ? [...allow] : [project.vite.config.root];
  // In the real-path spelling mayServe compares files in (a Windows short name expanded).
  const realRoots = roots.map((root) =>
    fs.existsSync(root) ? fs.realpathSync.native(root) : root,
  );
  const inRoots = (file: string) =>
    realRoots.some((root) => {
      const relative = path.relative(root, file);
      return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
    });
  // Vite's own rule for which files may be loaded (server.fs.allow and server.fs.deny, so
  // `.env` and keys are refused), from the Vite that runs the project.
  const { isFileLoadingAllowed } = (await import("vite")) as unknown as {
    isFileLoadingAllowed?: (config: object, file: string) => boolean;
  };
  if (typeof isFileLoadingAllowed !== "function") {
    throw new VitestNativeError(
      "BRIDGE_CONTRACT_CHANGED",
      `experimental.ownershipModel 'resolution' needs Vite's isFileLoadingAllowed, which this Vite does not export.`,
    );
  }
  const server = await startBridgeServer({
    root: project.vite.config.root,
    fetch: async (url, importer, environmentName) => {
      const transform = project._transformService;
      const environment = project.vite.environments[environmentName];
      if (typeof transform?.fetch !== "function" || environment === undefined) {
        throw new VitestNativeError(
          "BRIDGE_CONTRACT_CHANGED",
          `Vitest's per-project fetch (${environment === undefined ? `environment ${environmentName}` : "_transformService"}) is not where this version of vitest-native expects it`,
        );
      }
      return transform.fetch(url, importer, environment, false);
    },
    // What the server may answer: a file inside the directories Vite serves and allowed by
    // Vite's own rules. Which of Node's requires the bridge takes over is the worker's
    // decision (the ownership policy); for the imports of a module it evaluates, Vitest's
    // own fetch decides, as for any import: an inlined dependency is code, an installed
    // package is externalized (decided before anything is transformed).
    // An installed package (anywhere: pnpm's and bun's stores, `npm link`) is answered as
    // any import of it is; Vitest externalizes it from its id, before transforming it.
    mayServe: (file) => {
      if (/[\\/]node_modules[\\/]/.test(file)) return true;
      // Vite's spelling of the file: its real path (a Windows 8.3 short name such as
      // RUNNER~1 expanded, which Vite refuses outright) with forward slashes, as Vite
      // passes its own checks and holds server.fs.allow.
      const real = (fs.existsSync(file) ? fs.realpathSync.native(file) : file).replace(/\\/g, "/");
      return inRoots(real) && isFileLoadingAllowed(project.vite.config, real);
    },
  });
  project.provide(BRIDGE_PROVIDE_KEY, { endpoint: server.endpoint, token: server.token, roots });
  (vitest as { onClose?: (fn: () => unknown) => void }).onClose?.(() => server.close());
}

interface BuiltRegistries {
  registry: string;
  libraryRegistry: string | null;
}

/**
 * Build (or reuse) the precompiled React Native registry for a project.
 *
 * The builder ships as runtime `.mjs` next to this file (it is also imported by the
 * native setup file, which Node loads directly), so it is reached through a computed
 * dynamic import rather than a static one — a static specifier would bundle a second
 * copy into the plugin entry. Returns the registry paths (React Native's, and the
 * library registry layered on it when `libraryEntries` names any), or null when React
 * Native's could not be produced, in which case the engine keeps loading RN file by
 * file.
 */
interface RegistryOptions {
  projectRoot: string;
  platform: string;
  reactNativeVersion: string;
  assetExts: string[];
  sourceExts: string[];
  diagnostics: boolean;
  resolverInputs?: ResolverInputs;
  libraryEntries?: string[];
}

async function buildRegistryFor(options: RegistryOptions): Promise<BuiltRegistries | null> {
  try {
    return (await loadRegistryProcess()).buildRegistryFor(options);
  } catch (error) {
    try {
      const dir = path.dirname(fileURLToPath(import.meta.url));
      const module = (await import(
        pathToFileURL(path.resolve(dir, "native/registry.mjs")).href
      )) as {
        _warnRegistryUnavailable: (reason: unknown) => void;
      };
      module._warnRegistryUnavailable((error as Error)?.message ?? error);
    } catch {
      // The registry module itself could not load, so its once-per-cause reporter
      // is unavailable. This last-resort warning must still make the performance
      // fallback visible regardless of diagnostics mode.
      console.warn(
        `[vitest-native] (native) could not precompile the React Native registry ` +
          `(${(error as Error)?.message ?? error}); using slower per-file module loading.`,
      );
    }
    return null;
  }
}

/** The registry-process module, reached as buildRegistryFor explains. */
async function loadRegistryProcess(): Promise<{
  buildRegistryFor: (o: RegistryOptions) => Promise<BuiltRegistries | null>;
  startRegistryBuild: (o: RegistryOptions) => StartedRegistries;
  settleRegistryBuilds: (budgetMs: number, state: { cancelled: boolean }) => Promise<void>;
  isCI: () => boolean;
  registryWaitForced: () => boolean;
}> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  return import(pathToFileURL(path.resolve(dir, "native/registry-process.mjs")).href);
}

interface StartedRegistries {
  registry?: string | null;
  libraryRegistry?: string | null;
  pending?: { file: string; since: number };
  wait?: true;
}

/**
 * The warm registries, or the registry this cache miss is compiling in the background
 * (startRegistryBuild in native/registry-process.mjs), or `wait` when only the library
 * registry is missing and is built first. None of them when none is available.
 */
async function startRegistryFor(options: RegistryOptions): Promise<StartedRegistries> {
  try {
    return (await loadRegistryProcess()).startRegistryBuild(options);
  } catch (error) {
    console.warn(
      `[vitest-native] (native) could not precompile the React Native registry ` +
        `(${(error as Error)?.message ?? error}); using slower per-file module loading.`,
    );
    return {};
  }
}

/** Recommended-floor warnings already printed in this process. */
const warnedRecommended = new Set<string>();

/** Vitest instances whose close already settles the background registry builds. */
const registrySettlers = new WeakSet<object>();

interface ProjectMetroProfile {
  framework: "expo" | "react-native" | "fallback";
  configPath: string | null;
  sourceExts: readonly string[];
  assetExts: readonly string[];
  resolverMainFields: readonly string[];
  conditionNames: readonly string[];
  customResolver: boolean;
  provenance: string;
}

/** Load declarative Metro data without retaining Metro/Expo in Vite's process. */
async function loadProjectMetroProfile(options: {
  projectRoot: string;
  platform: "ios" | "android";
  configFile?: string;
}): Promise<{ profile: ProjectMetroProfile; evidence: { durationMs?: number; rss?: number } }> {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const module = (await import(
    pathToFileURL(path.resolve(dir, "native/metro-profile.mjs")).href
  )) as {
    loadMetroProfile: (input: typeof options) => Promise<{
      profile: ProjectMetroProfile;
      evidence: { durationMs?: number; rss?: number };
    }>;
  };
  return module.loadMetroProfile(options);
}

/**
 * The config this plugin returns, typed as Vite's: nativeEngineConfig builds it from
 * plain objects (its `test` section is Vitest's), which TypeScript cannot match to
 * Vite's `UserConfig` structurally.
 */
/**
 * The key a project's ownership state is kept under on its own Vite config (#998). One
 * reactNative() can serve several Vitest projects (`extends: true`), and the run's test
 * files can replace one project's policy in configureVitest, so nothing reads a policy
 * from the plugin: each reader finds its project's here, through the project's resolved
 * Vite config (the transform hook's environment, jest-compat's configResolved, the
 * coverage provider's project, configureVitest's project).
 */
const OWNERSHIP_KEY = "vitestNativeOwnership";

/** A project's ownership state (OWNERSHIP_KEY). */
interface ProjectOwnership {
  policy: NativeOwnershipPolicy;
  /** The peers only the test and setup files could load, when there are any. */
  testPeers?: {
    peers: string[];
    /** Which of the peers `imports` load (detection's probe mode). */
    loadedBy: (imports: ReadonlySet<string>) => string[];
    derive: (testImports: ReadonlySet<string>) => DerivedOwnership;
    truncated: (found: ReadonlySet<string>) => void;
  };
  /** The transform cache key, and how it is made for an amended context. */
  cacheKey?: string;
  rekey?: (ref?: string) => string;
}

/** The ownership state config() left on a project's Vite config, or a named error. */
function projectOwnership(config: unknown, reader: string): ProjectOwnership {
  const holder = (config as Record<string, unknown> | null | undefined)?.[OWNERSHIP_KEY];
  if (!holder) {
    throw new VitestNativeError(
      "CONTEXT_INVALID",
      `the project context is invalid (${reader}): the Vite config of the project at ` +
        `${(config as { root?: string } | null | undefined)?.root ?? "an unknown root"} has no ` +
        `ownership policy from vitest-native's config hook. Report this, with the Vitest ` +
        `config, as a vitest-native bug.`,
    );
  }
  return holder as ProjectOwnership;
}

function asCompatibleViteConfig(config: object): Omit<UserConfig, "plugins"> {
  return config as unknown as Omit<UserConfig, "plugins">;
}

/** The parts of a Vitest project the worker conditions are computed from. */
interface VitestProjectForConditions {
  config: { execArgv?: unknown; env?: Record<string, string | undefined> };
  vite?: {
    config?: { isProduction?: boolean; ssr?: { resolve?: { conditions?: readonly string[] } } };
  };
}

/**
 * The CommonJS conditions Node applies in this project's workers, computed the way
 * Vitest builds a worker's arguments (`resolveConditions` in its pool, Vite 6+): the
 * SSR conditions Vite resolved, as `--conditions` flags, then the project's
 * `test.execArgv`. Only profiling flags of this process's own `execArgv` reach a
 * worker, never its conditions. A worker, thread or fork, also applies the
 * `NODE_OPTIONS` of the environment it is given: the project's `test.env`, else this
 * process's. Node's defaults complete the set; `react-native` is the resolver's own.
 */
function finishResolverInputs(
  pending: Omit<ResolverInputs, "conditions">,
  project: VitestProjectForConditions,
): ResolverInputs {
  const viteConfig = project.vite?.config;
  const production = viteConfig?.isProduction === true;
  const vite = [...new Set(viteConfig?.ssr?.resolve?.conditions ?? [])]
    .filter((c) => (c === "production" ? production : c === "development" ? !production : true))
    .map((c) => (c === "development|production" ? (production ? "production" : "development") : c));
  const execArgv = Array.isArray(project.config.execArgv)
    ? project.config.execArgv.filter((a): a is string => typeof a === "string")
    : [];
  const env = project.config.env ?? {};
  const nodeOptions = Object.hasOwn(env, "NODE_OPTIONS")
    ? env.NODE_OPTIONS
    : process.env.NODE_OPTIONS;
  const conditions = new Set<string>(nodeDefaultConditions(process.features));
  for (const c of [
    ...vite,
    ...conditionsIn(execArgv),
    ...conditionsIn(nodeOptionsList(nodeOptions)),
  ]) {
    if (c !== "react-native") conditions.add(c);
  }
  return {
    ...pending,
    preserveSymlinks:
      execArgv.includes("--preserve-symlinks") ||
      nodeOptionsList(nodeOptions).includes("--preserve-symlinks"),
    conditions: [...conditions].sort(),
  };
}

/** Fields of every context this process wrote, by reference. */
const writtenContexts = new Map<string, ProjectContextFields>();

/**
 * The worker environment for one project: its fields become one context file, and
 * workers get only the reference. `env` (the memory plan, read back from the config)
 * passes through.
 */
function withProjectContext(
  fields: ProjectContextFields,
  env: Record<string, string>,
  projectRoot: string,
): Record<string, string> {
  const ref = writeProjectContext(fields, cacheRootFor(projectRoot));
  writtenContexts.set(ref, fields);
  return { ...env, [CONTEXT_ENV]: ref };
}

/**
 * A written context's fields minus the registries', for Vitest's module-cache key.
 * Whether the registries are warm, compiling or absent changes how workers load React
 * Native and libraries through Node, never what Vite transforms, so a run that found
 * the cache cold must not key every module differently from the warm run after it.
 */
function registryNeutralContext(ref: string): ProjectContextFields | undefined {
  const fields = writtenContexts.get(ref);
  if (!fields) return undefined;
  const {
    registry: _registry,
    registryPending: _pending,
    libraryRegistry: _library,
    ...rest
  } = fields;
  return rest as ProjectContextFields;
}

/** What config() derives from detection: the packages, Vite's directories and the policy. */
type DerivedOwnership = {
  ecosystem: string[];
  projectDirs: string[];
  scanFoundDependencies: [string, string, string][];
  policy: NativeOwnershipPolicy;
  unloadedPeers: string[];
};

/** The same context with `changes` applied, written as its own file. */
function amendProjectContext(
  ref: string,
  changes: Partial<ProjectContextFields>,
  projectRoot: string,
): string {
  const current = writtenContexts.get(ref) ?? projectContext(ref);
  if (!current) throw new VitestNativeError("CONTEXT_INVALID", `no project context at ${ref}`);
  const fields = { ...current, ...changes } as ProjectContextFields;
  const next = writeProjectContext(fields, cacheRootFor(projectRoot));
  writtenContexts.set(next, fields);
  return next;
}

/**
 * Settings that were `VITEST_NATIVE_*` environment variables before the project
 * context. Set by hand in the shell or `test.env`, they no longer reach the workers,
 * so the plugin says so once.
 */
const RETIRED_VARIABLES = new Set(
  (
    "PLATFORM DIAGNOSTICS PROJECT_ROOT RN_VERSION TRANSFORM SOURCE_EXTS ASSET_EXTS " +
    "HOT_PRESERVE_GLOBALS RN_REGISTRY OWNERSHIP PROJECT_DIRS REQUIRE_ALIASES " +
    "REQUIRE_ALIASES_SKIPPED PRESET_NAMES PRESET_CONFIG PRESET_EXPORTS PRESET_MODULES " +
    "PRESET_DISABLED MOCKS RN_NATIVE_MODULES RN_NATIVE_MODULE_SPECS NATIVE_MODULES"
  )
    .split(" ")
    .map((name) => `VITEST_NATIVE_${name}`),
);
let warnedRetired = false;
function warnRetiredVariables(...sources: Array<Record<string, unknown> | undefined>): void {
  if (warnedRetired) return;
  const found = [
    ...new Set(
      sources.flatMap((env) => Object.keys(env ?? {}).filter((k) => RETIRED_VARIABLES.has(k))),
    ),
  ];
  if (found.length === 0) return;
  warnedRetired = true;
  console.warn(
    `[vitest-native] ${found.join(", ")} ${found.length === 1 ? "is" : "are"} set but no ` +
      `longer read: workers take their configuration from reactNative()'s options, ` +
      `through the project context. Set the matching option instead.`,
  );
}

/**
 * Synchronously resolve the export-names of presets whose package is installed.
 * Used by the native-engine config path (which can't await the factory imports)
 * to tell the native setup file which preset mocks to build. Returns deduped
 * preset names (e.g. ["reanimated", "navigation"]).
 */
function autoDetectPresetNames(projectRoot: string, diagnostics: boolean): string[] {
  const req = createRequire(path.join(projectRoot, "package.json"));
  const names = new Set<string>();
  for (const [pkgName, exportName] of Object.entries(AUTO_DETECT_PRESETS)) {
    if (presetForInstalled(pkgName, req) !== null) {
      names.add(exportName);
      if (diagnostics) {
        console.log(`[vitest-native] Auto-detected ${pkgName} → enabled ${exportName} preset`);
      }
    } else if (diagnostics) {
      console.log(
        `[vitest-native] Checked for ${pkgName}: not installed or tests itself, skipping preset`,
      );
    }
  }
  return [...names];
}

/**
 * `resolution` is the extension profile the plugin already settled on — Metro's when
 * metroConfig is on, the built-in one otherwise — so it is computed in one place.
 */
async function resolveOptions(
  options: VitestNativeOptions = {},
  projectRoot: string | undefined,
  resolution: { extensions: string[]; assetExts: string[] },
): Promise<ResolvedOptions> {
  const platform = options.platform ?? "ios";
  const diagnostics = options.diagnostics ?? false;
  const engine: "mock" | "native" = options.engine === "native" ? "native" : "mock";

  // An array replaces auto-detection; an object keeps it and switches named presets
  // off; omitting it auto-detects everything.
  const root = projectRoot ?? process.cwd();
  const { listed, modulePaths } = selectPresets(options.presets, root);
  let builtIn: Preset[];
  if (listed) {
    builtIn = listed;
  } else {
    const detected = await autoDetectPresets(diagnostics, root);
    const disabled = disabledPresetNames(options.presets);
    builtIn = detected.filter(
      (p) => !disabled.has(p.name) && autoDetectedPresetApplies(p.name, engine, options.presets),
    );
  }
  const presets = [...builtIn, ...(await loadPresetModules(modulePaths, root))];

  return {
    platform,
    engine,
    diagnostics,
    extensions: resolution.extensions,
    presets,
    mocks: options.mocks ?? {},
    assetExts: resolution.assetExts,
  };
}

/**
 * All named exports from the react-native mock that virtual subpath
 * modules should re-export. Kept in sync with registry.ts.
 */
const RN_EXPORT_NAMES = [
  // Components
  "View",
  "Text",
  "Image",
  "TextInput",
  "ScrollView",
  "FlatList",
  "SectionList",
  "Modal",
  "Pressable",
  "TouchableOpacity",
  "TouchableHighlight",
  "TouchableWithoutFeedback",
  "TouchableNativeFeedback",
  "ActivityIndicator",
  "Button",
  "Switch",
  "RefreshControl",
  "StatusBar",
  "SafeAreaView",
  "KeyboardAvoidingView",
  "ImageBackground",
  "VirtualizedList",
  "InputAccessoryView",
  "DrawerLayoutAndroid",
  // APIs
  "Platform",
  "Dimensions",
  "StyleSheet",
  "Animated",
  "Alert",
  "Linking",
  "AppState",
  "AssetRegistry",
  "Keyboard",
  "BackHandler",
  "Vibration",
  "PermissionsAndroid",
  "Appearance",
  "PixelRatio",
  "LayoutAnimation",
  "Clipboard",
  "Share",
  "AccessibilityInfo",
  "InteractionManager",
  "PanResponder",
  "ToastAndroid",
  "ActionSheetIOS",
  "LogBox",
  "Easing",
  "I18nManager",
  "DeviceEventEmitter",
  "useAppState",
  "useVerticalBarEdgeIOS",
  "useColorScheme",
  "useWindowDimensions",
  // Native
  "NativeModules",
  "TurboModuleRegistry",
  "UIManager",
  "NativeEventEmitter",
  "NativeAppEventEmitter",
  "EventEmitter",
  "NativeComponentRegistry",
  "requireNativeComponent",
  // Additional
  "AppRegistry",
  "VirtualizedSectionList",
  "Touchable",
  "processColor",
  "findNodeHandle",
  "PlatformColor",
  "DynamicColorIOS",
  "Settings",
  "DeviceInfo",
  "useAnimatedValue",
  "useAnimatedValueXY",
  "useAnimatedColor",
  "RootTagContext",
  "ReactNativeVersion",
  "Systrace",
  "DevSettings",
  "Networking",
  "unstable_batchedUpdates",
  "registerCallableModule",
  "codegenNativeCommands",
  "codegenNativeComponent",
  "UTFSequence",
  "ProgressBarAndroid",
  "PushNotificationIOS",
  "NativeDialogManagerAndroid",
  "usePressability",
];

/**
 * A file inside a React Native ecosystem package under node_modules — one whose
 * package NAME begins with `react-native` (with or without a scope, so
 * `@shopify/react-native-skia` counts), or whose scope begins with `@react-native`.
 *
 * The name must BEGIN with it, which is what separates this from the substring test
 * it replaced: `eslint-plugin-react-native` and a project directory called
 * `react-native-app` both contain the words without being React Native packages.
 */
/**
 * Two copies of React in one test process produce a null hooks dispatcher, which
 * surfaces as `Cannot read properties of null (reading 'use')` — usually wrapped by
 * React Native Testing Library as "Trying to detect host component names triggered the
 * following error", whose own advice is only that something is wrong with the
 * configuration. `resolve.dedupe` prevents it in the normal case; this reports the
 * cases dedupe cannot reach, such as a nested install, so the cause is named rather
 * than discovered.
 *
 * Pure and exported for testing: `resolve` is the resolver, so the check can be
 * exercised without building a broken node_modules tree.
 */
export function findDuplicateReact(
  resolve: (specifier: string, from: string) => string | null,
  projectRoot: string,
  consumers: string[],
): { projectCopy: string; otherCopy: string; consumer: string } | null {
  const projectCopy = resolve("react/package.json", projectRoot);
  if (!projectCopy) return null;
  for (const consumer of consumers) {
    const consumerRoot = resolve(`${consumer}/package.json`, projectRoot);
    if (!consumerRoot) continue;
    const otherCopy = resolve("react/package.json", consumerRoot);
    if (otherCopy && otherCopy !== projectCopy) {
      return { projectCopy, otherCopy, consumer };
    }
  }
  return null;
}

// A suite using top-level jest.mock() needs jestMockTransform() to hoist it. Without
// that plugin the call runs AFTER the imports it is meant to intercept, so the mock
// silently does not apply and the test fails comparing real output to expected mock
// output — with nothing pointing at the cause. Detected during transform and reported
// once, since the whole suite has the same fix.
const HAS_JEST_MOCK_CALL = /\bjest\s*\.\s*(?:mock|unmock|doMock|doUnmock)\s*\(/;
const RN_ECOSYSTEM_PATH =
  /[\\/]node_modules[\\/](?:@react-native[^\\/]*[\\/][^\\/]+|(?:@[^\\/]+[\\/])?react-native[^\\/]*)[\\/]/;

/** Fast membership check for leaf-name lookups on subpath imports. */
const RN_EXPORT_NAME_SET = new Set(RN_EXPORT_NAMES);

/**
 * The bare package name of an import specifier ("@scope/pkg/sub" → "@scope/pkg",
 * "pkg/sub" → "pkg"). Mirrors native/match.mjs for the Vite-graph side.
 */
function packageNameOf(specifier: string): string {
  if (specifier.startsWith("@")) {
    const [scope, name] = specifier.split("/");
    return name ? `${scope}/${name}` : specifier;
  }
  return specifier.split("/")[0];
}

/**
 * The leaf module name a subpath import points at ("pkg/lib/Swipeable" or
 * "react-native/Libraries/Utilities/Platform.ios.js" → "Platform"), used to pick
 * the matching export off the mock. Mirrors native/match.mjs.
 */
function subpathLeafOf(specifier: string): string | null {
  const base = specifier.split("/").pop();
  if (!base) return null;
  return base.split(".")[0] || null;
}

/**
 * Deep entries of preset packages that are deliberately Node-safe and must NOT
 * be shadowed (test utilities and tooling entry points). Mirrors
 * native/match.mjs.
 */
const UTILITY_SUBPATH_LEAVES = new Set(["jest-utils", "jestSetup", "mock", "plugin"]);

function isUtilitySubpath(specifier: string): boolean {
  const leaf = subpathLeafOf(specifier);
  if (leaf !== null && UTILITY_SUBPATH_LEAVES.has(leaf)) return true;
  // A package's `jest/` directory is its test tooling, as in native/match.mjs.
  const pkg = packageNameOf(specifier);
  return pkg !== specifier && specifier.slice(pkg.length + 1).split("/")[0] === "jest";
}

/** Check if a value (or any nested value) contains functions. */
function containsFunctions(value: unknown, visited = new WeakSet()): boolean {
  if (typeof value === "function") return true;
  if (value === null || typeof value !== "object") return false;
  if (visited.has(value as object)) return false;
  visited.add(value as object);
  for (const v of Object.values(value as Record<string, unknown>)) {
    if (containsFunctions(v, visited)) return true;
  }
  return false;
}

/**
 * Vitest plugin for React Native.
 *
 * Handles platform-specific module resolution, Metro-shaped asset modules, preset virtual
 * modules, and automatic setup-file injection so tests can run against
 * React Native code in a Node/JSDOM environment.
 */
/**
 * Fields that select a different FORMAT of the same code — an ESM build beside a CJS
 * one. Vite prefers them, Node reads `main`, and the two builds are interchangeable,
 * so pointing Vite at `main` costs nothing and collapses the pair into one instance.
 *
 * `react-native` is deliberately NOT here. That field selects a different
 * IMPLEMENTATION — the native build rather than the web one — and Metro resolves it
 * ahead of `main`, so the engine must too (see tests-native/export-conditions.test.ts).
 * Aligning it downward would quietly load the web build, which is a fidelity
 * regression, not a deduplication. Packages using it stay split and are reported by
 * the duplicate-instance warning instead; fixing those means teaching Node to load
 * the native build, which needs the transform pipeline and is a separate change.
 */
const FORMAT_ONLY_FIELDS = ["module", "jsnext:main", "jsnext"] as const;

/**
 * Make Vite resolve a package to the same file Node will.
 *
 * The native engine runs two module systems. Vitest already forwards
 * `resolve.conditions` to the worker's Node (`--conditions react-native ...`), so a
 * package using an `exports` map resolves identically on both sides. Legacy
 * top-level fields have no such bridge: Vite reads `react-native`/`module`, Node
 * reads `main`, and a package publishing both ends up loaded twice with separate
 * module-level state. A store written through one copy reads back unset through the
 * other — silently, since nothing fails.
 *
 * Aligning downward, onto the file Node picks, is the direction that cannot break a
 * working suite: the `main` build is by definition something Node can execute,
 * whereas the `react-native` field usually points at untranspiled source that Node
 * cannot parse at all. Aligning upward would turn a wrong-value bug into a crash for
 * any package the engine does not also transform.
 *
 * Packages the engine itself virtualizes are left alone. Node-owned ecosystem
 * packages are intentionally not exempt: if Vite also reaches one, aligning a
 * format-only field to Node's file prevents a silent second instance.
 *
 * @returns the absolute file to use, or null to leave resolution alone
 */
export function alignLegacyFieldsWithNode(
  source: string,
  packageDirFor: (name: string) => string | null,
  readManifest: (dir: string) => Record<string, unknown> | null,
  resolveAsNodeWould: (name: string) => string | null,
  isEngineOwned: (name: string) => boolean,
): string | null {
  if (!source || source.startsWith(".") || source.startsWith("/") || source.startsWith("\0")) {
    return null;
  }
  const segments = source.split("/");
  const name = source.startsWith("@") ? segments.slice(0, 2).join("/") : segments[0];
  // Subpath imports name a file directly, so both resolvers already agree.
  if (!name || segments.length > (source.startsWith("@") ? 2 : 1)) return null;
  // React Native itself is served through a facade and must not be redirected.
  // Everything else in node_modules is loaded by Node (see native/apply.ts), so the
  // alignment applies to ecosystem packages too: they used to be executed by Vite,
  // which is why this once skipped them, but they are Node-owned now and Vite
  // resolving their ESM build would recreate the very split this removes.
  if (isEngineOwned(name)) return null;

  const dir = packageDirFor(name);
  if (!dir) return null;
  const manifest = readManifest(dir);
  if (!manifest) return null;
  // An `exports` map is honoured by both resolvers, conditions included.
  if (manifest.exports !== undefined) return null;
  // A native build must win over `main`, exactly as it does under Metro.
  if (typeof manifest["react-native"] === "string") return null;

  const legacy = FORMAT_ONLY_FIELDS.map((f) => manifest[f]).find((v) => typeof v === "string");
  if (typeof legacy !== "string") return null;

  // Ask Node what it will actually load rather than joining `main` onto the package
  // directory. `main` is frequently a directory ("./lib") or extensionless, and
  // string-joining hands Vite a path that does not exist: the first version of this
  // did exactly that and took the whole test file down with "Cannot find module".
  // Node's resolver already applies directory/index and extension resolution, and it
  // is by definition the file the other module system will use.
  const nodeFile = resolveAsNodeWould(name);
  if (!nodeFile) return null;
  if (path.resolve(dir, legacy) === nodeFile) return null;
  return nodeFile;
}

/** What the `presets` option selects, read once per project root. */
export interface PresetSelection {
  /** vitest-native's presets an array lists, or null when auto-detection chooses them. */
  listed: Preset[] | null;
  /** The project's own preset modules, as absolute paths (see preset-modules.mjs). */
  modulePaths: string[];
  /** The same modules as the config names them (`'./my-preset.ts'`), for the banner. */
  moduleSpecs: string[];
}

/**
 * The `presets` option, read. An array lists vitest-native's presets, which each worker
 * rebuilds by name, and preset module paths. An object keeps auto-detection: `false`
 * switches a preset off, and a key that is not one of vitest-native's names, set to
 * `true`, adds a preset module. Paths resolve against the project root.
 */
export function selectPresets(
  option: VitestNativeOptions["presets"],
  root: string,
): PresetSelection {
  if (Array.isArray(option)) {
    const listed: Preset[] = [];
    const modulePaths: string[] = [];
    const moduleSpecs: string[] = [];
    for (const entry of option as unknown[]) {
      if (typeof entry === "string") {
        modulePaths.push(resolvePresetModule(entry, root));
        moduleSpecs.push(entry);
      } else listed.push(listedBuiltInPreset(entry));
    }
    return { listed, modulePaths, moduleSpecs };
  }
  const modulePaths: string[] = [];
  const moduleSpecs: string[] = [];
  if (option !== null && typeof option === "object") {
    for (const [key, enabled] of Object.entries(option)) {
      if (enabled === true && !Object.hasOwn(PRESET_MODULES, key)) {
        modulePaths.push(resolvePresetModule(key, root));
        moduleSpecs.push(key);
      }
    }
  }
  return { listed: null, modulePaths, moduleSpecs };
}

/**
 * An array entry that is not a path: one of vitest-native's presets, exactly as its
 * factory returned it. Workers rebuild these by name, so anything else (a preset of the
 * project's own, or a built-in one copied or changed) would not reach them; it used to
 * shadow its packages with modules whose every export was undefined.
 */
function listedBuiltInPreset(entry: unknown): Preset {
  if (typeof entry === "function") {
    throw new VitestNativeTypeError(
      "INVALID_OPTION",
      `An entry of "presets" is the preset factory ${entry.name || "(anonymous)"} itself; ` +
        `call it: presets.${entry.name || "<name>"}().`,
    );
  }
  const preset = entry as Preset & { [BUILT_IN_PRESET]?: string };
  if (preset === null || typeof preset !== "object" || typeof preset.name !== "string") {
    throw new VitestNativeTypeError(
      "INVALID_OPTION",
      `Each entry of "presets" must be a preset (presets.reanimated(), ...) or the path of a ` +
        `preset module; received ${JSON.stringify(entry)}.`,
    );
  }
  const name = preset.name;
  if (!Object.hasOwn(PRESET_MODULES, name)) {
    throw new VitestNativeTypeError(
      "INVALID_OPTION",
      `The preset '${name}' is not one of vitest-native's, and a preset object ` +
        `cannot reach the test workers, which build each preset's modules. Default-export ` +
        `it (or a function returning it) from a module, and list that module's path ` +
        `instead: presets: ['./test/presets/${name}.ts'].`,
    );
  }
  const own = (PRESET_MODULES as Record<string, readonly string[]>)[name]!;
  const modules =
    preset.modules !== null && typeof preset.modules === "object" ? preset.modules : {};
  if (preset[BUILT_IN_PRESET] !== name || !Object.keys(modules).every((m) => own.includes(m))) {
    throw new VitestNativeTypeError(
      "INVALID_OPTION",
      `This '${name}' preset is not the one presets.${name}() returns: it is a copy, or its ` +
        `modules were added to or changed. The test workers rebuild vitest-native's presets ` +
        `by name, so the changes would not reach them. List presets.${name}() as it is, and ` +
        `put modules of your own in a preset module with a name of its own, listed by path.`,
    );
  }
  return preset;
}

function resolvePresetModule(specifier: string, root: string): string {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const file = path.resolve(root, specifier);
    if (!fs.existsSync(file)) {
      throw new VitestNativeTypeError(
        "INVALID_OPTION",
        `The preset module '${specifier}' does not exist (resolved from ${root} to ${file}).`,
      );
    }
    return file;
  }
  // A package name resolves as require() resolves it. Its entry is then imported as an
  // ES module (loadPresetModules), so a package whose `exports` offer only `import`
  // does not resolve here; its file's path does.
  try {
    return createRequire(path.join(root, "package.json")).resolve(specifier);
  } catch (cause) {
    const notExported = (cause as { code?: string }).code === "ERR_PACKAGE_PATH_NOT_EXPORTED";
    throw new VitestNativeTypeError(
      "INVALID_OPTION",
      `The preset module '${specifier}' does not resolve from ${root}` +
        (notExported
          ? `: its package exports no entry for require(). List the preset file's path instead.`
          : `. vitest-native's own presets are named ${Object.keys(PRESET_MODULES).join(", ")}.`),
      { cause },
    );
  }
}

/**
 * React Native while a preset module is imported in the plugin's process. The module
 * may import it at its top level, as an app module does, but React Native's own source
 * (Flow) cannot load in Node, and nothing there runs a factory: each name is bound,
 * to undefined. The workers import the module again over the engine's React Native.
 */
const PRESET_MODULE_RN = "\0vitest-native:preset-module-react-native";
const REACT_NATIVE_IMPORT = /^react-native(\/|$)/;
const presetModuleReactNative: Plugin = {
  name: "vitest-native:preset-module-react-native",
  enforce: "pre",
  resolveId(id) {
    return id === "react-native" || id.startsWith("react-native/") ? PRESET_MODULE_RN : undefined;
  },
  load(id) {
    if (id !== PRESET_MODULE_RN) return undefined;
    return [
      "export default {};",
      ...RN_EXPORT_NAMES.map((name) => `export const ${name} = undefined;`),
    ].join("\n");
  },
};

/** Imports preset modules in the plugin's process, for their names and export names. */
async function loadPresetModules(files: string[], root: string): Promise<Preset[]> {
  if (files.length === 0) return [];
  const { runnerImport } = await import("vite");
  const presets: Preset[] = [];
  for (const file of files) {
    // configFile: false, so the project's own Vite config (which lists this plugin)
    // is not loaded again to import one module.
    let module: unknown;
    try {
      ({ module } = await runnerImport(file, {
        root,
        configFile: false,
        logLevel: "error",
        plugins: [presetModuleReactNative],
        // A bare import is otherwise handed to Node before any plugin resolves it.
        resolve: { noExternal: [REACT_NATIVE_IMPORT] },
      } as Parameters<typeof runnerImport>[1]));
    } catch (cause) {
      throw new VitestNativeError(
        "INVALID_OPTION",
        `The preset module ${file} could not be imported while the plugin read its preset: ` +
          `${cause instanceof Error ? cause.message : String(cause)}\n` +
          `The plugin imports it in Node, with only react-native stood in, before any test ` +
          `runs. It must be an ES module (export default), and anything else React Native ` +
          `needs (another React Native library, the app's code) belongs inside its ` +
          `factories, which run in the test workers.`,
        { cause },
      );
    }
    presets.push(presetFromModule(module, file) as unknown as Preset);
  }
  const seen = new Set<string>();
  for (const preset of presets) {
    if (Object.hasOwn(PRESET_MODULES, preset.name)) {
      throw new VitestNativeTypeError(
        "INVALID_OPTION",
        `A preset module's preset is named '${preset.name}', which is one of vitest-native's ` +
          `presets. It needs a name of its own.`,
      );
    }
    if (seen.has(preset.name)) {
      throw new VitestNativeTypeError(
        "INVALID_OPTION",
        `Two preset modules' presets are named '${preset.name}'. Each needs a name of its own.`,
      );
    }
    seen.add(preset.name);
  }
  return presets;
}

/**
 * Preset names switched off by the object form of the `presets` option.
 *
 * The array form replaces auto-detection wholesale, which meant that turning ONE
 * preset off required listing every other detected preset by hand — tedious, and a
 * list that silently rots as dependencies change. The object form keeps detection
 * and names only what to drop.
 */
export function disabledPresetNames(presets: unknown): Set<string> {
  if (!presets || Array.isArray(presets) || typeof presets !== "object") return new Set();
  return new Set(
    Object.entries(presets as Record<string, unknown>)
      .filter(([, enabled]) => enabled === false)
      .map(([name]) => name),
  );
}

/**
 * Config-time reasons that make automatic hot selection unsafe. Suites migrated from
 * Jest (jestMockTransform(), the jest-compat setup) are not among them: the jest-compat
 * surface has its own cross-file isolation gate under hot (tests-native/hot-jest-compat)
 * and the hot runtime resets before user setup files run (tests-native/hot-user-setup).
 */
function hotAutoConfigDeclineReason(userPool: unknown, userIsolate: unknown): string | null {
  // An explicit isolation choice is the user's, in Vitest's terms: `true` asks for a
  // fresh worker per file, `false` for one module graph shared across files. The hot
  // runtime is neither, so 'auto' leaves Vitest's own semantics in charge.
  if (userIsolate !== undefined) {
    return `test.isolate is explicitly ${String(userIsolate)}`;
  }
  if (userPool != null) {
    const label = typeof userPool === "string" ? `'${userPool}'` : "a custom pool";
    return `${label} is explicitly configured`;
  }
  return null;
}

/**
 * Why the resolved Vitest config overrides a hot runtime chosen at config time, or
 * null. Vitest applies CLI flags after plugins' config hooks, so `--maxWorkers=1`,
 * `--no-file-parallelism`, `--pool` and `--isolate`/`--no-isolate` arrive only in the
 * resolved config. `--no-isolate` sets the same `isolate: false` the hot runtime uses,
 * so it is read from the CLI options themselves.
 */
export function hotOverrideReason(
  resolved: { pool?: unknown; isolate?: unknown; maxWorkers?: unknown; fileParallelism?: unknown },
  cli: { isolate?: unknown },
  hotPool: unknown,
  // hotRuntime:{ allowUnboundedMemory: true } explicitly accepts a single worker, as
  // the config hook does; only an enforced memory plan needs two.
  singleWorkerAccepted = false,
): string | null {
  if (cli.isolate !== undefined) return `--${cli.isolate ? "" : "no-"}isolate was passed`;
  // Vitest resolves a pool initializer to its name, so the resolved config holds the
  // string "vitest-native", not the object the config hook returned.
  const poolName = (pool: unknown) =>
    typeof pool === "string"
      ? pool
      : pool !== null && typeof pool === "object"
        ? (pool as { name?: unknown }).name
        : undefined;
  const isHotPool =
    resolved.pool === hotPool ||
    (poolName(hotPool) !== undefined && poolName(resolved.pool) === poolName(hotPool));
  if (!isHotPool) {
    return `the pool '${typeof resolved.pool === "string" ? resolved.pool : "custom"}' was set`;
  }
  if (singleWorkerAccepted) return null;
  if (resolved.fileParallelism === false) return "file parallelism is off";
  if (typeof resolved.maxWorkers === "number" && resolved.maxWorkers < 2) {
    return `maxWorkers is ${resolved.maxWorkers}`;
  }
  return null;
}

/**
 * The root Vitest gives a project: `test.root` over Vite's `root` (Vitest 5's
 * resolveConfig). `vitest --root` arrives as `test.root`. Per-project state is keyed
 * by it, since that is the root configureVitest sees.
 */
export function vitestRootOf(config: { root?: unknown; test?: unknown }): string {
  const testRoot = (config.test as { root?: unknown } | undefined)?.root;
  const root = typeof testRoot === "string" && testRoot ? testRoot : config.root;
  return path.resolve(typeof root === "string" && root ? root : process.cwd());
}

/**
 * Pin each inline project's `root` to the root it would inherit anyway, so Vitest 5
 * resolves it through the config file with this plugin instead of sharing the
 * declaring config's Vite server. A server-sharing project gets its `test` options
 * from the user's raw config, captured before any plugin's config hook runs, so it
 * would miss everything this plugin contributes to `test` — setup files, dependency
 * ownership, env, the hot pool. Vitest shares a server only when an entry sets no
 * Vite-level option; `root` is one, and pinning it to the inherited value changes
 * nothing else. Unlike `sharedViteServer: false`, which Vitest reads from the
 * top-level config alone, this works in a nested config too. Returns how many were
 * pinned.
 */
export function pinInlineProjectRoots(test: unknown, declaringRoot: string): number {
  const projects = (test as { projects?: unknown } | undefined)?.projects;
  if (!Array.isArray(projects)) return 0;
  let pinned = 0;
  for (const entry of projects) {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
    const project = entry as { root?: unknown };
    if (project.root !== undefined) continue;
    project.root = declaringRoot;
    pinned++;
  }
  return pinned;
}

/**
 * Run React Native's setup before the user's own setup files (placeSetupFiles). A user
 * setup that imports `@testing-library/react-native` or `react-native` otherwise reached
 * Node before the require hooks existed and failed on React Native's Flow source
 * ("Unexpected token 'typeof'"). The hot runtime hid this by installing the hooks at
 * worker boot; every other run broke. Jest has the same ordering contract: a preset's
 * `setupFiles` run before the project's `setupFilesAfterEnv`. The entries move into the
 * user's list and out of the merged result, so a single copy of each runs, first.
 */
function prependSetupFile(userConfig: UserConfig, contributed: { setupFiles?: unknown }): void {
  const userTest = ((userConfig as { test?: Parameters<typeof placeSetupFiles>[0] }).test ??= {});
  const existing = userTest.setupFiles;
  if (existing == null || (Array.isArray(existing) && existing.length === 0)) {
    // Nothing of the project's to run first: the merge lists ours alone, in order.
    runSetupFilesInOrder(userTest);
    return;
  }
  placeSetupFiles(userTest, contributed.setupFiles as string[]);
  contributed.setupFiles = [];
}

// Whether two spellings name the same directory. Windows has more than one spelling
// for a path (`C:\Users\RUNNER~1` and `C:\Users\runneradmin`), and the context and
// the project can each be handed either; the native realpath expands both to one.
function sameDirectory(a: string, b: string): boolean {
  return a === b || directoryKey(a) === directoryKey(b);
}

// The one spelling a directory-keyed map uses, so that a lookup with the other
// spelling of the same directory finds it (sameDirectory compares by it): the shared
// resolver's identityKey, the spelling Vite gives ids.
const directoryKey = identityKey;

// Compared by identityKey (the OS's spelling), which unifies a Windows 8.3 short name with
// its long form, as two JS real paths do not.
function hasSetupFile(setupFiles: unknown, file: string): boolean {
  const wanted = identityKey(file);
  return (
    Array.isArray(setupFiles) &&
    setupFiles.some((f) => typeof f === "string" && identityKey(f) === wanted)
  );
}

type GroupedProject = {
  name?: string;
  config: {
    name?: unknown;
    maxWorkers?: unknown;
    isolate?: unknown;
    sequence?: { groupOrder?: unknown };
  };
};

/**
 * Why this project's worker count cannot coexist with another project's, or null.
 * Vitest schedules projects that share a `sequence.groupOrder` (0 unless set) as one
 * group, and throws when they resolve to different `maxWorkers` ("Projects … have
 * different 'maxWorkers' but same 'sequence.groupOrder'", groupSpecs in Vitest
 * 5). The hot runtime's memory plan caps workers (one per performance core up to six,
 * else four, unless the user set the count), while a project beside it gets Vitest's
 * default of one fewer than the CPUs, so a native project next to a mock or
 * non-React-Native project failed on any machine with more CPUs than the automatic
 * count plus one (more than five on a host without core classes). Mirrors Vitest's resolveMaxWorkers and its grouping,
 * including the exemption for a single-worker isolated project in the default group.
 *
 * The remedy it names first is one worker count for the whole group: a separate
 * groupOrder also avoids the clash, but Vitest runs groups one after another (#911).
 * `lowered` is set when the hot project's memory plan held its count below the one
 * requested, which is how projects given the same count (or none) differ on a machine
 * with less memory; the message then names the admitted count. A count from
 * `--maxWorkers` or `VITEST_MAX_WORKERS` (`flag`) reaches every project already, so
 * there the remedy is a smaller value.
 */
export function sharedGroupConflict(
  self: GroupedProject,
  others: readonly GroupedProject[],
  root: { maxWorkers?: unknown; watch?: boolean },
  cpus?: number,
  lowered?: { admitted: number; requested: number; flag: boolean },
): string | null {
  const order = (p: GroupedProject) => Number(p.config.sequence?.groupOrder ?? 0);
  const workers = (p: GroupedProject) =>
    (p.config.maxWorkers as number) ||
    (root.maxWorkers as number) ||
    vitestMaxWorkers(undefined, root.watch === true, cpus);
  const ownGroup = (p: GroupedProject) =>
    p.config.isolate === true && order(p) === 0 && p.config.maxWorkers === 1;
  for (const other of others) {
    if (other === self || ownGroup(other) || order(other) !== order(self)) continue;
    if (workers(other) !== workers(self)) {
      const name = String(other.name ?? other.config.name ?? "another project");
      const admits =
        lowered &&
        `the memory plan admits ${lowered.admitted} of the ${lowered.requested} workers ` +
          `requested on this machine; `;
      const remedy = !lowered
        ? `give every project in the group the same test.maxWorkers`
        : lowered.flag
          ? `${admits}every project takes the --maxWorkers or VITEST_MAX_WORKERS count, ` +
            `so pass ${lowered.admitted} or fewer here`
          : `${admits}give every project in the group the same test.maxWorkers, one the ` +
            `smallest machine you run on admits`;
      return (
        `the project '${name}' is in the same sequence.groupOrder (${order(self)}) with ` +
        `${workers(other)} workers to this project's ${workers(self)}, which Vitest rejects ` +
        `(${remedy}. A distinct test.sequence.groupOrder also works, but Vitest runs the ` +
        `groups one after another. See ` +
        `${docsUrl("/guide/hot-runtime#react-native-and-other-projects-in-one-run")})`
      );
    }
  }
  return null;
}

function isVmPool(pool: unknown): pool is "vmThreads" | "vmForks" {
  return pool === "vmThreads" || pool === "vmForks";
}

function vmPoolUnsupported(pool: string): VitestNativeError {
  return new VitestNativeError(
    "UNSUPPORTED_POOL",
    `engine:'native' cannot run on the '${pool}' pool. React Native is loaded through ` +
      `Node's module hooks, which a VM pool's context does not use — React Native fails to ` +
      `resolve its platform files there. Use 'threads' (the default) or 'forks', or switch ` +
      `to engine:'mock', which needs no hooks.`,
  );
}

/** hotRuntime: true beside a project in its group with another worker count. */
function hotRuntimeGroupConflict(conflict: string): VitestNativeError {
  return new VitestNativeError(
    "HOT_RUNTIME_OVERRIDDEN",
    `hotRuntime was requested, but ${conflict}.`,
  );
}

function hotRuntimeOverridden(reason: string): VitestNativeError {
  return new VitestNativeError(
    "HOT_RUNTIME_OVERRIDDEN",
    `hotRuntime was requested, but ${reason}, which the hot runtime cannot honour. ` +
      `Remove that setting, or use hotRuntime:'auto' (or add mode:'auto' to the options ` +
      `object, keeping its recycling options) to fall back to it automatically, or ` +
      `hotRuntime:false.`,
  );
}

/**
 * The worker count Vitest would have used had the hot runtime not capped it: the
 * user's own value (a count or a percentage of the CPUs), else Vitest's default.
 * Mirrors Vitest 5's resolveMaxWorkers and getWorkersCountByPercentage.
 */
export function vitestMaxWorkers(
  userValue: unknown,
  watch: boolean,
  cpus: number = os.availableParallelism?.() ?? os.cpus().length,
): number {
  if (typeof userValue === "number" && userValue > 0) return userValue;
  if (typeof userValue === "string") {
    const percent = /^(\d+)%$/.exec(userValue.trim());
    if (percent) {
      return Math.max(1, Math.min(cpus, Math.round((Number(percent[1]) / 100) * cpus)));
    }
    const count = Number.parseInt(userValue, 10);
    if (count > 0) return count;
  }
  return watch ? Math.max(Math.floor(cpus / 2), 1) : Math.max(cpus - 1, 1);
}

/** Why hot cannot run here because its worker would load a different Vitest, or null. */
function workerVitestMismatchReason(workerEntry: string, projectRoot: string): string | null {
  const mismatch = workerVitestMismatch(workerEntry, projectRoot);
  return mismatch
    ? `its worker would load vitest@${mismatch.worker.version} while this run uses ` +
        `vitest@${mismatch.project.version}`
    : null;
}

type CliOptions = { isolate?: unknown; pool?: unknown; maxWorkers?: unknown };
type HostResolver = {
  resolveId?: (id: string, importer?: string) => Promise<{ id: string } | string | null>;
};

/** An enforced hot memory plan and what configureVitest needs to rebuild it. */
type HotMemorySelection = {
  plan: HotMemoryPlan;
  /** The options object the hot pool reads as it creates each worker. */
  poolOptions: NativePoolOptions;
  /** hotRuntime.memoryLimit was set, so the plan does not choose the heap threshold. */
  userMemoryLimit: boolean;
  /** A plan for a worker count the user chose (memory admission, no automatic cap). */
  replan: (requestedWorkers: number) => HotMemoryPlan;
  formatPlan: (plan: HotMemoryPlan) => string[];
  /** The one-line worker decision for the startup log (formatHotWorkerDecision). */
  formatDecision: (plan: HotMemoryPlan) => string;
  /** config() capped the user's count; configureVitest warns if hot still runs. */
  capWarning: boolean;
};

function warnWorkersCapped(requestedWorkers: number, plan: HotMemoryPlan): void {
  console.warn(
    `[vitest-native] hotRuntime capped maxWorkers from ${requestedWorkers} to ` +
      `${plan.maxWorkers} for the ${plan.source} memory budget. ` +
      `Set diagnostics:true to see the full envelope.`,
  );
}

// Once per process, as the engine banner is, and beside it: the first hot project's.
let workerDecisionPrinted = false;

/**
 * The hot runtime's worker count, printed with the engine banner on every run, not only
 * with diagnostics: the number a user tunes `maxWorkers` against or quotes in a report.
 * Printed where the count is final (configureVitest, after a --maxWorkers re-plan).
 */
function printWorkerDecision(line: string): void {
  if (workerDecisionPrinted) return;
  workerDecisionPrinted = true;
  console.error(`[vitest-native] ${line}`);
}

function printHotMemoryPlan(lines: readonly string[]): void {
  for (const line of lines) console.log(`[vitest-native] memory: ${line}`);
}

/**
 * Rebuild the hot memory plan for the worker count Vitest resolved, when it is not the
 * count config() planned for. Vitest applies `--maxWorkers` and `VITEST_MAX_WORKERS`
 * over the `maxWorkers` every config hook returned (resolveConfig in Vitest 5;
 * Vitest 5 also copies `--maxWorkers` into each project), and config() never sees the
 * environment variable: `VITEST_MAX_WORKERS=10` ran ten workers on a heap threshold
 * and plan sized for four. The count is the user's explicit choice, so memory
 * admission alone bounds it, as it does for one in the config file. Sets the
 * project's `maxWorkers` to the admitted count and returns the new plan, which takes
 * effect through applyHotMemoryPlan; returns undefined when the plan already fits.
 * Vitest 5 hands config() `--maxWorkers` too, so a memory-capped request comes back
 * here as the same plan config() built and warned about; that is not a new plan.
 */
function replanForVitestWorkers(
  memory: HotMemorySelection,
  projectConfig: { maxWorkers?: unknown },
): HotMemoryPlan | undefined {
  const workers = projectConfig.maxWorkers;
  if (typeof workers !== "number" || workers === memory.plan.maxWorkers) return undefined;
  const plan = memory.replan(workers);
  projectConfig.maxWorkers = plan.maxWorkers;
  const unchanged =
    plan.maxWorkers === memory.plan.maxWorkers &&
    plan.requestedWorkers === memory.plan.requestedWorkers;
  return unchanged ? undefined : plan;
}

/**
 * Hand a rebuilt plan to everything that consumes it. The hot pool reads its options as
 * Vitest creates each worker, and Vitest passes `env` to workers as it starts them;
 * both happen when the run starts, after every configureVitest hook has returned.
 */
function applyHotMemoryPlan(
  memory: HotMemorySelection,
  plan: HotMemoryPlan,
  projectConfig: { env?: Record<string, string> },
  diagnostics: boolean,
): void {
  memory.plan = plan;
  memory.poolOptions.memoryPlan = plan;
  if (!memory.userMemoryLimit) memory.poolOptions.memoryLimit = plan.workerHeapLimit;
  projectConfig.env ??= {};
  projectConfig.env.VITEST_NATIVE_MEMORY_PLAN = JSON.stringify({ ...plan, enforced: true });
  if (plan.maxWorkers < plan.requestedWorkers) warnWorkersCapped(plan.requestedWorkers, plan);
  if (diagnostics) {
    console.log(
      `[vitest-native] memory: plan rebuilt for the ${plan.requestedWorkers} workers ` +
        `Vitest resolved after config (--maxWorkers or VITEST_MAX_WORKERS)`,
    );
    printHotMemoryPlan(memory.formatPlan(plan));
  }
}

/**
 * The ownership guard's worker config (native/ownership-ledger.mjs). The mode comes from
 * the `ownership` option alone, the guard's one switch. Exemptions are real paths, as both
 * sides of the ledger key files by real path.
 *
 * An exemption covering the project root (`path: '.'`) is refused: it would exempt
 * every file the guard watches, which is turning the guard off, and the guard has no
 * off switch by design. Name the files or directories that are deliberate.
 */
export function ownershipGuardConfig(
  options: VitestNativeOptions | undefined,
  root: string,
): { mode: "warn" | "error"; allow: { path: string; reason: string }[] } {
  const option = options?.ownership;
  const configured = typeof option === "string" ? option : option?.mode;
  const mode = configured ?? "warn";
  // The root exists for any real run; a test seam may pass one that does not. An entry
  // not on disk yet is kept as written, and matches nothing until it is.
  const realpathOr = (file: string): string => {
    try {
      return fs.realpathSync(file);
    } catch {
      return file;
    }
  };
  const realRoot = realpathOr(root);
  const allow = (typeof option === "object" && option?.allow ? option.allow : []).map((entry) => {
    const target = realpathOr(path.resolve(root, entry.path));
    if (containsPath(target, realRoot)) {
      throw new VitestNativeTypeError(
        "INVALID_OPTION",
        `"ownership.allow" entry '${entry.path}' covers the whole project (${realRoot}), ` +
          `which would turn the ownership guard off. Name the files or directories whose ` +
          `dual evaluation is deliberate.`,
      );
    }
    return { path: target, reason: entry.reason };
  });
  return { mode, allow };
}

/** One cause of the guard's: where Node's load began, and how. */
interface OwnershipCause {
  route: string;
  origin: string;
  files: Set<string>;
  tests: Set<string>;
  // How Node reached each file: its own route and Node's loader (diagnostics lists them).
  reached: Map<string, { route: string; via?: string }>;
}

interface InstalledPackage {
  name: string;
  dir: string;
}

/**
 * The installed package a file belongs to: the directory after its LAST `node_modules`
 * (pnpm's store nests the real one under node_modules/.pnpm/<id>/node_modules/), with a
 * scope when it has one. Null for a file outside node_modules (project or workspace source).
 */
export function installedPackageOf(file: string): InstalledPackage | null {
  const parts = file.split(/[\\/]/);
  const at = parts.lastIndexOf("node_modules");
  if (at < 0 || at + 1 >= parts.length) return null;
  const scoped = parts[at + 1].startsWith("@");
  const end = at + (scoped ? 3 : 2);
  if (end > parts.length - 1) return null; // the package directory itself, not a file in it
  const name = parts.slice(at + 1, end).join("/");
  const sep = file.includes("\\") && !file.includes("/") ? "\\" : "/";
  return { name, dir: parts.slice(0, end).join(sep) };
}

/**
 * Prints the ownership guard's findings at the end of the run, whatever the reporter:
 * worker console output is dropped by `silent`, by reporters that print only failures,
 * and by Vitest 5's agent reporter, and a warning nobody sees is no warning. Each test
 * file's dual evaluations arrive in its task meta (native/setup.mjs). Also names the
 * `ownership.allow` entries that exempted nothing during the run.
 */
export class OwnershipSummaryReporter {
  // One entry per cause (where Node's load began, and how): the files it put in both
  // module graphs and the test files it happened in.
  private readonly found = new Map<string, OwnershipCause>();
  private readonly used = new Set<string>();
  private mode = "warn";
  constructor(
    private readonly allow: () => { path: string; reason: string }[],
    private readonly write: (text: string) => void = (text) => process.stderr.write(text),
    // reactNative({ diagnostics: true }) in any project of the run: list every file.
    private readonly diagnostics: () => boolean = () => false,
  ) {}
  // Watch mode re-runs in one process: each run reports what that run found.
  onTestRunStart(): void {
    this.found.clear();
    this.used.clear();
    this.mode = "warn";
  }
  private add(
    route: string,
    origin: string,
    file: string,
    test: string,
    reached: { route: string; via?: string } = { route },
  ): void {
    const key = `${route}\0${origin}`;
    let cause = this.found.get(key);
    if (cause === undefined) {
      cause = { route, origin, files: new Set(), tests: new Set(), reached: new Map() };
      this.found.set(key, cause);
    }
    cause.files.add(file);
    cause.tests.add(test);
    if (!cause.reached.has(file)) cause.reached.set(file, reached);
  }
  onTestModuleEnd(testModule: {
    moduleId: string;
    meta(): Record<string, unknown>;
    errors?(): readonly { message?: string }[];
  }): void {
    const test = path.relative(process.cwd(), testModule.moduleId).split(path.sep).join("/");
    const data = testModule.meta()?.[OWNERSHIP_META_KEY] as
      | {
          mode: string;
          conflicts: {
            file: string;
            second: string;
            route: string;
            via?: string;
            cause?: { route: string; file: string };
          }[];
          allowUsed: string[];
        }
      | undefined;
    if (!data) {
      // A file that failed while collecting (error mode's throw at a static import) runs
      // no hooks, so its findings arrive only as its errors.
      for (const error of testModule.errors?.() ?? []) {
        const match = /\[vitest-native\] (.+?) was evaluated by both Node and Vite/.exec(
          error.message ?? "",
        );
        if (!match) continue;
        // Grouped by the cause, as in warn mode: the origin and its route when the message
        // names one, else the file and its own route.
        const origin = /origin\s+-> (.+?), which Node loaded through (.+?), and which loaded/.exec(
          error.message ?? "",
        );
        const label =
          origin?.[2] ?? /route\s+-> (.+)/.exec(error.message ?? "")?.[1] ?? "while collecting";
        const route =
          Object.entries(OWNERSHIP_ROUTES).find(([, r]) => r.label === label)?.[0] ?? label;
        this.mode = "error";
        this.add(route, origin?.[1] ?? match[1], match[1], test);
      }
      return;
    }
    if (data.mode === "error") this.mode = "error";
    for (const used of data.allowUsed) this.used.add(used);
    for (const conflict of data.conflicts) {
      const cause = conflict.cause ?? { route: conflict.route, file: conflict.file };
      this.add(cause.route, cause.file, conflict.file, test, {
        route: conflict.route,
        via: conflict.via,
      });
    }
  }
  onTestRunEnd(): void {
    const lines: string[] = [];
    if (this.found.size > 0) {
      const files = new Set([...this.found.values()].flatMap((cause) => [...cause.files]));
      // Forward slashes on every platform, as the guard's other messages print paths.
      const rel = (file: string, from = process.cwd()) =>
        (path.relative(from, file) || file).split(path.sep).join("/");
      const some = (items: Iterable<string>, size: number) =>
        [...items].slice(0, 3).join(", ") + (size > 3 ? `, +${size - 3} more` : "");
      const listAll = this.diagnostics();
      // Causes that start in one installed package by one route are one problem with one
      // fix: an installed package's TypeScript source is a cause per file (no file of it
      // has a parent outside node_modules), so 14 files of one package read as 14 causes.
      // They print as one line naming the package; project causes stay one line each.
      const groups = new Map<
        string,
        { route: string; pkg: InstalledPackage | null; causes: OwnershipCause[] }
      >();
      for (const [key, cause] of this.found) {
        const pkg = installedPackageOf(cause.origin);
        const groupKey = pkg ? `${cause.route}\0package\0${pkg.dir}` : key;
        let group = groups.get(groupKey);
        if (!group) {
          group = { route: cause.route, pkg, causes: [] };
          groups.set(groupKey, group);
        }
        group.causes.push(cause);
      }
      lines.push(
        `[vitest-native] ownership: ${files.size} file(s) were evaluated by both Node ` +
          `and Vite (${this.mode === "error" ? "failed: ownership 'error'" : "warning; reactNative({ ownership: 'error' }) fails on it"}), ` +
          `from ${this.found.size} cause(s)` +
          (groups.size < this.found.size
            ? `, ${groups.size} after grouping by installed package:`
            : ":"),
      );
      for (const group of groups.values()) {
        const known = OWNERSHIP_ROUTES[group.route as keyof typeof OWNERSHIP_ROUTES];
        const via = known?.label ?? group.route;
        const reached = new Map(group.causes.flatMap((cause) => [...cause.reached]));
        const tests = new Set(group.causes.flatMap((cause) => [...cause.tests]));
        if (group.pkg && group.causes.length > 1) {
          lines.push(
            `  ${group.pkg.name} (installed package, ${rel(group.pkg.dir)}), loaded by Node ` +
              `through ${via}: ${group.causes.length} cause(s), ${reached.size} file(s), ` +
              `in ${some(tests, tests.size)}`,
          );
          if (!listAll) {
            const names = [...reached.keys()].map((file) => rel(file, group.pkg!.dir));
            lines.push(
              `    files: ${some(names, names.length)}` +
                (names.length > 3 ? " (reactNative({ diagnostics: true }) lists them all)" : ""),
            );
          }
        } else {
          const cause = group.causes[0];
          const first = [...cause.files][0];
          lines.push(
            `  ${rel(cause.origin)}, loaded by Node through ${via}: ` +
              `${cause.files.size} file(s), in ${some(cause.tests, cause.tests.size)}`,
            // A file of the cause's when its origin is not itself one of them.
            ...(cause.files.has(cause.origin) || listAll ? [] : [`    first: ${rel(first)}`]),
          );
        }
        if (listAll) {
          // Every file, with how Node reached it (#638): its own route, and Node's loader.
          for (const [file, how] of reached) {
            const label =
              OWNERSHIP_ROUTES[how.route as keyof typeof OWNERSHIP_ROUTES]?.label ?? how.route;
            const loader = how.via
              ? (OWNERSHIP_VIA[how.via as keyof typeof OWNERSHIP_VIA] ?? how.via)
              : null;
            lines.push(`    file: ${rel(file)}, through ${label}${loader ? ` (${loader})` : ""}`);
          }
        }
        if (known) lines.push(`    fix: ${known.fix}`);
      }
      lines.push(`  See ${docsUrl("/guide/errors#SOURCE_EVALUATED_TWICE")}.`);
    }
    const unused = this.allow().filter((entry) => !this.used.has(entry.path));
    if (unused.length > 0) {
      lines.push(
        `[vitest-native] ownership.allow: ${unused.length} entr${unused.length === 1 ? "y" : "ies"} exempted nothing in this run:`,
        ...unused.map((entry) => `  ${entry.path} (${entry.reason})`),
        "  If the files that needed an entry ran, its dual evaluation is gone: remove it, so it " +
          "cannot hide a new one. A run of only some files leaves others unexercised.",
      );
    }
    if (lines.length > 0) this.write(`${lines.join("\n")}\n`);
  }
}

/**
 * The cache-key state without the ownership guard's run-time settings. Workers get the
 * guard's config in the project context (`ownershipGuard`), whose reference is a hash of
 * every field: the key takes the context's other fields in place of the reference.
 */
export function withoutOwnershipGuard(
  options: VitestNativeOptions | undefined,
  env: Record<string, string> | undefined,
  contextOf: (ref: string) => ProjectContextFields | undefined = (ref) => writtenContexts.get(ref),
): { options: unknown; env: unknown } {
  const { ownership: _ownership, ...rest } = options ?? {};
  const ref = env?.[CONTEXT_ENV];
  const fields = typeof ref === "string" ? contextOf(ref) : undefined;
  if (!env || !fields) return { options: options ? rest : options, env };
  const { ownershipGuard: _guard, ...otherFields } = fields;
  return { options: options ? rest : options, env: { ...env, [CONTEXT_ENV]: otherFields } };
}

/**
 * The ownership guard's Vite half (native/ownership-ledger.mjs): an import of the marker
 * module and a call, appended at the end of the module; the call runs as the module
 * finishes evaluating. Appended on lines of its own after
 * esbuild/oxc (`order: 'post'`), so no code moves and the map is the previous one
 * (`map: null`). A marker at the top had to be mapped, and it cost both a phantom
 * covered line 1 in coverage and a high-resolution map per module: +30-40% transform
 * time on react-native-paper (docs/ownership-guard.md).
 */
export function withOwnershipMarker(
  code: string,
  id: string,
): { code: string; map: null } | undefined {
  const marker = viteMarkerFor(id, code);
  return marker === null ? undefined : { code: `${code}\n;${marker}\n`, map: null };
}

/** The ownership summary of each running Vitest, and the exemption lists it reports on. */
const ownershipSummaries = new WeakMap<
  object,
  { sources: Set<Map<string, { path: string; reason: string }[]>>; diagnostics: boolean }
>();

/** The parts of a resolved Vitest config the hang watch reads (watchForHangs). */
interface HangWatchConfig {
  reporters?: unknown[];
  testTimeout?: number;
  hookTimeout?: number;
  inspect?: unknown;
  inspectBrk?: unknown;
  execArgv?: readonly string[];
}

/**
 * The key of the setter `vitest-native compare --hot` calls on every vitest-native plugin
 * in a config (false | 'auto'), before any hook runs. Registered, so the CLI's wrapper finds
 * it without importing this module; not an option.
 */
export const COMPARE_HOT_RUNTIME = Symbol.for("vitest-native.compare-hot-runtime");

export function reactNative(options?: VitestNativeOptions): Plugin {
  // Before anything else: on an unsupported Node the loader hooks below are unreliable,
  // and the failures they cause look like the project's own bugs.
  assertSupportedNode();
  // Per plugin INSTANCE, not module scope. A Vitest workspace calls reactNative() once
  // per project and they share this module, so module-level state means the last
  // project's configResolved decides for all of them — suppressing the warning for a
  // project that needs it, or raising it for one that does not.
  let jestMockTransformPresent = true;
  // The hot runtime chosen in config(), re-checked against Vitest's resolved config.
  // Keyed by project root: each project decides for itself, and an instance can see
  // more than one project (a config re-used by several).
  const hotSelections = new Map<
    string,
    {
      pool: unknown;
      userPool: unknown;
      userRunner: unknown;
      userMaxWorkers: unknown;
      singleWorkerAccepted: boolean;
      // The enforced memory plan and what it was built from, so configureVitest can
      // rebuild it for a worker count Vitest applied after config(). Absent under
      // allowUnboundedMemory, which leaves the worker count to Vitest.
      memory?: HotMemorySelection;
    }
  >();
  // Project roots this instance configured for the native engine, and the setup file
  // it gave each project root.
  const nativeRoots = new Set<string>();
  const contributedSetup = new Map<string, string>();
  // Each root's preset module → named exports, or null for a module whose package is
  // not installed (not shadowed), for the setup files (see configureVitest).
  const presetExportsByRoot = new Map<string, Record<string, string[] | null>>();
  // This plugin's part of Vitest's persistent transform cache key, per root (see
  // fs-module-cache.ts).
  const cacheKeys = new Map<string, string>();
  // The ownership guard's exemptions per root, for the end-of-run reporter.
  const ownershipAllow = new Map<string, { path: string; reason: string }[]>();
  let warnedMissingJestMockTransform = false;
  // The version of the Vite running this config, from the host rather than the package
  // named `vite` (host.ts). Set at the start of config(); every version decision reads it.
  let hostViteVersion: string | null = null;
  let hostViteSource = "";

  const warnIfJestMockUnhoisted = (code: string, id: string): void => {
    if (jestMockTransformPresent || warnedMissingJestMockTransform) return;
    // The advice is for the project's own test and setup files. An inlined dependency
    // is not the user's to change, and vitest-native's own files (the jest-compat setup
    // implements jest.mock; the plugin source names it) only mention the call.
    if (/[\\/]node_modules[\\/]/.test(id) || containsPath(ownPackageDir, id)) return;
    if (!HAS_JEST_MOCK_CALL.test(code)) return;
    warnedMissingJestMockTransform = true;
    console.warn(
      `[vitest-native] ${id} calls jest.mock(), but jestMockTransform() is not in your ` +
        `plugins. Vitest only hoists mocks written on the vi/vitest identifier, so this ` +
        `call runs after the imports it should intercept and the mock will not apply.\n` +
        `Add it AFTER reactNative():\n\n` +
        `  import { jestMockTransform } from 'vitest-native/jest-compat'\n` +
        `  plugins: [reactNative(), jestMockTransform()]`,
    );
  };

  // --- Validate options eagerly so users get fast, clear errors ---

  if (options) {
    validateOptions(options as unknown as Record<string, unknown>);
    warnUnknownOptions(options as unknown as Record<string, unknown>);
  }

  if (options?.mocks && containsFunctions(options.mocks)) {
    throw new VitestNativeError(
      "INVALID_OPTION",
      `The "mocks" option contains function values, which cannot be ` +
        `transferred to Vitest worker processes. Only JSON-serializable values ` +
        `(strings, numbers, booleans, plain objects, arrays) are supported.\n\n` +
        `For function-based mock overrides, use vi.mock() in a setup file:\n\n` +
        `  // vitest.setup.ts\n` +
        `  import { vi } from 'vitest';\n` +
        `  vi.mock('react-native', async (importOriginal) => {\n` +
        `    const actual = await importOriginal();\n` +
        `    return { ...actual, Alert: { alert: vi.fn() } };\n` +
        `  });`,
    );
  }

  // These are populated in configResolved once we know the project root.
  let resolved: ResolvedOptions;
  // The resolved Vite config and its Oxc options for project `.js` files (project-jsx.ts).
  let viteConfig: ResolvedConfig | undefined;
  let projectJsx: ReturnType<typeof projectJsxOptions>;
  // The project's Babel route per project root (project-babel.ts).
  const projectBabels = new Map<string, ProjectBabel>();
  // Keyed by path.resolve's spelling: Vite's config.root is `C:/…` on Windows, the root
  // configureProject has is `C:\…`, and both must find the same route.
  const projectBabelFor = (root: string | undefined): ProjectBabel | undefined =>
    root === undefined ? undefined : projectBabels.get(path.resolve(root));
  const presetModules = new Map<string, PresetModule["factory"]>();
  // The preset that shadows each module (configResolved), and the Jest setup files of
  // the libraries that run as themselves under the native engine (config()).
  const presetNameByModule = new Map<string, string>();
  let ownJestSetupFiles: readonly string[] = [];
  // Preset export names discovered by calling factories at config time.
  const presetExportNames = new Map<string, string[]>();
  let assetPattern: RegExp;
  // Real on-disk path of react-native/package.json (mock engine): version-gate
  // reads must see the real manifest, not the virtualized mock.
  let realRnPackageJson: string | undefined;
  // Named exports the native engine's react-native facade re-exports, read from
  // the real index's own `get X()` declarations. null when the facade is not
  // available (React Native absent, or its index could not be read), in which case
  // the native engine leaves `react-native` externalized exactly as before.
  let rnFacadeExports: string[] | null = null;
  let rnFacadeRoot = "";
  // Each project's owner/transform/reset policy is on its Vite config (OWNERSHIP_KEY).
  // Config, the Vite fallback transform, runtime serialization and diagnostics all consume
  // that one object.
  const assertInlineOwnership = (inline: unknown, policy: NativeOwnershipPolicy) => {
    if (engine !== "native") return;
    const conflicts = findNativeInlineConflicts(policy, inline);
    if (conflicts.length === 0) return;
    const selection = conflicts.includes("*")
      ? "server.deps.inline:true"
      : `server.deps.inline overlaps Node-owned package${conflicts.length === 1 ? "" : "s"}: ${conflicts.join(", ")}`;
    throw new VitestNativeError(
      "INLINE_BREAKS_OWNERSHIP",
      `engine:'native' cannot run because ${selection}. Vitest gives inlining ` +
        `precedence over the engine's Node-ownership rules, so the same React Native ` +
        `package can load once through Vite and again through Node with separate module ` +
        `state. Remove the overlapping inline rule; use reactNative({ transform: [...] }) ` +
        `for Metro-source packages that need compiling.`,
    );
  };
  // Project root for resolver alignment; set for every run, not only when
  // ecosystem packages happen to be detected.
  let alignRoot = "";
  // experimental.ownershipModel: the value when the project opted in under the native
  // engine, the resolver inputs config() knows (the conditions arrive in
  // configureVitest, from Vitest's own worker arguments), and the Vite realm's resolver.
  const requestedModel = options?.experimental?.ownershipModel;
  const ownershipModel =
    requestedModel === "resolver" || requestedModel === "resolution" ? requestedModel : undefined;
  const pendingResolverInputs = new Map<string, Omit<ResolverInputs, "conditions">>();
  const viteResolvers = new Map<string, SharedResolver>();
  // experimental.ownershipModel: the registry options config() knows, built in
  // configureVitest once the resolver inputs are final (by directoryKey).
  const pendingRegistries = new Map<string, RegistryOptions>();
  // Projects whose registry config() left compiling in the background: only their
  // Vitest settles background builds when it closes.
  const backgroundRegistryRoots = new Set<string>();
  // Set by configureProject when it publishes the context asynchronously (above).
  let ownershipReady: Promise<void> | undefined;
  // A root as Vite spells it → its directoryKey: resolveId runs for every import.
  const resolverKeys = new Map<string, string>();

  // Vite and Node must land on the same file for a package, or it exists twice with
  // separate module-level state. Cached: resolveId runs for every import.
  const alignedCache = new Map<string, string | null>();
  // An extensionless React Native subpath, the only kind platformSubpathFile changes
  // here. Another package's `exports` map may send a subpath to an ESM or CommonJS
  // build by condition, which a platform variant beside it must not replace.
  const mayHavePlatformSubpath = (source: string): boolean =>
    source.startsWith("react-native/") && !source.includes("?") && path.extname(source) === "";
  // Extensionless relative imports, shared by both engines (see the comment inside).
  const resolveExtensionless = (source: string, importer?: string): string | undefined => {
    // Extensionless relative imports, resolved as Metro does: platform extensions in
    // priority order, and file names matched exactly. Many RN-ecosystem packages use
    // them internally (e.g. './utils' meaning './utils.js'), where Vite does not apply
    // resolve.extensions at all. In the project's own files Vite does, but by asking the
    // filesystem, and macOS and Windows answer case-insensitively: the React Native
    // template's `import App from '../App'` resolved to its `app.json`, because Metro's
    // extension order tries `.json` before `.tsx` (see existsExact).
    if (importer && path.isAbsolute(importer) && source.startsWith(".") && !path.extname(source)) {
      const cacheKey = `${importer}\0${source}`;
      const cached = resolveCache.get(cacheKey);
      if (cached !== undefined) return cached;

      const importerDir = path.dirname(importer);
      const absolute = path.resolve(importerDir, source);

      // As a file with each extension, then as a directory with an index file.
      const candidate =
        firstExact(absolute, extensions) ?? firstExact(path.join(absolute, "index"), extensions);
      if (candidate !== null) {
        resolveCache.set(cacheKey, candidate);
        return candidate;
      }

      // Cache misses too to avoid re-scanning the filesystem.
      resolveCache.set(cacheKey, undefined);
    }
    return undefined;
  };

  // experimental.ownershipModel: the same resolver Node's loaders use, from the same
  // inputs. A package it does not answer (no `exports` target, no alias) falls through
  // to alignedResolution, which already matches Node's `main`.
  const sharedResolution = (
    source: string,
    importer: string | undefined,
    environmentRoot: string | undefined,
  ): string | undefined => {
    // Before configureVitest records the inputs there is no resolver yet; Node's
    // realms fail by name if they start without them.
    if (viteResolvers.size === 0) return undefined;
    // The requesting project's own resolver, never another project's: their aliases
    // and conditions can differ.
    const root = environmentRoot ?? alignRoot;
    let rootKey = resolverKeys.get(root);
    if (rootKey === undefined) resolverKeys.set(root, (rootKey = directoryKey(root)));
    const resolver = viteResolvers.get(rootKey);
    if (!resolver) {
      throw new VitestNativeError(
        "RESOLVER_INPUTS_MISSING",
        `experimental.ownershipModel: Vite resolves for the project at ${root}, but the ` +
          `plugin recorded resolver inputs only for ` +
          `${[...viteResolvers.keys()].join(", ")}. Give each Vitest project its own ` +
          `reactNative() and \`root\`, or report this, with the Vitest config, as a ` +
          `vitest-native bug.`,
      );
    }
    const from =
      importer && path.isAbsolute(importer) && !importer.startsWith("\0") ? importer : undefined;
    // Node's resolution only where the resolver defers to it: a memo hit needs none.
    const next = resolver.resolve(source, from, (id) =>
      createRequire(from ?? path.join(alignRoot || process.cwd(), "package.json")).resolve(id),
    );
    if (next === null) return undefined;
    const key = `${from ?? ""}\0${source}`;
    if (diagnostics && !shadowed.has(key)) {
      // The shadow: what the Vite side answered before the flag (alignedResolution, or
      // Vite's own resolution when that declines, which is not computed here).
      shadowed.add(key);
      resolver.shadow(source, from, next, alignedResolution(source, importer) ?? null);
    }
    return next;
  };
  const shadowed = new Set<string>();

  const alignedResolution = (source: string, importer?: string): string | undefined => {
    if (engine !== "native") return undefined;
    // Resolve from the importer when there is one. Under pnpm and nested
    // node_modules the correct copy of a package depends on who is asking, and
    // anchoring everything at the project root would hand Vite a different copy
    // than Node gives the same importer — replacing a duplicate-instance bug with
    // a wrong-version one.
    const from =
      importer && path.isAbsolute(importer) && !importer.startsWith("\0")
        ? importer
        : path.join(alignRoot || process.cwd(), "package.json");
    const key = `${from}\u0000${source}`;
    const cached = alignedCache.get(key);
    if (cached !== undefined) return cached ?? undefined;
    let result: string | null = null;
    try {
      const req = createRequire(from);
      result = alignLegacyFieldsWithNode(
        source,
        // As Node finds the package, including one whose `exports` map leaves out
        // `./package.json` (packageDirOf).
        (name) => packageDirOf(name, path.dirname(from)),
        (dir) => {
          try {
            return JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
          } catch {
            return null;
          }
        },
        (name) => {
          try {
            return req.resolve(name);
          } catch {
            return null;
          }
        },
        // Only React Native itself, which is served to Vite through a facade and
        // must not be redirected. Ecosystem and `transform` packages used to be
        // executed by Vite, which is why they were excluded here; they are loaded by
        // Node now, so aligning them is exactly what keeps one copy. Leaving them out
        // let a dual-format workspace library split again — Vite taking its `module`
        // build while Node took `main` — which is the reported failure reproduced in
        // consumer-tests/monorepo.
        (name) => name === "react-native" || name.startsWith("@react-native"),
      );
    } catch {
      result = null;
    }
    alignedCache.set(key, result);
    return result ?? undefined;
  };

  // Caches for hot paths — resolveId and load are called for every import.
  const resolveCache = new Map<string, string | undefined>();
  const virtualCodeCache = new Map<string, string>();

  // Resolve the setup file eagerly (it's relative to the plugin, not the consumer).
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  // This package's root: `dist/` when installed, `src/` in this repository.
  const ownPackageDir = path.resolve(thisDir, "..");
  let setupFilePath = path.resolve(thisDir, "setup.mjs");
  if (!fs.existsSync(setupFilePath)) {
    const srcPath = path.resolve(thisDir, "setup.ts");
    if (fs.existsSync(srcPath)) {
      setupFilePath = srcPath;
    }
  }

  // Runs after the mock engine's setup file and awaits its presets' preparation
  // (shipped verbatim; see the file).
  const presetReadyPath = path.resolve(thisDir, "preset-ready.mjs");
  // Native-engine setup file (shipped verbatim as dist/native/setup.mjs; the src
  // tree mirrors that layout so both built and source resolution find it here).
  const nativeSetupPath = path.resolve(thisDir, "native/setup.mjs");
  const HANG_SETUP = path.resolve(thisDir, "hang-watch-setup.mjs");
  const EXPORT_RECOVERY_ARGV = [
    "--import",
    pathToFileURL(path.resolve(thisDir, "native/export-condition-recovery-preload.mjs")).href,
  ];
  // Hot-runtime worker entry + runner (shipped verbatim alongside the setup file).
  const nativeWorkerPath = path.resolve(thisDir, "native/worker.mjs");
  const nativeRunnerPath = path.resolve(thisDir, "native/runner.mjs");
  // Vitest's runner with compile locations on import failures (native/test-runner.mjs),
  // for both engines, unless the project sets its own runner.
  const testRunnerPath = path.resolve(thisDir, "native/test-runner.mjs");
  const userRunnerOf = (config: UserConfig): unknown =>
    (config as { test?: { runner?: unknown } }).test?.runner;

  // Seeded with bare React Native defaults, then replaced project-by-project by
  // the bounded Metro profile loader during config().
  const platform = options?.platform ?? "ios";
  const diagnostics = options?.diagnostics ?? false;
  // Capture the user-requested engine; concrete resolution happens in config().
  const requestedEngine = options?.engine ?? "auto";
  // Extra node_modules packages the native engine should transform (Flow/TS/JSX),
  // and the ones it must never transform whatever else selects them. Two shapes: an
  // array is the include list, an object names both.
  const { include: transformPkgs, exclude: neverTransform } = normalizeTransformOption(
    options?.transform,
  );
  // Hot runtime (native engine only): persistent RN-hot workers with per-file
  // isolation via the custom pool. `auto` is a conservative selector: it keeps
  // stock isolation whenever config-time evidence cannot prove this path safe.
  // Off by default, as in 0.13.0: each file runs in a fresh worker until the hot
  // runtime's known per-file differences are detected and recovered (troubleshooting
  // guide). 'auto' opts in: the bounded hot runtime where config-time evidence shows
  // it is safe, per-file isolation otherwise, with the reason for any decline printed.
  // `let`: `vitest-native compare --hot` sets the mode on every instance before any hook
  // runs (COMPARE_HOT_RUNTIME below).
  let hotRuntimeExplicit = options?.hotRuntime !== undefined;
  let hotRuntimeOpt = options?.hotRuntime ?? false;
  let hotRuntimeRequested = hotRuntimeOpt !== false;
  let hotRecycle = typeof hotRuntimeOpt === "object" ? hotRuntimeOpt : {};
  // `{ mode: 'auto', … }` selects as 'auto' does and applies the object's recycling
  // options when hot runs.
  let hotRuntimeAuto = hotRuntimeOpt === "auto" || hotRecycle.mode === "auto";
  // Resolved at config() time, once the consumer project root is known. Seeded to a
  // safe default so the hooks (resolveId/load/transform), which run after config(),
  // never read undefined.
  let engine: "mock" | "native" = requestedEngine === "native" ? "native" : "mock";
  let sourceExts = ["js", "jsx", "json", "ts", "tsx"];
  let extensions = getPlatformExtensions(platform);
  let assetExtList = assetExtensionsFor(sourceExts, DEFAULT_ASSET_EXTS, options?.assetExts ?? []);

  // Preset redirect shared by both engines: exact package match, or a subpath of
  // a preset package (pkg/Swipeable) — the real deep entry would pull in the
  // package's native runtime. Exempt: JSON subpaths (package.json version
  // gates), asset subpaths (fonts/images, loaded from their real files), and
  // Node-safe utility entries (jest-utils, mock, plugin). The virtual id carries
  // the full specifier so load() can pick the mock export matching the leaf
  // module name. Subpath matching stays inert until configResolved has built
  // assetPattern — without it the asset exemption can't be applied.
  const resolvePresetId = (source: string): string | undefined => {
    if (presetModules.has(source)) return `\0virtual:preset:${source}`;
    if (!assetPattern) return undefined;
    if (source.endsWith(".json") || assetPattern.test(source) || isUtilitySubpath(source)) {
      return undefined;
    }
    const pkg = packageNameOf(source);
    if (pkg === source || !presetModules.has(pkg)) return undefined;
    // Under the native engine a subpath is the mock's only when the mock exports its
    // leaf (pkg/Swipeable); any other loads its real file, as `jest.mock(pkg)` leaves
    // subpaths alone under Jest (native/loader.mjs, shadowsSubpath). The mock engine
    // has no real package to load, so it keeps serving the mock.
    if (engine === "native" && unexportedPresetSubpath(source) !== null) return undefined;
    return `\0virtual:preset:${source}`;
  };
  // Native engine: the preset package of a subpath whose leaf its mock does not export,
  // or null. Such a subpath is the package itself only when it resolves to the package's
  // entry (pkg/src); resolveId decides that once Vite has resolved it.
  const unexportedPresetSubpath = (source: string): string | null => {
    const pkg = packageNameOf(source);
    if (pkg === source || !presetModules.has(pkg) || presetModules.has(source)) return null;
    if (source.endsWith(".json") || assetPattern?.test(source) || isUtilitySubpath(source)) {
      return null;
    }
    const leaf = subpathLeafOf(source);
    return leaf !== null && (presetExportNames.get(pkg) ?? []).includes(leaf) ? null : pkg;
  };

  /**
   * `compare --hot` only (cli/compare-run.ts wrapper): run this config per file (false) or
   * with hotRuntime 'auto', whatever the project set, so one config is compared in both
   * modes. Keyed by a registered symbol and non-enumerable: not an option anyone writes.
   */
  // 'auto' keeps the project's own recycling options, so the runtime compared is the one it
  // would ship (allowUnboundedMemory does not combine with 'auto').
  const { allowUnboundedMemory: _unbounded, mode: _mode, ...userRecycle } = hotRecycle;
  const setCompareHotRuntime = (value: false | "auto") => {
    const auto = { ...userRecycle, mode: "auto" as const };
    hotRuntimeExplicit = true;
    hotRuntimeOpt = value === "auto" ? auto : false;
    hotRuntimeRequested = value !== false;
    hotRecycle = value === "auto" ? auto : {};
    hotRuntimeAuto = value === "auto";
  };

  const pluginDefinition = {
    name: "vitest-native",
    enforce: "pre",

    // For sibling plugins: jestMockTransform() asks who owns a module before it moves a
    // factory's `jest.requireActual` to Vite (jest-compat/transform.ts). Null until
    // config() has built the policy, and under the mock engine.
    api: {
      // `config`: the asking project's resolved Vite config (OWNERSHIP_KEY).
      nativeOwnership: (config: unknown): NativeOwnershipPolicy | null =>
        engine === "native" ? projectOwnership(config, "jest-compat").policy : null,
      // For the coverage provider (native/coverage-v8.mjs): how to reproduce what Node
      // ran for a file this project's tests load through Node, or null for a file Vite
      // loads (and under the mock engine).
      nodeCoverageTarget: (
        file: string,
        config: unknown,
      ): { root: string; platform: string } | null => {
        if (engine !== "native") return null;
        const { policy } = projectOwnership(config, "coverage");
        if (policy.decideFile(file).owner !== "node") return null;
        return { root: alignRoot, platform };
      },
      // For jestMockTransform(): what this plugin already stands in for a package with,
      // whose manual mock in a __mocks__ folder it then leaves alone, or null. A preset
      // shadows it, or the library runs with its own Jest setup.
      packageCoveredBy: (spec: string): string | null => {
        const preset = presetNameByModule.get(spec);
        if (preset) return `the ${preset} preset`;
        const setup = ownJestSetupFiles.find((file) => packageNameOf(file) === spec);
        return setup ? `its own Jest setup (${setup})` : null;
      },
    },

    // This plugin is `enforce:"pre"` for resolution/transform semantics, but its
    // config decision is wrapped as an order:"post" hook below. Automatic hot
    // selection must see pools and setup files contributed by later plugins.
    async config(userConfig, _env) {
      const hostVite = await runningVite(this);
      hostViteVersion = hostVite?.version ?? null;
      hostViteSource = hostVite?.source ?? "";
      // Serialize options that need to cross from the Vite main process
      // into Vitest worker processes. globalThis does NOT survive this
      // boundary — we use test.env to inject process.env vars instead.
      //
      // Resolve the project root as Vitest does: `test.root` (or `--root`), then Vite's
      // `root`, then process.cwd(). Vitest makes `test.root` Vite's root too, so this is
      // the root configResolved sees; the workers resolve packages from it. This must
      // happen here (not configResolved) because test.env is captured before
      // configResolved runs.
      const resolvedRoot = vitestRootOf(userConfig);
      alignRoot = resolvedRoot;
      const metroOption = options?.metroConfig;
      if (metroOption === true || typeof metroOption === "object") {
        const metroSettings = typeof metroOption === "object" ? metroOption : {};
        let metro;
        try {
          metro = await loadProjectMetroProfile({
            projectRoot: resolvedRoot,
            platform,
            configFile: metroSettings.configFile,
          });
        } catch (error) {
          // A profile the child returned but that failed validation keeps its own code
          // (METRO_PROFILE_INVALID); the config hint only applies to a config that
          // could not be loaded, and it is appended rather than wrapping the message.
          const code = (error as { code?: unknown })?.code;
          if (code !== undefined && code !== "METRO_CONFIG_LOAD_FAILED") throw error;
          throw new VitestNativeError(
            "METRO_CONFIG_LOAD_FAILED",
            `${String((error as Error)?.message ?? error).replace(/^\[vitest-native\] /, "")}\n` +
              `Fix the Metro config, pass metroConfig:{ configFile:'...' } when it lives ` +
              `outside the project root, or use metroConfig:false to explicitly keep ` +
              `vitest-native's built-in React Native defaults.`,
            { cause: error },
          );
        }
        // A custom resolveRequest is code, not data, so it cannot run here. It does not
        // run without metroConfig either, so refusing the declarative profile would keep
        // the same gap while also dropping the extensions that can be honoured, and it
        // would block the common case: tools such as Uniwind and
        // react-native-monorepo-config install one that delegates with narrow redirects.
        // The profile applies, and the gap is named once with the way to close it.
        if (metro.profile.customResolver) {
          console.warn(
            `[vitest-native] The Metro config installs resolver.resolveRequest, which is ` +
              `code and does not run under Vitest. Its source and asset extensions apply; ` +
              `a module it redirects resolves as Vite and Node resolve it. Where a redirect ` +
              `matters to tests, reproduce it with resolve.alias.`,
          );
        }
        sourceExts = [...metro.profile.sourceExts];
        extensions = getConfiguredPlatformExtensions(platform, sourceExts);
        assetExtList = assetExtensionsFor(
          sourceExts,
          metro.profile.assetExts,
          options?.assetExts ?? [],
        );
        if (diagnostics) {
          const childRss = metro.evidence.rss
            ? `, child RSS ${Math.ceil(metro.evidence.rss / 1024 / 1024)} MiB`
            : "";
          console.log(
            `[vitest-native] Metro profile: ${metro.profile.provenance}` +
              `${metro.profile.configPath ? ` (${metro.profile.configPath})` : ""}; ` +
              `sourceExts=${sourceExts.join(",")}; assetExts=${assetExtList.join(",")}; ` +
              `loaded in ${metro.evidence.durationMs ?? "?"}ms${childRss}.`,
          );
          console.log(
            `[vitest-native] Metro resolverMainFields=${metro.profile.resolverMainFields.join(",")} ` +
              `and conditions=${metro.profile.conditionNames.join(",")} are observational; ` +
              `module ownership keeps the package-format policy authoritative.`,
          );
        }
      }
      const jsxTransform = JSX_TRANSFORM;
      // Resolve the concrete engine now that the project root is known. Default
      // (auto) prefers native when RN's Babel deps resolve; silently, with a notice
      // only when it must fall back to mock. See detect.ts / AUTO_PREFERS_NATIVE.
      const decision = detectEngine(requestedEngine, resolvedRoot);
      engine = decision.engine;
      // Explicit engine:'native' without its transform deps must fail HERE, at
      // config time — deferring lets the run start and die mid-suite inside the
      // loader with a stack that doesn't mention configuration at all.
      if (engine === "native" && !decision.nativeAvailable) {
        throw new VitestNativeError(
          "ENGINE_REQUIRES_BABEL",
          `engine:'native' requires react-native, a React Native Babel preset ` +
            `('@react-native/babel-preset', or Expo's from SDK 56), and '@babel/core' ` +
            `to resolve from ${resolvedRoot} — missing: ` +
            `${decision.missing.join(", ")}. React Native and Expo projects ship all ` +
            `three by default. Install what's missing (react-native as a dependency, the ` +
            `toolchain as devDependencies), or set engine:'mock' to run without a ` +
            `React Native install.`,
        );
      }
      // The fallback notice is a warning — a team that believes it is testing real
      // React Native while running the mock is the exact failure mode the engine
      // split exists to prevent.
      if (decision.notice) console.warn(decision.notice);
      // Each engine's branch below prints the banner once it knows the presets (and,
      // for the native engine, the runtime).
      warnRetiredVariables(
        process.env,
        (userConfig as { test?: { env?: Record<string, unknown> } }).test?.env,
      );
      // What workers get: the project context's fields, and `env` for the few
      // variables read back from the config in this process (the memory plan).
      const fields: ProjectContextFields = { platform, diagnostics, projectRoot: resolvedRoot };
      // jest-compat restores jest.replaceProperty() replacements before each test where the
      // project sets restoreMocks, as Jest's restoreMocks does: Vitest's own setting restores
      // only Vitest's mocks (jest-compat/setup.mjs).
      if ((userConfig as { test?: { restoreMocks?: unknown } }).test?.restoreMocks === true) {
        fields.restoreMocks = true;
      }
      const env: Record<string, string> = {};
      const userAlias = (userConfig as { resolve?: { alias?: unknown } }).resolve?.alias;
      // Where aliases point, for the closure walk: every resolve.alias entry, then
      // tsconfig `paths`.
      const aliasTargets = aliasReachedPaths(userAlias, resolvedRoot);
      // tsconfig `paths` too, whenever Vite resolves them for imports: the user turned
      // `resolve.tsconfigPaths` on, or the plugin does for an Expo project (below).
      const userTsconfigPaths = (userConfig.resolve as { tsconfigPaths?: unknown } | undefined)
        ?.tsconfigPaths;
      const pathAliases =
        userTsconfigPaths === true || expoTsconfigPaths(resolvedRoot, userTsconfigPaths)
          ? tsconfigPathAliases(resolvedRoot).entries
          : [];
      aliasTargets.push(
        ...pathAliases.map(([, target]) => target).filter((target) => path.isAbsolute(target)),
      );
      // Every alias the project's imports see, in Vite's order: `test.alias` and
      // `resolve.alias` as Vite merges them (mergedAliasList), then tsconfig `paths` (as
      // wildcard prefixes, whose match differs from a Vite string alias). Node applies them
      // to what project files require, as Vite does to what they import (native/hooks.mjs),
      // and jest.requireActual too (#978). One that cannot cross into a worker (a custom
      // resolver, a function replacement) is listed as skipped, for the error that
      // explains a miss.
      const nodeAliases = serializeResolutionAliases(
        mergedAliasList((userConfig as { test?: { alias?: unknown } }).test?.alias, userAlias),
      );
      nodeAliases.entries.push(
        ...pathAliases
          .sort((a, b) => b[0].length - a[0].length)
          // Marked as tsconfig's own kinds, not Vite string aliases: Vite applies
          // tsconfig paths after the plugins, so its realm must still apply them.
          .map(([find, replacement]): ResolutionAlias => [
            find.endsWith("/") ? { prefix: find } : { exact: find },
            replacement,
          ]),
      );
      // Under experimental.ownershipModel the resolver's record below is the only one.
      if (!(ownershipModel && engine === "native")) {
        if (nodeAliases.entries.length > 0) fields.requireAliases = nodeAliases.entries;
        if (nodeAliases.skipped.length > 0) fields.requireAliasesSkipped = nodeAliases.skipped;
      }
      if (ownershipModel && engine === "native") {
        fields.ownershipModel = ownershipModel;
        // Under the flag the realms must resolve alike, so an alias Node could not apply
        // is refused by name.
        const shared = nodeAliases;
        if (shared.skipped.length > 0) {
          throw new VitestNativeTypeError(
            "INVALID_OPTION",
            `experimental.ownershipModel cannot apply the alias ${shared.skipped
              .map((find) => `"${find}"`)
              .join(", ")} in Node's loaders (a custom resolver, or a replacement that ` +
              `is not a string). Rewrite it as a string or RegExp alias, or leave the flag off.`,
          );
        }
        pendingResolverInputs.set(directoryKey(resolvedRoot), {
          projectRoot: resolvedRoot,
          platform,
          // The source profile, as the require hooks see it (fields.sourceExts below).
          ...(metroOption === true || typeof metroOption === "object" ? { sourceExts } : {}),
          aliases: shared.entries,
        });
      }
      const reactNativeVersion = resolvePackageVersion("react-native", resolvedRoot);
      if (reactNativeVersion) fields.reactNativeVersion = reactNativeVersion;
      // Both engines guard ownership: the native engine per file (native/ownership-ledger.mjs),
      // the mock engine per installed package (mock-package-ledger.mjs).
      const guard = ownershipGuardConfig(options, resolvedRoot);
      fields.ownershipGuard = guard;
      if (engine === "native") {
        // The native guard's allow list, summarised after the run (OwnershipSummaryReporter).
        ownershipAllow.set(resolvedRoot, guard.allow);
        // The native modules a device would have registered, read once here from the
        // installed React Native rather than by every worker (see native-modules.mjs).
        fields.knownNativeModules = knownNativeModulesFor(resolvedRoot);
        fields.nativeModuleSpecs = nativeModuleSpecsFor(resolvedRoot);
        if (options?.nativeModules === "permissive") fields.nativeModules = "permissive";
        fields.expoSdks = [SUPPORTED_EXPO_SDKS.minimum, SUPPORTED_EXPO_SDKS.maximum];
      }
      // Asset extensions for the Node require hook (matches the Vite graph): a CJS
      // `require('./logo.png')` reaching Node's loader must become a Metro-shaped
      // asset module (native/assets.mjs), not be compiled as JS.
      fields.assetExts = assetExtList;
      if (metroOption === true || typeof metroOption === "object") {
        fields.sourceExts = sourceExts;
      }
      if (hotRuntimeRequested && hotRecycle.preserveGlobals?.length) {
        fields.hotPreserveGlobals = hotRecycle.preserveGlobals;
      }
      // Only the opt-out is recorded: the setup file defaults this on under hot.
      if (hotRuntimeRequested && hotRecycle.esmGeneration === false) {
        fields.hotEsmGeneration = false;
      }
      // Only the opt-in is recorded: React and its renderer stay resident by default.
      if (hotRuntimeRequested && hotRecycle.freshRuntime === true) {
        fields.hotFreshRuntime = true;
      }
      // A released module generation is safe to read only through Vitest's interop proxy,
      // which falls back to the module's default export (loader.mjs, releaseGenerations).
      // Without it a test file's late callback would read a cleared binding, so nothing is
      // released.
      const userDeps = (userConfig as { test?: { deps?: { interopDefault?: unknown } } }).test
        ?.deps;
      if (hotRuntimeRequested && userDeps?.interopDefault === false) {
        fields.hotReleaseGenerations = false;
      }

      if (engine !== "native" && options?.experimental?.nodeMocks === true) {
        console.warn(
          `[vitest-native] experimental.nodeMocks applies to engine:'native' only; the mock ` +
            `engine has no Node-loaded packages for a vi.mock to reach, so it is ignored.`,
        );
      }

      // Native engine: externalize RN so it loads through Node's single CJS graph,
      // where the native setup file's hooks Flow-strip it and mock the boundary.
      if (engine === "native") {
        if (options?.mocks && Object.keys(options.mocks).length > 0) {
          throw new VitestNativeError(
            "MOCKS_REQUIRE_MOCK_ENGINE",
            `The "mocks" option is only supported by engine:'mock'. ` +
              `The native engine runs the real react-native module and cannot safely merge ` +
              `arbitrary exports into it. Use vi.mock() in a setup file, ` +
              `mockNativeModule() for native modules, or set engine:'mock'.`,
          );
        }
        // Presets apply to the native engine too: native-runtime libs (Reanimated
        // worklets, gesture-handler natives) can't run in Node and must be shadowed
        // by the same self-contained mocks the mock engine uses. We
        // resolve which presets are active here (sync) and hand the names to the
        // native setup file via env; it builds the mocks in-worker. The actual
        // import redirection happens in resolveId/load (virtual:preset modules).
        const disabledNative = disabledPresetNames(options?.presets);
        const selection = selectPresets(options?.presets, resolvedRoot);
        const nativePresetNames = selection.listed
          ? selection.listed.map((p) => p.name)
          : autoDetectPresetNames(resolvedRoot, diagnostics).filter(
              (n) =>
                !disabledNative.has(n) && autoDetectedPresetApplies(n, "native", options?.presets),
            );
        if (nativePresetNames.length > 0) {
          fields.presetNames = nativePresetNames;
        }
        // 'resolution' implies nodeMocks: the bridge serves a mocked dependency as the
        // test's instance, so Node's own require of it must be served the same.
        if (options?.experimental?.nodeMocks === true || ownershipModel === "resolution") {
          fields.nodeMocks = true;
        }
        // The Jest setup files of installed libraries whose preset steps aside here and
        // that run as themselves (LIBRARY_SETUP_FILES), for the native setup file to
        // run ahead of the project's own.
        let ownJestSupport: string[] = [];
        if (!selection.listed) {
          // Kept with the preset turned off (`presets: { gestureHandler: false }`): under
          // this engine the library runs as itself either way, and its own Jest support
          // is what replaces the native layer Node cannot load (#351).
          const librarySetupFiles = autoDetectPresetNames(resolvedRoot, diagnostics)
            .filter((n) => !nativePresetNames.includes(n))
            .map((n) => LIBRARY_SETUP_FILES[n as PresetName])
            .filter((file): file is string => typeof file === "string");
          if (librarySetupFiles.length > 0) {
            fields.librarySetupFiles = librarySetupFiles;
          }
          // experimental.ownershipModel: these libraries run as themselves under their own
          // Jest support, so both module systems resolve them as Jest does, to `main`
          // (decision (d)): one file, the one their Jest setup and test utilities load.
          ownJestSupport = librarySetupFiles.map((request) => packageNameOf(request));
          ownJestSetupFiles = librarySetupFiles;
          const pending = pendingResolverInputs.get(directoryKey(resolvedRoot));
          if (pending && ownJestSupport.length > 0) pending.ownJestSupport = ownJestSupport;
        }
        if (selection.modulePaths.length > 0) {
          fields.presetModules = selection.modulePaths;
        }
        // Per-preset config (e.g. navigation({ defaultRouteParams })) must travel to
        // the worker, where presets are rebuilt from their name. Only explicitly
        // configured presets carry config; auto-detected ones use their defaults.
        if (selection.listed) {
          const presetConfig: Record<string, Record<string, unknown>> = {};
          for (const p of selection.listed) {
            if (p.config && Object.keys(p.config).length > 0) presetConfig[p.name] = p.config;
          }
          if (Object.keys(presetConfig).length > 0) {
            fields.presetConfig = presetConfig;
          }
        }
        // Precompile React Native's require graph into a single file of lazy
        // factories, once per (RN version × platform × Babel toolchain), disk-cached
        // under node_modules/.cache. Every isolated test file then pays one read and
        // one compile instead of ~440. Built here, in the Vite main process, so the
        // cost is paid once per run rather than in every worker. A null result (RN
        // absent, unwritable cache, an unparseable graph) simply leaves the per-file
        // hooks in charge — the registry is an optimization, never a requirement.
        // Packages that declare React Native in their own manifest ship source Node
        // cannot run — untranspiled JSX, Flow, TypeScript — because they assume Metro
        // will compile them. Detect them, assign them to Node's native transform, and
        // externalize them rather than making every project rediscover the list one
        // SyntaxError at a time.
        // Where the run's tests live, as far as `test.include` reveals it. When the
        // run root sits ABOVE the package under test — an Nx-style invocation from
        // the repository root — the root alone cannot say which package is the
        // project, so a library holding the tests looked like an ordinary dependency
        // and its whole directory was externalized. An include pattern pointing into
        // that package says so directly. A pattern with nothing literal before its
        // first wildcard (the default, `**/*.test.ts`) says nothing and is ignored.
        const includeRoots = testIncludeRoots(
          (userConfig as { test?: { include?: unknown } }).test?.include,
          resolvedRoot,
        );
        // `inline: true` is a user override of the normal ownership boundary. It is
        // recorded in the manifest so diagnostics never claim graph uniqueness when
        // Vitest will give inlining precedence over the engine's external patterns.
        const userInline = (userConfig as { test?: { server?: { deps?: { inline?: unknown } } } })
          .test?.server?.deps?.inline;
        const userInlinesEverything = userInline === true;
        // One lookup per package and directory for this config evaluation. The
        // linked-package check below and the ownership policy share this one;
        // detection keeps its own, because it asks dependencyDirOf, whose answer for
        // a workspace member differs from packageDirOf's (match.mjs). Both are scoped
        // to this call, so a restart in watch mode (which evaluates the config again)
        // resolves afresh.
        const dirOf = memoizePackageDirOf();
        // Workspace source the project imports through aliases (resolve.alias, and
        // tsconfig `paths` where Vite resolves them): a workspace member reached that way
        // has its dependencies walked like a declared one's.
        // Dependencies of installed packages the run does not declare, which are not
        // compiled: Node names them when a file of one cannot run (#883).
        // A diagnostic line is said once, though the run's test files can derive ownership
        // a second time (#998).
        const said = new Set<string>();
        const say = (line: string) => {
          if (diagnostics && !said.has(line)) {
            said.add(line);
            console.log(line);
          }
        };
        // The project's own setup files, read now: config() places its own setup file in
        // the same list below, and a second derivation must see what the first did.
        // One report for every import scan that stops at its file limit: a package's
        // (detection's onImportScanTruncated) and the run's test files' (#998).
        const importScanTruncated = (what: string, limit: number, consequence: string) =>
          say(`[vitest-native] ${what} read from the first ${limit} files only. ${consequence}`);
        const entryFiles = setupEntryFiles(
          (userConfig as { test?: { setupFiles?: unknown } }).test?.setupFiles,
          resolvedRoot,
        );
        // Detection with the packages the run's test and setup files load (#998); with
        // `probeTestLoads`, its probe mode (ReachedPackages).
        // One resolver memo for this project's detections: the run's test files cause up to
        // two more (#998), of the same installed tree, which also keep what the first read.
        const detectDirOf = memoizePackageDirOf(dependencyDirOf);
        const detectOwnership = (
          testImports?: ReadonlySet<string>,
          probeTestLoads?: { imports: ReadonlySet<string>; onLoaded: (names: string[]) => void },
        ) => {
          const scanFoundDependencies: [string, string, string][] = [];
          let unloadedPeers: string[] = [];
          const ecosystem = detectEcosystemPackages(
            [resolvedRoot, ...includeRoots],
            transformPkgs,
            includeRoots,
            neverTransform,
            nativePresetNames,
            detectDirOf,
            {
              compileReactNativeFieldSource:
                ownershipModel && engine === "native"
                  ? { platform, sourceExts, resolvedToMain: ownJestSupport }
                  : undefined,
              reachedPaths: aliasTargets,
              onReachedUndeclared: (name, dir) => {
                {
                  say(
                    `[vitest-native] ${name} (${dir}) is reached through an alias ` +
                      `(resolve.alias or tsconfig paths) but is not a dependency of this ` +
                      `package. Its installed React Native dependencies are compiled as if it ` +
                      `were declared; declaring it makes the dependency explicit.`,
                  );
                }
              },
              onImportedUndeclared: (importer, name, dir, listed) => {
                {
                  const how =
                    listed === "devDependency"
                      ? `lists it only in devDependencies`
                      : `does not list it in its dependencies`;
                  say(
                    `[vitest-native] ${importer} imports ${name} (${dir}) and ${how}. Node ` +
                      `loads ${name} with ${importer}, so it is compiled for Node and the tests' ` +
                      `imports share that copy; listing it in dependencies makes that explicit.`,
                  );
                }
              },
              testImports,
              probeTestLoads,
              reuseReads: testImports !== undefined || probeTestLoads !== undefined,
              onUnloadedPeers: (names) => {
                unloadedPeers = names;
              },
              onScanFoundDependency: (dir, name, parent) => {
                scanFoundDependencies.push([dir, name, parent]);
              },
              onImportScanTruncated: (pkg, limit) => {
                {
                  importScanTruncated(
                    `${pkg}: its imports were`,
                    limit,
                    `Workspace packages it imports from files past that, without listing ` +
                      `them, are not compiled for Node.`,
                  );
                }
              },
            },
          );
          return { ecosystem, scanFoundDependencies, unloadedPeers };
        };
        const deriveOwnership = (testImports?: ReadonlySet<string>): DerivedOwnership => {
          const { ecosystem, scanFoundDependencies, unloadedPeers } = detectOwnership(testImports);
          // The directories Vite owns outright. Handed to the worker so the require
          // hook can say so if Node loads one of their files anyway — which happens
          // when an installed React Native package depends on the very package whose
          // tests are running, and whose only symptom otherwise is state that reads
          // back unset. See checkProjectSourceResolvedByNode in native/hooks.mjs.
          //
          // A directory containing a LINKED detected package is dropped. Running from a
          // repository root, the nearest manifest is the root's own, and every workspace
          // library sits beneath it — including the ones Node owns correctly, whose
          // every load would then be reported as a mistake. Rather than warn wrongly in
          // a layout the engine handles properly, it says nothing there. Installed
          // packages under the directory's own node_modules do not count: they are
          // excluded by the hook itself, and treating them as disqualifying would
          // silence the warning in the case it exists for.
          const linkedDetectedDirs = ecosystem
            .map((name) => dirOf(name, resolvedRoot))
            .filter((dir): dir is string => dir !== null && !/[\\/]node_modules[\\/]/.test(dir));
          const projectDirs = [
            ...new Set(
              [resolvedRoot, ...includeRoots]
                .map((dir) => nearestPackageDir(dir))
                .filter((dir): dir is string => dir !== null),
            ),
          ].filter((dir) => !linkedDetectedDirs.some((detected) => containsPath(dir, detected)));
          const policy = createNativeOwnershipPolicy({
            projectRoot: resolvedRoot,
            explicitTransforms: transformPkgs,
            ecosystemPackages: ecosystem,
            runtimeTransformAugmentations:
              nativePresetNames.length > 0 ? ["preset-pass-through-modules"] : [],
            projectDirs,
            entryFiles,
            serverDepsInlineAll: userInlinesEverything,
            installedTypeScriptToNode: fields.nodeMocks === true,
            packageDirOf: dirOf,
          });
          return { ecosystem, projectDirs, scanFoundDependencies, policy, unloadedPeers };
        };
        const derived = deriveOwnership();
        const { ecosystem, projectDirs } = derived;
        if (projectDirs.length > 0) {
          fields.projectDirs = projectDirs;
        }
        if (derived.scanFoundDependencies.length > 0) {
          fields.scanFoundDependencies = derived.scanFoundDependencies;
        }
        const holder: ProjectOwnership = { policy: derived.policy };
        if (derived.unloadedPeers.length > 0) {
          holder.testPeers = {
            peers: derived.unloadedPeers,
            loadedBy: (imports) => {
              let loaded: string[] = [];
              detectOwnership(undefined, { imports, onLoaded: (names) => (loaded = names) });
              return loaded;
            },
            derive: deriveOwnership,
            truncated: (found) => {
              const unread = derived.unloadedPeers.filter((peer) => !found.has(peer));
              if (unread.length > 0) {
                const one = unread.length === 1;
                importScanTruncated(
                  `the imports of this run's test and setup files were`,
                  MAX_RUNTIME_FILES,
                  `${unread.join(", ")}, which only they could load, ${one ? "is" : "are"} ` +
                    `not compiled for Node if a file past that imports ${one ? "it" : "them"}; ` +
                    `listing ${one ? "it" : "them"} in devDependencies makes that explicit.`,
                );
              }
            },
          };
        }
        assertInlineOwnership(userInline, derived.policy);

        const userTest = (
          userConfig as {
            test?: {
              fileParallelism?: boolean;
              maxWorkers?: number | string;
              pool?: unknown;
              isolate?: unknown;
            };
          }
        ).test;
        const userPool = userTest?.pool;
        // VM pools are incompatible with the native engine itself, irrespective of
        // whether automatic hot selection would otherwise decline.
        if (isVmPool(userPool)) throw vmPoolUnsupported(userPool);
        nativeRoots.add(vitestRootOf(userConfig));

        // Admit the hot runtime BEFORE compiling React Native's registry. On a
        // constrained container the registry build itself is a material memory
        // event, so discovering here that only an unrecyclable one-worker run fits
        // gives the user a deterministic configuration error instead of risking an
        // OOM during an optimization that the run cannot safely use anyway.
        let hotMemory:
          | {
              plan: HotMemoryPlan;
              memoryLimit: number;
              allowUnboundedMemory: boolean;
              replan: (requestedWorkers: number) => HotMemoryPlan;
              formatPlan: (plan: HotMemoryPlan) => string[];
              formatDecision: (plan: HotMemoryPlan) => string;
              capWarning: boolean;
            }
          | undefined;
        if (hotRuntimeRequested) {
          const {
            createHotMemoryPlan,
            formatHotMemoryPlan,
            formatHotWorkerDecision,
            resolveRequestedWorkers,
          } = await import("./native/memory.mjs");
          const requestedWorkers = resolveRequestedWorkers(userTest?.maxWorkers, {
            fileParallelism: userTest?.fileParallelism,
          });
          // A worker count the user set is bounded by memory alone; the automatic
          // count (performance cores up to six, else four) bounds only the automatic choice
          // (see createHotMemoryPlan).
          const plan = createHotMemoryPlan({
            requestedWorkers,
            explicitWorkers: userTest?.maxWorkers != null,
          });
          const allowUnboundedMemory = hotRecycle.allowUnboundedMemory === true;
          const configConflict = hotAutoConfigDeclineReason(userPool, userTest?.isolate);
          if (!hotRuntimeAuto && configConflict !== null)
            throw hotRuntimeOverridden(configConflict);
          const autoDeclineReason = hotRuntimeAuto
            ? (configConflict ??
              workerVitestMismatchReason(nativeWorkerPath, resolvedRoot) ??
              (plan.maxWorkers < 2
                ? `the ${plan.source} memory/scheduler plan selects only one unrecyclable worker`
                : null))
            : null;
          if (autoDeclineReason !== null) {
            if (hotRuntimeExplicit || diagnostics) {
              console.warn(
                `[vitest-native] hotRuntime${hotRuntimeOpt === "auto" ? ":'auto'" : " mode:'auto'"} ` +
                  `kept default isolation: ${autoDeclineReason}.`,
              );
            }
          } else if (!allowUnboundedMemory && plan.maxWorkers < 2) {
            throw new VitestNativeError(
              "HOT_MEMORY_UNBOUNDED",
              `hotRuntime cannot enforce its memory budget with one worker because Vitest ` +
                `batches every file into one unrecyclable task. ` +
                // admittedWorkers is memory's figure, uncapped for a count the user set,
                // so name whichever of the two chose one worker.
                (plan.admittedWorkers < 2
                  ? `The effective ${plan.source} memory ceiling admits only one worker. `
                  : `This config selects one worker (maxWorkers or fileParallelism). `) +
                `Use hotRuntime:'auto' (or mode:'auto' in the options object) to fall back to ` +
                `per-file isolation here, hotRuntime:false, provide enough memory for at ` +
                `least two workers, or explicitly accept unbounded growth with ` +
                `hotRuntime:{ allowUnboundedMemory:true }.`,
            );
          }
          // Only memory caps a worker count the user set, and running fewer workers
          // than they asked for is worth a line even when 'auto' chose hot.
          // configureVitest prints it, once it knows hot still runs: under 'auto' a
          // group conflict can hand the project back to Vitest's own count.
          const capWarning =
            autoDeclineReason === null &&
            !allowUnboundedMemory &&
            userTest?.maxWorkers != null &&
            plan.maxWorkers < requestedWorkers;
          if (autoDeclineReason === null && diagnostics) {
            printHotMemoryPlan(formatHotMemoryPlan(plan));
            if (allowUnboundedMemory) {
              console.warn(
                `[vitest-native] memory: allowUnboundedMemory:true disables the automatic ` +
                  `worker cap and process-RSS enforcement.`,
              );
            }
          }
          if (autoDeclineReason === null) {
            env.VITEST_NATIVE_MEMORY_PLAN = JSON.stringify({
              ...plan,
              enforced: !allowUnboundedMemory,
            });
            hotMemory = {
              plan,
              memoryLimit: hotRecycle.memoryLimit ?? plan.workerHeapLimit,
              allowUnboundedMemory,
              replan: (count) =>
                createHotMemoryPlan({ requestedWorkers: count, explicitWorkers: true }),
              formatPlan: formatHotMemoryPlan,
              formatDecision: formatHotWorkerDecision,
              capWarning,
            };
          }
        }

        const registryOptions: RegistryOptions = {
          projectRoot: resolvedRoot,
          platform,
          reactNativeVersion: reactNativeVersion ?? "0.0.0",
          assetExts: assetExtList,
          sourceExts,
          diagnostics,
          libraryEntries: libraryRegistryEntries(resolvedRoot, fields.presetNames ?? []),
        };
        const useRegistries = (registries: BuiltRegistries | StartedRegistries | null) => {
          if (registries?.registry) fields.registry = registries.registry;
          if (registries?.libraryRegistry) fields.libraryRegistry = registries.libraryRegistry;
        };
        // experimental.ownershipModel: the registry's walk resolves with the shared
        // resolver, whose inputs are final only in configureVitest (the conditions come
        // from Vitest's worker arguments). It is built there, before any worker starts,
        // and waited for.
        //
        // Otherwise a cache miss is built before the run (`registryBuild: 'wait'`, the
        // default). Files that start before a background build lands load React Native
        // file by file, and compile it inside their tests: every worker the same files at
        // once, since none is in the transform cache yet. On a cold run that is several
        // times the build's own work, counted against the test timeout (#873). With
        // `registryBuild: 'background'` the registry compiles beside the run and later
        // files use it (startRegistryBuild records why, and the options rejected); it
        // still waits under the hot runtime (a hot worker keeps React Native resident from
        // its first file), on CI (only total time counts there), and under the test seam
        // registryWaitForced.
        if (fields.ownershipModel) {
          pendingRegistries.set(directoryKey(resolvedRoot), registryOptions);
        } else if (
          hotMemory !== undefined ||
          options?.registryBuild !== "background" ||
          (await loadRegistryProcess().then((rp) => rp.registryWaitForced() || rp.isCI()))
        ) {
          useRegistries(await buildRegistryFor(registryOptions));
        } else {
          const started = await startRegistryFor(registryOptions);
          if (started.wait) useRegistries(await buildRegistryFor(registryOptions));
          else if (started.pending) {
            fields.registryPending = started.pending;
            backgroundRegistryRoots.add(directoryKey(resolvedRoot));
          } else useRegistries(started);
        }

        // Lazy import: pulls in vitest/node, which only exists when running under
        // Vitest (not plain Vite). Memory admission above deliberately has no
        // Vitest dependency, so it can run before the registry optimization.
        let hot:
          | { pool: PoolRunnerInitializer; runnerPath: string; maxWorkers?: number }
          | undefined;
        let hotPoolOptions: NativePoolOptions | undefined;
        if (hotMemory) {
          const { nativePool } = await import("./native/pool.js");
          hotPoolOptions = {
            workerEntry: nativeWorkerPath,
            projectRoot: resolvedRoot,
            recycleAfterFiles: hotRecycle.recycleAfterFiles,
            memoryLimit: hotMemory.memoryLimit,
            memoryPlan: hotMemory.plan,
            allowUnboundedMemory: hotMemory.allowUnboundedMemory,
            diagnostics,
          };
          hot = {
            pool: nativePool(hotPoolOptions),
            runnerPath: nativeRunnerPath,
            maxWorkers: hotMemory.allowUnboundedMemory ? undefined : hotMemory.plan.maxWorkers,
          };
        }
        printEngineBanner(
          engine,
          platform,
          resolvedRoot,
          [...nativePresetNames, ...selection.moduleSpecs],
          hot !== undefined,
          ownershipModel,
          fields.nodeMocks === true,
        );
        if (hot) {
          hotSelections.set(vitestRootOf(userConfig), {
            pool: hot.pool,
            userPool,
            userRunner: userRunnerOf(userConfig),
            userMaxWorkers: userTest?.maxWorkers,
            singleWorkerAccepted: hotMemory?.allowUnboundedMemory === true,
            memory:
              hotMemory && hotPoolOptions && !hotMemory.allowUnboundedMemory
                ? {
                    plan: hotMemory.plan,
                    poolOptions: hotPoolOptions,
                    userMemoryLimit: hotRecycle.memoryLimit !== undefined,
                    replan: hotMemory.replan,
                    formatPlan: hotMemory.formatPlan,
                    formatDecision: hotMemory.formatDecision,
                    capWarning: hotMemory.capWarning,
                  }
                : undefined,
          });
        } else {
          hotSelections.delete(vitestRootOf(userConfig));
        }
        const nativeConfig = nativeEngineConfig(
          nativeSetupPath,
          fields,
          extensions,
          transformPkgs,
          hot,
          jsxTransform,
          userPool,
          ecosystem,
          resolvedRoot,
          userInlinesEverything,
          projectDirs,
          derived.policy,
        );
        nativeConfig.test.env = withProjectContext(fields, env, resolvedRoot);
        (nativeConfig as Record<string, unknown>)[OWNERSHIP_KEY] = holder;
        if (!hot && userRunnerOf(userConfig) == null) {
          (nativeConfig.test as { runner?: string }).runner = testRunnerPath;
        }
        return asCompatibleViteConfig(nativeConfig);
      }

      // --- mock engine (existing behaviour) ---
      if (hotRuntimeRequested && hotRuntimeExplicit) {
        console.warn(
          `[vitest-native] 'hotRuntime' only applies to engine:'native' (resolved engine: '${engine}'); ignoring.`,
        );
      }
      // Custom mock overrides (validated above to be serializable).
      if (options?.mocks && Object.keys(options.mocks).length > 0) {
        fields.mocks = options.mocks;
      }

      // An explicit ARRAY is the full list, so setup.ts must not auto-detect. The
      // object form keeps detection — the worker does that itself — and only needs to
      // know which names to drop. `resolved` is not assigned until configResolved,
      // so neither branch can read it here.
      const selection = selectPresets(options?.presets, resolvedRoot);
      printEngineBanner(engine, platform, resolvedRoot, [
        ...mockEnginePresetNames(selection.listed, options?.presets, resolvedRoot),
        ...selection.moduleSpecs,
      ]);
      if (selection.modulePaths.length > 0) {
        fields.presetModules = selection.modulePaths;
      }
      if (selection.listed) {
        fields.presetNames = selection.listed.map((p) => p.name);
      } else {
        const disabled = disabledPresetNames(options?.presets);
        if (disabled.size > 0) {
          fields.presetDisabled = [...disabled];
        }
      }

      return asCompatibleViteConfig({
        // Match RN's Babel preset: automatic JSX runtime, so app/test files using
        // JSX without importing React compile to `react/jsx-runtime` rather than
        // `React.createElement` ("React is not defined").
        ...jsxTransform,
        // See native/apply.ts: `conditions` and `mainFields` cover the client
        // environment only, and Vitest runs tests in the ssr one — a package shipping
        // a React Native build behind either mechanism would otherwise resolve to its
        // web build.
        // Metro resolves `react-native` ahead of the standard fields, and plenty of
        // packages published before `exports` still ship their native build that way.
        // Vite drops `mainFields` for the ssr environment exactly as it drops
        // `conditions` (see getDefaultEnvironmentOptions), so this has to be set where
        // the tests resolve. Vite's own server defaults are kept underneath;
        // `browser` is deliberately NOT added — Metro lists it, but under Node it would
        // pull the web build of any package that has a browser field and no
        // react-native one.
        ssr: {
          resolve: {
            conditions: ["react-native"],
            mainFields: ["react-native", "module", "jsnext:main", "jsnext"],
          },
        },
        resolve: {
          extensions,
          conditions: ["react-native"],
          mainFields: ["react-native", "module", "jsnext:main", "jsnext"],
          // Single React instance across test code, the mock, and the renderer —
          // avoids a null hooks dispatcher from duplicate react copies in some
          // consumer projects (e.g. mock FlatList's useImperativeHandle).
          dedupe: [...REACT_DEDUPE],
        },
        test: {
          setupFiles: [setupFilePath, presetReadyPath],
          env: withProjectContext(fields, env, resolvedRoot),
          ...(userRunnerOf(userConfig) == null ? { runner: testRunnerPath } : {}),
        },
      });
    },

    async configResolved(config) {
      viteConfig = config;
      projectJsx = projectJsxOptions(config.oxc);

      // load() is synchronous for assets; it needs the module generator in hand.
      assetModules ??= await loadAssetModules();

      // Recorded here rather than guessed later: the resolved plugin list is the only
      // place that knows whether the hoisting transform is actually installed.
      jestMockTransformPresent = (config.plugins ?? []).some(
        (plugin) => (plugin as { name?: string })?.name === "vitest-native:jest-mock-hoist",
      );

      // Vitest folds Vite `ssr.noExternal` / environment noExternal settings into
      // server.deps.inline during its pre-ordered configResolved hook. Re-check the
      // FINAL shape here so an indirect inline-all or a later-merged package pattern
      // cannot bypass the config() guard above.
      const finalInline = (
        config as unknown as { test?: { server?: { deps?: { inline?: unknown } } } }
      ).test?.server?.deps?.inline;
      if (engine === "native")
        assertInlineOwnership(finalInline, projectOwnership(config, "configResolved").policy);

      const duplicateReact = findDuplicateReact(
        (specifier, from) => {
          try {
            return createRequire(path.join(from, "package.json")).resolve(specifier);
          } catch {
            return null;
          }
        },
        config.root,
        ["@testing-library/react-native", "react-test-renderer", "react-native"],
      );
      if (duplicateReact) {
        console.warn(
          `[vitest-native] Two copies of React are resolvable: your project loads one, ` +
            `and '${duplicateReact.consumer}' loads another.\n` +
            `  project: ${duplicateReact.projectCopy}\n` +
            `  ${duplicateReact.consumer}: ${duplicateReact.otherCopy}\n` +
            `React throws "Cannot read properties of null (reading 'use')" when hooks run ` +
            `through a second copy, which React Native Testing Library reports as a failure ` +
            `to detect host component names. Install a single React version at the project ` +
            `root (npm dedupe, or match the version '${duplicateReact.consumer}' expects).`,
        );
      }

      // Validate peer dependencies (table shared with the CLI's doctor command).
      const peerErrors: string[] = [];
      for (const { name, minimum, maximumMajor, optional } of PEER_REQUIREMENTS) {
        if (optional) continue; // reported below, never fatal
        // Vitest is checked in configureVitest against the running instance: under a
        // wrapper such as Vite+ the project root may not resolve `vitest` at all. Here only
        // a Vitest found by name and older than the range is refused, so that an older
        // Vitest (whose configureVitest differs or is missing) still stops by name.
        if (name === "vitest") {
          const found = resolvePackageVersion("vitest", config.root);
          if (found === null || !(majorOf(found) < 5)) continue;
        }
        const error = validatePeerDependency(
          name,
          minimum,
          config.root,
          maximumMajor,
          name === "vite" ? hostViteVersion : undefined,
          name === "vite" ? hostViteSource : undefined,
        );
        if (error) peerErrors.push(error);
      }
      // React Native is not a peer of this package, but below its floor the native engine
      // has no path for it (docs/versioning.md): stop by name, with the peers. Only under
      // the native engine; the mock engine does not load React Native.
      const reactNativeVersion =
        engine === "native" ? resolvePackageVersion("react-native", config.root) : null;
      if (reactNativeVersion && isBelowSupportedReactNative(reactNativeVersion)) {
        peerErrors.push(unsupportedReactNativeMessage(reactNativeVersion)!);
      }
      if (peerErrors.length > 0) {
        throw new VitestNativeError(
          "UNSUPPORTED_PEER",
          `Unsupported peer dependencies:\n- ${peerErrors.join("\n- ")}`,
        );
      }

      // Optional peers (RNTL): report but never block — absent is a valid setup.
      for (const { name, minimum, maximumMajor, optional } of PEER_REQUIREMENTS) {
        if (!optional) continue;
        const error = validatePeerDependency(name, minimum, config.root, maximumMajor);
        if (error && !error.includes("not found")) {
          console.warn(`[vitest-native] ${error}`);
        }
      }

      // A React Native newer than the supported range, and an Expo SDK outside it: a
      // warning, as for the optional peers. Failing the run would stop the tests that pass
      // on it too. Once per process: every project of a run, and the root config, resolve
      // their config here.
      const expoVersion = installedExpoVersion(config.root);
      for (const problem of [
        reactNativeVersion && unsupportedReactNativeMessage(reactNativeVersion),
        expoVersion && unsupportedExpoSdkMessage(expoVersion),
      ]) {
        if (problem && !warnedExpoProblems.has(problem)) {
          warnedExpoProblems.add(problem);
          console.warn(`[vitest-native] ${problem}`);
        }
      }

      // Now we have the real project root — resolve options from consumer context.
      // With the engine decided in config(): `auto` reaching resolveOptions read as the
      // mock engine, so presets the native engine does not apply were redirected anyway.
      resolved = await resolveOptions({ ...options, engine }, config.root, {
        extensions,
        assetExts: assetExtList,
      });
      try {
        realRnPackageJson = createRequire(path.join(config.root, "package.json")).resolve(
          "react-native/package.json",
        );
      } catch {
        // RN not installed (mock engine works without it) — keep virtualizing.
      }
      // The authoritative engine is the one decided in config(); keep ResolvedOptions in sync.
      resolved.engine = engine;

      // Build preset module lookup and read export names.
      // Export names are read here, at Vite config time, without calling the
      // factory (which requires vitest, only available in worker processes). Most
      // are a static list; a module with exportsFor (skia) reads its own from the
      // package installed at the project root, and is not shadowed when there is none.
      const exportsByModule: Record<string, string[] | null> = {};
      for (const preset of resolved.presets) {
        let shadows = false;
        for (const [moduleName, presetModule] of Object.entries(preset.modules)) {
          const names = presetModule.exportsFor
            ? presetModule.exportsFor({
                projectRoot: config.root,
                platform: resolved.platform,
                engine,
              })
            : presetModule.exports;
          exportsByModule[moduleName] = names;
          if (names === null) continue;
          shadows = true;
          presetModules.set(moduleName, presetModule.factory);
          presetNameByModule.set(moduleName, preset.name);
          presetExportNames.set(moduleName, names);
        }
        // A preset listed by hand that finds none of its packages would shadow nothing,
        // and the real package would load in its place (an auto-detected one is only
        // active when its package resolves).
        const readsInstalled = Object.values(preset.modules).some((m) => m.exportsFor);
        if (!shadows && readsInstalled && Array.isArray(options?.presets)) {
          throw new VitestNativeError(
            "PRESET_UNAVAILABLE",
            `The ${preset.name} preset is listed in \`presets\`, and none of its packages ` +
              `(${Object.keys(preset.modules).join(", ")}) resolves from the project root, ` +
              `${config.root}. Set the Vitest project's \`root\` to the package that ` +
              `depends on them.`,
          );
        }
      }
      presetExportsByRoot.set(vitestRootOf(config), exportsByModule);

      // projectBabel: the project's Babel config for the project source that needs a
      // plugin Oxc does not cover (project-babel.ts). A Babel Vite plugin in the config
      // (a babel() entry) runs its own plugin list on the output, which repeats an
      // entry the engine already applied without effect, so this does not step aside.
      const babelRoute = createProjectBabel(
        config.root,
        options?.projectBabel ?? "auto",
        {
          active: resolved.presets.map((preset) => preset.name as PresetName),
          hasExpo: installedManifest(config.root, "expo") !== null,
          platform: resolved.platform,
          onCompile: diagnostics
            ? (file, reasons) =>
                console.log(`[vitest-native] projectBabel: ${file} (${reasons.join(", ")})`)
            : undefined,
        },
        // Once per reason: at startup for the project root, then the first time a file
        // compiles for a reason the root does not have (`overrides`, Flow).
        (reasons) =>
          console.log(
            `[vitest-native] projectBabel: project source that needs it compiles with the ` +
              `project's Babel config, for ${reasons.join(", ")}. ` +
              `Set projectBabel: 'never' to compile it with Oxc only.`,
          ),
      );
      if (babelRoute) projectBabels.set(path.resolve(config.root), babelRoute);
      else projectBabels.delete(path.resolve(config.root));
      // The native engine requires @babel/core; the mock engine does not, and without it
      // the project's Babel config cannot be read (missingBabelCoreNotice).
      if (!babelRoute) {
        const notice = missingBabelCoreNotice(config.root, options?.projectBabel ?? "auto");
        if (notice) console.warn(notice);
      }
      babelRoute?.announceRoot();

      // Read the facade's export list from React Native's own index.
      if (engine === "native") {
        rnFacadeRoot = config.root;
        try {
          const indexPath = createRequire(path.join(config.root, "package.json")).resolve(
            "react-native",
          );
          const indexSource = fs.readFileSync(indexPath, "utf8");
          const names = parseReactNativeExports(indexSource);
          rnFacadeExports = names.length > 0 ? names : null;
        } catch {
          // React Native not resolvable — keep `react-native` externalized.
          rnFacadeExports = null;
        }
      }

      // Build the asset regex from the resolved extensions list. Extensions are
      // escaped (user-supplied entries may contain regex metacharacters) and the
      // match is case-insensitive ("LOGO.PNG" is an asset too — the native
      // loader already lowercases; the engines must agree).
      const escaped = resolved.assetExts.map((e) => e.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      assetPattern = new RegExp(`\\.(${escaped.join("|")})$`, "i");
    },

    // experimental.ownershipModel: a file added or removed in watch mode can change what
    // a bare request resolves to (a package installed, a fixture written), so the Vite
    // realm forgets its held answers, as each worker does at its own start.
    configureServer(server) {
      if (!ownershipModel) return;
      // Attached unconditionally: Vitest calls configureVitest, where the resolvers are
      // created, after the server exists, so the map is still empty here.
      const forget = () => {
        for (const resolver of viteResolvers.values()) resolver.clear();
      };
      server.watcher.on("add", forget);
      server.watcher.on("unlink", forget);
      server.watcher.on("addDir", forget);
      server.watcher.on("unlinkDir", forget);
    },

    resolveId(source, importer) {
      // Native engine: React Native itself still lives in Node's CJS graph, but the
      // app/test graph reaches it through a facade module (see load()) so Vitest
      // owns the module id and vi.mock('react-native') can intercept it. Third-party
      // preset modules (Reanimated, etc.) are redirected to virtual mocks as under
      // the mock engine — their native runtimes cannot load in Node.
      if (engine === "native") {
        if (source === "react-native" && rnFacadeExports !== null) {
          return "\0virtual:rn-facade";
        }
        const presetHit = resolvePresetId(source);
        if (presetHit) return presetHit;
        const resolveReal = () =>
          resolveExtensionless(source, importer) ??
          sharedResolution(
            source,
            importer,
            (this as { environment?: { config?: { root?: string } } }).environment?.config?.root,
          ) ??
          alignedResolution(source, importer);
        const entryOf = assetPattern ? unexportedPresetSubpath(source) : null;
        if (entryOf === null) {
          const real = resolveReal();
          if (real !== undefined || !mayHavePlatformSubpath(source)) return real;
          // A package's extensionless subpath lands on its platform file, as React
          // Native's own require of it does (platformSubpathFile, #573).
          return this.resolve(source, importer, { skipSelf: true }).then((hit) => {
            if (!hit || hit.external) return hit;
            const file = stripFsPrefix(hit.id.split("?")[0]);
            const variant = platformSubpathFile(source, file, platform, sourceExts);
            return variant === null ? hit : { ...hit, id: variant };
          });
        }
        // A subpath that resolves to the package's own entry (pkg/src) is the package,
        // and gets the root mock on every route (isPackageEntryFile).
        return this.resolve(source, importer, { skipSelf: true }).then((hit) =>
          hit &&
          isPackageEntryFile(entryOf, stripFsPrefix(hit.id.split("?")[0]), importer?.split("?")[0])
            ? `\0virtual:preset:${entryOf}`
            : resolveReal(),
        );
      }

      // Redirect react-native root import to a virtual module.
      // The real mock is wired up by vi.mock() in the setup file.
      if (source === "react-native") {
        return "\0virtual:react-native";
      }

      // Redirect react-native subpath imports (e.g. react-native/Libraries/...).
      // The package manifest is exempt: `require('react-native/package.json').version`
      // is a common version gate and must read the real file, not the mock.
      if (source.startsWith("react-native/")) {
        if (source === "react-native/package.json" && realRnPackageJson) {
          return realRnPackageJson;
        }
        return `\0virtual:rn-subpath:${source}`;
      }

      // Redirect preset-provided modules (and their subpaths) to virtual stubs.
      const presetId = resolvePresetId(source);
      if (presetId) {
        return presetId;
      }

      // Layer 1: Metro-compatible extensionless resolution for node_modules.
      const extensionless = resolveExtensionless(source, importer);
      if (extensionless !== undefined) return extensionless;

      return undefined;
    },

    load(id) {
      // Project source: with the project's Babel config where it needs a plugin Oxc does
      // not cover (project-babel.ts), else JSX in a .js file as Metro and babel-jest
      // compile it (project-jsx.ts). Only a dev environment (Vitest's) has a plugin
      // container to ask first.
      const chain = (this.environment as { pluginContainer?: LoadChain } | undefined)
        ?.pluginContainer;
      const jsx = () =>
        loadProjectJsx(id, projectJsx, viteConfig, chain, diagnostics ? console.log : undefined);
      const projectBabel = projectBabelFor(
        (this.environment as { config?: { root?: string } } | undefined)?.config?.root,
      );
      if (projectBabel && isProjectSourceFile(id)) {
        return projectBabel
          .load(id, chain)
          .then((compiled) =>
            compiled == null && projectJsx && isProjectJsFile(id) ? jsx() : compiled,
          );
      }
      if (projectJsx && isProjectJsFile(id)) return jsx();
      // A package's .js file that Vite serves uncompiled and cannot parse: JSX in a
      // package the native engine does not detect (#763). Native only: the mock engine
      // compiles the packages it inlines through its own path.
      if (engine === "native" && projectJsx && isPackageJsFile(id)) {
        return loadPackageJsx(
          id,
          projectJsx,
          viteConfig,
          chain,
          diagnostics ? console.log : undefined,
        );
      }

      // The native engine's react-native facade. It re-exports the SAME instance
      // Node's graph holds — `_rn.View` is the very object an externalized library
      // sees — so nothing about React Native's behaviour or identity changes. What
      // changes is ownership of the module id: because the app/test graph now
      // imports a module Vitest resolved, `vi.mock('react-native', …)` and
      // `importOriginal()` work under the native engine, which is the single most
      // common thing a migrating Jest suite reaches for.
      //
      // Every name is a getter on the module's exports, read when used, as Jest's Babel
      // output reads `_reactNative.View` at the point of use. Binding them at module start
      // would run all of React Native's lazy getters and load its whole graph for a file
      // that uses two components (#528). A getter also keeps a deprecated member's notice
      // to where one is used.
      if (id === "\0virtual:rn-facade" && rnFacadeExports !== null) {
        const cached = virtualCodeCache.get(id);
        if (cached) return cached;
        const code = [
          `import { createRequire } from "node:module";`,
          `const _rn = createRequire(${JSON.stringify(
            path.join(rnFacadeRoot, "package.json"),
          )})("react-native");`,
          `export default _rn;`,
          `for (const name of ${JSON.stringify(rnFacadeExports)}) {`,
          `  Object.defineProperty(__vite_ssr_exports__, name, {`,
          `    enumerable: true,`,
          `    configurable: true,`,
          `    get: () => _rn[name],`,
          `  });`,
          `}`,
        ].join("\n");
        virtualCodeCache.set(id, code);
        return code;
      }

      // Preset virtual modules — served for BOTH engines. Under native this is the
      // only virtualization (react-native itself loads from Node's CJS graph). The
      // generated module reads named exports from the runtime mock stored on
      // globalThis by the (mock or native) setup file.
      if (id.startsWith("\0virtual:preset:")) {
        const cached = virtualCodeCache.get(id);
        if (cached) return cached;

        const specifier = id.slice("\0virtual:preset:".length);
        // A preset can shadow a subpath as a module of its own
        // (react-native-unistyles/reanimated); that module serves it, not the
        // package root's mock with the subpath as a leaf.
        const pkg = presetExportNames.has(specifier) ? specifier : packageNameOf(specifier);
        const exportNames = presetExportNames.get(pkg) || [];
        // Subpath imports (pkg/lib/Swipeable) get the mock export matching the
        // leaf module name as their default — real deep entries export that one
        // thing. Root imports honor a factory-provided default (e.g. svg's Svg
        // component), falling back to the namespace object when the mock has
        // none; unknown leaves warn under diagnostics since the namespace
        // default is usually not what the importer wanted.
        const leaf = specifier === pkg ? null : subpathLeafOf(specifier);
        const fallback = `('default' in _m ? _m['default'] : _m)`;
        const code = [
          `const _m = (globalThis.__vitest_native_preset_mocks || {})[${JSON.stringify(pkg)}] || {};`,
          ...exportNames.map((n) => `export const ${n} = _m['${n}'];`),
          ...(leaf
            ? [
                `const _hit = ${JSON.stringify(leaf)} in _m;`,
                `if (!_hit && ${diagnostics}) console.warn(${JSON.stringify(
                  `[vitest-native] '${specifier}' has no matching export on the '${pkg}' preset mock; serving the root mock namespace.`,
                )});`,
                `export default (_hit ? _m[${JSON.stringify(leaf)}] : ${fallback});`,
              ]
            : [`export default ${fallback};`]),
        ].join("\n");
        virtualCodeCache.set(id, code);
        return code;
      }

      // Asset imports evaluate to what Metro's asset modules evaluate to: the id
      // React Native's asset registry assigns to the asset's Metro descriptor (see
      // native/assets.mjs). Under the native engine that is React Native's real
      // registry, reached through Node's loader like the rest of React Native, so
      // Image.resolveAssetSource finds it; under the mock engine it is the mock's
      // AssetRegistry, which the mock's resolveAssetSource reads.
      const fsPath = stripFsPrefix(id);
      if (assetPattern.test(fsPath)) {
        // configResolved loads it; Vite never calls load() before that hook.
        if (!assetModules) {
          throw new VitestNativeError(
            "TRANSFORM_FAILED",
            `asset '${fsPath}' was loaded before the plugin's configResolved hook ran.`,
          );
        }
        const assetOptions = { projectRoot: alignRoot || process.cwd(), platform };
        return engine === "native"
          ? assetModules.nativeAssetModuleSource(fsPath, { ...assetOptions, format: "esm" })
          : assetModules.mockAssetModuleSource(fsPath, assetOptions);
      }

      // Native engine serves RN from Node's CJS graph — nothing else to load here.
      if (engine === "native") return undefined;

      // The root react-native module. In a normal run setup.ts's
      // vi.mock('react-native') intercepts this id and serves the mock directly, so
      // this source is never evaluated. It matters when a TEST registers its own
      // vi.mock('react-native', …): that replaces setup's registration, and the
      // factory's importOriginal() then resolves to THIS module. Re-exporting the
      // runtime mock is what makes the usual spread-and-override form work —
      // otherwise `{ ...(await importOriginal()) }` spreads nothing and every export
      // the test did not name disappears.
      if (id === "\0virtual:react-native") {
        const cacheKey = "\0rn-root";
        let code = virtualCodeCache.get(cacheKey);
        if (!code) {
          code = [
            `const _rn = globalThis.__vitest_native_mock || {};`,
            ...RN_EXPORT_NAMES.map((n) => `export const ${n} = _rn['${n}'];`),
            `export default _rn;`,
          ].join("\n");
          virtualCodeCache.set(cacheKey, code);
        }
        return code;
      }

      // Subpath imports (react-native/Libraries/*, react-native/jest-preset, etc.)
      // Re-export everything from the root mock stored on globalThis by setup.ts.
      // By the time test code evaluates these, setup.ts has already run.
      // The default export is the mock export matching the leaf module name —
      // `import Platform from 'react-native/Libraries/Utilities/Platform'` must
      // yield Platform, not the whole mock. Unknown leaves fall back to the root
      // mock. Code only varies by leaf, so it's cached per leaf.
      if (id.startsWith("\0virtual:rn-subpath:")) {
        const subpath = id.slice("\0virtual:rn-subpath:".length);
        const leaf = subpathLeafOf(subpath);
        const known = leaf && RN_EXPORT_NAME_SET.has(leaf) ? leaf : null;
        const cacheKey = `\0rn-subpath:${known ?? ""}`;
        let code = virtualCodeCache.get(cacheKey);
        if (!code) {
          code = [
            `const _rn = globalThis.__vitest_native_mock || {};`,
            ...RN_EXPORT_NAMES.map((n) => `export const ${n} = _rn['${n}'];`),
            known ? `export default _rn[${JSON.stringify(known)}];` : `export default _rn;`,
          ].join("\n");
          virtualCodeCache.set(cacheKey, code);
        }
        return code;
      }

      return undefined;
    },

    transform(code, id) {
      // A module loaded for a worker is progress the hang watch's events cannot show.
      hangActivity?.();
      warnIfJestMockUnhoisted(code, id);
      // This hook is an ACTUAL observation that Vite claimed the file. A Node-owned
      // package reaching it is therefore not a hypothetical resolver disagreement:
      // evaluating it would create a second live identity. Fail before evaluation,
      // using the same project policy that generated externalization and the worker
      // matchers. This catches indirect noExternal settings and later plugin merges
      // that config-time pattern checks cannot predict.
      if (engine === "native") {
        const { policy } = projectOwnership(
          (
            this as { environment?: { getTopLevelConfig?: () => unknown } } | undefined
          )?.environment?.getTopLevelConfig?.(),
          "transform",
        );
        const conflict = findNativeOwnershipConflict(policy, id, "vite");
        if (!conflict) return withOwnershipMarker(code, id);
        throw new VitestNativeError(
          "MODULE_OWNER_CONFLICT",
          `Vite attempted to transform '${id}', but the native ownership policy assigns ` +
            `that file to Node (${conflict.decision.reason}). Evaluating it in Vite would ` +
            `create a second module instance with separate state. Remove the inline/noExternal ` +
            `rule that claimed it; Metro-source packages belong in reactNative({ transform: [...] }).`,
        );
      }

      // Flow-strip inlined react-native-* ecosystem packages that ship `@flow` —
      // packages pulled into the Vite graph. (NOT react-native itself: under the mock
      // engine its imports resolve to virtual modules via resolveId above and never
      // reach here.) This is the mock engine's only Flow-stripping for such inlined
      // packages, since Vite's own pipeline can't parse Flow.
      //
      // Matched on the package NAME after node_modules rather than the substring
      // anywhere in the path: `id.includes("react-native")` also fired for every
      // dependency of a project in a directory called `react-native-app`, and for
      // unrelated packages such as eslint-plugin-react-native — running a Flow parser
      // over files with nothing to do with React Native.
      if (!RN_ECOSYSTEM_PATH.test(id) || !id.endsWith(".js")) return undefined;
      if (!code.includes("@flow")) return undefined;

      // The filters above are heuristics — "@flow" can appear inside a string
      // or comment of a perfectly valid non-Flow file that flowRemoveTypes
      // then fails to parse. Skipping is strictly better than throwing: a
      // genuine Flow file that fails here would fail Vite's own parse next
      // with a clearer error, while a false positive passes through untouched.
      try {
        const stripped = flowRemoveTypes(code, { all: true });
        return {
          code: stripped.toString(),
          map: stripped.generateMap(),
        };
      } catch (e) {
        // Always visible (not diagnostics-gated): if this was a genuine Flow file,
        // the run is about to fail on Vite's own parse with no breadcrumb back to
        // this decision. One line here turns a mystery into a lead.
        console.warn(
          `[vitest-native] Flow strip skipped for ${id} (parse failed: ${(e as Error)?.message}); serving the file untouched.`,
        );
        return undefined;
      }
    },
  } satisfies Plugin;

  // Vitest calls this once projects are resolved with CLI options applied and before
  // any worker starts: the last point at which the runtime can still change.
  /**
   * The ownership the run's test and setup files add (#998): a peer of the project's that
   * only they load is detected as a devDependency of it is. Vitest has resolved those files
   * by now (globTestFiles, whose list it keeps and runs). The test and setup files count
   * every import in them; project files they import count what they always load
   * (testFileImports). On a hit, config()'s own derivation runs again with those imports
   * and its policy replaces the one config() built. Nothing read that policy in between
   * but configResolved's inline check, run again here: the transform hook, the
   * jest-compat transform and the coverage provider read it per module, after this hook.
   * Vite's `server.deps.external` takes the new policy's patterns in place, as Vitest
   * resolved it: Vitest has no API for it, and the vitest-semantics gate fails by name if
   * Vitest stops reading that array.
   */
  async function ownershipFromTestFiles(
    ownership: ProjectOwnership,
    project: {
      config: {
        setupFiles?: unknown;
        server?: { deps?: { external?: unknown; inline?: unknown } };
      };
      globTestFiles?: () => Promise<{ testFiles: string[] }>;
    },
    root: string,
    contextRef: string,
  ): Promise<Partial<ProjectContextFields>> {
    const pending = ownership.testPeers!;
    const deps = project.config.server?.deps;
    if (typeof project.globTestFiles !== "function" || !Array.isArray(deps?.external)) {
      throw new VitestNativeError(
        "UNSUPPORTED_PEER",
        `The Vitest project at ${root} has no ${
          typeof project.globTestFiles !== "function"
            ? "globTestFiles()"
            : "server.deps.external array"
        }, which this version of vitest-native needs to detect the React Native peers ` +
          `only its tests import (${pending.peers.join(", ")}). Declare them in ` +
          `devDependencies, or run a Vitest this version of vitest-native supports.`,
      );
    }
    const { testFiles } = await project.globTestFiles();
    const setupFiles = (
      Array.isArray(project.config.setupFiles) ? project.config.setupFiles : []
    ).filter(
      (file): file is string => typeof file === "string" && !containsPath(ownPackageDir, file),
    );
    const scan = testFileImports(
      [...testFiles, ...setupFiles],
      babelParser(root),
      workspaceRootOf(root),
    );
    if (scan.truncated) pending.truncated(scan.names);
    // A peer loads when the files import it, or import a package that loads it by
    // detection's own edges: a test importing react-native-gesture-handler loads
    // react-native (#1001's shape); one importing a package that only lists expo as an
    // optional peer, and never imports it, does not.
    const loaded = pending.loadedBy(scan.names);
    if (loaded.length === 0) return {};
    const previous = ownership.policy;
    const derived = pending.derive(new Set([...scan.names, ...loaded]));
    ownership.policy = derived.policy;
    const replaced = new Set((previous?.externalPatterns ?? []).map(String));
    const external = deps!.external as unknown[];
    const kept = external.filter((pattern) => !replaced.has(String(pattern)));
    external.splice(0, external.length, ...kept, ...derived.policy.externalPatterns);
    assertInlineOwnership(deps!.inline, derived.policy);
    const changes: Partial<ProjectContextFields> = {
      ...ownershipFields(derived.policy, diagnostics),
      projectDirs: derived.projectDirs.length > 0 ? derived.projectDirs : undefined,
      scanFoundDependencies:
        derived.scanFoundDependencies.length > 0 ? derived.scanFoundDependencies : undefined,
    };
    // The transform cache key covers the packages Node compiles (#692): the key config()
    // would have made had it known these imports.
    if (ownership.rekey)
      ownership.cacheKey = ownership.rekey(amendProjectContext(contextRef, changes, root));
    return changes;
  }

  function configureProject({
    vitest,
    project,
    defineCacheKeyGenerator,
  }: {
    defineCacheKeyGenerator?: (
      generator: (context?: { id?: string; sourceCode?: string }) => string,
    ) => void;
    vitest: {
      version?: string;
      distPath?: string;
      // The CLI flags. The vitest-semantics gate fails by name if they move.
      config?: {
        cliOptions?: CliOptions;
        watch?: boolean;
        maxWorkers?: unknown;
        reporters?: unknown[];
        coverage?: CoverageProviderConfig;
      };
      projects?: readonly GroupedProject[];
      reporters?: unknown[];
    };
    project: {
      config: {
        root?: string;
        pool?: unknown;
        isolate?: unknown;
        maxWorkers?: unknown;
        fileParallelism?: unknown;
        setupFiles?: unknown;
        runner?: unknown;
        env?: Record<string, string>;
      };
      // The project's Vite server, for asking its resolver what `vitest` resolves to,
      // and its resolved config, which holds the project's ownership (OWNERSHIP_KEY).
      vite?: {
        config?: unknown;
        pluginContainer?: HostResolver;
        environments?: Record<string, { pluginContainer?: HostResolver } | undefined>;
      };
    };
  }) {
    const projectConfig = project.config;
    const root = projectConfig.root ? path.resolve(projectConfig.root) : process.cwd();
    const coverage = engine === "native" && useNativeCoverageProvider(vitest.config?.coverage);
    const ownership =
      engine === "native" ? projectOwnership(project.vite?.config, "configureVitest") : undefined;
    // One summary per Vitest run, shared by every native project of every reactNative()
    // instance in it (a `projects` config calls it once per project). Vitest 5 builds its
    // reporters from `config.reporters` after this hook; if a version has already built
    // them, the reporter joins the live list instead.
    if (ownershipAllow.size > 0) {
      let summary = ownershipSummaries.get(vitest);
      if (!summary) {
        const sources = new Set<Map<string, { path: string; reason: string }[]>>();
        const state = { sources, diagnostics: false };
        const reporter = new OwnershipSummaryReporter(
          () => [...sources].flatMap((source) => [...source.values()].flat()),
          undefined,
          () => state.diagnostics,
        );
        summary = state;
        ownershipSummaries.set(vitest, summary);
        if (Array.isArray(vitest.reporters) && vitest.reporters.length > 0) {
          vitest.reporters.push(reporter);
        } else if (Array.isArray(vitest.config?.reporters)) {
          vitest.config.reporters.push(reporter);
        }
      }
      summary.sources.add(ownershipAllow);
      // Any project with diagnostics on lists every file of every cause (#638).
      if (diagnostics) summary.diagnostics = true;
    }
    // The running Vitest, as Vitest states it, rather than the package a lookup from the
    // project root finds (host.ts).
    if (typeof vitest.version === "string") {
      const vitestPeer = PEER_REQUIREMENTS.find((peer) => peer.name === "vitest");
      const error =
        vitestPeer &&
        validatePeerDependency(
          "vitest",
          vitestPeer.minimum,
          root,
          vitestPeer.maximumMajor,
          vitest.version,
        );
      if (error)
        throw new VitestNativeError(
          "UNSUPPORTED_PEER",
          `Unsupported peer dependencies:\n- ${error}`,
        );
      // Below the recommended floor: it runs, with an upstream bug users would meet. Once
      // per process, as each project of a run reaches this hook.
      const advice = belowRecommendedMessage("vitest", vitest.version);
      if (advice && !warnedRecommended.has(advice)) {
        warnedRecommended.add(advice);
        console.warn(`[vitest-native] ${advice}`);
      }
    }
    if (backgroundRegistryRoots.has(directoryKey(root)) && !registrySettlers.has(vitest)) {
      registrySettlers.add(vitest);
      const closable = vitest as {
        onClose?: (fn: () => Promise<void>) => void;
        config?: { teardownTimeout?: number; reporters?: unknown[] };
      };
      // How the last run ended, from the reporter API: "interrupted" when it was
      // cancelled (--bail, Ctrl-C in a terminal, a watch-mode key). configureVitest
      // runs before Vitest creates its reporters, so an inline one joins them.
      let lastRunReason: string | undefined;
      closable.config?.reporters?.push({
        onTestRunEnd(_modules: unknown, _errors: unknown, reason: string) {
          lastRunReason = reason;
        },
      });
      // Vitest's `teardownTimeout` counts from its exit(), before global teardown and
      // the pool close that come ahead of this hook, so wait at most half of it: a
      // close never runs into "close timed out".
      const budgetMs = (closable.config?.teardownTimeout ?? 10_000) / 2;
      closable.onClose?.(async () => {
        await (
          await loadRegistryProcess()
        ).settleRegistryBuilds(budgetMs, { cancelled: lastRunReason === "interrupted" });
      });
    }
    // A project file compiled with the project's Babel config also depends on what that
    // config loads for it: its plugins' versions and options, and the environment
    // they may inline (projectBabel's cacheKey). Read when Vitest asks, after this hook:
    // the run's test files can still change the key's ownership below (#998).
    if (cacheKeys.has(root)) {
      defineCacheKeyGenerator?.(
        (context?: { id?: string; sourceCode?: string }) =>
          (ownership?.cacheKey ?? cacheKeys.get(root)!) +
          (context?.id
            ? (projectBabelFor(root)?.cacheKey(context.id, context.sourceCode) ?? "")
            : ""),
      );
    }
    // A project that shares a Vite server without this plugin's test config would
    // run without React Native's setup; say so instead of failing per file.
    const setupFile = contributedSetup.get(root);
    if (setupFile && !hasSetupFile(projectConfig.setupFiles, setupFile)) {
      throw new VitestNativeError(
        "SHARED_VITE_SERVER",
        `A Vitest project under ${root} shares a Vite server without vitest-native's test ` +
          `config, so React Native's setup would not run. Give the project a \`root\`, or ` +
          `set \`test.sharedViteServer: false\` in the top-level Vitest config.`,
      );
    }
    // The setup files take each preset module's named exports, and whether it is
    // shadowed at all, from here rather than reading them again in the worker: the
    // skia preset reads its own by parsing the installed package with Vite, which
    // would load Vite into every test file's worker (and leave a global behind that
    // the hot runtime cannot remove).
    const presetExports = presetExportsByRoot.get(root);
    const contextRef = projectConfig.env?.[CONTEXT_ENV];
    if (typeof contextRef === "string") {
      // The project Vitest runs must be the one its context describes: a shared Vite
      // server or an inline project that kept another project's context would run
      // with another project's configuration.
      const own = writtenContexts.get(contextRef) ?? projectContext(contextRef);
      if (own && !sameDirectory(own.projectRoot, root)) {
        throw new VitestNativeError(
          "CONTEXT_INVALID",
          `the project context is invalid (project): the Vitest project at ${root} ` +
            `was handed the context for ${own.projectRoot}. Give each project its own ` +
            `\`root\`, or report this, with the Vitest config, as a vitest-native bug.`,
        );
      }
      // With coverage on, Node-compiled source carries a source map (sourceMaps in
      // native/transform.mjs, read by native/coverage-v8.mjs).
      const changes: Partial<ProjectContextFields> = {
        ...(presetExports ? { presetExports } : {}),
        ...(coverage ? { sourceMaps: true } : {}),
      };
      const pending = pendingResolverInputs.get(directoryKey(root));
      // This plugin recorded the flag's inputs, but for another directory: the project
      // would run with the flag on in its workers and off in Vite.
      if (!pending && pendingResolverInputs.size > 0) {
        throw new VitestNativeError(
          "RESOLVER_INPUTS_MISSING",
          `experimental.ownershipModel: the Vitest project at ${root} has no resolver ` +
            `inputs; this reactNative() recorded them for ` +
            `${[...pendingResolverInputs.keys()].join(", ")}. Give each Vitest project its ` +
            `own reactNative() and \`root\`, or report this, with the Vitest config, as a ` +
            `vitest-native bug.`,
        );
      }
      const resolverInputs = pending
        ? finishResolverInputs(pending, project as unknown as VitestProjectForConditions)
        : undefined;
      if (resolverInputs) {
        changes.resolverInputs = resolverInputs;
        changes.resolverInputsHash = resolverInputsHash(resolverInputs);
        checkResolverInputs(resolverInputs, changes.resolverInputsHash, "Vite");
      }
      if (resolverInputs) {
        // Under diagnostics, the resolution shadow of this run, from every realm: emptied
        // here, before any worker starts, and named once.
        let shadowFile: string | null = null;
        if (diagnostics) {
          shadowFile = ownershipShadowFile(contextRef, changes.resolverInputsHash!);
          fs.mkdirSync(path.dirname(shadowFile), { recursive: true });
          fs.writeFileSync(shadowFile, "");
          console.error(`[vitest-native] experimental.ownershipModel shadow: ${shadowFile}`);
        }
        viteResolvers.set(
          directoryKey(root),
          createSharedResolver(resolverInputs, {
            realm: "vite",
            shadowFile,
            viteAliasesApplied: true,
          }),
        );
      }
      const publish = (amended: Partial<ProjectContextFields>) => {
        const ref =
          Object.keys(amended).length > 0
            ? amendProjectContext(contextRef, amended, root)
            : contextRef;
        projectConfig.env![CONTEXT_ENV] = ref;
        // A cache cleared during a watch session: rewrite the file before each rerun.
        const fields = writtenContexts.get(ref);
        if (fields) {
          (vitest as { onTestsRerun?: (fn: () => void) => void }).onTestsRerun?.(() => {
            projectConfig.env![CONTEXT_ENV] = ensureProjectContext(
              projectConfig.env![CONTEXT_ENV] ?? ref,
              fields,
            );
          });
        }
      };
      // experimental.ownershipModel: the registry config() left for now, built with the
      // final resolver inputs (its walk resolves with them) before any worker starts.
      const registryOptions = resolverInputs
        ? pendingRegistries.get(directoryKey(root))
        : undefined;
      // A peer only the run's test and setup files load (#998), read while the registry
      // builds; published with the rest of the changes, before any worker starts.
      const fromTests = ownership?.testPeers
        ? ownershipFromTestFiles(ownership, project, root, contextRef)
        : undefined;
      const settle = (amended: Partial<ProjectContextFields>): Promise<void> | undefined =>
        fromTests
          ? fromTests.then((extra) => publish({ ...amended, ...extra }))
          : void publish(amended);
      if (registryOptions) {
        ownershipReady = buildRegistryFor({ ...registryOptions, resolverInputs }).then(
          (registries) =>
            settle(
              registries
                ? {
                    ...changes,
                    registry: registries.registry,
                    ...(registries.libraryRegistry
                      ? { libraryRegistry: registries.libraryRegistry }
                      : {}),
                  }
                : changes,
            ),
        );
      } else {
        ownershipReady = settle(changes);
      }
      // experimental.ownershipModel 'resolution': the require bridge's server, started
      // before any worker, and named to the workers through Vitest's provide.
      if (ownershipModel === "resolution" && resolverInputs) {
        const bridge = startRequireBridge(project as unknown as BridgeProject, vitest);
        ownershipReady = Promise.all([ownershipReady, bridge]).then(() => undefined);
      }
    }
    const cli = vitest.config?.cliOptions ?? {};
    // A `--pool` flag can arrive after config(), past its check.
    if (nativeRoots.has(root) && isVmPool(cli.pool)) throw vmPoolUnsupported(cli.pool);
    // Skia's own mock, which the skia preset serves, require()s react-native through
    // Node. Under the mock engine that require reaches the React Native mock through
    // the CommonJS bridge (cjs-bridge.ts), which a VM pool's context does not use, so
    // it would load React Native's Flow source and fail every test file.
    const pool = cli.pool ?? projectConfig.pool;
    if (isVmPool(pool) && PRESET_MODULES.skia.some((name) => presetExports?.[name])) {
      throw new VitestNativeError(
        "UNSUPPORTED_POOL",
        `The skia preset cannot run on the '${pool}' pool: Skia's test mock loads ` +
          `react-native through Node's require, which a VM pool's context does not route ` +
          `to the React Native mock. Use 'threads' (the default) or 'forks', or turn the ` +
          `preset off: reactNative({ presets: { skia: false } }).`,
      );
    }
    // The mock engine's package check listens on the same hooks, so it sees nothing here.
    if (options?.ownership !== undefined && !nativeRoots.has(root) && isVmPool(pool)) {
      console.warn(
        `[vitest-native] 'ownership' has no effect on the '${pool}' pool: Node's module hooks, ` +
          `which the check needs, don't run in a VM pool's context, so a package loaded twice ` +
          `is not reported. Use 'threads' (the default) or 'forks' to check for it.`,
      );
    }
    const selection = hotSelections.get(root);
    if (!selection) return;
    const override = hotOverrideReason(
      projectConfig,
      cli,
      selection.pool,
      selection.singleWorkerAccepted,
    );
    // Before the group check, which must compare the worker count hot will run.
    const vitestWorkers = projectConfig.maxWorkers;
    const replanned =
      override === null && selection.memory
        ? replanForVitestWorkers(selection.memory, projectConfig)
        : undefined;
    // The plan that set this count: rebuilt for Vitest's count, or config()'s.
    const plan = replanned ?? selection.memory?.plan;
    const admitted = plan ? memoryLoweredWorkers(plan) : null;
    const conflict =
      override === null
        ? sharedGroupConflict(
            project,
            vitest.projects ?? [],
            { maxWorkers: vitest.config?.maxWorkers, watch: vitest.config?.watch },
            undefined,
            plan && admitted !== null
              ? {
                  admitted,
                  requested: plan.requestedWorkers,
                  flag: cli.maxWorkers !== undefined || Boolean(process.env.VITEST_MAX_WORKERS),
                }
              : undefined,
          )
        : null;
    const reason = override ?? conflict;
    if (reason === null) {
      if (replanned && selection.memory) {
        applyHotMemoryPlan(selection.memory, replanned, projectConfig, diagnostics);
      } else if (selection.memory?.capWarning) {
        warnWorkersCapped(selection.memory.plan.requestedWorkers, selection.memory.plan);
      }
      if (selection.memory) selection.memory.capWarning = false;
      printWorkerDecision(
        selection.memory
          ? selection.memory.formatDecision(selection.memory.plan)
          : `workers: ${String(projectConfig.maxWorkers ?? "Vitest's default")} (allowUnboundedMemory: no memory plan)`,
      );
      return;
    }
    // Hot is off, so the count Vitest resolved applies as it stood.
    projectConfig.maxWorkers = vitestWorkers;
    if (!hotRuntimeAuto) {
      throw conflict !== null ? hotRuntimeGroupConflict(conflict) : hotRuntimeOverridden(reason);
    }
    projectConfig.pool = cli.pool ?? selection.userPool ?? "threads";
    projectConfig.isolate = cli.isolate ?? true;
    projectConfig.runner = (selection.userRunner as string | undefined) ?? testRunnerPath;
    // The memory plan may have capped the worker count; give back Vitest's own.
    if (cli.maxWorkers === undefined && !process.env.VITEST_MAX_WORKERS) {
      projectConfig.maxWorkers =
        projectConfig.fileParallelism === false
          ? 1
          : selection.userMaxWorkers === undefined &&
              vitest.config !== projectConfig &&
              typeof vitest.config?.maxWorkers === "number" &&
              vitestRootOf(vitest.config as { root?: unknown }) !== root
            ? // The root's resolved count, which a project without its own inherits.
              // Not undefined: Vitest resolved each project's count before this hook
              // and groups projects by project.config.maxWorkers as it stands, so an
              // unset count beside a plain project's failed the run (Vitest 5).
              // Only a root this plugin did not plan: an `extends: true` project
              // shares its root, whose count config() already set to the plan.
              vitest.config.maxWorkers
            : vitestMaxWorkers(selection.userMaxWorkers, vitest.config?.watch === true);
    }
    if (projectConfig.env) delete projectConfig.env.VITEST_NATIVE_MEMORY_PLAN;
    hotSelections.delete(root);
    // The engine banner already said "hot runtime"; keep the log truthful.
    console.error(`[vitest-native] hot runtime off: ${reason}; Vitest's settings apply.`);
  }

  /** Tells this run's hang watch a module was loaded (HangWatch.activity). */
  let hangActivity: (() => void) | undefined;

  // hangTimeout (src/hang-watch.mjs): a reporter in the main process that fails a run
  // whose tests stop making progress. Vitest builds its reporters after every
  // configureVitest hook has returned, so one added here is in the run. One watch per
  // resolved config (a watch-mode restart resolves a new one), to which each project's
  // plugin contributes: on by default only where the hot runtime runs, or wherever a
  // limit is set; `false` turns it off; the limit allows for every project's timeouts.
  function watchForHangs(
    context: {
      vitest: { config?: HangWatchConfig; projects?: readonly { config?: unknown }[] };
      project?: { config?: unknown };
    },
    hotActive: boolean,
  ) {
    const config = context.vitest.config;
    if (!config?.reporters) return;
    const projectConfig = context.project?.config as
      | (HangWatchConfig & { setupFiles?: string[] })
      | undefined;
    const configs = [
      config,
      projectConfig,
      ...(context.vitest.projects ?? []).map((p) => p.config as HangWatchConfig | undefined),
    ];
    const option = options?.hangTimeout;
    const limit = hangTimeoutFor(typeof option === "number" ? option : undefined, {
      testTimeout: Math.max(...configs.map((c) => c?.testTimeout ?? 0)),
      hookTimeout: Math.max(...configs.map((c) => c?.hookTimeout ?? 0)),
    });
    const off = option === false || debugging(configs, process.execArgv, inspector.url());
    const active = typeof option === "number" || hotActive;
    let watch = config.reporters.find((r): r is HangWatch => r instanceof HangWatch);
    if (!watch) {
      const recordsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vitest-native-hang-"));
      process.once("exit", () => fs.rmSync(recordsDir, { recursive: true, force: true }));
      watch = new HangWatch({ timeoutMs: null, recordsDir });
      config.reporters.push(watch);
    }
    watch.contribute({ off, active, limit });
    const current = watch;
    hangActivity = () => current.activity();
    // The worker side records each test's start (src/hang-watch-setup.mjs), for this
    // project's workers, only while the watch can fire.
    if (
      active &&
      !off &&
      projectConfig?.setupFiles &&
      !projectConfig.setupFiles.includes(HANG_SETUP)
    ) {
      // Through Vitest's provide/inject: worker settings never travel as environment.
      const project = context.project as { provide?: (key: string, value: unknown) => void };
      project.provide?.("vitestNativeHangWatch", {
        dir: watch.recordsDir,
        hookTimeout: projectConfig.hookTimeout ?? 10_000,
      });
      projectConfig.setupFiles.unshift(HANG_SETUP);
    }
  }

  /**
   * Refuse a run in which vitest-native's own `import 'vitest'` would reach a different
   * physical Vitest from the one running (host.ts): through the project's Vite resolver
   * for the setup file, and through Node for the hot runtime's worker.
   */
  async function verifyRunningVitest({
    vitest,
    project,
  }: Parameters<typeof configureProject>[0]): Promise<void> {
    if (typeof vitest.version !== "string" || typeof vitest.distPath !== "string") return;
    const running = { version: vitest.version, distPath: vitest.distPath };
    const root = project.config.root ? path.resolve(project.config.root) : process.cwd();
    if (hotSelections.has(root)) assertHotWorkerLoadsRunningVitest(running, nativeWorkerPath);
    const setupFile = contributedSetup.get(root);
    const container =
      project.vite?.environments?.__vitest__?.pluginContainer ?? project.vite?.pluginContainer;
    const resolveId = container?.resolveId?.bind(container);
    if (!setupFile || resolveId === undefined) return;
    await assertHostResolvesRunningVitest(running, resolveId, setupFile);
  }

  const configHandler = pluginDefinition.config;
  const transformHandler = pluginDefinition.transform;
  // Vite's Plugin type does not declare Vitest's configureVitest hook.
  const plugin = {
    ...pluginDefinition,
    // Under the native engine the transform only checks ownership and inserts the
    // ownership guard's marker (withOwnershipMarker), which has to run after esbuild/oxc:
    // a marker added before them was compiled as part of the file, and coverage then
    // reported a line the file does not have. The mock engine's Flow strip must run
    // before them, as it always has. Vite reads `order` when it first sorts the
    // transform hooks, after config() has resolved the engine.
    transform: {
      get order() {
        return engine === "native" ? ("post" as const) : ("pre" as const);
      },
      handler: transformHandler,
    },
    // Choosing from the original user object can create an unsafe hybrid such as
    // isolate:false + the hot runner + a later-overridden forks pool. Vite's
    // per-hook order lets only config run last while resolve/transform remain pre.
    config: {
      order: "post",
      async handler(this: unknown, userConfig: UserConfig, env: unknown) {
        const result = await (configHandler as (...args: unknown[]) => unknown).call(
          this,
          userConfig,
          env,
        );
        // Vitest reads `projects` after every config hook, so pinning in place reaches it.
        pinInlineProjectRoots((userConfig as { test?: unknown }).test, vitestRootOf(userConfig));
        const test = (
          result as { test?: { setupFiles?: unknown; execArgv?: string[] } } | undefined
        )?.test;
        if (Array.isArray(test?.setupFiles) && typeof test.setupFiles[0] === "string") {
          contributedSetup.set(vitestRootOf(userConfig), test.setupFiles[0]);
          prependSetupFile(userConfig, test);
        }
        // Both engines add `react-native` to the conditions Vitest forwards to every
        // worker, where it also governs how Vitest loads the test environment. Preload
        // the recovery for packages that name a `react-native` target they do not ship
        // (see native/export-condition-recovery.mjs). Vite concatenates this with the
        // user's own `test.execArgv`.
        if (test) test.execArgv = [...(test.execArgv ?? []), ...EXPORT_RECOVERY_ARGV];
        if (test) {
          const viteRoot = userConfig.root ? path.resolve(userConfig.root) : process.cwd();
          const userTest = (
            userConfig as { test?: Parameters<typeof shouldDefaultFsModuleCache>[0] }
          ).test;
          if (shouldDefaultFsModuleCache(userTest)) {
            (test as { fsModuleCache?: boolean }).fsModuleCache = true;
          }
          const testEnv = (test as { env?: Record<string, string> }).env;
          const keyOf = (ref?: string) =>
            fsModuleCacheKey(
              path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
              viteRoot,
              // The ownership guard's mode and exemptions, and the registries, are read
              // by the worker at run time and never change a transform: kept out of the
              // key, so neither switching the mode or `allow` nor a cold cache
              // re-transforms anything.
              // The worker context includes the ownership policy, so the packages Node
              // compiles are in the key: source can change them without the lockfile (a
              // workspace package importing a library it does not list, #692).
              withoutOwnershipGuard(
                options,
                ref === undefined || !testEnv ? testEnv : { ...testEnv, [CONTEXT_ENV]: ref },
                registryNeutralContext,
              ),
            );
          cacheKeys.set(vitestRootOf(userConfig), keyOf());
          // The project's own key, kept with its ownership: two projects may share a root.
          const holder = (result as Record<string, unknown> | undefined)?.[OWNERSHIP_KEY] as
            | ProjectOwnership
            | undefined;
          if (holder) {
            holder.cacheKey = keyOf();
            holder.rekey = keyOf;
          }
        }
        if (test) {
          const viteRoot = userConfig.root ? path.resolve(userConfig.root) : process.cwd();
          const config = result as { resolve?: Record<string, unknown> };
          if (
            expoTsconfigPaths(
              viteRoot,
              (userConfig.resolve as { tsconfigPaths?: unknown } | undefined)?.tsconfigPaths,
            )
          ) {
            config.resolve = { ...config.resolve, tsconfigPaths: true };
          }
        }
        return result;
      },
    },
    // Vitest calls this once projects are resolved with CLI options applied and before
    // any worker starts: the last point at which the runtime can still change. Vitest
    // awaits it, which the check of the running Vitest needs (the host's resolver is
    // asynchronous).
    configureVitest(context: Parameters<typeof configureProject>[0]) {
      ownershipReady = undefined;
      configureProject(context);
      // After configureProject, which settles whether this project runs on the hot runtime.
      const projectRoot = context.project?.config?.root
        ? path.resolve(context.project.config.root)
        : process.cwd();
      watchForHangs(context, hotSelections.has(projectRoot));
      // Under experimental.ownershipModel, the context is published once the registry
      // is built (configureProject); Vitest awaits this before starting any worker.
      const ready = ownershipReady as Promise<void> | undefined;
      return ready ? ready.then(() => verifyRunningVitest(context)) : verifyRunningVitest(context);
    },
  } as Plugin;
  Object.defineProperty(plugin, COMPARE_HOT_RUNTIME, {
    value: setCompareHotRuntime,
    enumerable: false,
  });
  return plugin;
}
