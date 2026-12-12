/**
 * One real-path answer per installed file across a test worker (#1007), and none held in the
 * plugin's process.
 *
 * A worker builds several ownership policies (the ESM loader, the require hooks, the require
 * bridge, the ownership ledger). Each finds React Native's directory and its packages'
 * directories, so each is given the worker's one lookup (ownership.mjs workerPackageLookup),
 * whose real paths are the worker's held ones (installed-realpath.mjs). The plugin's process
 * outlives a config reload in watch mode, so it holds none: its policies use match.mjs's
 * defaults.
 *
 * Counted at Node's fs binding (lstat, stat, readlink, realpath): what reaches the
 * filesystem, whichever API asked.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import { expoAbsentModules } from "../src/native/expo-module-mocks.mjs";
// @ts-expect-error — runtime .mjs, no types
import { holdForThisWorker, nodeRealpath } from "../src/native/installed-realpath.mjs";
import { createNativeOwnershipPolicy, workerPackageLookup } from "../src/native/ownership.mjs";
import { workerSharedResolver } from "../src/native/shared-resolver.mjs";

// This file stands for a test worker, whose entry turns holding on. That the plugin's
// process holds nothing is installed-realpath-worker-only.test.ts.
holdForThisWorker();

const scratch = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "vn-1007-"));
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));

function write(file: string, body = "") {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  return file;
}
function linkDir(target: string, link: string) {
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
}

type Binding = Record<string, (...args: unknown[]) => unknown>;
const binding = (() => {
  const quiet = process.noDeprecation;
  process.noDeprecation = true; // process.binding is deprecated (DEP0111)
  try {
    return (process as unknown as { binding(name: string): Binding }).binding("fs");
  } finally {
    process.noDeprecation = quiet;
  }
})();

/** The fs binding calls under `under` while `run` runs, as "op path-under-it". */
function fsCalls(under: string, run: () => void) {
  const calls: string[] = [];
  const originals = new Map<string, Binding[string]>();
  for (const op of ["lstat", "stat", "readlink", "realpath"]) {
    const original = binding[op];
    originals.set(op, original);
    binding[op] = function (this: unknown, ...args: unknown[]) {
      const at = String(args[0]);
      if (at.startsWith(under)) calls.push(`${op} ${at.slice(under.length).replaceAll("\\", "/")}`);
      return original.apply(this, args);
    };
  }
  try {
    run();
  } finally {
    for (const [op, original] of originals) binding[op] = original;
  }
  return calls;
}

it("gives every worker call site the one lookup, and none of the plugin's", () => {
  // Every createNativeOwnershipPolicy call in src/: a worker's is given the worker's lookup,
  // and the plugin's process (the config, the doctor, the registry's cache check and its
  // compiler child) builds with the defaults. A new call site fails here until it is one
  // or the other.
  const src = path.join(import.meta.dirname, "../src");
  const sites: Record<string, string[]> = { worker: [], plugin: [] };
  for (const file of fs.readdirSync(src, { recursive: true }) as string[]) {
    if (!/\.(mjs|ts)$/.test(file) || /\.d\.m?ts$/.test(file)) continue;
    const text = fs.readFileSync(path.join(src, file), "utf8");
    for (let at = text.indexOf("createNativeOwnershipPolicy("); at !== -1;) {
      if (!text.slice(at - 16, at).includes("function ")) {
        // The call's arguments, to its closing parenthesis.
        let depth = 0;
        let end = at + "createNativeOwnershipPolicy".length;
        do {
          if (text[end] === "(") depth++;
          if (text[end] === ")") depth--;
          end++;
        } while (depth > 0);
        const site = file.replaceAll("\\", "/");
        const call = text.slice(at, end);
        (call.includes("...workerPackageLookup(") ? sites.worker : sites.plugin).push(site);
      }
      at = text.indexOf("createNativeOwnershipPolicy(", at + 1);
    }
  }
  expect({ worker: sites.worker.sort(), plugin: sites.plugin.sort() }).toEqual({
    worker: [
      "native/bridge.mjs",
      "native/loader.mjs",
      "native/ownership-ledger.mjs",
      "native/ownership.mjs", // workerOwnershipPolicy: the require hooks and the ESM loader
    ],
    plugin: ["cli/doctor.ts", "native/apply.ts", "native/registry.mjs", "plugin.ts"],
  });
});

