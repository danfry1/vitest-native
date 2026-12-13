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
// requires, once. A second copy is the package ENTERED by Node's require from outside it
// (another package, or a project file's require) while Vite runs files of it. So Node's
// side records a file only when a module of another package, or of the project, required
// it; Vite's side is every module it ran itself. They are compared once each test file
// has run. Both sides are real paths already (Node resolves to real paths, Vite's ids are
// real paths), so the package root comes from the path alone: a pnpm link and its target
// are one package, two nested versions are two. No resolution or file-system call is
// added.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { nodeDispatch } from "./node-dispatch.mjs";
import { VitestNativeError } from "./errors.mjs";
import { docsUrl } from "./docs-url.mjs";
import { projectContext } from "./context.mjs";

const CHANNEL = "mock-packages";
const NODE_MODULES = "/node_modules/";
// Case-insensitive by default on macOS and Windows: keys are folded there.
const FOLD_CASE = process.platform === "darwin" || process.platform === "win32";
// The test runtime and this engine run in both module systems by design.
const RESIDENT = new Set(["vitest", "chai", "vitest-native"]);
const ENGINE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The installed package a file belongs to, from its path alone: the last
 * `node_modules/<name>` (or `node_modules/@scope/<name>`) segment. Null for a file
 * outside `node_modules`, or in a dot directory there (`.vite`, `.cache`).
 *
 * @param {string} file  a real path
 * @returns {{ key: string, name: string, root: string } | null}
 */
export function installedPackageOf(file) {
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

/**
 * The ledger: `recordNode(file, parent)` for each file Node evaluates, with the file of
 * the module that required it (null for none), and `check(viteFiles)`
 * with the files Vite has evaluated, which reports each package found on both sides
 * once. `mode` 'error' throws PACKAGE_LOADED_TWICE for the first such package.
 *
 * @param {{ mode?: "warn" | "error", exempt?: (file: string) => boolean,
 *   warn?: (message: string) => void }} [options]
 */
export function createMockPackageLedger({
  mode = "warn",
  exempt = () => false,
  warn = (message) => console.warn(message),
} = {}) {
  const node = new Map();
  const reported = new Set();
  const reports = [];
  return {
    reports,
    recordNode(file, parent) {
      // Loaded for Vite (no requiring module), or from inside its own package: no entry.
      if (typeof parent !== "string") return;
      const pkg = installedPackageOf(file);
      if (pkg === null || node.has(pkg.key) || RESIDENT.has(pkg.name)) return;
      if (installedPackageOf(parent)?.key === pkg.key || exempt(file)) return;
      // The file as the package's name and a subpath (`react-native-svg/lib/commonjs/index.js`).
      const entry = pkg.name + file.replace(/\\/g, "/").slice(pkg.root.length);
      node.set(pkg.key, { name: pkg.name, file, entry, parent });
    },
    check(viteFiles) {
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

function packageLoadedTwice({ name, viteFile, nodeFile, nodeEntry, requiredBy }) {
  const find = `/^${name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}$/`;
  return new VitestNativeError(
    "PACKAGE_LOADED_TWICE",
    `'${name}' is loaded twice in this worker: Vite runs ${viteFile}, and ${requiredBy} ` +
      `requires it through Node, which loads ${nodeFile}. The two copies have separate ` +
      `module state, so what that file gets from '${name}' is not what the test imports ` +
      `(Jest loads one copy). To give it one owner, point Vite at the build Node loads, ` +
      `so Node runs both: resolve.alias [{ find: ${find}, replacement: '${nodeEntry}' }]. ` +
      `reactNative({ ownership: 'error' }) makes this an error.`,
    { docs: docsUrl("/guide/errors#PACKAGE_LOADED_TWICE") },
  );
}

/**
 * The worker's ledger, installed once (its state lives on the dispatcher's channel, so a
 * second instance of this module shares it). Records what Node evaluates from now on.
 */
export function installMockPackageLedger() {
  const channel = nodeDispatch().channel(CHANNEL);
  if (channel.ledger) return channel.ledger;
  const guard = projectContext()?.ownershipGuard;
  const mode = guard?.mode === "error" ? "error" : "warn";
  const allow = (guard?.allow ?? []).map((entry) => path.resolve(entry.path));
  const within = (file, dir) => file === dir || file.startsWith(`${dir}${path.sep}`);
  const ledger = createMockPackageLedger({
    mode,
    exempt: (file) => within(file, ENGINE_DIR) || allow.some((dir) => within(file, dir)),
  });
  nodeDispatch().onNodeEvaluation(({ filename, parent }) => ledger.recordNode(filename, parent));
  channel.ledger = ledger;
  return ledger;
}

/**
 * The files Vite's module runner has evaluated in this worker (or started to): inlined
 * modules only, not the ones it handed to Node.
 */
export function viteEvaluatedFiles() {
  const graph = globalThis.__vitest_worker__?.evaluatedModules;
  const files = [];
  for (const [file, nodes] of graph?.fileToModulesMap ?? []) {
    for (const node of nodes) {
      if ((node.evaluated || node.promise) && !(node.meta && "externalize" in node.meta)) {
        files.push(file);
        break;
      }
    }
  }
  return files;
}
