/** Any file under a node_modules directory. */
export declare const NODE_MODULES_PATH: RegExp;

/** React Native's own source, including the `@react-native/*` packages. */
export declare const REACT_NATIVE_PATH: RegExp;

/** Does `dir` contain `target` (or equal it)? Case-insensitive on Windows. */
export declare function containsPath(dir: string, target: string): boolean;

/** A consumer-visible package directory in node_modules at/above the project, or null. */
export declare function installedPackageDirOf(
  name: string,
  projectRoot: string,
  realpath?: (dir: string) => string,
): string | null;

/** The on-disk directory a package resolves to from `projectRoot`, or null. */
export declare function packageDirOf(
  name: string,
  fromDir: string,
  realpath?: (dir: string) => string,
): string | null;
/** A dependency the engine may detect: installed, or resolvable through `<name>/package.json`. */
export declare function dependencyDirOf(
  name: string,
  fromDir: string,
  realpath?: (dir: string) => string,
): string | null;

/** How a package's directory is found from a directory: `packageDirOf`, `dependencyDirOf`, or a memoized copy. */
export type PackageDirOf = (name: string, fromDir: string) => string | null;

/**
 * `resolve` (default `packageDirOf`) with each answer kept for the life of the returned
 * function, keyed by the resolved `fromDir` and the package name.
 */
export declare function heldPackageDirOf(lookup: PackageDirOf): PackageDirOf;
export declare function memoizePackageDirOf(
  resolve?: PackageDirOf,
  dirs?: Map<string, string | null>,
): PackageDirOf;

/**
 * The patterns identifying one package's files: under `node_modules/<name>/`, and
 * inside the directory it resolves to. The second is omitted when that directory
 * contains `projectRoot` — the project is not one of its own dependencies.
 */
export declare function packagePatterns(
  name: string,
  projectRoot?: string,
  dirOf?: PackageDirOf,
): RegExp[];

/** A predicate over `packagePatterns` for every named package. */
export declare function buildPkgMatcher(
  pkgs: string[] | undefined,
  projectRoot?: string,
  dirOf?: PackageDirOf,
): (file: string) => boolean;

/** The bare package name of an import specifier. */
export declare function packageNameOf(specifier: string): string;

/** The leaf module name a subpath import points at, or null. */
export declare function subpathLeafOf(specifier: string): string | null;

/** Deep entries of preset packages that must not be shadowed by the preset mock. */
export declare function isUtilitySubpath(specifier: string): boolean;
export declare function presetPackageOfFile(
  file: string,
  parentFile: string | null | undefined,
  isPresetPackage: (pkg: string) => boolean,
): { pkg: string; subpath: string } | null;
export declare function requestForPackageFile(
  pkg: string,
  subpath: string,
  manifest: Record<string, unknown> | null | undefined,
): string;
/** Whether the resolved `file` is preset package `pkg`'s own entry. */
export declare function isPackageEntryFile(
  pkg: string,
  file: string,
  parentFile: string | null | undefined,
): boolean;
