// Turns the native engine's two worst failure moments — a Babel crash while
// transforming a file, and Node choking on untranspiled JSX/Flow from an
// externalized package — into errors that name the package and say what to do.
// Pure functions; used by transform.mjs and hooks.mjs, unit-tested directly.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { docsUrl } from "../docs-url.mjs";
import { VitestNativeError } from "../errors.mjs";
import { projectContext } from "../context.mjs";
import {
  hasKnownExtension,
  listDirectory,
  METRO_SOURCE_EXTS,
  resolvePlatformFile,
} from "./resolve.mjs";
import { moduleAst } from "./transform.mjs";

/** The npm package name owning `file`, from its deepest node_modules segment, or null. */
export function packageNameFromPath(file) {
  const norm = String(file).replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/node_modules/");
  if (idx === -1) return null;
  const rest = norm.slice(idx + "/node_modules/".length);
  const segs = rest.split("/");
  if (!segs[0]) return null;
  if (segs[0].startsWith("@")) return segs[1] ? `${segs[0]}/${segs[1]}` : segs[0];
  return segs[0];
}

/**
 * Decorate a Babel failure from transformRN with the file, platform, and owning
 * package, preserving the original message (Babel's includes a code frame) and
 * chaining the original error as `cause`.
 */
export function decorateTransformError(err, file, platform) {
  const pkg = packageNameFromPath(file);
  const subject = pkg ? `'${pkg}' (${file})` : `${file}`;
  const hint = pkg
    ? `The React Native Babel preset could not parse this file from ${pkg}. ` +
      `If this happens on a package you added to transform: [...], the package may ` +
      `ship syntax the preset can't handle — please report it at ` +
      `https://github.com/danfry1/vitest-native/issues with the error below.`
    : `The React Native Babel preset could not parse this file.`;
  const wrapped = new Error(
    `[vitest-native] Failed to transform ${subject} for platform '${platform}'.\n` +
      `${hint}\n\n${err && err.message ? err.message : String(err)}`,
    { cause: err },
  );
  wrapped.name = err && err.name ? err.name : "Error";
  return wrapped;
}

// Node's SyntaxError messages when it compiles untranspiled JSX / Flow / TS.
// "Unexpected token '<'" = JSX; "Unexpected identifier" / "Unexpected reserved
// word" commonly = type annotations or `import type`.
const UNTRANSPILED_SYNTAX =
  /Unexpected token '?<'?|Unexpected identifier|Unexpected reserved word|Missing initializer in const|Unexpected token ':'/;

// Node's ReferenceError when a MIXED-SYNTAX file runs: top-level `import` makes the
// CJS parse fail, Node retries the file as an ES module (require(esm)), and the
// CommonJS half then dereferences a wrapper variable that ESM scope never defines.
// Metro compiles both halves, so packages ship this shape — react-native-worklets'
// lib/module/mock.js ends in `module.exports = ...` under a header of `import`s.
// It is the runtime sibling of the SyntaxError class above: same cause, same fix,
// but it parses cleanly and so fails AFTER compilation, as a ReferenceError.
const ESM_SCOPE_REFERENCE =
  /\b(?:module|exports|require|__dirname|__filename) is not defined in ES module scope/;

/**
 * When Node throws compiling or running a node_modules file that vitest-native did
 * NOT transform, explain the (very common) real cause: the package ships source
 * only Metro can run — untranspiled JSX/Flow/TS (a SyntaxError), or mixed
 * ESM-import/CommonJS-exports (a ReferenceError from the require(esm) retry) —
 * and needs to be added to `transform: [...]`.
 * Returns a decorated error, or null when the failure doesn't match the pattern.
 */
export function explainUntransformedSyntaxError(err, file) {
  if (!untranspiledFailure(err)) return null;
  return untransformedError(err, file);
}

/** Node's failure on source it can't run as published: the two shapes above. */
function untranspiledFailure(err) {
  return (
    !!err &&
    // Already explained, for the file that failed: a file that requires it ran, and is not
    // to blame.
    !String(err.message).startsWith("[vitest-native]") &&
    ((err.name === "SyntaxError" && UNTRANSPILED_SYNTAX.test(String(err.message))) ||
      (err.name === "ReferenceError" && ESM_SCOPE_REFERENCE.test(String(err.message))))
  );
}

