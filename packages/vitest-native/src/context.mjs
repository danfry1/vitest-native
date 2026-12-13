// One validated, frozen description of a Vitest project (ADR-0003). The plugin writes
// it to a content-addressed file; workers find it through VITEST_NATIVE_CONTEXT, read
// it once per realm and fail by name (CONTEXT_INVALID) when it is wrong, instead of
// turning a bad value into a default. Shipped verbatim and imported by every bundle,
// so each realm holds one instance.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { VitestNativeError } from "./errors.mjs";

export const CONTEXT_ENV = "VITEST_NATIVE_CONTEXT";
export const CONTEXT_VERSION = 1;

/** Hand-set diagnostic switches that stay environment variables. */
export const ESCAPE_HATCHES = Object.freeze([
  "VITEST_NATIVE_NO_REGISTRY",
  "VITEST_NATIVE_HOT_ESM_GEN",
  "VITEST_NATIVE_HOT_STATE_MUTATION",
]);

const strings = (v) => Array.isArray(v) && v.every((x) => typeof x === "string");
const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const absolute = (v) => typeof v === "string" && path.isAbsolute(v);
const aliasFind = (v) =>
  typeof v === "string" ||
  (object(v) &&
    (typeof v.prefix === "string" ||
      typeof v.exact === "string" ||
      (typeof v.source === "string" && typeof v.flags === "string")));

/** Every field and its shape. Required fields are always written. */
const SCHEMA = {
  platform: { valid: (v) => v === "ios" || v === "android", required: true },
  diagnostics: { valid: (v) => typeof v === "boolean", required: true },
  projectRoot: { valid: absolute, required: true },
  reactNativeVersion: { valid: (v) => typeof v === "string" },
  transform: { valid: strings },
  sourceExts: { valid: strings },
  assetExts: { valid: strings },
  hotPreserveGlobals: { valid: strings },
  hotEsmGeneration: { valid: (v) => typeof v === "boolean" },
  hotFreshRuntime: { valid: (v) => v === true },
  sourceMaps: { valid: (v) => typeof v === "boolean" },
  hotReleaseGenerations: { valid: (v) => typeof v === "boolean" },
  registry: { valid: absolute },
  registryPending: {
    valid: (v) =>
      object(v) &&
      absolute(v.file) &&
      typeof v.since === "number" &&
      (v.handoff === undefined || absolute(v.handoff)),
  },
  libraryRegistry: { valid: absolute },
  ownership: { valid: object },
  packageDirs: {
    valid: (v) =>
      object(v) &&
      absolute(v.root) &&
      object(v.dirs) &&
      Object.values(v.dirs).every((dir) => dir === null || absolute(dir)),
  },
  ownershipGuard: { valid: object },
  projectDirs: { valid: strings },
  scanFoundDependencies: {
    valid: (v) =>
      Array.isArray(v) &&
      v.every((e) => Array.isArray(e) && e.length === 3 && strings(e) && absolute(e[0])),
  },
  // The project's aliases in the resolver's format (serializeResolutionAliases): a
  // string find, a RegExp as { source, flags }, or tsconfig's { prefix } / { exact }.
  requireAliases: {
    valid: (v) =>
      Array.isArray(v) &&
      v.every(
        (e) => Array.isArray(e) && e.length === 2 && aliasFind(e[0]) && typeof e[1] === "string",
      ),
  },
  requireAliasesSkipped: { valid: strings },
  presetNames: { valid: strings },
  nodeMocks: { valid: (v) => v === true },
  restoreMocks: { valid: (v) => v === true },
  presetConfig: { valid: object },
  presetExports: { valid: object },
  presetModules: { valid: strings },
  presetDisabled: { valid: strings },
  librarySetupFiles: { valid: strings },
  mocks: { valid: (v) => v !== undefined },
  knownNativeModules: { valid: strings },
  nativeModuleSpecs: { valid: object },
  nativeModules: { valid: (v) => v === "permissive" },
  // experimental.ownershipModel (ADR-0004/0005): absent unless the project opts in.
  ownershipModel: { valid: (v) => v === "resolver" || v === "resolution" },
  resolverInputs: { valid: object },
  resolverInputsHash: { valid: (v) => typeof v === "string" },
  expoSdks: {
    valid: (v) => Array.isArray(v) && v.length === 2 && v.every((n) => Number.isInteger(n)),
  },
};

function invalid(reason, field, detail, dir) {
  return new VitestNativeError(
    "CONTEXT_INVALID",
    `the project context is invalid (${reason}${field ? `: ${field}` : ""}). ${detail} ` +
      `The plugin writes it for each run. Re-run Vitest; if it persists, delete ` +
      `${dir ?? "the contexts directory in vitest-native's cache"}.`,
  );
}

