import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { dependencyFingerprint } from "../fs-module-cache.js";
import { babelParser, isPlainJavaScript, type Parse } from "./plain-javascript.js";
import { AUTO_DETECT_PRESETS } from "../preset-map.js";
import { containsPath, dependencyDirOf, type PackageDirOf } from "./match.mjs";
import { relativeToRoot } from "./root-spelling.mjs";
import { mainFieldFile } from "./shared-resolver.mjs";
import { REACT_DEDUPE } from "./react-dedupe.mjs";

/** A path inside a node_modules directory: an installed package's, not a workspace member's. */
const NODE_MODULES_DIR = /[\\/]node_modules[\\/]/;

/**
 * Packages that must never be auto-inlined even though they depend on React
 * Native. The test library and the renderers underneath it are infrastructure the
 * engine itself wires up; pulling a second copy of them into the module graph has
 * corrupted rendering before, in ways that surface as unrelated act() and
 * host-component failures.
 *
 * This list is one clause of the ownership rule; the whole of it is written down in
 * the header of native/apply.ts, which is the file to read before changing what ends
 * up in either graph.
 */
const NEVER_INLINE = new Set([
  "@testing-library/react-native",
  "react-test-renderer",
  "test-renderer",
  "react-native",
  // React itself, for the same reason and by the same list the engine dedupes on
  // (see `resolve.dedupe` in native/apply.ts). It is reachable: a detected package
  // declaring `react` as a runtime dependency — rather than the peer dependency it
  // should be — pulls it into the closure walk, and React is then externalized and
  // Babel-compiled as though it were untranspiled React Native source. That is
  // measurably harmless today, because Vitest externalizes the renderer stack
  // alongside it and the instance stays single, but it makes the engine's most
  // duplication-sensitive package depend on a heuristic rather than on the rule
  // stated here.
  ...REACT_DEDUPE,
]);

/** Does this manifest offer a React Native build, by legacy field or export condition? */
function hasReactNativeBuild(manifest: Record<string, unknown>): boolean {
  if (typeof manifest["react-native"] === "string") return true;
  const seen = new Set<unknown>();
  const search = (node: unknown): boolean => {
    if (!node || typeof node !== "object" || seen.has(node)) return false;
    seen.add(node);
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "react-native") return true;
      if (search(value)) return true;
    }
    return false;
  };
  return search(manifest.exports);
}

/**
 * A package that ships ES modules and nothing React Native.
 *
 * The closure walk is a guess: a detected package's dependencies MIGHT be untranspiled
 * React Native source, because the ecosystem publishes that way and the dependency's
 * own manifest cannot say so. `"type": "module"` is the manifest saying the opposite —
 * this is runnable ES modules — and with no React Native build anywhere in it, there is
 * nothing for the preset to do. Compiling it anyway rewrites a package that publishes
 * ESM into CommonJS and hands it to Node under that format, which is how a dependency
 * reached this way (`zod`) failed to parse and took fourteen test files down with it.
 *
 * A genuine React Native library is unaffected: declaring `react-native` by field or
 * export condition keeps it in the closure however it publishes.
 *
 * Only closure MEMBERS are judged this way. A package detected on its own manifest, or
 * named in `transform: [...]`, was asked for explicitly and is still compiled.
 */
function publishesOnlyEsm(manifest: Record<string, unknown>): boolean {
  return manifest.type === "module" && !hasReactNativeBuild(manifest);
}

/**
 * Extensions of a `react-native` field's file that plain JavaScript must parse.
 * TypeScript is not among them: the require hooks load it as it is.
 */
const PLAIN_SOURCE = [".js", ".jsx", ".mjs", ".cjs"];

// A module specifier in a require, a dynamic import, a static import or an export-from
// (minified forms included: `import"x"`, `from'x'`). Type-only imports are removed first.
const SPECIFIER = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bfrom\s*|\bimport\s*)["']([^"'\n]+)["']/g;
const COMMENT = /\/\*[\s\S]*?\*\/|(^|[^:"'`\\])\/\/[^\n]*/g;
const TYPE_ONLY = /\b(?:import|export)\s+type\b[^;]*?\bfrom\s*["'][^"']+["']/g;
const RUNTIME_EXTENSIONS = [
  ".native.js",
  ".ios.js",
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".native.ts",
  ".ios.ts",
  ".ts",
  ".native.tsx",
  ".ios.tsx",
  ".tsx",
];
export const MAX_RUNTIME_FILES = 5000;
const LOGICAL_ASSIGNMENT = new Set(["??=", "||=", "&&="]);
// A bare package specifier (not a path, a URL, a builtin or a template's `${…}`).
const PACKAGE_SPECIFIER = /^(?:@[\w.-]+\/)?[\w][\w.-]*(?:\/|$)/;
const runtimeMemo = new Map<string, Set<string>>();
/** Installed manifests by directory, per detection, like runtimeMemo. */
const manifestMemo = new Map<string, Record<string, unknown> | null>();
/**
 * The call forms that load a module by name wherever they appear in a test or setup file:
 * `jest.requireActual`, `vi.importActual` and their `*Mock` forms. A globals-mode test can
 * load a package through one of them and import nothing.
 */
const MOCK_LOAD =
  /\.(?:requireActual|importActual|requireMock|importMock)\s*\(\s*["']([^"'\n]+)["']/g;

/**
 * A TypeScript source's extensions for a JavaScript one: a TypeScript library imports its
 * own `./thing.js` (NodeNext, as TypeScript requires) where only `./thing.ts` exists in
 * source, and Expo's packages publish that source.
 */
const TS_FOR_JS: Record<string, string[]> = {
  ".js": [".ts", ".tsx"],
  ".jsx": [".tsx"],
  ".mjs": [".mts"],
  ".cjs": [".cts"],
};

/** The file a relative specifier names from `fromDir`, as Metro and Node find it, or null. */
function runtimeFile(base: string): string | null {
  const isFile = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
  if (isFile(base)) return base;
  const jsExt = path.extname(base);
  for (const ts of TS_FOR_JS[jsExt] ?? []) {
    const source = base.slice(0, -jsExt.length) + ts;
    if (isFile(source)) return source;
  }
  for (const ext of RUNTIME_EXTENSIONS) if (isFile(base + ext)) return base + ext;
  for (const ext of RUNTIME_EXTENSIONS) {
    const index = path.join(base, `index${ext}`);
    if (isFile(index)) return index;
  }
  return null;
}

/** Every string target of a manifest's `exports` root (all conditions), or none. */
function exportTargets(exportsField: unknown): string[] {
  if (typeof exportsField === "string") return [exportsField];
  if (!exportsField || typeof exportsField !== "object") return [];
  const node = exportsField as Record<string, unknown>;
  const root =
    "." in node ? node["."] : Object.keys(node).every((k) => !k.startsWith(".")) ? node : null;
  const out: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  collect(root);
  return out;
}

/**
 * The packages a package loads when it runs, by name: the bare specifiers in the files
 * reachable from its runtime entries (its `react-native` field, `main` and `exports`
 * root) through relative requires and imports, with comments and type-only imports left
 * out. Its config plugin, scripts and type declarations are not reached, so a package
 * that names another only there (expo-constants' `expo`, from `expo/config`) does not
 * load it. Read once per directory per detection (runtimeMemo is cleared when each
 * detection starts). For peer edges only: the closure walk's, and the project's own
 * peers (candidates).
 */
function runtimeImports(
  dir: string,
  manifest: Record<string, unknown>,
  until?: string,
): Set<string> {
  let names = runtimeMemo.get(dir);
  if (names) return names;
  names = new Set<string>();
  const entries = [
    typeof manifest["react-native"] === "string" ? manifest["react-native"] : null,
    typeof manifest.main === "string" ? manifest.main : null,
    ...exportTargets(manifest.exports),
  ].filter((entry): entry is string => entry !== null);
  if (entries.length === 0) entries.push("index");
  const pending = entries
    .map((entry) => runtimeFile(path.resolve(dir, entry)))
    .filter((file): file is string => file !== null && containsPath(dir, file));
  const seen = new Set<string>();
  while (pending.length > 0 && seen.size < MAX_RUNTIME_FILES) {
    const file = pending.pop() as string;
    if (seen.has(file) || file.endsWith(".json")) continue;
    seen.add(file);
    const code = fs.readFileSync(file, "utf8").replace(COMMENT, "$1").replace(TYPE_ONLY, "");
    for (const match of code.matchAll(SPECIFIER)) {
      const specifier = match[1];
      if (specifier.startsWith(".")) {
        const target = runtimeFile(path.resolve(path.dirname(file), specifier));
        if (
          target !== null &&
          containsPath(dir, target) &&
          !NODE_MODULES_DIR.test(path.relative(dir, target))
        ) {
          pending.push(target);
        }
      } else if (PACKAGE_SPECIFIER.test(specifier)) {
        const parts = specifier.split("/");
        names.add(specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
      }
    }
    // `until`: the caller asks about one name, so it stops once that is found. The set is
    // then partial, so it is not remembered.
    if (until !== undefined && names.has(until)) return names;
  }
  runtimeMemo.set(dir, names);
  return names;
}

/**
 * The peers a project manifest lists that its own source imports (runtimeImports), by
 * name: the peers that load when its code runs. Whether they are installed is checked
 * where each name is resolved, as for any declared name.
 */
function importedPeers(
  dir: string,
  manifest: Record<string, unknown>,
  testImports?: ReadonlySet<string>,
): string[] {
  const names = peerNames(manifest);
  if (names.length === 0) return [];
  const imported = runtimeImports(dir, manifest);
  return names.filter((name) => imported.has(name) || testImports?.has(name));
}

function peerNames(manifest: Record<string, unknown>): string[] {
  const peers = manifest.peerDependencies;
  return peers && typeof peers === "object" ? Object.keys(peers as object) : [];
}

/**
 * The packages installed directly in each directory's node_modules, scoped ones included
 * (`@scope/name`), whose manifest mentions `react-native`, by name. Hidden entries
 * (`.bin`, `.pnpm`, `.bun`) are not packages. A hoisted install holds thousands, and
 * reading every manifest cost about 170 ms on 2,700, so each node_modules' answer is kept
 * in its `.cache/vitest-native`, keyed by the lockfile and the modification times of
 * node_modules and its scope directories: an install, an upgrade or a new package changes
 * the key. A hit costs one directory read and a stat per scope.
 */
function installedReactNativeCandidates(dirs: string[]): Set<string> {
  const found = new Set<string>();
  const list = (dir: string): string[] => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return [];
    }
  };
  const mtime = (dir: string): number => fs.statSync(dir, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const manifestText = (dir: string): string => {
    try {
      return fs.readFileSync(path.join(dir, "package.json"), "utf8");
    } catch {
      return "";
    }
  };
  for (const dir of dirs) {
    const modules = path.join(dir, "node_modules");
    const entries = list(modules).filter((entry) => !entry.startsWith("."));
    if (entries.length === 0) continue;
    const scopes = entries.filter((entry) => entry.startsWith("@"));
    // Made before the times are read: creating it the first time changes node_modules' own.
    const cacheDir = path.join(modules, ".cache", "vitest-native");
    ensureDir(cacheDir);
    const key = createHash("sha1")
      .update(INSTALLED_SCAN_VERSION)
      .update(dependencyFingerprint(dir))
      .update(String(mtime(modules)))
      .update(scopes.map((scope) => `${scope}:${mtime(path.join(modules, scope))}`).join("\0"))
      .digest("hex");
    const cacheFile = path.join(cacheDir, `installed-rn-${key}.json`);
    const cached = readNames(cacheFile);
    if (cached) {
      for (const name of cached) found.add(name);
      continue;
    }
    const names: string[] = [];
    const consider = (name: string, at: string) => {
      if (manifestText(at).includes('"react-native"')) names.push(name);
    };
    for (const entry of entries) {
      if (!entry.startsWith("@")) consider(entry, path.join(modules, entry));
      else {
        for (const scoped of list(path.join(modules, entry))) {
          if (!scoped.startsWith("."))
            consider(`${entry}/${scoped}`, path.join(modules, entry, scoped));
        }
      }
    }
    writeNames(cacheFile, names);
    for (const name of names) found.add(name);
  }
  return found;
}

/** Packages whose detection does more than pick an owner; detected only when declared. */
const UNDECLARED_SCAN_EXEMPT = new Set(["expo"]);

/** Bumped when installedReactNativeCandidates' answer changes for the same install. */
const INSTALLED_SCAN_VERSION = "installed-rn-1";

function readNames(file: string): string[] | null {
  try {
    const names = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(names) ? names : null;
  } catch {
    return null;
  }
}

function ensureDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    // Read-only node_modules: the scan runs every time.
    return false;
  }
}

/** Written to a temporary name and renamed, so a concurrent reader never sees half. */
function writeNames(file: string, names: string[]): boolean {
  try {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(names));
    fs.renameSync(tmp, file);
    return true;
  } catch {
    // An unwritable cache only costs the next run the scan.
    return false;
  }
}