/**
 * When Node cannot run `file` as published, and nothing in it ran (it could not compile
 * it, or could not link it as an ES module), and the file belongs to a dependency of a
 * detected package that is not walked (#883: found only by the installed scan, or
 * declared only by a sibling), the error names that dependency and the package that pulled it in, with
 * the option that compiles it. `entries` is the context's scanFoundDependencies:
 * `[dir, name, parent]`. Null otherwise.
 *
 * Not compiled on demand instead: compiling only when Node fails is excluded (ADR-0006),
 * and it would make the dependency Node-compiled for this load while Vite, for a test's
 * own import of it, still owns and compiles it on its side: two instances.
 */
export function explainUncompiledDependency(err, file, entries) {
  if (!entries?.length) return null;
  // The file Node could not compile or link, or the dependency's file whose import it could
  // not resolve: any of its files, however deep in the ES module graph the CommonJS load
  // entered.
  const failed = compileFailure(err, file)
    ? file
    : (linkedExportSource(err, file, entries) ?? unlinkedImporter(err));
  if (!failed) return null;
  const norm = String(failed).replace(/\\/g, "/");
  const name = packageNameFromPath(norm);
  if (!name) return null;
  const at = norm.lastIndexOf("/node_modules/") + "/node_modules/".length;
  const dir = norm.slice(0, at + name.length);
  const entry = entries.find(([d]) => d.replace(/\\/g, "/") === dir);
  if (!entry) return null;
  // The directory as recorded, in the platform's own spelling.
  const [recorded, dep, parent] = entry;
  return new VitestNativeError(
    "UNDECLARED_DEPENDENCY_UNCOMPILED",
    `'${dep}' (${recorded}) ships source Node can't run directly (${err.message.split("\n")[0]} in ${failed}). ` +
      `It is a dependency of '${parent}', an installed React Native package this project ` +
      `does not declare, and vitest-native compiles the dependencies of the packages a ` +
      `project declares. Compile it:\n\n` +
      `  reactNative({ transform: ['${dep}'] })\n\n` +
      `in your vitest config, or declare '${parent}' in your package.json dependencies.`,
    { cause: err, docs: docsUrl("/guide/errors#UNDECLARED_DEPENDENCY_UNCOMPILED") },
  );
}

/**
 * Node could not compile `file`: an untranspiled-source SyntaxError (JSX, Flow, TypeScript)
 * with no stack frame inside the file. A SyntaxError the file throws as it runs, such as
 * `JSON.parse` of HTML, has one, and is the file's own error.
 */
function compileFailure(err, file) {
  return err?.name === "SyntaxError" && untranspiledFailure(err) && !ranIn(err, file);
}

/** The error has a stack frame inside `file`: the file ran, and threw it itself. */
function ranIn(err, file) {
  return String(err.stack ?? "")
    .split("\n")
    .some((line) => line.trimStart().startsWith("at ") && line.includes(`${file}:`));
}

