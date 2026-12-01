/**
 * test:native split across parallel CI jobs (scripts/ci/shard.mjs): every script runs in
 * exactly one shard, the longest scripts land on different shards, and the Full gate's
 * sharded Windows jobs together run each native step once. Whole, the Windows native
 * job ran a median 28 minutes against its 30-minute timeout.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error — runtime .mjs, no types
import { SCRIPT_DEADLINES } from "../scripts/ci/script-deadlines.mjs";
// @ts-expect-error — runtime .mjs, no types
import { parseShard, scriptsInShard } from "../scripts/ci/shard.mjs";

const packageRoot = path.resolve(import.meta.dirname, "..");
const repoRoot = path.resolve(packageRoot, "../..");
const testNative: string[] = JSON.parse(
  fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
)
  .scripts["test:native"].split(" ")
  .slice(2);

/**
 * The slowest green test file on any OS, as the per-file limit times it (from a worker
 * taking the file to its end, imports included). Vitest's reported durations leave out
 * the imports: the slowest, tests-native/import-meta-exclude.test.ts, reported up to
 * 212.8 s on Linux (195.2 s Windows, 167.4 s macOS) across the 8 slowest green
 * Native engine tests steps per OS, 14-29 November 2026, and timed both ways in one
 * local run it took 1.5 s more from a worker taking it (68.3 s against 66.8 s).
 */
const SLOWEST_FILE_MS = 215_000;