/** Every string target of a manifest's `exports`: each subpath, each condition. */
function allExportTargets(exportsField: unknown): string[] {
  const out: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === "string") out.push(value);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  collect(exportsField);
  return out.filter((target) => !/\.d\.[cm]?ts$/.test(target) && !target.includes("*"));
}

/** What a package's modules import unconditionally (staticImports). */
export type StaticImports = { names: Set<string>; truncated: boolean };

/**
 * The packages a package's modules import unconditionally, by name: from the files its
 * runtime entries reach (its `react-native` field, `main`, and every `exports` subpath)
 * through relative imports, the source of each top-level `import` and `export … from`
 * that is not type-only, each `require("…")` a top-level statement or declaration always
 * runs (requiresIn), and each TypeScript `import x = require("…")`. Parsed with the
 * project's Babel parser, so a `require` inside a condition (`if (__DEV__)`) or a function
 * and a specifier inside a string are not imports. `truncated` when the file limit cut
 * the scan short. For the undeclared workspace edge of the closure walk (#692), which
 * decides a package's owner alone and so needs no false hits; the peer edge keeps
 * runtimeImports.
 */
function staticImports(
  dir: string,
  manifest: Record<string, unknown>,
  parse: Parse | null,
  memo: Map<string, StaticImports>,
  limit: number,
): StaticImports {
  const memoized = memo.get(dir);
  if (memoized) return memoized;
  const result: StaticImports = { names: new Set<string>(), truncated: false };
  memo.set(dir, result);
  if (!parse) return result;
  const entries = [
    typeof manifest["react-native"] === "string" ? manifest["react-native"] : null,
    typeof manifest.main === "string" ? manifest.main : null,
    ...allExportTargets(manifest.exports),
  ].filter((entry): entry is string => entry !== null);
  if (entries.length === 0) entries.push("index");
  const pending = entries
    .map((entry) => runtimeFile(path.resolve(dir, entry)))
    .filter((file): file is string => file !== null && containsPath(dir, file));
  const seen = new Set<string>();
  while (pending.length > 0) {
    if (seen.size >= limit) {
      result.truncated = true;
      break;
    }
    const file = pending.pop() as string;
    if (seen.has(file) || file.endsWith(".json")) continue;
    seen.add(file);
    for (const specifier of moduleImports(parse, file)) {
      if (specifier.startsWith(".")) {
        const target = runtimeFile(path.resolve(path.dirname(file), specifier));
        if (
          target &&
          containsPath(dir, target) &&
          !NODE_MODULES_DIR.test(relativeToRoot(dir, target))
        ) {
          pending.push(target);
        }
      } else if (PACKAGE_SPECIFIER.test(specifier)) {
        const parts = specifier.split("/");
        result.names.add(specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
      }
    }
  }
  return result;
}

/**
 * The specifiers a module imports. By default only what it always loads when it runs
 * (staticImports). With `anywhere`, also every `require("…")`, `import("…")`,
 * `vi.importActual("…")` and `jest.requireActual("…")` in it, wherever it is: a test file's
 * imports inside its tests load as surely as its top-level ones (testFileImports).
 */
function moduleImports(
  parse: Parse,
  file: string,
  anywhere = false,
  text = fs.readFileSync(file, "utf8"),
): string[] {
  const typescript = /\.[cm]?tsx?$/.test(file);
  let program: { body: Array<Record<string, any>> };
  try {
    program = (
      parse(text, {
        sourceType: "unambiguous",
        allowReturnOutsideFunction: true,
        errorRecovery: true,
        plugins: typescript
          ? ["typescript", ...(file.endsWith("x") ? ["jsx"] : [])]
          : ["jsx", "flow"],
      }) as { program: { body: Array<Record<string, any>> } }
    ).program;
  } catch {
    return [];
  }
  const found: string[] = [];
  // The `require("…")` calls an expression always evaluates when it runs (#881): the
  // call itself, and those in a call's or `new`'s callee and arguments, a member access,
  // an assignment's target and value, a sequence, an object's property values, computed
  // keys and spreads, an array's elements, a unary or binary operand, a template
  // literal's expressions, a tagged template's tag and a TS cast. So
  // `module.exports = require("…")`, `module.exports = { a: require("…") }` and compiled
  // CommonJS's helpers (`__importDefault(require("…"))` from tsc,
  // `_interopRequireDefault(require("…"))` from Babel) count. A function called on the
  // spot (an IIFE, `fn()`, `fn.call(…)` or `fn.apply(…)`) runs too: its body's
  // statements are read as the file's are. Not followed, because what they hold may
  // never run: a condition (`if`, `?:`, `&&`, `||`, `??`, and `&&=`, `||=`, `??=`'s
  // value), an optional call, any other function or method (getters included), and an
  // async or generator IIFE.
  const requiresIn = (node: Record<string, any> | null | undefined): void => {
    switch (node?.type) {
      case "CallExpression":
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "require" &&
          node.arguments.length === 1 &&
          node.arguments[0].type === "StringLiteral"
        ) {
          found.push(node.arguments[0].value);
          return;
        }
        runsOnTheSpot(node.callee);
      // falls through: the callee and the arguments are evaluated.
      case "NewExpression":
        requiresIn(node.callee);
        for (const argument of node.arguments) requiresIn(argument);
        return;
      case "MemberExpression":
        requiresIn(node.object);
        if (node.computed) requiresIn(node.property);
        return;
      case "AssignmentExpression":
        requiresIn(node.left);
        // `??=`, `||=` and `&&=` evaluate their value only on a condition.
        if (!LOGICAL_ASSIGNMENT.has(node.operator)) requiresIn(node.right);
        return;
      case "BinaryExpression":
        requiresIn(node.left);
        requiresIn(node.right);
        return;
      case "SequenceExpression":
        for (const expression of node.expressions) requiresIn(expression);
        return;
      case "TemplateLiteral":
        for (const expression of node.expressions) requiresIn(expression);
        return;
      case "TaggedTemplateExpression":
        requiresIn(node.tag);
        requiresIn(node.quasi);
        return;
      case "ArrayExpression":
        for (const element of node.elements) requiresIn(element);
        return;
      case "ObjectExpression":
        // A method's computed key runs; its body (no `value`) does not.
        for (const property of node.properties) {
          if (property.type === "SpreadElement") requiresIn(property.argument);
          else {
            if (property.computed) requiresIn(property.key);
            requiresIn(property.value);
          }
        }
        return;
      case "SpreadElement":
      case "UnaryExpression":
        requiresIn(node.argument);
        return;
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSNonNullExpression":
        requiresIn(node.expression);
    }
  };
  // The body of a function a call runs on the spot: `(function () {…})()`,
  // `(() => {…})()`, `!function () {…}()` and `(function () {…}).call(this)`.
  const runsOnTheSpot = (callee: Record<string, any>): void => {
    const fn =
      callee.type === "MemberExpression" &&
      !callee.computed &&
      (callee.property.name === "call" || callee.property.name === "apply")
        ? callee.object
        : callee;
    if (
      (fn.type !== "FunctionExpression" && fn.type !== "ArrowFunctionExpression") ||
      fn.async ||
      fn.generator
    )
      return;
    if (fn.body.type === "BlockStatement") statementRequires(fn.body.body);
    else requiresIn(fn.body);
  };
  // `require("…")` in statements that always run: an expression statement, a
  // declaration's initialiser (`const x = require("…")`, `const { y } = require("…").z`)
  // and a return value.
  const statementRequires = (statements: Array<Record<string, any>>): void => {
    for (const node of statements) {
      if (node.type === "ExpressionStatement") requiresIn(node.expression);
      else if (node.type === "ReturnStatement") requiresIn(node.argument);
      else if (node.type === "VariableDeclaration")
        for (const declaration of node.declarations) requiresIn(declaration.init);
    }
  };
  for (const node of program.body) {
    if (node.type === "ImportDeclaration") {
      const typeOnly =
        node.importKind === "type" ||
        (node.specifiers.length > 0 &&
          node.specifiers.every((spec: Record<string, any>) => spec.importKind === "type"));
      if (!typeOnly) found.push(node.source.value);
    } else if (
      (node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration") &&
      node.source &&
      node.exportKind !== "type"
    ) {
      found.push(node.source.value);
    } else if (
      node.type === "ExpressionStatement" ||
      node.type === "VariableDeclaration" ||
      node.type === "ReturnStatement"
    ) {
      statementRequires([node]);
    } else if (
      // TypeScript's `import x = require("…")`, unless `import type`.
      node.type === "TSImportEqualsDeclaration" &&
      node.importKind !== "type" &&
      node.moduleReference.type === "TSExternalModuleReference"
    ) {
      found.push(node.moduleReference.expression.value);
    }
  }
  // A test or setup file: every load, wherever it is (testFileImports).
  if (anywhere) loadsAnywhere(program, found);
  return found;
}

/** Each literal `require`, `import()`, `importActual` and `requireActual` under `node`. */
function loadsAnywhere(node: unknown, found: string[]): void {
  if (Array.isArray(node)) {
    for (const child of node) loadsAnywhere(child, found);
    return;
  }
  if (!node || typeof node !== "object") return;
  const n = node as Record<string, any>;
  if (
    (n.type === "CallExpression" || n.type === "ImportExpression") &&
    (n.type === "ImportExpression"
      ? n.source?.type === "StringLiteral"
      : n.arguments[0]?.type === "StringLiteral" &&
        (n.callee.type === "Import" ||
          (n.callee.type === "Identifier" && n.callee.name === "require") ||
          (n.callee.type === "MemberExpression" &&
            !n.callee.computed &&
            ["importActual", "requireActual", "importMock", "requireMock"].includes(
              n.callee.property.name,
            ))))
  ) {
    found.push(n.type === "ImportExpression" ? n.source.value : n.arguments[0].value);
  }
  for (const [key, value] of Object.entries(n)) {
    if (key !== "loc" && key !== "extra" && !key.endsWith("Comments")) loadsAnywhere(value, found);
  }
}

/**
 * The packages a run's test and setup files load, by name (#998): every import in the
 * files themselves (moduleImports' `anywhere`), and what the project files they import
 * through relative paths always load (staticImports' rule). Type-only imports and
 * `vi.mock("…")` load nothing. Relative imports are followed anywhere inside `workspace`
 * (workspaceRootOf), so a monorepo's shared test helpers count, and never into
 * node_modules. At most `limit` files are read; `truncated` says the limit cut the scan
 * short. Read by the plugin in configureVitest, where Vitest has resolved the files.
 */
export function testFileImports(
  files: readonly string[],
  parse: Parse | null,
  workspace: string,
  limit = MAX_RUNTIME_FILES,
): StaticImports {
  const names = new Set<string>();
  if (!parse) return { names, truncated: false };
  // Popped from the end: the test and setup files first, in order, then what they import.
  const pending: [string, boolean][] = files
    .map((file): [string, boolean] => [file, true])
    .reverse();
  const seen = new Set<string>();
  while (pending.length > 0) {
    if (seen.size >= limit) return { names, truncated: true };
    const [file, entry] = pending.pop() as [string, boolean];
    if (seen.has(file) || file.endsWith(".json")) continue;
    seen.add(file);
    const text = fs.readFileSync(file, "utf8");
    // Parsed only when its text names a package, in an import, a require, an import() or,
    // in a test or setup file, a MOCK_LOAD call. A file that imports only by relative path
    // has its specifiers read from the text, to follow them.
    const code = text.replace(COMMENT, "$1");
    const specifiers = [
      ...code.matchAll(SPECIFIER),
      ...(entry ? code.matchAll(MOCK_LOAD) : []),
    ].map((m) => m[1]);
    for (const specifier of specifiers.some((s) => !s.startsWith("."))
      ? moduleImports(parse, file, entry, text)
      : specifiers) {
      if (specifier.startsWith(".")) {
        const target = runtimeFile(path.resolve(path.dirname(file), specifier));
        if (
          target &&
          containsPath(workspace, target) &&
          !relativeToRoot(workspace, target).split(/[\\/]/).includes("node_modules")
        )
          pending.push([target, false]);
      } else if (PACKAGE_SPECIFIER.test(specifier)) {
        const parts = specifier.split("/");
        names.add(specifier.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0]);
      }
    }
  }
  return { names, truncated: false };
}