/** Node's link error for an import of a name the imported module does not export. */
const UNLINKED_EXPORT =
  /^The requested module '([^']+)' does not provide an export named '([^']+)'/;
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?)$/;
const DECLARATION_FILE = /\.d\.[cm]?ts$/;
const MAX_LINK_SCAN_ENTRIES = 5000;

/**
 * Node loaded `file` as an ES module (require(esm)) and could not link its graph: an import
 * names an export the module it resolved to does not provide. Linking runs before any
 * module of the graph does, so nothing ran, and the error names neither the importer nor
 * the package. That is a dependency loaded as published when its source does provide the
 * name: a platform file resolved in place of the one that exports it, or an ES module build
 * whose exports Node loses across its CommonJS boundary (#975: expo-modules-core's
 * `./EventEmitter`, which exports `EventEmitter`). Compiled to CommonJS, the import is a
 * property read.
 *
 * The evidence is the import itself. An importer is a file that imports or re-exports the
 * name from the requested module, by that exact specifier. Its request is resolved from the
 * importer's directory as the engine resolves it for a compiled load (requestTarget:
 * platform suffixes and extensions in Metro's order). The file it resolves to must export
 * the name, read by Babel's parser, so an alias, a type-only export or commented-out code
 * is not mistaken for it, and neither is another file of the same name. That file is returned,
 * so the error names the package that owns it, which may not be `file`'s. With no such
 * file, the export is genuinely missing and Node's own error stands, because compiling
 * cannot fix it. Without a project's @babel/core on this thread nothing is attributed.
 *
 * Only a relative request is considered. A stack frame inside `file` means it ran, and the
 * error is its own. The search covers the linked packages (linkedPackages) and stops after
 * MAX_LINK_SCAN_ENTRIES directory entries in all, of any kind. It runs only when a load
 * has already failed.
 */
function linkedExportSource(err, file, entries) {
  if (err?.name !== "SyntaxError" || String(err.message).startsWith("[vitest-native]")) {
    return null;
  }
  const found = UNLINKED_EXPORT.exec(String(err.message));
  if (!found || !found[1].startsWith(".") || ranIn(err, file)) return null;
  const [, request, name] = found;
  const budget = { entries: MAX_LINK_SCAN_ENTRIES };
  const platform = projectContext()?.platform ?? "ios";
  for (const dir of linkedPackages(file, entries)) {
    for (const importer of sourceFiles(dir, budget)) {
      const text = fs.readFileSync(importer, "utf8");
      if (!text.includes(request)) continue;
      const ast = moduleAst(text, importer);
      if (!ast || !importsName(ast, request, name)) continue;
      const target = requestTarget(path.dirname(importer), request, platform);
      if (target === null || !SOURCE_FILE.test(target)) continue;
      const targetAst = moduleAst(fs.readFileSync(target, "utf8"), target);
      if (targetAst && exportedNames(targetAst).has(name)) return target;
    }
  }
  return null;
}

/** Whether `ast` imports, or re-exports, `name` from `request` as a value. */
function importsName(ast, request, name) {
  return ast.program.body.some((node) => {
    if (node.source?.value !== request) return false;
    if (node.type === "ImportDeclaration" && node.importKind !== "type") {
      return node.specifiers.some(
        (spec) =>
          (spec.type === "ImportDefaultSpecifier" && name === "default") ||
          (spec.type === "ImportSpecifier" &&
            spec.importKind !== "type" &&
            nameOf(spec.imported) === name),
      );
    }
    if (node.type === "ExportNamedDeclaration" && node.exportKind !== "type") {
      return node.specifiers.some(
        (spec) =>
          spec.type === "ExportSpecifier" &&
          spec.exportKind !== "type" &&
          nameOf(spec.local) === name,
      );
    }
    return false;
  });
}

/**
 * The value names `ast` exports itself: declarations, specifiers under their exported
 * name, and `default`. Not `export *`, whose names live in another module, and no
 * type-only or `declare` export.
 */
function exportedNames(ast) {
  const names = new Set();
  for (const node of ast.program.body) {
    if (node.type === "ExportDefaultDeclaration") names.add("default");
    if (node.type !== "ExportNamedDeclaration" || node.exportKind === "type") continue;
    const decl = node.declaration;
    if (decl && !decl.declare) {
      if (decl.type === "VariableDeclaration") {
        for (const d of decl.declarations) bindingNames(d.id, names);
      } else if (
        decl.id &&
        ["FunctionDeclaration", "ClassDeclaration", "TSEnumDeclaration"].includes(decl.type)
      ) {
        names.add(decl.id.name);
      }
    }
    for (const spec of node.specifiers) {
      if (spec.exportKind === "type") continue;
      if (spec.type === "ExportSpecifier" || spec.type === "ExportNamespaceSpecifier") {
        names.add(nameOf(spec.exported));
      }
    }
  }
  return names;
}

/** The names a declaration's binding pattern introduces, added to `names`. */
function bindingNames(id, names) {
  if (!id) return;
  if (id.type === "Identifier") names.add(id.name);
  else if (id.type === "ObjectPattern") {
    for (const p of id.properties)
      bindingNames(p.type === "RestElement" ? p.argument : p.value, names);
  } else if (id.type === "ArrayPattern") {
    for (const e of id.elements) bindingNames(e?.type === "RestElement" ? e.argument : e, names);
  } else if (id.type === "AssignmentPattern") bindingNames(id.left, names);
}

/** An import or export specifier's name: an identifier, or a string (`export { "a-b" }`). */
function nameOf(node) {
  return node?.type === "StringLiteral" ? node.value : node?.name;
}

/**
 * The file `request` names from `dir` as the engine resolves it for a compiled load: with a
 * known extension, that file; without, its platform variant in Metro's order
 * (resolvePlatformFile) or the directory's index. Null when nothing exists.
 */
function requestTarget(dir, request, platform) {
  const base = path.resolve(dir, request);
  if (hasKnownExtension(request, METRO_SOURCE_EXTS, [])) {
    return fs.statSync(base, { throwIfNoEntry: false })?.isFile() ? base : null;
  }
  return resolvePlatformFile(base, platform);
}

/**
 * The packages the graph Node entered at `file` can hold: `file`'s own, then, breadth
 * first, the dependencies and peers of each, found as Node finds a package (the nearest
 * `node_modules/<name>`, in Node's spelling). Only recorded ones (`entries`) are followed
 * past the first: a compiled package's imports load compiled. Own package first, so a
 * name both define is attributed to the one Node entered.
 */
function linkedPackages(file, entries) {
  const recorded = new Set(entries.map(([dir]) => fs.realpathSync(dir)));
  const norm = String(file).replace(/\\/g, "/");
  const name = packageNameFromPath(norm);
  if (!name) return [];
  const at = norm.lastIndexOf("/node_modules/") + "/node_modules/".length;
  const start = fs.realpathSync(norm.slice(0, at + name.length));
  const order = [start];
  const seen = new Set(order);
  for (let i = 0; i < order.length; i++) {
    const dir = order[i];
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
    const names = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies });
    for (const dep of names) {
      const found = nearestPackage(dir, dep);
      if (found === null || seen.has(found) || !recorded.has(found)) continue;
      seen.add(found);
      order.push(found);
    }
  }
  return order;
}

