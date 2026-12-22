/**
 * The ownership guard's ledger, driven directly (docs/ownership-guard.md). The executed
 * shapes live in ownership-guard-fixtures.test.ts and tests-native/ownership-guard.test.ts;
 * this pins the rules those runs depend on: liveness, exemptions, key spelling, modes.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ENGINE_RUNTIME_DIR,
  OWNERSHIP_ACCESS,
  OWNERSHIP_MARKER_FILE,
  createOwnershipLedger,
  ledgerKey,
  nodeKey,
  parseOwnershipGuardConfig,
  viteMarkerFor,
} from "../src/native/ownership-ledger.mjs";
import {
  OwnershipSummaryReporter,
  installedPackageOf,
  ownershipGuardConfig,
  reactNative,
  withOwnershipMarker,
} from "../src/plugin.js";
import { validateOptions } from "../src/validate.js";
import { runPluginConfig } from "./plugin-config.js";

const FILE = "/repo/app/src/store.ts";

function ledgerWith(options: Parameters<typeof createOwnershipLedger>[0] = {}) {
  const warnings: string[] = [];
  const ledger = createOwnershipLedger({
    ownerOf: () => ({ owner: "vite", reason: "project-source" }),
    warn: (message) => warnings.push(message),
    ...options,
  });
  return { ledger, warnings };
}

describe("the ledger", () => {
  it("reports Node then Vite once per file, naming both sides", () => {
    const { ledger, warnings } = ledgerWith();
    ledger.recordNode(FILE, { via: "cjs", parent: "/repo/app/src/store.test.ts" });
    ledger.recordVite(nodeKey(FILE), FILE);
    ledger.recordVite(nodeKey(FILE), FILE);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`${FILE} was evaluated by both Node and Vite`);
    expect(warnings[0]).toMatch(/first\s+-> Node \(CommonJS\), required by .*store\.test\.ts/);
    expect(warnings[0]).toContain("policy owner -> Vite (project-source)");
    expect(ledger.conflicts.map((c) => [c.first, c.second, c.route])).toEqual([
      ["node", "vite", "require-from-vite"],
      ["node", "vite", "require-from-vite"],
    ]);
  });

  it("groups the files one require pulled in under that require, printed once", () => {
    // A jest.mock factory's require of schema.ts, which imports two more files: Node
    // loads all three, then Vite evaluates each.
    const { ledger, warnings } = ledgerWith();
    const TEST = "/repo/app/src/provider.test.tsx";
    const SCHEMA = "/repo/app/src/schema.ts";
    const A = "/repo/app/src/a.ts";
    const B = "/repo/app/src/b.ts";
    ledger.recordNode(B, { via: "cjs", parent: A });
    ledger.recordNode(A, { via: "cjs", parent: SCHEMA });
    ledger.recordNode(SCHEMA, { via: "cjs", parent: TEST });
    for (const file of [SCHEMA, A, B]) ledger.recordVite(nodeKey(file), file);
    expect(ledger.conflicts.map((c) => [c.route, c.cause])).toEqual([
      ["require-from-vite", { route: "require-from-vite", file: SCHEMA }],
      ["node-owned-source", { route: "require-from-vite", file: SCHEMA }],
      ["node-owned-source", { route: "require-from-vite", file: SCHEMA }],
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("Other files with the same origin are not printed here");
    // A pulled-in file's warning names the origin and the origin's fix.
    ledger.recordNode("/repo/app/src/c.ts", { via: "cjs", parent: "/repo/app/src/d.ts" });
    ledger.recordNode("/repo/app/src/d.ts", { via: "cjs", parent: TEST });
    ledger.recordVite(nodeKey("/repo/app/src/c.ts"), "/repo/app/src/c.ts");
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain("route        -> an import from source Node evaluated");
    expect(warnings[1]).toContain(
      "origin       -> /repo/app/src/d.ts, which Node loaded through require()",
    );
    expect(warnings[1]).toContain("await vi.importActual(...)");
    expect(warnings[1]).toContain("ownershipModel: 'resolution'");
  });

  it("stops at a parent whose record is no longer live, as under the hot runtime", () => {
    const A = "/repo/app/src/a.ts";
    const B = "/repo/app/src/b.ts";
    // A's record is from an earlier hot generation: not live, so not B's origin.
    const { ledger } = ledgerWith({ nodeLive: (record) => record.filename !== A });
    ledger.recordNode(A, { via: "cjs", parent: "/repo/app/src/a.test.ts" });
    ledger.recordNode(B, { via: "cjs", parent: A });
    ledger.recordVite(nodeKey(B), B);
    expect(ledger.conflicts.map((c) => c.cause.file)).toEqual([B]);
  });

  it("does not walk past a parent the policy gives Node, which is the cause itself", () => {
    const LIB = "/repo/packages/feature/src/index.ts";
    const { ledger } = ledgerWith({
      ownerOf: (file: string) =>
        file.startsWith("/repo/packages/feature/")
          ? { owner: "node", reason: "react-native-package" }
          : { owner: "vite", reason: "project-source" },
    });
    ledger.recordNode(LIB, { via: "cjs", parent: "/repo/app/src/store.test.ts" });
    ledger.recordNode(FILE, { via: "cjs", parent: LIB });
    ledger.recordVite(nodeKey(FILE), FILE);
    expect(ledger.conflicts.map((c) => [c.route, c.cause])).toEqual([
      ["node-owned-source", { route: "node-owned-source", file: FILE }],
    ]);
  });

  it("meets Node's and Vite's spellings of one file under the key both sides use", () => {
    // Node reached the files through a short (8.3) spelling of the root; Vite's ids are
    // long. Keyed as given, the two copies never met (#592).
    const SHORT = "/repo/RUNNER~1/app";
    const LONG = "/repo/runneradmin/app";
    const toLong = (file: string) => nodeKey(file.replace(SHORT, LONG));
    for (const [keyOf, reported] of [
      [undefined, 0],
      [toLong, 2],
    ] as const) {
      const { ledger } = ledgerWith(keyOf ? { keyOf } : {});
      ledger.recordNode(`${SHORT}/src/schema.ts`, { via: "cjs", parent: `${LONG}/x.test.ts` });
      ledger.recordNode(`${SHORT}/src/a.ts`, { via: "cjs", parent: `${SHORT}/src/schema.ts` });
      for (const name of ["schema", "a"]) {
        ledger.recordVite(nodeKey(`${LONG}/src/${name}.ts`), `${LONG}/src/${name}.ts`);
      }
      expect(ledger.conflicts).toHaveLength(reported);
      if (reported) {
        // The parent lookup uses the same key: a.ts's cause is schema.ts's require.
        expect(ledger.conflicts.map((c) => c.cause)).toEqual([
          { route: "require-from-vite", file: `${SHORT}/src/schema.ts` },
          { route: "require-from-vite", file: `${SHORT}/src/schema.ts` },
        ]);
      }
    }
  });

  it("reports Vite then Node, and classifies the route from the requiring parent", () => {
    const { ledger } = ledgerWith();
    ledger.recordNode("/repo/packages/feature/src/index.ts", { via: "cjs" });
    ledger.recordVite(nodeKey(FILE), FILE);
    ledger.recordNode(FILE, { via: "cjs", parent: "/repo/packages/feature/src/index.ts" });
    ledger.recordVite("/repo/app/src/other.ts", "/repo/app/src/other.ts");
    ledger.recordNode("/repo/app/src/other.ts", {
      via: "cjs",
      parent: "/repo/node_modules/rn-lib/index.js",
    });
    ledger.recordVite("/repo/app/src/esm.mjs", "/repo/app/src/esm.mjs");
    ledger.recordNode("/repo/app/src/esm.mjs", { via: "esm" });
    ledger.recordVite("/repo/app/src/actual.ts", "/repo/app/src/actual.ts");
    // jest-compat raises a depth counter around its loads; the record carries it.
    ledger.recordNode("/repo/app/src/actual.ts", { via: "cjs", jestRequire: true });
    expect(ledger.conflicts.map((c) => c.route)).toEqual([
      "node-owned-source",
      "installed-package",
      "node-esm",
      "jest-compat",
    ]);
  });

  it("calls any installed file both sides evaluate the inline case, in either order", () => {
    const { ledger } = ledgerWith({
      ownerOf: () => ({ owner: "vitest-default", reason: "delegated" }),
    });
    ledger.recordNode("/repo/node_modules/lib/index.js", { via: "cjs" });
    ledger.recordVite("/repo/node_modules/lib/index.js", "/repo/node_modules/lib/index.js");
    // server.deps.inline gave Vite the package first; an installed package requires it.
    ledger.recordVite("/repo/node_modules/pure/index.js", "/repo/node_modules/pure/index.js");
    ledger.recordNode("/repo/node_modules/pure/index.js", {
      via: "cjs",
      parent: "/repo/node_modules/ext/index.js",
    });
    expect(ledger.conflicts.map((c) => c.route)).toEqual(["vite-inline", "vite-inline"]);
    expect(ledger.conflicts[1].message).toContain("server.deps.inline");
  });

  // #544: with nodeMocks off, Vitest inlines an installed package's TypeScript source while
  // Node compiles it for a require. The way out is nodeMocks, which gives it to Node.
  it("names nodeMocks as the fix for an installed TypeScript file both sides evaluate", () => {
    const { ledger } = ledgerWith({
      ownerOf: () => ({ owner: "vitest-default", reason: "delegated" }),
    });
    ledger.recordNode("/repo/node_modules/lib/src/index.ts", { via: "cjs" });
    ledger.recordVite("/repo/node_modules/lib/src/index.ts", "/repo/node_modules/lib/src/index.ts");
    expect(ledger.conflicts.map((c) => c.route)).toEqual(["installed-typescript"]);
    expect(ledger.conflicts[0].message).toContain("experimental: { nodeMocks: true }");
  });

  it("keeps one record per Node module, so a copy restored to the cache is seen again", () => {
    // isolateModules: the outer copy leaves the cache, an inner copy is loaded, and the
    // outer one is put back. One record per PATH lost the outer copy.
    const cache = new Map<string, object>();
    const outer = {};
    const inner = {};
    const { ledger } = ledgerWith({
      nodeLive: (record) => cache.get(FILE) === (record as { module: object }).module,
      collected: () => false,
    });
    cache.set(FILE, outer);
    ledger.recordNode(FILE, { via: "cjs", module: outer } as never);
    cache.delete(FILE);
    cache.set(FILE, inner);
    ledger.recordNode(FILE, { via: "cjs", module: inner } as never);
    cache.set(FILE, outer);
    ledger.recordVite(nodeKey(FILE), FILE);
    expect(ledger.conflicts).toHaveLength(1);
  });

  it("throws in error mode, once Node's copy is recorded", () => {
    const { ledger, warnings } = ledgerWith({ mode: "error" });
    ledger.recordVite(nodeKey(FILE), FILE);
    expect(() => ledger.recordNode(FILE, { via: "cjs" })).toThrow(
      expect.objectContaining({ code: "SOURCE_EVALUATED_TWICE" }),
    );
    expect(warnings).toEqual([]);
    // Every attempt throws, not only the first: the second copy never gets used.
    expect(() => ledger.recordNode(FILE, { via: "cjs" })).toThrow(/evaluated by both/);
  });

  it("ignores a first copy that is no longer live (hot reset, jest.resetModules)", () => {
    const dead = ledgerWith({ nodeLive: () => false, viteLive: () => false });
    dead.ledger.recordNode(FILE, { via: "cjs" });
    dead.ledger.recordVite(nodeKey(FILE), FILE);
    dead.ledger.recordNode(FILE, { via: "cjs" });
    expect(dead.ledger.conflicts).toEqual([]);
  });

  it("keeps one ES module record per hot generation, so liveness checks stay constant", () => {
    let checks = 0;
    const { ledger } = ledgerWith({
      nodeLive: (record) => {
        checks++;
        return record.generation === 1000;
      },
    });
    for (let generation = 1; generation <= 1000; generation++) {
      ledger.recordNode(FILE, { via: "esm", generation });
    }
    ledger.recordVite(nodeKey(FILE), FILE);
    expect(ledger.conflicts).toHaveLength(1);
    expect(checks).toBeLessThanOrEqual(2);
  });

  it("matches an exemption on the file's real path, whichever side spelled it", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-allow-")));
    try {
      fs.mkdirSync(path.join(dir, "real"));
      fs.writeFileSync(path.join(dir, "real", "store.ts"), "");
      fs.symlinkSync(path.join(dir, "real"), path.join(dir, "link"), "junction");
      const real = path.join(dir, "real", "store.ts");
      const linked = path.join(dir, "link", "store.ts");
      const key = nodeKey(real);
      for (const viteFirst of [true, false]) {
        const { ledger } = ledgerWith({
          allow: [{ path: path.join(dir, "link"), reason: "deliberate" }],
        });
        if (viteFirst) ledger.recordVite(key, linked);
        ledger.recordNode(real, { via: "cjs" });
        if (!viteFirst) ledger.recordVite(key, linked);
        expect(ledger.conflicts, `vite first: ${viteFirst}`).toEqual([]);
        expect([...ledger.allowUsed]).toEqual([path.join(dir, "link")]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("matches a file across Node's and Vite's spellings of one path", () => {
    expect(ledgerKey("d:\\a\\x.ts")).toBe("D:/a/x.ts");
    const { ledger } = ledgerWith();
    ledger.recordNode("D:\\a\\x.ts", { via: "cjs" });
    ledger.recordVite(nodeKey("D:/a/x.ts"), "D:/a/x.ts");
    expect(ledger.conflicts).toHaveLength(1);
  });

  it("exempts the test runtime, the engine, and named allow entries only", () => {
    const { ledger } = ledgerWith({
      allow: [{ path: "/repo/app/src/legacy", reason: "shared constants, no state" }],
    });
    for (const file of [
      "/repo/node_modules/vitest/dist/index.js",
      "/repo/node_modules/chai/index.js",
      path.join(ENGINE_RUNTIME_DIR, "native", "hooks.mjs"),
      "/repo/app/src/legacy/constants.ts",
    ]) {
      ledger.recordNode(file, { via: "cjs" });
      ledger.recordVite(nodeKey(file), file);
    }
    expect(ledger.conflicts).toEqual([]);
    ledger.recordNode("/repo/app/src/legacy-other.ts", { via: "cjs" });
    ledger.recordVite("/repo/app/src/legacy-other.ts", "/repo/app/src/legacy-other.ts");
    expect(ledger.conflicts).toHaveLength(1);
  });
});

describe("the Vite marker", () => {
  let dir = "";
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  it("is written for JS/TS/JSON module ids, query stripped, without touching the disk", () => {
    // Vite's ids are already real paths; the marker keys them as Node keys its files.
    const id = "/Repo/src/A.ts";
    const marker = viteMarkerFor(id);
    // Without the module's code: an import of the marker module and a call, which read
    // no global by name in the module's scope.
    expect(marker).toBe(
      `import { vite as __vitestNativeOwnershipVite } from ${JSON.stringify(OWNERSHIP_MARKER_FILE.replace(/\\/g, "/"))};` +
        `__vitestNativeOwnershipVite(${JSON.stringify(nodeKey(id))}, ${JSON.stringify(id)});`,
    );
    // The marker module's body is the ledger's access, and it imports nothing.
    const markerSource = fs.readFileSync(OWNERSHIP_MARKER_FILE, "utf8");
    expect(markerSource.replace(/\s+/g, "")).toContain(
      `exportconstvite=(key,file)=>${OWNERSHIP_ACCESS.replace(/\s+/g, "")}.vite?.(key,file);`,
    );
    expect(markerSource).not.toMatch(/^\s*import\b/m);
    // Not written into the marker module itself.
    expect(viteMarkerFor(OWNERSHIP_MARKER_FILE)).toBeNull();
    // The same file's code under a query is recorded under the file.
    expect(viteMarkerFor(`${id}?x=1`)).toBe(marker);
    expect(viteMarkerFor("/repo/src/data.json")).not.toBeNull();
    // Queries that serve something other than the module, virtual and relative ids.
    expect(viteMarkerFor(`${id}?raw`)).toBeNull();
    expect(viteMarkerFor(`${id}?url`)).toBeNull();
    expect(viteMarkerFor("\0virtual:x.ts")).toBeNull();
    expect(viteMarkerFor("src/a.ts")).toBeNull();
    expect(viteMarkerFor("/repo/src/a.css")).toBeNull();
  });

  it("imports the marker only into a module that may bind Symbol or globalThis", () => {
    const id = "/Repo/src/A.ts";
    const plain = `${OWNERSHIP_ACCESS}.vite?.(${JSON.stringify(nodeKey(id))}, ${JSON.stringify(id)});`;
    // Reads of the globals' members leave the plain marker, as before.
    for (const code of [
      "export const a = 1;",
      "export const k = Symbol.for('k'); export const g = globalThis.x;",
      "export const i = Symbol [ 'iterator' ]; export const h = globalThis['y'];",
    ]) {
      expect(viteMarkerFor(id, code), code).toBe(plain);
    }
    // Every way a module can bind either name takes the import.
    for (const code of [
      "export default class Symbol {}",
      "export default function Symbol() {}",
      "var globalThis = {};",
      "const { globalThis } = o;",
      "import { Symbol } from 'x';",
      "import { s as Symbol } from 'x';",
      "let a, Symbol;",
      "var \\u0053ymbol = 1;",
      // A declaration ended by a line break: the next line's `[` starts no member access.
      "let Symbol\n[0].forEach(f);",
      "var globalThis\r\n[0];",
    ]) {
      expect(viteMarkerFor(id, code), code).toMatch(
        /^import \{ vite as __vitestNativeOwnershipVite \}/,
      );
    }
  });

  it("folds case only where the file system ignores it", () => {
    const folded = process.platform === "darwin" || process.platform === "win32";
    expect(nodeKey("/Repo/Src/Store.ts")).toBe(
      folded ? "/repo/src/store.ts" : "/Repo/Src/Store.ts",
    );
  });
});

describe("configuration", () => {
  it("defaults to warn, and the option is the one switch", () => {
    expect(ownershipGuardConfig(undefined, "/repo").mode).toBe("warn");
    expect(ownershipGuardConfig({ ownership: "error" }, "/repo").mode).toBe("error");
    expect(ownershipGuardConfig({ ownership: "warn" }, "/repo").mode).toBe("warn");
    expect(
      ownershipGuardConfig(
        { ownership: { mode: "error", allow: [{ path: "src/x", reason: "r" }] } },
        "/repo",
      ),
    ).toEqual({ mode: "error", allow: [{ path: path.resolve("/repo", "src/x"), reason: "r" }] });
    expect(
      ownershipGuardConfig({ ownership: { allow: [{ path: "src/x", reason: "r" }] } }, "/repo")
        .mode,
    ).toBe("warn");
  });

  it("validates the option: modes, and exemptions that carry a reason", () => {
    expect(() => validateOptions({ ownership: "error" })).not.toThrow();
    expect(() =>
      validateOptions({ ownership: { mode: "warn", allow: [{ path: "a", reason: "b" }] } }),
    ).not.toThrow();
    for (const bad of [
      "off",
      { mode: "off" },
      { allow: [{ path: "a" }] },
      { allow: [{ path: "a", reason: " " }] },
      { ignore: true },
    ]) {
      expect(() => validateOptions({ ownership: bad }), JSON.stringify(bad)).toThrow(
        expect.objectContaining({ code: "INVALID_OPTION" }),
      );
    }
  });

  it("reads a malformed worker config as the default rather than failing the run", () => {
    expect(parseOwnershipGuardConfig("not-json")).toEqual({ mode: "warn", allow: [] });
    expect(parseOwnershipGuardConfig(undefined)).toEqual({ mode: "warn", allow: [] });
    // The project context hands the worker the object itself.
    expect(
      parseOwnershipGuardConfig({ mode: "error", allow: [{ path: "/b", reason: "ok" }] }),
    ).toEqual({ mode: "error", allow: [{ path: "/b", reason: "ok" }] });
    expect(
      parseOwnershipGuardConfig(
        JSON.stringify({
          mode: "error",
          allow: [
            { path: "/a", reason: "" },
            { path: "/b", reason: "ok" },
          ],
        }),
      ),
    ).toEqual({ mode: "error", allow: [{ path: "/b", reason: "ok" }] });
  });
});

/**
 * The installed ledger, in a plain Node child: the liveness probes and the record's
 * hold on modules are wired there, not in the pure core above.
 */