/**
 * The root of the workspace `projectRoot` is in: the outermost directory above it whose
 * manifest has workspace members (workspaceMemberDirs, as detection reads them), or
 * `projectRoot` itself outside a workspace.
 */
export function workspaceRootOf(projectRoot: string): string {
  const project = path.resolve(projectRoot);
  let root = project;
  for (const { dir, manifest } of manifestsFrom(project)) {
    if (containsPath(dir, project) && workspaceMemberDirs(dir, manifest).length > 0) root = dir;
  }
  return root;
}

/**
 * A package's manifest, and the real directory it is installed in, as Node finds it
 * from `fromDir` (dependencyDirOf). Not `require.resolve("<name>/package.json")`
 * alone: an installed package whose `exports` map leaves out `./package.json` refuses
 * that request, and was silently never detected or compiled (expo-symbols 57, whose
 * ES module build Node then ran raw). A workspace member is still found only through
 * that request; dependencyDirOf says why.
 */
type Installed = { manifest: Record<string, unknown>; dir: string };
function installedAt(dirOf: PackageDirOf, fromDir: string, name: string): Installed | null {
  const dir = dirOf(name, fromDir);
  if (!dir) return null;
  let manifest = manifestMemo.get(dir);
  if (manifest === undefined) {
    try {
      manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")) as Record<
        string,
        unknown
      >;
    } catch {
      manifest = null;
    }
    manifestMemo.set(dir, manifest);
  }
  return manifest ? { manifest, dir } : null;
}

/** Manifest fields that make a package part of the React Native ecosystem. */
function dependsOnReactNative(manifest: Record<string, unknown>): boolean {
  for (const field of ["dependencies", "peerDependencies"]) {
    const deps = manifest[field];
    if (deps && typeof deps === "object" && "react-native" in (deps as object)) return true;
  }
  return false;
}

/**
 * Every package manifest from the project up to the filesystem root.
 *
 * A workspace does not always declare its dependencies where the tests run: an app
 * package may inherit React Native libraries from the repository root, and a Vitest
 * `root` can point at a directory above or below the package that owns them. Reading
 * only the project's own manifest silently found nothing in those layouts and sent
 * the user back to maintaining `transform: [...]` by hand.
 *
 * Over-collecting is safe and under-collecting is not: a package that is listed but
 * never imported costs nothing, because inlining only applies to files that are
 * actually loaded.
 */
/**
 * Directories of the workspace members a manifest declares, plus any listed in a
 * sibling pnpm-workspace.yaml.
 *
 * Needed because `manifestsFrom` only walks UP. In a workspace the run root is
 * frequently ABOVE the package under test — Nx invokes tasks from the workspace
 * root, and Vitest's root defaults to the working directory — so the app's own
 * dependencies are declared in a manifest that walking up never reaches. The
 * package then misses auto-detection and stays in Vite's graph while Node loads it
 * too, which is the dual-ownership failure reproducing from nothing but a different
 * working directory.
 *
 * Only the two glob shapes workspace fields actually use are expanded (`dir/*` and a
 * literal path). Over-collecting is safe here — an unimported package costs nothing —
 * so a shape that is not understood is skipped rather than approximated.
 */
