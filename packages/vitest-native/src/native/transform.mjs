// Flow-strips a React Native source file via the project's React Native Babel preset
// (babel-preset.mjs; the only transformer that lowers RN's `component` syntax). Used by
// BOTH the loader hook (import) and the require hook, which run on the same worker
// thread and share this module's in-memory `mem` cache. The disk cache — keyed by
// CONTENT hash + platform, in a directory versioned by preset + @babel/core versions —
// is the layer shared across workers, runs, and (because content-keyed entries
// survive fresh installs and mtime normalization) CI cache restores. The path is part
// of the key too — Babel output embeds the filename — so restores are valid wherever
// the checkout path is stable (CI runners use a fixed workspace path).
//
// Babel compiles on a thread of its own, started on a thread's first cache miss (see
// "Where Babel runs" below): on a warm cache the default engine pays this module's init
// in every isolated worker, and loading Babel and the preset costs ~130ms vs ~0.5ms for
// resolving versions — pure waste when every file is served from disk. App source asks
// it for its cache key, since only Babel can say which project configuration applies
// (projectBabelOptions).
import { projectBabelCaller } from "./babel-caller.mjs";
import nodeModule, { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import vm from "node:vm";
import { MessageChannel, receiveMessageOnPort, SHARE_ENV, Worker } from "node:worker_threads";
import { decorateTransformError } from "./explain.mjs";
import { relativeToRoot, rootSpellingOf } from "./root-spelling.mjs";
import {
  handleToolchainRequest,
  IMPORT_META_LOWERING,
  mentionsImportMeta,
} from "./babel-toolchain.mjs";
import { ESM_EXPORTS_MARK, ESM_INTEROP_RUNTIME } from "./esm-interop.mjs";
import { VitestNativeError } from "../errors.mjs";
import { resolveTransformPreset } from "./babel-preset.mjs";
import { projectContext } from "../context.mjs";

// Toolchain state is scoped PER PROJECT ROOT, not per process. It used to be a
// set of module globals initialized by the first caller — but registries for
// every project in a Vitest workspace are built in the one Vite main process,
// so the first project's resolved preset, @babel/core, and cache directory
// silently served every other project. Proven by
// tests/transform-project-scope.test.ts: a second root's file came back
// stamped with the first root's Babel toolchain. Same first-caller-wins guard
// family as the hot worker's require-hook install (see hooks.mjs).
const contexts = new Map(); // canonical project root -> toolchain context

// Memoized: transformRN runs per required file, and the realpath of a project
// root cannot change within a process. Realpath (not just resolve) so a root
// reached through a symlink — pnpm layouts, linked workspaces — shares one
// context with its real directory instead of building a twin toolchain.
const canonicalRoots = new Map();
function canonicalRoot(projectRoot) {
  const hit = canonicalRoots.get(projectRoot);
  if (hit) return hit;
  let root;
  try {
    // Node's spelling (fs.realpathSync): the transform cache's key, so it must stay stable.
    root = fs.realpathSync(projectRoot);
  } catch {
    root = path.resolve(projectRoot);
  }
  canonicalRoots.set(projectRoot, root);
  return root;
}

/** Any already-built context — for parse-only helpers with no root of their own. */
function anyContext() {
  for (const ctx of contexts.values()) return ctx;
  return null;
}
// 4: Flow enums are now transformed ahead of the preset's strip-types pass, so cached
// output from 3 is missing every `export enum` declaration. Neither the preset nor
// Babel version changed, and those are the only other inputs to the directory name, so
// without this bump a warm cache would keep serving the broken modules.
export const TRANSFORM_CACHE_VERSION = 4;

/**
 * Root directory for vitest-native's on-disk caches. Prefers the project's
 * node_modules/.cache — persistent across runs, per-project, and restorable by
 * standard CI dependency-cache actions (unlike os.tmpdir(), which is ephemeral
 * on CI runners and periodically purged on macOS). Falls back to tmpdir when
 * node_modules is absent or unwritable.
 */
export function cacheRootFor(projectRoot) {
  // The project's own node_modules, else the nearest one above it that holds React
  // Native: a project in a monorepo, or a Vitest project rooted in a subdirectory,
  // often has none of its own — its dependencies are hoisted — and its cache belongs
  // with the install it uses, not with an unrelated node_modules further up.
  const start = path.resolve(projectRoot);
  for (let dir = start; ; dir = path.dirname(dir)) {
    const nm = path.join(dir, "node_modules");
    const owns =
      dir === start
        ? fs.existsSync(nm)
        : fs.existsSync(path.join(nm, "react-native", "package.json"));
    if (owns) {
      try {
        const cache = path.join(nm, ".cache", "vitest-native");
        fs.mkdirSync(cache, { recursive: true });
        return cache;
      } catch {
        // Read-only node_modules (some CI sandboxes) — fall through to tmpdir.
      }
      break;
    }
    if (path.dirname(dir) === dir) break;
  }
  const dir = path.join(os.tmpdir(), "vitest-native-cache");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function ctxFor(projectRoot) {
  const root = canonicalRoot(projectRoot);
  const existing = contexts.get(root);
  if (existing) return existing;
  const req = createRequire(path.join(root, "package.json"));
  let preset;
  let flowEnums;
  let exportNamespaceFrom = null;
  let presetVersion;
  let babelVersion;
  const transformPreset = resolveTransformPreset(root);
  const requiresBabel = () =>
    new VitestNativeError(
      "ENGINE_REQUIRES_BABEL",
      "engine 'native' requires a React Native Babel preset and '@babel/core' in " +
        "your project: '@react-native/babel-preset', or in an Expo project from SDK 56 " +
        "Expo's own (expo/internal/babel-preset). Install them as devDependencies " +
        "(they ship with React Native and Expo projects by default).",
    );
  if (transformPreset === null) throw requiresBabel();
  try {
    // Resolve-only here (cheap); the actual require of @babel/core happens
    // lazily on the first cache miss.
    preset = transformPreset.file;
    req.resolve("@babel/core");
    // Flow enums must be transformed BEFORE @babel/plugin-transform-flow-strip-types
    // sees them, or the declaration is removed as if it were a type annotation. The
    // React Native preset carries both, but in separate `overrides` entries that Babel
    // merges into ONE pass with strip-types first — so `export enum Foo {}` is deleted
    // while the code referencing Foo survives, leaving a module that throws
    // ReferenceError on a path nothing warned about. Measured identical on preset
    // 0.85.3 and 0.86.1, so this is the preset's ordering rather than version skew.
    //
    // Babel applies `plugins` before `presets`, so naming the plugin here runs it first
    // and the enum survives. Resolved from the preset, which depends on it (both
    // babel-preset-expo and the React Native preset do), so no new dependency is
    // required.
    try {
      flowEnums = createRequire(path.join(transformPreset.packageDir, "package.json")).resolve(
        "babel-plugin-transform-flow-enums",
      );
    } catch {
      // A preset layout without it: fall back to the preset's own handling rather than
      // failing the run. Flow enums are rare and only two React Native files use them.
      flowEnums = null;
    }
    // `export * as ns from '…'` (ES2020). Babel's CommonJS transform, which the React
    // Native preset runs, rejects it unless this plugin rewrites it first — so bare
    // React Native's Metro rejects it too, while Expo's Metro accepts it because
    // babel-preset-expo carries the plugin. Applied when the project's toolchain has it,
    // so app source required through Node (`jest.requireActual`, `require('#/…')`)
    // compiles exactly where the project's own bundler would.
    try {
      exportNamespaceFrom = req.resolve("@babel/plugin-transform-export-namespace-from");
    } catch {
      exportNamespaceFrom = null;
    }
    // The preset's name joins its version: the two presets' versions overlap.
    presetVersion = `${transformPreset.name.replace("/", "+")}@${transformPreset.version}`;
    babelVersion = req("@babel/core/package.json").version;
  } catch {
    throw requiresBabel();
  }
  // Both transformer versions key the directory — a preset or Babel upgrade
  // must never serve output produced by the previous version — and so does the
  // Babel environment: the preset's dev-mode JSX transform produces different
  // output (e.g. _jsxFileName injection) under NODE_ENV=development than under
  // test/production.
  const babelEnv = process.env.BABEL_ENV || process.env.NODE_ENV || "none";
  const cacheDir = path.join(
    cacheRootFor(root),
    // The optional plugin changes output, so its presence keys the directory too.
    `transform-${presetVersion}-b${babelVersion}-${babelEnv}-v${TRANSFORM_CACHE_VERSION}${exportNamespaceFrom ? "-ns" : ""}`,
  );
  fs.mkdirSync(cacheDir, { recursive: true });
  const ctx = {
    root,
    // The React Native preset takes engine options babel-preset-expo does not.
    presetOptions:
      transformPreset.name === "@react-native/babel-preset"
        ? { disableStaticViewConfigsCodegen: true }
        : {},
    // Whether the project resolves Expo, which selects jest-expo's Babel caller.
    hasExpo: resolvable(req, "expo/package.json"),
    configHashes: new Map(),
    req,
    preset,
    flowEnums,
    exportNamespaceFrom,
    cacheDir,
    babel: null,
    mem: new Map(),
    writeSeq: 0,
  };
  contexts.set(root, ctx);
  return ctx;
}

// App source Node loads (require(), jest.requireActual, what those load) compiles as
// babel-jest compiles it under Jest: @babel/core's loadPartialConfig decides, per file,
// which configuration applies (babel.config.* in any of Babel's formats, .babelrc*,
// package.json#babel, `only`/`ignore`, `overrides`, env- and caller-dependent function
// configs), and the file compiles with the options it returns (babel-jest 29.7,
// build/index.js:166-170 and 266-276). Macros and module-resolver aliases in the
// project's config would otherwise be missing. Packages keep the React Native preset,
// as does app source in a project with no Babel config of its own.
const NODE_MODULES = /[\\/]node_modules[\\/]/;

/** The caller for Node's require of project source: CommonJS out (babel-caller.mjs). */
function babelJestCaller(ctx, platform) {
  return projectBabelCaller({ hasExpo: ctx.hasExpo, platform, esm: false });
}

/**
 * The project's Babel options for `file`, or null when the React Native preset applies.
 * Called once per file version and platform: transformRN's in-memory cache answers
 * repeats. Measured on bluesky-social/social-app's Expo config: about 0.1 ms per file
 * (p95 0.3 ms), after a first call that loads the config's presets and plugins.
 */
function projectBabelOptions(ctx, file, platform) {
  if (NODE_MODULES.test(file)) return null;
  // In whichever spelling of the root the file is under (root-spelling.mjs), which is
  // also the one Babel gets as its root, so it finds the .babelrc files above the file.
  const babelRoot = rootSpellingOf(ctx.root, file);
  if (babelRoot === null || babelRoot === file) return null;
  let partial;
  try {
    partial = callToolchain({
      kind: "config",
      root: ctx.root,
      babelRoot,
      file,
      caller: babelJestCaller(ctx, platform),
    });
  } catch (err) {
    throw transformFailure(err, file, platform);
  }
  if (partial.kind === "ignored") {
    // babel-jest's assertLoadedBabelConfig (build/index.js:103-113): compiling the file
    // without the configuration that excludes it would run code the project never
    // compiles that way.
    throw new VitestNativeError(
      "BABEL_IGNORES_FILE",
      `Babel ignores ${relativeToRoot(ctx.root, file).split(path.sep).join("/")}: the ` +
        `project's Babel config excludes it through \`ignore\` or \`only\`, so it cannot ` +
        `be compiled for Node's require(). babel-jest fails the same way under Jest. ` +
        `Remove it from the config's \`ignore\`, or add it to \`only\`.`,
    );
  }
  if (partial.kind === "none") return null;
  return {
    babelRoot,
    // babel-jest keys its cache on the loaded options (getCacheKeyFromConfig,
    // build/index.js:135-165): a function config's output can depend on the
    // environment or the caller, which no file's bytes show. The config files' own
    // bytes join it, so an edit to an inline plugin is picked up as well.
    key: [
      partial.options,
      configFileHash(ctx, partial.config),
      configFileHash(ctx, partial.babelrc),
    ].join("\0"),
  };
}

function resolvable(req, request) {
  try {
    req.resolve(request);
    return true;
  } catch {
    return false;
  }
}

function configFileHash(ctx, file) {
  if (!file) return "";
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return "";
  }
  const memo = `${file}\0${st.mtimeMs}\0${st.size}`;
  let hash = ctx.configHashes.get(memo);
  if (hash === undefined) {
    hash = crypto.createHash("sha1").update(fs.readFileSync(file)).digest("hex");
    ctx.configHashes.set(memo, hash);
  }
  return hash;
}

/**
 * The Babel options a file compiles with when no project Babel config applies.
 *
 * Nothing in them reaches the disk-cache key except through the directory name
 * (preset and Babel versions, the Babel env, the optional plugin's presence) and
 * TRANSFORM_CACHE_VERSION. So any edit here that changes what Babel emits has to bump
 * that version: tests/cache-key-ledger.test.ts records a fingerprint of these options
 * per version and fails when they change under the same one.
 */
function packageTransformOptions(ctx, file, platform) {
  return {
    filename: file,
    plugins: [ctx.flowEnums, ctx.exportNamespaceFrom].filter(Boolean),
    // A fresh options object each call, as before Expo's preset was supported:
    // Babel caches a preset's result per options object, so sharing one would
    // change when the preset is instantiated.
    presets: [[ctx.preset, { ...ctx.presetOptions }]],
    babelrc: false,
    configFile: false,
    caller: { name: "metro", bundler: "metro", platform, supportsStaticESM: false },
  };
}

/** packageTransformOptions for a project, resolving its toolchain. Test hook. */
export function transformOptionsFor(projectRoot, file, platform = "ios") {
  return packageTransformOptions(ctxFor(projectRoot), file, platform);
}

/** A project's transform disk-cache directory, once resolved. Test hook. */
export function transformCacheDir(projectRoot) {
  return contexts.get(canonicalRoot(projectRoot))?.cacheDir ?? null;
}

/** The specifier of `require("x")`, or null. */
function requiredSpecifier(node) {
  return node?.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "require" &&
    node.arguments.length === 1 &&
    node.arguments[0].type === "StringLiteral"
    ? node.arguments[0].value
    : null;
}

// Helpers that copy every export of a required module: TypeScript's (`__exportStar`,
// `__export`) and esbuild's (`__reExport`).
const REEXPORT_HELPERS = new Set(["__exportStar", "__export", "__reExport"]);

/**
 * The specifiers a CommonJS module re-exports whole, read from its AST: the forms
 * cjs-module-lexer follows as re-exports.
 *
 * - `module.exports = require("x")`;
 * - a spread in an object assigned to `module.exports`, as in esbuild's
 *   `0 && (module.exports = { ...require("x") })` hint;
 * - TypeScript's `__exportStar(require("x"), exports)` and esbuild's
 *   `__reExport(target, require("x"), module.exports)`;
 * - Babel's `var _x = require("x"); Object.keys(_x).forEach(…)`.
 *
 * Node reads a re-exported file from disk to find its names, past the module loader's
 * hooks, so the names of a file the engine compiles are lost there (compiledReexports
 * in loader.mjs). Returns [] for code that does not parse.
 */
export function cjsReexports(code) {
  if (!/\brequire\s*\(/.test(code)) return [];
  const ctx = anyContext();
  if (!ctx) return [];
  if (!ctx.babel) ctx.babel = ctx.req("@babel/core");
  let ast;
  try {
    ast = ctx.babel.parseSync(code, { babelrc: false, configFile: false, sourceType: "script" });
  } catch {
    return [];
  }
  const found = new Set();
  const required = new Map(); // `var _x = require("x")`: _x → "x"
  const isModuleExports = (node) =>
    node?.type === "MemberExpression" &&
    !node.computed &&
    node.object.type === "Identifier" &&
    node.object.name === "module" &&
    node.property.type === "Identifier" &&
    node.property.name === "exports";
  const visitExpression = (node) => {
    if (!node) return;
    if (node.type === "LogicalExpression" || node.type === "SequenceExpression") {
      for (const part of node.type === "LogicalExpression"
        ? [node.left, node.right]
        : node.expressions)
        visitExpression(part);
      return;
    }
    if (node.type === "AssignmentExpression" && isModuleExports(node.left)) {
      const direct = requiredSpecifier(node.right);
      if (direct) found.add(direct);
      if (node.right.type === "ObjectExpression") {
        for (const property of node.right.properties) {
          const spread =
            property.type === "SpreadElement" ? requiredSpecifier(property.argument) : null;
          if (spread) found.add(spread);
        }
      }
      return;
    }
    if (node.type !== "CallExpression") return;
    if (node.callee.type === "Identifier" && REEXPORT_HELPERS.has(node.callee.name)) {
      for (const argument of node.arguments) {
        const specifier = requiredSpecifier(argument) ?? required.get(argument.name);
        if (specifier) found.add(specifier);
      }
      return;
    }
    // Object.keys(_x).forEach(…)
    const callee = node.callee;
    if (
      callee.type === "MemberExpression" &&
      callee.property.type === "Identifier" &&
      callee.property.name === "forEach" &&
      callee.object.type === "CallExpression" &&
      callee.object.callee.type === "MemberExpression" &&
      callee.object.callee.object.type === "Identifier" &&
      callee.object.callee.object.name === "Object" &&
      callee.object.callee.property.name === "keys" &&
      callee.object.arguments[0]?.type === "Identifier"
    ) {
      const specifier = required.get(callee.object.arguments[0].name);
      if (specifier) found.add(specifier);
    }
  };
  for (const statement of ast.program.body) {
    if (statement.type === "VariableDeclaration") {
      for (const declaration of statement.declarations) {
        const specifier = requiredSpecifier(declaration.init);
        if (specifier && declaration.id.type === "Identifier") {
          required.set(declaration.id.name, specifier);
        }
      }
    } else if (statement.type === "ExpressionStatement") {
      visitExpression(statement.expression);
    }
  }
  return [...found];
}

/** Returns true if the source contains RN Flow syntax that must be transformed. */
/** A valid identifier, so a name can appear in the shorthand export hint. */
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

let fallbackBabel;

/**
 * A @babel/core to parse with: a project context's on this thread, else the project's
 * (from the run's context), else the one this package resolves. Null when none resolves.
 * Parse-only, so any version serves.
 */
function parsingBabel() {
  const ctx = anyContext();
  if (ctx) {
    if (!ctx.babel) ctx.babel = ctx.req("@babel/core");
    return ctx.babel;
  }
  if (fallbackBabel === undefined) {
    const root = projectContext()?.projectRoot;
    const reqs = [
      ...(root ? [createRequire(path.join(root, "package.json"))] : []),
      createRequire(import.meta.url),
    ];
    const req = reqs.find((r) => resolvable(r, "@babel/core"));
    fallbackBabel = req ? req("@babel/core") : null;
  }
  return fallbackBabel;
}

/**
 * The Babel AST of `code` read as an ES module, or null: no @babel/core resolves
 * (parsingBabel), or the code does not parse. `file`'s extension picks TypeScript or
 * Flow syntax. Parse-only, so any project's @babel/core serves, as for cjsExportNames.
 * For naming a failure (explain.mjs), which runs only after a load has failed.
 */
export function moduleAst(code, file) {
  const babel = parsingBabel();
  if (babel === null) return null;
  const typescript = /\.[cm]?tsx?$/.test(file);
  const plugins = typescript
    ? ["typescript", ...(file.endsWith("x") ? ["jsx"] : [])]
    : ["jsx", "flow"];
  try {
    return babel.parseSync(code, {
      babelrc: false,
      configFile: false,
      sourceType: "module",
      parserOpts: { plugins },
    });
  } catch {
    return null; // Not parseable: no evidence, so the failure keeps Node's own error.
  }
}

/**
 * Named exports of already-transformed CommonJS code, read from its AST.
 *
 * Node decides a CommonJS module's named exports with cjs-module-lexer, which reads
 * the source statically and stops at shapes it cannot follow. `module.exports = {
 * A() {}, b: () => 1 }` — ordinary hand-written CommonJS, and common across the React
 * Native ecosystem — yields `["A", "default", "module.exports"]`: `b` is missing, and
 * a name that is not an export appears. That is plain Node behaviour, reproducible
 * with no plugin involved.
 *
 * Reading it properly is possible here because the input is the transform's own
 * output rather than arbitrary source. Names are used only to emit a dead `0 && (module.exports = {…})`
 * hint, which is the form the lexer does understand.
 *
 * Returns an empty array when the shape is not statically knowable (`module.exports =
 * someValue`), which leaves Node's own detection in charge — no worse than before.
 */
export function cjsExportNames(code) {
  // Parse-only, so any project's @babel/core serves: the input is this module's
  // own transformed output, and parsing is toolchain-neutral across the versions
  // in play. Callers have no project root of their own to hand over.
  //
  // On this thread, unlike compiling (see "Where Babel runs"): it runs on warm runs
  // too, for every compiled module an import reaches, and a thread started for it
  // would be paid where no file needs compiling. Parsing loads @babel/core and its
  // parser, not the modules a transform loads lazily, and anything a test global's
  // getter needs compiled while they load is compiled on Babel's own thread.
  const ctx = anyContext();
  if (!ctx) return [];
  if (!ctx.babel) ctx.babel = ctx.req("@babel/core");
  let ast;
  try {
    ast = ctx.babel.parseSync(code, { babelrc: false, configFile: false, sourceType: "script" });
  } catch {
    return [];
  }
  const names = new Set();
  const isExportsTarget = (node, wantMember) => {
    if (!node) return false;
    if (node.type === "Identifier") return !wantMember && node.name === "exports";
    if (node.type !== "MemberExpression" || node.computed) return false;
    return (
      node.object.type === "Identifier" &&
      node.object.name === "module" &&
      node.property.type === "Identifier" &&
      node.property.name === "exports"
    );
  };
  for (const statement of ast.program.body) {
    if (statement.type !== "ExpressionStatement") continue;
    let expression = statement.expression;
    // esbuild's dead hint for Node, `0 && (module.exports = { a, b })`, is the one place
    // its CommonJS output names its exports: they are otherwise getters set up through
    // `__export(target, { a: () => a })` and `module.exports = __toCommonJS(target)`.
    if (
      expression.type === "LogicalExpression" &&
      expression.operator === "&&" &&
      expression.right.type === "AssignmentExpression"
    ) {
      expression = expression.right;
    }
    if (expression.type !== "AssignmentExpression" || expression.operator !== "=") continue;
    const target = expression.left;
    // `module.exports = { … }` / `exports = { … }` — take the literal's own keys.
    if (isExportsTarget(target, true) || isExportsTarget(target, false)) {
      if (expression.right.type !== "ObjectExpression") continue;
      for (const property of expression.right.properties) {
        if (property.type === "SpreadElement" || property.computed) continue;
        const key = property.key;
        if (key.type === "Identifier") names.add(key.name);
        else if (key.type === "StringLiteral" && IDENTIFIER.test(key.value)) names.add(key.value);
      }
      continue;
    }
    // `exports.foo = …` / `module.exports.foo = …` — the lexer handles these, but
    // a module can mix both forms and the object-literal branch would miss them.
    if (target.type === "MemberExpression" && !target.computed) {
      const owner = target.object;
      if (
        (owner.type === "Identifier" && owner.name === "exports") ||
        isExportsTarget(owner, true)
      ) {
        if (target.property.type === "Identifier") names.add(target.property.name);
      }
    }
  }
  names.delete("default");
  names.delete("__esModule");
  return [...names].filter((name) => IDENTIFIER.test(name));
}

export function isFlow(src) {
  return /@flow|import typeof|\bcomponent\s+\w/.test(src);
}

/**
 * Does this file need compiling, or can Node run it as published?
 *
 * The engine used to answer this by NAME: a package was compiled because detection or
 * a closure walk selected it. That guess was wrong far more often than it was right,
 * and every way of being wrong looked the same — a parse error deep inside a package
 * the project never mentioned. `@babel/runtime`, Metro's `lru-cache` chain and a
 * pure-ESM validator all arrived that way, and each was answered with another name to
 * exclude.
 *
 * The file itself answers precisely. If V8 can parse it, Node can run it, so compiling
 * is optional; if V8 cannot, Node cannot, so compiling is required. That is not a
 * heuristic — it is the same question Node is about to ask.
 *
 * Measured on a 41 KB file: the check costs 0.02 ms against 91 ms for the transform it
 * avoids. That is NOT a speed win in practice and should not be sold as one — on this
 * repository's own native suite, cold cache, it measured 7.68 s against 7.35 s without
 * the check, because React Native's own sources need compiling either way (440 of 450
 * fail to parse) and the check adds a parse to each. The win is that a package Node can
 * already run is never handed to Babel, whatever selected it.
 *
 * What is lost by skipping is downleveling for Hermes — `const` to `var`, destructuring
 * lowered. Verified against React Native's own sources and the installed ecosystem:
 * that is all the preset does to a file V8 accepts. It is behaviour-preserving on
 * Node, and if anything closer to what the package published. `__DEV__` is left
 * standing and top-level requires are not inlined, so neither observable transform
 * applies here.
 *
 * SCRIPT GOAL ONLY. A `type: module` package is still compiled as before: the loader
 * hands those to Node as CommonJS today, and changing that is an interop question
 * about named exports and live bindings that this check does not answer.
 */
const TYPESCRIPT_FILE = /\.[cm]?tsx?$/;

export function needsTransform(file, src) {
  if (file.endsWith(".mjs") || moduleGoal(file)) return true; // Not this check's business.
  // Node refuses TypeScript under node_modules by extension, whatever the content
  // ("Stripping types is currently unsupported for files under node_modules"). Expo
  // packages publish their TypeScript source (expo-modules-core's `main` is
  // src/index.ts), and a file with no type syntax — its src/polyfill/index.ts is a
  // bare `// noop` — parses as a script, so the check below would hand it to Node.
  if (TYPESCRIPT_FILE.test(file)) return true;
  try {
    // Parsed for the verdict only; the compiled script is never run.
    const parsed = new vm.Script(src, { filename: file });
    return parsed === undefined;
  } catch {
    return true;
  }
}

/** Is this file an ES module to Node: `.mjs`/`.mts`, or `type: module` and not `.cjs`/`.cts`? */
function isModuleGoal(file) {
  if (/\.m[jt]s$/.test(file)) return true;
  if (/\.c[jt]s$/.test(file)) return false;
  return moduleGoal(file);
}

// The default-import interop for ES modules compiled to CommonJS: esm-interop.mjs.
export { ESM_EXPORTS_MARK, ESM_INTEROP_RUNTIME };

/** Is this file's nearest package.json `type: module`? Cached per directory. */
const goalCache = new Map();
function moduleGoal(file) {
  if (file.endsWith(".cjs")) return false;
  let dir = path.dirname(file);
  const seen = [];
  for (;;) {
    const cached = goalCache.get(dir);
    if (cached !== undefined) {
      for (const d of seen) goalCache.set(d, cached);
      return cached;
    }
    seen.push(dir);
    let verdict;
    try {
      verdict =
        JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")).type === "module";
    } catch {
      verdict = undefined;
    }
    if (verdict !== undefined) {
      for (const d of seen) goalCache.set(d, verdict);
      return verdict;
    }
    const parent = path.dirname(dir);
    if (parent === dir) {
      for (const d of seen) goalCache.set(d, false);
      return false;
    }
    dir = parent;
  }
}

// Where Babel runs.
//
// Babel compiles on a worker thread of its own (babel-worker.mjs), never on the thread
// that runs the tests, for the reason Jest's transformer is safe: under Jest, test code
// runs in a vm context, so whatever it installs on its globals never reaches Babel.
// Here test code and the engine share one realm, and Babel loads its own modules
// lazily, part of them during its first transform: @babel/traverse, @babel/generator
// and its source-map codec, and the preset's plugins. Those modules read globals as they
// initialise (@jridgewell/sourcemap-codec reads `TextDecoder`), and by then the realm
// holds what the tests installed. Any getter there whose first read requires a file the
// engine compiles is enough. Expo SDK 57's runtime, installed at setup as jest-expo does,
// is one: it replaces `TextDecoder` with a getter that requires
// expo/src/winter/TextDecoder.ts (SDK 58 no longer replaces `TextDecoder`). On a warm
// cache Babel first loads at the first miss, after that runtime, so the getter ran
// inside Babel's own loading, its require came back to the engine's hook, and the file
// was compiled by the half-loaded Babel: helper-replace-supers read `visitors`
// from a @babel/traverse still loading, and the run failed with "Cannot read
// properties of undefined (reading 'environmentVisitor')", blamed on whichever file
// had missed the cache. It happens only when the getter is still pending when Babel
// first loads, so it came and went with the state of the cache.
//
// On its own thread Babel sees Node's globals, whatever the test files install, and
// loads its presets and plugins as published, as under Jest, whose transformer is never
// transformed. That used to need a guard here: Babel's requires passed through the
// engine's CommonJS hook, which skipped compiling while a transform was running (#296)
// and so could not tell Babel's own requires from a test global's.
//
// The registry compiler's child process runs no test code, so Babel runs there on its
// one thread (compileOnThisThread). A thread that dies never leaves its caller waiting:
// one that exits or throws says so at once, and a deadline catches one V8 stopped for
// running out of heap (TOOLCHAIN_DEADLINE_MS).
//
// Rejected:
// - Loading Babel and the preset before Expo's runtime (or anything else) is
//   installed: about 130 ms (require 30 ms, first transform 100 ms, measured on an
//   Expo app) in every isolated worker, on every run, warm or not. And it only
//   covers what is installed after the engine's setup.
// - Refusing a nested transform (a counter, failing with a clear message): the
//   require inside the getter is synchronous and cannot wait, so the failure only gets
//   a better name and the run still fails.
// - Reading `TextDecoder` and the like from Node for the toolchain: it would mean
//   patching what Babel's dependencies read, one global at a time.
//
// The thread costs about 15 ms to start, once per thread and only at the first miss
// or project-config lookup, and about 0.02 ms per request. A warm run starts none.
// The thread shares process.env (SHARE_ENV), so a configuration reading the
// environment sees what it saw before. It is started with no execArgv: nothing of the
// engine (hooks, conditions, loaders) loads there.
const BABEL_WORKER = new URL("./babel-worker.mjs", import.meta.url);

/** The signal's value once Babel's thread has ended (see `toolchain` below). */
const ENDED = -1;

// The thread runs this first, and loads babel-worker.mjs from it. The caller is blocked
// until it is answered, and events (the worker's "error") cannot reach it there, so the
// thread must say when it ends before anything that could fail to load: this registers
// the handler that says so, then imports the worker file, and reports the error if that
// fails. A worker file that is missing (a broken install), does not parse or throws as
// it loads then fails its first request at once, with its own error; started from the
// file itself, such a thread ran nothing, and the caller waited out the deadline. Inline,
// so the part that reports a failure to load cannot itself be missing.
const TOOLCHAIN_BOOTSTRAP = `
const { workerData } = require("node:worker_threads");
const { port, signal, workerUrl } = workerData;
process.on("exit", () => {
  Atomics.store(signal, 0, ${ENDED});
  Atomics.notify(signal, 0);
});
import(workerUrl).catch((err) => {
  port.postMessage({ startupError: {
    name: err?.name ?? "Error",
    message: err?.message ?? String(err),
    code: err?.code,
    stack: err?.stack,
  } });
  process.exit(1);
});
`;

/**
 * How long a request may go unanswered before Babel's thread is presumed lost and
 * stopped. A thread that ends normally, or throws, says so at once (TOOLCHAIN_BOOTSTRAP);
 * one V8 stops for running out of heap runs no handler, and only this ends the wait.
 *
 * A transform grows with its input: TypeScript's own 9.1 MB typescript.js took 5-6 s
 * alone and 86-95 s with 20 compiling at once, which a flat minute failed as if Babel
 * had run out of memory, where compiling on the test thread had only been slow. So a
 * transform gets the base plus TOOLCHAIN_DEADLINE_MS_PER_MB for each MB of source (that
 * file: 197 s); a config lookup, which reads no source, gets the base.
 */
const TOOLCHAIN_DEADLINE_MS = 60_000;
const TOOLCHAIN_DEADLINE_MS_PER_MB = 15_000;
const MB = 1024 * 1024;

/** The deadline for one request: the base, plus time for each MB of source it carries. */
export function toolchainDeadlineMs(request, baseMs = TOOLCHAIN_DEADLINE_MS) {
  const bytes = typeof request.src === "string" ? request.src.length : 0;
  return baseMs + Math.ceil((bytes / MB) * TOOLCHAIN_DEADLINE_MS_PER_MB);
}

// Captured as this module loads: the call below runs while test code is on the stack,
// and a test that stubs one of these (or fakes the clock) must not stop compiling.
const atomicsLoad = Atomics.load;
const atomicsWait = Atomics.wait;
const SharedArrayBufferCtor = SharedArrayBuffer;
const Int32ArrayCtor = Int32Array;
const now = performance.now.bind(performance);

// The signal, one Int32 that only Babel's thread writes: the id of the last request it
// answered, or ENDED once the thread has ended. Each request carries a new id, and its
// answer carries it back. An answer, a store or a wake-up for an earlier request (one
// the thread is late with) is then never taken for the current one's.
const MAX_ID = 0x7fffffff;
let toolchain = null;
// Internal: the deadline, its clock, the worker file and its resource limits, for tests
// that end a thread on purpose (_setToolchainOptions).
let toolchainOptions = {};
// The registry compiler's child process runs no test code, so Babel runs there on the
// one thread, as before: that process's heap bound and its out-of-memory retry
// (bounded-process.mjs) apply to Babel too.
let onThisThread = false;

/** Run Babel on this thread: for a process that runs no test code (registry-compiler.mjs). */
export function compileOnThisThread() {
  onThisThread = true;
}

/**
 * Internal test seam: `{ deadlineMs, workerUrl, resourceLimits, now }` (deadlineMs replaces
 * the base, and source still adds to it; `now` replaces the clock the deadline is read
 * on, so a test can order the deadline after an event instead of racing elapsed time);
 * stops the current thread.
 */
export function _setToolchainOptions(options = {}) {
  toolchain?.worker.terminate();
  toolchain = null;
  toolchainOptions = options;
}

// Sized explicitly. Left to its default, a worker started in a process whose old space
// is capped small collects its young generation so often that compiling React Native's
// 412 files takes about twice the CPU: 7.8-9.7 s against 3.6-6.1 s with this setting,
// at --max-old-space-size=96 and 128. At 256 MB, 1024 MB and uncapped the two measured
// the same. The engine's own capped process (the registry compiler) no longer starts
// this thread, but a test process run with a small heap cap still would. The old space
// keeps the process's cap.
const YOUNG_GENERATION = { maxYoungGenerationSizeMb: 32 };

function startToolchain() {
  const { port1, port2 } = new MessageChannel();
  const signal = new Int32ArrayCtor(new SharedArrayBufferCtor(4));
  const workerUrl = String(toolchainOptions.workerUrl ?? BABEL_WORKER);
  const worker = new Worker(TOOLCHAIN_BOOTSTRAP, {
    eval: true,
    // Node's compile cache as the calling thread has it (vitest-native leaves it off; it is
    // on when the developer sets NODE_COMPILE_CACHE or other code calls
    // module.enableCompileCache), so Babel loads from it too.
    workerData: {
      port: port2,
      signal,
      workerUrl,
      compileCache: nodeModule.getCompileCacheDir?.(),
    },
    transferList: [port2],
    execArgv: [],
    env: SHARE_ENV,
    // The hot runtime's heap-based recycling (hotRuntime.memoryLimit) reads the test
    // worker's own heap, which no longer holds Babel: this thread's heap is its own
    // isolate's and is not counted. Babel's heap is bounded by what it compiles, and the
    // thread ends with the test worker that started it.
    resourceLimits: { ...YOUNG_GENERATION, ...toolchainOptions.resourceLimits },
  });
  // The caller already failed the transform when it was not answered; this is the
  // thread's own account (out of memory, a throw after it loaded), printed beside it
  // rather than left as an unhandled error event in the test worker.
  worker.on("error", (err) => {
    process.stderr.write(`[vitest-native] Babel's thread: ${err?.stack ?? err}\n`);
  });
  // Neither keeps the test thread alive: answers are read synchronously.
  worker.unref();
  port1.unref();
  return { port: port1, signal, worker, workerUrl, lastId: 0 };
}

const ERROR_TYPES = { SyntaxError, TypeError, RangeError, ReferenceError };

/** Babel's thread is gone: its own failure, not the file's. transformRN names the file. */
function toolchainLost(detail, cause) {
  const err = new VitestNativeError("TRANSFORM_FAILED", detail, { cause });
  Object.defineProperty(err, "toolchainLost", { value: detail });
  return err;
}

/** An error Babel's thread sent as `{ name, message, code, stack }`, rebuilt here. */
function threadError({ name, message, code, stack }) {
  const err = new (ERROR_TYPES[name] ?? Error)(message);
  err.name = name;
  if (code !== undefined) err.code = code;
  if (stack) err.stack = stack;
  return err;
}

/** A file URL as a path, where it is one. */
function displayUrl(url) {
  try {
    return fileURLToPath(url);
  } catch {
    return url;
  }
}

/** One request to Babel, answered synchronously. */
function callToolchain(request) {
  if (onThisThread) return handleToolchainRequest(request);
  if (toolchain === null || atomicsLoad(toolchain.signal, 0) === ENDED) {
    toolchain = startToolchain();
  }
  const { port, signal, worker, workerUrl } = toolchain;
  const id = (toolchain.lastId = toolchain.lastId === MAX_ID ? 1 : toolchain.lastId + 1);
  const deadlineMs = toolchainDeadlineMs(request, toolchainOptions.deadlineMs);
  const clock = toolchainOptions.now ?? now;
  port.postMessage({ id, request });
  const deadline = clock() + deadlineMs;
  // Only the signal ends the wait: this request's id (answered) or ENDED. A wake-up
  // alone says nothing. The thread stores, then wakes; if it is descheduled between the
  // two, the caller can see the store and go on, and the late wake-up lands on its wait
  // for its NEXT request (#466). A late store does the same: a caller whose deadline
  // passed after the thread posted its answer, but before it stored, takes the answer
  // from the port, and the store then lands while the next request is outstanding
  // (#467). Neither carries the next request's id. The wait is on the value last seen,
  // so a store that lands before it begins ends it at once.
  for (;;) {
    const seen = atomicsLoad(signal, 0);
    if (seen === id || seen === ENDED) break;
    const left = deadline - clock();
    if (left <= 0) break;
    atomicsWait(signal, 0, seen, Math.min(left, 1000));
  }
  // The thread posts its answer before it stores, so an answered request's reply is on
  // the port. Anything before it answered an earlier request whose caller gave up on it.
  let reply;
  let startupError;
  for (let next = receiveMessageOnPort(port); next; next = receiveMessageOnPort(port)) {
    if (next.message.id === id) {
      reply = next.message;
      break;
    }
    startupError ??= next.message.startupError;
  }
  if (reply === undefined) {
    const ended = atomicsLoad(signal, 0) === ENDED;
    toolchain = null;
    if (startupError) {
      const cause = threadError(startupError);
      throw toolchainLost(
        `Babel's thread could not load ${displayUrl(workerUrl)}: ` +
          `${startupError.name}: ${startupError.message}`,
        cause,
      );
    }
    if (!ended) {
      worker.terminate();
      const size =
        typeof request.src === "string"
          ? ` compiling ${(request.src.length / MB).toFixed(1)} MB of source`
          : "";
      throw toolchainLost(
        `Babel's thread has not answered in ${Math.round(deadlineMs / 1000)} s${size}, and ` +
          `was stopped. Either the file is very large for a machine this busy, or Babel ` +
          `ran out of memory, which V8 ends without running the thread's exit handlers. ` +
          `For memory, give Node more heap (--max-old-space-size): the thread's heap ` +
          `follows the process's.`,
      );
    }
    throw toolchainLost(
      "Babel's thread ended before it answered: something it ran ended it (a " +
        "`process.exit()` in a Babel config, preset or plugin), or it crashed. Its own " +
        'error, if it has one, is printed as "Babel\'s thread:".',
    );
  }
  if (reply.error) throw threadError(reply.error);
  return reply.ok;
}

/** A transform failure, named for the file: Babel's own, or its thread's. */
function transformFailure(err, file, platform) {
  // Already names the file and the fix; Babel prefixed its own copy of the path.
  if (err?.code === "IMPORT_META_IN_NODE_OWNED") {
    const message = String(err.message);
    return new VitestNativeError(
      err.code,
      message.slice(Math.max(0, message.indexOf("[vitest-native]"))),
    );
  }
  if (err?.toolchainLost) {
    return new VitestNativeError(
      "TRANSFORM_FAILED",
      `Could not transform ${file} for platform '${platform}'. ${err.toolchainLost}`,
      { cause: err },
    );
  }
  return decorateTransformError(err, file, platform);
}

/** Transform an RN source file to runnable CJS. Cached in-memory + on disk. */

// Source maps for the source a project owns, while coverage is on.
//
// Code Node compiles runs as Babel's output, not as the file on disk, so a coverage
// report needs a map from one to the other: V8 counts executions at offsets in the
// code it ran. Without one, @vitest/coverage-v8 could only re-read the original
// TypeScript and failed to parse it ("Failed to parse … Excluding it from coverage").
// The provider this engine installs for coverage (coverage-v8.mjs) reads the map back
// from this output, which is what the test worker ran.
//
// Inline, at the end of the output: the code above the comment is byte-for-byte what it
// was, so no offset V8 counts moves. Only for files outside node_modules:
// @vitest/coverage-v8 drops every script under node_modules before it reads a map (as
// Jest's coveragePathIgnorePatterns does by default). A workspace package is reached
// through its real path (Node resolves symlinks), so it is mapped too. And only while
// coverage is on: the plugin says so in the project context (`sourceMaps`) for the test
// workers, and the provider calls enableSourceMaps() in the main process. A map costs
// about half again Babel's time and several times the output's size, which a run
// without coverage would pay for nothing.
const SOURCE_MAP_TOKEN = "inline-source-map-1";
let sourceMapsEnabled = false;

/** The main process's coverage provider compiles for the report as the workers did. */
export function enableSourceMaps() {
  sourceMapsEnabled = true;
}

/** Does `file`'s compiled output carry an inline source map? */
export function carriesSourceMap(file) {
  return (sourceMapsEnabled || projectContext()?.sourceMaps === true) && !NODE_MODULES.test(file);
}

/**
 * The compiled output transformRN already holds for `file` as it is on disk now
 * (same size and mtime), or undefined. For a caller that must read the source to
 * decide whether to compile at all (isFlow, needsTransform): a file it compiled before
 * is answered without that read.
 */
export function heldTransform(file, projectRoot, platform = "ios") {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return undefined;
  }
  return ctxFor(projectRoot).mem.get(memoryKey(platform, file, st));
}

/** transformRN's in-memory key, shared with heldTransform so the two cannot differ. */
function memoryKey(platform, file, st) {
  return `${platform}\0${file}\0${st.mtimeMs}\0${st.size}`;
}

export function transformRN(file, src, projectRoot, platform = "ios") {
  const ctx = ctxFor(projectRoot);
  // The in-memory key uses mtime+size (one statSync) so the hot path skips
  // hashing; the DISK key hashes the actual content, so entries stay valid
  // across fresh installs, Docker mtime normalization, and CI cache restores —
  // and a same-path file with different content can never produce a wrong hit.
  // The FILENAME is part of the key because Babel's output depends on it: the
  // preset embeds the absolute path (_jsxFileName) in transformed JSX, so two
  // identical sources at different paths must not share an entry.
  const st = fs.statSync(file);
  const memKey = memoryKey(platform, file, st);
  const memHit = ctx.mem.get(memKey);
  if (memHit !== undefined) return memHit;
  // A caller that has not read the file yet passes no source, and pays for the read
  // only here, on a miss. The hot runtime re-loads a library a test file used on every
  // file, so its sources would otherwise be read again each time just to find this hit.
  if (src === undefined) src = fs.readFileSync(file, "utf8");

  // App source under a project Babel config compiles with it (projectBabelOptions),
  // and the options it loaded key the output.
  const projectConfig = projectBabelOptions(ctx, file, platform);
  // An ES module to Node gets the default-import interop described at esmImportInterop
  // (esm-interop.mjs).
  // App source under its own Babel config is left to that config, as babel-jest leaves it.
  const esm = projectConfig === null && isModuleGoal(file);
  const hash = crypto
    .createHash("sha1")
    .update(platform)
    .update("\0")
    .update(file)
    .update("\0")
    .update(src);
  if (projectConfig) hash.update("\0babel-config\0").update(projectConfig.key);
  // The goal comes from the nearest package.json, not from the file's bytes, so it keys
  // the entry: a package changing its `type` must not be served output compiled for the
  // other goal. Only ESM-goal entries change key, and their previous output is exactly
  // what this fixes, so TRANSFORM_CACHE_VERSION is not bumped: script-goal entries,
  // React Native's own sources and the precompiled registry (keyed on that version)
  // are byte-for-byte unchanged and stay warm. Output does not depend on any OTHER
  // package — the interop is decided at run time — so nothing else needs keying. The
  // token names the helpers' revision, so output from an earlier revision is not reused.
  if (esm) hash.update(`\0esm-goal\0${ESM_INTEROP_RUNTIME}`);
  // Source outside node_modules carries an inline source map (see SOURCE_MAP_TOKEN), so its
  // entries are keyed apart from the map-less output an earlier version cached for it.
  // React Native's sources and every other package keep their keys and stay warm.
  const sourceMap = carriesSourceMap(file);
  if (sourceMap) hash.update(`\0${SOURCE_MAP_TOKEN}`);
  // `import.meta` gets its CommonJS value, or fails by name (importMetaToCommonJS in
  // babel-toolchain.mjs). Decided on the source text first, so a file without it costs
  // one regular-expression scan and no Babel work. Only these files' output changes, so
  // only their key does, as for the ESM goal above: TRANSFORM_CACHE_VERSION, and with it
  // every other entry and the precompiled registry, stays as it was.
  const importMeta = mentionsImportMeta(src);
  if (importMeta) hash.update(`\0${IMPORT_META_LOWERING}`);
  const key = hash.digest("hex");
  const cachePath = path.join(ctx.cacheDir, key + ".js");
  try {
    const cached = fs.readFileSync(cachePath, "utf8");
    ctx.mem.set(memKey, cached);
    return cached;
  } catch {}

  let out;
  try {
    out = callToolchain(
      projectConfig
        ? {
            kind: "transform",
            root: ctx.root,
            babelRoot: projectConfig.babelRoot,
            file,
            src,
            project: true,
            sourceMap,
            importMeta,
            caller: babelJestCaller(ctx, platform),
          }
        : {
            kind: "transform",
            root: ctx.root,
            src,
            // Added on Babel's side: a plugin is a function, which does not cross threads.
            esmInterop: esm,
            importMeta,
            // The inline source map is keyed by its own token (SOURCE_MAP_TOKEN), not by
            // TRANSFORM_CACHE_VERSION, so it is added here rather than to the options the
            // cache-key ledger fingerprints.
            options: sourceMap
              ? { ...packageTransformOptions(ctx, file, platform), sourceMaps: "inline" }
              : packageTransformOptions(ctx, file, platform),
          },
    ).code;
  } catch (err) {
    // Decorate here, at the single choke point, so every caller — the ESM
    // loader, the CJS require hook, requireActual's .ts handlers — surfaces
    // the file, platform, and owning package instead of a bare Babel stack.
    throw transformFailure(err, file, platform);
  }
  // Atomic write: multiple worker threads may transform the same RN file
  // concurrently on a cold cache. Write to a unique temp file then rename
  // (atomic on POSIX same-dir) so a concurrent reader never sees a partial file.
  const tmp = `${cachePath}.${process.pid}.${ctx.writeSeq++}.tmp`;
  try {
    fs.writeFileSync(tmp, out);
    fs.renameSync(tmp, cachePath);
  } catch {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {}
  }
  ctx.mem.set(memKey, out);
  return out;
}
