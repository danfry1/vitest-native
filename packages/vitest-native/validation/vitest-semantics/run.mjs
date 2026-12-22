// Packed gate: Vitest behaves as Vitest users know it under vitest-native, both with the
// default per-file isolation and with the hot runtime opted into (`hotRuntime: 'auto'`).
// The rows run with the opt-in, where reused workers put Vitest's semantics most at risk;
// the `default` row runs bare and asserts the default stays per-file isolation.
//
// One packed install, many runs. Each scenario sets Vitest config and/or CLI flags the
// way a user would and asserts three things:
//   - which runtime ran (the tests record it), so an explicit Vitest setting is never
//     silently overridden by hotRuntime:'auto';
//   - Vitest's own outcome for the scenario (counts from the JSON reporter, exit code);
//   - cross-file isolation, which every mode must keep: each file checks that module
//     state another file dirtied is clean.
// Watch mode runs as a scripted scenario: edit a test, break it, fix it, and edit a
// source module two tests share.
//
//   node validation/vitest-semantics/run.mjs        (VN_SEMANTICS_VITEST=<5.x> to pick a release)
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import "../../scripts/release-age.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(here, "../..");
const vitestVersion = process.env.VN_SEMANTICS_VITEST ?? "5.0.1";
const root = fs.mkdtempSync(path.join(os.tmpdir(), "vn-vitest-semantics-"));
const failures = [];
// 'auto' needs two workers. With Vitest's default of one fewer than the CPUs, a
// machine with fewer than three runs isolated by default, as it should.
const cpus = os.availableParallelism?.() ?? os.cpus().length;
const HOT = cpus >= 3 ? "hot" : "isolated";

