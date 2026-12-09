/**
 * Types for resolve.mjs. Hand-written because the implementation is plain .mjs: it
 * is loaded verbatim by the Node-side require hook and ESM loader at run time.
 */

/** Metro's default `sourceExts`, in Metro's own precedence order. */
export declare const METRO_SOURCE_EXTS: string[];

/**
 * Extensions to try for `platform`, in Metro's extension-major order. A
 * project-specific sourceExts list may replace Metro's bare React Native defaults.
 */
export declare function extensionsFor(
  platform: "ios" | "android",
  sourceExts?: readonly string[],
): string[];

/**
 * First existing platform variant of an extensionless absolute base path, or its
 * directory index, or null when nothing matches.
 */
/** The platform variant of a package's extensionless subpath, or null (#573). */
export declare function platformSubpathFile(
  request: string,
  resolved: string,
  platform: string,
  sourceExts?: readonly string[],
): string | null;
export declare function resolvePlatformFile(
  absBase: string,
  platform?: "ios" | "android",
  sourceExts?: readonly string[],
): string | null;

export declare function resolveDeepPackageFile(
  request: string,
  fromDir: string,
  platform: "ios" | "android",
  sourceExts?: readonly string[],
): string | null;

/**
 * Whether `file` exists under exactly this name, which a case-insensitive disk (macOS,
 * Windows) does not answer by itself.
 */
export declare function existsExact(file: string): boolean;

/**
 * The first `prefix + suffix` that exists under exactly that name, in `suffixes` order,
 * answered from one listing of their shared directory; null when none does.
 */
export declare function firstExact(prefix: string, suffixes: readonly string[]): string | null;

/**
 * A directory's entries, name to whether the entry is a symbolic link; an empty map for
 * a missing directory, and null when it cannot be read this time. Kept while the
 * directory is unchanged, so the same map means an unchanged directory.
 */
export declare function listDirectory(dir: string): Map<string, boolean> | null;