it("finds React Native's directory once per worker, however many policies the worker builds", () => {
  // A pnpm install: node_modules/react-native links into the store, inside node_modules.
  const store = path.join(
    scratch,
    "app",
    "node_modules",
    ".pnpm",
    "react-native@0.0.0",
    "node_modules",
  );
  const root = path.join(scratch, "app");
  write(path.join(store, "react-native", "package.json"), '{"name":"react-native"}');
  write(path.join(root, "package.json"), "{}");
  linkDir(path.join(store, "react-native"), path.join(root, "node_modules", "react-native"));
  const lookup = workerPackageLookup(null);
  // The same instance however it is asked for, as every site asks.
  expect(workerPackageLookup()).toBe(lookup);
  const realRoot = fs.realpathSync(path.join(store, "react-native"));
  const build = (options = {}) => {
    let roots: readonly string[] = [];
    const calls = fsCalls(scratch, () => {
      roots = createNativeOwnershipPolicy({ projectRoot: root, ...options }).manifest()
        .reactNativeRoots;
    });
    expect(roots).toContain(realRoot);
    return calls;
  };
  // The first site's build reaches the filesystem; the other three sites' builds do not.
  expect(build(lookup).length).toBeGreaterThan(0);
  expect([build(lookup), build(lookup), build(lookup)]).toEqual([[], [], []]);
  // A site that bypassed the lookup would reach it again, as a build in the plugin does.
  expect(build()).toContain("lstat /app/node_modules/react-native");
});

it("gives the shared resolver the worker's real path of an installed file, after a reinstall too", () => {
  // pnpm moves a package to a new store directory on reinstall and removes the old one.
  const root = path.join(scratch, "reinstall");
  const store = path.join(scratch, "reinstall-store");
  for (const version of ["1", "2"]) {
    write(path.join(store, `l@${version}`, "package.json"), '{"name":"l","exports":"./n.js"}');
    write(path.join(store, `l@${version}`, "n.js"));
  }
  write(path.join(root, "package.json"), "{}");
  const link = path.join(root, "node_modules", "l");
  linkDir(path.join(store, "l@1"), link);
  const from = path.join(root, "app.js");
  const resolver = workerSharedResolver(
    { projectRoot: root, platform: "ios", conditions: ["node", "require"] },
    "t-1007-reinstall",
  );
  const installed = path.join(link, "n.js");
  expect(resolver.resolve("l", from)).toBe(nodeRealpath(installed));
  fs.unlinkSync(link);
  linkDir(path.join(store, "l@2"), link);
  fs.rmSync(path.join(store, "l@1"), { recursive: true });
  // A realm finds a file gone and forgets the directories it held (its ENOENT handling).
  resolver.forget("l", from);
  // One answer in the worker. The resolver reads the new manifest, but the file's real path
  // is the worker's held one, as every other caller's is, and that file is gone: it leaves
  // the request to Node's resolution instead of naming the new store's copy, which no other
  // caller in the worker would name.
  expect(nodeRealpath(installed)).toBe(path.join(store, "l@1", "n.js"));
  expect(resolver.resolve("l", from)).toBeNull();
});

it("realpaths the project once per Expo module scan, not once per package", () => {
  // The project directory is a project path, so it is not held: a scan of three Expo
  // modules reaches it as often as a scan of one (its own real path, and the node_modules
  // directory's, whose parent it is).
  const projectLstats = (app: string, modules: number) => {
    const root = path.join(scratch, app);
    write(path.join(root, "package.json"), "{}");
    for (let k = 0; k < modules; k++) {
      const pkg = path.join(root, "node_modules", `expo-${k}`);
      write(path.join(pkg, "package.json"), JSON.stringify({ name: `expo-${k}` }));
      write(path.join(pkg, "expo-module.config.json"), "{}");
    }
    const calls = fsCalls(scratch, () => expoAbsentModules(root, null));
    return calls.filter((call) => call === `lstat /${app}`);
  };
  const one = projectLstats("expo-one", 1);
  expect(one.length).toBeGreaterThan(0);
  expect(projectLstats("expo-three", 3).length).toBe(one.length);
});
