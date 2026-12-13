// The mock engine's package ledger (src/mock-package-ledger.ts, #1011): one installed
// package run by Vite and entered by Node's require from outside it is reported once.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  createMockPackageLedger,
  fileKey,
  installedPackageOf,
  viteModules,
} from "../src/mock-package-ledger.js";

const NM = "/w/node_modules";
const SVG = `${NM}/.bun/react-native-svg@15.16.0/node_modules/react-native-svg`;
const LIB = `${NM}/svg-dot-lib/index.js`;
const FOLD = process.platform === "darwin" || process.platform === "win32";

function ledger(mode: "warn" | "error" = "warn", exempt?: (file: string) => boolean) {
  const warnings: string[] = [];
  const l = createMockPackageLedger({ mode, exempt, warn: (m) => warnings.push(m) });
  return { l, warnings };
}

describe("installedPackageOf", () => {
  it("takes the last node_modules segment, scoped or not", () => {
    expect(installedPackageOf(`${SVG}/src/index.ts`)).toMatchObject({
      name: "react-native-svg",
      root: SVG,
    });
    expect(installedPackageOf(`${NM}/@scope/x.y/lib/a.js`)).toMatchObject({
      name: "@scope/x.y",
      root: `${NM}/@scope/x.y`,
    });
    expect(installedPackageOf(`${NM}/a/node_modules/b/i.js`)?.name).toBe("b");
  });

  it("is one key for both spellings of a Windows path", () => {
    const back = installedPackageOf("d:\\w\\node_modules\\pkg\\i.js");
    const forward = installedPackageOf("D:/w/node_modules/pkg/i.js");
    expect(back?.key).toBe(forward?.key);
  });

  it("is null outside node_modules, in a dot directory, and for a bare scope", () => {
    expect(installedPackageOf("/w/src/app.ts")).toBeNull();
    expect(installedPackageOf(`${NM}/.vite/deps/x.js`)).toBeNull();
    expect(installedPackageOf(`${NM}/@scope`)).toBeNull();
  });

  it("folds case only where the file system ignores it", () => {
    const key = installedPackageOf(`${NM}/Pkg/i.js`)?.key;
    expect(key).toBe(FOLD ? `${NM}/pkg`.toLowerCase() : `${NM}/Pkg`);
  });
});