function workspaceMemberDirs(dir: string, manifest: Record<string, unknown>): string[] {
  const patterns: string[] = [];
  const declared = manifest.workspaces;
  if (Array.isArray(declared)) {
    patterns.push(...declared.filter((p): p is string => typeof p === "string"));
  } else if (
    declared &&
    typeof declared === "object" &&
    Array.isArray((declared as { packages?: unknown }).packages)
  ) {
    patterns.push(
      ...(declared as { packages: unknown[] }).packages.filter(
        (p): p is string => typeof p === "string",
      ),
    );
  }
  try {
    // pnpm keeps its member list outside package.json, and pnpm workspaces are where
    // this problem was reported. Read the lines rather than adding a YAML dependency:
    // the file is a `packages:` list of quoted globs.
    const yaml = fs.readFileSync(path.join(dir, "pnpm-workspace.yaml"), "utf8");
    for (const line of yaml.split(/\r?\n/)) {
      const entry = /^\s*-\s*["']?([^"'#]+?)["']?\s*$/.exec(line);
      if (entry) patterns.push(entry[1]);
    }
  } catch {
    // No pnpm workspace file — the manifest field above is the only source.
  }

  const dirs: string[] = [];
  for (const pattern of patterns) {
    if (pattern.endsWith("/*")) {
      const parent = path.join(dir, pattern.slice(0, -2));
      try {
        for (const entry of fs.readdirSync(parent, { withFileTypes: true })) {
          if (entry.isDirectory()) dirs.push(path.join(parent, entry.name));
        }
      } catch {
        // Declared but absent — nothing to read.
      }
    } else if (!pattern.includes("*")) {
      dirs.push(path.join(dir, pattern));
    }
  }
  return dirs;
}

function manifestsFrom(projectRoot: string): { dir: string; manifest: Record<string, unknown> }[] {
  const manifests: { dir: string; manifest: Record<string, unknown> }[] = [];
  let dir = path.resolve(projectRoot);
  for (;;) {
    try {
      const raw = fs.readFileSync(path.join(dir, "package.json"), "utf8");
      const manifest = JSON.parse(raw) as Record<string, unknown>;
      manifests.push({ dir, manifest });
      for (const member of workspaceMemberDirs(dir, manifest)) {
        try {
          manifests.push({
            dir: member,
            manifest: JSON.parse(
              fs.readFileSync(path.join(member, "package.json"), "utf8"),
            ) as Record<string, unknown>,
          });
        } catch {
          // A member directory without a readable manifest — skip it.
        }
      }
    } catch {
      // No manifest at this level, or an unreadable one — keep walking up.
    }
    const parent = path.dirname(dir);
    if (parent === dir) return manifests;
    dir = parent;
  }
}

/**
 * The paths a `resolve.alias` config points into, whatever each entry's `find` is: a
 * string, or a RegExp (an alias Vite applies to imports, which `jest.requireActual`
 * cannot, so serializableAliases leaves it out of the compat layer's list). These seed
 * the closure walk through the workspace members that contain them (ReachedPackages).
 *
 * A replacement may substitute part of the match (`/abs/packages/ui/src$1`): only the
 * text before its first substitution is fixed (fixedReplacement), and that part is the
 * path the alias reaches. A substitution that chooses the member (`/abs/packages/$1`)
 * leaves a fixed part above every member, so it reaches none: walking every member such
 * an alias could produce is the "seed from every member" #433 rejected. A `$` that is
 * not a substitution (`/home/ci/$work`, a `c$` share) is part of the path. A replacement
 * starting with `.` is taken from `root`, as the compat layer takes it; anything else
 * that is not absolute (a package name) reaches no member.
 *
 * Plugins that resolve through `resolveId` (vite-tsconfig-paths, nxViteTsPaths) add no
 * alias entry, so they are out of reach here by construction.
 */
export function aliasReachedPaths(alias: unknown, root: string): string[] {
  const list = Array.isArray(alias)
    ? alias
    : alias && typeof alias === "object"
      ? Object.entries(alias).map(([find, replacement]) => ({ find, replacement }))
      : [];
  const reached: string[] = [];
  for (const item of list) {
    const entry = item as { find?: unknown; replacement?: unknown } | null;
    const replacement = entry?.replacement;
    if (typeof replacement !== "string") continue;
    const fixed = fixedReplacement(replacement, entry?.find instanceof RegExp);
    const target = fixed.startsWith(".") ? path.resolve(root, fixed) : fixed;
    if (target && path.isAbsolute(target)) reached.push(target);
  }
  return reached;
}

/**
 * The text of an alias replacement up to its first substitution, with `$$` read as `$`.
 * Vite applies an alias with `String.prototype.replace`, which substitutes `$&`, `` $` ``
 * and `$'` for any pattern, and `$n` and `$<name>` for a RegExp; every other `$` is
 * literal (with a string pattern, `$1` is too).
 */
function fixedReplacement(replacement: string, regExp: boolean): string {
  let fixed = "";
  for (let i = 0; i < replacement.length; i++) {
    const char = replacement[i];
    if (char !== "$") {
      fixed += char;
      continue;
    }
    const next = replacement[i + 1] ?? "";
    if (next === "$") {
      fixed += "$";
      i++;
    } else if (next === "&" || next === "`" || next === "'") {
      break;
    } else if (regExp && (/[0-9]/.test(next) || next === "<")) {
      break;
    } else {
      fixed += "$";
    }
  }
  return fixed;
}

export interface ReachedPackages {
  /**
   * experimental.ownershipModel: the shared resolver honours a package's `react-native`
   * field everywhere, as Metro does, so a declared package whose field names source plain
   * JavaScript cannot run (JSX, Flow) is compiled too, rather than loaded raw.
   */
  compileReactNativeFieldSource?: {
    platform: string;
    sourceExts: readonly string[];
    /** Packages the shared resolver sends to `main` (ownJestSupport): their field is not read. */
    resolvedToMain?: readonly string[];
  };
  /**
   * Absolute paths the run imports outside its own package without declaring them as
   * dependencies: the targets of `resolve.alias` entries. A workspace member containing
   * one is reached, and its dependencies are walked (see "Workspace members the run
   * reaches" below).
   */
  reachedPaths?: readonly string[];
  /** Called once per workspace member reached through `reachedPaths` but not declared. */
  onReachedUndeclared?: (name: string, dir: string) => void;
  /**
   * Called once per workspace member a detected workspace package's source imports
   * without declaring it (`importer` imports `name`, found at `dir`). It joins the
   * closure all the same.
   */
  onImportedUndeclared?: (
    importer: string,
    name: string,
    dir: string,
    listed: "devDependency" | "undeclared",
  ) => void;
  /**
   * Called once per installed directory that a detected package whose dependencies are not
   * walked depends on, directly or not, whose package is not compiled: `dir`, the
   * package's `name`, and `parent`, the detected package that pulled it in. That is a
   * package found only by the installed scan (undeclared, #688), or declared only by a
   * sibling. Their
   * dependencies are not walked (#883); Node fails a file of one by name if it cannot
   * run as published (UNDECLARED_DEPENDENCY_UNCOMPILED in native/hooks.mjs).
   */
  onScanFoundDependency?: (dir: string, name: string, parent: string) => void;
  /** Called when the scan of a package's imports stopped at the file limit. */
  onImportScanTruncated?: (pkg: string, limit: number) => void;
  /**
   * The most files the scan of one package's imports reads (default 5000). Tests lower
   * it so that reaching it needs a few files, not thousands.
   */
  importScanLimit?: number;
  /**
   * The packages the run's test and setup files load (testFileImports). The project's own
   * peers among them count as the peers its source imports do (#998).
   */
  testImports?: ReadonlySet<string>;
  /**
   * Called with the project's own installed React Native peers that neither its source
   * nor `testImports` loads, and that nothing declares: the peers only its test and
   * setup files could load. Empty when there are none, so the plugin reads no test file.
   */
  onUnloadedPeers?: (names: string[]) => void;
  /**
   * Probe mode (#998): `onLoaded` is called with the peers onUnloadedPeers names that the
   * run's test and setup files load, by the walk's own edges (dependencyEdges, loadedPeers) from the installed
   * packages `imports` (testFileImports) names. A peer is loaded when the files import it,
   * or when a package they reach depends on it, or loads it as a peer (loadedPeers), or,
   * for react-native, imports it from its runtime files. Detection then returns [] without
   * walking: the plugin detects again with those peers among `testImports`.
   */
  probeTestLoads?: { imports: ReadonlySet<string>; onLoaded: (names: string[]) => void };
  /**
   * Keep the manifests and runtime imports earlier detections read, instead of reading
   * them afresh. For the detections the run's test files cause (#998), moments after
   * config()'s own, of the same installed tree.
   */
  reuseReads?: boolean;
}

