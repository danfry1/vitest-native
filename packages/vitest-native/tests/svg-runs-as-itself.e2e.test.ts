import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { describe, expect, it } from "vitest";

// End to end: react-native-svg runs as itself under the native engine unless `presets: {
// svg: true }` turns its preset on (#716), and every way a test reaches the package agrees: the
// test's own `import` (Vite), and a CommonJS library in node_modules that `require`s it
// (Node). The mock engine's project is the kind it serves: no react-native and no React
// Native Babel toolchain, so `engine: 'auto'` falls back to it.
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INSTALLED = path.join(PACKAGE_ROOT, "node_modules");
const built = fs.existsSync(path.join(PACKAGE_ROOT, "dist/index.mjs"));

function write(root: string, rel: string, text: string) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function link(modules: string, name: string, target = path.join(INSTALLED, name)) {
  fs.mkdirSync(path.dirname(path.join(modules, name)), { recursive: true });
  fs.symlinkSync(
    fs.realpathSync(target),
    path.join(modules, name),
    process.platform === "win32" ? "junction" : "dir",
  );
}

/**
 * Copies react-native-svg and its dependencies into `modules`, so that resolving from its
 * files finds no react-native: a link would resolve to the shared install beside it.
 */
function copySvg(modules: string) {
  const copied = new Set<string>();
  const copy = (name: string, from: string) => {
    if (copied.has(name)) return;
    copied.add(name);
    // Looked up as Node looks a package up; some packages' `exports` hide package.json.
    let dir = path.dirname(from);
    while (!fs.existsSync(path.join(dir, "node_modules", name, "package.json"))) {
      const parent = path.dirname(dir);
      if (parent === dir) throw new Error(`${name} is not installed beside ${from}`);
      dir = parent;
    }
    dir = fs.realpathSync(path.join(dir, "node_modules", name));
    const manifest = path.join(dir, "package.json");
    fs.cpSync(dir, path.join(modules, name), { recursive: true, dereference: true });
    const { dependencies = {} } = JSON.parse(fs.readFileSync(manifest, "utf8"));
    for (const dep of Object.keys(dependencies)) copy(dep, manifest);
  };
  copy("react-native-svg", path.join(PACKAGE_ROOT, "package.json"));
  return copied.size;
}

// A library's built CommonJS, as on npm: it requires react-native-svg through Node.
const LIBRARY =
  `const React = require("react");\n` +
  `const Svg = require("react-native-svg");\n` +
  `exports.filterKind = typeof Svg.Filter;\n` +
  `exports.Circle = Svg.Circle;\n` +
  `exports.Dot = () => React.createElement(Svg.default, { testID: "lib" },\n` +
  `  React.createElement(Svg.Circle, { cx: 1, cy: 1, r: 1 }));\n`;

// The test: its own drawing through `import`, and the library's.
const TEST =
  `import React from "react";\n` +
  `import { render, screen } from "@testing-library/react-native";\n` +
  `import Svg, { Circle, Filter } from "react-native-svg";\n` +
  `import { Circle as LibraryCircle, Dot, filterKind } from "svg-dot-lib";\n` +
  `import { expect, test } from "vitest";\n` +
  `const types = (node) => !node || typeof node === "string" ? [] :\n` +
  `  Array.isArray(node) ? node.flatMap(types) : [node.type, ...types(node.children)];\n` +
  `test("one react-native-svg", async () => {\n` +
  `  await render(<><Svg testID="app"><Circle cx={1} cy={1} r={1} /></Svg><Dot /></>);\n` +
  `  process.stdout.write("TREE " + JSON.stringify(types(screen.toJSON()).filter(Boolean)) + "\\n");\n` +
  `  process.stdout.write("FILTER import=" + typeof Filter + " require=" + filterKind + "\\n");\n` +
  `  process.stdout.write("SAME " + (LibraryCircle === Circle) + "\\n");\n` +
  `});\n`;

const CONFIG =
  `import { defineConfig } from "vitest/config";\n` +
  `import { reactNative } from "vitest-native";\n` +
  // No \`presets\` option by default, as most projects have none.
  `const svg = { "1": true, "0": false }[process.env.SVG_PRESET];\n` +
  `const presets = svg === undefined ? {} : { presets: { svg } };\n` +
  `export default defineConfig({\n` +
  `  plugins: [reactNative({ engine: "auto", hotRuntime: false, ...presets })],\n` +
  `  test: { include: ["*.test.jsx"] },\n` +
  `});\n`;