describe("the installed ledger", () => {
  const ledgerUrl = pathToFileURL(
    path.resolve(import.meta.dirname, "../src/native/ownership-ledger.mjs"),
  ).href;
  let dir = "";
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = "";
  });

  function node(script: string, args: string[] = [], env: Record<string, string> = {}) {
    const child = spawnSync(process.execPath, [...args, "--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, LEDGER: ledgerUrl, ...env },
    });
    expect(child.status, child.stderr).toBe(0);
    return child.stdout.trim();
  }

  const prelude = `
    import Module, { createRequire } from "node:module";
    import fs from "node:fs";
    const L = await import(process.env.LEDGER);
    const ledger = L.installOwnershipLedger({ projectRoot: process.cwd() });
    const require = createRequire(process.cwd() + "/x.js");
    const viteEvaluates = (file) => {
      const real = fs.realpathSync(file);
      globalThis[Symbol.for("vitest-native.node-dispatch")].channel(L.OWNERSHIP_CHANNEL).vite(L.realKey(real), real);
    };
    console.warn = () => {};
  `;

  it("reads the hot generation from the counter setup stores, for an ES module record (#669)", () => {
    // Under the hot runtime, setup.mjs stores the generation channel as { counter } (an
    // Int32Array on a SharedArrayBuffer), and Node's ES module loads carry the generation
    // they ran in (?vnhot=). Checking such a record's liveness read the wrapper as if it
    // were the array, and threw "is not an integer typed array" (#669).
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-hot-")));
    fs.writeFileSync(path.join(dir, "a.mjs"), "export const a = 1;\n");
    const out = node(`
      import { pathToFileURL } from "node:url";
      ${prelude}
      const counter = new Int32Array(new SharedArrayBuffer(4));
      counter[0] = 3;
      globalThis.__vitest_native_hot_generation = { counter };
      const file = fs.realpathSync("a.mjs");
      const channel = globalThis[Symbol.for("vitest-native.node-dispatch")].channel(L.OWNERSHIP_CHANNEL);
      channel.nodeEsm(pathToFileURL(file).href + "?vnhot=3");
      // Generation 3 is the live one: Vite's copy of the same file is a twin.
      viteEvaluates(file);
      const live = ledger.conflicts.length;
      // The next file's generation: the record from generation 3 can never be live again.
      Atomics.store(counter, 0, 4);
      viteEvaluates(file);
      console.log(JSON.stringify({ live, after: ledger.conflicts.length }));
    `);
    expect(JSON.parse(out)).toEqual({ live: 1, after: 1 });
  });

  it("treats a Node copy as live only while Node's cache holds that module", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-live-")));
    fs.writeFileSync(path.join(dir, "m.js"), "exports.store = {};\n");
    const out = node(`${prelude}
      const file = fs.realpathSync("m.js");
      require("./m.js");
      delete Module._cache[file];
      viteEvaluates(file);
      const viteSecond = () => ledger.conflicts.filter((c) => c.second === "vite").length;
      const dropped = viteSecond();
      require("./m.js");
      viteEvaluates(file);
      console.log(dropped, viteSecond());
    `);
    // Dropped from the cache (a reset): nothing to report. Loaded again and still held:
    // a live twin, reported.
    expect(out).toBe("0 1");
  });

  it("names a Node-owned requirer still loading, when Vite evaluated the file first", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-route-")));
    fs.writeFileSync(path.join(dir, "child.js"), "exports.c = {};\n");
    fs.writeFileSync(path.join(dir, "parent.js"), 'require("./child.js");\n');
    const out = node(`${prelude}
      viteEvaluates("child.js");
      require("./parent.js");
      console.log(ledger.conflicts.map((c) => c.first + ">" + c.second + ":" + c.route).join());
    `);
    // parent.js is in Node's cache, still loading, when it requires child.js: recorded
    // Node copies are only the ones that have loaded, so the cache decides.
    expect(out).toBe("vite>node:node-owned-source");
  });

  it("in error mode, takes a refused Node copy out of Node's cache, so no require is handed it", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-error-")));
    fs.writeFileSync(path.join(dir, "m.js"), "exports.store = {};\n");
    const contextUrl = pathToFileURL(path.resolve(import.meta.dirname, "../src/context.mjs")).href;
    const ref = node(`
      const { writeProjectContext } = await import(${JSON.stringify(contextUrl)});
      process.stdout.write(writeProjectContext({ platform: "ios", diagnostics: false, projectRoot: process.cwd(), ownershipGuard: { mode: "error" } }, process.cwd()));
    `);
    const out = node(
      `${prelude}
      const file = fs.realpathSync("m.js");
      viteEvaluates(file);
      const attempt = () => { try { require("./m.js"); return "served"; } catch (e) { return e.code; } };
      const first = attempt();
      const cached = Module._cache[file] !== undefined;
      console.log(ledger.mode, first, cached, attempt());
    `,
      [],
      { VITEST_NATIVE_CONTEXT: ref },
    );
    expect(out).toBe("error SOURCE_EVALUATED_TWICE false SOURCE_EVALUATED_TWICE");
  });

  it("looks a copy up under the key Node used, with --preserve-symlinks", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-sym-")));
    fs.mkdirSync(path.join(dir, "real"));
    fs.writeFileSync(path.join(dir, "real", "m.js"), "exports.store = {};\n");
    fs.symlinkSync(path.join(dir, "real"), path.join(dir, "link"), "junction");
    const script = `${prelude}
      require("./link/m.js");
      viteEvaluates("link/m.js");
      console.log(ledger.conflicts.length);
    `;
    expect(node(script)).toBe("1");
    expect(node(script, ["--preserve-symlinks"])).toBe("1");
  });

  /**
   * The cost gate, in counts (validation/ownership-cost has the suite-level measure).
   * The ledger may add no resolution, realpath, stat, read, readdir or existence check
   * to a Node evaluation or a Vite record: the same 200 requires and 200 Vite records
   * make the same calls with the ledger installed as without it. The marker's realpath
   * is per directory, never per module.
   */
  it("adds one realpath per directory, shared by both sides, and nothing per evaluation", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-cost-")));
    for (let d = 0; d < 4; d++) {
      fs.mkdirSync(path.join(dir, `d${d}`));
      for (let i = 0; i < 50; i++) {
        fs.writeFileSync(path.join(dir, `d${d}`, `m${i}.js`), `exports.v = ${i};\n`);
      }
    }
    const counter = path.resolve(import.meta.dirname, "../validation/ownership-cost/counter.cjs");
    const workload = (install: boolean) => `
      import { createRequire } from "node:module";
      const L = await import(process.env.LEDGER);
      const counts = globalThis[Symbol.for("vn-cost-counts")];
      const files = [];
      for (let d = 0; d < 4; d++) for (let i = 0; i < 50; i++) files.push(process.cwd() + "/d" + d + "/m" + i + ".js");
      ${install ? "L.installOwnershipLedger({ projectRoot: process.cwd() });" : ""}
      const before = { ...counts };
      const require = createRequire(process.cwd() + "/x.js");
      for (const file of files) require(file);
      for (const file of files) globalThis[Symbol.for("vitest-native.node-dispatch")]?.channel("ownership").vite?.(file + ".vite", file + ".vite");
      const evaluation = Object.fromEntries(Object.keys(counts).map((k) => [k, counts[k] - before[k]]));
      const marker = { ...counts };
      for (const file of files) L.viteMarkerFor(file);
      console.log(JSON.stringify({ evaluation, markerRealpaths: counts.realpath - marker.realpath }));
    `;
    const run = (install: boolean) => JSON.parse(node(workload(install), ["--require", counter]));
    const without = run(false);
    const withLedger = run(true);
    expect(withLedger.evaluation.compile).toBe(200);
    // Node's records are keyed as Vite's markers are (fileKey): the native real path of
    // each of the 4 directories, once, and nothing else per module.
    const { realpath, ...rest } = withLedger.evaluation;
    const { realpath: realpathWithout, ...restWithout } = without.evaluation;
    expect(realpath - realpathWithout).toBe(4);
    expect(rest).toEqual(restWithout);
    // Vite's markers reuse the same per-directory cache.
    expect(withLedger.markerRealpaths).toBe(0);
  });

  it("does not keep a module alive once Node's cache has let it go", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-mem-")));
    // 100 modules holding 2 MB each: without WeakRefs the ledger kept all 200 MB.
    for (let i = 0; i < 100; i++) {
      fs.writeFileSync(
        path.join(dir, `b${i}.js`),
        `exports.big = new Array(${(2 * 1024 * 1024) / 8}).fill(${i}.5);\n`,
      );
    }
    const out = node(
      `${prelude}
      for (let i = 0; i < 100; i++) {
        const file = fs.realpathSync("b" + i + ".js");
        // No parent: a parent's \`children\` would hold the module, ledger or not.
        Module._load(file, null);
        delete Module._cache[file];
      }
      // WeakRef targets stay alive until the current job ends.
      await new Promise((resolve) => setImmediate(resolve));
      globalThis.gc(); globalThis.gc();
      console.log(Math.round(process.memoryUsage().heapUsed / 1e6));
    `,
      ["--expose-gc"],
    );
    expect(Number(out)).toBeLessThan(50);
  });
});

