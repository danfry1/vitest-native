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
  plugins: [reactNative({ engine: "mock", presets: { svg: false }, ownership: process.env.FIXTURE_MODE })],
  test: { include: ["*.test.ts"], environment: "node" },
});
`,
  );
});

function run(mode: "warn" | "error", alias: boolean, expectInstances: "one" | "two") {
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
  // `verbose`: the default reporter, writing to a pipe, drops console output.
  const child = spawnSync(process.execPath, [vitestBin, "run", "--reporter=verbose"], {
    cwd: root,
    encoding: "utf8",
    env,
    timeout: 180_000,
  });
  return { status: child.status, output: `${child.stdout}\n${child.stderr}` };
}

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
    expect(output).toContain("PACKAGE_LOADED_TWICE");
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
