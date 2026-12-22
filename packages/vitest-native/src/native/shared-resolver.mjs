// One resolver for every loading path, behind `experimental.ownershipModel: 'resolver'`
// (ADR-0004/0005; docs/ownership-model.md). Vite's resolveId, Node's CommonJS hook and
// its ESM loader each call `resolve` here, built from the same inputs (the project
// context's `resolverInputs`), so a package loaded by both module systems is one module.
// Bare requests only; others return null and the caller's own resolution runs. An
// `exports` target follows the context's conditions (`require` wins on both sides), a
// package without one takes its `react-native` field or the caller's `main`. Errors are
// counted as named fallbacks, never silent. A worker holds ONE resolver core for its
// CommonJS and ESM realms (workerSharedResolver): one answer memo, one package-directory
// and manifest cache; each realm gets a view that counts its own calls.
import crypto from "node:crypto";
import Module, { isBuiltin } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { forgetHeldPackage, isHeldPath, nodeRealpath } from "./installed-realpath.mjs";
import { packageNameOf } from "./match.mjs";
import { resolvePlatformFile } from "./resolve.mjs";
import { VitestNativeError } from "../errors.mjs";

/** Requests another owner answers: the test runtime, and React Native's own graph. */
const OWNED_ELSEWHERE =
  /^(?:vitest(?:\/|$)|@vitest\/|vite(?:\/|$)|chai$|react-native(?:\/|$)|@react-native\/)/;

/**
 * Fallback reasons that are expected. `unresolved`: nothing on disk answers the
 * request (an optional dependency probed with try/require). Anything else is a
 * resolver error, which the native suite treats as a failure.
 */
export const FALLBACK_ALLOWED = Object.freeze(["unresolved"]);
const UNRESOLVED_CODES = new Set(["MODULE_NOT_FOUND", "ERR_PACKAGE_PATH_NOT_EXPORTED", "ENOENT"]);

/**
 * Per realm, the fallbacks counted outside FALLBACK_ALLOWED, with the errors named:
 * empty when every realm resolved, or fell back only because nothing was installed.
 * The native suite checks it in the workers (after each file) and in the main process
 * (Vite's realm, after the run).
 */
export function unexpectedFallbacks(realms = resolverCounters() ?? {}) {
  const unexpected = {};
  for (const [realm, counters] of Object.entries(realms)) {
    for (const [reason, count] of Object.entries(counters.fallbacks)) {
      if (!FALLBACK_ALLOWED.includes(reason)) (unexpected[realm] ??= {})[reason] = count;
    }
    if (unexpected[realm]) unexpected[realm].errors = counters.errors;
  }
  return unexpected;
}

/** The option's values: both resolve through the shared resolver. */
export const OWNERSHIP_MODEL_VALUES = Object.freeze(["resolver", "resolution"]);

/**
 * The one key for comparing paths across realms: the native real path, the spelling Vite
 * gives module ids (on-disk case, no Windows 8.3 short names, symlinks followed), or the
 * resolved path when it does not exist. Answers keep Node's spelling (fs.realpathSync, its
 * Module._cache key), so Node loads one module per file; anything that must decide
 * whether a Vite id and a Node path are the same file, or two spellings of one directory
 * are the same project, compares identityKey of each.
 */
export function identityKey(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

/** Per-realm counters, readable by tests and diagnostics. */
const COUNTERS = Symbol.for("vitest-native.sharedResolver");

export function resolverCounters() {
  return globalThis[COUNTERS];
}

function canonicalInputs(inputs) {
  return {
    projectRoot: inputs.projectRoot,
    platform: inputs.platform,
    sourceExts: inputs.sourceExts ?? null,
    preserveSymlinks: inputs.preserveSymlinks === true,
    aliases: inputs.aliases ?? [],
    conditions: [...(inputs.conditions ?? [])].sort(),
    // It changes what the resolver answers, so every realm's copy must agree on it, and
    // the caches keyed by this hash must tell it apart. Left out when empty, so the hash
    // (and the registries cached under it) is unchanged for every other project.
    ...(inputs.ownJestSupport?.length ? { ownJestSupport: [...inputs.ownJestSupport].sort() } : {}),
  };
}

/** The hash every realm checks its copy of the inputs against. */
export function resolverInputsHash(inputs) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(canonicalInputs(inputs)))
    .digest("hex")
    .slice(0, 20);
}