function sh(command, args, cwd, env = {}, timeout = 0) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout,
    killSignal: "SIGKILL",
  });
  if (result.error && result.error.code !== "ETIMEDOUT") throw result.error;
  return {
    status: result.status,
    timedOut: result.error?.code === "ETIMEDOUT",
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

// A scenario that hangs fails loudly instead of stalling the job.
const SCENARIO_TIMEOUT_MS = 240_000;
// Run a subset while investigating: VN_SEMANTICS_ONLY="isolate,projects".
const only = process.env.VN_SEMANTICS_ONLY?.split(",").map((term) => term.trim());

function write(rel, contents) {
  const file = path.join(root, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents);
}

// --- fixture -------------------------------------------------------------------------

function setUp() {
  const pack = sh("npm", ["pack", "--pack-destination", root], packageRoot);
  if (pack.status !== 0) throw new Error(`npm pack failed:\n${pack.output}`);
  const tarball = fs.readdirSync(root).find((f) => f.endsWith(".tgz"));
  write(
    "package.json",
    `${JSON.stringify(
      {
        name: "vitest-native-semantics-gate",
        private: true,
        type: "module",
        dependencies: {
          "@babel/core": "^7.29.7",
          "@react-native/babel-preset": "0.87.0",
          "@types/react": "19.3.0",
          "@vitest/coverage-v8": vitestVersion,
          "@vitest/ui": vitestVersion,
          "happy-dom": "20.14.5",
          jsdom: "29.1.1",
          react: "19.2.8",
          "react-native": "0.87.0",
          typescript: "5.9.3",
          vite: "8.0.16",
          vitest: vitestVersion,
          "vitest-native": `file:${path.join(root, tarball)}`,
        },
        // The jsdom rows exist for lru-cache 11.5.3's unpublished `react-native` build
        // (see src/native/export-condition-recovery.mjs). Pinned under jsdom only, so the
        // rows keep exercising that failure even after lru-cache fixes its package.
        overrides: { jsdom: { "lru-cache": "11.5.3" } },
      },
      null,
      2,
    )}\n`,
  );
  const install = sh(
    "npm",
    [
      "install",
      // The release cooldown reaches npm through process.env (scripts/release-age.mjs).
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--legacy-peer-deps",
    ],
    root,
  );
  if (install.status !== 0) throw new Error(`npm install failed:\n${install.output}`);

  // Scenario overrides arrive as JSON so one config file serves every row.
  write(
    "vitest.config.mjs",
    `import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";

const plugin = JSON.parse(process.env.VN_PLUGIN ?? "{}");
const test = JSON.parse(process.env.VN_TEST ?? "{}");
const optIn = process.env.VN_BARE ? {} : { hotRuntime: "auto" };
export default defineConfig({
  plugins: [reactNative({ engine: "native", ...optIn, ...plugin })],
  test: { environment: "node", include: ["src/**/*.test.mjs"], ...test },
});
`,
  );
  // Shared module state: each file asserts clean, then dirties it.
  write("src/state.mjs", "export const state = { dirtiedBy: null };\n");
  write("src/label.mjs", 'export const label = () => "v1";\n');
  const fileCount = 6;
  for (let i = 0; i < fileCount; i++) {
    write(
      `src/unit-${i}.test.mjs`,
      `import fs from "node:fs";
import { expect, test } from "vitest";
import { Platform, StyleSheet } from "react-native";
import { state } from "./state.mjs";
import { label } from "./label.mjs";

// The hot worker installs its per-file reset before any test file loads.
const hot = typeof globalThis.__vitest_native_hot_reset === "function";
if (process.env.VN_MODE_FILE) fs.appendFileSync(process.env.VN_MODE_FILE, hot ? "hot\\n" : "isolated\\n");
// The worker count the hot memory plan each worker received was sized for.
if (process.env.VN_PLAN_FILE && process.env.VITEST_NATIVE_MEMORY_PLAN) fs.appendFileSync(process.env.VN_PLAN_FILE, JSON.parse(process.env.VITEST_NATIVE_MEMORY_PLAN).maxWorkers + "\\n");

test("unit ${i} sees clean module state", () => {
  expect(state.dirtiedBy).toBe(null);
  state.dirtiedBy = ${i};
});

test("unit ${i} renders through real React Native", () => {
  expect(Platform.OS).toBe("ios");
  expect(StyleSheet.flatten([{ a: 1 }, { b: 2 }])).toEqual({ a: 1, b: 2 });
  expect(label()).toBe(process.env.VN_EXPECT_LABEL ?? "v1");
});
`,
    );
  }
  // A user setup file that imports React Native, as migrated Jest setups do (RNTL's
  // `configure`, `jest.mock` of RN modules). It only works if vitest-native's own
  // setup ran first: React Native's source is Flow and needs the require hooks.
  write(
    "setup/imports-react-native.mjs",
    `import { Platform } from "react-native";
globalThis.__vn_user_setup_platform = Platform.OS;
`,
  );
  write(
    "src/flaky.test.mjs",
    `import fs from "node:fs";
import { expect, test } from "vitest";
test("flaky passes on a later attempt when VN_FLAKY_FILE is set", () => {
  const f = process.env.VN_FLAKY_FILE;
  if (!f) return;
  const n = Number(fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "0") + 1;
  fs.writeFileSync(f, String(n));
  expect(n).toBeGreaterThan(1);
});
`,
  );
  // Which test environment is in effect: the DOM exists exactly when the scenario
  // asks for jsdom or happy-dom, alongside real React Native.
  write(
    "src/environment.test.mjs",
    `import { expect, test } from "vitest";
import { Platform } from "react-native";
test("the configured environment is the one in effect", () => {
  expect(typeof document).toBe(process.env.VN_EXPECT_DOM ? "object" : "undefined");
  expect(Platform.OS).toBe("ios");
});
`,
  );
  // A benchmark over real React Native: Vitest 5's `bench` is a test-context fixture
  // run in a dedicated `bench` project.
  const benchBody = `StyleSheet.flatten([{ a: 1 }, { b: Platform.OS }]);`;
  const modeLine = `if (process.env.VN_MODE_FILE) fs.appendFileSync(process.env.VN_MODE_FILE, (typeof globalThis.__vitest_native_hot_reset === "function" ? "hot" : "isolated") + "\\n");`;
  write(
    "bench/flatten.bench.mjs",
    `import fs from "node:fs";
import { expect, test } from "vitest";
import { Platform, StyleSheet } from "react-native";
${modeLine}
test("StyleSheet.flatten", async ({ bench }) => {
  await bench("flatten", { iterations: 50, time: 20 }, () => { ${benchBody} }).run();
  expect(Platform.OS).toBe("ios");
});
`,
  );
  // A project without React Native, for a native project to sit beside.
  write(
    "plain/plain.test.mjs",
    `import { expect, test } from "vitest";
test("a project without React Native", () => expect(1 + 1).toBe(2));
`,
  );
  // A type test for --typecheck: React Native's own types, checked by tsc.
  write(
    "types/platform.test-d.ts",
    `import { expectTypeOf, test } from "vitest";
import { Platform } from "react-native";
test("React Native's types resolve under --typecheck", () => {
  expectTypeOf(Platform.OS).toBeString();
  expectTypeOf(Platform.select).toBeFunction();
});
`,
  );
  write(
    "tsconfig.json",
    `${JSON.stringify(
      {
        compilerOptions: {
          strict: true,
          module: "preserve",
          moduleResolution: "bundler",
          target: "es2022",
          skipLibCheck: true,
          noEmit: true,
          types: [],
        },
        include: ["types"],
      },
      null,
      2,
    )}\n`,
  );
  write(
    "src/failing.test.mjs",
    `import { expect, test } from "vitest";
test("fails when VN_FAIL is set", () => {
  if (process.env.VN_FAIL) expect(1).toBe(2);
});
`,
  );
  // Two Vitest projects, each with the plugin, for the projects scenario.
  for (const name of ["alpha", "beta"]) {
    write(
      `projects/${name}/vitest.config.mjs`,
      `import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";
export default defineConfig({
  plugins: [reactNative({ engine: "native", hotRuntime: "auto" })],
  test: { name: "${name}", environment: "node", root: import.meta.dirname, include: ["*.test.mjs"] },
});
`,
    );
    write(
      `projects/${name}/${name}.test.mjs`,
      `import fs from "node:fs";
import { expect, test } from "vitest";
import { Platform } from "react-native";
if (process.env.VN_MODE_FILE) fs.appendFileSync(process.env.VN_MODE_FILE, (typeof globalThis.__vitest_native_hot_reset === "function" ? "hot" : "isolated") + "\\n");
test("${name} runs real React Native", () => expect(Platform.OS).toBe("ios"));
`,
    );
  }
  // A container config with the plugin and inline projects, reached from a root config
  // without the plugin: Vitest decides server sharing from the root alone.
  write(
    "nested.config.mjs",
    `import { defineConfig } from "vitest/config";
export default defineConfig({ test: { projects: ["nested/container"] } });
`,
  );
  write(
    "nested/container/vitest.config.mjs",
    `import { defineConfig } from "vitest/config";
import { reactNative } from "vitest-native";
export default defineConfig({
  plugins: [reactNative({ engine: "native", hotRuntime: "auto" })],
  test: {
    environment: "node",
    include: ["*.test.mjs"],
    projects: [{ extends: true, test: { name: "inner" } }],
  },
});
`,
  );
  write(
    "nested/container/inner.test.mjs",
    `import fs from "node:fs";
import { expect, test } from "vitest";
import { Platform } from "react-native";
if (process.env.VN_MODE_FILE) fs.appendFileSync(process.env.VN_MODE_FILE, (typeof globalThis.__vitest_native_hot_reset === "function" ? "hot" : "isolated") + "\\n");
test("inner runs real React Native", () => expect(Platform.OS).toBe("ios"));
`,
  );
  return fileCount + 2;
}

// The registry and transform caches: under the install, and the tmpdir fallback.
function clearCaches() {
  fs.rmSync(path.join(root, "node_modules", ".cache"), { recursive: true, force: true });
  for (const dir of ["alpha", "beta"]) {
    fs.rmSync(path.join(root, "projects", dir, "node_modules"), { recursive: true, force: true });
  }
  fs.rmSync(path.join(os.tmpdir(), "vitest-native-cache"), { recursive: true, force: true });
}

// --- one scenario ----------------------------------------------------------------------

const vitestBin = () => path.join(root, "node_modules", "vitest", "vitest.mjs");

function runScenario({
  name,
  command = "run",
  plugin = {},
  test = {},
  args = [],
  env = {},
  // The `bench` command has its own reporters and rejects `--reporter=json`.
  jsonReport = true,
  before = () => {},
  after = () => {},
}) {
  const modeFile = path.join(root, `.mode-${name.replace(/\W+/g, "-")}`);
  const report = path.join(root, `.report-${name.replace(/\W+/g, "-")}.json`);
  const flaky = path.join(root, `.flaky-${name.replace(/\W+/g, "-")}`);
  for (const f of [modeFile, report, flaky]) fs.rmSync(f, { force: true });
  before();
  let result;
  try {
    result = sh(
      process.execPath,
      [
        vitestBin(),
        command,
        "--run",
        ...(jsonReport ? ["--reporter=json", `--outputFile.json=${report}`] : []),
        ...args,
      ],
      root,
      {
        VN_PLUGIN: JSON.stringify(plugin),
        VN_TEST: JSON.stringify(test),
        VN_MODE_FILE: modeFile,
        ...(env.VN_FLAKY_FILE === true ? { ...env, VN_FLAKY_FILE: flaky } : env),
      },
      SCENARIO_TIMEOUT_MS,
    );
  } finally {
    after();
  }
  const json = fs.existsSync(report) ? JSON.parse(fs.readFileSync(report, "utf8")) : null;
  return {
    status: result.status,
    timedOut: result.timedOut,
    output: result.output,
    mode: readMode(modeFile),
    passed: json?.numPassedTests,
    failed: json?.numFailedTests,
    total: json?.numTotalTests,
  };
}

function readMode(modeFile) {
  const modes = fs.existsSync(modeFile)
    ? [...new Set(fs.readFileSync(modeFile, "utf8").trim().split("\n").filter(Boolean))]
    : [];
  return modes.length === 1 ? modes[0] : modes.length ? "mixed" : "none";
}

// Preloaded by a scenario that needs a CPU count other than the runner's.
const cpusPreload = path.join(root, "simulate-cpus.mjs");

// The distinct worker counts the hot memory plan reached the workers with.
const planFile = path.join(root, ".plan-workers");
const plannedWorkers = () =>
  fs.existsSync(planFile)
    ? [...new Set(fs.readFileSync(planFile, "utf8").trim().split("\n"))].join(",")
    : "none";

function check(name, condition, detail) {
  if (condition) {
    console.log(`  ✓ ${name}`);
  } else {
    console.log(`  ✗ ${name}: ${detail}`);
    failures.push(`${name}: ${detail}`);
  }
}

// --- watch mode --------------------------------------------------------------------------

async function watchScenario() {
  const output = [];
  const modeFile = path.join(root, ".mode-watch");
  fs.rmSync(modeFile, { force: true });
  const child = spawn(process.execPath, [vitestBin(), "--watch"], {
    cwd: root,
    env: {
      ...process.env,
      VN_PLUGIN: "{}",
      VN_TEST: '{"include":["src/unit-*.test.mjs"]}',
      VN_MODE_FILE: modeFile,
    },
  });
  child.stdout.on("data", (d) => output.push(String(d)));
  child.stderr.on("data", (d) => output.push(String(d)));
  // eslint-disable-next-line no-control-regex
  const text = () => output.join("").replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "");
  const runs = () => (text().match(/Test Files /g) ?? []).length;
  const waitForRuns = async (n, ms = 60_000) => {
    const start = Date.now();
    while (runs() < n && Date.now() - start < ms) await new Promise((r) => setTimeout(r, 250));
    // Let the summary finish printing.
    await new Promise((r) => setTimeout(r, 500));
    return runs() >= n;
  };
  const lastSummary = () => {
    const all = text().match(/^\s*Tests\s+\d[^\n]*/gm) ?? [];
    return all.at(-1) ?? "";
  };
  try {
    check("watch: initial run", await waitForRuns(1), text().slice(-400));
    // Watch mode defaults to half the CPUs, which still admits hot from three up.
    check(
      "watch: runtime",
      readMode(modeFile) === HOT,
      `ran ${readMode(modeFile)}, expected ${HOT}`,
    );
    const unit0 = path.join(root, "src/unit-0.test.mjs");
    const original = fs.readFileSync(unit0, "utf8");

    fs.appendFileSync(unit0, '\ntest("an added test", () => expect(1).toBe(2));\n');
    check(
      "watch: a broken test file reruns and fails",
      (await waitForRuns(2)) && /1 failed/.test(lastSummary()),
      lastSummary(),
    );

    fs.writeFileSync(unit0, original);
    check(
      "watch: fixing it reruns and passes",
      (await waitForRuns(3)) && /passed/.test(lastSummary()) && !/failed/.test(lastSummary()),
      lastSummary(),
    );

    // A shared source module edit reruns every file that imports it, each seeing the
    // new module — a reused worker must not serve the previous version.
    fs.writeFileSync(path.join(root, "src/label.mjs"), 'export const label = () => "v2";\n');
    check(
      "watch: a shared source edit reruns its importers against the new module",
      (await waitForRuns(4)) && /failed/.test(lastSummary()),
      `expected the importers to see v2 and fail their v1 expectation; got ${lastSummary()}`,
    );
  } finally {
    child.kill();
    fs.writeFileSync(path.join(root, "src/label.mjs"), 'export const label = () => "v1";\n');
  }
}