describe("the plugin's side of the guard", () => {
  const SERVE = { command: "serve", mode: "test" };
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses an exemption covering the whole project: that is turning the guard off", () => {
    for (const where of [".", "..", "/"]) {
      expect(() =>
        ownershipGuardConfig(
          { ownership: { allow: [{ path: where, reason: "everything" }] } },
          process.cwd(),
        ),
      ).toThrow(/covers the whole project/);
    }
    expect(() =>
      ownershipGuardConfig(
        { ownership: { allow: [{ path: "src", reason: "one dir" }] } },
        process.cwd(),
      ),
    ).not.toThrow();
  });

  it("does not say the mock engine ignores `ownership`, which it applies per package", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plugin = reactNative({ engine: "mock", ownership: "error" }) as any;
    await plugin.config.handler.call({}, { root: process.cwd() }, SERVE);
    const printed = warn.mock.calls.map(([m]) => String(m));
    expect(printed.filter((m) => m.includes("'ownership'"))).toEqual([]);
    // And keeps the mock engine's transform (Flow strip) ahead of esbuild.
    expect(plugin.transform.order).toBe("pre");
  });

  it("appends the marker on lines of its own and leaves the map alone", () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-ledger-eof-")));
    try {
      const file = path.join(dir, "m.js");
      const code = "export const a = 1 // a trailing comment, no newline";
      fs.writeFileSync(file, code);
      const result = withOwnershipMarker(code, file)!;
      // Every original byte where it was; the marker after a newline, so a trailing
      // line comment cannot swallow it.
      expect(result.code.startsWith(`${code}\n;${OWNERSHIP_ACCESS}.vite?.(`)).toBe(true);
      expect(result.map).toBeNull();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("counts a file that failed while collecting from its error, as no hook ran", () => {
    const written: string[] = [];
    const reporter = new OwnershipSummaryReporter(
      () => [],
      (text) => written.push(text),
    );
    reporter.onTestRunStart();
    reporter.onTestModuleEnd({
      moduleId: "/repo/src/a.test.ts",
      meta: () => ({}),
      errors: () => [
        {
          message:
            "[vitest-native] /repo/src/store.ts was evaluated by both Node and Vite in this " +
            "worker.\n  route        -> an import from source Node evaluated\n",
        },
        { message: "an unrelated error" },
      ],
    });
    reporter.onTestRunEnd();
    const text = written.join("");
    expect(text).toContain("1 file(s) were evaluated by both");
    expect(text).toContain("failed: ownership 'error'");
    expect(text).toMatch(
      /repo\/src\/store\.ts, loaded by Node through an import from source Node evaluated: 1 file\(s\), in .*a\.test\.ts/,
    );
  });

  it("adds one summary per Vitest run, whatever the number of reactNative() calls", async () => {
    const vitest = { reporters: [{}], config: { cliOptions: {} } };
    for (const platform of ["ios", "android"] as const) {
      const plugin = reactNative({ engine: "native", platform }) as any;
      const config = await runPluginConfig(plugin, { root: process.cwd() });
      await plugin.configResolved?.({ ...config, root: process.cwd() });
      const project = {
        config: { root: process.cwd(), setupFiles: config.test.setupFiles, env: config.test.env },
        vite: { config },
      };
      try {
        await plugin.configureVitest({ vitest, project });
      } catch {
        // Only the reporter registration, which runs first, is under test here.
      }
    }
    expect(vitest.reporters.filter((r) => r instanceof OwnershipSummaryReporter)).toHaveLength(1);
  }, 60_000);

  it("prints one line per cause, with its file count and test files", () => {
    const written: string[] = [];
    const reporter = new OwnershipSummaryReporter(
      () => [],
      (text) => written.push(text),
    );
    const cause = { route: "require-from-vite", file: "/repo/src/schema.ts" };
    const testFile = (name: string, files: string[]) => ({
      moduleId: `/repo/src/${name}`,
      meta: () => ({
        vitestNativeOwnership: {
          mode: "warn",
          conflicts: files.map((file) => ({
            file,
            second: "vite",
            route: "node-owned-source",
            cause,
          })),
          allowUsed: [],
        },
      }),
    });
    const many = [
      "/repo/src/schema.ts",
      ...Array.from({ length: 656 }, (_, i) => `/repo/src/m${i}.ts`),
    ];
    reporter.onTestRunStart();
    for (const name of ["a.test.tsx", "b.test.tsx", "c.test.tsx", "d.test.tsx"]) {
      reporter.onTestModuleEnd(testFile(name, many));
    }
    reporter.onTestModuleEnd(testFile("e.test.tsx", []));
    reporter.onTestRunEnd();
    const text = written.join("");
    expect(text).toContain("657 file(s) were evaluated by both Node and Vite");
    expect(text).toContain("from 1 cause(s):");
    expect(text).toMatch(
      /repo\/src\/schema\.ts, loaded by Node through require\(\) in a file Vite evaluated: 657 file\(s\), in .*a\.test\.tsx, .*b\.test\.tsx, .*c\.test\.tsx, \+1 more/,
    );
    // The origin is one of the files, so no other file is singled out.
    expect(text).not.toContain("first:");
    expect(text).toContain("fix: Vitest's `require`");
    // One line per cause, not per file.
    expect(text.split("\n").length).toBeLessThan(10);
  });

  it("groups error mode's findings, read from its messages, as warn mode groups them", () => {
    // One require pulls in three files (the chain the warn-mode grouping test uses).
    const TEST = "/repo/app/src/provider.test.tsx";
    const chain = ["/repo/app/src/schema.ts", "/repo/app/src/a.ts", "/repo/app/src/b.ts"];
    const run = (mode: "warn" | "error") => {
      const { ledger } = ledgerWith({ mode });
      ledger.recordNode(chain[2], { via: "cjs", parent: chain[1] });
      ledger.recordNode(chain[1], { via: "cjs", parent: chain[0] });
      ledger.recordNode(chain[0], { via: "cjs", parent: TEST });
      const errors: { message: string }[] = [];
      for (const file of chain) {
        try {
          ledger.recordVite(nodeKey(file), file);
        } catch (error) {
          errors.push({ message: (error as Error).message });
        }
      }
      const written: string[] = [];
      const reporter = new OwnershipSummaryReporter(
        () => [],
        (text) => written.push(text),
      );
      reporter.onTestRunStart();
      reporter.onTestModuleEnd(
        mode === "warn"
          ? {
              moduleId: TEST,
              meta: () => ({
                vitestNativeOwnership: { mode, conflicts: ledger.conflicts, allowUsed: [] },
              }),
            }
          : { moduleId: TEST, meta: () => ({}), errors: () => errors },
      );
      reporter.onTestRunEnd();
      return written.join("").replace(/\((?:warning|failed)[^\n]*?\), from/, "(mode), from");
    };
    const warn = run("warn");
    expect(warn).toContain("from 1 cause(s)");
    expect(warn).toMatch(
      /schema\.ts, loaded by Node through require\(\) in a file Vite evaluated: 3 file\(s\)/,
    );
    expect(run("error")).toBe(warn);
  });

  it("reports each watch-mode run's findings, not every run's so far", () => {
    const written: string[] = [];
    const reporter = new OwnershipSummaryReporter(
      () => [],
      (text) => written.push(text),
    );
    const file = (conflicts: { file: string; second: string; route: string }[]) => ({
      moduleId: "/repo/src/a.test.ts",
      meta: () => ({ vitestNativeOwnership: { mode: "warn", conflicts, allowUsed: [] } }),
    });
    reporter.onTestRunStart();
    reporter.onTestModuleEnd(file([{ file: "/repo/src/store.ts", second: "vite", route: "r" }]));
    reporter.onTestRunEnd();
    expect(written.join("")).toContain("/repo/src/store.ts");
    // Fixed in the next run: nothing to report.
    written.length = 0;
    reporter.onTestRunStart();
    reporter.onTestModuleEnd(file([]));
    reporter.onTestRunEnd();
    expect(written).toEqual([]);
  });
});