// Node's resolvePackageTarget, for already-valid string targets: `undefined` means no
// condition matched (keep looking), `null` means the subpath is excluded. In a
// condition object the first matching key decides, even when its value is null; in an
// array a null entry falls through to the next.
function matchTarget(target, conditions) {
  if (typeof target === "string") return target;
  if (Array.isArray(target)) {
    let excluded = false;
    for (const entry of target) {
      const match = matchTarget(entry, conditions);
      if (typeof match === "string") return match;
      if (match === null) excluded = true;
    }
    return excluded || target.length === 0 ? null : undefined;
  }
  if (target !== null && typeof target === "object") {
    for (const [key, value] of Object.entries(target)) {
      if (key === "default" || conditions.includes(key)) {
        const match = matchTarget(value, conditions);
        if (match !== undefined) return match;
      }
    }
    return undefined;
  }
  return null;
}

// Node's patternKeyCompare: the longer base (up to and including `*`) wins, then the
// longer key. Negative when `a` ranks first.
function patternKeyCompare(a, b) {
  const aStar = a.indexOf("*");
  const bStar = b.indexOf("*");
  const baseA = aStar === -1 ? a.length : aStar + 1;
  const baseB = bStar === -1 ? b.length : bStar + 1;
  if (baseA !== baseB) return baseB - baseA;
  if (aStar === -1) return 1;
  if (bStar === -1) return -1;
  return b.length - a.length;
}

/**
 * The relative target a package's `exports` gives `subpath` ("." or "./x") under
 * `conditions`, or null when it gives none. Follows Node's PACKAGE_EXPORTS_RESOLVE:
 * the sugar forms, exact subpaths, and single-`*` patterns ranked by patternKeyCompare.
 */
export function exportTarget(exportsField, subpath, conditions) {
  if (exportsField === undefined || exportsField === null) return null;
  const map =
    typeof exportsField === "string" ||
    Array.isArray(exportsField) ||
    !Object.keys(exportsField).some((key) => key.startsWith("."))
      ? { ".": exportsField }
      : exportsField;
  if (Object.hasOwn(map, subpath) && !subpath.includes("*")) {
    return matchTarget(map[subpath], conditions) ?? null;
  }
  let bestKey = "";
  let bestMatch;
  for (const key of Object.keys(map)) {
    const star = key.indexOf("*");
    if (star === -1 || key.lastIndexOf("*") !== star) continue;
    const trailer = key.slice(star + 1);
    if (
      subpath.startsWith(key.slice(0, star)) &&
      subpath.length >= key.length &&
      subpath.endsWith(trailer) &&
      patternKeyCompare(bestKey, key) > 0
    ) {
      bestKey = key;
      bestMatch = subpath.slice(star, subpath.length - trailer.length);
    }
  }
  if (bestMatch === undefined) return null;
  const target = matchTarget(map[bestKey], conditions);
  return typeof target === "string" ? target.replaceAll("*", bestMatch) : null;
}

/**
 * A resolver for one realm: a view on a resolver core (createResolverCore) that counts
 * this realm's calls. Each call builds its own core; a worker's realms share one through
 * workerSharedResolver.
 *
 * @param {object} inputs  the context's `resolverInputs`
 * @param {object} [options]
 * @param {string} [options.realm]  name used in the counters
 * @param {boolean} [options.memo]  hold answers (default true)
 * @param {boolean} [options.globalFolders]  also look in NODE_PATH and the global
 *   folders, as Node's CommonJS resolution does (the require hooks, the registry walk);
 *   Node's ESM resolver and Vite do not
 * @param {boolean} [options.viteAliasesApplied]  the requests arrive with the project's
 *   string and RegExp aliases already applied: Vite's own alias plugin runs before any
 *   plugin's resolveId, so applying them again would expand `pkg` → `pkg/mock` twice.
 *   tsconfig `paths` (the `exact` and `prefix` entries) Vite applies only after, so they
 *   still apply.
 */
