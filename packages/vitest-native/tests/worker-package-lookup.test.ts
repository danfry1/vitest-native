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
import { projectContext } from "../src/context.mjs";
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
  const lookup = workerPackageLookup();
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

/** A pnpm-shaped install of `name` under `root`: each version's copy in node_modules/.pnpm. */
function pnpmPackage(root: string, name: string, manifest: object, files: string[]) {
  const copy = (version: string) =>
    path.join(
      root,
      "node_modules",
      ".pnpm",
      `${name.replace("/", "+")}@${version}`,
      "node_modules",
      name,
    );
  for (const version of ["1", "2"]) {
    write(path.join(copy(version), "package.json"), JSON.stringify({ name, ...manifest }));
    for (const file of files) write(path.join(copy(version), file));
  }
  write(path.join(root, "package.json"), "{}");
  const link = path.join(root, "node_modules", name);
  linkDir(copy("1"), link);
  return {
    link,
    real: (version: string) => fs.realpathSync(copy(version)),
    // pnpm moves a package to a new store directory on reinstall, and removes the old one.
    reinstall({ removeOld = true } = {}) {
      fs.unlinkSync(link);
      linkDir(copy("2"), link);
      if (removeOld) fs.rmSync(path.dirname(path.dirname(copy("1"))), { recursive: true });
    },
  };
}

it("takes the worker's package directories from its held real paths", () => {
  // A held answer, then a relink the worker has not been told of: a lookup that asked the
  // filesystem itself would name the other copy.
  const root = path.join(scratch, "held-lookup");
  const q = pnpmPackage(root, "q", { exports: "./i.js" }, ["i.js"]);
  expect(nodeRealpath(q.link)).toBe(q.real("1"));
  q.reinstall({ removeOld: false });
  const lookup = workerPackageLookup();
  expect(lookup.packageDirOf("q", root)).toBe(q.real("1"));
  expect(lookup.installedDirOf("q", root)).toBe(q.real("1"));
});

it("keeps one answer for an installed package across the worker after a reinstall", () => {
  const root = path.join(scratch, "reinstall");
  const l = pnpmPackage(root, "l", { exports: "./n.js" }, ["n.js"]);
  const from = path.join(root, "app.js");
  const resolver = workerSharedResolver(
    { projectRoot: root, platform: "ios", conditions: ["node", "require"] },
    "t-1007-reinstall",
  );
  const policy = createNativeOwnershipPolicy({ projectRoot: root, ...workerPackageLookup() });
  const installed = path.join(l.link, "n.js");
  const agreed = () => [
    resolver.resolve("l", from),
    nodeRealpath(installed),
    policy.packageDirOf("l"),
  ];
  expect(agreed()).toEqual([
    path.join(l.real("1"), "n.js"),
    path.join(l.real("1"), "n.js"),
    l.real("1"),
  ]);
  l.reinstall();
  // The require hook finds its held file gone and has the resolver forget it: the package
  // is dropped from the worker's held real paths and from its package lookup, so the
  // resolver, the realpath lookup and the ownership policy all name the new copy. (A
  // directory recorded in the project context is fixed for the run: not this package.)
  resolver.forget("l", from);
  expect(agreed()).toEqual([
    path.join(l.real("2"), "n.js"),
    path.join(l.real("2"), "n.js"),
    l.real("2"),
  ]);
});

it("resolves a reinstalled package afresh when its held answer is found gone", () => {
  // No forget(): the resolver's own memo hit finds the file it held gone. A scoped package,
  // so the package dropped is `@s/m`, the directory after its scope.
  const root = path.join(scratch, "reinstall-unforgotten");
  const m = pnpmPackage(root, "@s/m", { exports: "./n.js" }, ["n.js"]);
  const from = path.join(root, "app.js");
  const resolver = workerSharedResolver(
    { projectRoot: root, platform: "ios", conditions: ["node", "require"] },
    "t-1007-unforgotten",
  );
  const installed = path.join(m.link, "n.js");
  expect(resolver.resolve("@s/m", from)).toBe(path.join(m.real("1"), "n.js"));
  m.reinstall();
  expect(resolver.resolve("@s/m", from)).toBe(path.join(m.real("2"), "n.js"));
  expect(nodeRealpath(installed)).toBe(path.join(m.real("2"), "n.js"));
});

it("drops nothing held when a package's export names a file it does not ship", () => {
  // The `react-native` condition names TypeScript source the package does not publish: each
  // resolution of it fails on a file that never existed, and is not held.
  const root = path.join(scratch, "unshipped");
  pnpmPackage(
    root,
    "b",
    { exports: { "react-native": "./src/index.ts", default: "./dist/index.js" } },
    ["dist/index.js"],
  );
  const u = pnpmPackage(root, "u", { exports: "./i.js" }, ["i.js"]);
  const from = path.join(root, "app.js");
  const resolver = workerSharedResolver(
    { projectRoot: root, platform: "ios", conditions: ["react-native", "node", "require"] },
    "t-1007-unshipped",
  );
  const unrelated = path.join(u.link, "i.js");
  nodeRealpath(unrelated);
  const calls = fsCalls(path.join(root, "node_modules"), () => {
    for (let k = 0; k < 3; k++) {
      resolver.resolve("b", from);
      nodeRealpath(unrelated);
    }
  });
  // The unrelated package stays held: none of its paths is asked of the filesystem again.
  expect(calls.filter((call) => /[\\/]u[\\/]?|u@1/.test(call))).toEqual([]);
});

it("is built for the worker's one project context", () => {
  const lookup = workerPackageLookup();
  expect(workerPackageLookup(projectContext())).toBe(lookup);
  expect(() => workerPackageLookup({ packageDirs: { root: scratch, dirs: {} } } as never)).toThrow(
    /second project context/,
  );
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
