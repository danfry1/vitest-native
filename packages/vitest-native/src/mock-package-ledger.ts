// Under the mock engine, one installed package run by both module systems in a worker
// (#1011). Vite runs what it inlines (a package whose `react-native` field names its
// TypeScript source), and Node's require, from a library Vitest externalizes, follows
// `main` to the package's compiled build. The two copies share no module state, so the
// library's exports are not the ones the test imports. Jest loads one copy.
//
// The ownership guard (native/ownership-ledger.mjs) compares one FILE across the module
// systems; here they load different files of one package, so this compares packages.
// One package's files split between the two is not a second copy: Vite hands Node a
// plain `.js` file inside a package it inlines, and Node then loads that file and what it
// requires, once. A second copy is the package ENTERED by Node from outside it (another
// package's or a project file's require, or an import Node's ESM loader runs) while Vite
// runs files of it. So Node's side records a file a module of another package, or of the
// project, required, and a file Node loaded with no requiring module that Vite did not
// hand over (its graph names each file it gave Node): Node's ESM loader reached it, from
// an externalized ES module or an `import()`. JSON holds no module state and is not
// recorded. Vite's side is every script it ran itself, not an asset or stylesheet stub.
// They are compared once each test file has run. Both sides are real paths already (Node resolves to real paths, Vite's ids are
// real paths), so the package root comes from the path alone: a pnpm link and its target
// are one package, two nested versions are two. No resolution or file-system call is
// added.
//
// Bundled into the mock setup, which runs again for every test file: a module of its own
// would be fetched (a read and five realpaths) or compiled once per file, and each module
// the setup imports that it did not import before costs a resolution per file. So it
// imports only what the setup already does (context.mjs); the error types are required
// when there is something to report, and the dispatcher is the one the worker's preload
// installed (native/export-condition-recovery-preload.mjs), reached by its global.
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { projectContext } from "./context.mjs";

// The parts of the engine's Node dispatcher (node-dispatch.mjs) the ledger uses.
interface Dispatch {
  channel(name: string): { ledger?: MockPackageLedger };
  onNodeEvaluation(
    listener: (event: { filename: string; parent: string | null; via: string }) => void,
  ): void;
}

export interface PackageReport {
  name: string;
  viteFile: string;
  nodeFile: string;
  nodeEntry: string;
  // The requiring file, or null when Node's ESM loader reached the package.
  requiredBy: string | null;
}

export interface MockPackageLedger {
  reports: PackageReport[];
  recordNode(file: string, parent: string | null, via?: string): void;
  check(viteFiles: Iterable<string>, handedOff?: ReadonlySet<string>): void;
}

// The dispatcher, as the preload installed it; required (once) only where no preload ran.
function dispatch(): Dispatch {
  const installed = (globalThis as Record<symbol, Dispatch | undefined>)[
    Symbol.for("vitest-native.node-dispatch")
  ];
  if (installed) return installed;
  const { nodeDispatch } = createRequire(import.meta.url)("./node-dispatch.mjs") as {
    nodeDispatch: () => Dispatch;
  };
  return nodeDispatch();
}

const CHANNEL = "mock-packages";
const NODE_MODULES = "/node_modules/";
// Case-insensitive by default on macOS and Windows: keys are folded there.
const FOLD_CASE = process.platform === "darwin" || process.platform === "win32";
// A module Vite runs that can hold state: script, not an asset or stylesheet stub.
const SCRIPT = /\.[cm]?[jt]sx?$/i;
// The test runtime and this engine run in both module systems by design.
const RESIDENT = new Set(["vitest", "chai", "vitest-native"]);
const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// A file's spelling for comparing Node's paths with Vite's.
export function fileKey(file: string): string {
  const forward = file.replace(/\\/g, "/");
  return FOLD_CASE ? forward.toLowerCase() : forward;
}

// The files a package's manifest names as its entry, for require or import: every path
// its root `exports` lists under any condition, and `main` as Node would complete it
// (fileKey spelling). One read, of the manifest, only for a package the ESM-hand-off skip
// would otherwise cover.
function entryFiles(root: string): Set<string> {
  const files = new Set<string>();
  let manifest: { main?: unknown; exports?: unknown };
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  } catch {
    return files;
  }
  const add = (rel: string) => files.add(fileKey(path.join(root, rel)));
  const walk = (value: unknown) => {
    if (typeof value === "string") add(value);
    else if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === "object") Object.values(value).forEach(walk);
  };
  const { exports } = manifest;
  if (exports !== null && typeof exports === "object" && !Array.isArray(exports)) {
    const keys = Object.keys(exports);
    walk(keys.some((k) => k.startsWith(".")) ? (exports as Record<string, unknown>)["."] : exports);
  } else walk(exports);
  const main = typeof manifest.main === "string" ? manifest.main : "index.js";
  for (const rel of [main, `${main}.js`, `${main}.json`, `${main}/index.js`, "index.js"]) add(rel);
  return files;
}