/**
 * A main field's file, completed the way Node completes `main`, with Metro's platform
 * and source extensions. The resolver's choice, and what detection reads to decide
 * whether that file needs compiling (ecosystem.ts).
 *
 * @param {string} target  the field's value, resolved against the package directory
 * @param {string} platform
 * @param {readonly string[]} sourceExts
 * @returns {string | null}
 */
export function mainFieldFile(target, platform, sourceExts) {
  if (fs.statSync(target, { throwIfNoEntry: false })?.isFile()) return target;
  return (
    resolvePlatformFile(target, platform, sourceExts) ??
    resolvePlatformFile(path.join(target, "index"), platform, sourceExts)
  );
}

export function createSharedResolver(
  inputs,
  {
    realm = "unknown",
    memo = true,
    shadowFile = null,
    viteAliasesApplied = false,
    globalFolders = false,
  } = {},
) {
  return createResolverCore(inputs, { viteAliasesApplied }).view(realm, {
    memo,
    shadowFile,
    globalFolders,
  });
}

const WORKER_CORES = Symbol.for("vitest-native.sharedResolverCores");

/**
 * This worker's resolver for `realm`: every realm in a worker (the CommonJS hooks and the
 * ESM loader, which run in-thread on the Node floor) shares one core, so an answer, a
 * package directory or a manifest one realm found is the other's too. Kept on globalThis,
 * by the inputs' hash, because the hot runtime can evaluate this module twice in a worker.
 */
export function workerSharedResolver(
  inputs,
  realm,
  { shadowFile = null, globalFolders = false } = {},
) {
  const cores = (globalThis[WORKER_CORES] ??= new Map());
  const key = resolverInputsHash(inputs);
  let core = cores.get(key);
  // A worker's real paths under node_modules are the ones every other caller in the worker
  // gets (installed-realpath.mjs), so a resolution and a require agree on a file. A held
  // answer found gone drops its package from the worker's held answers too.
  if (core === undefined) {
    const installed = { realpath: nodeRealpath, forget: forgetHeldPackage };
    cores.set(key, (core = createResolverCore(inputs, { installed })));
  }
  return core.view(realm, { memo: true, shadowFile, globalFolders });
}