/**
 * Packages in the project that declare React Native in their own manifest.
 *
 * These are the ones published the way the React Native ecosystem publishes:
 * untranspiled JSX, Flow, or TypeScript, on the assumption that Metro will compile
 * them. Node cannot run that source, which is why they previously had to be listed
 * by hand in `transform: [...]` — a list every project had to discover the hard way,
 * one `SyntaxError: Unexpected token '<'` at a time.
 *
 * A package's own manifest is the authority here rather than a heuristic on its
 * name: `react-native-*` misses `@gorhom/bottom-sheet` and would wrongly claim
 * `react-native` itself, while the manifest states the relationship exactly.
 *
 * Declared dependencies are read from the project and every manifest above it, so a
 * workspace that declares its React Native libraries at the repository root is covered
 * too. Resolving each name is cheap and package-manager-agnostic, where walking the
 * installed tree depends on the store layout. Transitive dependencies that nothing
 * declares stay available through `transform: [...]`.
 *
 * Excluded: packages a preset already shadows (their real source never loads), the
 * test infrastructure in NEVER_INLINE, and anything the consumer listed explicitly
 * in `transform` — that option keeps its existing meaning and takes precedence.
 *
 * `dirOf` finds a dependency's directory from a directory: `dependencyDirOf`, or a
 * memoized copy of it (memoizePackageDirOf). Not `packageDirOf`, whose answer for a
 * workspace member differs (see dependencyDirOf).
 *
 * `reachedPaths` adds the workspace members an alias reaches; see ReachedPackages.
 */
