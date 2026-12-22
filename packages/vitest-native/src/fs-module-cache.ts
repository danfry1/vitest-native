/**
 * Vitest's persistent transform cache (`fsModuleCache`), keyed for what this plugin
 * contributes.
 *
 * Vitest 5 can keep transformed modules on disk between runs, as Jest keeps its
 * transform cache. Measured on a 104-file production Expo suite, it cut warm runs by
 * about 11%. Vitest keys each entry on the module's id and source, the config file's
 * contents, the plugin NAMES, `resolve`, NODE_ENV and its own version — not on plugin
 * versions, nor on anything a plugin reads from disk. This plugin's output depends on
 * both: its own version, and the installed packages (which presets are detected, which
 * packages compile). Vitest's official extension point, a cache key generator, carries
 * that part of the key:
 *   - the vitest-native version, and in a workspace or linked checkout, where the code
 *     changes under one version, the code it runs: `dist/`, or `src/` when the plugin
 *     runs from source (linkedCodeFingerprint);
 *   - the plugin's resolved options and the environment it hands to workers,
 *   - the project's lockfile(s), so any dependency change invalidates the cache;
 *   - the project's root Babel config, which `projectBabel` compiles project source with.
 * Without a lockfile the root package.json stands in for it.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const LOCKFILES = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
];

const sha1 = (value: string | Buffer): string => createHash("sha1").update(value).digest("hex");

/** A digest of the nearest lockfiles at or above `root`, else of its package.json. */
export function dependencyFingerprint(root: string): string {
  for (let dir = path.resolve(root); ; dir = path.dirname(dir)) {
    const found = LOCKFILES.map((name) => path.join(dir, name)).filter((file) =>
      fs.existsSync(file),
    );
    if (found.length > 0) {
      const hash = createHash("sha1");
      for (const file of found) hash.update(file).update(fs.readFileSync(file));
      return hash.digest("hex");
    }
    if (path.dirname(dir) === dir) break;
  }
  try {
    return sha1(fs.readFileSync(path.join(root, "package.json")));
  } catch {
    return "no-manifest";
  }
}

/** The version of the package rooted at `packageDir`. */
export function packageVersionAt(packageDir: string): string {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(packageDir, "package.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : "unknown";
  } catch {
    return "unknown";
  }
}

// linkedCodeFingerprint's answer for each package and code directory, taken once per
// process.
const codeFingerprints = new Map<string, string | null>();

/**
 * The package's directory this module runs from: `dist`, where the build puts it in a
 * file directly under it, or `src` when the plugin runs from source, as the repository's
 * own config loads it (#1017).
 */
const LOADED_FROM = path.basename(path.dirname(fileURLToPath(import.meta.url)));

/**
 * A digest of the code this package runs (`dist/`, or `src/` from source) when it runs
 * from a workspace or linked checkout: its real path is outside node_modules, and a
 * rebuild or an edit keeps the version (#1006, #1017). Null for a package-manager
 * install, whose version names its code: there it costs one realpath and reads nothing
 * in `dist/`.
 *
 * Taken once per process and kept, so it describes the code this process loaded: a
 * `dist/` rebuilt mid-session (watch mode, a config restart) is not what the ESM cache
 * still runs, and must not key the entries that code writes.
 */
export function linkedCodeFingerprint(
  ownPackageDir: string,
  loadedFrom = LOADED_FROM,
): string | null {
  const id = `${ownPackageDir}\0${loadedFrom}`;
  let fingerprint = codeFingerprints.get(id);
  if (fingerprint === undefined) {
    fingerprint = digestLinkedCode(ownPackageDir, loadedFrom);
    codeFingerprints.set(id, fingerprint);
  }
  return fingerprint;
}

function digestLinkedCode(ownPackageDir: string, loadedFrom: string): string | null {
  // Either spelling serves: only whether a `node_modules` segment is in it is read.
  const real = fs.realpathSync(ownPackageDir);
  if (real.split(/[\\/]/).includes("node_modules")) return null;
  const hash = createHash("sha1");
  const walk = (dir: string, rel: string): void => {
    for (const entry of fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const file = path.join(dir, entry.name);
      const name = `${rel}/${entry.name}`;
      // A `dist/` cleaned while this reads it fails the read, loudly: the build is half
      // written, and the plugin this process loads from it would be too.
      if (entry.isDirectory()) walk(file, name);
      else if (entry.isFile()) hash.update(name).update("\0").update(fs.readFileSync(file));
    }
  };
  const code = path.join(real, loadedFrom);
  if (fs.existsSync(code)) walk(code, "");
  return hash.digest("hex");
}

/** This plugin's contribution to a module's cache key in one project. */
export function fsModuleCacheKey(
  ownPackageDir: string,
  projectRoot: string,
  pluginState: unknown,
  loadedFrom = LOADED_FROM,
): string {
  const state = JSON.stringify(pluginState, (_key, value) =>
    typeof value === "function" || value instanceof RegExp ? String(value) : value,
  );
  // Appended only for a checkout, so an installed package's key is the one it always was;
  // a checkout's built key is the one it was too (`dist:`).
  const code = linkedCodeFingerprint(ownPackageDir, loadedFrom);
  return sha1(
    `vitest-native@${packageVersionAt(ownPackageDir)}\0${dependencyFingerprint(projectRoot)}\0` +
      `${babelConfigFingerprint(projectRoot)}\0${state}` +
      (code === null ? "" : `\0${loadedFrom}:${code}`),
  );
}

/**
 * Whether to turn the cache on: the user has not chosen either way, in either spelling
 * (`test.fsModuleCache`, or `test.experimental.fsModuleCache` carried over from a
 * Vitest 4 config).
 */
export function shouldDefaultFsModuleCache(
  userTest: { fsModuleCache?: unknown; experimental?: { fsModuleCache?: unknown } } | undefined,
): boolean {
  return (
    userTest?.fsModuleCache === undefined && userTest?.experimental?.fsModuleCache === undefined
  );
}

// Babel's config files at the project root, hashed into Vitest's transform-cache key.
const CONFIG_FILES = [
  "babel.config.js",
  "babel.config.cjs",
  "babel.config.mjs",
  "babel.config.json",
  "babel.config.cts",
  "babel.config.ts",
  ".babelrc",
  ".babelrc.js",
  ".babelrc.cjs",
  ".babelrc.mjs",
  ".babelrc.json",
];

/** The project's root Babel config, by file name (or `package.json#babel`), or null. */
export function rootBabelConfigFile(root: string): string | null {
  const found = CONFIG_FILES.find((name) => fs.existsSync(path.join(root, name)));
  if (found) return found;
  const manifestFile = path.join(root, "package.json");
  if (!fs.existsSync(manifestFile)) return null;
  return JSON.parse(fs.readFileSync(manifestFile, "utf8")).babel !== undefined
    ? "package.json#babel"
    : null;
}

/**
 * A digest of the project's root Babel config (its files, and package.json's `babel`
 * field), so editing it invalidates Vitest's transform cache. A `.babelrc` in a
 * subdirectory is not covered.
 */
export function babelConfigFingerprint(root: string): string {
  const hash = createHash("sha1");
  for (const name of CONFIG_FILES) {
    const file = path.join(root, name);
    if (fs.existsSync(file)) hash.update(name).update(fs.readFileSync(file));
  }
  const manifestFile = path.join(root, "package.json");
  if (fs.existsSync(manifestFile)) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
    if (manifest.babel !== undefined) hash.update(JSON.stringify(manifest.babel));
  }
  return hash.digest("hex");
}
