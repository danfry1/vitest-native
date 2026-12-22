/**
 * #1011, end to end under `engine: 'mock'`: a CommonJS library's `require("react-native-svg")`
 * loads the package's compiled `main` through Node, while the test's import runs its
 * `react-native` source through Vite. Two instances, which Jest never has. The run names
 * it (PACKAGE_LOADED_TWICE), fails on it with `ownership: 'error'`, and the alias the
 * message gives makes one instance.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { beforeAll, expect, it } from "vitest";
import { linkNodeModules, longTempDir } from "./support/link-node-modules.js";

const packageRoot = path.resolve(import.meta.dirname, "..");
const distExists = fs.existsSync(path.join(packageRoot, "dist", "index.mjs"));
let root = "";

function write(rel: string, text: string) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// A test file that imports the package through Vite and `use`s what the library gives.
function scenario(imports: string, use: string) {
  return `import { Circle } from "react-native-svg";
${imports}
import { it, expect } from "vitest";
it("loads", async () => {
  expect(Circle).toBeDefined();
  expect(${use}).toBeDefined();
});
`;
}

beforeAll(() => {
  if (!distExists) return;
  root = longTempDir("vn-mock-package-ledger-");
  linkNodeModules(path.join(packageRoot, "node_modules"), path.join(root, "node_modules"));
  write("package.json", JSON.stringify({ name: "mock-ledger-app", private: true }));
  write(
    "node_modules/svg-dot-lib/package.json",
    JSON.stringify({ name: "svg-dot-lib", version: "1.0.0", main: "index.js" }),
  );
  write(
    "node_modules/svg-dot-lib/index.js",
    'exports.Circle = require("react-native-svg").Circle;\n',
  );
  write(
    "dual.test.ts",
    `import { Circle } from "react-native-svg";
import { Circle as LibraryCircle } from "svg-dot-lib";
import { it, expect } from "vitest";
it("one react-native-svg", () => {
  expect(LibraryCircle === Circle ? "one" : "two").toBe(process.env.EXPECT_INSTANCES);
});
`,
  );
  // Not a second instance: package metadata, and an asset stub beside a Node-loaded entry.
  write(
    "node_modules/svg-json-lib/package.json",
    JSON.stringify({ name: "svg-json-lib", version: "1.0.0", main: "index.js" }),
  );
  write(
    "node_modules/svg-json-lib/index.js",
    'exports.version = require("react-native-svg/package.json").version;\n',
  );
  write("json.test.ts", scenario('import { version } from "svg-json-lib";', "version"));
  write(
    "node_modules/dual-assets/package.json",
    JSON.stringify({ name: "dual-assets", version: "1.0.0", main: "index.js" }),
  );
  write("node_modules/dual-assets/index.js", "exports.name = 'dual-assets';\n");
  write("node_modules/dual-assets/assets/logo.png", "png");
  write(
    "node_modules/dual-assets-lib/package.json",
    JSON.stringify({ name: "dual-assets-lib", version: "1.0.0", main: "index.js" }),
  );
  write("node_modules/dual-assets-lib/index.js", 'exports.name = require("dual-assets").name;\n');
  write(
    "asset.test.ts",
    scenario(
      'import logo from "dual-assets/assets/logo.png";\nimport { name } from "dual-assets-lib";',
      "[logo, name]",
    ),
  );
  // A package Vite inlines whose ES module, handed to Node, imports its own CommonJS file:
  // one package's files split between the two, not a second copy.
  write(
    "node_modules/rn-mixed/package.json",
    JSON.stringify({
      name: "rn-mixed",
      version: "1.0.0",
      main: "lib/index.cjs",
      "react-native": "src/index.ts",
    }),
  );
  write("node_modules/rn-mixed/src/index.ts", 'export { value } from "../lib/bridge.mjs";\n');
  write(
    "node_modules/rn-mixed/lib/bridge.mjs",
    'import inner from "./inner.cjs";\nexport const value = inner.value;\n',
  );
  write("node_modules/rn-mixed/lib/inner.cjs", "exports.value = 1;\n");
  write("node_modules/rn-mixed/lib/index.cjs", 'module.exports = require("./inner.cjs");\n');
  write("mixed.test.ts", scenario('import { value } from "rn-mixed";', "value"));
  // A second build reached by a CommonJS library's import(), in a package that also hands
  // Node an ES module of its own (dual-x), or whose CommonJS file another one required
  // first (dual-y): still two copies.
  const dual = (name: string, source: string, files: Record<string, string>) => {
    write(
      `node_modules/${name}/package.json`,
      JSON.stringify({
        name,
        version: "1.0.0",
        main: "lib/index.cjs",
        "react-native": "src/index.ts",
      }),
    );
    write(`node_modules/${name}/src/index.ts`, source);
    write(`node_modules/${name}/lib/index.cjs`, "exports.value = 1;\n");
    for (const [rel, text] of Object.entries(files)) write(`node_modules/${name}/${rel}`, text);
    write(
      `node_modules/${name}-lib/package.json`,
      JSON.stringify({ name: `${name}-lib`, version: "1.0.0", main: "index.js" }),
    );
    write(`node_modules/${name}-lib/index.js`, `exports.load = () => import("${name}");\n`);
    write(
      `${name}.test.ts`,
      `import { value } from "${name}";
import { load } from "${name}-lib";
import { it, expect } from "vitest";
it("loads", async () => {
  expect(value).toBeDefined();
  expect((await load()).value).toBeDefined();
});
`,
    );
  };
  dual("dual-x", 'export { value } from "../lib/helper.mjs";\n', {
    "lib/helper.mjs": "export const value = 1;\n",
  });
  dual(
    "dual-y",
    'import other from "../lib/other.cjs";\nimport util from "../lib/util.cjs";\nexport const value = other.value + util.value;\n',
    {
      "lib/other.cjs": 'exports.value = require("./util.cjs").value;\n',
      "lib/util.cjs": "exports.value = 1;\n",
    },
  );
  // An ES module wrapper Vite hands to Node over the package's own CommonJS: its main
  // (fp-main), or a root index.js beside another main (fp-root). One copy each.
  dual("fp-main", 'export { value } from "../lib/bridge.mjs";\n', {
    "lib/bridge.mjs": 'import main from "./index.cjs";\nexport const value = main.value;\n',
  });
  dual("fp-root", 'export { value } from "../lib/bridge.mjs";\n', {
    "lib/bridge.mjs": 'import root from "../index.js";\nexport const value = root.value;\n',
    "index.js": "exports.value = 1;\n",
  });
  // No library imports these: Vite's copy is the only one the test sees.
  for (const name of ["fp-main", "fp-root"]) {
    write(`${name}.test.ts`, scenario(`import { value } from "${name}";`, "value"));
  }
  // The base case in a file that resets modules after each test, which empties Vite's graph.
  write(
    "reset.test.ts",
    `import { afterEach, vi } from "vitest";
afterEach(() => vi.resetModules());
${scenario('import { Circle as LibraryCircle } from "svg-dot-lib";', "LibraryCircle")}`,
  );
  // A second instance that Node's ESM loader reaches, so its loads have no requiring module.
  write(
    "node_modules/svg-esm-lib/package.json",
    JSON.stringify({ name: "svg-esm-lib", version: "1.0.0", type: "module", main: "index.js" }),
  );
  write("node_modules/svg-esm-lib/index.js", 'export { Circle } from "react-native-svg";\n');
  write(
    "esm.test.ts",
    scenario('import { Circle as LibraryCircle } from "svg-esm-lib";', "LibraryCircle"),
  );
  write(
    "node_modules/svg-import-lib/package.json",
    JSON.stringify({ name: "svg-import-lib", version: "1.0.0", main: "index.js" }),
  );
  write(
    "node_modules/svg-import-lib/index.js",
    'exports.load = () => import("react-native-svg");\n',
  );
  write(
    "dynamic.test.ts",
    scenario('import { load } from "svg-import-lib";', "(await load()).Circle"),
  );
  // Two builds of a package that needs no React Native, which a VM pool can load.
  dual("dual-plain", "export const value = 2;\n", {});
  write("node_modules/dual-plain-lib/index.js", 'exports.value = require("dual-plain").value;\n');
  write(
    "dual-plain.test.ts",
    `import { value } from "dual-plain";
import { value as libraryValue } from "dual-plain-lib";
import { it, expect } from "vitest";
it("loads both builds", () => {
  expect([value, libraryValue]).toEqual([2, 1]);
});
`,
  );
  const plugin = JSON.stringify(path.join(packageRoot, "dist", "index.mjs"));
  write(
    "vitest.config.mts",
    `import { defineConfig } from "vitest/config";
import { reactNative } from ${plugin};
const alias = process.env.FIXTURE_ALIAS === "1"
  ? [{ find: /^react-native-svg$/, replacement: "react-native-svg/lib/commonjs/index.js" }]
  : [];
export default defineConfig({
  resolve: { alias },
  plugins: [reactNative({ engine: "mock", presets: { svg: false, skia: false }, ownership: process.env.FIXTURE_MODE })],
  test: { include: [process.env.FIXTURE_FILES ?? "dual.test.ts"], environment: "node", pool: process.env.FIXTURE_POOL },
});
`,
  );
});

function run(
  mode: "warn" | "error",
  alias: boolean,
  expectInstances: "one" | "two",
  files = "dual.test.ts",
  pool = "forks",
) {
  const vitestBin = path.join(
    path.dirname(createRequire(import.meta.url).resolve("vitest/package.json")),
    "vitest.mjs",
  );
  // This suite runs inside Vitest; none of its worker state may reach the child.
  const env: Record<string, string | undefined> = { ...process.env, CI: "1" };
  for (const key of Object.keys(env)) {
    if (key.startsWith("VITEST") || key === "NODE_OPTIONS" || key === "NODE_PATH") delete env[key];
  }
  env.FIXTURE_MODE = mode;
  env.FIXTURE_ALIAS = alias ? "1" : "0";
  env.EXPECT_INSTANCES = expectInstances;
  env.FIXTURE_FILES = files;
  env.FIXTURE_POOL = pool;
  // The assertions read the run's text; CI forces colour, which puts escapes inside it.
  delete env.FORCE_COLOR;
  env.NO_COLOR = "1";
  // `verbose`: the default reporter, writing to a pipe, drops console output.
  const child = spawnSync(process.execPath, [vitestBin, "run", "--reporter=verbose"], {
    cwd: root,
    encoding: "utf8",
    env,
    timeout: 180_000,
  });
  return { status: child.status, output: `${child.stdout}\n${child.stderr}` };
}

// The thrown error as the run prints it (the docs link repeats the bare code).
const THROWN = /Serialized Error: \{ code: 'PACKAGE_LOADED_TWICE' \}/g;

// Each test starts a Vitest run of its own: about 6-10 s, more on Windows runners.
const RUN_TIMEOUT = 120_000;

it.skipIf(!distExists)(
  "warns by name when a library's require splits the package",
  () => {
    const { status, output } = run("warn", false, "two");
    expect(status, output).toBe(0);
    expect(output).toContain("'react-native-svg' is loaded twice in this worker");
    expect(output).toMatch(/svg-dot-lib[\\/]index\.js requires it through Node/);
    expect(output).toContain("replacement: 'react-native-svg/lib/commonjs/index.js'");
  },
  RUN_TIMEOUT,
);

it.skipIf(!distExists)(
  "fails the file with PACKAGE_LOADED_TWICE under ownership: 'error'",
  () => {
    const { status, output } = run("error", false, "two");
    expect(status, output).toBe(1);
    expect(output.match(THROWN), output).toHaveLength(1);
    expect(output).not.toContain("'ownership' has no effect");
  },
  RUN_TIMEOUT,
);

it.skipIf(!distExists)(
  "says the option has no effect on a VM pool, where the split is not seen",
  () => {
    // The same file fails on a pool the check covers.
    const covered = run("error", false, "two", "dual-plain.test.ts");
    expect(covered.output.match(THROWN), covered.output).toHaveLength(1);
    const { status, output } = run("error", false, "two", "dual-plain.test.ts", "vmThreads");
    expect(status, output).toBe(0);
    expect(output).toContain("'ownership' has no effect on the 'vmThreads' pool");
  },
  RUN_TIMEOUT,
);

it.skipIf(!distExists)(
  "gives one instance, and no report, with the alias it suggests",
  () => {
    const { status, output } = run("error", true, "one");
    expect(status, output).toBe(0);
    expect(output).not.toContain("is loaded twice");
  },
  RUN_TIMEOUT,
);

it.skipIf(!distExists)(
  "reports a split Node's ESM loader makes, and not package metadata or an asset stub",
  () => {
    // Each file runs in a worker of its own, so each passes or fails on its own report.
    const { output } = run(
      "error",
      false,
      "two",
      "{json,asset,mixed,fp-main,fp-root,esm,dynamic,reset,dual-x,dual-y}.test.ts",
    );
    const failed = (file: string) => new RegExp(`FAIL\\s+${file}`).test(output);
    // Metadata holds no module state; an asset stub is not the package's code.
    expect(failed("json.test.ts"), output).toBe(false);
    expect(failed("asset.test.ts"), output).toBe(false);
    // A package's own ES module importing its own CommonJS file, both through Node.
    expect(failed("mixed.test.ts"), output).toBe(false);
    // An externalized ESM library's import, and a CommonJS library's import().
    expect(failed("esm.test.ts"), output).toBe(true);
    expect(failed("dynamic.test.ts"), output).toBe(true);
    // Still seen when the file's tests reset modules, which empties Vite's graph.
    expect(failed("reset.test.ts"), output).toBe(true);
    // One copy: a package's ES module wrapper over its own CommonJS, main or not.
    expect(failed("fp-main.test.ts"), output).toBe(false);
    expect(failed("fp-root.test.ts"), output).toBe(false);
    // A second build after one CommonJS file of the package required another.
    expect(failed("dual-y.test.ts"), output).toBe(true);
    // Not covered: a second build in a package that hands Node an ES module of its own.
    expect(failed("dual-x.test.ts"), output).toBe(false);
    // Vitest prints identical errors from several files once.
    expect(output.match(THROWN)?.length ?? 0, output).toBeGreaterThanOrEqual(1);
  },
  RUN_TIMEOUT,
);