export function detectEcosystemPackages(
  projectRoot: string | string[],
  explicit: string[] = [],
  testRoots: string[] = [],
  neverTransform: string[] = [],
  activePresets?: readonly string[],
  dirOf: PackageDirOf = dependencyDirOf,
  {
    reachedPaths = [],
    onReachedUndeclared,
    onImportedUndeclared,
    onImportScanTruncated,
    onScanFoundDependency,
    importScanLimit = MAX_RUNTIME_FILES,
    compileReactNativeFieldSource,
    testImports,
    onUnloadedPeers,
    probeTestLoads,
    reuseReads = false,
  }: ReachedPackages = {},
): string[] {
  // Per detection, so a reinstall in a watch session is read afresh.
  if (!reuseReads) {
    runtimeMemo.clear();
    manifestMemo.clear();
  }
  // More than one root because `manifestsFrom` only walks UP. In a workspace the
  // run root is often above the package under test — Nx invokes tasks from the
  // workspace root, and Vitest's root defaults to the working directory — and the
  // app's own dependencies are declared below it, so walking up from the run root
  // alone finds none of them. The package then misses auto-detection and stays in
  // Vite's graph while Node loads it too: the dual-ownership failure again, this
  // time triggered by nothing but the working directory. The config file's
  // directory is the second root, since that is where the package under test lives.
  const roots = (Array.isArray(projectRoot) ? projectRoot : [projectRoot]).filter(Boolean);
  // `neverTransform` is the user's `transform.exclude`. It joins the built-in lists
  // rather than being checked separately, so it overrides detection AND the closure
  // walk by the same mechanism they do.
  // Only packages an ACTIVE preset shadows are excluded. This used to skip every
  // preset package unconditionally, so disabling a preset — `presets: { navigation:
  // false }` to run the real @react-navigation/* under the native engine, which
  // expo-router requires — un-shadowed the package but left it undetected: nothing
  // compiled its untranspiled lib/module ESM, Node's require(esm) retry ran it raw,
  // and `import { Platform } from 'react-native'` bound to nothing. A package whose
  // preset is off is an ordinary React Native dependency and detects like one.
  // (Callers that pass no active set keep the old behaviour: all preset packages
  // are treated as shadowed.)
  const shadowed = Object.entries(AUTO_DETECT_PRESETS)
    .filter(([, presetName]) => activePresets === undefined || activePresets.includes(presetName))
    .map(([pkg]) => pkg);
  const skip = new Set<string>([...NEVER_INLINE, ...shadowed, ...explicit, ...neverTransform]);
  const candidates = new Set<string>();
  const found = roots.flatMap((root) => manifestsFrom(root));
  // The manifests that own the run: the run roots, the directories `test.include` points
  // into, and the manifests above them (see runOwners below).
  const ownerRoots = [...roots, ...testRoots];
  // One resolver per directory that declared something. Under pnpm a workspace
  // package is linked only into the package that depends on it, so the run root
  // often cannot resolve what the app can — resolving only from the run root is
  // how a workspace library slips past detection when the run starts above it.
  const declaringDirs = [...new Set(found.map((entry) => entry.dir))];
  for (const { manifest } of found) {
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const deps = manifest[field];
      if (deps && typeof deps === "object") {
        for (const name of Object.keys(deps as object)) candidates.add(name);
      }
    }
  }
  // The project's own peers, by what loads: a peer its source imports (importedPeers).
  // A library tested in its own repository often lists the React Native packages it
  // builds on only as peers, which pnpm installs; left undetected, Vite evaluated its
  // import of `expo` while Node compiled Expo's runtime, so expo had two owners and its
  // runtime ran mid-test instead of at setup, replacing `URL` and other globals (#977). A
  // peer the source never imports is not a candidate: Expo's runtime is installed only
  // for a project that loads expo (#432). Only the run's own manifests count (ownerRoots,
  // as for projectDeclared): a workspace sibling's peers are its own, and a run rooted at
  // an app that never imports expo must not install Expo's runtime because a sibling
  // does. They seed the walk too (projectDeclared).
  for (const { manifest, dir } of found) {
    if (!ownerRoots.some((root) => containsPath(dir, root))) continue;
    for (const name of importedPeers(dir, manifest, testImports)) candidates.add(name);
  }

  const installedFrom = (fromDir: string, name: string): Installed | null =>
    installedAt(dirOf, fromDir, name);
  /** Resolve a package's manifest from whichever root can see it. */
  const installedOf = (name: string): Installed | null => {
    for (const dir of declaringDirs) {
      const installed = installedFrom(dir, name);
      if (installed) return installed;
    }
    return null;
  };
  const manifestOf = (name: string): Record<string, unknown> | null =>
    installedOf(name)?.manifest ?? null;

  // A dependency is resolved from the package that declares it, as Node resolves it
  // when that package's code runs. One that does not resolve from there cannot load
  // either, so it is not looked for elsewhere.
  //
  // Resolving it from the roots alone found only what is hoisted. An isolated install
  // (pnpm, bun) links a project's direct dependencies into its node_modules and
  // nothing else: @react-navigation/native's own dependencies, @react-navigation/core
  // and @react-navigation/elements, are siblings of its real directory in the store
  // and resolve from nowhere above the project. Every transitive dependency was then
  // "declared but not installed" and left out of the walk, so with the navigation
  // preset off, @react-navigation/native-stack imported an uncompiled
  // @react-navigation/elements, whose ESM could not see the names the compiled
  // @react-navigation/native re-exports from core: "does not provide an export named
  // 'useTheme'".
  const dependencyOf = (parent: Installed, name: string): Installed | null =>
    installedFrom(parent.dir, name);

  /**
   * The packages the run itself lives in — the project, in other words.
   *
   * In a workspace, the package under test is usually declared as a dependency by a
   * sibling or by the repository root, so it appears in the candidate set like any
   * third-party library — and it declares React Native, because it is React Native
   * code. Detecting it would claim the project's own source: its directory becomes a
   * `server.deps.external` pattern, so Vitest hands every file under it to Node,
   * where the loader compiles it to CommonJS. A test file's own
   * `import { it } from 'vitest'` becomes `require('vitest')`, which throws
   * "Vitest cannot be imported in a CommonJS module using require()" — a failure that
   * appears in one workspace package and not another for no visible reason.
   *
   * A package cannot be its own dependency, so a manifest whose directory contains a
   * run root belongs to the project. Read straight off the manifests already walked,
   * which is both cheaper than resolving each candidate and independent of how a
   * package manager happens to lay out its store — under pnpm every workspace member
   * is additionally linked into a hidden directory on NODE_PATH, so a package can
   * resolve its own name from its own directory, but nothing here depends on that.
   *
   * Workspace libraries the project merely depends on sit beside a run root rather
   * than above it and are unaffected — detecting those is the point of the
   * workspace-member walk above.
   */
  // `testRoots` extends this beyond the run root. Running from the repository root,
  // the root says only "the repository", so a workspace library holding the tests
  // being collected still looked like an ordinary dependency and had its whole
  // directory externalized — leaving its own source Node-owned while its tests were
  // not. A `test.include` pointing into that package identifies it directly.
  const runOwners = new Set(
    found
      .filter(({ dir }) => ownerRoots.some((root) => containsPath(dir, root)))
      .map(({ manifest }) => manifest.name)
      .filter((name): name is string => typeof name === "string"),
  );
  const ownsTheRun = (name: string): boolean => runOwners.has(name);

  // The peers only the run's test and setup files could load (#998): installed, React
  // Native, the project's own, and neither loaded by its source nor declared anywhere.
  // Whether the tests load them is known only once Vitest has resolved its test files,
  // so the plugin reads those then, and only when there is one.
  const unloaded = new Set<string>();
  if (onUnloadedPeers || probeTestLoads) {
    for (const { manifest, dir } of found) {
      if (!ownerRoots.some((root) => containsPath(dir, root))) continue;
      for (const name of peerNames(manifest)) {
        if (candidates.has(name)) continue;
        // React Native itself is never detected, but declared it seeds the run: a library
        // with it only as a peer, which only its tests import, otherwise detected nothing
        // at all, and the installed React Native packages its tests load had two owners.
        if (name === "react-native") {
          if (manifestOf(name)) unloaded.add(name);
          continue;
        }
        if (skip.has(name) || name.startsWith("@react-native/")) continue;
        const pkg = manifestOf(name);
        if (pkg && dependsOnReactNative(pkg) && !ownsTheRun(name)) unloaded.add(name);
      }
    }
    onUnloadedPeers?.([...unloaded]);
  }
  if (probeTestLoads && unloaded.size === 0) {
    probeTestLoads.onLoaded([]);
    return [];
  }
  if (candidates.size === 0 && !probeTestLoads) return [];

  const detected: string[] = [];
  for (const name of candidates) {
    if (skip.has(name) || name.startsWith("@react-native/")) continue;
    const pkg = manifestOf(name);
    if (pkg && dependsOnReactNative(pkg) && !ownsTheRun(name)) detected.push(name);
  }

  // A detected package's own runtime dependencies are React Native code too, and the
  // manifest test cannot see them: they are transitive, so nothing in the project
  // declares them, and the older ones frequently declare no `react-native` at all.
  //
  // react-native-modal is the case that made this concrete. It is detected, and it
  // still failed with a bare `SyntaxError: Unexpected token '<'` naming no file,
  // because the untranspiled JSX is in react-native-animatable — its dependency,
  // which declares `react-native` in neither dependencies nor peerDependencies.
  // `transform: ['react-native-modal']`, the documented remedy, does not help; only
  // naming react-native-animatable does, and nothing tells a user that.
  //
  // Membership of a detected package's dependency closure is the signal that its
  // own manifest does not carry. Runtime `dependencies`, and devDependencies never:
  // they are not shipped. A peer dependency is followed only into a package already
  // detected (see the walk below).
  //
  // React Native's OWN dependencies are excluded. The precompiled registry compiles
  // React Native's graph and reaches everything outside it — invariant, nullthrows,
  // scheduler, @babel/runtime — through a pre-resolved absolute path, i.e. Node owns
  // them. Inlining one of those into Vite as well would hand the same package two
  // owners and two instances, which is the failure the registry exists to prevent.
  // Walking react-native-modal's closure reaches `invariant` for exactly this reason,
  // and it is the one package in that closure React Native also owns.
  const rnOwned = new Set<string>(Object.keys(manifestOf("react-native")?.dependencies ?? {}));

  /** Every package reachable from `starts` through runtime dependencies. */
  const closureOf = (starts: [string, Installed | null][]): Set<string> => {
    const seen = new Set<string>();
    const pending = [...starts];
    while (pending.length > 0) {
      const [name, installed] = pending.pop() as [string, Installed | null];
      if (seen.has(name)) continue;
      seen.add(name);
      const deps = installed?.manifest.dependencies;
      if (!installed || !deps || typeof deps !== "object") continue;
      for (const dep of Object.keys(deps as object)) {
        if (!seen.has(dep)) pending.push([dep, dependencyOf(installed, dep)]);
      }
    }
    return seen;
  };

  // The transform loads @babel/core to do its work. Inlining anything Babel itself
  // reaches means loading that package re-enters the transform, which needs Babel,
  // which is mid-load — so it fails as `_babel.transformSync is not a function` or
  // `Cannot read properties of undefined (reading 'transformSync')`.
  //
  // `expo` declares @babel/core as a runtime dependency, so walking its closure
  // reached Babel and then Babel's own dependencies (chalk among them). Both blew up
  // the packed Expo consumer, and neither reproduced in a synthetic fixture. Excluding
  // the toolchain by name would be a list that rots; its closure computes itself.
  //
  // `@babel/runtime` and `metro` seed it alongside them, and are not reachable from
  // `@babel/core`. `@babel/runtime` holds the helpers Babel EMITS, so compiled output
  // across the ecosystem requires it at run time — including React Native's own. Metro
  // is the bundler the preset belongs to, and its `lru-cache` chain (`yallist`) is
  // loaded the same way. Both were handed to the transform by an Expo application's
  // dependency closure, and compiling them re-enters Babel mid-initialisation: the
  // reported `Cannot access 'v' before initialization`, naming a file the project never
  // mentioned.
  //
  // Seeds, not names: what each of these reaches is computed, so the list does not rot
  // as the toolchain's own dependencies change. They are skipped only as CLOSURE
  // MEMBERS — a project that genuinely depends on one still has it detected on its own
  // manifest, exactly as before.
  // NOTE: since the parse check landed (see needsTransform in transform.mjs), a
  // script-goal toolchain package can no longer reach Babel however it is listed —
  // `@babel/runtime` and Metro's chain all parse, so they are skipped at the point of
  // compiling. This list is retained only for MODULE-goal toolchain packages, which
  // the parse check deliberately does not judge. It should be deleted when ESM-goal
  // files stop being force-converted, and not extended before then: a new name here is
  // a sign the parse check was bypassed rather than that the list was incomplete. The
  // two Expo names below are the exception, added to bound the walk rather than to
  // keep anything from Babel: under an isolated install the walk reaches Expo's
  // toolchain, which does not belong in the transform set.
  //
  // Each seed is resolved where the toolchain installs it, not only from the project
  // root. Under an isolated install (pnpm) the root links only the project's direct
  // dependencies, so `metro` and `@babel/runtime` resolved from nowhere and seeded
  // nothing, while the walk below, which resolves each dependency from its parent,
  // reached their closures through `expo`. On a pnpm Expo 58 app that handed 244
  // packages to the transform, Metro's own chain and Jest's among them. React Native's
  // directory resolves them as React Native's own tooling does, and `expo`'s resolves
  // Expo's.
  //
  // Both transform presets the engine can resolve (resolveTransformPreset) are seeds:
  // `@react-native/babel-preset`, and from Expo SDK 56 `babel-preset-expo`, which an
  // Expo app's closure reaches through `expo` whichever of the two the engine uses.
  // So is `@expo/metro`, Expo's Metro. `@expo/cli` is not: its closure holds runtime
  // packages (`@expo/log-box`, `@expo/dom-webview`) that must still be compiled.
  const reactNativeInstalled = installedOf("react-native");
  const expoInstalled = installedOf("expo");
  const seed = (name: string): [string, Installed | null] => [
    name,
    installedOf(name) ??
      (reactNativeInstalled && dependencyOf(reactNativeInstalled, name)) ??
      (expoInstalled && dependencyOf(expoInstalled, name)),
  ];
  const toolchain = closureOf([
    seed("@babel/core"),
    seed("@react-native/babel-preset"),
    seed("babel-preset-expo"),
    seed("@babel/runtime"),
    seed("metro"),
    seed("@expo/metro"),
  ]);

  // Only packages the RUN can actually reach seed the walk.
  //
  // Candidates are collected from every manifest in the workspace, which is how a
  // library the app depends on is found at all. Applied to a closure walk, that
  // breadth stops being free: a sibling Expo application is detected on its own
  // manifest, and walking ITS dependencies drags the whole Expo and Metro toolchain —
  // several hundred packages, `@babel/runtime` and Metro's `lru-cache` chain among
  // them — into the Babel transform set of a library that depends on none of it.
  // Those are not inert. React Native and Babel load them, and compiling the
  // transform's own toolchain with the transform re-enters Babel while it is still
  // initialising, which fails as a TDZ error naming a file the project never
  // mentioned.
  //
  // So the seeds are the packages the project itself DECLARES — read from the
  // manifests that belong to the run (the package under test, and any manifest above
  // it, which is where a workspace that keeps its React Native libraries at the
  // repository root declares them). A package only a sibling declares is that
  // sibling's business.
  //
  // Declaration rather than resolvability, deliberately. Under pnpm every workspace
  // package is linked into a hidden directory placed on NODE_PATH, so in the running
  // process a sibling's dependencies DO resolve from the package under test, and a
  // reachability test quietly passes them all through. The manifest does not move.
  //
  // Only the SEEDS are filtered. A dependency reached through the walk is declared by
  // its own parent rather than by the project — that is what makes it transitive —
  // so filtering members too would undo the compilation this walk exists for.
  const projectDeclared = new Set<string>();
  for (const { dir, manifest } of found) {
    if (!ownerRoots.some((root) => containsPath(dir, root))) continue;
    for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
      const deps = manifest[field];
      if (deps && typeof deps === "object") {
        for (const name of Object.keys(deps as object)) projectDeclared.add(name);
      }
    }
    for (const name of importedPeers(dir, manifest, testImports)) projectDeclared.add(name);
  }

  // Being in the set and having been walked are kept apart. A package detected on its
  // own manifest is in the set from the start, but a sibling's declaration is what put
  // it there, so its dependencies are walked only once the run reaches it. Checking the
  // set alone stopped the walk at it instead. That is how `expo`, which an app in the
  // workspace declares and the package under test reaches only through expo-image, was
  // compiled while its own dependencies were not: under an isolated install expo-asset
  // and expo-constants are expo's dependencies and nobody's declaration, so their
  // `build/` ES modules loaded raw and their extensionless imports failed ("Cannot find
  // module 'expo-asset/build/Asset.fx'").
  //
  // A peer dependency is an edge too: into a package already detected (expo-image reaches
  // `expo` as a peer, resolved beside it under an isolated install), and into a required
  // React Native peer installed beside the package that nothing declares (pnpm installs
  // a required peer itself: expo-router's expo-linking, #508). Following every React
  // Native peer, optional ones included, added peers nothing loads, with their closures:
  // on one Expo app that declares `expo`, expo-router and its web dependencies (157
  // packages to 206), which the app never imports.
  // Installed React Native packages the run does not declare (#688): a hoisted package
  // an app imports without listing it, or one only a sibling declares. Node loads such
  // a package through any require (a library's Jest setup, a require() in a test), and
  // left undetected Vite evaluated it again for the test's imports: two copies of every
  // file, with separate state. Detected, it is Node's, as a declared one is (ADR-0004
  // rule 5). Its own dependencies are not walked (closure seeds come from declarations,
  // below), so an unrelated sibling's package costs nothing until something loads it; they
  // are reported instead (onScanFoundDependency, at the end).
  // Not a package reachable only through one an active preset shadows or transform.exclude
  // names: its real source never loads, or the project took it out on purpose. Installed
  // packages only (a real path inside node_modules): a workspace member keeps its rules.
  const held = closureOf(
    [...shadowed, ...neverTransform].map((name): [string, Installed | null] => [
      name,
      installedOf(name),
    ]),
  );
  for (const name of installedReactNativeCandidates(declaringDirs)) {
    if (candidates.has(name) || held.has(name) || skip.has(name)) continue;
    // Detecting `expo` installs Expo's runtime for the whole run (installExpoRuntime), so it
    // follows what the run declares: where expo merely resolves, a library's expo-* peer
    // for instance, it is not this project's (#432).
    if (UNDECLARED_SCAN_EXEMPT.has(name)) continue;
    if (name.startsWith("@react-native/") || rnOwned.has(name) || toolchain.has(name)) continue;
    const installed = installedOf(name);
    if (!installed || !NODE_MODULES_DIR.test(installed.dir) || ownsTheRun(name)) continue;
    if (dependsOnReactNative(installed.manifest)) detected.push(name);
  }
  const detectedSet = new Set(detected);
  const inClosure = new Set(detected);
  // By installed directory, not by name: a package installed twice (hoisted, and nested
  // where another version is needed) loads each copy's own dependencies, so each copy is
  // walked. Keyed by name, only the copy the walk reached first was (#883).
  const walked = new Set<string>();
  const queue: Installed[] = [];
  const reach = (name: string, installed: Installed) => {
    inClosure.add(name);
    if (walked.has(installed.dir)) return;
    walked.add(installed.dir);
    queue.push(installed);
  };
  for (const name of detected) {
    if (!projectDeclared.has(name)) continue;
    const installed = installedOf(name);
    if (installed) reach(name, installed);
  }
  // A package named in `transform: [...]` is loaded by the run as surely as one the
  // project declares, so its dependencies are walked too; it is compiled because it is
  // named, so it is not added itself. Naming a detected package there used to take it
  // out of the walk instead: react-native-flash-message, listed by a project that
  // predates detection, left its dependency react-native-iphone-screen-helper's ES
  // module uncompiled, and Node's ES module loader bound `Platform` to nothing.
  //
  // Not one an active preset shadows, or one `transform.exclude` names: neither loads its
  // real source, so its dependencies are no business of the run's. @gorhom/bottom-sheet,
  // listed by a project and shadowed by its preset, would otherwise hand @gorhom/portal
  // to Node.
  const neverSeeded = new Set<string>([...shadowed, ...neverTransform]);
  for (const name of explicit) {
    if (neverSeeded.has(name)) continue;
    const installed = installedOf(name);
    if (!installed || walked.has(installed.dir)) continue;
    walked.add(installed.dir);
    queue.push(installed);
  }
  /** A dependency or peer the walk may not take, whatever its manifest says. */
  const excluded = (dep: string): boolean =>
    skip.has(dep) ||
    dep.startsWith("@react-native/") ||
    rnOwned.has(dep) ||
    toolchain.has(dep) ||
    // A sibling that depends on the package under test would otherwise pull it
    // back in here, past the check above.
    ownsTheRun(dep);
  /**
   * Walk the queue. With `installedOnly`, only installed packages (a real path inside a
   * node_modules directory) are added: see "Workspace members the run reaches" below.
   */
  /**
   * The peers of `pkg` the walk follows, with where each is installed for it. A peer is an
   * edge when the package loads it: installed where the package resolves it, React
   * Native, and required or imported by the files its runtime entries reach
   * (runtimeImports). Whether a peer is optional decides only whether it gets installed;
   * once it resolves, the package's import loads it, as under Metro and Jest. Skipping
   * every optional peer (#883) left `expo` walked by nobody when a workspace library lists
   * it as an optional peer and imports it, so Node ran expo-modules-core and expo-asset as
   * published (#975). A required peer that is detected in its own right is followed too,
   * and so is a workspace member's own optional React Native peer, without the import
   * test (see below). For an installed package, the import test keeps out a peer nothing
   * loads: expo's optional web peers (which grew
   * one Expo app from 157 to 206 compiled packages when every optional peer into a
   * detected package was followed), and expo-constants' required `expo`, named only in its
   * config plugin, scripts and types (a library that only dev-depends on expo-constants
   * must not compile expo and get Expo's runtime). A package the project declares is
   * walked as a seed in its own right.
   */
  const loadedPeers = (
    pkg: Installed,
    alreadyReached: (dir: string) => boolean = (dir) => walked.has(dir),
    // Detection follows a required peer it detected without reading imports. The probe
    // passes false: there every installed React Native package is "detected", so only a
    // peer the runtime files import counts, required or optional.
    followDetectedRequired = true,
  ): [string, Installed][] => {
    const peers = pkg.manifest.peerDependencies;
    const peersMeta = pkg.manifest.peerDependenciesMeta as
      | Record<string, { optional?: unknown } | undefined>
      | undefined;
    const out: [string, Installed][] = [];
    for (const peer of peers && typeof peers === "object" ? Object.keys(peers as object) : []) {
      if (excluded(peer)) continue;
      const installed = dependencyOf(pkg, peer);
      // A package the walk already holds needs no reading of `pkg`'s imports to reach.
      if (!installed || alreadyReached(installed.dir)) continue;
      const optional = peersMeta?.[peer]?.optional === true;
      if (followDetectedRequired && !optional && detectedSet.has(peer)) {
        out.push([peer, installed]);
        continue;
      }
      if (!dependsOnReactNative(installed.manifest)) continue;
      // A workspace member's own peer, optional or not: declared by the project's source
      // and installed for it, it is followed without reading its imports. Workspace source
      // is TypeScript of any shape (NodeNext `./x.js` imports, a `main` naming an unbuilt
      // dist/), where a missed import would be #975 again. The import test stays for
      // installed packages, where following every optional peer compiled expo's web peers.
      if (
        (optional && !NODE_MODULES_DIR.test(pkg.dir)) ||
        runtimeImports(pkg.dir, pkg.manifest).has(peer)
      ) {
        out.push([peer, installed]);
      }
    }
    return out;
  };
  /**
   * The runtime dependencies of `pkg` the walk follows: installed, and allowed to be
   * walked. With loadedPeers, the walk's whole edge rule; the walk takes these before it
   * reads `pkg`'s imports for its peers, so a peer it reached as a dependency costs no read.
   */
  const dependencyEdges = (pkg: Installed): [string, Installed][] => {
    const out: [string, Installed][] = [];
    const deps = pkg.manifest.dependencies;
    for (const dep of deps && typeof deps === "object" ? Object.keys(deps as object) : []) {
      if (excluded(dep)) continue;
      const installed = dependencyOf(pkg, dep);
      if (!installed) continue; // declared but not installed
      // A detected package stays in the set whatever it publishes; this test is for
      // members the closure alone brings in.
      if (!inClosure.has(dep) && publishesOnlyEsm(installed.manifest)) continue;
      out.push([dep, installed]);
    }
    return out;
  };

  // Probe mode (probeTestLoads): which unloaded peers the test files' packages load.
  // A package the files import is a seed unless its real source never loads (a package an
  // active preset shadows, or one transform.exclude names); test infrastructure is a seed,
  // since @testing-library/react-native loads react-native. React Native is never an edge
  // (excluded), so a package loads it by listing it in `dependencies`, or as a peer its
  // runtime files import: loadedPeers' rule for every other peer.
  if (probeTestLoads) {
    const loaded = new Set<string>();
    const neverLoads = new Set([...shadowed, ...neverTransform]);
    const pending: Installed[] = [];
    for (const name of probeTestLoads.imports) {
      if (unloaded.has(name)) loaded.add(name);
      if (neverLoads.has(name)) continue;
      // Installed packages only. A workspace package the files import by name is not
      // followed, so a peer only it loads does not count: listing the peer in
      // devDependencies covers that layout.
      const installed = installedOf(name);
      if (installed && NODE_MODULES_DIR.test(installed.dir)) pending.push(installed);
    }
    const listsReactNative = (pkg: Installed, field: string) =>
      Object.hasOwn((pkg.manifest[field] as object | undefined) ?? {}, "react-native");
    const seen = new Set<string>();
    while (pending.length > 0 && loaded.size < unloaded.size) {
      const pkg = pending.pop() as Installed;
      if (seen.has(pkg.dir)) continue;
      seen.add(pkg.dir);
      if (
        unloaded.has("react-native") &&
        (listsReactNative(pkg, "dependencies") ||
          (listsReactNative(pkg, "peerDependencies") &&
            runtimeImports(pkg.dir, pkg.manifest, "react-native").has("react-native")))
      )
        loaded.add("react-native");
      // Its own walk, not detection's: the probe asks what loads, whatever detection holds.
      // A package it has seen is skipped: a pending peer among them was counted then.
      for (const [name, installed] of [
        ...dependencyEdges(pkg),
        ...loadedPeers(pkg, (dir) => seen.has(dir), false),
      ]) {
        if (unloaded.has(name)) loaded.add(name);
        pending.push(installed);
      }
    }
    probeTestLoads.onLoaded([...loaded]);
    return [];
  }

  // The project's Babel parser, for the undeclared workspace edge (staticImports), and its
  // results for this detection only: a source edit can add or drop an import between two
  // detections in one process (watch mode), which a process-wide memo would miss.
  let parser: Parse | false | undefined;
  const staticMemo = new Map<string, StaticImports>();
  const walk = (installedOnly: boolean) => {
    const admits = (installed: Installed) => !installedOnly || NODE_MODULES_DIR.test(installed.dir);
    while (queue.length > 0) {
      const pkg = queue.pop() as Installed;
      for (const [name, installed] of dependencyEdges(pkg)) {
        if (!walked.has(installed.dir) && admits(installed)) reach(name, installed);
      }
      for (const [peer, installed] of loadedPeers(pkg)) {
        if (admits(installed)) reach(peer, installed);
      }
      // A workspace member this workspace package imports without declaring it (#692): its
      // source imports `@w/lib`, resolved through the workspace's links, and `@w/lib` is
      // not among its dependencies or peers. Node loads `@w/lib` through this package's
      // source as surely as a declared one, so it joins the closure (ADR-0004 rule 7)
      // under the same gates a declared dependency passes; left out, Vite evaluated it for
      // the test's own import and the two copies kept separate state. Only unconditional,
      // top-level imports count (staticImports). Workspace members only, on both ends: an
      // installed package's imports are its own business, and installed targets are what
      // the walk's other edges cover. Under pnpm a member a package does not declare is
      // not linked where it can resolve it, so Node cannot load it from there either: no
      // second copy, and nothing for this edge to do.
      if (!NODE_MODULES_DIR.test(pkg.dir)) {
        const listed = (field: string) =>
          Object.keys((pkg.manifest[field] as object | undefined) ?? {});
        const declared = new Set([...listed("dependencies"), ...listed("peerDependencies")]);
        const devOnly = new Set(listed("devDependencies"));
        // The project's parser; else the one the working directory resolves (vitest-native's
        // own peer), so the edge never goes quiet for want of a parser. Measured on a
        // 50-member workspace (25 React Native, 21 files each): about 65 ms more on a cold
        // detection; each package directory is parsed once per detection.
        parser ??= babelParser(roots[0]) ?? babelParser(process.cwd()) ?? false;
        const scanned = staticImports(
          pkg.dir,
          pkg.manifest,
          parser || null,
          staticMemo,
          importScanLimit,
        );
        if (scanned.truncated)
          onImportScanTruncated?.(pkg.manifest.name as string, importScanLimit);
        for (const name of scanned.names) {
          if (declared.has(name) || excluded(name)) continue;
          const installed = dependencyOf(pkg, name);
          if (!installed || NODE_MODULES_DIR.test(installed.dir) || !admits(installed)) continue;
          if (walked.has(installed.dir)) continue;
          // The gate the declared edge applies: a member that publishes only ES modules
          // runs as published (see publishesOnlyEsm), declared or not.
          if (!inClosure.has(name) && publishesOnlyEsm(installed.manifest)) continue;
          onImportedUndeclared?.(
            pkg.manifest.name as string,
            name,
            installed.dir,
            devOnly.has(name) ? "devDependency" : "undeclared",
          );
          reach(name, installed);
        }
      }
    }
  };
  walk(false);

  // Workspace members the run reaches. A workspace library the project depends on is
  // not detected itself (its owner is the ownership track's decision, see
  // dependencyDirOf), but its dependencies run in the project's tests all the same: a
  // project that depends on `@w/ui`, which declares expo-image, loads expo-image, and
  // through its peer expo, expo-asset. Seeding the walk only from what the project
  // itself declares left those uncompiled, and Node ran expo-asset's ES module build as
  // published ("Cannot find module …/expo-asset/build/Asset.fx"). The same holds for a
  // member the run reaches through a `resolve.alias` into its source without declaring
  // it, which is also reported (onReachedUndeclared).
  // Reached: a member the project declares by name, a member an alias points into, and,
  // transitively, a member a reached one declares. Their detected runtime `dependencies`
  // seed a second walk, resolved from the member's own directory as Node resolves them,
  // under the same exclusions as every other edge. A seed that is itself a workspace
  // member is a detected one, already Node-owned. The walk then adds INSTALLED packages
  // only (a real path inside node_modules), never a workspace member: which owner a workspace
  // member has stays what it is without this (#427; the ownership track decides it), so a
  // member an RN workspace library depends on keeps running in Vite, where `vi.mock`
  // reaches its imports. It runs after the first walk has finished, so nothing the first
  // walk would add is cut short by the restriction.
  // Rejected: seeding from every workspace member (it walked what only an unrelated
  // sibling uses; see the sibling tests), detecting the reached member itself, and letting
  // the second walk add workspace members (both change a member's owner).
  const members = found.filter(
    ({ dir, manifest }) =>
      typeof manifest.name === "string" && !ownerRoots.some((root) => containsPath(dir, root)),
  );
  const memberByName = new Map(members.map((m) => [m.manifest.name as string, m]));
  const reachedMembers = new Map<string, (typeof members)[number]>();
  const reachMember = (member: (typeof members)[number]) => {
    if (reachedMembers.has(member.dir)) return;
    reachedMembers.set(member.dir, member);
    const deps = member.manifest.dependencies;
    for (const dep of deps && typeof deps === "object" ? Object.keys(deps as object) : []) {
      const other = memberByName.get(dep);
      if (other) reachMember(other);
    }
  };
  for (const name of projectDeclared) {
    const member = memberByName.get(name);
    if (member) reachMember(member);
  }
  for (const target of reachedPaths) {
    // The innermost member containing the target: nested workspaces nest their members.
    const member = members
      .filter(({ dir }) => containsPath(dir, target))
      .sort((a, b) => b.dir.length - a.dir.length)[0];
    if (!member) continue;
    // Members the project declares, and members those declare, were reached above.
    if (!reachedMembers.has(member.dir)) {
      onReachedUndeclared?.(member.manifest.name as string, member.dir);
    }
    reachMember(member);
  }
  for (const member of reachedMembers.values()) {
    const deps = member.manifest.dependencies;
    for (const dep of deps && typeof deps === "object" ? Object.keys(deps as object) : []) {
      if (excluded(dep) || !detectedSet.has(dep)) continue;
      const installed = installedFrom(member.dir, dep);
      if (installed && !walked.has(installed.dir)) reach(dep, installed);
    }
    // And the peers it loads, under the walk's own rule: a workspace library that lists
    // `expo` as an optional peer and imports it loads expo as surely as one that lists it
    // in `dependencies` (#975). A member that is not detected (its `exports` leave out
    // ./package.json) is not walked, so this is its only edge. Installed peers, or detected
    // ones, as for the dependencies above: a workspace member keeps its owner (#427).
    for (const [peer, installed] of loadedPeers(member)) {
      if (detectedSet.has(peer) || NODE_MODULES_DIR.test(installed.dir)) reach(peer, installed);
    }
  }

  walk(true);

  // experimental.ownershipModel: a declared package nothing selected whose `react-native`
  // field names source Node cannot run as it is. The shared resolver gives both module
  // systems that file (Metro's choice, ADR-0005), so it is compiled, as Metro compiles it.
  // A package compiling cannot fix still fails by name when Node loads it
  // (explainUntransformedSyntaxError).
  if (compileReactNativeFieldSource) {
    let parse: ReturnType<typeof babelParser> | false | undefined;
    // The project's own declarations only, as the closure seeds: a package only a sibling
    // declares is that sibling's business. Installed packages only: a workspace member
    // stays Vite's, so vi.mock reaches its imports (#427).
    for (const name of projectDeclared) {
      if (inClosure.has(name) || excluded(name) || ownsTheRun(name)) continue;
      if (compileReactNativeFieldSource.resolvedToMain?.includes(name)) continue;
      const installed = installedOf(name);
      if (!installed || !NODE_MODULES_DIR.test(installed.dir)) continue;
      if (installed.manifest.exports != null) continue;
      const field = installed.manifest["react-native"];
      if (typeof field !== "string") continue;
      const file = mainFieldFile(
        path.resolve(installed.dir, field),
        compileReactNativeFieldSource.platform,
        compileReactNativeFieldSource.sourceExts,
      );
      parse ??= babelParser(roots[0]) ?? false;
      if (
        file &&
        PLAIN_SOURCE.includes(path.extname(file)) &&
        parse &&
        !isPlainJavaScript(parse, file)
      ) {
        inClosure.add(name);
      }
    }
  }

  // The dependencies of detected packages that are not walked (#883): one found only by
  // the installed scan, or declared only by a sibling. Walking them grew a project that declares little and shares node_modules with
  // an app (17 to 137 packages, each scan-found package's whole closure), which is the
  // cost the scan avoided. They are reported instead, so that Node fails a file of one by
  // name, naming the package that pulled it in, when it cannot run as published.
  if (onScanFoundDependency) {
    const reported = new Set<string>();
    const pending: [Installed, string][] = [];
    for (const name of detected) {
      const installed = installedOf(name);
      if (installed && !walked.has(installed.dir)) pending.push([installed, name]);
    }
    while (pending.length > 0) {
      const [pkg, parent] = pending.pop() as [Installed, string];
      const deps = pkg.manifest.dependencies;
      for (const dep of deps && typeof deps === "object" ? Object.keys(deps as object) : []) {
        if (excluded(dep)) continue;
        const installed = dependencyOf(pkg, dep);
        if (!installed || walked.has(installed.dir) || reported.has(installed.dir)) continue;
        reported.add(installed.dir);
        if (!inClosure.has(dep)) onScanFoundDependency(installed.dir, dep, parent);
        pending.push([installed, parent]);
      }
    }
  }

  return [...inClosure].sort();
}