describe("createMockPackageLedger", () => {
  it("reports a package Vite runs that another package requires through Node, once", () => {
    const { l, warnings } = ledger();
    l.recordNode(`${SVG}/lib/commonjs/index.js`, LIB);
    l.check([`${SVG}/src/index.ts`, `${SVG}/src/elements/Circle.tsx`]);
    l.check([`${SVG}/src/index.ts`]);
    expect(l.reports).toEqual([
      {
        name: "react-native-svg",
        viteFile: `${SVG}/src/index.ts`,
        nodeFile: `${SVG}/lib/commonjs/index.js`,
        nodeEntry: "react-native-svg/lib/commonjs/index.js",
        requiredBy: LIB,
      },
    ]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("'react-native-svg' is loaded twice");
    expect(warnings[0]).toContain(
      "resolve.alias [{ find: /^react-native-svg$/, replacement: 'react-native-svg/lib/commonjs/index.js' }]",
    );
    expect(warnings[0]).toContain("#PACKAGE_LOADED_TWICE");
  });

  it("reports a project file's require of a package Vite runs", () => {
    const { l } = ledger();
    l.recordNode(`${SVG}/lib/commonjs/index.js`, "/w/src/legacy.js");
    l.check([`${SVG}/src/index.ts`]);
    expect(l.reports).toHaveLength(1);
  });

  it("ignores files Node loads for Vite, or from inside their own package", () => {
    const { l, warnings } = ledger();
    // A plain .js file Vite handed to Node (no requiring module), and what it requires.
    l.recordNode(`${SVG}/src/lib/extract/transform.js`, null);
    l.recordNode(`${SVG}/src/lib/extract/transformToRn.js`, `${SVG}/src/lib/extract/transform.js`);
    l.check([`${SVG}/src/index.ts`], new Set([fileKey(`${SVG}/src/lib/extract/transform.js`)]));
    expect(l.reports).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("reports a load with no requiring module that Vite did not hand over", () => {
    // Node's ESM loader reached it: an externalized ES module's import, or an import().
    const { l, warnings } = ledger();
    l.recordNode(`${SVG}/src/lib/extract/transform.js`, null);
    l.recordNode(`${SVG}/lib/commonjs/index.js`, null);
    l.check([`${SVG}/src/index.ts`], new Set([fileKey(`${SVG}/src/lib/extract/transform.js`)]));
    expect(l.reports).toEqual([
      expect.objectContaining({ nodeFile: `${SVG}/lib/commonjs/index.js`, requiredBy: null }),
    ]);
    expect(warnings[0]).toContain(
      "an import Node runs (from a module Vite hands to Node) reaches it, which loads",
    );
  });

  it("ignores a package's own files its handed-off ES module imports", () => {
    // Vite handed `bridge.mjs` to Node as an ES module (Node never loaded it as CommonJS);
    // Node's ESM loader then loads the package's own `inner.cjs`, with no requiring module.
    const MIXED = `${NM}/rn-mixed`;
    const { l } = ledger();
    l.recordNode(`${MIXED}/lib/inner.cjs`, null);
    l.check([`${MIXED}/src/index.ts`], new Set([fileKey(`${MIXED}/lib/bridge.mjs`)]));
    expect(l.reports).toEqual([]);
  });

  it("classes a hand-off Node loaded as CommonJS with a requiring module as CommonJS", () => {
    // util.cjs was required by other.cjs first, then handed off: CommonJS, whatever the order.
    const Y = `${NM}/dual-y`;
    const { l } = ledger();
    l.recordNode(`${Y}/lib/util.cjs`, `${Y}/lib/other.cjs`, "cjs");
    l.recordNode(`${Y}/lib/index.cjs`, null, "cjs");
    l.check([`${Y}/src/index.ts`], new Set([fileKey(`${Y}/lib/util.cjs`)]));
    expect(l.reports).toHaveLength(1);
  });

  it("still reports an import beside a package's CommonJS hand-off", () => {
    // `transform.js` was handed to Node and loaded as CommonJS: it cannot import the build.
    const { l } = ledger();
    l.recordNode(`${SVG}/src/lib/extract/transform.js`, null);
    l.recordNode(`${SVG}/lib/commonjs/index.js`, null);
    l.check([`${SVG}/src/index.ts`], new Set([fileKey(`${SVG}/src/lib/extract/transform.js`)]));
    expect(l.reports).toHaveLength(1);
  });

  it("ignores package metadata Node loads", () => {
    const { l } = ledger();
    l.recordNode(`${SVG}/package.json`, LIB, "json");
    l.check([`${SVG}/src/index.ts`]);
    expect(l.reports).toEqual([]);
  });

  it("counts two nested versions of a package as two packages", () => {
    const { l } = ledger();
    l.recordNode(`${NM}/lib/node_modules/pkg/index.js`, `${NM}/lib/index.js`);
    l.check([`${NM}/pkg/src/index.ts`]);
    expect(l.reports).toEqual([]);
  });

  it("ignores the test runtime and exempt files", () => {
    const { l } = ledger("warn", (file) => file.includes("/allowed/"));
    l.recordNode(`${NM}/vitest/dist/index.js`, LIB);
    l.recordNode(`${NM}/allowed/index.js`, LIB);
    l.check([`${NM}/vitest/dist/x.js`, `${NM}/allowed/src/index.ts`]);
    expect(l.reports).toEqual([]);
  });

  it("throws PACKAGE_LOADED_TWICE in error mode", () => {
    const { l, warnings } = ledger("error");
    l.recordNode(`${SVG}/lib/commonjs/index.js`, LIB);
    expect(() => l.check([`${SVG}/src/index.ts`])).toThrow(
      expect.objectContaining({ code: "PACKAGE_LOADED_TWICE" }),
    );
    expect(warnings).toEqual([]);
  });
});

describe("viteModules", () => {
  it("lists the scripts Vite ran, and the files it handed to Node", () => {
    const worker = (globalThis as { __vitest_worker__?: unknown }).__vitest_worker__ as {
      evaluatedModules?: unknown;
    };
    const saved = worker.evaluatedModules;
    const node = (meta: object | undefined, evaluated: boolean, promise?: Promise<void>) => ({
      meta,
      evaluated,
      promise,
    });
    worker.evaluatedModules = {
      fileToModulesMap: new Map([
        [`${SVG}/src/index.ts`, new Set([node({ code: "" }, true)])],
        [`${SVG}/src/loading.ts`, new Set([node({ code: "" }, false, Promise.resolve())])],
        [
          `${NM}/react/index.js`,
          new Set([node({ externalize: `${NM}/react/index.js`, type: "module" }, true)]),
        ],
        [
          `${NM}/esm/index.js`,
          new Set([node({ externalize: pathToFileURL(`${NM}/esm/index.js`).href }, true)]),
        ],
        [`${NM}/never/index.ts`, new Set([node(undefined, false)])],
        // Stubs Vite serves for an asset or a stylesheet: no module state of the package's.
        [`${SVG}/assets/logo.png`, new Set([node({ code: "" }, true)])],
        [`${SVG}/styles.css`, new Set([node({ code: "" }, true)])],
      ]),
    };
    try {
      const { files, handedOff } = viteModules();
      expect(files).toEqual([`${SVG}/src/index.ts`, `${SVG}/src/loading.ts`]);
      expect([...handedOff]).toEqual([
        fileKey(`${NM}/react/index.js`),
        fileKey(path.resolve(`${NM}/esm/index.js`)),
      ]);
    } finally {
      worker.evaluatedModules = saved;
    }
  });
});

describe("the mock setup's module list", () => {
  // The setup runs again for every test file, and each module it imports that it did not
  // import before costs a resolution and realpaths per file in an installed package. The
  // ledger is bundled into it, so its own relative imports must be ones the setup has.
  it("gains no module from the ledger", () => {
    const specifiers = (file: string) =>
      [
        ...fs
          .readFileSync(path.resolve(import.meta.dirname, "../src", file), "utf8")
          .matchAll(/^import\s+(?:[^;]*?\sfrom\s+)?"(\.[^"]+)";/gms),
      ].map((m) => m[1]);
    const setup = new Set(specifiers("setup.ts"));
    expect(setup).toContain("./mock-package-ledger.js");
    const ledgerImports = specifiers("mock-package-ledger.ts");
    expect(ledgerImports.length).toBeGreaterThan(0);
    expect(ledgerImports.filter((s) => !setup.has(s))).toEqual([]);
  });

  // What ships: the build must keep the ledger inside dist/setup.mjs, not split it into a
  // chunk of its own that the setup would import for every test file.
  it.skipIf(!fs.existsSync(path.resolve(import.meta.dirname, "../dist/setup.mjs")))(
    "ships the ledger inside the built setup",
    () => {
      const dist = path.resolve(import.meta.dirname, "../dist");
      const marker = "is loaded twice in this worker";
      const holders = fs
        .readdirSync(dist)
        .filter(
          (f) =>
            /\.[cm]?js$/.test(f) && fs.readFileSync(path.join(dist, f), "utf8").includes(marker),
        );
      expect(holders).toEqual(["setup.mjs"]);
    },
  );
});

describe("the package's entry beside an ES module hand-off", () => {
  let dir = "";
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = "";
  });
  function pkg(name: string, manifest: object) {
    const root = path.join(dir, "node_modules", name);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "package.json"), JSON.stringify({ name, ...manifest }));
    return root.replace(/\\/g, "/");
  }

  it("reports the entry reached with no requiring module, not the package's own files", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-pkg-ledger-entry-")));
    const X = pkg("dual-x", { main: "lib/index.cjs" });
    const M = pkg("rn-mixed", { main: "lib/index.cjs" });
    const E = pkg("dual-e", {
      exports: { ".": { import: "./esm/i.mjs", require: "./cjs/i.cjs" } },
    });
    const { l } = ledger();
    l.recordNode(`${X}/lib/index.cjs`, null, "cjs");
    l.recordNode(`${M}/lib/inner.cjs`, null, "cjs");
    l.recordNode(`${E}/cjs/i.cjs`, null, "cjs");
    const handedOff = new Set(
      [`${X}/lib/helper.mjs`, `${M}/lib/bridge.mjs`, `${E}/src/h.mjs`].map(fileKey),
    );
    l.check([`${X}/src/index.ts`, `${M}/src/index.ts`, `${E}/src/index.ts`], handedOff);
    expect(l.reports.map((r) => r.name).sort()).toEqual(["dual-e", "dual-x"]);
  });
});