// The installed package a file belongs to, from its path alone: the last
// `node_modules/<name>` (or `node_modules/@scope/<name>`) segment. Null for a file
// outside `node_modules`, or in a dot directory there (`.vite`, `.cache`).
//
// `file` is a real path.
export function installedPackageOf(
  file: unknown,
): { key: string; name: string; root: string } | null {
  if (typeof file !== "string") return null;
  let forward = file.replace(/\\/g, "/");
  if (/^[a-z]:\//.test(forward)) forward = forward[0].toUpperCase() + forward.slice(1);
  const at = forward.lastIndexOf(NODE_MODULES);
  if (at === -1) return null;
  const start = at + NODE_MODULES.length;
  const first = forward.indexOf("/", start);
  if (first === -1 || forward[start] === ".") return null;
  let end = first;
  if (forward[start] === "@") {
    end = forward.indexOf("/", first + 1);
    if (end === -1) return null;
  }
  const name = forward.slice(start, end);
  const root = forward.slice(0, end);
  return { key: FOLD_CASE ? root.toLowerCase() : root, name, root };
}

// The ledger: `recordNode(file, parent, via)` for each file Node evaluates, with the file
// of the module that required it (null for none), and `check(viteFiles, handedOff)` with
// the files Vite has evaluated and those it handed to Node (fileKey spelling), which
// reports each package found on both sides once. `mode` 'error' throws PACKAGE_LOADED_TWICE for the first such package.
export function createMockPackageLedger({
  mode = "warn",
  exempt = () => false,
  warn = (message) => console.warn(message),
}: {
  mode?: "warn" | "error";
  exempt?: (file: string) => boolean;
  warn?: (message: string) => void;
} = {}): MockPackageLedger {
  const node = new Map<
    string,
    { name: string; file: string; entry: string; parent: string | null }
  >();
  const reported = new Set<string>();
  const reports: PackageReport[] = [];
  // Loads with no requiring module, sorted out at check: Vite's hand-offs, or Node's ESM
  // loader's. `loadedAsCommonJs` keeps every file this worker's Node loaded as CommonJS,
  // whatever loaded it (fileKey spelling): a hand-off among them is CommonJS, and any
  // other is an ES module Node imported.
  let parentless: string[] = [];
  const loadedAsCommonJs = new Set<string>();
  const enter = (file: string, parent: string | null) => {
    const pkg = installedPackageOf(file);
    if (pkg === null || node.has(pkg.key) || RESIDENT.has(pkg.name)) return;
    // From inside its own package: no entry.
    if ((parent !== null && installedPackageOf(parent)?.key === pkg.key) || exempt(file)) return;
    // The file as the package's name and a subpath (`react-native-svg/lib/commonjs/index.js`).
    const entry = pkg.name + file.replace(/\\/g, "/").slice(pkg.root.length);
    node.set(pkg.key, { name: pkg.name, file, entry, parent });
  };
  return {
    reports,
    recordNode(file: string, parent: string | null, via?: string) {
      if (via === "json") return;
      if (via !== "require-esm") loadedAsCommonJs.add(fileKey(file));
      if (typeof parent === "string") enter(file, parent);
      else parentless.push(file);
    },
    check(viteFiles: Iterable<string>, handedOff: ReadonlySet<string> = new Set()) {
      if (parentless.length > 0) {
        // A package's ES module that Vite handed to Node imports the package's own files
        // through Node's ESM loader, with no requiring module: its own code, not an entry.
        // The package's entry (its `exports` or `main`) is never that: reached with no
        // requiring module, it is a second copy, as from a library's import().
        const esmHandedOff = new Set<string>();
        for (const file of handedOff) {
          const pkg = loadedAsCommonJs.has(file) ? null : installedPackageOf(file);
          if (pkg !== null) esmHandedOff.add(pkg.key);
        }
        const entries = new Map<string, Set<string>>();
        for (const file of parentless) {
          if (handedOff.has(fileKey(file))) continue;
          const pkg = installedPackageOf(file);
          if (pkg !== null && esmHandedOff.has(pkg.key)) {
            let entry = entries.get(pkg.key);
            if (entry === undefined) entries.set(pkg.key, (entry = entryFiles(pkg.root)));
            if (!entry.has(fileKey(file))) continue;
          }
          enter(file, null);
        }
        parentless = [];
      }
      for (const file of viteFiles) {
        const pkg = installedPackageOf(file);
        if (pkg === null) continue;
        const held = node.get(pkg.key);
        if (held === undefined || reported.has(pkg.key) || exempt(file)) continue;
        reported.add(pkg.key);
        const report = {
          name: pkg.name,
          viteFile: file,
          nodeFile: held.file,
          nodeEntry: held.entry,
          requiredBy: held.parent,
        };
        reports.push(report);
        const error = packageLoadedTwice(report);
        if (mode === "error") throw error;
        warn(error.message);
      }
    },
  };
}

function packageLoadedTwice({ name, viteFile, nodeFile, nodeEntry, requiredBy }: PackageReport) {
  const require = createRequire(import.meta.url);
  const { VitestNativeError } = require("./errors.mjs") as typeof import("./errors.mjs");
  const { docsUrl } = require("./docs-url.mjs") as typeof import("./docs-url.mjs");
  const find = `/^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`;
  return new VitestNativeError(
    "PACKAGE_LOADED_TWICE",
    `'${name}' is loaded twice in this worker: Vite runs ${viteFile}, and ` +
      (requiredBy === null
        ? `an import Node runs (from a module Vite hands to Node) reaches it, `
        : `${requiredBy} requires it through Node, `) +
      `which loads ${nodeFile}. The two copies have separate ` +
      `module state, so what that file gets from '${name}' is not what the test imports ` +
      `(Jest loads one copy). To give it one owner, point Vite at the build Node loads, ` +
      `so Node runs both: resolve.alias [{ find: ${find}, replacement: '${nodeEntry}' }]. ` +
      `reactNative({ ownership: 'error' }) makes this an error.`,
    { docs: docsUrl("/guide/errors#PACKAGE_LOADED_TWICE") },
  );
}

// The worker's ledger, installed once (its state lives on the dispatcher's channel, so a
// second instance of this module shares it). Records what Node evaluates from now on.
export function installMockPackageLedger(): MockPackageLedger {
  const channel = dispatch().channel(CHANNEL);
  if (channel.ledger) return channel.ledger;
  const guard = projectContext()?.ownershipGuard;
  const mode = guard?.mode === "error" ? "error" : "warn";
  const allow = (guard?.allow ?? []).map((entry) => path.resolve(entry.path));
  const within = (file: string, dir: string) =>
    file === dir || file.startsWith(`${dir}${path.sep}`);
  const ledger = createMockPackageLedger({
    mode,
    exempt: (file) => within(file, ENGINE_DIR) || allow.some((dir) => within(file, dir)),
  });
  dispatch().onNodeEvaluation(({ filename, parent, via }) =>
    ledger.recordNode(filename, parent, via),
  );
  channel.ledger = ledger;
  return ledger;
}

// Vite's module runner in this worker: `files`, the scripts it has evaluated (or started
// to) itself, and `handedOff`, the files it gave Node to load (fileKey spelling).
interface GraphNode {
  evaluated?: boolean;
  promise?: unknown;
  meta?: object;
}

export function viteModules(): { files: string[]; handedOff: Set<string> } {
  const graph = (
    globalThis as {
      __vitest_worker__?: { evaluatedModules?: { fileToModulesMap?: Map<string, Set<GraphNode>> } };
    }
  ).__vitest_worker__?.evaluatedModules;
  const files: string[] = [];
  const handedOff = new Set<string>();
  for (const [file, nodes] of graph?.fileToModulesMap ?? []) {
    let ran = false;
    for (const node of nodes) {
      const external = (node.meta as { externalize?: unknown } | undefined)?.externalize;
      if (typeof external === "string") {
        handedOff.add(fileKey(external.startsWith("file:") ? fileURLToPath(external) : external));
      } else if (!ran && (node.evaluated || node.promise) && SCRIPT.test(file)) {
        ran = true;
        files.push(file);
      }
    }
  }
  return { files, handedOff };
}