function createResolverCore(inputs, { viteAliasesApplied = false, installed = null } = {}) {
  const { projectRoot, platform } = inputs;
  const sourceExts = inputs.sourceExts ?? ["js", "jsx", "json", "ts", "tsx"];
  const aliases = (inputs.aliases ?? []).filter(
    ([find]) =>
      !viteAliasesApplied ||
      // tsconfig `paths` (the `exact` and `prefix` kinds) are not Vite aliases.
      (typeof find === "object" && find !== null && ("prefix" in find || "exact" in find)),
  );
  const expandAlias = compileResolutionAliases(aliases) ?? ((specifier) => specifier);
  const preserveSymlinks = inputs.preserveSymlinks === true;
  const ownJestSupport = new Set(inputs.ownJestSupport ?? []);
  // `react-native` first, as Metro and Jest's preset match it, then the realm-wide set.
  const conditions = [
    "react-native",
    ...[...(inputs.conditions ?? [])].filter((c) => c !== "react-native").sort(),
  ];
  const memo = new Map();
  // Package directories per (requesting directory, name), and manifests per package
  // directory: a manifest is read once however many directories ask for it.
  const dirs = new Map();
  const manifests = new Map();
  // Real paths, as Node's loader caches them (its realpath cache): see realPath.
  const realDirs = new Map();
  const realms = (globalThis[COUNTERS] ??= {});
  let counters;

  const fallback = (reason) => {
    counters.fallbacks[reason] = (counters.fallbacks[reason] ?? 0) + 1;
    return null;
  };

  // A path's real path, as fs.realpathSync spells it (Node's Module._cache key), built the
  // way Node's realpath cache makes it cheap: one lstat per path segment not seen before,
  // the parent's real path held. A symbolic link costs one readlink, its target resolved
  // from the link's real directory; anything else is its parent's real path plus its name.
  // In a worker, a node_modules path is the worker's held answer instead (`installed`).
  function realPath(file, hops = 0) {
    if (installed !== null && isHeldPath(file)) return installed.realpath(file);
    let real = realDirs.get(file);
    if (real !== undefined) return real;
    const parent = path.dirname(file);
    if (parent === file) return file;
    const realParent = realPath(parent, hops);
    if (fs.lstatSync(file).isSymbolicLink()) {
      if (hops > 40) return fs.realpathSync(file); // a loop: let fs report ELOOP
      real = realPath(path.resolve(realParent, fs.readlinkSync(file)), hops + 1);
    } else {
      real = path.join(realParent, path.basename(file));
    }
    realDirs.set(file, real);
    return real;
  }
  const realDir = realPath;
  // A held answer found gone: its package was removed or reinstalled. Drop what led to it
  // here (the package directories, manifests and real directories held), and drop its
  // package from the worker's held real paths (and the lookups built on them), so every
  // caller in the worker works its files out afresh, and gets the same answer.
  const forgetHeldAnswer = (file) => {
    dirs.clear();
    manifests.clear();
    realDirs.clear();
    if (file !== undefined) installed?.forget(file);
  };
  // A file is one more segment; it is held too, as Node's cache holds every path it saw.
  const realFile = realPath;

  /**
   * A package's directory as Node looks for it: the node_modules directories from the
   * requester up (Module._nodeModulePaths), then, for a CommonJS realm only, NODE_PATH and
   * the global folders (Module.globalPaths): the order of require.resolve.paths and of
   * packageDirOf. Node's ESM resolver and Vite never read NODE_PATH. A package resolving
   * its own name (self-reference) is left to the caller.
   */
  function packageDirFor(name, fromDir, globalFolders) {
    const lookups = globalFolders
      ? [...Module._nodeModulePaths(fromDir), ...Module.globalPaths]
      : Module._nodeModulePaths(fromDir);
    for (const lookup of lookups) {
      const candidate = path.join(lookup, ...name.split("/"));
      if (fs.existsSync(path.join(candidate, "package.json"))) {
        // Under --preserve-symlinks Node keys modules by the link.
        return preserveSymlinks ? candidate : realDir(candidate);
      }
    }
    return null;
  }

  function packageAt(name, fromDir, globalFolders) {
    const dirKey = `${globalFolders ? "g" : "-"}\0${fromDir}\0${name}`;
    let dir = dirs.get(dirKey);
    if (dir === undefined) {
      dir = packageDirFor(name, fromDir, globalFolders);
      dirs.set(dirKey, dir);
    }
    if (dir === null) return null;
    let manifest = manifests.get(dir);
    if (manifest === undefined) {
      counters.manifestReads++;
      manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
      manifests.set(dir, manifest);
    }
    return { dir, manifest };
  }

  const fieldFile = (target) => mainFieldFile(target, platform, sourceExts);

  /**
   * The real path of the file `request` from `parentFile` loads, or null to let the
   * caller's own resolution decide.
   *
   * @param {string} request
   * @param {string | undefined | null} parentFile  absolute path of the requiring file
   * @param {(id: string) => string} [nodeResolve]  the caller's resolution, for a
   *   package without an `exports` target (Node's own `main`)
   */
  function resolveWith({ useMemo, globalFolders }, request, parentFile, nodeResolve) {
    if (
      typeof request !== "string" ||
      request.length === 0 ||
      isBuiltin(request) ||
      request.startsWith("\0") ||
      request.startsWith(".") ||
      request.startsWith("file:") ||
      path.isAbsolute(request) ||
      OWNED_ELSEWHERE.test(request)
    ) {
      return null;
    }
    counters.calls++;
    const fromDir =
      parentFile && path.isAbsolute(parentFile) ? path.dirname(parentFile) : projectRoot;
    const key = `${globalFolders ? "g" : "-"}\0${fromDir}\0${request}`;
    if (useMemo) {
      const held = memo.get(key);
      // Another realm, or another key of the require hook's (its conditions), may have
      // put it there: a file gone since (a nested copy uninstalled, a fixture a test
      // deleted) is resolved again, at the cost of one stat per hit, as the hook's memo.
      if (held !== undefined && fs.statSync(held, { throwIfNoEntry: false })?.isFile()) {
        counters.hits++;
        return held;
      }
      if (held !== undefined) {
        memo.delete(key);
        forgetHeldAnswer(held);
      }
    }
    counters.misses++;
    let result = null;
    try {
      let expanded = expandAlias(request);
      // A replacement is text, as in Vite: `./…` resolves against the importer.
      if (expanded !== request && expanded.startsWith(".")) {
        expanded = path.resolve(fromDir, expanded);
      }
      if (path.isAbsolute(expanded)) {
        result =
          resolvePlatformFile(expanded, platform, sourceExts) ??
          (fs.statSync(expanded, { throwIfNoEntry: false })?.isFile() ? expanded : null);
        if (result === null) return fallback("unresolved");
      } else if (OWNED_ELSEWHERE.test(expanded) || isBuiltin(expanded)) {
        return null;
      } else {
        const name = packageNameOf(expanded);
        const pkg = name ? packageAt(name, fromDir, globalFolders) : null;
        if (pkg) {
          const subpath = expanded === name ? "." : `.${expanded.slice(name.length)}`;
          const target =
            pkg.manifest.exports !== undefined && pkg.manifest.exports !== null
              ? exportTarget(pkg.manifest.exports, subpath, conditions)
              : undefined;
          // A package that runs under its own Jest support resolves as Jest does: its
          // `react-native` field is not read (decision (d), a7-readiness).
          const field =
            expanded === name && !ownJestSupport.has(name)
              ? pkg.manifest["react-native"]
              : undefined;
          if (typeof target === "string" && target.startsWith("./")) {
            result = path.resolve(pkg.dir, target);
          } else if (target === undefined && typeof field === "string") {
            // No `exports`: the `react-native` main field wins over `main`, as Metro and
            // the Vite side resolve it (the field policy, ADR-0005). Node's own require
            // would take `main`; under the flag it takes this, so the package is one
            // module.
            result = fieldFile(path.resolve(pkg.dir, field));
            if (result === null) return fallback("unresolved");
          } else if (nodeResolve) {
            result = nodeResolve(expanded);
          } else {
            return null;
          }
        } else if (expanded !== request && nodeResolve) {
          // An alias onto a package this directory cannot see: Node decides.
          result = nodeResolve(expanded);
        } else {
          return null;
        }
      }
      // Identity is the real file, whichever spelling reached it, unless the project
      // runs with --preserve-symlinks, where Node keys modules by the link.
      if (result && !preserveSymlinks) result = realFile(result);
    } catch (error) {
      // A package removed since its directory or manifest was held (a test deleting a
      // fixture, an uninstall in watch mode): forget what was held for this request and
      // let the caller's resolution answer, as it would have without the flag.
      if (error?.code === "ENOENT") {
        for (const dirKey of dirs.keys())
          if (dirKey.slice(2).startsWith(`${fromDir}\0`)) dirs.delete(dirKey);
        manifests.clear();
        realDirs.clear();
      }
      // Node's own "no such module" answers, which the caller's resolution then gives.
      const reason = UNRESOLVED_CODES.has(error?.code) ? "unresolved" : "error";
      // The first few, named, so a failing gate says which request and why.
      if (reason !== "unresolved" && counters.errors.length < 5) {
        counters.errors.push(`${request} from ${fromDir}: ${error?.message ?? error}`);
      }
      return fallback(reason);
    }
    // Misses are not held: a file created later (a fixture, a watch edit) is found.
    if (result && useMemo) memo.set(key, result);
    return result;
  }

  /** Forget held answers: the Vite side does this when a watched file is added or removed. */
  function clear() {
    memo.clear();
    dirs.clear();
    manifests.clear();
    realDirs.clear();
  }

  /**
   * A realm's view: `resolve` and `shadow` count into that realm's counters, and share
   * this core's memo and caches with every other view.
   */
  function view(realm, { memo: useMemo = true, shadowFile = null, globalFolders = false } = {}) {
    const mode = { useMemo, globalFolders };
    const own = (realms[realm] ??= {
      calls: 0,
      hits: 0,
      misses: 0,
      manifestReads: 0,
      fallbacks: {},
      errors: [],
      // The resolution shadow: requests where the old resolution answers differently.
      deltas: 0,
      deltaSample: [],
    });
    const inRealm =
      (fn) =>
      (...args) => {
        const outer = counters;
        counters = own;
        try {
          return fn(...args);
        } finally {
          counters = outer;
        }
      };

    /**
     * Record a request where the resolution the flag replaces answers differently: the
     * shadow ADR-0004 asks for, so every behaviour change on a real suite can be listed
     * and explained. Each realm calls it once per distinct request it answered.
     */
    function shadow(request, fromFile, next, previous) {
      if (previous === next || previous == null) return;
      own.deltas++;
      const delta = { request, from: fromFile ?? projectRoot, previous, next };
      if (own.deltaSample.length < 50) own.deltaSample.push(delta);
      // One JSON line per delta, every realm and worker into the one file the main
      // process names (ownershipShadowFile).
      if (shadowFile !== null) {
        const line = `${JSON.stringify({ realm, ...delta })}\n`;
        try {
          fs.appendFileSync(shadowFile, line);
        } catch (error) {
          // The cache was cleared during a watch session: the main process recreates the
          // context, not this directory.
          if (error?.code !== "ENOENT") throw error;
          fs.mkdirSync(path.dirname(shadowFile), { recursive: true });
          fs.appendFileSync(shadowFile, line);
        }
      }
    }

    /**
     * Forget the answer held for `request` from `parentFile`: the caller found the file
     * gone (the require hook's stale check), so the next call resolves it afresh.
     */
    function forget(request, parentFile) {
      const fromDir =
        parentFile && path.isAbsolute(parentFile) ? path.dirname(parentFile) : projectRoot;
      const key = `${globalFolders ? "g" : "-"}\0${fromDir}\0${request}`;
      const held = memo.get(key);
      memo.delete(key);
      forgetHeldAnswer(held);
    }

    return {
      resolve: inRealm((request, parentFile, nodeResolve) =>
        resolveWith(mode, request, parentFile, nodeResolve),
      ),
      shadow,
      forget,
      clear,
      counters: own,
      conditions,
    };
  }

  return { view };
}