function project(engine: "mock" | "native"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `vn-svg-${engine}-`));
  const modules = path.join(root, "node_modules");
  fs.mkdirSync(modules);
  if (engine === "native") {
    // Installed as in an app: every dependency of this package, React Native's included.
    for (const name of fs.readdirSync(INSTALLED)) {
      if (name.startsWith(".")) continue;
      if (name.startsWith("@")) {
        for (const scoped of fs.readdirSync(path.join(INSTALLED, name))) {
          link(modules, `${name}/${scoped}`);
        }
      } else link(modules, name);
    }
  } else {
    // A component library's own install: the test tooling and react-native-svg, without
    // react-native, a React Native Babel preset or @babel/core.
    for (const name of [
      "react",
      "vitest",
      "vite",
      "@testing-library/react-native",
      "test-renderer",
    ]) {
      link(modules, name);
    }
    expect(copySvg(modules)).toBeGreaterThan(1);
  }
  link(modules, "vitest-native", PACKAGE_ROOT);
  // As an app lists them: what it installs, the library and React Native's included.
  const dependencies = Object.fromEntries(
    [
      "react",
      "react-native-svg",
      "svg-dot-lib",
      ...(engine === "native" ? ["react-native"] : []),
    ].map((name) => [name, "*"]),
  );
  write(
    root,
    "package.json",
    JSON.stringify({ name: "svg-app", private: true, type: "module", dependencies }) + "\n",
  );
  write(
    root,
    "node_modules/svg-dot-lib/package.json",
    `{ "name": "svg-dot-lib", "main": "index.js", "peerDependencies": { "react-native": "*", "react-native-svg": "*" } }\n`,
  );
  write(root, "node_modules/svg-dot-lib/index.js", LIBRARY);
  write(root, "vitest.config.mjs", CONFIG);
  write(root, "svg.test.jsx", TEST);
  return root;
}

function run(root: string, svgPreset?: boolean) {
  const env: Record<string, string | undefined> = { ...process.env, CI: "1" };
  // This suite runs inside Vitest; none of its worker state may reach the child.
  for (const key of Object.keys(env)) {
    if (key.startsWith("VITEST") || key === "NODE_OPTIONS" || key === "NODE_PATH") delete env[key];
  }
  if (svgPreset !== undefined) env.SVG_PRESET = svgPreset ? "1" : "0";
  const child = spawnSync(
    process.execPath,
    [path.join(root, "node_modules/vitest/vitest.mjs"), "run"],
    { cwd: root, encoding: "utf8", env, timeout: 120_000 },
  );
  const output = stripVTControlCharacters(`${child.stdout}\n${child.stderr}`);
  if (process.env.SVG_E2E_DUMP)
    process.stderr.write(`\n=== ${root} preset=${svgPreset}\n${output}\n`);
  const banner = output.match(/\[vitest-native\] engine: (\w+)[^\n]*/);
  const tree = output.match(/^TREE (.*)$/m);
  const filter = output.match(/^FILTER (.*)$/m)?.[1];
  const same = output.match(/^SAME (\w+)$/m)?.[1];
  return {
    output,
    status: child.status,
    engine: banner?.[1],
    banner: banner?.[0] ?? "",
    tree: tree ? (JSON.parse(tree[1]) as string[]) : null,
    filter,
    same,
  };
}

const REAL = ["RNSVGSvgView", "RNSVGGroup", "RNSVGCircle"];
const PRESET = ["Svg", "Circle"];

// Under the mock engine the svg preset stays until that engine gives a package one
// instance across import and require (#1011); there the default is the preset's tree.
const DEFAULT = { native: REAL, mock: PRESET };
const FILTER = {
  native: "import=function require=function",
  mock: "import=undefined require=undefined",
};

describe.each(["mock", "native"] as const)(
  "react-native-svg under the %s engine (#716)",
  (engine) => {
    it("needs dist", () => {
      expect(built, "run `bun run build` before this suite — CI builds first").toBe(true);
    });

    it.runIf(built)(
      engine === "native"
        ? "runs as itself through import and require, and the banner names no svg preset"
        : "keeps the svg preset for import and require alike, and the banner names it",
      () => {
        const result = run(project(engine));
        expect(result.engine, result.output).toBe(engine);
        expect(result.same, result.output).toBe("true");
        if (engine === "native") expect(result.banner).not.toMatch(/\bsvg\b/);
        else expect(result.banner).toMatch(/mocked: [^\n]*\bsvg\b/);
        expect(result.tree, result.output).toEqual([...DEFAULT[engine], ...DEFAULT[engine]]);
        expect(result.filter).toBe(FILTER[engine]);
        expect(result.status, result.output).toBe(0);
      },
      150_000,
    );

    it.runIf(built)(
      "applies the preset to import and require alike with presets: { svg: true }",
      () => {
        const result = run(project(engine), true);
        expect(result.engine, result.output).toBe(engine);
        expect(result.banner).toMatch(/mocked: [^\n]*\bsvg\b/);
        expect(result.tree, result.output).toEqual([...PRESET, ...PRESET]);
        expect(result.filter).toBe("import=undefined require=undefined");
        expect(result.same, result.output).toBe("true");
        expect(result.status, result.output).toBe(0);
      },
      150_000,
    );

    // Today's known behaviour, not the goal: with the preset off, the mock engine gives
    // the import and the library's require two copies of react-native-svg (#1011). When
    // that is fixed, this flips and the mock engine can drop the preset too.
    it.runIf(built && engine === "mock")(
      "with presets: { svg: false }, gives the import and the require two copies (#1011)",
      () => {
        const result = run(project(engine), false);
        expect(result.tree, result.output).toEqual([...REAL, ...REAL]);
        expect(result.same, result.output).toBe("false");
        expect(result.status, result.output).toBe(0);
      },
      150_000,
    );
  },
);