describe("test:native shards", () => {
  it("parses k/n and rejects anything else", () => {
    expect(parseShard(undefined)).toBeUndefined();
    expect(parseShard("")).toBeUndefined();
    expect(parseShard("2/3")).toEqual({ index: 2, count: 3 });
    for (const bad of ["0/2", "3/2", "1-2", "a/b", "1/", "/2", " 1/2"]) {
      expect(() => parseShard(bad), bad).toThrow(/k\/n/);
    }
  });

  it("puts every test:native script in exactly one shard, in the listed order", () => {
    expect(testNative.length).toBeGreaterThan(10);
    expect(scriptsInShard(testNative, undefined)).toEqual(testNative);
    const list = ["a", "b", "c", "d", "e"];
    expect(scriptsInShard(list, { index: 1, count: 2 })).toEqual(["a", "c", "e"]);
    expect(scriptsInShard(list, { index: 2, count: 2 })).toEqual(["b", "d"]);
    for (const count of [1, 2, 3, 4]) {
      const shards = Array.from({ length: count }, (_, i) =>
        scriptsInShard(testNative, { index: i + 1, count }),
      );
      expect(shards.flat().sort()).toEqual([...testNative].sort());
      for (const shard of shards) {
        expect(shard).toEqual(testNative.filter((script) => shard.includes(script)));
      }
    }
  });

  it("deals the long scripts to different shards, each shard starting with its own", () => {
    // The scripts with their own deadlines are the long ones (script-deadlines.mjs).
    const long = Object.keys(SCRIPT_DEADLINES);
    expect(long.length).toBe(2);
    const shards = [1, 2].map((index) => scriptsInShard(testNative, { index, count: 2 }, long));
    expect(shards.map((shard) => shard[0]).sort()).toEqual([...long].sort());
    expect(shards.flat().sort()).toEqual([...testNative].sort());
    // The rest keep their listed order.
    for (const shard of shards) {
      const rest = shard.slice(1);
      expect(rest).toEqual(testNative.filter((script) => rest.includes(script)));
    }
  });

  it("runs an unsharded list as given, without starting the long scripts together", () => {
    // Started side by side on a Linux runner, test:native:project-babel went from at most
    // 316 s to 420 s and passed its deadline, with the step no faster overall.
    const long = Object.keys(SCRIPT_DEADLINES);
    expect(scriptsInShard(testNative, undefined, long)).toEqual(testNative);
    // run-scripts.mjs hands its shard the long scripts, and starts up to 3 at once on CI.
    const runner = fs.readFileSync(path.join(packageRoot, "scripts/run-scripts.mjs"), "utf8");
    expect(runner).toContain("scriptsInShard(listed, shard, Object.keys(SCRIPT_DEADLINES))");
    expect(runner).toMatch(/Math\.min\(3, os\.availableParallelism\(\) - 1\)/);
    const firstBatch = testNative.slice(0, 3);
    expect(long.filter((script) => firstBatch.includes(script)).length).toBeLessThan(2);
  });

  it("the Full gate's sharded jobs pass their shard and run each other native step once", () => {
    const ci = fs.readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8");
    const check = ci.slice(ci.indexOf("\n  check:\n"), ci.indexOf("\n  packed:\n"));
    expect(check).toMatch(/^ {4}name: Full gate .*matrix\.shard/m);

    // Each sharded leg is a `native` part, and an OS's shards are 1/n..n/n.
    const legs = check.split(/\n(?= {10}- os: )/).slice(1);
    const sharded = legs.filter((leg) => /^ {12}shard: /m.test(leg));
    expect(sharded.length).toBeGreaterThanOrEqual(2);
    const byOs = new Map<string, string[]>();
    for (const leg of sharded) {
      expect(leg).toMatch(/^ {12}part: native$/m);
      const os = /- os: (\S+)/.exec(leg)![1];
      byOs.set(os, [...(byOs.get(os) ?? []), /^ {12}shard: (\S+)/m.exec(leg)![1]]);
    }
    for (const shards of byOs.values()) {
      const count = shards.length;
      expect(shards).toEqual(Array.from({ length: count }, (_, i) => `${i + 1}/${count}`));
    }

    const steps = check.split(/\n(?= {6}- )/).slice(1);
    const named = (step: string) => /- name: (.*)/.exec(step)?.[1] ?? step.slice(0, 40);
    const runAll = steps.filter((step) => /run: bun run test:native$/m.test(step));
    expect(runAll.map(named)).toEqual(["Native engine tests"]);
    expect(runAll[0]).toMatch(/^ {10}VN_TEST_SHARD: \$\{\{ matrix\.shard \}\}$/m);

    // Every other step a native leg runs is skipped on all shards but the last, so the
    // split jobs run it once between them, as the whole leg did.
    const onNative = steps.filter(
      (step) =>
        step !== runAll[0] &&
        /^ {8}if: .*needs\.classify\.outputs\.native != 'false'/m.test(step) &&
        !/matrix\.part != 'native'/.test(step) &&
        !/^ {8}if: runner\.os == 'Linux' &&/m.test(step),
    );
    expect(onNative.length).toBeGreaterThanOrEqual(8);
    for (const step of onNative) {
      expect(step, named(step)).toMatch(/^ {8}if: .*&& matrix\.shard != '1\/2'/m);
    }
  });

  it("stops the guarded steps before the job's own limit, so their log is kept", () => {
    // #946: a step still running at the job's timeout lost its whole log.
    const ci = fs.readFileSync(path.join(repoRoot, ".github/workflows/ci.yml"), "utf8");
    const check = ci.slice(ci.indexOf("\n  check:\n"), ci.indexOf("\n  packed:\n"));
    const MINUTE = 60_000;
    const jobMs = Number(/^ {4}timeout-minutes: (\d+)$/m.exec(check)![1]) * MINUTE;
    const quoted = (text: string, name: string, indent: number) =>
      Number(new RegExp(`^ {${indent}}${name}: "(\\d+)"$`, "m").exec(text)?.[1]);

    // The job's deadline counts from its first step, which records the start time.
    const steps = check
      .slice(check.indexOf("\n    steps:\n"))
      .split(/\n(?= {6}- )/)
      .slice(1);
    expect(steps[0]).toMatch(/- name: Record the job's start time/);
    expect(steps[0]).toMatch(/^ {8}shell: bash$/m);
    expect(steps[0]).toContain(`run: echo "VN_JOB_STARTED_MS=$(date +%s)000" >> "$GITHUB_ENV"`);
    const jobDeadlineMs = quoted(check, "VN_JOB_DEADLINE_MS", 6);
    // 3 min are left to report and keep the log.
    expect(jobDeadlineMs + 3 * MINUTE).toBeLessThanOrEqual(jobMs);

    const native = steps.find((step) => /- name: Native engine tests$/m.test(step))!;
    const scriptMs = quoted(native, "VN_SCRIPT_DEADLINE_MS", 10);
    const fileMs = quoted(native, "VN_FILE_LIMIT_MS", 10);
    // The slowest green test file on any OS, timed as the limit times it, from a worker
    // taking the file to its end (PR #947): a stuck file fails before its script's
    // deadline would, and a slow one does not.
    expect(fileMs).toBeGreaterThanOrEqual(2 * SLOWEST_FILE_MS);
    expect(fileMs).toBeLessThan(scriptMs);
    // No script's own deadline outlasts the job's, on any OS.
    const longest = Math.max(
      scriptMs,
      ...Object.values(SCRIPT_DEADLINES as Record<string, Record<string, number>>).flatMap((byOs) =>
        Object.values(byOs),
      ),
    );
    expect(jobDeadlineMs).toBeGreaterThan(longest);
  });
});