describe("the end-of-run summary groups by installed package and lists files under diagnostics (#638)", () => {
  // An installed package's TypeScript source: each file is its own cause, since no file of
  // it has a parent outside node_modules (a pnpm install, as on the app that showed it).
  const SDK = "/repo/node_modules/.pnpm/@rocket.chat+sdk@1.3.3/node_modules/@rocket.chat/sdk";
  const sdkFiles = [
    `${SDK}/index.ts`,
    ...Array.from({ length: 13 }, (_, i) => `${SDK}/lib/m${i}.ts`),
  ];
  const own = (file: string, route = "installed-typescript", via = "cjs") => ({
    file,
    second: "vite",
    route,
    via,
    cause: { route, file },
  });
  const summary = (
    conflicts: ReturnType<typeof own>[],
    { diagnostics = false, test = "/repo/src/a.test.ts" } = {},
  ) => {
    const written: string[] = [];
    const reporter = new OwnershipSummaryReporter(
      () => [],
      (text) => written.push(text),
      () => diagnostics,
    );
    reporter.onTestRunStart();
    reporter.onTestModuleEnd({
      moduleId: test,
      meta: () => ({ vitestNativeOwnership: { mode: "warn", conflicts, allowUsed: [] } }),
    });
    reporter.onTestRunEnd();
    return written.join("");
  };

  it("prints one installed package's 14 causes as one line, its files truncated, one fix", () => {
    const text = summary(sdkFiles.map((file) => own(file)));
    expect(text).toContain("14 file(s) were evaluated by both Node and Vite");
    // The cause count stays (corpus tracking reads it); the grouped count follows.
    expect(text).toContain("from 14 cause(s), 1 after grouping by installed package:");
    expect(text).toMatch(
      /\n {2}@rocket\.chat\/sdk \(installed package, .*node_modules\/@rocket\.chat\/sdk\), loaded by Node through an installed package's TypeScript source, required and imported: 14 cause\(s\), 14 file\(s\), in .*a\.test\.ts\n/,
    );
    expect(text).toContain(
      "    files: index.ts, lib/m0.ts, lib/m1.ts, +11 more (reactNative({ diagnostics: true }) lists them all)",
    );
    expect(text.match(/ {4}fix: /g)).toHaveLength(1);
    expect(text).not.toContain("file: ");
    expect(text.trimEnd().split("\n")).toHaveLength(5);
  });

  it("keeps different packages, different routes and project causes apart", () => {
    const other = "/repo/node_modules/other-lib";
    const text = summary([
      ...sdkFiles.slice(0, 2).map((file) => own(file)),
      // Same package, another route: another fix, so another line.
      own(`${SDK}/dist/x.js`, "vite-inline"),
      own(`${SDK}/dist/y.js`, "vite-inline"),
      ...[`${other}/a.ts`, `${other}/b.ts`].map((file) => own(file)),
      // Project files are one cause each, by origin, as before.
      own("/repo/src/store.ts", "require-from-vite"),
      own("/repo/src/cache.ts", "require-from-vite"),
    ]);
    expect(text).toContain("from 8 cause(s), 5 after grouping by installed package:");
    expect(text).toMatch(
      /@rocket\.chat\/sdk .*TypeScript source, required and imported: 2 cause\(s\), 2 file\(s\)/,
    );
    expect(text).toMatch(
      /@rocket\.chat\/sdk .*an installed file that Vite also evaluates: 2 cause\(s\), 2 file\(s\)/,
    );
    expect(text).toMatch(
      /other-lib \(installed package, .*node_modules\/other-lib\).*: 2 cause\(s\), 2 file\(s\)/,
    );
    expect(text).toMatch(
      /\n {2}.*src\/store\.ts, loaded by Node through require\(\) in a file Vite evaluated: 1 file\(s\)/,
    );
    expect(text).toMatch(
      /\n {2}.*src\/cache\.ts, loaded by Node through require\(\) in a file Vite evaluated: 1 file\(s\)/,
    );
  });

  it("prints the header as before when grouping merges nothing", () => {
    const text = summary([own(sdkFiles[0]), own("/repo/src/store.ts", "require-from-vite")]);
    expect(text).toContain("from 2 cause(s):");
    expect(text).not.toContain("after grouping");
    // A package with one cause keeps the per-cause line.
    expect(text).toMatch(/\n {2}.*@rocket\.chat\/sdk\/index\.ts, loaded by Node through/);
  });

  it("with diagnostics, lists every file of every cause with how Node reached it", () => {
    const chain = ["/repo/src/schema.ts", "/repo/src/a.ts", "/repo/src/b.ts"];
    const chainCause = { route: "require-from-vite", file: chain[0] };
    const text = summary(
      [
        ...sdkFiles.map((file) => own(file, "installed-typescript", "require-esm")),
        {
          file: chain[0],
          second: "vite",
          route: "require-from-vite",
          via: "cjs",
          cause: chainCause,
        },
        {
          file: chain[1],
          second: "vite",
          route: "node-owned-source",
          via: "cjs",
          cause: chainCause,
        },
        { file: chain[2], second: "vite", route: "node-esm", via: "esm", cause: chainCause },
      ],
      { diagnostics: true },
    );
    for (const file of sdkFiles) {
      expect(text).toContain(
        `    file: ${path.relative(process.cwd(), file).split(path.sep).join("/")}, through an installed package's TypeScript source, required and imported (require() of an ES module)`,
      );
    }
    expect(text).toMatch(
      / {4}file: .*src\/schema\.ts, through require\(\) in a file Vite evaluated \(CommonJS\)/,
    );
    expect(text).toMatch(
      / {4}file: .*src\/a\.ts, through an import from source Node evaluated \(CommonJS\)/,
    );
    expect(text).toMatch(
      / {4}file: .*src\/b\.ts, through Node's ESM loader imported it \(ESM loader\)/,
    );
    expect(text.match(/ {4}file: /g)).toHaveLength(17);
    // The full list replaces the truncated one.
    expect(text).not.toContain("    files: ");
    expect(text).not.toContain("+11 more");
  });

  it("names the installed package of a path, after its last node_modules", () => {
    expect(installedPackageOf(`${SDK}/lib/m0.ts`)).toEqual({ name: "@rocket.chat/sdk", dir: SDK });
    expect(installedPackageOf("/r/node_modules/lodash/fp/map.js")).toEqual({
      name: "lodash",
      dir: "/r/node_modules/lodash",
    });
    expect(installedPackageOf("C:\\r\\node_modules\\@s\\p\\i.ts")).toEqual({
      name: "@s/p",
      dir: "C:\\r\\node_modules\\@s\\p",
    });
    expect(installedPackageOf("/repo/src/store.ts")).toBeNull();
    expect(installedPackageOf("/r/node_modules/lodash")).toBeNull();
    expect(installedPackageOf("/r/node_modules/@s/p")).toBeNull();
  });

  it("turns the listing on from reactNative({ diagnostics: true }) in any project of the run", async () => {
    const listed = async (diagnostics: boolean[]) => {
      const vitest = { reporters: [{}], config: { cliOptions: {} } };
      for (const d of diagnostics) {
        const plugin = reactNative({ engine: "native", diagnostics: d }) as any;
        const config = await runPluginConfig(plugin, { root: process.cwd() });
        await plugin.configResolved?.({ ...config, root: process.cwd() });
        const project = {
          config: { root: process.cwd(), setupFiles: config.test.setupFiles, env: config.test.env },
          vite: { config },
        };
        try {
          await plugin.configureVitest({ vitest, project });
        } catch {
          // Only the reporter registration, which runs first, is under test here.
        }
      }
      const reporter = vitest.reporters.find((r) => r instanceof OwnershipSummaryReporter) as any;
      const written: string[] = [];
      reporter.write = (text: string) => written.push(text);
      reporter.onTestRunStart();
      reporter.onTestModuleEnd({
        moduleId: "/repo/src/a.test.ts",
        meta: () => ({
          vitestNativeOwnership: { mode: "warn", conflicts: [own(sdkFiles[0])], allowUsed: [] },
        }),
      });
      reporter.onTestRunEnd();
      return written.join("").includes("    file: ");
    };
    expect(await listed([false])).toBe(false);
    expect(await listed([false, true])).toBe(true);
  }, 60_000);
});