/** The directory Node loads `name` from, required from inside `dir`, or null. */
function nearestPackage(dir, name) {
  for (let at = dir; ; at = path.dirname(at)) {
    const candidate = path.join(at, "node_modules", name);
    // Node's loader spelling, as `recorded` holds it, so a symlinked store compares equal.
    if (fs.existsSync(path.join(candidate, "package.json"))) return fs.realpathSync(candidate);
    if (path.dirname(at) === at) return null;
  }
}

/**
 * The source files under `dir`, read through listDirectory. Not in a nested node_modules,
 * a hidden directory or a symlink, and no declaration files (`.d.ts`, `.d.mts`, `.d.cts`).
 * Every directory entry, of any kind, spends one of `budget.entries`; at zero it stops.
 */
function* sourceFiles(dir, budget) {
  const pending = [dir];
  while (pending.length > 0) {
    const at = pending.pop();
    for (const [entry, symlink] of listDirectory(at) ?? []) {
      if (budget.entries-- <= 0) return;
      if (symlink || entry.startsWith(".") || entry === "node_modules") continue;
      const full = path.join(at, entry);
      if (SOURCE_FILE.test(entry) && !DECLARATION_FILE.test(entry)) yield full;
      else if (!SOURCE_FILE.test(entry)) pending.push(full); // A file here lists as empty.
    }
  }
}

/**
 * Node loaded a file as an ES module (require(esm)) and could not link one of its imports:
 * a relative import that leaves out `.js` or `/index.js`, which only a bundler resolves
 * (expo-asset's `export * from './Asset'`). No module of the graph ran. Returns the file
 * whose import failed, which can be any file of the package, not only the one `require`
 * entered; null for anything else.
 */
function unlinkedImporter(err) {
  // Not "Cannot find package": a bare specifier that is not installed, which compiling
  // the importer cannot fix.
  const pattern =
    err?.code === "ERR_MODULE_NOT_FOUND"
      ? /^Cannot find module '([^']+)' imported from (.+)$/m
      : err?.code === "ERR_UNSUPPORTED_DIR_IMPORT"
        ? /^Directory import '([^']+)' is not supported resolving ES modules imported from (.+)$/m
        : null;
  const found = pattern?.exec(String(err.message));
  if (!found) return null;
  const asPath = (value) => (value.startsWith("file:") ? fileURLToPath(value) : value);
  const missing = asPath(found[1]);
  // Only a request a bundler resolves and Node's ES module resolution does not: the file
  // with `.js` added, or the directory's index. A typo resolves nowhere.
  if (!fs.existsSync(`${missing}.js`) && !fs.existsSync(path.join(missing, "index.js"))) {
    return null;
  }
  return asPath(found[2].trim());
}

function untransformedError(err, file) {
  const pkg = packageNameFromPath(file);
  if (!pkg) return null;
  const cause =
    err.name === "ReferenceError"
      ? `This usually means the package publishes mixed ES-module/CommonJS source ` +
        `that only a bundler like Metro can run.`
      : `This usually means the package publishes untranspiled JSX, Flow, or TypeScript.`;
  const Ctor = err.name === "ReferenceError" ? ReferenceError : SyntaxError;
  const wrapped = new Ctor(
    `[vitest-native] '${pkg}' shipped source Node can't run directly ` +
      `(${err.message} in ${file}).\n` +
      `${cause} ` +
      `Ask vitest-native to transform it:\n\n` +
      `  reactNative({ transform: ['${pkg}'] })\n\n` +
      `in your vitest config. See ${docsUrl("/guide/mocking#packages-that-ship-untranspiled-source")}`,
    { cause: err },
  );
  return wrapped;
}