function validate(fields, dir) {
  if (!object(fields)) throw invalid("schema", null, "Its fields are not an object.", dir);
  for (const name of Object.keys(fields)) {
    if (!Object.hasOwn(SCHEMA, name)) throw invalid("schema", name, `Unknown field.`, dir);
  }
  for (const [name, { valid, required }] of Object.entries(SCHEMA)) {
    if (fields[name] === undefined) {
      if (required) throw invalid("schema", name, `The field is missing.`, dir);
    } else if (!valid(fields[name])) {
      throw invalid("schema", name, `The field has the wrong shape.`, dir);
    }
  }
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

const keyOf = (fields) =>
  crypto.createHash("sha256").update(JSON.stringify(fields)).digest("hex").slice(0, 20);

/** Files older than this are removed whenever a context is written. */
const PRUNE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/** Files this process wrote or reused: never pruned while it runs. */
const inUse = new Set();

function writeIn(dir, key, body) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${key}.json`);
  inUse.add(file);
  if (fs.existsSync(file)) {
    // Reused: mark it fresh, or another run's pruning would remove it mid-run.
    const now = new Date();
    fs.utimesSync(file, now, now);
    return file;
  }
  const tmp = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    try {
      fs.renameSync(tmp, file);
    } catch (error) {
      // Another run wrote the same content first (Windows refuses the overwrite).
      if (!((error.code === "EPERM" || error.code === "EEXIST") && fs.existsSync(file))) {
        throw error;
      }
    }
  } finally {
    fs.rmSync(tmp, { force: true });
  }
  for (const name of fs.readdirSync(dir)) {
    const old = path.join(dir, name);
    try {
      if (!inUse.has(old) && Date.now() - fs.statSync(old).mtimeMs > PRUNE_AFTER_MS) {
        fs.rmSync(old, { force: true });
      }
    } catch {
      // Removed by a concurrent run.
    }
  }
  return file;
}

/**
 * Main process: write `fields` and return the value for CONTEXT_ENV. Falls back to the
 * system temp directory when `cacheRoot` cannot be written.
 */
export function writeProjectContext(fields, cacheRoot) {
  validate(fields);
  const key = keyOf(fields);
  const body = JSON.stringify({ version: CONTEXT_VERSION, key, fields });
  let file;
  try {
    file = writeIn(path.join(cacheRoot, "contexts"), key, body);
  } catch {
    file = writeIn(path.join(os.tmpdir(), "vitest-native-cache", "contexts"), key, body);
  }
  return `${file}#${key}`;
}

function read(ref) {
  const hash = ref.lastIndexOf("#");
  if (hash === -1) throw invalid("missing", null, `'${ref}' does not name a context.`);
  const file = ref.slice(0, hash);
  const key = ref.slice(hash + 1);
  const dir = path.dirname(file);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (cause) {
    const reason = cause?.code === "ENOENT" ? "missing" : "schema";
    throw invalid(reason, null, `${file} could not be read: ${cause?.message ?? cause}.`, dir);
  }
  if (parsed?.version !== CONTEXT_VERSION) {
    throw invalid("version", null, `${file} has version ${parsed?.version}.`, dir);
  }
  if (parsed.key !== key) throw invalid("key", null, `${file} holds key ${parsed.key}.`, dir);
  validate(parsed.fields, dir);
  if (keyOf(parsed.fields) !== key) {
    throw invalid("key", null, `${file} was changed after it was written.`, dir);
  }
  return parsed.fields;
}

/**
 * Main process: make sure the file behind `ref` holds `fields`, rewriting it when it
 * is missing or fails validation (a cache cleared during a watch session). Returns the
 * reference to use, which moves to the temp directory if the cache cannot be written.
 */
export function ensureProjectContext(ref, fields) {
  const file = ref.slice(0, ref.lastIndexOf("#"));
  try {
    read(ref);
    const now = new Date();
    fs.utimesSync(file, now, now);
    return ref;
  } catch {
    fs.rmSync(file, { force: true });
    return writeProjectContext(fields, path.dirname(path.dirname(file)));
  }
}

const loaded = new Map();

/**
 * Worker: the context named by `ref` (default CONTEXT_ENV), validated and frozen, read
 * once per realm. Null only when no reference is given: code running outside the
 * plugin, which keeps its own defaults.
 */
export function projectContext(ref = process.env[CONTEXT_ENV]) {
  if (!ref) return null;
  let context = loaded.get(ref);
  if (!context) {
    context = deepFreeze(read(ref));
    loaded.set(ref, context);
  }
  return context;
}

