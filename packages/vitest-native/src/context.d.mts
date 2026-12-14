export declare const CONTEXT_ENV: "VITEST_NATIVE_CONTEXT";
export declare const CONTEXT_VERSION: number;
/** Hand-set diagnostic switches that stay environment variables. */
export declare const ESCAPE_HATCHES: readonly string[];

export interface ProjectContextFields {
  platform: "ios" | "android";
  diagnostics: boolean;
  projectRoot: string;
  reactNativeVersion?: string;
  transform?: string[];
  sourceExts?: string[];
  assetExts?: string[];
  hotPreserveGlobals?: string[];
  hotEsmGeneration?: boolean;
  hotFreshRuntime?: true;
  /** Coverage is on: Node-compiled project source carries an inline source map. */
  sourceMaps?: boolean;
  hotReleaseGenerations?: boolean;
  registry?: string;
  /** A registry compiling in the background on a cache miss (see activeRegistry). */
  registryPending?: { file: string; since: number; handoff?: string };
  /** The library registry layered on `registry` (registry.mjs, buildLibraryRegistry). */
  libraryRegistry?: string;
  ownership?: Record<string, unknown>;
  /** Each Node-transformed package's directory, resolved from `root` at config time. */
  packageDirs?: { root: string; dirs: Record<string, string | null> };
  ownershipGuard?: { mode: "warn" | "error"; allow: { path: string; reason: string }[] };
  projectDirs?: string[];
  /**
   * `[dir, name, parent]` for each installed dependency of a package found only by the
   * installed scan that is not compiled: Node fails a file of one by name when it cannot
   * run as published (#883).
   */
  scanFoundDependencies?: [string, string, string][];
  /** The project's aliases, in Vite's order (serializeResolutionAliases), with the flag off. */
  requireAliases?: import("./native/shared-resolver.mjs").ResolutionAlias[];
  /** The project sets test.restoreMocks: jest-compat restores jest.replaceProperty() before each test. */
  restoreMocks?: true;
  requireAliasesSkipped?: string[];
  presetNames?: string[];
  /** experimental.nodeMocks: a `vi.mock` applies to the modules Node loads. */
  nodeMocks?: true;
  presetConfig?: Record<string, Record<string, unknown>>;
  presetExports?: Record<string, string[] | null>;
  presetModules?: string[];
  presetDisabled?: string[];
  librarySetupFiles?: string[];
  mocks?: unknown;
  knownNativeModules?: string[];
  nativeModuleSpecs?: Record<string, string[]>;
  nativeModules?: "permissive";
  /** experimental.ownershipModel (ADR-0004/0005): absent unless the project opts in. */
  ownershipModel?: "resolver" | "resolution";
  resolverInputs?: import("./native/shared-resolver.mjs").ResolverInputs;
  resolverInputsHash?: string;
  /** The supported Expo SDKs, `[minimum, maximum]` (checkLoadedExpoSdk). */
  expoSdks?: [number, number];
}

export declare function writeProjectContext(
  fields: ProjectContextFields,
  cacheRoot: string,
): string;
export declare function ensureProjectContext(ref: string, fields: ProjectContextFields): string;
export declare function projectContext(ref?: string): Readonly<ProjectContextFields> | null;
export declare function requireProjectContext(ref?: string): Readonly<ProjectContextFields>;
export declare function activeRegistry(
  context: Readonly<ProjectContextFields> | null,
): string | null;
export declare function registryKeyOf(dir: string, file: unknown, prefix: string): string | null;
export declare function activeLibraryRegistry(
  context: Readonly<ProjectContextFields> | null,
): string | null;
export declare function markBootContext(ref?: string): void;
export declare function assertBootContext(ref?: string): void;