/**
 * The project's aliases in the resolver's format, preserving Vite's order and its
 * matching rules: a string `find` matches the whole request or a prefix followed by
 * `/`; a RegExp `find` matches as RegExp.test does and its replacement uses
 * String.replace (capture groups included). As in Vite, a replacement is text: one
 * starting with `.` resolves against the importer. Custom resolvers cannot cross into
 * a worker and are listed as skipped.
 *
 * @param {unknown[]} alias  `{ find, replacement }` entries, in Vite's order
 */
export function serializeResolutionAliases(alias) {
  const entries = [];
  const skipped = [];
  for (const item of alias) {
    const find = item?.find;
    const replacement = item?.replacement;
    if (
      (typeof find !== "string" && !(find instanceof RegExp)) ||
      typeof replacement !== "string" ||
      item.customResolver
    ) {
      skipped.push(String(find));
      continue;
    }
    // Vite's normalizeSingleAlias: a string `find` and a replacement that both end in
    // `/` lose it, so `{ "~/": "/abs/src/" }` matches `~/a` as `~` → `/abs/src`.
    const trimmed = typeof find === "string" && find.endsWith("/") && replacement.endsWith("/");
    entries.push([
      find instanceof RegExp
        ? { source: find.source, flags: find.flags }
        : trimmed
          ? find.slice(0, -1)
          : find,
      trimmed ? replacement.slice(0, -1) : replacement,
    ]);
  }
  return { entries, skipped };
}