// --- matrix ------------------------------------------------------------------------------

try {
  const totalTests = 6 * 2 + 3;
  setUp();
  console.log(`vitest-native semantics gate (vitest ${vitestVersion}), fixture ${root}`);

  const all = { total: totalTests };
  // Each inherits the root's `include`, so each runs every file.
  const INLINE_PROJECTS = ["a", "b"].map((name) => ({ extends: true, test: { name } }));
  const rows = [
    // [name, scenario, expected mode, expectation(result)]
    [
      "default",
      { env: { VN_BARE: "1" } },
      "isolated",
      (r) => r.status === 0 && r.passed === all.total,
    ],
    ["hotRuntime:'auto'", {}, HOT, (r) => r.status === 0 && r.passed === all.total],
    ["hotRuntime:false", { plugin: { hotRuntime: false } }, "isolated", (r) => r.status === 0],
    ["isolate:true", { test: { isolate: true } }, "isolated", (r) => r.status === 0],
    // vitest-native's setup must run BEFORE the user's: Vite appends a plugin's
    // setupFiles after the user's, which left React Native's Flow source unhooked when
    // a user setup imported it. The hot worker installs hooks at boot, so only the
    // isolated row caught it; both run to keep the order honest in each mode.
    [
      "a user setup file importing react-native, isolated",
      { plugin: { hotRuntime: false }, test: { setupFiles: ["setup/imports-react-native.mjs"] } },
      "isolated",
      (r) => r.status === 0 && r.passed === all.total,
    ],
    [
      "a user setup file importing react-native, hot",
      { test: { setupFiles: ["setup/imports-react-native.mjs"] } },
      HOT,
      (r) => r.status === 0 && r.passed === all.total,
    ],
    // Vitest's isolate:false shares the module graph across files, so cross-file state
    // DOES carry over: the state checks fail, which is Vitest's own behaviour.
    [
      "isolate:false keeps Vitest's shared module graph",
      { test: { isolate: false, maxWorkers: 1, fileParallelism: false } },
      "isolated",
      (r) => r.failed > 0,
    ],
    [
      "--no-isolate (CLI)",
      { args: ["--no-isolate", "--maxWorkers=1", "--no-file-parallelism"] },
      "isolated",
      (r) => r.failed > 0,
    ],
    ["--isolate (CLI)", { args: ["--isolate"] }, "isolated", (r) => r.status === 0],
    ["--pool=forks", { args: ["--pool=forks"] }, "isolated", (r) => r.status === 0],
    ["--pool=threads", { args: ["--pool=threads"] }, "isolated", (r) => r.status === 0],
    ["--maxWorkers=1", { args: ["--maxWorkers=1"] }, "isolated", (r) => r.status === 0],
    [
      "--no-file-parallelism",
      { args: ["--no-file-parallelism"] },
      "isolated",
      (r) => r.status === 0,
    ],
    ["--maxWorkers=2", { args: ["--maxWorkers=2"] }, HOT, (r) => r.status === 0],
    [
      // Explicitly requested hot that a CLI flag makes impossible fails at startup,
      // by name — never a run that errors mid-way and does not exit.
      "hotRuntime:true with --maxWorkers=1 fails fast",
      { plugin: { hotRuntime: true }, args: ["--maxWorkers=1"] },
      "none",
      (r) => r.status !== 0 && /HOT_RUNTIME_OVERRIDDEN|HOT_MEMORY_UNBOUNDED/.test(r.output),
    ],
    // Vitest applies --maxWorkers and VITEST_MAX_WORKERS after the plugin's config hook
    // built the memory plan, so the plan (and each worker's heap threshold) was once
    // sized for four while Vitest ran six. A count the user chose is bounded by memory
    // only, not by the automatic count (four on a CI runner, which reports no core
    // classes); a CI runner's memory admits six.
    [
      "--maxWorkers above the automatic cap gets a plan for that count",
      {
        plugin: { diagnostics: true },
        args: ["--maxWorkers=6"],
        env: { VN_PLAN_FILE: planFile },
        before: () => fs.rmSync(planFile, { force: true }),
      },
      "hot",
      (r) =>
        r.status === 0 &&
        /requested\/admitted\/selected: 6 \/ \d+ \/ 6\b/.test(r.output) &&
        plannedWorkers() === "6",
    ],
    [
      "VITEST_MAX_WORKERS above the automatic cap gets a plan for that count",
      {
        plugin: { diagnostics: true },
        env: { VITEST_MAX_WORKERS: "6", VN_PLAN_FILE: planFile },
        before: () => fs.rmSync(planFile, { force: true }),
      },
      "hot",
      (r) =>
        r.status === 0 &&
        /plan rebuilt for the 6 workers/.test(r.output) &&
        plannedWorkers() === "6",
    ],
    ["--sequence.shuffle", { args: ["--sequence.shuffle"] }, HOT, (r) => r.status === 0],
    [
      "-t filter",
      { args: ["-t", "renders through"] },
      HOT,
      (r) => r.status === 0 && r.passed === 6,
    ],
    ["--shard=1/2", { args: ["--shard=1/2"] }, HOT, (r) => r.status === 0],
    ["--shard=2/2", { args: ["--shard=2/2"] }, HOT, (r) => r.status === 0],
    [
      "retry passes a flaky test",
      { test: { retry: 2 }, env: { VN_FLAKY_FILE: true } },
      HOT,
      (r) => r.status === 0,
    ],
    [
      "a failing test without retry fails the run",
      { env: { VN_FAIL: "1" } },
      HOT,
      (r) => r.status !== 0 && r.failed === 1,
    ],
    [
      "--bail=1 stops the run",
      { args: ["--bail=1"], env: { VN_FAIL: "1" } },
      HOT,
      (r) => r.status !== 0 && r.failed >= 1,
    ],
    [
      "related <source> runs its importers",
      { command: "related", args: ["src/label.mjs"] },
      HOT,
      (r) => r.status === 0 && r.passed === 12,
    ],
    [
      "--passWithNoTests on an empty filter",
      { args: ["--passWithNoTests", "no-such-file"] },
      "none",
      (r) => r.status === 0,
    ],
    [
      "--coverage",
      { args: ["--coverage", "--coverage.reporter=text"] },
      HOT,
      (r) => r.status === 0,
    ],
    [
      // A Vitest project rooted in a subdirectory with no node_modules of its own, as
      // hoisted monorepo packages are. React Native 0.87's deep self-imports must
      // still resolve; they did not while the registry cache fell back to tmpdir.
      "a project root below the install",
      { args: ["--config", "projects/alpha/vitest.config.mjs"], before: clearCaches },
      HOT,
      (r) => r.status === 0 && r.passed === 1,
    ],
    ...(process.platform === "win32"
      ? []
      : [
          [
            // A read-only node_modules sends the registry cache to tmpdir, outside the
            // project; resolution from the registry's own code must not depend on where
            // its cache file lives.
            "a read-only node_modules (cache in tmpdir)",
            {
              before: () => {
                clearCaches();
                fs.chmodSync(path.join(root, "node_modules"), 0o555);
              },
              after: () => fs.chmodSync(path.join(root, "node_modules"), 0o755),
            },
            HOT,
            (r) => r.status === 0 && r.passed === all.total,
          ],
        ]),
    [
      "hotRuntime:true with --no-isolate fails fast",
      { plugin: { hotRuntime: true }, args: ["--no-isolate"] },
      "none",
      (r) => r.status !== 0 && /HOT_RUNTIME_OVERRIDDEN/.test(r.output),
    ],
    [
      "hotRuntime:true with --pool=forks fails fast",
      { plugin: { hotRuntime: true }, args: ["--pool=forks"] },
      "none",
      (r) => r.status !== 0 && /HOT_RUNTIME_OVERRIDDEN/.test(r.output),
    ],
    [
      "hotRuntime:true with test.isolate fails fast",
      { plugin: { hotRuntime: true }, test: { isolate: true } },
      "none",
      (r) => r.status !== 0 && /HOT_RUNTIME_OVERRIDDEN/.test(r.output),
    ],
    [
      "--pool=vmThreads is refused by name",
      { args: ["--pool=vmThreads"] },
      "none",
      (r) => r.status !== 0 && /UNSUPPORTED_POOL/.test(r.output),
    ],
    // Inline projects with `extends: true`. Vitest 5 would share the root's Vite server
    // and drop every plugin's test config for them; each must get React Native's setup,
    // reach its own hot decision, and honour a CLI pool.
    [
      "extends:true projects",
      { test: { projects: INLINE_PROJECTS } },
      HOT,
      (r) => r.status === 0 && r.passed === 2 * all.total,
    ],
    [
      "extends:true projects with --pool=forks",
      { test: { projects: INLINE_PROJECTS }, args: ["--pool=forks"] },
      "isolated",
      (r) => r.status === 0 && r.passed === 2 * all.total,
    ],
    [
      // Vitest reads `sharedViteServer` from the top-level config only, so the plugin in
      // the container must reach its inline projects some other way.
      "inline projects in a nested config",
      { args: ["--config", "nested.config.mjs"], before: clearCaches },
      HOT,
      (r) => r.status === 0 && r.passed === 1,
    ],
    // Test environments. Vitest loads the environment in the worker under the
    // `react-native` condition it forwards; jsdom's lru-cache names a react-native
    // build it does not ship (see native/export-condition-recovery.mjs).
    [
      "environment: jsdom",
      { test: { environment: "jsdom" }, env: { VN_EXPECT_DOM: "1" } },
      HOT,
      (r) => r.status === 0 && r.passed === all.total,
    ],
    [
      "environment: jsdom without the hot runtime",
      {
        plugin: { hotRuntime: false },
        test: { environment: "jsdom" },
        env: { VN_EXPECT_DOM: "1" },
      },
      "isolated",
      (r) => r.status === 0 && r.passed === all.total,
    ],
    [
      // The mock engine adds the same condition, so it hit the same failure.
      "environment: jsdom with the mock engine",
      {
        plugin: { engine: "mock" },
        test: { environment: "jsdom" },
        env: { VN_EXPECT_DOM: "1" },
      },
      "isolated",
      (r) => r.status === 0 && r.passed === all.total,
    ],
    [
      "environment: happy-dom",
      { test: { environment: "happy-dom" }, env: { VN_EXPECT_DOM: "1" } },
      HOT,
      (r) => r.status === 0 && r.passed === all.total,
    ],
    [
      "--typecheck runs type tests beside the runtime suite",
      {
        test: { typecheck: { include: ["types/**/*.test-d.ts"] } },
        args: ["--typecheck"],
      },
      HOT,
      (r) => r.status === 0 && r.passed === all.total + 1,
    ],
    [
      // The report lands in `.vitest/`, the reporter's `outputDir`.
      "--reporter=html writes the UI report",
      {
        args: ["--reporter=html"],
        before: () => {
          fs.rmSync(path.join(root, ".vitest"), { recursive: true, force: true });
        },
      },
      HOT,
      (r) => r.status === 0 && fs.existsSync(path.join(root, ".vitest", "index.html")),
    ],
    [
      // Benchmarks run on one worker, so 'auto' keeps Vitest's isolation
      // ("hot runtime off: maxWorkers is 1").
      "vitest bench over real React Native",
      {
        command: "bench",
        jsonReport: false,
        test: { benchmark: { include: ["bench/*.bench.mjs"] } },
      },
      "isolated",
      (r) => r.status === 0,
    ],
    [
      // Vitest throws when projects in one sequence.groupOrder resolve to different
      // worker counts. Seven workers in both projects is a config stock Vitest accepts.
      // Seven is the user's explicit count, which the hot memory plan admits whenever
      // memory holds it (a CI runner's does), so the native project runs hot with the
      // same seven and the group stays valid. The plan once capped it at four, where
      // 'auto' had to fall back; the next row runs that fallback.
      "a native project beside a plain project in one group",
      {
        test: {
          maxWorkers: 7,
          projects: [
            { extends: true, test: { name: "native" } },
            {
              extends: false,
              test: { name: "plain", include: ["plain/*.test.mjs"], maxWorkers: 7 },
            },
          ],
        },
      },
      // An explicit count, so hot on any CPU count.
      "hot",
      (r) => r.status === 0 && r.passed === all.total + 1,
    ],
    [
      // The same projects with no count anywhere: Vitest gives each its default of one
      // fewer than the CPUs, while the hot plan caps the native project at four, so
      // 'auto' falls back and must hand the native project Vitest's count again. It
      // once left that count unset, and Vitest 5 rejected the group. Eight CPUs are
      // simulated so the cap conflicts on any runner (a four-CPU one runs three
      // everywhere and never reaches the fallback).
      "a native project beside a plain project with no worker count",
      {
        test: {
          projects: [
            { extends: true, test: { name: "native" } },
            { extends: false, test: { name: "plain", include: ["plain/*.test.mjs"] } },
          ],
        },
        env: { NODE_OPTIONS: `--import=${pathToFileURL(cpusPreload).href}`, VN_CPUS: "8" },
        before: () =>
          write(
            "simulate-cpus.mjs",
            `import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
const cpus = Number(process.env.VN_CPUS);
os.availableParallelism = () => cpus;
// Some Vitest versions count CPUs with os.cpus(); keep both answers the same.
const realCpus = os.cpus;
os.cpus = () => {
  const list = realCpus();
  return Array.from({ length: cpus }, (_, i) => list[i % list.length]);
};
syncBuiltinESMExports();
`,
          ),
      },
      // Whether the counts differ is Vitest's to decide: 5.0.1 gives a project without
      // its own count the root's, so 'auto' stays hot; later 5.0 releases (5.0.5
      // measured) resolve each project's and conflict. Either way
      // the run must pass, and a fallback must say so.
      ["isolated", HOT],
      (r) =>
        r.status === 0 &&
        r.passed === all.total + 1 &&
        (r.mode !== "isolated" || /hot runtime off: the project 'plain'/.test(r.output)),
    ],
    [
      "projects with the plugin in each",
      { test: { projects: ["projects/*"] }, args: [], before: clearCaches },
      HOT,
      (r) => r.status === 0 && r.passed === 2,
    ],
    [
      // A React Native peer the project lists that only a test imports is Node's, as a
      // declared one is (#998). vitest-native finds it once Vitest has resolved the test
      // files, in configureVitest, and adds its directory to the server.deps.external
      // array of the resolved config. Vitest has no API for that, so this row fails by
      // name if Vitest stops reading that array. The package is ES module syntax in a
      // `.js` file, which Vitest would otherwise inline: the test asks which module
      // system evaluated it (Vite's runner defines __vite_ssr_import__; Node does not).
      "a peer only a test imports is Node's (Vitest reads server.deps.external as configureVitest leaves it)",
      {
        plugin: { hotRuntime: false },
        test: { include: ["peer/*.test.mjs"] },
        before: () => {
          const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
          manifest.peerDependencies = { "vn-test-peer": "*" };
          write("package.json.peerless", fs.readFileSync(path.join(root, "package.json"), "utf8"));
          write("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
          write(
            "node_modules/vn-test-peer/package.json",
            `${JSON.stringify({ name: "vn-test-peer", version: "1.0.0", main: "index.js", peerDependencies: { "react-native": "*" } })}\n`,
          );
          write(
            "node_modules/vn-test-peer/index.js",
            'export const owner = typeof __vite_ssr_import__ === "function" ? "vite" : "node";\n',
          );
          write(
            "peer/peer.test.mjs",
            `import fs from "node:fs";
import { expect, test } from "vitest";
import { owner } from "vn-test-peer";
if (process.env.VN_MODE_FILE) fs.appendFileSync(process.env.VN_MODE_FILE, (typeof globalThis.__vitest_native_hot_reset === "function" ? "hot" : "isolated") + "\\n");
test("the test-only peer is Node's", () => expect(owner).toBe("node"));
`,
          );
        },
        after: () => {
          fs.renameSync(path.join(root, "package.json.peerless"), path.join(root, "package.json"));
          for (const dir of ["node_modules/vn-test-peer", "peer"]) {
            fs.rmSync(path.join(root, dir), { recursive: true, force: true });
          }
        },
      },
      "isolated",
      (r) => r.status === 0 && r.passed === 1,
    ],
  ];

  for (const [name, scenario, expectedMode, outcome] of rows) {
    if (only && !only.some((term) => name.includes(term))) continue;
    console.log(`\n${name}`);
    const result = runScenario({ name, ...scenario });
    if (result.timedOut) {
      check(`${name}: finishes`, false, `no result after ${SCENARIO_TIMEOUT_MS / 1000}s`);
      continue;
    }
    // A row may accept more than one runtime when Vitest's own version decides it.
    const accepted = [expectedMode].flat();
    check(
      `${name}: runtime`,
      accepted.includes(result.mode),
      `ran ${result.mode}, expected ${accepted.join(" or ")}`,
    );
    check(
      `${name}: outcome`,
      outcome(result),
      `exit ${result.status}, passed ${result.passed}, failed ${result.failed}\n${result.output.slice(-1200)}`,
    );
  }

  if (!only || only.includes("watch")) {
    console.log("\nwatch mode");
    await watchScenario();
  }

  if (failures.length) {
    console.error(
      `\n${failures.length} semantics check(s) failed:\n  - ${failures.join("\n  - ")}`,
    );
    process.exitCode = 1;
  } else {
    console.log("\nvitest-native behaves as Vitest under every scenario.");
  }
} finally {
  if (process.env.VN_KEEP_SEMANTICS === "1") console.log(`retained fixture: ${root}`);
  else fs.rmSync(root, { recursive: true, force: true });
}