/** Worker code that only runs under the plugin. */
export function requireProjectContext(ref = process.env[CONTEXT_ENV]) {
  const context = projectContext(ref);
  if (!context) throw invalid("missing", null, `${CONTEXT_ENV} is not set in this worker.`);
  return context;
}

const HANDLE = Symbol.for("vitest-native");

/**
 * The precompiled React Native registry this realm uses, or null for per-file loading.
 *
 * `registry` is a registry the plugin found warm. `registryPending` is one it started
 * compiling in the background on a cache miss (registry-process.mjs): a realm that
 * starts after the compiler published it uses it, one that starts before keeps loading
 * React Native file by file. The metadata file is published last, so a change in its
 * mtime from `since` means a complete registry is in place; the worker loads it like
 * any other and falls back to per-file loading if it cannot.
 *
 * When the compiler built it under another key than the one the plugin looked for (a
 * process that resolves React Native differently from plain Node, #542), the plugin
 * writes where it is to `handoff`, a file of this run's, once the build is validated;
 * a realm reads it only when `file` is not there, and takes the library registry built
 * beside it from it too (activeLibraryRegistry).
 *
 * Decided once per realm and shared by every module instance in it, so the setup file
 * and the jest-compat registry agree, and a realm that loaded React Native file by file
 * never switches to the registry's second copy of it partway through.
 */
export function activeRegistry(context) {
  return pendingDecision(context)?.registry ?? context?.registry ?? null;
}

/**
 * The key in a registry file's name, when `file` is directly in `dir` and named
 * `<prefix>-<hex key>.cjs` (prefix `rn-<platform>` or `lib-<platform>`); otherwise null.
 * The one check of a registry location another process named: the compiler's answer
 * (registry-process.mjs) and a hand-off file's (activeRegistry).
 */
export function registryKeyOf(dir, file, prefix) {
  if (typeof file !== "string" || path.dirname(file) !== dir) return null;
  const name = path.basename(file);
  const match =
    name.startsWith(`${prefix}-`) && /^([0-9a-f]+)\.cjs$/.exec(name.slice(prefix.length + 1));
  return match ? match[1] : null;
}

/** The library registry beside activeRegistry's: the run's, or one a hand-off names. */
export function activeLibraryRegistry(context) {
  if (!context) return null;
  if (context.registry) return context.libraryRegistry ?? null;
  return pendingDecision(context)?.libraryRegistry ?? null;
}

function pendingDecision(context) {
  if (!context || context.registry) return null;
  const pending = context.registryPending;
  if (!pending) return null;
  const decisions = ((globalThis[HANDLE] ??= {}).registryDecisions ??= new Map());
  if (decisions.has(pending.file)) return decisions.get(pending.file);
  const meta = fs.statSync(`${pending.file}.json`, { throwIfNoEntry: false });
  let decision =
    meta && meta.mtimeMs !== pending.since && fs.existsSync(pending.file)
      ? { registry: pending.file, libraryRegistry: null }
      : null;
  if (decision === null && pending.handoff) {
    decision = handedOver(pending.handoff, path.dirname(pending.file), context.platform);
  }
  decisions.set(pending.file, decision);
  return decision;
}

// Only registry files of this run's registry directory, named as the compiler names them:
// a hand-off left by a killed run that reused this path names nothing else.
function handedOver(handoff, dir, platform) {
  try {
    const { registry, libraryRegistry } = JSON.parse(fs.readFileSync(handoff, "utf8"));
    const named = (file, prefix) =>
      registryKeyOf(dir, file, `${prefix}-${platform}`) !== null && fs.existsSync(file);
    if (!named(registry, "rn")) return null;
    return { registry, libraryRegistry: named(libraryRegistry, "lib") ? libraryRegistry : null };
  } catch {
    // Not written yet (still compiling), or never: per-file loading.
    return null;
  }
}

/** Hot worker boot: record the project this worker serves. */
export function markBootContext(ref = process.env[CONTEXT_ENV]) {
  (globalThis[HANDLE] ??= {}).bootContext = ref;
}

/**
 * Per file: a hot worker serves one project. Vitest refuses to reuse a runner across
 * projects (its isEqualRunner); this is the backstop.
 */
export function assertBootContext(ref = process.env[CONTEXT_ENV]) {
  const boot = globalThis[HANDLE]?.bootContext;
  if (boot !== undefined && boot !== ref) {
    throw invalid(
      "project",
      null,
      `This worker booted for ${boot} and was handed a file from ${ref}. Report this, ` +
        `with the Vitest config, as a vitest-native bug.`,
    );
  }
}