/**
 * `test.alias` and `resolve.alias` as one list, in the order Vite applies them. Vitest
 * moves `test.alias` into `resolve.alias` through Vite's mergeAlias: two objects merge
 * as `{ ...resolve.alias, ...test.alias }`, anything else lists `test.alias` first.
 */
export function mergedAliasList(testAlias, resolveAlias) {
  const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
  return plain(testAlias) && plain(resolveAlias)
    ? aliasList({ ...resolveAlias, ...testAlias })
    : [...aliasList(testAlias), ...aliasList(resolveAlias)];
}

/** Vite's `resolve.alias` in either of its shapes, as a list. */
export function aliasList(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    return Object.entries(value).map(([find, replacement]) => ({ find, replacement }));
  }
  return [];
}

/**
 * Apply the first matching alias, as Vite's alias plugin does. `{ exact }` entries are
 * tsconfig `paths` without a wildcard, matched whole. `{ prefix }` entries
 * are tsconfig `paths` wildcards (`#/*` → `src/*`), whose prefix match differs from a
 * Vite string alias.
 */
export function expandResolutionAlias(specifier, entries) {
  return (compileResolutionAliases(entries) ?? ((s) => s))(specifier);
}

/**
 * expandResolutionAlias as a function of the specifier, its RegExps built once: for a
 * caller that applies the same entries to every request. Null when there are none.
 *
 * @param {Array<[unknown, string]>} entries
 * @returns {((specifier: string) => string) | null}
 */
