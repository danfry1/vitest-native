// Packed npm consumer + mutation control for the hot CJS re-export fix.
//
// The control omits the reset's CJS lookup drain (`resolutions.drain()` in
// module-reset.mjs) and expects the consumer to fail. The failure it needs is a CommonJS
// re-export loaded for the first time after a reset (hot-c/hot-d and first-load-fixture):
// that first load goes through Node's CommonJS translator, whether the loader hooks run
// in-thread or on the loader thread. Later loads of a module come through the hot
// runtime's generation facades, which do not reach the stale lookup, so a consumer
// that only reloads the same module (hot-a/hot-b) passes without the drain.
// Artifacts/logs stay in the workspace's ignored .tmp for investigation handoff.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import "../../scripts/release-age.mjs";
import { copyFixture } from "../../scripts/support/consumer-fixtures.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const scratch = path.resolve(root, "../../.tmp");
fs.mkdirSync(scratch, { recursive: true });
const dir = fs.mkdtempSync(path.join(scratch, "packed-cjs-reset-"));
const app = path.join(dir, "app");
const results = [];
function run(label, command, args, cwd) {
  console.log(`Running ${label} (${dir})`);
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    timeout: 180_000,
    env: {
      ...process.env,
      npm_config_ignore_scripts: "true",
      npm_config_audit: "false",
      npm_config_fund: "false",
    },
  });
  const output = (result.stdout ?? "") + (result.stderr ?? "");
  fs.writeFileSync(path.join(dir, `${label}.log`), output);
  assert.ifError(result.error);
  results.push({ label, status: result.status });
  return { status: result.status, output };
}
const packed = run("pack", "npm", ["pack", "--ignore-scripts", "--pack-destination", dir], root);
assert.equal(packed.status, 0, packed.output);
const tarball = fs.readdirSync(dir).find((file) => file.endsWith(".tgz"));
assert.ok(tarball);
copyFixture("current-rn", app);
const manifestFile = path.join(app, "package.json");
const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
manifest.devDependencies["vitest-native"] = `file:${path.join(dir, tarball)}`;
fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
const install = run(
  "install",
  "npm",
  ["install", "--prefer-offline", "--fetch-retries=0", "--fetch-timeout=30000"],
  app,
);
assert.equal(install.status, 0, install.output);
for (const [source, name] of [
  ["state-fixture", "consumer-state-fixture"],
  ["runtime-probe", "runtime-probe"],
  ["first-load-fixture", "consumer-first-load-fixture"],
]) {
  const target = path.join(app, "node_modules", name);
  // Targets are exactly the two fixture-owned packages in this new install.
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(path.join(app, source), target, { recursive: true });
}
const positive = run("positive", "npm", ["run", "test:hot"], app);
assert.equal(positive.status, 0, positive.output);
assert.match(positive.output, /8 passed/);

const resetFile = path.join(app, "node_modules/vitest-native/dist/native/module-reset.mjs");
const source = fs.readFileSync(resetFile, "utf8");
assert.equal(
  source.split("resolutions.drain();").length,
  2,
  "mutation must hit exactly one cleanup call",
);
try {
  fs.writeFileSync(
    resetFile,
    source.replace("resolutions.drain();", "/* mutation: omitted CJS lookup drain */"),
  );
  const negative = run("negative", "npm", ["run", "test:hot"], app);
  assert.notEqual(negative.status, 0, "omitting the drain must fail the first-load consumer");
  assert.match(negative.output, /hot-[cd]\.test\.tsx/);
} finally {
  fs.writeFileSync(resetFile, source);
}

fs.writeFileSync(
  path.join(dir, "results.json"),
  JSON.stringify({ node: process.version, results }, null, 2),
);
console.log(`PASS: packed consumer + mutation control. Evidence: ${dir}`);