describe("installMockPackageLedger in Node", () => {
  let dir = "";
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = "";
  });
  const ledgerUrl = pathToFileURL(
    path.resolve(import.meta.dirname, "../src/mock-package-ledger.ts"),
  ).href;
  function node(script: string, args: string[] = []) {
    const child = spawnSync(process.execPath, [...args, "--input-type=module", "-e", script], {
      cwd: dir,
      encoding: "utf8",
      // The assertions read its output, which forced colour would wrap in escapes.
      env: { ...process.env, LEDGER: ledgerUrl, FORCE_COLOR: undefined, NO_COLOR: "1" },
    });
    expect(child.status, child.stderr).toBe(0);
    return child.stdout.trim();
  }
  function write(rel: string, text: string) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }

  it("records a cross-package require with the file that required it", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-pkg-ledger-")));
    write("node_modules/dual/lib/index.js", 'require("./inner.js"); exports.v = 1;\n');
    write("node_modules/dual/lib/inner.js", "exports.v = 2;\n");
    write("node_modules/lib/index.js", 'module.exports = require("dual");\n');
    write("node_modules/dual/package.json", '{"name":"dual","main":"lib/index.js"}');
    const out = node(`
      import { createRequire } from "node:module";
      const L = await import(process.env.LEDGER);
      const ledger = L.installMockPackageLedger();
      if (L.installMockPackageLedger() !== ledger) throw new Error("two ledgers");
      createRequire(process.cwd() + "/x.js")("lib");
      const warn = console.warn; const seen = []; console.warn = (m) => seen.push(m);
      ledger.check([process.cwd() + "/node_modules/dual/src/index.ts"]);
      console.warn = warn;
      const forward = (file) => file.replace(/\\\\/g, "/");
      console.log(ledger.reports.map((r) => r.nodeEntry + "<" + forward(r.requiredBy.slice(process.cwd().length))).join(), seen.length);
    `);
    expect(out).toBe("dual/lib/index.js</node_modules/lib/index.js 1");
  });

  /**
   * The cost gate, in counts: 200 requires of 4 installed packages, each from another
   * package, make the same resolutions and file-system calls with the ledger installed
   * as without it, and checking 200 Vite files with nothing to report makes none. The error
   * types are required only to report (the setup does not import them).
   */
  it("adds no resolution or file-system call per evaluation or per check", () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "vn-pkg-ledger-cost-")));
    const requires: string[] = [];
    for (let p = 0; p < 4; p++) {
      for (let i = 0; i < 50; i++) {
        write(`node_modules/p${p}/m${i}.js`, `exports.v = ${i};\n`);
        requires.push(`require("p${p}/m${i}.js");`);
      }
    }
    write("node_modules/host/index.js", `${requires.join("\n")}\n`);
    const counter = path.resolve(import.meta.dirname, "../validation/ownership-cost/counter.cjs");
    const workload = (install: boolean) => `
      import { createRequire } from "node:module";
      const L = await import(process.env.LEDGER);
      const counts = globalThis[Symbol.for("vn-cost-counts")];
      const ledger = ${install ? "L.installMockPackageLedger()" : "null"};
      const before = { ...counts };
      createRequire(process.cwd() + "/x.js")("host");
      const evaluation = Object.fromEntries(Object.keys(counts).map((k) => [k, counts[k] - before[k]]));
      // 200 Vite files of packages Node did not load: nothing to report, nothing read.
      const others = [];
      for (let p = 0; p < 4; p++) for (let i = 0; i < 50; i++) others.push(process.cwd() + "/node_modules/q" + p + "/src/m" + i + ".ts");
      const atCheck = { ...counts };
      ledger?.check(others);
      const check = Object.keys(counts).reduce((n, k) => n + counts[k] - atCheck[k], 0);
      // Then the packages Node did load: reported (the error types load for the first).
      const vite = [];
      for (let p = 0; p < 4; p++) for (let i = 0; i < 50; i++) vite.push(process.cwd() + "/node_modules/p" + p + "/src/m" + i + ".ts");
      console.warn = () => {};
      ledger?.check(vite);
      // Parentless loads in a package with an ES module hand-off: one read, its manifest.
      ledger?.recordNode(process.cwd() + "/node_modules/mixed/lib/a.cjs", null, "cjs");
      ledger?.recordNode(process.cwd() + "/node_modules/mixed/lib/b.cjs", null, "cjs");
      const atSkip = { ...counts };
      ledger?.check([process.cwd() + "/node_modules/mixed/src/index.ts"], new Set([process.cwd() + "/node_modules/mixed/lib/h.mjs"].map(L.fileKey)));
      const skip = Object.fromEntries(Object.keys(counts).map((k) => [k, counts[k] - atSkip[k]]).filter(([, n]) => n > 0));
      console.log(JSON.stringify({ evaluation, check, skip, reports: ledger?.reports.length ?? 0 }));
    `;
    const run = (install: boolean) => JSON.parse(node(workload(install), ["--require", counter]));
    const without = run(false);
    const withLedger = run(true);
    expect(withLedger.evaluation.compile).toBe(201);
    expect(withLedger.evaluation).toEqual(without.evaluation);
    expect(withLedger.check).toBe(0);
    // Each package is reported once, not once per file.
    expect(withLedger.reports).toBe(4);
    expect(withLedger.skip).toEqual({ read: 1 });
  });
});