export function compileResolutionAliases(entries) {
  if (entries.length === 0) return null;
  const matchers = entries.map(([find, replacement]) => {
    if (typeof find === "object" && find !== null && "exact" in find) {
      return (specifier) => (specifier === find.exact ? replacement : null);
    }
    if (typeof find === "object" && find !== null && "prefix" in find) {
      return (specifier) =>
        specifier.startsWith(find.prefix)
          ? `${replacement.replace(/\/$/, "")}/${specifier.slice(find.prefix.length)}`
          : null;
    }
    if (typeof find === "object" && find !== null) {
      const re = new RegExp(find.source, find.flags);
      return (specifier) => {
        re.lastIndex = 0;
        if (!re.test(specifier)) return null;
        re.lastIndex = 0;
        return specifier.replace(re, replacement);
      };
    }
    return (specifier) =>
      specifier.startsWith(find) &&
      (specifier.length === find.length || specifier[find.length] === "/")
        ? specifier.replace(find, replacement)
        : null;
  });
  return (specifier) => {
    for (const match of matchers) {
      const expanded = match(specifier);
      if (expanded !== null) return expanded;
    }
    return specifier;
  };
}

/** The `--conditions` / `-C` values in a list of Node options. */
export function conditionsIn(options) {
  const out = [];
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    let value;
    if (option === "--conditions" || option === "-C") value = options[++i];
    else if (option.startsWith("--conditions=")) value = option.slice("--conditions=".length);
    else if (option.startsWith("-C=")) value = option.slice(3);
    if (value) out.push(value);
  }
  return out;
}

/** Split a NODE_OPTIONS string as Node does for unquoted values. */
export function nodeOptionsList(value) {
  return typeof value === "string" ? value.split(/\s+/).filter(Boolean) : [];
}

/**
 * Fail by name when a realm's copy of the inputs, or the conditions Node itself
 * applies in it, differ from the record the plugin wrote. Conditions compare as sets:
 * Node treats them as one.
 *
 * @param {object} inputs  the context's `resolverInputs`
 * @param {string} hash  the context's `resolverInputsHash`
 * @param {string} realm
 * @param {{ nodeConditions?: string[] }} [view]  this realm's Node conditions, or
 *   none for the Vite realm, which resolves through the record only
 */
export function checkResolverInputs(inputs, hash, realm, view = {}) {
  const actual = resolverInputsHash(inputs);
  if (actual !== hash) {
    throw mismatch(realm, "hash", `its copy hashes to ${actual}, the context says ${hash}`);
  }
  if (view.nodeConditions) {
    const expected = new Set(inputs.conditions);
    const seen = new Set(view.nodeConditions.filter((c) => c !== "react-native"));
    const missing = [...expected].filter((c) => !seen.has(c)).sort();
    const extra = [...seen].filter((c) => !expected.has(c)).sort();
    if (missing.length > 0 || extra.length > 0) {
      throw mismatch(
        realm,
        "conditions",
        `Node applies ${JSON.stringify([...seen].sort())} here, the context records ` +
          `${JSON.stringify([...expected].sort())}` +
          (extra.length ? `; only here: ${extra.join(", ")}` : "") +
          (missing.length ? `; missing here: ${missing.join(", ")}` : ""),
      );
    }
  }
}

/**
 * Under `diagnostics`, where every realm writes the resolution shadow: a JSON-lines file
 * in the cache directory that holds the project context, named by the resolver inputs'
 * hash, so each project and configuration has its own and the main process can name it
 * before the context is final. `contextRef` is the CONTEXT_ENV value ("<file>#<key>").
 */
export function ownershipShadowFile(contextRef, inputsHash) {
  const contextsDir = path.dirname(contextRef.slice(0, contextRef.lastIndexOf("#")));
  return path.join(path.dirname(contextsDir), "ownership-shadow", `${inputsHash}.jsonl`);
}

/**
 * The resolver inputs a realm builds its resolver from: null with the flag off, and the
 * context's record, checked against the conditions Node applies in this worker, with it
 * on. With the flag on and no record, the realm would resolve as if the flag were off
 * while Vite resolves with it, so that fails by name instead.
 */
export function ownershipResolverInputs(context, realm, nodeConditions) {
  if (!OWNERSHIP_MODEL_VALUES.includes(context?.ownershipModel)) return null;
  if (!context.resolverInputs) {
    throw new VitestNativeError(
      "RESOLVER_INPUTS_MISSING",
      `experimental.ownershipModel: the ${realm} realm runs with the flag on, but the ` +
        `project context has no resolver inputs, so it would resolve as if the flag were ` +
        `off while Vite resolves with it. The plugin records them before any worker ` +
        `starts; a worker reaching this ran without the plugin's configureVitest step. ` +
        `Report this, with the Vitest config, as a vitest-native bug.`,
    );
  }
  checkResolverInputs(context.resolverInputs, context.resolverInputsHash, realm, {
    nodeConditions,
  });
  return context.resolverInputs;
}

function mismatch(realm, field, detail) {
  return new VitestNativeError(
    "RESOLVER_INPUT_MISMATCH",
    `experimental.ownershipModel: the ${realm} realm resolves with different '${field}' ` +
      `than the project context (${detail}). Every realm must resolve from the same ` +
      `inputs, or a package can load twice. Set --conditions in one place ` +
      `(test.execArgv, or NODE_OPTIONS for the whole run), or report this, with the ` +
      `Vitest config, as a vitest-native bug.`,
  );
}

/**
 * Node's own CommonJS conditions for a process with these features: `require`,
 * `node`, `node-addons`, and `module-sync` where require(esm) is enabled.
 */
export function nodeDefaultConditions(features = process.features) {
  return ["require", "node", "node-addons", ...(features?.require_module ? ["module-sync"] : [])];
}
